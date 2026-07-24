// Was implemented independently three times (ai/generation/callAi.js,
// ai/provider/openrouter.js, ai/rateLimiter.js) — same one-liner each time.
// Lives in utils/ (not ai/) since it's a generic building block, not
// AI-pipeline-specific, matching the other small hand-rolled utilities here.
export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
