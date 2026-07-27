# LectureAI — AI Study Package Generator

Upload lecture material (transcript, YouTube link, or multiple files — PDF/PPTX/DOCX/TXT/MD/SRT/VTT/images)
→ get a complete, subject-adaptive study package: chapter-by-chapter summary, core concepts, study notes, a
quiz, flashcards, interactive practice tasks (deterministic, zero-AI-call answer checking), true/false
questions, and a gamified learning path. Subject-specific widgets (a code playground, Mermaid diagrams) are
only generated when the material actually warrants them.

**Stack:** Vue 3 (Vite, Pinia, Tailwind v4) · Express · MongoDB (Mongoose) · OpenRouter (AI) · Stripe
(billing) · Resend (email) · JWT + OAuth (Google/GitHub) auth

```
skripta/
├── server/          Express API — see server/CLAUDE.md for the full architecture breakdown
│   └── src/
│       ├── index.js / app.js   bootstrap (index.js) vs. the configured Express app (app.js, importable by tests)
│       ├── routes/             HTTP layer (auth, oauth, packages, billing, admin/*, ...)
│       ├── models/             Mongoose schemas (User, StudyPackage, Invoice, AiUsage, ...)
│       ├── middleware/         auth, adminAuth, csrf, subscription gating
│       ├── services/           business logic — auth/, billing/, analytics/, admin/
│       ├── ai/                 provider abstraction (OpenRouter) + generation pipeline
│       ├── prompt/              prompt composition (rules.js, schema.js, builders.js, ...)
│       └── scripts/             one-off/maintenance scripts (stripe-setup, grant-admin, ...)
└── client/          Vue 3 SPA — see client/CLAUDE.md for the full architecture breakdown
    └── src/
        ├── pages/        Landing, Login/Register/Reset, Dashboard, Upload, StudyPackage (tabbed),
        │                 Settings, Sessions, Support, marketing pages, admin/*
        ├── stores/       auth, billing, theme, locale, toast, upgrade (Pinia)
        ├── components/   QuizPlayer, FlashcardDeck, LearningPathMap, CodeExample, InfoCard, ui/, admin/, marketing/
        └── locales/      en.js / mk.js (full UI translation; generated study content is always English)
```

`server/CLAUDE.md` and `client/CLAUDE.md` are the authoritative, actively-maintained architecture docs for
each half — this file is a quick-start pointer, not a replacement for them. If something here ever seems to
disagree with the code or with those files, trust the code.

## Setup

Requirements: Node 18+, MongoDB running locally (or an Atlas URI), an [OpenRouter API key](https://openrouter.ai/keys).
Optional (each degrades gracefully if unset — see `server/.env.example`): Stripe keys (billing), Resend API
key (transactional email — falls back to console-logging), Google/GitHub OAuth credentials.

### 1. Install + configure

```bash
npm run install:all     # installs server/ and client/ dependencies
cd server
cp .env.example .env
# edit .env: set OPENROUTER_API_KEY, and generate two DISTINCT secrets with
# `openssl rand -hex 48` for JWT_ACCESS_SECRET and JWT_REFRESH_SECRET — the
# server refuses to start without them
cd ..
```

### 2. Run

```bash
npm run dev              # starts the API (:3000) and the client (:5173) together
```

Open http://localhost:5173, register an account, click **+ New package**.

The client's Vite dev server proxies `/api/*` to `http://localhost:3000` (see
`client/vite.config.js`) — if you ever see a Vite "http proxy error ECONNREFUSED"
for an `/api/*` request, it means the backend isn't running. `npm run dev` from
the repo root always starts both together so this can't happen; running only
`cd client && npm run dev` on its own will reproduce the error, since nothing
is listening on :3000 in that case. If you prefer separate terminals/logs, you
can still run each side individually:

```bash
cd server && npm run dev   # API on http://localhost:3000
cd client && npm run dev   # app on http://localhost:5173
```

### 3. Run with Docker (optional)

```bash
docker compose up --build   # app at http://localhost:8080
```

See `docker-compose.yml` — local dev/staging parity only (no replica set, no TLS termination, no secrets
manager); not a production deployment manifest on its own.

### 4. Tests

```bash
cd server && npm test    # Vitest — unit + integration tests (mongodb-memory-server, supertest)
```

No client-side test suite or linter exists yet in either project.

## Accounts, billing & email

- Full JWT auth: register/login/logout, rotating-refresh-token sessions (max 10 concurrent, listed and
  individually revocable), forgot/reset password, email verification, change password/email, account
  deletion (30-day soft-delete with reactivate), Google/GitHub OAuth (fresh login or linking to an
  already-logged-in account).
- **Stripe is fully wired up**: Checkout, the Billing Portal, webhooks (subscription lifecycle, invoices,
  refunds, disputes), 4 self-serve price tiers (monthly/annual × standard/student) plus a sales-led
  Enterprise tier, and a referral-coupon system. `STRIPE_WEBHOOK_SECRET` must be set for any of this to
  actually sync — see `server/.env.example`.
- **Resend is fully wired up** for transactional email (verification, password reset, payment/subscription
  lifecycle notices) — falls back to logging the email content to the console when `RESEND_API_KEY` is
  unset, which is normal and expected for local development.
- Three plans (free/pro/enterprise) gate package count, files per package, and max file size — see
  `server/src/services/subscription.js`.
- Every study package, quiz attempt, and invoice is ownership-scoped to its owning user — covered by an
  automated regression test suite (`server/src/routes/*.test.js`).

## How generation works

1. Prompts are composed from small, named fragments (`server/src/prompt/{rules,schema,counts,examples,builders}.js`)
   rather than one monolithic prompt string — the model classifies the material's subject as the first step
   of its own reasoning and only fills subject-specific fields (e.g. a chapter's `code_examples`) when the
   material actually warrants it.
2. Generation is asynchronous: `POST /api/packages/generate|from-youtube|from-files` creates the package
   immediately (`status: "queued"`) and returns 202; a background job (an in-process priority queue — Pro
   jobs run ahead of Free ones) extracts text, calls the AI provider through the provider abstraction
   (`server/src/ai/provider/`, Gemini by default, OpenRouter selectable), and saves the result, updating
   `status`/`progress` for the frontend to poll (`GET /api/packages/:id`).
3. Only the TEACHING half (summary/core_concepts/study_notes) generates at upload time — a package is
   readable as soon as that one call finishes. The ASSESSMENT half (quiz/flashcards/practice tasks/
   true-false) is generated separately, on demand, the first time the user opens a tab that needs it,
   derived from the already-generated summary rather than the raw material again
   (`POST /api/packages/:id/generate-assessment`). Large multi-file inputs instead go through a chunked
   path: per-source chapter generation, then a teaching-only synthesis pass.
4. Every AI response is soft-validated per section (a bad section is recorded, never thrown) and
   automatically repaired via a targeted single-section regeneration — a flaky response never costs the
   whole package.
5. Practice-task answer checking is 100% deterministic client-side code (scored key-term matching) — the AI
   only writes `expected_answer`/`key_terms` once, at generation time; no AI call happens while a student is
   answering.

## Notes

- Model is configurable via `OPENROUTER_MODEL`/`OPENROUTER_FALLBACK_MODEL` in `.env`.
- Transcript limits: min 50 chars, max 400k chars (combined across files for multi-file uploads).
- Uploaded files are never stored as raw blobs (no object storage is configured) — only their extracted text
  is persisted, indefinitely, alongside filename/type/order for future regeneration. The one exception is
  user avatars, which are written to local disk — see `docs/adr/0002-avatar-object-storage.md` for the known
  scaling gap this creates.
- The in-process background job queue does not survive a restart and does not coordinate across multiple
  server instances — see `docs/adr/0001-durable-job-queue.md`.
- To deploy: either `docker compose` (see above, dev/staging parity, not a full production manifest) or
  manually — `cd client && npm run build`, serve `client/dist` statically (or set `SERVE_CLIENT=true` and
  let the API process serve it directly), point it at the API origin, and set `CLIENT_ORIGIN`/`CLIENT_URL`
  in the server's `.env` for production CORS/email-link generation. See `production_tasks.md` for the full
  pre-launch checklist (secrets, CI, monitoring, legal, etc.) before treating this as production-ready.
