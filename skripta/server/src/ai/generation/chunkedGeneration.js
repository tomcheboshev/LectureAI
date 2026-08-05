// Chunked generation path — for large multi-file / large single-source
// inputs. See prompt/builders.js's comment above SUMMARY_CHUNK_SYSTEM_PROMPT
// for why this exists: a single call asking the model to both read
// everything and write everything reliably times out once the
// input/expected-output grows large enough. This splits into small calls
// (one per source, or several per source once the source itself is large —
// see chunking.js's splitTextIntoChunks) each producing only summary
// chapters, plus one synthesis call (everything else, working from the now-
// compact merged summary instead of raw transcripts) — every individual
// call's input and output stays bounded regardless of how many files or how
// large the material is. The final merge flows through the same
// packageValidator + recoveryManager pipeline as the full-generation path —
// no duplicated validation logic between the two.

import {
  suggestedCounts,
  buildSummaryChunkSystemPrompt,
  buildSummaryChunkUserMessage,
  buildTeachingSynthesisSystemPrompt,
  buildSynthesisUserMessage,
  buildDistilledSummaryText,
  buildCombinedSourceText,
} from "../../prompt/index.js";
import { extractJson } from "../pipeline/jsonRepair.js";
import { isNonEmptyString, sanitizeChapterImages, sanitizeChapterFormulas } from "../pipeline/sectionValidators.js";
import { validateSections } from "../pipeline/packageValidator.js";
import { recoverInvalidSections } from "../pipeline/recoveryManager.js";
import {
  CHARS_PER_TOKEN,
  CHUNK_MAX_INPUT_TOKENS,
  CHUNK_MAX_CHARS,
  IMAGE_TOKEN_ESTIMATE,
  MAX_CHUNK_ATTEMPTS,
  CHUNK_CONCURRENCY,
  splitTextIntoChunks,
  addOverlapContext,
  assignImageToChunk,
} from "../pipeline/chunking.js";
import { runWithConcurrency } from "../pipeline/concurrency.js";
import { callAi, buildMessages, MAX_OUTPUT_TOKENS, CALL_TIMEOUT_MS, isTruncated, JSON_RETRY_CORRECTION } from "./callAi.js";
import { withAppLevelRetry } from "../pipeline/retryLoop.js";
import { logAiUsage } from "../usageLogger.js";
import { saveCheckpoint, MAX_CHECKPOINT_ATTEMPTS } from "../../services/generationCheckpoints.js";

// Generates summary chapters for one piece of source text.
//  1. Try to parse the response even when finishReason="length" (truncated)
//     — jsonrepair frequently recovers a valid partial array by dropping
//     only the incomplete trailing entry, so a "truncated" response often
//     still yields several perfectly good chapters rather than zero.
//  2. If that yields nothing usable, retry the identical request once more.
//     A permanent failure (wrong model config, quota exhaustion, a
//     content-safety block) skips straight to giving up — no amount of
//     retrying fixes those, and there is no split-and-recurse fallback: a
//     chunk that fails every attempt is given up on, not fed back in
//     progressively smaller pieces (see chunking.js's AI_CHUNK_MAX_SPLIT_DEPTH).
// `abortState` is shared across every chunk of the same generation — once
// any one of them hits a genuine quota exhaustion, every other queued/
// in-flight chunk sees it and stops immediately instead of independently
// re-discovering the same account-wide problem.
async function generateChunkChapters(source, chunkText, label, ctx, chunkImages, abortState) {
  if (abortState?.stopped) throw Object.assign(new Error(`${label}: skipped — generation already aborted (${abortState.reason})`), { aborted: true });

  try {
    return await withAppLevelRetry(
      async (attempt, lastErr) => {
        // Only added once the PREVIOUS attempt genuinely failed to parse (not
        // a truncation, not an HTTP/network/timeout failure) — see
        // JSON_RETRY_CORRECTION's own comment in callAi.js.
        const correction = lastErr?.invalidJson ? JSON_RETRY_CORRECTION : "";
        const response = await callAi({
          system: buildSummaryChunkSystemPrompt(),
          messages: buildMessages(
            buildSummaryChunkUserMessage({ video_title: ctx.video_title, subject: ctx.subject, source: { ...source, extracted_text: chunkText }, images: chunkImages }) + correction,
            chunkImages
          ),
          maxTokens: MAX_OUTPUT_TOKENS.chunk,
          timeoutMs: CALL_TIMEOUT_MS.chunk,
          label: `summarizing ${label}`,
          json: true,
        });
        console.log(
          `[chunk] ${label} model=${response.model} attempt=${attempt}/${MAX_CHUNK_ATTEMPTS} promptChars=${chunkText.length} responseChars=${response.text.length} finishReason=${response.finishReason} durationMs=${response.durationMs}`
        );
        logAiUsage(response, { ...ctx, kind: "generate_chunk", retryCount: attempt - 1 });

        let data;
        try {
          data = extractJson(response.text);
        } catch (parseErr) {
          throw Object.assign(new Error(`${label}: ${isTruncated(response) ? "truncated and unparseable" : `invalid JSON (${parseErr.message})`}`), {
            truncated: isTruncated(response),
            invalidJson: !isTruncated(response),
          });
        }

        const validImageIds = new Set(chunkImages.map((img) => img.id));
        const chapters = (Array.isArray(data.summary) ? data.summary : [])
          .filter((c) => isNonEmptyString(c?.topic_title) && isNonEmptyString(c?.description))
          .map((c) => ({
            ...c,
            source_index: source.order,
            source_title: source.filename.replace(/\.[^.]+$/, ""),
            images: sanitizeChapterImages(c.images, validImageIds, []),
            formulas: sanitizeChapterFormulas(c.formulas, []),
          }));

        if (chapters.length === 0) throw new Error(`${label}: response parsed but contained no usable chapters`);

        if (isTruncated(response)) {
          console.warn(`[chunk] ${label} was truncated but salvaged ${chapters.length} chapter(s) via jsonrepair.`);
        }
        return { chapters, corrections: Array.isArray(data.transcription_corrections) ? data.transcription_corrections : [] };
      },
      { maxAttempts: MAX_CHUNK_ATTEMPTS, label: `summarizing ${label}` }
    );
  } catch (err) {
    if (err.quotaExhausted && abortState) {
      abortState.stopped = true;
      abortState.reason = err.message;
    }
    throw err;
  }
}

// One half (teaching or assessment) of the synthesis step, with its own
// retry loop — same salvage-first philosophy as generateChunkChapters:
// jsonrepair can often recover a partial object (e.g. quiz intact,
// flashcards array truncated) by dropping only the incomplete trailing
// entry, and the soft validator downstream already tolerates missing/
// malformed sections gracefully (and recovers them), so a partial result is
// still worth using rather than discarding outright.
async function generateSynthesisHalf(half, systemPrompt, { video_title, subject, difficulty, distilledSummary, counts }, ctx) {
  return withAppLevelRetry(
    async (attempt, lastErr) => {
      const correction = lastErr?.invalidJson ? JSON_RETRY_CORRECTION : "";
      const response = await callAi({
        system: systemPrompt,
        messages: [{ role: "user", text: buildSynthesisUserMessage({ video_title, subject, difficulty, distilledSummary, counts }) + correction }],
        maxTokens: MAX_OUTPUT_TOKENS[half],
        timeoutMs: CALL_TIMEOUT_MS[half],
        label: `study package synthesis (${half})`,
        json: true,
      });
      console.log(
        `[synthesis:${half}] model=${response.model} attempt=${attempt}/${MAX_CHUNK_ATTEMPTS} promptChars=${distilledSummary.length} responseChars=${response.text.length} finishReason=${response.finishReason} durationMs=${response.durationMs}`
      );
      logAiUsage(response, { ...ctx, kind: "generate_synthesis", retryCount: attempt - 1 });

      try {
        return extractJson(response.text);
      } catch (parseErr) {
        throw Object.assign(new Error(`synthesis (${half}): ${isTruncated(response) ? "truncated and unparseable" : `invalid JSON (${parseErr.message})`}`), {
          truncated: isTruncated(response),
          invalidJson: !isTruncated(response),
        });
      }
    },
    { maxAttempts: MAX_CHUNK_ATTEMPTS, label: `study package synthesis (${half})` }
  );
}

// UX_AI_OPTIMIZATION_PLAN.md Section 7: the synthesis step used to fire
// TEACHING (core_concepts/study_notes) and ASSESSMENT
// (quiz/flashcards/practice/etc.) as two parallel calls. Only TEACHING
// runs here now — ASSESSMENT is generated separately, on demand, the
// first time the user opens a tab that needs it (see fullGeneration.js's
// generateAssessmentForPackage, which this package's summary feeds into
// exactly the same way regardless of whether that summary came from this
// chunked path or the single-call path).
async function generateTeachingSynthesis(args, ctx) {
  return generateSynthesisHalf("teaching", buildTeachingSynthesisSystemPrompt(), args, ctx);
}

/**
 * Chunked alternative to generateStudyPackage for large inputs. `images` is
 * the full manifest across all sources (each entry tagged with sourceIndex,
 * matching source.order). `onSourceDone(source, ok, detail)` is called once
 * per SOURCE (aggregating across however many sub-chunks that source was
 * split into) as soon as all its sub-chunks have settled, for progress
 * reporting — a source that was large enough to need multiple sub-chunks
 * still reports as one unit to the caller.
 */
export async function generateStudyPackageChunked({ sources, video_title, subject, difficulty }, ctx = {}, images = [], onSourceDone, existingCheckpoints = new Map()) {
  const totalChars = sources.reduce((sum, s) => sum + (s.extracted_text?.length || 0), 0);
  const counts = suggestedCounts(totalChars);

  // Resuming a generation (after a crash/restart, or a manual retry) must
  // never re-generate — and re-bill — a source whose chapters were already
  // successfully produced and persisted in a previous attempt. Only sources
  // without a "completed" checkpoint go through work-item splitting/AI
  // calls below; already-completed sources contribute their saved chapters
  // directly, further down.
  const alreadyDone = sources.filter((s) => existingCheckpoints.get(s.order)?.status === "completed");
  const toProcess = sources.filter((s) => existingCheckpoints.get(s.order)?.status !== "completed");
  if (alreadyDone.length) {
    console.log(`[chunked-generation] Resuming: ${alreadyDone.length}/${sources.length} source(s) already completed in a previous attempt, skipping regeneration.`);
    // Reported as done immediately so progress% (computed from the total
    // source count) reflects previously-completed work right away, instead
    // of only once this round's newly-processed sources finish.
    for (const source of alreadyDone) onSourceDone?.(source, true, undefined);
  }

  // Flatten into (source, sub-chunk) work items — most sources are small
  // enough to produce exactly one item; only a genuinely large single
  // source (a dense 100-slide deck, a long PDF) gets split into several.
  //
  // Sized by a single TOKEN budget covering both text and images together —
  // not a flat character count blind to image cost. A source with light
  // text but several embedded diagrams has a real request cost dominated by
  // the images (each ≈258+ tokens), which a char-only budget would
  // completely miss and pack them all into one oversized call anyway.
  const workItems = toProcess.flatMap((source) => {
    const sourceImages = images.filter((img) => img.sourceIndex === source.order);
    const textTokens = Math.ceil(source.extracted_text.length / CHARS_PER_TOKEN);
    const imageTokens = sourceImages.length * IMAGE_TOKEN_ESTIMATE;
    const totalTokens = textTokens + imageTokens;
    const minPieces = Math.max(1, Math.ceil(totalTokens / CHUNK_MAX_INPUT_TOKENS));
    const effectiveMaxChars = minPieces > 1 ? Math.min(CHUNK_MAX_CHARS, Math.ceil(source.extracted_text.length / minPieces) || CHUNK_MAX_CHARS) : CHUNK_MAX_CHARS;
    // addOverlapContext gives each piece after the first a small trailing-
    // context excerpt from the previous piece of the SAME source (never
    // across different sources); assignImageToChunk keeps a source's images
    // in the same relative document region as its text instead of
    // scattering them round-robin (see chunking.js for both).
    const pieces = addOverlapContext(splitTextIntoChunks(source.extracted_text, effectiveMaxChars));
    return pieces.map((text, chunkIndex) => ({
      source,
      text,
      chunkIndex,
      chunkCount: pieces.length,
      images: sourceImages.filter((_, i) => assignImageToChunk(i, sourceImages.length, pieces.length) === chunkIndex),
    }));
  });
  console.log(
    `[chunked-generation] ${sources.length} source(s) split into ${workItems.length} work item(s): ${workItems
      .map((w) => `${w.source.filename}[${w.chunkIndex + 1}/${w.chunkCount}]${w.images.length ? ` +${w.images.length}img` : ""}`)
      .join(", ")}`
  );

  // Shared across every work item in this generation — the moment one hits
  // a genuine quota exhaustion, every other item (already in flight or
  // still queued) stops immediately instead of each independently burning
  // its own attempts against an account already known to be out of quota.
  const abortState = { stopped: false, reason: null };

  const results = await runWithConcurrency(workItems, CHUNK_CONCURRENCY, async (item) => {
    const label = item.chunkCount > 1 ? `"${item.source.filename}" (part ${item.chunkIndex + 1}/${item.chunkCount})` : `"${item.source.filename}"`;
    try {
      // generateChunkChapters itself checks abortState.stopped first thing
      // and throws immediately if another chunk already hit a genuine quota
      // exhaustion — no separate "already aborted" fast path needed here.
      const r = await generateChunkChapters(item.source, item.text, label, { ...ctx, video_title, subject }, item.images, abortState);
      return { ok: true, source: item.source, ...r };
    } catch (err) {
      console.warn(`[chunked-generation] Giving up on ${label} — every recovery attempt failed:`, err.message);
      return { ok: false, source: item.source, error: err.message, aborted: Boolean(err.quotaExhausted || err.aborted) };
    }
  });

  // Report per-source (not per-sub-chunk) once all of a source's pieces
  // have settled, matching the extraction-stage policy (routes/packages.js)
  // of skipping one bad unit rather than failing everything — here that
  // policy applies at sub-chunk granularity: a source that partially
  // succeeded (some pieces failed, others didn't) still contributes
  // whatever chapters its successful pieces produced. Each source's outcome
  // is ALSO persisted as a checkpoint immediately (not held until the final
  // package save below) — completed sources become resumable/skippable on
  // a future retry; sources that failed every attempt this round become
  // "pending" (still eligible for the automatic recovery sweep) or
  // "failed" (terminal — MAX_CHECKPOINT_ATTEMPTS exhausted) rather than
  // silently dropped with no way to recover just that one piece later.
  //
  // Deliberately runs BEFORE the abortState.stopped check below: a quota
  // exhaustion partway through must not discard sources that already
  // succeeded before it hit — those are real, billed AI calls, and losing
  // their checkpoint would force redoing (and re-billing) them once quota
  // resets. A source whose every item was pre-emptively skipped BECAUSE of
  // the abort (never got a fair attempt at all) doesn't burn a checkpoint
  // attempt — it's left exactly as it was, so the next try starts fresh.
  const bySource = new Map();
  for (const r of results) {
    if (!bySource.has(r.source.order)) bySource.set(r.source.order, { source: r.source, items: [] });
    bySource.get(r.source.order).items.push(r);
  }
  const newlySucceeded = [];
  for (const { source, items } of bySource.values()) {
    const anyOk = items.some((r) => r.ok);
    const failedCount = items.filter((r) => !r.ok).length;
    const detail = failedCount > 0 && items.length > 1 ? `${failedCount}/${items.length} part(s) failed` : items[0]?.error;
    onSourceDone?.(source, anyOk, detail);

    const priorAttempts = existingCheckpoints.get(source.order)?.attempts ?? 0;
    const allSkippedByAbort = !anyOk && items.every((r) => r.aborted);
    if (anyOk) {
      const chapters = items.filter((r) => r.ok).flatMap((r) => r.chapters);
      const corrections = items.filter((r) => r.ok).flatMap((r) => r.corrections);
      newlySucceeded.push({ source, chapters, corrections });
      if (ctx.packageId) {
        await saveCheckpoint(ctx.packageId, { sourceOrder: source.order, status: "completed", chapters, corrections, attempts: priorAttempts + 1 }).catch((err) =>
          console.error(`[chunked-generation] Failed to persist checkpoint for source ${source.order}:`, err)
        );
      }
    } else if (ctx.packageId && !allSkippedByAbort) {
      const attempts = priorAttempts + 1;
      const status = attempts >= MAX_CHECKPOINT_ATTEMPTS ? "failed" : "pending";
      await saveCheckpoint(ctx.packageId, { sourceOrder: source.order, status, attempts, lastError: detail || "Unknown error" }).catch((err) =>
        console.error(`[chunked-generation] Failed to persist checkpoint for source ${source.order}:`, err)
      );
    }
  }

  // A quota exhaustion overrides everything else below — per the product
  // requirement, stop immediately and report the clear, user-facing quota
  // message rather than the generic "could not generate content" failure.
  // Whatever succeeded before the exhaustion hit is already checkpointed
  // above, so the next attempt (once quota resets) resumes instead of
  // redoing that work.
  if (abortState.stopped) {
    throw Object.assign(new Error(abortState.reason || "AI quota temporarily exhausted. Please try again later."), { userFacing: true });
  }

  // "Succeeded" now spans two origins: sources this round actually
  // generated, plus sources already completed in a previous attempt and
  // skipped above — both are equally valid, real content.
  const succeeded = [...alreadyDone.map((source) => ({ source, ...existingCheckpoints.get(source.order) })), ...newlySucceeded];
  if (succeeded.length === 0) {
    throw Object.assign(
      new Error("Could not generate content for any of the uploaded sources after multiple retries. Please try again."),
      { userFacing: true }
    );
  }
  if (succeeded.length < sources.length) {
    console.warn(`[chunked-generation] Proceeding with ${succeeded.length}/${sources.length} source(s); the rest are pending automatic recovery.`);
  }

  const allChapters = succeeded.flatMap((r) => r.chapters);
  const allCorrections = succeeded.flatMap((r) => r.corrections);
  const distilledSummary = buildDistilledSummaryText(allChapters);

  let synthesis;
  try {
    synthesis = await generateTeachingSynthesis({ video_title, subject, difficulty, distilledSummary, counts }, ctx);
  } catch (err) {
    // The per-source/per-chunk summary work above already succeeded and
    // represents real, potentially expensive AI calls — losing that
    // silently on top of a synthesis failure would compound one failure
    // into a bigger one. The error at minimum says so honestly instead of
    // reporting a bare "generation failed" that erases the fact that
    // ${allChapters.length} chapters of real content were produced.
    console.error(
      `[chunked-generation] Teaching synthesis failed after generating ${allChapters.length} summary chapter(s) across ${succeeded.length}/${results.length} work item(s):`,
      err.message
    );
    throw Object.assign(
      new Error(`Generated detailed notes for ${allChapters.length} section(s), but could not complete the study guide: ${err.message}. Please try again.`),
      { userFacing: true }
    );
  }

  const rawPkg = { ...synthesis, summary: allChapters, transcription_corrections: allCorrections };
  if (!rawPkg.metadata) rawPkg.metadata = {};
  if (!isNonEmptyString(rawPkg.metadata.video_title)) rawPkg.metadata.video_title = video_title || "Untitled Lecture";

  // scope: "teaching" — quiz/flashcards/practice_tasks/etc. are
  // deliberately absent here (Section 7, see fullGeneration.js's header
  // comment); generateAssessmentForPackage fills them in later, on demand,
  // working from `pkg.summary` regardless of which path produced it.
  const { pkg, sections } = validateSections(rawPkg, counts, images, { scope: "teaching" });
  const isMultiSource = sources.length > 1;
  // Shares the exact marker format routes/packages.js's own combinedText
  // uses (buildCombinedSourceText, prompt/builders.js) — buildRegenerateSystemPrompt's
  // MULTI_SOURCE_INSTRUCTIONS (and the "summary" section's source_index/
  // source_title tagging) depend on seeing those same markers during recovery.
  const fullTranscript = buildCombinedSourceText(sources);

  return await recoverInvalidSections({ pkg, sections, counts, video_title, subject, transcript: fullTranscript, isMultiSource }, ctx);
}
