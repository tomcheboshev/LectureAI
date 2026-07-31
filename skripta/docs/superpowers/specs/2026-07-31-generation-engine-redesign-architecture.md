# AI Generation Engine — Complete Redesign Architecture Proposal

## Status

This is the architecture proposal requested before any implementation begins. Nothing in this document is
built yet. Scope and direction were locked in by explicit decisions (recorded below); implementation starts
only after this proposal is reviewed and approved.

## Decisions Already Made (this session)

1. **Foundation**: the 13 commits on `ai-pipeline-optimization` (dead AI call removed, prompts compressed
   ~23% on the highest-frequency path, deterministic emoji/markdown post-processor, chunking fixes, a real
   network-error-retry bug fixed, JSON-invalid retry correction) merge to `main` as the starting point. They
   don't contradict this redesign — they already moved in the same direction (removing AI work that wasn't
   earning its cost, hardening reliability) at the scale that made sense before this larger redesign was
   requested.
2. **Service boundary**: AI generation is extracted into its **own service**, separate from the existing
   Node/Express `api` (auth, Stripe billing, OAuth, admin panel, `StudyPackage` storage — all untouched,
   all stay exactly where they are).
3. **Language**: the new service (`engine`) is built in **Python**.
4. **Structure representation**: a **new data model**, not an extension of the existing (currently unused)
   `StructuredLecture` Mongo schema.
5. **Scale**: architect for durable queueing / horizontal scaling (per ADR-0001's spirit), but **do not
   provision real infrastructure** (Redis, etc.) in this environment — there's nowhere to deploy or test it
   yet. Design the seams; run on an in-process fallback until real infra exists.

## Why the Current Design Is Inefficient (grounded in this session's own research)

- **Structure inference is repeated inside every generation call.** The model isn't just writing content —
  every TEACHING call also has to infer chapter boundaries, classify what a paragraph *is* (definition,
  formula, code, aside), and decide document hierarchy, all from raw flat text, every single time. That work
  is currently invisible (it's baked into the ~33K-character `TEACHING_SYSTEM_PROMPT`, measured directly
  this session), but it's real reasoning burden the model pays for on every call regardless of prompt
  compression.
- **One call does too much.** `fullGeneration.js`'s TEACHING call currently produces summary, core concepts,
  *and* study notes in one response; the chunked path's per-source calls do the same for their slice. A
  single point of failure in a 9000-output-token call risks the whole thing (truncation, one malformed
  field, one content-filter trip) rather than one small, independently-retryable unit.
- **No real streaming.** The frontend polls `status`/`progress` fields; nothing is delivered to the user
  until an entire call (or, for large uploads, an entire chunked-and-synthesized package) is ready. Chapter
  1 sits behind chapter 40 finishing, even though nothing about chapter 1's content actually depends on
  chapter 40.
- **A single global rate limiter is the whole app's throughput ceiling.** Every generation, chat/explain,
  and regenerate call across every user shares one process-wide rolling window
  (`ai/rateLimiter.js`, 10 RPM/250K TPM defaults) — this is why rate limits "happen frequently" under any
  real concurrent load; it's not a tuning problem, it's a single-bottleneck architecture problem.
- **AI is used for at least one genuinely non-reasoning task today**: `chatAndExplain.js`'s
  `extractImageText` calls an LLM to transcribe text out of an image — that's OCR, a solved deterministic
  problem, not something that needs a language model.
- **No document-structure tooling exists in the current stack.** `pdf-parse`/`pdfjs-dist` extract flat text
  or raw per-item positions; nothing extracts real tables, and equation/list/code detection doesn't exist as
  a deterministic capability anywhere in the pipeline — which is exactly why it used to be (and, before
  Phase 1 of this session, briefly still was) an AI call.

## Target Architecture

```
┌─────────────────────────┐         ┌──────────────────────────────────────┐
│   api  (Node/Express)   │         │        engine  (Python)               │
│   — UNCHANGED SCOPE —   │         │                                        │
│                          │  jobs   │  Stage 1: Ingest & Extract  (no AI)   │
│  auth · OAuth · Stripe   │ ──────► │  Stage 2: Structural Parse  (no AI)   │
│  billing · Resend email  │         │  Stage 3: AI Generation     (AI)      │
│  admin panel             │ ◄────── │  Stage 4: Post-process      (no AI)   │
│  StudyPackage storage    │ events  │                                        │
│  frontend API surface    │         │  owns: extraction, structuring,       │
│  SSE/WS gateway to client│         │  AI provider calls, validation,       │
└─────────────────────────┘         │  repair, formatting                    │
                                     └──────────────────────────────────────┘
```

**What moves to `engine`**: everything currently in `server/src/ai/` and `server/src/prompt/` — provider
calls, prompt composition, chunking, validation, recovery, output formatting, rate limiting, retries — plus
a genuinely new capability, deterministic structural parsing, that didn't exist before.

**What stays in `api`**: everything else. Multer receives the upload; `api` forwards the raw file bytes (or
a signed reference to them) to `engine` and gets a job id back. `api` never calls an AI provider directly
again.

### Inter-service contract

- `POST /jobs` (api → engine): `{ ownerId, packageId, sources: [{filename, bytes, mimeType}], options }` →
  `202 { jobId }`.
- Progress/results (engine → api): a pub/sub channel (Redis in production; an in-process `asyncio` event bus
  in this environment, same interface) carrying `{ jobId, event: "chapter_ready"|"section_ready"|"failed"|"done", payload }`
  events as each unit of work completes — not one bulk response at the end.
- `api` relays these events to the browser over SSE (simplest, one-directional, matches the actual need —
  no WebSocket bidirectionality is required here).
- Internal auth: a shared-secret header between the two services for this environment (no real network
  boundary to secure yet); swap for mTLS/service-mesh auth if/when this is actually deployed as two
  processes on different hosts.

## The Four-Stage Pipeline (all inside `engine`)

### Stage 1 — Ingest & Extract (deterministic, zero AI)

| Source type | Tool | Notes |
|---|---|---|
| PDF | `pdfplumber` (primary) | Gives per-character font/position data (heading detection) AND native table extraction (`page.extract_tables()`) — a real capability gap versus today's `pdf-parse`/`pdfjs-dist`, which extract flat text only. |
| DOCX | `python-docx` | Reads heading *styles* natively (Heading 1-6), same signal `mammoth`'s HTML conversion approximates today, more directly. |
| PPTX | `python-pptx` | Native title-placeholder vs. body-text distinction, same signal `officeparser` approximates today. |
| TXT/MD | passthrough → Stage 2 | Markdown is *already* structured; Stage 2 does the real work here. |
| SRT/VTT | `srt`/`webvtt-py` | Structured subtitle parsing instead of ad-hoc text handling. |
| YouTube | existing transcript-fetch logic, ported | No change in kind. |
| Scanned PDF / image with no text layer | `pytesseract` (Tesseract OCR) | **New capability** — the current app has no OCR at all; a scanned PDF today silently extracts near-nothing. |

Text cleaning (de-hyphenation, control-char/whitespace normalization) and per-user content-hash dedup port
directly from `textCleaning.js`/`services/structuredLecture.js` — that logic is already correct and has
nothing Node-specific about it.

### Stage 2 — Structural Parsing (deterministic, zero AI, the new core capability)

This is the stage that used to be `structureDetectionAi.js` (an AI call, deleted in this session's Phase 1
because nothing consumed its output) — now built for real and, this time, actually wired into generation.

- **Headings/hierarchy**: markdown AST (`mistune`) for markdown sources; font-size/style heuristics
  (ported from `layoutExtraction.js`'s approach) for PDF/DOCX/PPTX, using the richer per-item data
  `pdfplumber`/`python-docx`/`python-pptx` expose natively.
- **Code blocks**: fenced-code regex for markdown; for raw extracted text, a heuristic pass using
  `pygments.lexers.guess_lexer` (keyword/syntax density scoring) — deterministic, not perfect, but real and
  free.
- **Tables**: markdown pipe-table regex; `pdfplumber`'s native table extraction for PDF.
- **Lists**: markdown list regex / indentation heuristics for plain text.
- **Equations — flagging an open tension with the stated spec**: the instruction to "use KaTeX parsing" and
  the decision to build this service in Python are in genuine tension — KaTeX is a JavaScript library;
  running it inside a Python service means either shelling out to Node (defeats part of the point of a
  single-language service) or embedding a JS engine (`PyMiniRacer`) just to validate LaTeX syntax.
  **Recommendation**: use `pylatexenc` (pure Python, parses/validates LaTeX structurally) plus the same
  brace-balance/no-bare-`$`/no-control-character checks `sectionValidators.js`'s `validateFormula()` already
  does today — this validates *syntax*, which is all the backend needs. Actual KaTeX *rendering* already
  happens client-side in the browser today and should keep doing so; the backend was never rendering KaTeX
  itself, only asking the model to produce KaTeX-compatible syntax. If real KaTeX-the-parser is a hard
  requirement rather than "equations must be valid LaTeX," say so explicitly and this becomes a small
  Node-sidecar call from `engine` — a real option, just worth deciding deliberately rather than defaulting
  into it.
- **Definitions/concepts — an honesty flag, not deterministic in the strict sense**: pattern-based detection
  ("X is defined as...", bolded-term-followed-by-explanation) gets real candidates cheaply, but will miss
  definitions phrased unusually and occasionally flag false positives. This is a best-effort deterministic
  pass whose output feeds Stage 3 as *candidates*, not a claim that concept extraction is 100% solved without
  AI — that claim would be dishonest. Keywords get a real deterministic upgrade over today's simple
  frequency/casing heuristic via `yake` (unsupervised keyword extraction, no AI, meaningfully better output).
- **Output**: a versioned, typed document tree (`pydantic` models — `Document → Chapter → Section →
  Block[type: heading|prose|code|table|equation|list|image]`), the new representation Decision 4 called for.

### Stage 3 — AI Generation (the *only* AI-touching stage)

The structured document from Stage 2 is the input — not raw text. This is the single biggest lever in this
whole redesign: the model is never asked to infer structure again, only to explain content it's already been
handed pre-segmented and pre-labeled.

- **Per-chapter explanation/summary**: one small call per chapter (chapters are already known from Stage 2),
  fired in parallel. This is more individual calls than today's one-giant-call design, but each is far
  smaller, independently retryable, and — critically — independently *streamable*: chapter 1 can reach the
  user while chapter 12 is still generating, which today's architecture cannot do at all.
- **Quiz/flashcards/practice/true-false**: derived from Stage 2's structured concepts/definitions/examples,
  same "narrow schema, no restated rules" prompt discipline Phase 2 of this session already proved out.
- **Learning path**: reframed as **mostly deterministic** — a topological sort over chapter/prerequisite
  relationships Stage 2 already knows, not an AI call by default. A genuinely optional, narrow AI call only
  if pedagogical re-sequencing judgment beyond dependency order is explicitly wanted.
- **Provider abstraction**: ports the *design*, not just the code, of this session's Phase 5 hardening —
  timeout-then-fallback-model, network-error retry, retryable-status classification — proven this session,
  worth re-implementing faithfully in Python rather than redesigning from zero.
- **Prompt architecture**: the Phase 2 discipline (one fragment defined once, composed per call type, no
  restated JSON schema) becomes structural instead of a hand-maintained parallel `schema.js`/`rules.js`
  pair — a single Pydantic-schema-to-prompt-instructions renderer generates the "here is the exact JSON
  shape" section of every prompt directly from the same schema `Stage 4` validates against, so schema and
  prompt instructions can never drift out of sync (a real bug class today, since `prompt/schema.js` and
  `ai/pipeline/packageValidator.js` are two independent hand-written things that happen to agree).

**Honest tradeoff to name explicitly**: "minimize AI calls" and "stream results as soon as possible" pull in
opposite directions — fewer/bigger calls vs. many/small parallel calls. Given this redesign's stated priority
order (Speed #1, Reliability #2, Cost #3, Quality #4), this proposal resolves that tension toward more,
smaller, parallel calls. Total call *count* per upload will likely rise; total *tokens* should still fall,
because structure/hierarchy tokens are eliminated entirely and per-call rule/schema overhead is shared
against a much smaller content window each time — but this is a real tradeoff, not a free lunch, and is
called out here rather than glossed over.

### Stage 4 — Post-process (deterministic, zero AI)

Direct ports of this session's own proven Phase 3 (`outputFormatter.js` → Python `regex` module for
Unicode-aware emoji stripping, same fence-aware markdown normalization) and existing
`jsonRepair.js`/`packageValidator.js`/`recoveryManager.js` logic (`json_repair` package exists in Python;
the LaTeX-escape-fixing heuristic and soft-validate/recover-per-section philosophy port directly, unchanged
in design).

## AI Call Inventory: Before → After

| | Today | Redesigned |
|---|---|---|
| Structure/chapter detection | AI call in the model's head, hidden inside the TEACHING prompt | Zero — Stage 2, deterministic |
| Content classification (definition/formula/code/...) | Was a dedicated AI call (`structureDetectionAi.js`), removed in this session's Phase 1 for lack of a consumer | Zero — Stage 2, deterministic (now with a real consumer: Stage 3) |
| Keyword extraction | Frequency/casing heuristic (already non-AI) | `yake`, a genuinely better non-AI heuristic |
| Image text transcription (`extractImageText`) | AI call (a model doing OCR) | Zero — Tesseract OCR (Stage 1); AI reserved for describing genuinely visual (non-text) content only, if that's wanted |
| Chapter explanations | 1 large call producing all chapters at once | N small parallel calls, one per chapter |
| Quiz/flashcards/practice/true-false | 1 deferred call, distilled-summary input | Same shape, smaller/more precise input (structured concepts, not prose) |
| Learning path | Generated as part of the assessment call | Deterministic topological sort by default; AI only if explicitly opted into |

## Performance & Scaling Design

- **Queue**: Python `RQ` (Redis Queue) — simpler operational model than Celery for this workload (no
  complex routing/scheduling needs). Interface designed now; backed by an in-process `asyncio` queue in this
  environment (mirrors today's `jobQueue.js`'s own "in-process now, durable later" posture, generalized
  across the service boundary) until real Redis infra exists to point it at.
- **Streaming**: per-chapter Stage 3 completion → pub/sub event → SSE to the browser. The single largest
  perceived-speed improvement available, and structurally impossible in today's single-big-call design.
- **Caching**: Stage 1+2's structural parse result is cached independently of Stage 3's AI output (keyed by
  the same per-user content hash already in use) — a regenerate/retry never re-runs extraction or parsing,
  only the AI stage that actually needs to re-run.
- **Rate limiting**: per-provider, per-API-key token buckets, replacing today's single global gate — the
  direct fix for "rate limits happen frequently," which today is a single-bottleneck architecture problem,
  not a tuning problem.
- **Provider failover**: extends this session's Phase 5 timeout→fallback-*model* pattern to also fail over
  across *providers* (Gemini → OpenRouter), not just models within one provider.

## Error Handling

Direct continuation of the validate-soft / recover-per-section philosophy already proven in this codebase —
now the *natural* unit of work rather than a pass bolted onto a monolithic response, because chapters already
generate as independent, parallel, individually-retryable units (Stage 3's own design, not a separate
recovery layer on top of it). One chapter failing every retry attempt marks that chapter unavailable and
ships the rest of the package — never discards the whole thing.

## What This Does *Not* Do (explicitly out of scope for this proposal)

- Provisioning real Redis/queue infrastructure, containers, or a CI/deployment pipeline — per Decision 5,
  architected for, not built, since there's nowhere to run it in this environment.
- Touching `api`'s auth, billing, OAuth, email, or admin surfaces in any way.
- Claiming deterministic definition/concept extraction is complete or perfect — flagged honestly above as a
  best-effort pass, not a solved problem.
- Deciding the KaTeX-vs-`pylatexenc` question unilaterally — flagged above as a real, named tension in the
  original spec (KaTeX is JS; the chosen service language is Python) with a recommendation, not a silent
  substitution.

## Estimated Impact (honest ranges, not fabricated precision — actual numbers require building and measuring)

- **Tokens**: structure-inference tokens (a real but currently invisible cost inside every generation call)
  drop to zero. Per-call rule/schema overhead shrinks further via the shared schema-to-prompt renderer.
  Total tokens per upload should fall meaningfully even though call *count* rises, because today's single
  ~33K-character system prompt is paid in full on every call regardless of how much of the source it's
  covering.
- **Latency (perceived)**: first content visible to the user drops from "entire package" to "first chapter,"
  roughly proportional to 1/(chapter count) of today's single-call time, once streaming is wired end-to-end.
- **Reliability**: single points of failure (one big call; no retry at all on the single-call path until
  this session's Phase 6 fix) become N independent, individually-retryable units — a structural reliability
  improvement, not just a bigger retry budget.
- **Cost**: net direction is down (eliminated structure-inference AI work, eliminated OCR-via-LLM, smaller
  per-call prompts), but the exact number depends on the final call-count/size balance in Stage 3 and can't
  be honestly quoted as a percentage before it's built and measured against real uploads.

## Delivery Sequencing (high level — the real task-by-task plan comes after this proposal is approved)

Mirrors how this session's Phase 1-6 work was structured — decomposed into independently-shippable
sub-projects, each getting its own spec → plan → implementation cycle, in dependency order:

1. `engine` service skeleton + inter-service job contract (lowest risk, unblocks everything else).
2. Stage 1 (extraction, largely ported) + Stage 4 (validation/repair/formatting, directly ported from this
   session's own proven Node code) — de-risked first since the logic already exists and is proven.
3. Stage 2 (structural parsing) — the genuinely new capability.
4. Stage 3 (AI orchestration + the new prompt architecture).
5. Streaming (SSE end-to-end) and the queue abstraction (in-process now, Redis-ready interface).
6. Cut `api` over to call `engine`; retire `server/src/ai/` and `server/src/prompt/` once `engine` is at
   parity and verified against real uploads.
