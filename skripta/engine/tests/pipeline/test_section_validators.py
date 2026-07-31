from lectureai_engine.pipeline.section_validators import (
    is_non_empty_string,
    repair_items,
    repair_quiz_item,
    repair_true_false_item,
    sanitize_chapter_formulas,
    sanitize_chapter_images,
    validate_formula,
    within_range,
)


class TestIsNonEmptyString:
    def test_rejects_non_strings_empty_strings_and_whitespace_only_strings(self):
        assert is_non_empty_string("real content") is True
        assert is_non_empty_string("") is False
        assert is_non_empty_string("   ") is False
        assert is_non_empty_string(None) is False
        assert is_non_empty_string(42) is False
        assert is_non_empty_string({}) is False


class TestWithinRange:
    def test_accepts_the_exact_target(self):
        assert within_range(10, 10) is True

    def test_accepts_reasonable_variance_around_the_target(self):
        assert within_range(7, 10) is True
        assert within_range(15, 10) is True

    def test_rejects_an_empty_or_wildly_undershooting_result(self):
        assert within_range(0, 10) is False
        assert within_range(1, 10) is False

    def test_rejects_a_wildly_overshooting_result(self):
        assert within_range(100, 10) is False

    def test_never_lets_the_minimum_drop_below_2(self):
        assert within_range(1, 1) is False
        assert within_range(2, 1) is True

    def test_rounds_a_half_up_matching_js_math_round_not_python_bankers_rounding(self):
        # Regression: target=5 -> 5*0.5 == 2.5 exactly. Python's builtin
        # round() rounds half-to-even (round(2.5) == 2), but the ported JS
        # source uses Math.round(), which always rounds .5 up
        # (Math.round(2.5) === 3) — so the true minimum for target=5 is 3,
        # not 2. This is the single most common target value (the default
        # assessment count), so getting this wrong silently accepts a
        # too-small item count as "within range".
        assert within_range(2, 5) is False
        assert within_range(3, 5) is True


class TestRepairItems:
    def test_keeps_items_that_satisfy_every_required_field(self):
        items, warnings = repair_items(
            [{"term": "API", "meaning": "Application Programming Interface"}], fields_required=["term", "meaning"]
        )
        assert len(items) == 1
        assert len(warnings) == 0

    def test_drops_an_item_missing_a_required_field_and_warns_why(self):
        items, warnings = repair_items(
            [{"term": "API", "meaning": ""}, {"term": "SDK", "meaning": "Software Dev Kit"}],
            fields_required=["term", "meaning"],
        )
        assert items == [{"term": "SDK", "meaning": "Software Dev Kit"}]
        assert "Item 0 dropped" in warnings[0]

    def test_does_not_let_one_malformed_item_discard_the_rest(self):
        arr = [{"term": "A", "meaning": "a"}, {}, {"term": "B", "meaning": "b"}, None, {"term": "C", "meaning": "c"}]
        items, _ = repair_items(arr, fields_required=["term", "meaning"])
        assert [i["term"] for i in items] == ["A", "B", "C"]

    def test_applies_a_per_item_repair_function_before_checking_required_fields(self):
        def repair(item, warnings, i):
            return {"term": item["raw"], "meaning": "repaired"} if item.get("raw") else None

        items, _ = repair_items([{"raw": "X"}, {}], fields_required=["term", "meaning"], repair=repair)
        assert items == [{"term": "X", "meaning": "repaired"}]

    def test_handles_none_input_gracefully(self):
        assert repair_items(None, fields_required=["a"]) == ([], [])


class TestRepairQuizItem:
    base = {"question": "What is 2+2?", "options": ["3", "4", "5", "6"], "correctAnswer": "4"}

    def test_keeps_an_item_whose_correct_answer_matches_an_option_exactly(self):
        assert repair_quiz_item(self.base, [], 0) == self.base

    def test_repairs_a_case_whitespace_mismatched_correct_answer(self):
        item = {**self.base, "correctAnswer": "  4 "}
        warnings = []
        repaired = repair_quiz_item(item, warnings, 0)
        assert repaired["correctAnswer"] == "4"
        assert "repaired to match option text" in warnings[0]

    def test_drops_an_item_whose_correct_answer_matches_no_option(self):
        item = {**self.base, "correctAnswer": "42"}
        warnings = []
        assert repair_quiz_item(item, warnings, 0) is None
        assert "matches no option" in warnings[0]

    def test_rejects_an_item_with_fewer_than_2_options(self):
        assert repair_quiz_item({"question": "Q?", "options": ["only one"], "correctAnswer": "only one"}, [], 0) is None

    def test_rejects_an_item_with_no_question_text(self):
        assert repair_quiz_item({"options": ["a", "b"], "correctAnswer": "a"}, [], 0) is None


class TestRepairTrueFalseItem:
    def test_passes_through_a_real_boolean_answer_unchanged(self):
        assert repair_true_false_item({"statement": "The sky is blue.", "answer": True}, [], 0) == {
            "statement": "The sky is blue.",
            "answer": True,
        }

    def test_coerces_a_stringified_boolean_into_a_real_boolean(self):
        assert repair_true_false_item({"statement": "S", "answer": "true"}, [], 0)["answer"] is True
        assert repair_true_false_item({"statement": "S", "answer": "false"}, [], 0)["answer"] is False
        assert repair_true_false_item({"statement": "S", "answer": "TRUE"}, [], 0)["answer"] is True

    def test_coerces_any_non_true_string_to_false(self):
        assert repair_true_false_item({"statement": "S", "answer": "yes"}, [], 0)["answer"] is False

    def test_rejects_an_item_with_no_statement(self):
        assert repair_true_false_item({"answer": True}, [], 0) is None


class TestSanitizeChapterImages:
    valid_ids = {"IMG0", "IMG1"}

    def test_keeps_an_image_whose_id_was_actually_offered(self):
        images = [{"id": "IMG0", "caption": "A diagram", "explanation": "Shows the pipeline"}]
        assert sanitize_chapter_images(images, self.valid_ids, []) == images

    def test_drops_a_hallucinated_image_id(self):
        warnings = []
        result = sanitize_chapter_images([{"id": "IMG99", "caption": "x", "explanation": "y"}], self.valid_ids, warnings)
        assert result == []
        assert "invalid/hallucinated reference" in warnings[0]

    def test_drops_an_image_missing_caption_or_explanation(self):
        result = sanitize_chapter_images([{"id": "IMG0", "caption": "", "explanation": "y"}], self.valid_ids, [])
        assert result == []

    def test_returns_empty_for_non_list_or_empty_input(self):
        assert sanitize_chapter_images(None, self.valid_ids, []) == []
        assert sanitize_chapter_images([], self.valid_ids, []) == []


class TestValidateFormula:
    def test_accepts_well_formed_latex_with_balanced_braces(self):
        assert validate_formula("\\frac{a}{b} = \\sqrt{c}") is True

    def test_rejects_unbalanced_braces(self):
        assert validate_formula("\\frac{a}{b") is False
        assert validate_formula("a}b") is False

    def test_rejects_a_dangling_trailing_backslash(self):
        assert validate_formula("x + y\\") is False

    def test_rejects_a_literal_dollar_sign(self):
        assert validate_formula("$x + y$") is False

    def test_rejects_raw_control_characters(self):
        # "\t" here is a real literal tab char (both Python and JS interpret
        # it that way in a plain string literal), not the LaTeX macro
        # \times — the exact corruption signature this function exists to
        # catch (an under-escaped "\times" misread as "\t" + "imes").
        assert validate_formula("x\times y") is False
        assert validate_formula("line1\nline2") is False

    def test_does_not_mistake_an_escaped_brace_for_an_unbalanced_one(self):
        assert validate_formula("\\{a, b\\}") is True

    def test_rejects_empty_or_non_string_input(self):
        assert validate_formula("") is False
        assert validate_formula(None) is False


class TestSanitizeChapterFormulas:
    def test_drops_only_the_malformed_entries(self):
        formulas = [{"formula": "\\frac{a}{b}"}, {"formula": "\\frac{a}{b"}, {"formula": "x^2"}]
        warnings = []
        result = sanitize_chapter_formulas(formulas, warnings)
        assert [f["formula"] for f in result] == ["\\frac{a}{b}", "x^2"]
        assert "1 entry with malformed LaTeX dropped" in warnings[0]

    def test_returns_empty_for_non_list_or_empty_input(self):
        assert sanitize_chapter_formulas(None, []) == []
