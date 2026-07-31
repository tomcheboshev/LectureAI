import pytest

from lectureai_engine.pipeline.package_validator import (
    PackageValidationError,
    SectionValidationError,
    validate_section_value,
    validate_sections,
)

# A minimal-but-complete counts dict matching what suggested_counts() would
# produce, sized so a 5-item array is "within range" for every count-scaled
# section below.
COUNTS = {"quiz": 5, "flashcards": 5, "practice": 5, "trueFalse": 5}


def five_of(factory):
    return [factory(i) for i in range(5)]


VALID_QUIZ = five_of(lambda i: {"question": f"Question {i}?", "options": ["a", "b", "c", "d"], "correctAnswer": "a", "explanation": "Because a is correct."})
VALID_FLASHCARDS = five_of(lambda i: {"front": f"Front {i}", "back": f"Back {i}"})
VALID_TRUE_FALSE = five_of(lambda i: {"statement": f"Statement {i}", "answer": True, "explanation": "Why"})
VALID_PRACTICE = five_of(lambda i: {"task": f"Task {i}", "solution": f"Solution {i}", "expected_answer": f"A{i}", "key_terms": [f"term{i}"]})
VALID_CORE_CONCEPTS = five_of(lambda i: {"term": f"Term{i}", "definition": f"Definition {i}"})


def fully_valid_package():
    return {
        "metadata": {"material_category": "Programming"},
        "summary": [{"topic_title": "Chapter 1", "description": "A full chapter description."}],
        "study_notes": {"main_ideas": ["idea"], "important_details": []},
        "quiz": [dict(q) for q in VALID_QUIZ],
        "flashcards": [dict(f) for f in VALID_FLASHCARDS],
        "true_false_questions": [dict(t) for t in VALID_TRUE_FALSE],
        "practice_tasks": [dict(p) for p in VALID_PRACTICE],
        "core_concepts": [dict(c) for c in VALID_CORE_CONCEPTS],
    }


class TestValidateSections:
    def test_raises_only_when_the_top_level_response_is_not_a_usable_object(self):
        with pytest.raises(PackageValidationError, match="did not return a usable study package object"):
            validate_sections(None, COUNTS)
        with pytest.raises(PackageValidationError, match="did not return a usable study package object"):
            validate_sections("a string", COUNTS)

    def test_marks_every_section_ok_for_a_fully_well_formed_package(self):
        result = validate_sections(fully_valid_package(), COUNTS)
        sections = result["sections"]
        for key in ["summary", "study_notes", "quiz", "flashcards", "true_false_questions", "practice_tasks", "core_concepts"]:
            assert sections[key]["ok"] is True

    def test_never_raises_for_a_bad_section_flags_it_and_keeps_validating_the_rest(self):
        pkg = fully_valid_package()
        pkg["quiz"] = [{"question": "no options or correctAnswer"}]
        result = validate_sections(pkg, COUNTS)
        sections = result["sections"]
        assert sections["quiz"]["ok"] is False
        assert "no valid items" in sections["quiz"]["reason"]
        assert sections["flashcards"]["ok"] is True
        assert sections["core_concepts"]["ok"] is True
        assert result["pkg"]["quiz"] == []

    def test_flags_a_section_whose_item_count_is_wildly_outside_the_target_range(self):
        pkg = fully_valid_package()
        pkg["quiz"] = [VALID_QUIZ[0]]
        result = validate_sections(pkg, COUNTS)
        assert result["sections"]["quiz"]["ok"] is False
        assert "expected roughly" in result["sections"]["quiz"]["reason"]

    def test_defaults_a_missing_summary_to_empty_and_flags_it_without_raising(self):
        pkg = fully_valid_package()
        del pkg["summary"]
        result = validate_sections(pkg, COUNTS)
        assert result["pkg"]["summary"] == []
        assert result["sections"]["summary"]["ok"] is False

    def test_drops_a_chapter_image_referencing_an_id_outside_the_manifest(self):
        pkg = fully_valid_package()
        pkg["summary"][0]["images"] = [{"id": "IMG_HALLUCINATED", "caption": "x", "explanation": "y"}]
        result = validate_sections(pkg, COUNTS, images=[{"id": "IMG0"}])
        assert result["pkg"]["summary"][0]["images"] == []

    def test_keeps_a_chapter_image_whose_id_was_actually_offered(self):
        pkg = fully_valid_package()
        pkg["summary"][0]["images"] = [{"id": "IMG0", "caption": "x", "explanation": "y"}]
        result = validate_sections(pkg, COUNTS, images=[{"id": "IMG0"}])
        assert len(result["pkg"]["summary"][0]["images"]) == 1

    def test_defaults_every_auxiliary_field_to_a_safe_empty_value_when_absent(self):
        result = validate_sections(fully_valid_package(), COUNTS)
        pkg = result["pkg"]
        assert pkg["study_scaffolding"] == {"mental_model_anchor": "", "cognitive_roadmap": [], "retention_strategy": ""}
        assert pkg["edge_cases_and_limits"] == []
        assert pkg["learning_objectives"] == []
        assert pkg["transcription_corrections"] == []


class TestValidateSectionValue:
    def test_raises_when_the_regenerated_section_is_missing_entirely(self):
        with pytest.raises(SectionValidationError, match='missing the "quiz" section'):
            validate_section_value("quiz", None, COUNTS)

    def test_repairs_and_accepts_a_valid_array_shaped_section(self):
        result = validate_section_value("flashcards", [dict(f) for f in VALID_FLASHCARDS], COUNTS)
        assert len(result) == 5

    def test_raises_if_every_item_is_unusable_after_repair(self):
        with pytest.raises(SectionValidationError, match="no valid items"):
            validate_section_value("quiz", [{"question": "no options"}], COUNTS)

    def test_raises_if_the_repaired_count_is_wildly_outside_the_target_range(self):
        with pytest.raises(SectionValidationError, match="expected roughly"):
            validate_section_value("quiz", [VALID_QUIZ[0]], COUNTS)

    def test_raises_for_a_non_list_value_where_a_list_is_required(self):
        with pytest.raises(SectionValidationError, match="must be an array"):
            validate_section_value("quiz", {"not": "an array"}, COUNTS)

    def test_requires_a_non_empty_list_for_summary(self):
        with pytest.raises(SectionValidationError, match="must be a non-empty array"):
            validate_section_value("summary", [], COUNTS)
        assert len(validate_section_value("summary", [{"topic_title": "x"}], COUNTS)) == 1

    def test_passes_through_study_notes_without_item_level_repair(self):
        notes = {"main_ideas": ["x"]}
        assert validate_section_value("study_notes", notes, COUNTS) is notes
