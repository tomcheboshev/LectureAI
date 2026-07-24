import { Router } from "express";
import rateLimit from "express-rate-limit";
import { generateOgImagePng } from "../services/ogImage.js";

const router = Router();

const MAX_LEN = 200;

// Public, unauthenticated, and CPU-bound (satori layout + sharp PNG encode
// per uncached request) — the in-process cache (services/ogImage.js) is
// keyed by the exact title+subtitle string, so an attacker can trivially
// force a fresh render on every request with high-cardinality query
// strings. Mirrors routes/contact.js's contactLimiter pattern for the same
// reason: the blanket /api limiter alone is too generous for an
// unauthenticated compute endpoint.
const ogLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many image requests. Please try again shortly." },
});

// GET /api/og?title=...&subtitle=... — public, no auth. Used as the
// og:image/twitter:image for pages that don't have a static image (blog
// posts default to this when their frontmatter has no ogImage).
router.get("/", ogLimiter, async (req, res) => {
  try {
    const title = String(req.query.title || "LectureAI").slice(0, MAX_LEN);
    const subtitle = req.query.subtitle ? String(req.query.subtitle).slice(0, MAX_LEN) : undefined;

    const png = await generateOgImagePng(title, subtitle);
    res.setHeader("Content-Type", "image/png");
    res.setHeader("Cache-Control", "public, max-age=86400, immutable");
    res.send(png);
  } catch (err) {
    console.error("OG image generation failed:", err);
    res.status(500).json({ error: "Could not generate image." });
  }
});

export default router;
