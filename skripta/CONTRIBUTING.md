# Contributing to LectureAI

This is a quick-start for a human contributor. The full technical detail lives in three `CLAUDE.md` files —
this document points at them rather than duplicating them, so there's one source of truth per topic:
[`CLAUDE.md`](CLAUDE.md) (whole-project context), [`client/CLAUDE.md`](client/CLAUDE.md) (frontend),
[`server/CLAUDE.md`](server/CLAUDE.md) (backend). Read the one that matches where you're working, plus the
root one, before making changes.

## Local setup

```
git clone <repo>
cd skripta
cp server/.env.example server/.env   # fill in real values — see the file's own comments
npm install --prefix server
npm install --prefix client
npm run dev                           # from the repo root — runs client + server together
```

**The gotcha that will cost you 20 minutes if you don't know about it**: the Vite dev server proxies `/api`
to `http://localhost:3000`. If you run `npm run dev` from `client/` alone instead of the repo root, the
backend won't be running and every API call fails with `ECONNREFUSED`. Either run from the root, or start
`server/` yourself first (`npm run dev --prefix server`).

Minimum to boot the server at all: `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET` in `server/.env` (any
random string works locally — `openssl rand -hex 48`). Everything else (Stripe, OAuth, OpenRouter, Resend)
is optional at boot; its absence just disables that one feature with a warning, not a crash.

## Project layout

Two independent npm projects orchestrated from the repo root for local dev only — not a workspace/monorepo,
no shared `package.json`. See the root `CLAUDE.md`'s "Project Structure" section for the full breakdown of
`client/src/` and `server/src/`.

## Running tests

```
npm test --prefix server        # Vitest — the only test suite in the repo (client has none yet)
```

No test runner, linter, or formatter is configured for the client — match existing code style by hand. If
you're adding a new server-side feature, see `server/CLAUDE.md`'s existing test files
(`routes/auth.test.js`, `routes/packagesPagination.test.js`, etc.) for the established conventions:
`mongodb-memory-server` for a real isolated database, `supertest` against the real `app.js` (not a
reimplementation of route logic), and a comment explaining *why* a test exists when the answer isn't
obvious from its name.

## Before opening a PR

1. **Run the server test suite** (`npm test --prefix server`) — it must pass. There's no CI-blocking lint
   step (none exists), but `.github/workflows/ci.yml` does run this test suite plus a full client build on
   every push.
2. **Run the secret scanner** if you're not sure whether something you staged looks like a credential:
   `node scripts/scan-staged-secrets.mjs` (also runs automatically as a pre-commit hook once
   `scripts/setup-git-hooks.mjs` has configured `core.hooksPath` — see that script if hooks aren't firing).
3. **For a frontend change**, actually run it (`npm run dev`) and check it in a browser — light/dark mode,
   mobile width, and the loading/empty/error states described in `client/CLAUDE.md`'s "Page Standards"
   section. No visual regression tooling exists yet, so this is manual.
4. **Match the existing code's shape**, not just its style. This codebase has deliberate, established
   patterns — a routes → services architecture on the backend (`server/CLAUDE.md`), small reusable prompt
   fragments (`server/src/prompt/rules.js`), a shared callout/InfoCard system on the frontend
   (`client/CLAUDE.md`). Extend those before introducing a parallel way of doing the same thing.

## Commit messages

No enforced convention, but recent history favors `type: short description` (`feat:`, `fix:`, `docs:`,
`refactor:`) with the *why* in the body when it isn't obvious from the diff — `git log --oneline` is the
best reference for the house style.

## Where task tracking lives

[`production_tasks.md`](production_tasks.md) at the repo root is the actively-maintained production-
readiness audit and task list — check it before starting new work to avoid duplicating something already
tracked (or already done; every completed item has a dated status note explaining what changed and why).
