import "dotenv/config";
import mongoose from "mongoose";
import app from "./app.js";
import { reconcileStrandedJobs } from "./services/reconcileJobs.js";
import { startRecoverySweep } from "./services/recoverySweep.js";
import { purgeExpiredDeletions } from "./services/auth/deletion.js";
import { purgeDeletedPackages } from "./services/packageDeletion.js";
import { getProvider, getProviderName } from "./ai/provider/index.js";
import { logger } from "./utils/logger.js";

// Without these, Node's default behavior for an unhandled promise rejection
// anywhere in the process — a missed .catch() in a fire-and-forget call, an
// error thrown inside a library's internal async code, ... — is to crash
// the ENTIRE process immediately. That doesn't just fail the one request
// that caused it: the background job queue (jobQueue.js) holds every other
// user's in-flight generation in memory, so a single unhandled rejection
// anywhere kills every generation currently running for every user at
// once. `node --watch` then silently restarts the process, which masks the
// crash (no visible downtime, just every in-flight package left stuck until
// reconcileStrandedJobs() marks it failed on the next startup) unless
// someone happens to be watching the terminal output. Log loudly and keep
// serving instead — an unhandled rejection is a bug to fix, not a reason to
// take down every other user's work.
process.on("unhandledRejection", (reason) => {
  logger.error({ err: reason }, "UNHANDLED REJECTION (process kept alive)");
});
process.on("uncaughtException", (err) => {
  logger.error({ err }, "UNCAUGHT EXCEPTION (process kept alive)");
});

const PORT = process.env.PORT || 3000;
const MONGODB_URI = process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/Study";

let shuttingDown = false;
let server = null;

// SIGTERM is what every container orchestrator (Docker, k8s, most PaaS
// platforms) sends on a routine redeploy/scale-down — previously
// unhandled, meaning in-flight HTTP requests and background generation
// jobs were killed abruptly rather than given a chance to finish. Stop
// accepting new connections immediately, but let in-flight requests (and,
// bounded by a timeout, whatever the in-process job queue is mid-way
// through) complete before actually exiting.
async function gracefulShutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info(`${signal} received — shutting down gracefully...`);

  const forceExitTimer = setTimeout(() => {
    logger.error("Graceful shutdown timed out after 15s — forcing exit.");
    process.exit(1);
  }, 15000);
  forceExitTimer.unref();

  if (server) {
    await new Promise((resolve) => server.close(resolve));
    logger.info("HTTP server closed — no longer accepting new connections.");
  }
  await mongoose.connection.close();
  logger.info("MongoDB connection closed.");
  clearTimeout(forceExitTimer);
  process.exit(0);
}
process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => gracefulShutdown("SIGINT"));

async function start() {
  // Provider-aware: checks whichever provider AI_PROVIDER actually selects
  // (gemini by default), not a hardcoded OpenRouter check — otherwise a
  // correctly-configured Gemini-only deployment would get a false warning.
  if (!getProvider().isConfigured()) {
    logger.warn(`WARNING: no API key configured for the active AI provider "${getProviderName()}" — generation and chat will fail.`);
  }
  if (!process.env.STRIPE_SECRET_KEY) {
    logger.warn("WARNING: STRIPE_SECRET_KEY is not set — checkout and billing portal will fail.");
  }
  if (!process.env.STRIPE_WEBHOOK_SECRET) {
    logger.warn("WARNING: STRIPE_WEBHOOK_SECRET is not set — subscription status will never sync from Stripe.");
  }
  if (!process.env.JWT_ACCESS_SECRET || !process.env.JWT_REFRESH_SECRET) {
    throw new Error("JWT_ACCESS_SECRET and JWT_REFRESH_SECRET must be set (see .env.example).");
  }
  // Both DEBUG_AUTH_LINKS and ALLOW_INSECURE_COOKIES default to the safe
  // behavior and must be explicitly opted into for local dev (see
  // utils/cookieSecurity.js and routes/auth.js) — but a deployment that sets
  // NODE_ENV=production AND one of these dev-only opt-outs is a
  // contradiction worth hard-failing on rather than silently trusting
  // whichever value happened to be set last in the environment.
  if (process.env.NODE_ENV === "production" && process.env.DEBUG_AUTH_LINKS === "true") {
    throw new Error("DEBUG_AUTH_LINKS=true is not allowed with NODE_ENV=production — it leaks real verification/reset/email-change tokens in API responses.");
  }
  if (process.env.NODE_ENV === "production" && process.env.ALLOW_INSECURE_COOKIES === "true") {
    throw new Error("ALLOW_INSECURE_COOKIES=true is not allowed with NODE_ENV=production — it disables the Secure flag on auth-critical cookies.");
  }
  // Left unset, CORS reflects the request's own origin (app.js) — safe only
  // because it's paired with Bearer-token auth rather than cookie-based
  // cross-origin reads, but an explicit allow-list is a strictly safer
  // default and removes any ambiguity for a future reviewer. Mirrors the
  // JWT-secret hard-fail pattern above rather than silently falling back.
  if (process.env.NODE_ENV === "production" && !process.env.CLIENT_ORIGIN) {
    throw new Error("CLIENT_ORIGIN must be set with NODE_ENV=production — without it, CORS reflects any requesting origin.");
  }
  if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) {
    logger.warn("WARNING: GOOGLE_CLIENT_ID/GOOGLE_CLIENT_SECRET not set — 'Continue with Google' will be hidden.");
  }
  if (!process.env.GITHUB_CLIENT_ID || !process.env.GITHUB_CLIENT_SECRET) {
    logger.warn("WARNING: GITHUB_CLIENT_ID/GITHUB_CLIENT_SECRET not set — 'Continue with GitHub' will be hidden.");
  }
  if (!process.env.OAUTH_STATE_SECRET) {
    logger.warn("WARNING: OAUTH_STATE_SECRET is not set — any OAuth login attempt will fail even if a provider is configured.");
  }

  await mongoose.connect(MONGODB_URI);
  logger.info(`MongoDB connected: ${MONGODB_URI}`);
  await reconcileStrandedJobs();
  // Catches the case reconcileStrandedJobs() can't: a package with a
  // section still "pending" from a transient provider outage that cleared
  // on its own while the server stayed up the whole time (no restart, so
  // nothing else would ever come back and retry it) — see recoverySweep.js.
  startRecoverySweep();

  // Same "no dedicated job runner, do maintenance work in the long-lived
  // Node process" posture as reconcileStrandedJobs() above, just recurring
  // instead of once — a scheduled-for-deletion account must actually get
  // purged even if nothing else ever triggers a check for it.
  await purgeExpiredDeletions().catch((err) => logger.error({ err }, "Initial purge-expired-deletions failed"));
  await purgeDeletedPackages().catch((err) => logger.error({ err }, "Initial purge-deleted-packages failed"));
  setInterval(() => {
    purgeExpiredDeletions().catch((err) => logger.error({ err }, "Scheduled purge-expired-deletions failed"));
    purgeDeletedPackages().catch((err) => logger.error({ err }, "Scheduled purge-deleted-packages failed"));
  }, 60 * 60 * 1000);

  server = app.listen(PORT, () => logger.info(`API on http://localhost:${PORT}`));
}

start().catch((err) => {
  logger.error({ err }, "Failed to start server");
  process.exit(1);
});
