# Environment Separation (dev / staging / production)

**Honest scope of this document**: it defines the environment-separation *model* this app should follow,
using the Docker/CI infrastructure that already exists. Actually standing up a staging host is a hosting
decision (which provider, which region, what it costs) that needs the app owner's own action — the same
category as rotating leaked credentials or buying a production domain — so it isn't done here. What's
below is the checklist to follow once that decision is made.

## The model

Three environments, differentiated entirely by environment variables and target infrastructure — never by
a code branch or a `NODE_ENV`-gated code path beyond what already exists (`NODE_ENV=production`'s existing,
narrow effects: cookie `Secure` flag, debug-link suppression, and the boot-time hard-fail checks in
`server/src/index.js`).

| | Dev (local) | Staging | Production |
|---|---|---|---|
| `NODE_ENV` | `development` | `production` | `production` |
| MongoDB | `docker-compose.yml`'s local `mongo` service, or a bare local install | A separate, dedicated instance/cluster — **never** a copy of the production database with real user data in it | The real database, with a tested backup/restore process (see [`docs/database-backup-strategy.md`](database-backup-strategy.md)) |
| Stripe | Test-mode keys | Test-mode keys (same as dev, or a second test-mode key pair if you want staging billing traffic isolated from local dev's) | Live-mode keys |
| `CLIENT_ORIGIN` / `CLIENT_URL` | `http://localhost:5173` | The staging domain | The real production domain |
| `DEBUG_AUTH_LINKS` | Fine to enable | Should stay `false` — staging should exercise the real email path, not the debug bypass | Must be `false` — the server hard-fails at boot otherwise |
| `RESEND_API_KEY` | Optional (falls back to console-logging emails) | Set, but consider a Resend test mode / a dedicated staging sending domain so staging traffic doesn't affect production sender reputation | Set, real sending domain with verified SPF/DKIM/DMARC |
| OpenRouter | Real key, real (small) spend | Real key — staging AI calls still cost money, there's no separate "test mode" for an LLM API | Real key |
| Deploy trigger | Manual (`docker compose up --build` locally) | Every merge to `main` (once CI/CD exists — see the "Set up automated deployment" task) | Manual promotion from a verified staging build, or a tagged release — never a direct push |

## Promotion process (once staging infrastructure exists)

1. Merge to `main` → CI (`.github/workflows/ci.yml`) runs the server test suite and the client production
   build. A red CI run blocks promotion.
2. Deploy the resulting image(s) to staging (see [`DEPLOYMENT.md`](../DEPLOYMENT.md) for the container-level
   mechanics — the same Docker images are used for staging and production, only the environment variables
   and target infrastructure differ).
3. Smoke-test the real user-facing flows against staging: register → verify → generate a small study
   package → checkout (test-mode) → cancel. This app has no E2E test suite yet (tracked separately in
   `production_tasks.md`'s Testing category), so this is a manual pass until that exists.
4. Promote the same image (not a rebuild — rebuilding risks staging and production silently diverging) to
   production.

## Why this matters now, even with no staging host yet

Two things already in this repo assume this separation exists and should not be worked around:

- `server/src/index.js`'s boot-time hard-fails (`NODE_ENV=production` + `DEBUG_AUTH_LINKS=true`, or missing
  `CLIENT_ORIGIN`) exist specifically to catch a dev-configured environment variable set accidentally
  leaking into a production boot — they're the safety net for exactly the mistake this document is trying
  to prevent by being explicit about what differs per environment.
- `docker-compose.yml`'s `mongo` service is explicitly commented as local-dev-only (no replica set, no
  backup automation) — using it, or anything shaped like it, for staging or production data is a direct
  contradiction of that comment and of [`docs/database-backup-strategy.md`](database-backup-strategy.md).
