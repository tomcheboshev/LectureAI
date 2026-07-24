import rateLimit from "express-rate-limit";
import jwt from "jsonwebtoken";

// Per-plan ceiling for the global /api rate limiter — a fairness/business
// decision, not a security control (the real security-relevant limiters
// are authLimiter and contactLimiter, which stay flat regardless of plan
// since there's no authenticated user to key off yet at that point).
const PLAN_CEILINGS = { free: 600, pro: 1500, enterprise: 3000 };
const DEFAULT_CEILING = PLAN_CEILINGS.free;

// Reads the plan claim out of the access token without a DB round-trip on
// every single request — this runs ahead of requireAuth (mounted globally
// in app.js, before any router), so req.user isn't populated yet. Distinct
// from requireAuth's own verification: any failure here (missing/expired/
// malformed token, no plan claim) just falls back to the default ceiling
// rather than rejecting the request — an unauthenticated or borderline
// request should be rate-limited, not blocked here; requireAuth is what
// actually enforces authentication on routes that need it.
function planFromRequest(req) {
  const header = req.headers.authorization || "";
  const [scheme, token] = header.split(" ");
  if (scheme !== "Bearer" || !token || !process.env.JWT_ACCESS_SECRET) return null;
  try {
    const { plan } = jwt.verify(token, process.env.JWT_ACCESS_SECRET);
    return plan || null;
  } catch {
    return null;
  }
}

export const planAwareLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: (req) => PLAN_CEILINGS[planFromRequest(req)] || DEFAULT_CEILING,
  standardHeaders: true,
  legacyHeaders: false,
});
