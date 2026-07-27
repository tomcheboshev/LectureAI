// Full single-call-pair generation path — for small/typical inputs. SPEED:
// rather than one call generating the entire package serially (summary
// through glossary, ~16k output tokens), this fires the TEACHING half
// (summary/concepts/notes, the only half that needs images) and the
// ASSESSMENT half (quiz/flashcards/practice/etc., text-only) as two
// INDEPENDENT calls — wall-clock time is roughly the slower of the two
// instead of the sum of both. The merged result flows through the same
// soft-validation + automatic recovery pipeline (packageValidator +
// recoveryManager) as before.
//
// Promise.allSettled (not Promise.all): if one half fails after every
// retry inside callAi, the other half's real content is kept rather than
// discarded — the missing half's sections come back empty, which
// packageValidator flags and recoveryManager then repairs one section at a
// time (including "summary" itself, if TEACHING was the half that failed —
// recoveryManager already treats an unrecoverable summary as fatal, so
// this doesn't weaken that guarantee, it just gives recovery an actual
// chance to run first instead of failing immediately with no attempt).
//
// TOKEN COST: below SEQUENTIAL_THRESHOLD_CHARS, both halves above still
// independently consume the full raw transcript in parallel — fine for a
// genuinely small input, where the duplicate-context cost is small and
// wall-clock speed matters more. At/above that threshold (but still under
// routes/packages.js's CHUNKED_THRESHOLD_CHARS, past which this whole path
// is skipped in favor of chunkedGeneration.js), ASSESSMENT instead derives
// from TEACHING's own freshly-generated output — the same
// distilled-summary pattern chunkedGeneration.js's synthesis step already
// uses — trading the parallel-calls speed advantage for not re-sending the
// (now non-trivial) raw transcript a second time. This mirrors the same
// small-vs-large tradeoff routes/packages.js already makes for
// single-call-vs-chunked, at a smaller magnitude.

import {
  TEACHING_SYSTEM_PROMPT,
  ASSESSMENT_SYSTEM_PROMPT,
  buildUserMessage,
  buildAssessmentSynthesisSystemPrompt,
  buildSynthesisUserMessage,
  buildDistilledSummaryText,
  suggestedCounts,
} from "../../prompt/index.js";
import { extractJson } from "../pipeline/jsonRepair.js";
import { validateSections } from "../pipeline/packageValidator.js";
import { recoverInvalidSections } from "../pipeline/recoveryManager.js";
import { callAi, buildMessages, MAX_OUTPUT_TOKENS, CALL_TIMEOUT_MS, assertNotTruncated } from "./callAi.js";
import { logAiUsage } from "../usageLogger.js";

// Below this, both halves stay parallel (see file header). Deliberately
// well under routes/packages.js's CHUNKED_THRESHOLD_CHARS (40000) — this
// only governs which strategy the single-call path itself uses, not
// whether chunkedGeneration.js takes over instead.
const SEQUENTIAL_THRESHOLD_CHARS = 15000;

// Runs one half of the split full-generation call. `withImages` is only
// true for the teaching half — the assessment half never references images,
// so omitting them here also keeps that call's payload (and cost) smaller.
async function generateHalf(half, system, input, ctx, images, ownImages) {
  const response = await callAi({
    system,
    messages: buildMessages(buildUserMessage({ ...input, images: ownImages }), ownImages),
    maxTokens: MAX_OUTPUT_TOKENS[half],
    timeoutMs: CALL_TIMEOUT_MS[half],
    label: `study package generation (${half})`,
    json: true,
  });
  console.log(
    `[generate:${half}] model=${response.model} promptChars=${input.transcript.length} responseChars=${response.text.length} finishReason=${response.finishReason} durationMs=${response.durationMs}`
  );
  assertNotTruncated(response, `the ${half} half of the study package`);
  logAiUsage(response, { ...ctx, kind: "generate" });
  return extractJson(response.text);
}

// The derive-from-summary variant of the assessment half — same neutral
// return shape as generateHalf, but consumes TEACHING's own output instead
// of the raw transcript. Reuses the exact system prompt/user-message
// builders chunkedGeneration.js's synthesis step already uses for this
// (ASSESSMENT_SYNTHESIS_SYSTEM_PROMPT already states explicitly that the
// distilled summary IS the complete source material to work from — the
// same quality guard applies here unchanged, not a weaker one).
async function generateAssessmentFromSummary(teachingSummary, input, ctx, counts) {
  const distilledSummary = buildDistilledSummaryText(teachingSummary);
  const response = await callAi({
    system: buildAssessmentSynthesisSystemPrompt(),
    messages: [{ role: "user", text: buildSynthesisUserMessage({ ...input, distilledSummary, counts }) }],
    maxTokens: MAX_OUTPUT_TOKENS.assessment,
    timeoutMs: CALL_TIMEOUT_MS.assessment,
    label: "study package generation (assessment, derived from teaching summary)",
    json: true,
  });
  console.log(
    `[generate:assessment-from-summary] model=${response.model} promptChars=${distilledSummary.length} responseChars=${response.text.length} finishReason=${response.finishReason} durationMs=${response.durationMs}`
  );
  assertNotTruncated(response, "the assessment half of the study package");
  logAiUsage(response, { ...ctx, kind: "generate" });
  return extractJson(response.text);
}

// Settles TEACHING and ASSESSMENT, running ASSESSMENT sequentially from
// TEACHING's own summary once it's available — the actual token-saving
// change (see file header). If TEACHING fails or produces no usable
// summary, there is nothing to derive from, so this falls back to the
// original raw-transcript ASSESSMENT call rather than giving up on
// assessment content entirely — the same resilience the parallel path
// already has (a failed half doesn't sink the other).
async function generateSequential(input, ctx, images, counts) {
  console.log("Generating study package (sequential: assessment derives from teaching)...");

  let teachingResult;
  try {
    teachingResult = { status: "fulfilled", value: await generateHalf("teaching", TEACHING_SYSTEM_PROMPT, input, ctx, images, images) };
  } catch (err) {
    teachingResult = { status: "rejected", reason: err };
  }

  const teachingSummary = teachingResult.status === "fulfilled" ? teachingResult.value?.summary : null;
  let assessmentResult;
  if (Array.isArray(teachingSummary) && teachingSummary.length > 0) {
    try {
      assessmentResult = { status: "fulfilled", value: await generateAssessmentFromSummary(teachingSummary, input, ctx, counts) };
    } catch (err) {
      assessmentResult = { status: "rejected", reason: err };
    }
  } else {
    console.warn("[generate] teaching half failed or produced no summary — falling back to raw-transcript assessment generation.");
    try {
      assessmentResult = { status: "fulfilled", value: await generateHalf("assessment", ASSESSMENT_SYSTEM_PROMPT, input, ctx, images, []) };
    } catch (err) {
      assessmentResult = { status: "rejected", reason: err };
    }
  }

  return { teachingResult, assessmentResult };
}

async function generateParallel(input, ctx, images) {
  console.log("Generating study package (teaching + assessment, in parallel)...");
  const [teachingResult, assessmentResult] = await Promise.allSettled([
    generateHalf("teaching", TEACHING_SYSTEM_PROMPT, input, ctx, images, images),
    generateHalf("assessment", ASSESSMENT_SYSTEM_PROMPT, input, ctx, images, []),
  ]);
  return { teachingResult, assessmentResult };
}

export async function generateStudyPackage(input, ctx = {}, images = []) {
  try {
    const counts = suggestedCounts(input.transcript.length);
    const useSequential = input.transcript.length >= SEQUENTIAL_THRESHOLD_CHARS;
    const { teachingResult, assessmentResult } = useSequential
      ? await generateSequential(input, ctx, images, counts)
      : await generateParallel(input, ctx, images);

    if (teachingResult.status === "rejected" && assessmentResult.status === "rejected") {
      throw teachingResult.reason;
    }
    if (teachingResult.status === "rejected") {
      console.warn(`[generate] teaching half failed (assessment succeeded) — continuing with assessment only: ${teachingResult.reason.message}`);
    }
    if (assessmentResult.status === "rejected") {
      console.warn(`[generate] assessment half failed (teaching succeeded) — continuing with teaching only: ${assessmentResult.reason.message}`);
    }

    const rawPkg = {
      ...(teachingResult.status === "fulfilled" ? teachingResult.value : {}),
      ...(assessmentResult.status === "fulfilled" ? assessmentResult.value : {}),
    };
    const { pkg, sections } = validateSections(rawPkg, counts, images);

    return await recoverInvalidSections(
      {
        pkg,
        sections,
        counts,
        video_title: input.video_title,
        subject: input.subject,
        transcript: input.transcript,
        isMultiSource: false,
      },
      ctx
    );
  } catch (err) {
    console.error("AI generation error:", err);
    throw err;
  }
}
