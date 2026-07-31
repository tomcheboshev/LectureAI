import time

import httpx
import pytest

from lectureai_engine.ai.gemini_provider import GeminiProvider
from lectureai_engine.ai.rate_limiter import RateLimiter
from lectureai_engine.ai.retry import AiProviderError


def _client_for(handler) -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=httpx.MockTransport(handler))


def _success_response(text="Hello.", finish_reason="STOP"):
    return httpx.Response(
        200,
        json={
            "candidates": [{"content": {"parts": [{"text": text}]}, "finishReason": finish_reason}],
            "usageMetadata": {"promptTokenCount": 10, "candidatesTokenCount": 5, "totalTokenCount": 15},
        },
    )


@pytest.fixture(autouse=True)
def gemini_env(monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "test-key")
    monkeypatch.setenv("GEMINI_MODEL", "gemini-test-primary")
    monkeypatch.setenv("GEMINI_FALLBACK_MODEL", "gemini-test-fallback")


class TestChatComplete:
    async def test_raises_a_permanent_error_when_no_api_key_is_configured(self, monkeypatch):
        monkeypatch.delenv("GEMINI_API_KEY", raising=False)
        provider = GeminiProvider()
        with pytest.raises(AiProviderError) as exc_info:
            await provider.chat_complete(user_text="hi", max_tokens=100)
        assert exc_info.value.permanent is True

    async def test_returns_the_parsed_response_on_success(self):
        def handler(request):
            assert request.headers["x-goog-api-key"] == "test-key"
            assert "gemini-test-primary" in str(request.url)
            return _success_response("Great answer.")

        async with _client_for(handler) as client:
            provider = GeminiProvider(client=client)
            result = await provider.chat_complete(system="Be helpful.", user_text="Explain stacks.", max_tokens=100)

        assert result.text == "Great answer."
        assert result.finish_reason == "stop"
        assert result.model == "gemini-test-primary"
        assert result.usage["prompt_tokens"] == 10

    async def test_normalizes_max_tokens_finish_reason_to_length(self):
        def handler(request):
            return _success_response("truncated", finish_reason="MAX_TOKENS")

        async with _client_for(handler) as client:
            provider = GeminiProvider(client=client)
            result = await provider.chat_complete(user_text="hi", max_tokens=10)

        assert result.finish_reason == "length"

    async def test_normalizes_safety_finish_reason_to_content_filter(self):
        def handler(request):
            return _success_response("", finish_reason="SAFETY")

        async with _client_for(handler) as client:
            provider = GeminiProvider(client=client)
            result = await provider.chat_complete(user_text="hi", max_tokens=10)

        assert result.finish_reason == "content_filter"

    async def test_retries_a_503_once_and_succeeds(self):
        calls = {"count": 0}

        def handler(request):
            calls["count"] += 1
            if calls["count"] == 1:
                return httpx.Response(503, json={"error": {"message": "overloaded"}})
            return _success_response("Recovered.")

        async with _client_for(handler) as client:
            provider = GeminiProvider(client=client)
            result = await provider.chat_complete(user_text="hi", max_tokens=10)

        assert result.text == "Recovered."
        assert calls["count"] == 2

    async def test_falls_back_to_a_different_model_on_timeout(self):
        def handler(request):
            if "gemini-test-primary" in str(request.url):
                raise httpx.TimeoutException("timed out")
            return _success_response("Fallback worked.")

        async with _client_for(handler) as client:
            provider = GeminiProvider(client=client)
            result = await provider.chat_complete(user_text="hi", max_tokens=10, timeout_s=1)

        assert result.text == "Fallback worked."
        assert result.model == "gemini-test-fallback"

    async def test_raises_a_permanent_quota_exhausted_error_and_does_not_retry(self):
        calls = {"count": 0}

        def handler(request):
            calls["count"] += 1
            return httpx.Response(429, json={"error": {"status": "RESOURCE_EXHAUSTED", "message": "quota"}})

        async with _client_for(handler) as client:
            provider = GeminiProvider(client=client)
            with pytest.raises(AiProviderError) as exc_info:
                await provider.chat_complete(user_text="hi", max_tokens=10)

        assert exc_info.value.quota_exhausted is True
        assert calls["count"] == 1

    async def test_raises_a_network_error_when_the_connection_fails(self):
        def handler(request):
            raise httpx.ConnectError("connection refused")

        async with _client_for(handler) as client:
            provider = GeminiProvider(client=client)
            with pytest.raises(AiProviderError) as exc_info:
                await provider.chat_complete(user_text="hi", max_tokens=10)

        assert exc_info.value.network_error is True

    async def test_json_mode_sets_response_mime_type_in_the_request_body(self):
        captured = {}

        def handler(request):
            import json as _json

            captured["body"] = _json.loads(request.content)
            return _success_response("{}")

        async with _client_for(handler) as client:
            provider = GeminiProvider(client=client)
            await provider.chat_complete(user_text="hi", max_tokens=10, json_mode=True)

        assert captured["body"]["generationConfig"]["responseMimeType"] == "application/json"

    async def test_every_call_goes_through_the_rate_limiter(self):
        # A 1-RPM, short-window limiter should make the second call wait for
        # the window to clear instead of firing immediately — proves
        # chat_complete actually calls rate_limiter.acquire(), not just that
        # a RateLimiter object exists unused.
        limiter = RateLimiter(rpm_limit=1, tpm_limit=100000, window_s=0.3)

        async with _client_for(lambda request: _success_response("ok")) as client:
            provider = GeminiProvider(client=client, rate_limiter=limiter)
            await provider.chat_complete(user_text="first", max_tokens=10)

            start = time.monotonic()
            await provider.chat_complete(user_text="second", max_tokens=10)
            elapsed = time.monotonic() - start

        assert elapsed >= 0.2

    async def test_is_configured_reflects_the_api_key_env_var(self, monkeypatch):
        provider = GeminiProvider()
        assert provider.is_configured() is True
        monkeypatch.delenv("GEMINI_API_KEY", raising=False)
        assert provider.is_configured() is False
