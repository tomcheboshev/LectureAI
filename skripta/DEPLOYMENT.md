# Deployment Guide

Honest baseline: this repo has no CI/CD pipeline, no infrastructure-as-code, and no chosen hosting provider
(see the root [`CLAUDE.md`](CLAUDE.md)'s maturity note). What exists is a working Docker build for both
apps and a `docker-compose.yml` for **local dev/staging parity** — this guide documents that path and is
explicit about what it does *not* give you for a real production deployment.

## 1. Prerequisites

- Docker + Docker Compose (for the path documented here), or Node 20+ and a reachable MongoDB instance if
  running the two processes directly.
- Real values for every environment variable in [`server/.env.example`](server/.env.example) — copy it to
  `server/.env` and fill it in. At minimum, `JWT_ACCESS_SECRET`/`JWT_REFRESH_SECRET` are required for the
  server to boot at all (`openssl rand -hex 48` for each, and they must be different from each other).
- A provisioned Stripe account (products/prices via `server/scripts/stripe-setup.mjs`) if billing is enabled.
- A MongoDB instance you control the backup/restore story for — see
  [`docs/database-backup-strategy.md`](docs/database-backup-strategy.md) before going live with real user
  data; `docker-compose.yml`'s `mongo` service has no replica set and no backup automation, it's a local
  dev convenience only.

## 2. Local dev / staging with Docker Compose

```
cp server/.env.example server/.env   # then fill in real values
docker compose up --build
```

This starts three containers: `mongo` (single-node, no replica set), `server` (Express API on :3000), and
`client` (nginx serving the prerendered/SSR-built client on :8080, reverse-proxying `/api/*` to the server
container — see `client/nginx.conf`). The app is reachable at `http://localhost:8080`.

`docker-compose.yml` itself carries a comment to this effect, repeated here because it matters: **this
topology is not a production deployment manifest on its own.** No TLS termination, no Mongo replica set, no
secrets manager, no autoscaling, no multi-instance support (see the two gaps in section 4). Treat it as the
starting point for a real deployment, not the deployment itself.

## 3. What "production" actually requires beyond `docker compose up`

- **TLS**: terminate HTTPS somewhere in front of the `client` container (a real reverse proxy/load balancer,
  or a managed platform's built-in TLS) — nothing in this repo does this today.
- **Secrets**: `server/.env`'s values need to come from your platform's real secret storage, not a file
  sitting in a container image or a plain env-file mounted at runtime long-term. See the (currently
  unaddressed) "Move secrets to a real secrets manager" task in `production_tasks.md`'s DevOps category.
- **`NODE_ENV=production`** must be set explicitly — several security-relevant defaults (cookie `Secure`
  flag, debug-link suppression) key off this, and the server now hard-fails at boot if `NODE_ENV=production`
  while `DEBUG_AUTH_LINKS=true` or `ALLOW_INSECURE_COOKIES=true` is also set, specifically to prevent this
  misconfiguration from reaching production silently.
- **`CLIENT_ORIGIN`** must be set to the real frontend origin (locks down CORS) — the server also hard-fails
  at boot if this is missing while `NODE_ENV=production`.
- **A real MongoDB deployment** (replica set at minimum, ideally a managed service like Atlas) — the
  `docker-compose.yml` `mongo` service is single-node.
- **`STRIPE_WEBHOOK_SECRET`** from the real webhook endpoint registered against your production URL (not
  the Stripe CLI's local-forwarding secret) — without it, billing state never syncs from Stripe to the app.

## 4. Two scaling gaps you will hit before anyone else does

Both are documented ADRs, not surprises:

- **[`docs/adr/0001-durable-job-queue.md`](docs/adr/0001-durable-job-queue.md)** — background generation runs
  on an in-process priority queue with no cross-restart durability and no support for more than one server
  instance. **Do not run more than one `server` replica** until this is addressed (BullMQ + Redis is the
  proposed fix) — a second instance would silently duplicate/lose in-flight generation jobs.
- **[`docs/adr/0002-avatar-object-storage.md`](docs/adr/0002-avatar-object-storage.md)** — user avatars are
  the one thing persisted to local disk (`server/uploads/avatars/`). `docker-compose.yml` uses a named
  volume so avatars survive a container *recreation*, but this still does not survive or share across
  multiple instances. Move to S3-compatible object storage (proposed in the ADR) before scaling beyond one
  instance.

## 5. Health checks and graceful shutdown (already implemented — wire your orchestrator to them)

- `GET /api/health` returns `200 {ok:true, db:"connected"}` when Mongo is actually reachable
  (`mongoose.connection.readyState === 1`), `503` otherwise — point your load balancer's/orchestrator's
  liveness or readiness probe at this, not an unconditional "server process is running" check.
- The server handles `SIGTERM`/`SIGINT`: stops accepting new connections, lets in-flight requests finish,
  closes the Mongo connection, then exits (with a 15s force-exit timer as a backstop). Give your
  orchestrator's shutdown grace period at least that long before it sends `SIGKILL`.
- Both Dockerfiles declare a `HEALTHCHECK` directive pointing at the above.

## 6. One-time setup scripts (`server/scripts/`)

Run these manually against a target environment — none of them run automatically:

- **`stripe-setup.mjs`** — provisions the Stripe Product/Prices/Billing-Portal configuration. Run once per
  Stripe environment (test and live are separate runs against separate API keys); paste the resulting price
  IDs into that environment's `server/.env`.
- **`grant-admin.mjs`** — the only way to create an admin user; there is no self-serve admin-promotion
  endpoint by design. Run it against the target database after the first real account exists.

## 6b. Database migrations (`server/migrations/`)

Schema changes are tracked via `migrate-mongo` rather than one-off scripts. Against a fresh database there's
nothing pending to run, but any environment being brought up from an existing dataset should run
`npm run migrate:up` (from `server/`) as part of its deploy step, and `npm run migrate:status` is a safe way
to check what's pending before promoting an environment. See `server/CLAUDE.md`'s "Database Migrations"
section for how to add a new one going forward.

## 7. Deploying an update

There is no automated deployment pipeline in this repo. The manual sequence:

1. `docker compose build` (or your platform's equivalent image build step) against the new commit.
2. Confirm `server/.env` still has every required variable for the new commit (diff against
   `server/.env.example` if a new one was added).
3. Roll the `server` container first, then `client` — watch `GET /api/health` return `200` before
   considering the server side complete. The graceful-shutdown handling above means a rolling restart
   should not drop in-flight requests, but confirm this against your specific orchestrator.
4. Because there's no durable job queue yet (section 4), any generation job in flight on the outgoing
   `server` instance at restart time gets marked `failed` by `reconcileStrandedJobs()` on the next boot,
   not silently lost — but the user does see a failed generation and needs to retry. Time deploys around
   low-traffic windows until the durable-queue migration lands.

## 8. Rollback

No automated rollback exists. The manual procedure: redeploy the previous image tag (or `git checkout` the
previous commit and rebuild), then restart the `server`/`client` containers the same way as a forward
deploy. Because there's no formal migration framework (section 6), a rollback that crosses a schema change
needs the reverse migration written and run by hand — plan for this explicitly on any deploy that changes a
Mongoose schema in a backward-incompatible way.

## 9. Pre-launch checklist

`production_tasks.md`'s "Launch Checklist" section is the authoritative, actively-maintained list of what
still needs a human's action before this app can honestly be called production-ready (credential rotation,
live Stripe keys, DNS/email records, legal copy, and more) — check it, not this document, for the current
state of that list.
