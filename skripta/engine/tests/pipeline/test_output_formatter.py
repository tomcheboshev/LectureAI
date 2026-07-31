from lectureai_engine.pipeline.output_formatter import format_ai_content, normalize_markdown, strip_emojis


def test_removes_a_simple_emoji_and_collapses_the_resulting_double_space():
    assert strip_emojis("Great job! \U0001F389 Keep going.") == "Great job! Keep going."


def test_removes_a_zwj_sequence_emoji_with_no_orphaned_joiner_left_behind():
    with_family = "The team \U0001F468‍\U0001F469‍\U0001F467 worked together."
    result = strip_emojis(with_family)
    assert result == "The team worked together."
    assert "‍" not in result


def test_removes_a_skin_tone_modified_emoji_fully():
    with_skin_tone = "Nice work \U0001F44D\U0001F3FD everyone."
    assert strip_emojis(with_skin_tone) == "Nice work everyone."


def test_removes_a_keycap_sequence_fully():
    with_keycap = "Step 1️⃣ is the first step."
    assert strip_emojis(with_keycap) == "Step is the first step."


def test_leaves_non_emoji_unicode_untouched():
    text = "Café, naïve, Über — 日本語のテスト — Ω, π"
    assert strip_emojis(text) == text


def test_trims_leading_and_trailing_whitespace_left_by_an_emoji():
    assert strip_emojis("\U0001F389 Great job!") == "Great job!"
    assert strip_emojis("Great job! \U0001F389") == "Great job!"


def test_does_not_collapse_whitespace_inside_a_fenced_code_block():
    with_code = "Explanation:\n```python\ndef f(x):\n    return x  +  1\n```\nDone."
    assert strip_emojis(with_code) == with_code


def test_still_removes_an_emoji_inside_a_fenced_code_block_without_touching_indentation():
    with_emoji_in_code = "```python\n# \U0001F389 comment\ndef f():\n    pass\n```"
    result = strip_emojis(with_emoji_in_code)
    assert "    pass" in result
    assert "\U0001F389" not in result


def test_downgrades_deep_headings_to_h3():
    assert normalize_markdown("#### Deep Heading\ntext") == "### Deep Heading\ntext"
    assert normalize_markdown("##### Deeper\ntext") == "### Deeper\ntext"
    assert normalize_markdown("###### Deepest\ntext") == "### Deepest\ntext"


def test_leaves_h1_through_h3_untouched():
    assert normalize_markdown("# H1\n## H2\n### H3") == "# H1\n## H2\n### H3"


def test_collapses_3_or_more_newlines_to_2():
    assert normalize_markdown("Para one.\n\n\n\nPara two.") == "Para one.\n\nPara two."


def test_does_not_touch_a_fake_heading_or_extra_blank_lines_inside_a_fenced_code_block():
    with_code = "text\n```\n#### not a heading\n\n\n\nstill code\n```\nmore text"
    assert normalize_markdown(with_code) == with_code


def test_recurses_through_a_nested_chapter_shaped_object_and_formats_every_string_leaf():
    input_data = {
        "metadata": {"material_category": "Programming", "video_title": "Intro \U0001F680"},
        "summary": [
            {
                "topic_title": "Stacks",
                "description": "A stack is LIFO. ✨\n\n\n\nUse it wisely.",
                "key_points": ["Push adds \U0001F534 to the top", "Pop removes from the top"],
                "formulas": [{"formula": "O(1)", "example": "éé no emoji here"}],
            }
        ],
        "quiz": [{"question": "What is a stack?", "options": ["LIFO", "FIFO"], "correctAnswer": "LIFO"}],
    }

    result = format_ai_content(input_data)

    assert result["metadata"]["video_title"] == "Intro"
    assert result["summary"][0]["description"] == "A stack is LIFO. \n\nUse it wisely."
    assert result["summary"][0]["key_points"][0] == "Push adds to the top"
    assert result["quiz"][0]["correctAnswer"] == "LIFO"


def test_leaves_numbers_booleans_and_none_unchanged():
    input_data = {"count": 5, "active": True, "missing": None}
    assert format_ai_content(input_data) == {"count": 5, "active": True, "missing": None}


def test_does_not_mutate_the_input_object():
    input_data = {"text": "Hello \U0001F44B world"}
    result = format_ai_content(input_data)
    assert input_data["text"] == "Hello \U0001F44B world"
    assert result["text"] == "Hello world"
    assert result is not input_data


def test_formats_strings_inside_nested_lists():
    input_data = {"table": [["Header ⭐", "Value"], ["Row \U0001F525", "1"]]}
    result = format_ai_content(input_data)
    assert result["table"] == [["Header", "Value"], ["Row", "1"]]
