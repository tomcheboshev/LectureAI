// JSON Validator + Final Validation stage — and the single most important
// behavioral change in this pipeline: SOFT validation. The old validator
// threw on the first bad section, discarding every other section that was
// actually fine (one flaky "practice_tasks" response meant re-paying for a
// perfectly good summary/quiz/flashcards too). This one never throws for a
// bad section — it repairs what it can locally (same item-level salvage as
// before) and reports what's still broken in `sections`, so the caller
// (recoveryManager.js) can regenerate ONLY those sections and merge the
// result back in. The user never sees the difference between "generated
// correctly the first time" and "one section needed a quiet retry."
//
// The only thing that still throws here is a structurally unusable response
// (not an object at all) — that's not a validation failure to recover from,
// it's not a package.

import {
  isNonEmptyString,
  withinRange,
  SCALED_SECTIONS,
  repairItems,
  repairQuizItem,
  repairTrueFalseItem,
  sanitizeChapterImages,
  sanitizeChapterFormulas,
  sanitizeChapterDataVisualizations,
} from "./sectionValidators.js";
import { logWarning } from "../../utils/logger.js";

// Per-section item-level repair rules, shared between full-package
// validation and single-section regeneration validation (sectionGeneration.js)
// — one definition of "what a valid quiz item looks like," used everywhere
// a quiz section is checked instead of two copies drifting apart.
const ITEM_REPAIR_CONFIG = {
  quiz: { fieldsRequired: ["question", "explanation"], repair: repairQuizItem },
  flashcards: { fieldsRequired: ["front", "back"] },
  true_false_questions: { fieldsRequired: ["statement", "explanation"], repair: repairTrueFalseItem },
  // expected_answer/key_terms aren't in fieldsRequired: they power the
  // deterministic answer-checking UI (see useAnswerChecking.js) but a task
  // missing them is still a usable task (falls back to the plain
  // hint/solution disclosure) — not worth discarding an otherwise-good item
  // over, unlike task/solution which the whole item is meaningless without.
  practice_tasks: { fieldsRequired: ["task", "solution"] },
  core_concepts: { fieldsRequired: ["term", "definition"] },
};

// Which of the array sections checked below belong to which generation
// half — used by the `scope` option (see validateSections) so a
// teaching-only or assessment-only response doesn't get the OTHER half's
// missing fields flagged as a validation failure, deliberately deferred
// content, matching UX_AI_OPTIMIZATION_PLAN.md Section 7.
const ASSESSMENT_FIELDS = ["quiz", "flashcards", "true_false_questions", "practice_tasks"];

function repairArraySection(pkg, field) {
  const { items, warnings } = repairItems(pkg[field], ITEM_REPAIR_CONFIG[field]);
  pkg[field] = items;
  return warnings;
}

function validateSummary(pkg, validIds, report, warnings) {
  if (!Array.isArray(pkg.summary)) pkg.summary = [];
  pkg.summary = pkg.summary
    .filter((c) => isNonEmptyString(c?.topic_title) && isNonEmptyString(c?.description))
    .map((c) => ({
      ...c,
      images: sanitizeChapterImages(c.images, validIds, warnings),
      formulas: sanitizeChapterFormulas(c.formulas, warnings),
      data_visualizations: sanitizeChapterDataVisualizations(c.data_visualizations, warnings),
    }));
  report.summary = pkg.summary.length > 0 ? { ok: true } : { ok: false, reason: "summary is missing or has no usable chapters." };
}

function validateStudyNotes(pkg, report, warnings) {
  if (!pkg.study_notes || typeof pkg.study_notes !== "object") {
    warnings.push("study_notes missing or malformed — defaulted.");
    pkg.study_notes = {};
  }
  for (const field of ["main_ideas", "important_details", "formulas_or_rules", "processes_or_steps", "common_misunderstandings", "exam_focus"]) {
    if (!Array.isArray(pkg.study_notes[field])) pkg.study_notes[field] = [];
  }
  if (!Array.isArray(pkg.study_notes.comparisons)) pkg.study_notes.comparisons = [];

  const hasContent = pkg.study_notes.main_ideas.length > 0 || pkg.study_notes.important_details.length > 0;
  report.study_notes = hasContent ? { ok: true } : { ok: false, reason: "study_notes is missing or empty." };
}

// Sections beyond the ones tracked in `sections` still need normalizing —
// an omitted/malformed study_scaffolding/etc. would otherwise still slip
// through as "completed." These always default to a
// safe empty value rather than being flagged for recovery: none of them are
// as user-blocking as a missing quiz/summary, and there's no
// REGENERATABLE_SECTIONS entry for most of them anyway.
//
// Split by which half's JSON structure actually owns each field (see
// prompt/schema.js's TEACHING_JSON_STRUCTURE_FULL vs ASSESSMENT_JSON_STRUCTURE
// — `learning_path` i.e. learning_objectives/prerequisites/
// recommended_next_steps is deceptively part of ASSESSMENT, not teaching)
// so a scoped validateSections() call (see below) only defaults the fields
// that call actually owns — defaulting the OTHER half's fields here would
// silently overwrite already-good saved content when only one half's
// result gets merged back into an existing document, which is exactly the
// deferred-generation scenario this scoping exists for.
function defaultTeachingAuxiliaryFields(pkg) {
  if (!pkg.study_scaffolding || typeof pkg.study_scaffolding !== "object") {
    pkg.study_scaffolding = { mental_model_anchor: "", cognitive_roadmap: [], retention_strategy: "" };
  }
  if (!Array.isArray(pkg.edge_cases_and_limits)) pkg.edge_cases_and_limits = [];
  if (!Array.isArray(pkg.transcription_corrections)) pkg.transcription_corrections = [];
}

function defaultAssessmentAuxiliaryFields(pkg) {
  if (!Array.isArray(pkg.learning_objectives)) pkg.learning_objectives = [];
  if (!Array.isArray(pkg.prerequisites)) pkg.prerequisites = [];
  if (!Array.isArray(pkg.recommended_next_steps)) pkg.recommended_next_steps = [];
}

/**
 * Soft-validates and locally repairs a freshly generated package.
 * Never throws for a bad section — only if `pkg` itself isn't a usable
 * object at all. Returns { pkg, sections, warnings }, where `sections` maps
 * every CHECKED section name to `{ ok: true }` or `{ ok: false, reason }` —
 * a section outside the current `scope` (see below) is omitted from
 * `sections` entirely, not marked ok, so recoverInvalidSections never tries
 * to "recover" content this call was never asked to produce.
 *
 * `scope` (UX_AI_OPTIMIZATION_PLAN.md Section 7 — deferred assessment
 * generation):
 *  - "full" (default): both halves present — the original, unchanged
 *    behavior, used by chunkedGeneration.js and anything regenerating
 *    everything at once.
 *  - "teaching": only summary/study_notes/core_concepts/etc. are present;
 *    quiz/flashcards/practice_tasks/true_false are deliberately absent (not
 *    yet generated), not a validation failure.
 *  - "assessment": the inverse — only quiz/flashcards/etc. are present;
 *    summary/study_notes/core_concepts are untouched on purpose (already
 *    saved from an earlier teaching-only call this response doesn't
 *    repeat). Critically, this must NOT default the teaching-owned
 *    auxiliary fields (study_scaffolding, ...) — doing so would hand the
 *    caller empty values for fields that already have real, saved content,
 *    which is exactly what would get silently clobbered if that caller
 *    merges the whole `pkg` back into an existing document.
 */
export function validateSections(pkg, counts, images = [], { scope = "full" } = {}) {
  if (!pkg || typeof pkg !== "object") {
    throw new Error("The AI did not return a usable study package object.");
  }

  const validIds = new Set(images.map((img) => img.id));
  const warnings = [];
  const report = {};

  if (!pkg.metadata || typeof pkg.metadata !== "object") pkg.metadata = {};

  if (scope !== "assessment") {
    validateSummary(pkg, validIds, report, warnings);
    validateStudyNotes(pkg, report, warnings);
  }

  for (const field of ["quiz", "flashcards", "true_false_questions", "practice_tasks", "core_concepts"]) {
    const isAssessmentField = ASSESSMENT_FIELDS.includes(field);
    if (scope === "teaching" && isAssessmentField) continue;
    if (scope === "assessment" && !isAssessmentField) continue;

    warnings.push(...repairArraySection(pkg, field));
    const countKey = SCALED_SECTIONS[field];
    const count = pkg[field].length;
    if (count === 0) {
      report[field] = { ok: false, reason: `"${field}" had no valid items after repair.` };
    } else if (countKey && !withinRange(count, counts[countKey])) {
      report[field] = { ok: false, reason: `"${field}" has ${count} items — expected roughly ${counts[countKey]} for this amount of material.` };
    } else {
      report[field] = { ok: true };
    }
  }

  if (scope !== "assessment") defaultTeachingAuxiliaryFields(pkg);
  if (scope !== "teaching") defaultAssessmentAuxiliaryFields(pkg);

  if (warnings.length) console.warn("[package-validator] warnings:", warnings);

  return { pkg, sections: report, warnings };
}

// Surfaces validateSections' soft-repair warnings (a dropped malformed
// formula, a defaulted study_notes section, an out-of-range item count) to
// the admin ErrorLog — previously these reached only console.warn, so a
// systematic regression (e.g. the model starting to under-escape LaTeX
// across many generations) was invisible outside individual packages/raw
// stdout. See STUDY_NOTES_SPEC.md §21 item 4. One entry per generation call
// (not per warning line) so a chapter-heavy package with several dropped
// formulas doesn't spam the log — the full list is still in `context`.
export function logValidationWarnings(warnings, ctx = {}) {
  if (!warnings?.length) return;
  logWarning(`Study package validation: ${warnings.length} warning(s) during generation.`, {
    packageId: ctx.packageId,
    ownerId: ctx.ownerId,
    warnings,
  });
}

/**
 * Validates/repairs the raw value of ONE regenerated section (the response
 * to a targeted single-section AI call) — shared by recoveryManager.js
 * (automatic recovery during generation) and sectionGeneration.js (the
 * manual /regenerate route), so both paths hold a regenerated section to
 * the same bar instead of two hand-rolled checks. Throws if the section is
 * still unusable after repair — the caller decides what to do with that
 * (recoveryManager defaults to empty and continues; the manual route
 * surfaces the error to the user).
 */
export function validateSectionValue(section, value, counts) {
  if (value === undefined || value === null) {
    throw new Error(`The AI's response is missing the "${section}" section.`);
  }

  const repairConfig = ITEM_REPAIR_CONFIG[section];
  if (repairConfig) {
    if (!Array.isArray(value)) throw new Error(`"${section}" must be an array.`);
    const { items, warnings } = repairItems(value, repairConfig);
    if (items.length === 0) throw new Error(`"${section}" had no valid items after repair.`);
    if (warnings.length) console.warn(`[package-validator] "${section}" regeneration warnings:`, warnings);
    value = items;

    const countKey = SCALED_SECTIONS[section];
    if (countKey && !withinRange(value.length, counts[countKey])) {
      throw new Error(`"${section}" has ${value.length} items — expected roughly ${counts[countKey]} for this amount of material.`);
    }
    return value;
  }

  if (section === "summary") {
    if (!Array.isArray(value) || value.length === 0) throw new Error('"summary" must be a non-empty array.');
    return value;
  }
  if (section === "study_notes" || section === "edge_cases_and_limits") {
    return value;
  }

  return value;
}
