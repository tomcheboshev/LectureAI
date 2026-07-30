# Retry / JSON Strategy Refinement — Design Spec

## Context

Phase 5 of the AI Pipeline Optimization redesign. Phases 1-4 (dead AI call removal, prompt compression,
deterministic output post-processor, chunking improvements) are complete on branch `ai-pipeline-optimization`.

## Goal

The task's success criteria ask for "different retry behavior for: timeouts, provider errors, rate limits,
invalid JSON, network errors." Re-reading `provider/openrouter.js`/`gemini.js` and the three retry loops in
`ai/generation/` (`chunkedGeneration.js` x2, `sectionGeneration.js`) turned up one real bug and one real gap
— not a full rewrite, since most of this differentiation already exists correctly (see Current State).

## Current State (verified against actual code)

Already correctly differentiated, untouched by this phase:
- **Timeout**: never retried against the same model (`withRetry` breaks immediately on `err.timedOut`);
  `chatComplete` falls back to a different configured model exactly once instead.
- **Quota exhaustion**: marked `permanent`, never retried, short-circuits every other in-flight/queued chunk
  via the shared `abortState` pattern.
- **429/5xx (rate limit / provider errors)**: retried with backoff inside `withRetry`, honoring the API's
  `Retry-After` header when present, capped at 60s.
- **4xx other than 429**: marked `permanent`, never retried (retrying an identical malformed/unauthorized
  request can't succeed).

Two real issues found:
1. **Bug: a raw network failure (DNS failure, connection reset, `ECONNREFUSED`) is never retried at all.**
   `fetchJson` in both `openrouter.js` and `gemini.js` only special-cases `TimeoutError`/`AbortError` in its
   catch block; any other thrown error (Node/undici surfaces a connection-level failure as a plain
   `TypeError: fetch failed` with a `.cause`, distinct from both a timeout and an HTTP error response) falls
   through to a bare `throw err`, with no `.status`, `.permanent`, or `.timedOut` set. `withRetry`'s check
   `!RETRYABLE_STATUSES.has(err.status)` then evaluates `RETRYABLE_STATUSES.has(undefined)` → `false` → `!false`
   → `true` → gives up on the very first attempt, logging "failed... giving up" without ever retrying — for
   exactly the class of error that's most classically transient and most likely to succeed on a second try.
2. **Gap: an invalid-JSON retry resends the byte-identical prompt.** Confirmed by Phase 1's research and by
   reading the three retry loops directly — `generateChunkChapters`, `generateSynthesisHalf`, and
   `regenerateSectionCore` all retry a JSON-parse failure by re-issuing the same system+user message a second
   time, with no acknowledgment that the previous attempt actually failed. If the failure mode is systematic
   (e.g. the model consistently under-escapes one LaTeX macro), an identical retry has a real chance of
   reproducing the identical failure.

## Decisions

**1. Fix the network-error retry bug.**
`fetchJson` (both providers) tags a connection-level failure (`err instanceof TypeError` — Node/undici's
signature for "the request never reached an HTTP response," e.g. DNS/connection/TLS failure — or an error
carrying `.cause`) with `e.networkError = true` before rethrowing, distinct from both `e.timedOut` (request
was sent, no answer in time) and an HTTP status error (request completed, server said no). `withRetry`
(shared by both providers) treats `err.networkError` as retryable with the same exponential backoff as a
5xx, instead of the `RETRYABLE_STATUSES.has(undefined)` false negative that silently swallowed every retry
today.

**2. A JSON-invalid retry gets one corrective line, not a byte-identical resend.**
A new `JSON_RETRY_CORRECTION` string (`ai/generation/callAi.js`, alongside the other shared call-plumbing
constants) is appended to the user message **only** on a retry attempt whose *previous* attempt failed with
a genuine parse error (`err.invalidJson === true`) — not a truncation (that needs more output room, not a
format reminder) and not an HTTP/network/timeout failure (those need no prompt change at all). Each of the
three retry loops already tags its own parse-failure errors (`chunkedGeneration.js`'s two call sites already
distinguish truncated-vs-invalid via `isTruncated(response)`; `sectionGeneration.js` gains the same
try/catch around `extractJson` it was missing, tagging every parse failure there as `invalidJson` since this
file has no truncation detection to disambiguate against).

## Non-Goals

- Any change to the job queue, rate limiter, or model-fallback-on-timeout logic — all already correctly
  scoped and untouched.
- A shared/unified retry-loop abstraction across the three call sites — their retry loops are already
  near-identical in shape but differ in what they call and how they log; forcing them into one shared
  function is a larger refactor with its own risk, not something this phase's two targeted fixes need.
- Retrying a 4xx (other than 429) or a genuinely malformed request — still correctly `permanent`, untouched.

## Testing / Verification Approach

- New `server/src/ai/provider/openrouter.test.js` (this file had no tests before) covering `withRetry`
  directly: a function that fails with `networkError: true` twice then succeeds is retried and eventually
  returns; a function that fails with a non-retryable status gives up immediately; a function that fails
  with `timedOut: true` is never retried; `Retry-After` is honored when present on a retryable status.
- `chunkedGeneration.js`/`sectionGeneration.js` gain no new dedicated test file in this phase (neither had
  one before Phase 4's `chunking.test.js`, and mocking their full `callAi` retry loop end-to-end would mean
  re-deriving most of `fullGeneration.test.js`'s existing mocking pattern for marginal gain) — the
  correction-string application itself is exercised via `withRetry`'s tests plus manual code reading; if a
  future phase adds fuller integration tests for these files, the correction behavior should be covered
  then.

## Impact Summary

- A transient network blip (which is common on a background job queue that fires potentially dozens of
  calls) no longer permanently fails a generation after exactly one attempt.
- A retry that follows a genuine JSON parse failure has a real chance of avoiding the same failure mode
  instead of blindly repeating it.
