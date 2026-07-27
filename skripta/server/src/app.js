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
import compression from "compression";
import cookieParser from "cookie-parser";
import { planAwareLimiter } from "./middleware/planAwareLimit.js";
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
// Explicit directives rather than helmet's defaults, validated against
// every external resource this app actually loads (audited 2026-07-24):
// - scriptSrc: youtube.com for YouTubePlayer.vue's IFrame API script;
//   'unsafe-inline' is required for useSeoMeta.js's per-page inline
//   `<script type="application/ld+json">` JSON-LD blocks on marketing
//   pages — there's no nonce/hash plumbing through the SSR prerender path
//   yet, so this is a deliberate, narrower-than-ideal tradeoff (tracked as
//   a follow-up below) rather than a default left unexamined.
// - styleSrc/fontSrc: Google Fonts (index.html's <link>) — no other
//   external stylesheet or self-hosted font exists.
// - imgSrc: 'self' + data: for the app's own /uploads/avatars/* and
//   StudyPackage chapter images (base64, stored inline per ADR-0002),
//   plus Google/GitHub's own OAuth avatar CDNs (oauth.js stores
//   `pictureUrl` verbatim from the provider and renders it unproxied).
// - connectSrc/frameSrc: youtube.com again, for the same IFrame API.
// - Everything else (object-src 'none', frame-ancestors 'self',
//   base-uri 'self', form-action 'self', upgrade-insecure-requests) is
//   left at helmet's secure defaults by not overriding those keys.
// Stripe is never embedded client-side — billing is a full-page redirect
// to Stripe-hosted Checkout/Portal (stores/billing.js), so no Stripe
// frame-src/script-src entry is needed.
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        scriptSrc: ["'self'", "'unsafe-inline'", "https://www.youtube.com"],
        styleSrc: ["'self'", "https://fonts.googleapis.com"],
        fontSrc: ["'self'", "https://fonts.gstatic.com"],
        imgSrc: ["'self'", "data:", "https://*.googleusercontent.com", "https://avatars.githubusercontent.com"],
        connectSrc: ["'self'", "https://www.youtube.com"],
        frameSrc: ["https://www.youtube.com"],
      },
    },
  })
);
// Full StudyPackage documents (the bulk of this app's response payloads)
// can be substantial — compress them rather than relying on an
// undocumented reverse proxy to do it, since no deployment story exists
// yet that guarantees one is in front of this process.
app.use(compression());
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
// Plan-aware: reads the plan claim off the access token (no DB round-trip)
// to give Pro/Enterprise users a higher ceiling than Free — a fairness
// decision, not a security control (falls back to the Free ceiling for
// anonymous/invalid tokens rather than rejecting the request). See
// middleware/planAwareLimit.js for the full rationale.
app.use("/api", planAwareLimiter);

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
    // Avatar uploads have a flat cap unrelated to any subscription plan —
    // the plan-tiered message below is correct for study-package uploads
    // but was confusingly wrong here (a phone photo has nothing to do with
    // "your plan"), and was the actual cause of a real user-reported bug.
    if (req.path.startsWith("/api/auth/avatar")) {
      return res.status(400).json({ error: "Image is too large. Please choose a photo under 10MB." });
    }
    return res.status(400).json({ error: "File is too large for your plan." });
  }
  if (err.code === "LIMIT_FILE_COUNT" || err.code === "LIMIT_UNEXPECTED_FILE") {
    return res.status(400).json({ error: "Too many files for your plan." });
  }
  res.status(500).json({ error: "Internal server error." });
});

export default app;
