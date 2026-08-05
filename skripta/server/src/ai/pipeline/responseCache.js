import crypto from "crypto";
import AiResponseCache from "../../models/AiResponseCache.js";

// Cross-user by construction — the cache key is purely a hash of the exact
// (model, system prompt, messages, json-mode) tuple, with no owner/package
// scoping anywhere in it. Two different users whose uploaded content
// happens to produce a byte-identical prompt (most plausibly: the same
// lecture re-uploaded) get the same AI response without a second billed
// call — this is what satisfies "if multiple users upload the same
// lecture, generate it only once" without touching StructuredLecture's
// deliberately per-user-only privacy boundary (see
// services/structuredLecture.js's own comment on that design choice) —
// caching happens one layer lower, at the AI call itself, which has no
// concept of "owner" to begin with.
export function hashPrompt({ model, system, messages, json }) {
  const payload = JSON.stringify({ model, system: system || "", messages, json: Boolean(json) });
  return crypto.createHash("sha256").update(payload).digest("hex");
}

export async function getCachedResponse(hash) {
  const doc = await AiResponseCache.findOne({ promptHash: hash }).lean();
  return doc ? { text: doc.responseText, model: doc.model } : null;
}

// Only ever called with a response that's already passed truncation/
// content-filter checks (see callAi.js) — caching a truncated or blocked
// response would poison every future identical prompt with the same bad
// result until the TTL expires.
export async function saveCachedResponse(hash, { text, model }) {
  await AiResponseCache.updateOne({ promptHash: hash }, { $set: { responseText: text, model } }, { upsert: true });
}
