from lectureai_engine.ai.prompt import build_enhancement_user_message


class TestBuildEnhancementUserMessage:
    def test_numbers_each_paragraph_starting_at_zero(self):
        message = build_enhancement_user_message(["First one.", "Second one."])
        assert "[0] First one." in message
        assert "[1] Second one." in message

    def test_includes_the_total_count(self):
        message = build_enhancement_user_message(["a", "b", "c"])
        assert "3 total" in message

    def test_handles_a_single_paragraph(self):
        message = build_enhancement_user_message(["Only one."])
        assert "[0] Only one." in message
        assert "1 total" in message
