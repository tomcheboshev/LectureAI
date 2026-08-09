# Deployment

This document states the current deployment constraints for LectureAI/Skripta, per
`PRODUCTION_AUDIT.md` (P0-3). Read this before deploying — it is a **hard requirement**, not a
recommendation.

## Hard constraint: exactly one `server/` instance

**Do not run more than one instance of the `server/` process at a time.** No load balancer fanning
out to multiple API replicas, no autoscaling group, no Kubernetes `replicas: 2+` for this
Deployment. This is not a performance tuning choice — running 2+ instances **will** cause data
corruption and double AI billing, because several pieces of the backend keep their state in a
single process's memory, with no coordination across processes:

| Component | File | What breaks with 2+ instances |
|---|---|---|
| Background job queue | `server/src/services/jobQueue.js` | Each instance has its own queue. A job enqueued on instance A is invisible to instance B; a restart of A silently drops whatever was queued there. |
| AI provider rate limiter | `server/src/ai/rateLimiter.js` | Each instance independently tracks its own RPM/TPM window. Two instances can each admit requests "within budget" while jointly exceeding the provider key's real limit — the actual failure mode this limiter exists to prevent. |
| Per-user mutex (package-count / AI-quota races) | `server/src/utils/mutex.js` | Only serializes within one process. Two instances can both pass a "count then create" or "count then increment" check for the same user at the same moment — see `assertPackageLimit`/`services/aiQuota.js`. |
| Boot-time job reconciliation | `server/src/services/reconcileJobs.js` | Runs on every instance's boot. On instance B's boot, it would "reconcile" (reset/re-enqueue) jobs that are actually still legitimately in flight on instance A. |
| Background recovery sweep | `server/src/services/recoverySweep.js` | Every instance runs its own 10-minute sweep independently, each capable of claiming and re-generating the same package — duplicate, double-billed AI work. |
| Hourly maintenance (`purgeExpiredDeletions`, `purgeDeletedPackages`) | `server/src/index.js` | Runs redundantly per instance — harmless on its own (idempotent deletes) but wasted work, and a sign the same "one process, `setInterval`" pattern is used elsewhere without instance coordination. |
| Avatar storage | `server/src/services/auth/avatars.js`, `server/uploads/` | Local disk. A second instance (or an instance on a different host/container) has no access to avatars uploaded through the first. |

These are documented as the intended near-term fixes in `docs/adr/0001-durable-job-queue.md`
(durable queue — BullMQ + Redis) and `docs/adr/0002-avatar-object-storage.md` (S3-compatible object
storage). Both are **proposed, not implemented** — do not assume either exists. Until that work
lands (see `PRODUCTION_AUDIT.md` §8, P2-1..P2-3), single-instance is the only supported topology.

`client/` (the static SPA, served by nginx per `client/Dockerfile`) has none of these constraints
and can be scaled/CDN'd freely — this restriction is `server/` only.

## What "single instance, safely" means in practice

One `server/` process, kept alive by a supervisor that (a) restarts it on crash/exit and (b) uses
the app's own health endpoint to know when to do so:

- **Health endpoint**: `GET /api/health` — checks real MongoDB connectivity (not just "the process
  is running"), returns `200 {ok:true, db:"connected"}` or `503 {ok:false, db:"disconnected"}`.
  Point your platform's health check / uptime monitor at this.
- **`docker-compose.yml`** now wires a Docker `healthcheck` on the `server` service against this
  endpoint, alongside its existing `restart: unless-stopped`. Two caveats worth knowing:
  - `docker-compose.yml` is explicitly documented (in its own header comment) as **local/staging
    parity, not a production manifest** — no Mongo replica set, no TLS termination, no secrets
    manager. Don't run it as-is in production; use it as a reference for the required
    environment/health-check shape.
  - Plain `docker compose up` (not Swarm/Kubernetes) restarts a container on **exit**, but does
    **not** automatically restart a container that's merely reported `unhealthy` while still
    running. A real orchestrator (Swarm `deploy.restart_policy`, Kubernetes liveness probes, ECS,
    a PaaS's own health-check-driven restart) is what turns "unhealthy" into an actual restart —
    plan the real deployment target around one of those, not bare `docker compose up` on a VM.
- **Graceful shutdown** already exists (`server/src/index.js`): `SIGTERM`/`SIGINT` drain in-flight
  HTTP requests and close the Mongo connection before exit (15s force-exit ceiling). Whatever
  supervisor restarts the process should send `SIGTERM` for a normal stop/redeploy, not `SIGKILL`.
- **`uncaughtException`** now triggers the same graceful-shutdown-then-exit path (see
  `PRODUCTION_AUDIT.md` BUG-05/P1-3) rather than logging and continuing — this is *only* safe
  because the supervisor above is expected to bring the process straight back up. Deploying without
  a real auto-restart supervisor means an uncaught exception now takes the app down until someone
  notices, instead of the previous (riskier, but self-healing) "log and keep serving" behavior.

## Environment variables

See `server/.env.example` and `client/.env.example` for the full list. Variables the server hard-
fails to boot without: `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`. Variables required specifically
under `NODE_ENV=production` (boot throws if missing/misconfigured): `CLIENT_ORIGIN`; the server also
refuses to boot in production if `DEBUG_AUTH_LINKS=true` or `ALLOW_INSECURE_COOKIES=true` are set.
Everything else degrades a specific feature (AI generation, Stripe, OAuth, email) with a boot-time
warning rather than failing to start — see the warnings logged at the top of `server/src/index.js`'s
`start()` for the current list.

`OPENROUTER_RPM_LIMIT` / `OPENROUTER_TPM_LIMIT` (and the Gemini equivalents, if applicable — see
`ai/rateLimiter.js`) default to a conservative free-tier-sized limit (10 rpm / 250k tpm) if unset.
**Set these to the real configured provider key's actual plan limits before launch** — left at the
defaults, the app logs a boot warning and generation will queue/throttle far more than the key
can actually support.

## Before scaling beyond one instance

Do not attempt to run multiple `server/` instances until, at minimum:
1. `services/jobQueue.js` is replaced with a durable, distributed queue (ADR-0001 — BullMQ + Redis
   is the proposed direction).
2. `ai/rateLimiter.js` is backed by shared state (e.g. a Redis token bucket) instead of in-process
   counters.
3. `utils/mutex.js`-guarded invariants (package-count, AI-action-quota) move to an atomic
   database-level check (e.g. a conditional update / unique constraint) instead of an in-process
   lock.
4. Avatar storage moves off local disk to S3-compatible object storage (ADR-0002).
5. The recovery sweep and hourly purges are claimed by a single leader (or run as one external
   cron job) instead of every instance running its own timer.

This is scoped as future work (`PRODUCTION_AUDIT.md` §8, §14 P2-1..P2-3) — genuinely non-trivial,
and not required for a correct, safe single-instance launch.
