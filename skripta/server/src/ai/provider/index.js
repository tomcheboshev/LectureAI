// ============================================================================
// AIProvider abstraction — every other file in ai/ talks to *this* module,
// never to a concrete provider client directly. Swapping providers (or
// adding a second one) is a one-line change to AI_PROVIDER, not an edit to
// every call site.
//
//   ai/generation/*, ai/pipeline/* --> getProvider() --> openrouter.js
//                                                     --> (future provider)
//
// Every entry in PROVIDERS must expose the same neutral surface:
//   chatComplete({system, messages, maxTokens, timeoutMs, responseFormat, label})
//   chatCompleteStream({...}, onDelta)
//   isConfigured()
//   getModel()
//   getFallbackModel()
// `messages` is always the neutral {role, text, images?} turn shape — no
// caller anywhere in ai/ constructs a provider-specific request body.
// ============================================================================

import * as gemini from "./gemini.js";
import * as openrouter from "./openrouter.js";
import * as mock from "./mock.js";

const PROVIDERS = {
  gemini: {
    chatComplete: gemini.chatComplete,
    chatCompleteStream: gemini.chatCompleteStream,
    isConfigured: gemini.isConfigured,
    getModel: gemini.getConfiguredModel,
    getFallbackModel: gemini.getFallbackModel,
  },
  // The original provider, kept fully wired as the selectable second
  // option (AI_PROVIDER=openrouter) rather than removed — useful as a
  // fallback if Gemini's key/quota isn't available in a given environment.
  openrouter: {
    chatComplete: openrouter.chatComplete,
    chatCompleteStream: openrouter.chatCompleteStream,
    isConfigured: openrouter.isConfigured,
    getModel: openrouter.getConfiguredModel,
    getFallbackModel: openrouter.getFallbackModel,
  },
  // Deterministic, zero-cost, zero-network provider — selected only via
  // AI_PROVIDER=mock (see server/src/ai/provider/mock.js's header comment).
  // Exists solely for E2E testing (client/e2e/) to drive the real
  // upload -> generation -> validation -> save pipeline without hitting a
  // real model. NEVER the default.
  mock: {
    chatComplete: mock.chatComplete,
    chatCompleteStream: mock.chatCompleteStream,
    isConfigured: mock.isConfigured,
    getModel: mock.getConfiguredModel,
    getFallbackModel: mock.getFallbackModel,
  },
};

const PROVIDER_NAME = process.env.AI_PROVIDER || "gemini";

export function getProvider() {
  const provider = PROVIDERS[PROVIDER_NAME];
  if (!provider) {
    throw new Error(`Unknown AI_PROVIDER "${PROVIDER_NAME}". Configured providers: ${Object.keys(PROVIDERS).join(", ")}.`);
  }
  return provider;
}

// Cross-provider fallback (as opposed to each provider's own same-provider
// primary/fallback MODEL pair, see openrouter.js/gemini.js) — used by
// callAi.js only as the last resort, after the active provider's own model
// fallback has ALSO come back quota-exhausted. A quota/credit limit is
// usually specific to one provider account; a genuinely different provider
// (different API key, different billing) is the one case a same-provider
// model swap can't help with at all. AI_SECONDARY_PROVIDER can pin a
// specific choice; left unset, this auto-picks whichever other real
// provider (never "mock" — that's a deterministic test fixture, never a
// real fallback target) actually has a configured key, so a deployment with
// only one provider's key set simply has no fallback tier here (returns
// null) rather than erroring.
export function getFallbackProvider() {
  const override = process.env.AI_SECONDARY_PROVIDER;
  const candidateNames = override ? [override] : Object.keys(PROVIDERS).filter((name) => name !== "mock");
  for (const name of candidateNames) {
    if (name === "mock" || name === PROVIDER_NAME) continue;
    const provider = PROVIDERS[name];
    if (provider && provider.isConfigured()) return { name, ...provider };
  }
  return null;
}

// The name of the currently-active provider, for surfacing "which model is
// this app actually using right now" in the admin panel (System Health) —
// see routes/admin/system.js. Exported separately from getProvider() so a
// caller that only needs the label doesn't need the whole provider object.
export function getProviderName() {
  return PROVIDER_NAME;
}
