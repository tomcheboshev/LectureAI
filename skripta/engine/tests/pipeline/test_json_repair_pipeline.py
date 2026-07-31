import pytest

from lectureai_engine.pipeline.json_repair_pipeline import (
    JsonExtractionError,
    extract_json,
    extract_json_substring,
    fix_invalid_json_escapes,
)


class TestFixInvalidJsonEscapes:
    def test_doubles_a_lone_invalid_backslash_escape(self):
        # \d is not a valid JSON escape — the model emitted a LaTeX command
        # (\delta) without doubling the backslash as instructed.
        assert fix_invalid_json_escapes('"\\delta"') == '"\\\\delta"'

    def test_leaves_an_already_valid_escape_sequence_untouched(self):
        assert fix_invalid_json_escapes('"\\n"') == '"\\n"'
        assert fix_invalid_json_escapes('"\\t"') == '"\\t"'
        assert fix_invalid_json_escapes('"\\u00e9"') == '"\\u00e9"'

    def test_does_not_redouble_the_second_half_of_an_already_correct_double_backslash(self):
        assert fix_invalid_json_escapes('"\\\\log"') == '"\\\\log"'

    def test_handles_multiple_invalid_escapes_independently(self):
        assert fix_invalid_json_escapes('"\\Sigma \\times \\nabla"') == '"\\\\Sigma \\\\times \\\\nabla"'

    def test_treats_tnrbf_as_an_under_escaped_macro_when_followed_by_another_letter(self):
        assert fix_invalid_json_escapes('"\\times"') == '"\\\\times"'  # \t + "imes"
        assert fix_invalid_json_escapes('"\\to"') == '"\\\\to"'  # \t + "o"
        assert fix_invalid_json_escapes('"\\nabla"') == '"\\\\nabla"'  # \n + "abla"
        assert fix_invalid_json_escapes('"\\frac{a}{b}"') == '"\\\\frac{a}{b}"'  # \f + "rac"
        assert fix_invalid_json_escapes('"\\begin{matrix}"') == '"\\\\begin{matrix}"'  # \b + "egin"

    def test_still_treats_tnrbf_as_a_genuine_escape_when_not_followed_by_a_letter(self):
        assert fix_invalid_json_escapes('"a\\t3"') == '"a\\t3"'
        assert fix_invalid_json_escapes('"end\\n"') == '"end\\n"'

    def test_handles_a_mix_of_valid_and_invalid_escapes_without_cross_contamination(self):
        assert fix_invalid_json_escapes('"line1\\n\\Sigma"') == '"line1\\n\\\\Sigma"'


class TestExtractJsonSubstring:
    def test_returns_the_object_as_is_when_already_clean(self):
        assert extract_json_substring('{"a":1}') == '{"a":1}'

    def test_strips_a_fence_that_wraps_the_entire_response(self):
        assert extract_json_substring('```json\n{"a":1}\n```') == '{"a":1}'
        assert extract_json_substring('```\n{"a":1}\n```') == '{"a":1}'

    def test_does_not_misfire_on_a_mermaid_fence_embedded_as_string_content(self):
        with_embedded_fence = '{"diagrams_or_tables_explained":["```mermaid\\ngraph TD\\nA-->B\\n```"],"other":"field"}'
        assert extract_json_substring(with_embedded_fence) == with_embedded_fence

    def test_extracts_a_balanced_object_out_of_surrounding_prose(self):
        with_prose = 'Here is the study package:\n{"a":1,"b":2}\nHope this helps!'
        assert extract_json_substring(with_prose) == '{"a":1,"b":2}'

    def test_does_not_miscount_braces_inside_a_quoted_string_value(self):
        with_braces_in_string = '{"code":"function() { return {}; }","done":true}'
        assert extract_json_substring(with_braces_in_string) == with_braces_in_string

    def test_does_not_miscount_an_escaped_quote_inside_a_string(self):
        with_escaped_quote = '{"text":"she said \\"hi\\"","n":1}'
        assert extract_json_substring(with_escaped_quote) == with_escaped_quote

    def test_returns_everything_from_the_opening_brace_for_a_truncated_response(self):
        truncated = '{"a":1,"b":[1,2,3'
        assert extract_json_substring(truncated) == truncated

    def test_returns_the_trimmed_candidate_when_there_is_no_opening_brace(self):
        assert extract_json_substring("  not json at all  ") == "not json at all"


class TestExtractJsonEndToEnd:
    def test_parses_already_valid_json(self):
        assert extract_json('{"a":1,"b":"two"}') == {"a": 1, "b": "two"}

    def test_repairs_an_under_escaped_latex_backslash(self):
        raw = '{"formula":"\\delta: Q \\times \\Sigma \\to Q"}'
        result = extract_json(raw)
        assert result["formula"] == "\\delta: Q \\times \\Sigma \\to Q"

    def test_strips_an_emoji_from_a_parsed_field_via_the_output_formatter_wiring(self):
        raw = '{"title":"Great job! \\ud83c\\udf89 Keep going."}'
        result = extract_json(raw)
        assert result["title"] == "Great job! Keep going."

    def test_does_not_corrupt_times_to_into_a_tab_plus_truncated_word(self):
        raw = '{"formula":"\\times \\to \\nabla"}'
        result = extract_json(raw)
        assert result["formula"] == "\\times \\to \\nabla"
        assert "\t" not in result["formula"]

    def test_repairs_a_trailing_comma_via_the_repair_fallback(self):
        with_trailing_comma = '{"a":1,"b":2,}'
        assert extract_json(with_trailing_comma) == {"a": 1, "b": 2}

    def test_strips_a_full_response_code_fence_before_parsing(self):
        assert extract_json('```json\n{"a":1}\n```') == {"a": 1}

    def test_raises_a_descriptive_error_for_an_empty_response(self):
        with pytest.raises(JsonExtractionError, match="The AI returned an empty response."):
            extract_json("")
        with pytest.raises(JsonExtractionError, match="The AI returned an empty response."):
            extract_json(None)

    def test_raises_a_descriptive_error_for_genuinely_unrecoverable_garbage(self):
        with pytest.raises(JsonExtractionError, match="did not return valid JSON"):
            extract_json("{{{{{{{{")
