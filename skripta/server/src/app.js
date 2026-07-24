// The configured Express app, with NO side effects beyond building the app
// itself (no mongoose.connect, no app.listen, no setInterval). Split out of
// index.js specifically so integration tests (supertest) can import a real,
// fully-middleware-wired app without booting the whole process — index.js
// remains the only thing that actually starts the server.
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import rateLimit from "express-rate-limit";
import authRouter from "./routes/auth.js";
import oauthRouter from "./routes/oauth.js";
import packagesRouter from "./routes/packages.js";
import chatRouter from "./routes/chat.js";
import analyticsRouter from "./routes/analytics.js";
import billingRouter from "./routes/billing.js";
import billingWebhookRouter from "./routes/billingWebhook.js";
import referralsRouter from "./routes/referrals.js";
import adminRouter from "./routes/admin/index.js";
import supportRouter from "./routes/support.js";
import contactRouter from "./routes/contact.js";
import ogRouter from "./routes/og.js";
import mongoose from "mongoose";
import { logError, httpLogger } from "./utils/logger.js";

const app = express();

app.set("trust proxy", 1);
app.use(helmet());
// Structured, per-request logging with an auto-generated req.id — mounted
// early so req.log is available to every route/middleware after this one.
// See utils/logger.js for the full rationale.
app.use(httpLogger);

// CLIENT_ORIGIN lets production deployments lock CORS to the real frontend;
// left unset, it reflects the request's own origin (needed for local dev,
// still safe since it's paired with credentials rather than a "*" wildcard).
app.use(
  cors({
    origin: process.env.CLIENT_ORIGIN || true,
    credentials: true,
  })
);
app.use(cookieParser());

// Stripe webhook signature verification needs the EXACT raw request bytes —
// must be mounted with express.raw() before the global express.json()
// below, or by the time it reaches the handler the body has already been
// parsed and re-serialized, which no longer byte-for-byte matches what
// Stripe signed and would fail verification on every single delivery.
app.use("/api/billing/webhook", express.raw({ type: "application/json" }), billingWebhookRouter);

app.use(express.json({ limit: "2mb" }));

// Broad safety net against abuse/scraping; auth routes layer a tighter
// limiter of their own on top of this.
app.use(
  "/api",
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 600,
    standardHeaders: true,
    legacyHeaders: false,
  })
);

// Serves uploaded avatars (server/uploads/avatars/<file>.webp, see
// services/auth/avatars.js) — the only persisted-to-disk user content in
// this app. Not rate-limited above like /api since it's plain static asset
// serving, not an API surface.
app.use("/uploads", express.static(path.join(path.dirname(fileURLToPath(import.meta.url)), "../uploads")));

// GET /api/health — checks real Mongo connectivity (mongoose.connection's
// readyState, 1 = connected) rather than an unconditional {ok:true}, so a
// load balancer/uptime monitor polling this actually finds out about a
// dropped database connection instead of reporting healthy regardless. The
// more detailed process-metrics version (GET /api/admin/system/health)
// stays admin-gated — this one is deliberately minimal since it's public.
app.get("/api/health", (_req, res) => {
  const dbConnected = mongoose.connection.readyState === 1;
  res.status(dbConnected ? 200 : 503).json({ ok: dbConnected, db: dbConnected ? "connected" : "disconnected" });
});
app.use("/api/auth", authRouter);
app.use("/api/auth/oauth", oauthRouter);
app.use("/api/packages", packagesRouter);
app.use("/api/chat", chatRouter);
app.use("/api/analytics", analyticsRouter);
app.use("/api/billing", billingRouter);
app.use("/api/referrals", referralsRouter);
app.use("/api/admin", adminRouter);
app.use("/api/support", supportRouter);
app.use("/api/contact", contactRouter);
app.use("/api/og", ogRouter);

// Opt-in (not NODE_ENV-gated) so the local two-process dev setup — Vite on
// :5173 proxying /api to this server on :3000 — is completely unaffected
// unless this is explicitly turned on. When enabled, serves the client's
// prerendered build: express.static's default index:true resolves clean
// URLs like /features straight to dist/features/index.html (written by
// client/scripts/prerender.mjs); any route with no prerendered file (e.g.
// /dashboard) falls through to the catch-all below, serving the plain CSR
// shell so client-side routing takes over.
if (process.env.SERVE_CLIENT === "true") {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const CLIENT_DIST = path.join(__dirname, "../../client/dist");
  app.use(express.static(CLIENT_DIST));
  app.get(/.*/, (req, res, next) => {
    if (req.path.startsWith("/api")) return next(); // let a mistyped API path fall through to the JSON 404 below, not the SPA shell
    // app-shell.html (not index.html) — index.html IS the prerendered
    // landing page for "/", and serving that as the fallback for e.g.
    // /dashboard would flash the wrong title/content before client JS
    // reroutes. app-shell.html is a page-agnostic copy of the same bare
    // template, preserved by prerender.mjs before "/" overwrites index.html.
    res.sendFile(path.join(CLIENT_DIST, "app-shell.html"));
  });
}

app.use((_req, res) => res.status(404).json({ error: "Not found." }));

// Centralized error handler so malformed JSON bodies and unhandled route
// errors return JSON instead of Express's default HTML error page.
app.use((err, req, res, _next) => {
  logError(err, { route: req.path, method: req.method, requestId: req.id });
  if (err.type === "entity.parse.failed") {
    return res.status(400).json({ error: "Invalid JSON body." });
  }
  if (err.code === "LIMIT_FILE_SIZE") {
    return res.status(400).json({ error: "File is too large for your plan." });
  }
  if (err.code === "LIMIT_FILE_COUNT" || err.code === "LIMIT_UNEXPECTED_FILE") {
    return res.status(400).json({ error: "Too many files for your plan." });
  }
  res.status(500).json({ error: "Internal server error." });
});

export default app;
