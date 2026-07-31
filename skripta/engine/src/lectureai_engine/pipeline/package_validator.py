"""JSON validator + final validation stage — Python port of
server/src/ai/pipeline/packageValidator.js. SOFT validation: never raises
for a bad section — it repairs what it can locally and reports what's still
broken in `sections`, so the caller can regenerate ONLY those sections and
merge the result back in. The only thing that still raises is a
structurally unusable response (not an object at all) — that's not a
validation failure to recover from, it's not a package.
"""

from .section_validators import (
    SCALED_SECTIONS,
    is_non_empty_string,
    repair_items,
    repair_quiz_item,
    repair_true_false_item,
    sanitize_chapter_formulas,
    sanitize_chapter_images,
    within_range,
)


class PackageValidationError(Exception):
    """Raised only when the top-level response isn't a usable object at
    all — every other validation problem is soft (see module docstring)."""


class SectionValidationError(Exception):
    """Raised by validate_section_value when a single regenerated section
    is still unusable after repair — the caller decides what to do with it
    (default to empty and continue, or surface the error to the user)."""


# Per-section item-level repair rules, shared between full-package
# validation and single-section regeneration validation — one definition of
# "what a valid quiz item looks like," used everywhere a quiz section is
# checked instead of two copies drifting apart.
ITEM_REPAIR_CONFIG = {
    "quiz": {"fields_required": ["question", "explanation"], "repair": repair_quiz_item},
    "flashcards": {"fields_required": ["front", "back"], "repair": None},
    "true_false_questions": {"fields_required": ["statement", "explanation"], "repair": repair_true_false_item},
    # expected_answer/key_terms aren't required: they power deterministic
    # client-side answer-checking, but a task missing them is still usable
    # (falls back to the plain hint/solution disclosure) — not worth
    # discarding an otherwise-good item over, unlike task/solution.
    "practice_tasks": {"fields_required": ["task", "solution"], "repair": None},
    "core_concepts": {"fields_required": ["term", "definition"], "repair": None},
}

# Which array sections belong to which generation half — used by the
# `scope` option so a teaching-only or assessment-only response doesn't get
# the OTHER half's missing fields flagged as a validation failure.
ASSESSMENT_FIELDS = ["quiz", "flashcards", "true_false_questions", "practice_tasks"]


def _repair_array_section(pkg, field, warnings):
    config = ITEM_REPAIR_CONFIG[field]
    items, item_warnings = repair_items(pkg.get(field), fields_required=config["fields_required"], repair=config["repair"])
    pkg[field] = items
    warnings.extend(item_warnings)


def _validate_summary(pkg, valid_ids, report, warnings):
    summary = pkg.get("summary")
    if not isinstance(summary, list):
        summary = []
    cleaned = []
    for c in summary:
        if isinstance(c, dict) and is_non_empty_string(c.get("topic_title")) and is_non_empty_string(c.get("description")):
            cleaned.append(
                {
                    **c,
                    "images": sanitize_chapter_images(c.get("images"), valid_ids, warnings),
                    "formulas": sanitize_chapter_formulas(c.get("formulas"), warnings),
                }
            )
    pkg["summary"] = cleaned
    report["summary"] = {"ok": True} if cleaned else {"ok": False, "reason": "summary is missing or has no usable chapters."}


def _validate_study_notes(pkg, report, warnings):
    study_notes = pkg.get("study_notes")
    if not isinstance(study_notes, dict):
        warnings.append("study_notes missing or malformed — defaulted.")
        study_notes = {}
        pkg["study_notes"] = study_notes
    for field in ["main_ideas", "important_details", "formulas_or_rules", "processes_or_steps", "common_misunderstandings", "exam_focus"]:
        if not isinstance(study_notes.get(field), list):
            study_notes[field] = []
    if not isinstance(study_notes.get("comparisons"), list):
        study_notes["comparisons"] = []

    has_content = len(study_notes["main_ideas"]) > 0 or len(study_notes["important_details"]) > 0
    report["study_notes"] = {"ok": True} if has_content else {"ok": False, "reason": "study_notes is missing or empty."}


def _default_teaching_auxiliary_fields(pkg):
    if not isinstance(pkg.get("study_scaffolding"), dict):
        pkg["study_scaffolding"] = {"mental_model_anchor": "", "cognitive_roadmap": [], "retention_strategy": ""}
    if not isinstance(pkg.get("edge_cases_and_limits"), list):
        pkg["edge_cases_and_limits"] = []
    if not isinstance(pkg.get("transcription_corrections"), list):
        pkg["transcription_corrections"] = []


def _default_assessment_auxiliary_fields(pkg):
    for field in ["learning_objectives", "prerequisites", "recommended_next_steps"]:
        if not isinstance(pkg.get(field), list):
            pkg[field] = []


def validate_sections(pkg, counts, images=None, scope="full"):
    """Soft-validates and locally repairs a freshly generated package.
    Never raises for a bad section — only if `pkg` itself isn't a usable
    object at all. Returns {"pkg", "sections", "warnings"}, where `sections`
    maps every CHECKED section name to {"ok": True} or {"ok": False,
    "reason": ...} — a section outside `scope` is omitted entirely, not
    marked ok, so the recovery step never tries to "recover" content this
    call was never asked to produce.

    `scope`: "full" (default, both halves present), "teaching" (assessment
    fields deliberately absent, not a failure), or "assessment" (the
    inverse — critically, this must NOT default the teaching-owned
    auxiliary fields, since that would hand the caller empty values for
    fields that already have real, saved content).
    """
    if not isinstance(pkg, dict):
        raise PackageValidationError("The AI did not return a usable study package object.")

    images = images or []
    valid_ids = {img["id"] for img in images}
    warnings = []
    report = {}

    if not isinstance(pkg.get("metadata"), dict):
        pkg["metadata"] = {}

    if scope != "assessment":
        _validate_summary(pkg, valid_ids, report, warnings)
        _validate_study_notes(pkg, report, warnings)

    for field in ["quiz", "flashcards", "true_false_questions", "practice_tasks", "core_concepts"]:
        is_assessment_field = field in ASSESSMENT_FIELDS
        if scope == "teaching" and is_assessment_field:
            continue
        if scope == "assessment" and not is_assessment_field:
            continue

        _repair_array_section(pkg, field, warnings)
        count_key = SCALED_SECTIONS.get(field)
        count = len(pkg[field])
        if count == 0:
            report[field] = {"ok": False, "reason": f'"{field}" had no valid items after repair.'}
        elif count_key and not within_range(count, counts[count_key]):
            report[field] = {"ok": False, "reason": f'"{field}" has {count} items — expected roughly {counts[count_key]} for this amount of material.'}
        else:
            report[field] = {"ok": True}

    if scope != "assessment":
        _default_teaching_auxiliary_fields(pkg)
    if scope != "teaching":
        _default_assessment_auxiliary_fields(pkg)

    return {"pkg": pkg, "sections": report, "warnings": warnings}


def validate_section_value(section, value, counts):
    """Validates/repairs the raw value of ONE regenerated section — shared
    by the recovery step and manual regeneration, so both paths hold a
    regenerated section to the same bar. Raises SectionValidationError if
    the section is still unusable after repair."""
    if value is None:
        raise SectionValidationError(f'The AI\'s response is missing the "{section}" section.')

    repair_config = ITEM_REPAIR_CONFIG.get(section)
    if repair_config:
        if not isinstance(value, list):
            raise SectionValidationError(f'"{section}" must be an array.')
        items, _warnings = repair_items(value, fields_required=repair_config["fields_required"], repair=repair_config["repair"])
        if len(items) == 0:
            raise SectionValidationError(f'"{section}" had no valid items after repair.')
        value = items

        count_key = SCALED_SECTIONS.get(section)
        if count_key and not within_range(len(value), counts[count_key]):
            raise SectionValidationError(f'"{section}" has {len(value)} items — expected roughly {counts[count_key]} for this amount of material.')
        return value

    if section == "summary":
        if not isinstance(value, list) or len(value) == 0:
            raise SectionValidationError('"summary" must be a non-empty array.')
        return value

    return value
