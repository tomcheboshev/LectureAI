import {
  buildStructureSystemPrompt,
  buildClassifyOnlySystemPrompt,
  buildStructureUserMessage,
  buildClassifyOnlyUserMessage,
} from "../../prompt/structurePrompt.js";
import { callAi, buildMessages, MAX_OUTPUT_TOKENS, CALL_TIMEOUT_MS, assertNotTruncated } from "../generation/callAi.js";
import { extractJson } from "./jsonRepair.js";
import { logAiUsage } from "../usageLogger.js";

// In classification-only mode (knownSections given), the model only
// returns {order, blocks} per section — this re-attaches the section's
// already-known title and wraps each section as its own one-section
// "chapter" (this sub-project doesn't ask the model to group known
// sections into chapters when boundaries are already fixed by a layout
// extractor; grouping flat sections into chapters for structured-format
// inputs is left as flat one-chapter-per-section, matching how those
// formats' own top-level unit — a slide, a heading — already acts as the
// natural chapter equivalent for this sub-project's purposes).
function mergeClassifiedSections(knownSections, aiSections) {
  const byOrder = new Map(aiSections.map((s) => [s.order, s]));
  return knownSections.map((known) => ({
    title: known.title,
    sections: [{ title: known.title, blocks: byOrder.get(known.order)?.blocks || [] }],
  }));
}

export async function detectStructureAndClassify({ text, knownSections, sourceType }, ctx) {
  const isClassifyOnly = Array.isArray(knownSections);
  const system = isClassifyOnly ? buildClassifyOnlySystemPrompt() : buildStructureSystemPrompt();
  const userText = isClassifyOnly ? buildClassifyOnlyUserMessage({ knownSections }) : buildStructureUserMessage({ text });

  const response = await callAi({
    system,
    messages: buildMessages(userText, []),
    maxTokens: MAX_OUTPUT_TOKENS.structure,
    timeoutMs: CALL_TIMEOUT_MS.structure,
    label: `structure detection (${sourceType}, ${isClassifyOnly ? "classify-only" : "full"})`,
    json: true,
  });
  assertNotTruncated(response, "the lecture structure detection");
  logAiUsage(response, { ...ctx, kind: "structure" });

  const data = extractJson(response.text);

  if (isClassifyOnly) {
    return { chapters: mergeClassifiedSections(knownSections, data.sections || []), keywords: data.keywords || [] };
  }
  return { chapters: data.chapters || [], keywords: data.keywords || [] };
}
