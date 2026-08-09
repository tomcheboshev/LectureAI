import pino from "pino";
import pinoHttp from "pino-http";
import ErrorLog from "../models/ErrorLog.js";

// Structured logging (JSON lines in production, human-readable in dev) —
// replaces the previous plain console.error calls this module made, and is
// the shared base both `logger` (general-purpose, import and use directly)
// and `httpLogger` (the request middleware below) are built on. `pino` was
// chosen over the alternatives considered in production_tasks.md
// (winston, bunyan) for being the fastest of the three and having the
// simplest config surface for what this app actually needs.
export const logger = pino({
  level: process.env.LOG_LEVEL || "info",
  transport:
    process.env.NODE_ENV === "production"
      ? undefined // raw JSON lines in production — what a real log aggregator (Datadog, CloudWatch, etc.) expects
      : { target: "pino-pretty", options: { colorize: true, translateTime: "HH:MM:ss", ignore: "pid,hostname" } },
});

// Mounted early in app.js's middleware chain — generates a UUID `req.id`
// for every request (previously nothing did this at all: tracing one
// user's request across the extraction -> generation -> validation -> save
// pipeline relied on matching timestamps/package IDs across separate
// console.log lines by eye) and attaches `req.log`, a child logger that
// automatically includes that id on every line logged through it for the
// rest of the request's lifetime.
export const httpLogger = pinoHttp({
  logger,
  // Quiets the default noisy-by-default per-request start/end pair down to
  // exactly what's useful: one line per completed request with status/
  // duration, not two. Errors still get their own line via the error
  // serializer below.
  autoLogging: { ignore: (req) => req.url === "/api/health" }, // polled every few seconds by uptime monitors — not worth a log line each time
  customSuccessMessage: (req, res) => `${req.method} ${req.url} ${res.statusCode}`,
  customErrorMessage: (req, res, err) => `${req.method} ${req.url} ${res.statusCode} — ${err.message}`,
});

// Deliberately still a *partial* migration of console.* call sites, not a
// rewrite of all ~39 files that used raw console.log/warn/error before this
// (per production_tasks.md's own "1-2 days initial + ongoing migration"
// framing) — wired into the global Express error handler, the highest-
// financial-risk code path (billing webhook handlers), and the AI
// generation pipeline's already-structured `[pipeline:...]`/`[openrouter]`
// log lines first. `logError` keeps its existing ErrorLog persistence
// behavior unchanged; only its console output now goes through pino
// instead of a raw console.error.
export function logError(err, context) {
  logger.error({ err, ...context }, err?.message || String(err));
  ErrorLog.create({ level: "error", message: err?.message || String(err), stack: err?.stack, context: context || null }).catch((logErr) => {
    logger.error({ err: logErr }, "logError: failed to persist ErrorLog");
  });
}

// Sibling to logError for non-fatal issues worth surfacing to the admin
// panel's error log without implying an actual failure — e.g.
// packageValidator.js's soft-repair warnings (a dropped malformed formula,
// a defaulted study_notes section). Previously these only ever reached
// console.warn, so a systematic issue (e.g. a model regression that starts
// under-escaping LaTeX across many generations) was invisible outside of
// grepping raw stdout — see STUDY_NOTES_SPEC.md §21 item 4.
export function logWarning(message, context) {
  logger.warn({ ...context }, message);
  ErrorLog.create({ level: "warn", message, context: context || null }).catch((logErr) => {
    logger.error({ err: logErr }, "logWarning: failed to persist ErrorLog");
  });
}
