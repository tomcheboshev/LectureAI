import time

import pytest

from lectureai_engine.ai.retry import AiProviderError, with_retry


def status_error(status, message="err"):
    return AiProviderError(message, status=status, permanent=status not in {429, 500, 502, 503, 504})


def network_error(message="fetch failed"):
    return AiProviderError(message, network_error=True)


def timeout_error():
    return AiProviderError("timed out", timed_out=True)


class TestWithRetry:
    async def test_retries_a_network_error_and_returns_the_eventual_success(self):
        calls = 0

        async def fn(attempt):
            nonlocal calls
            calls += 1
            if calls < 2:
                raise network_error()
            return "ok"

        result = await with_retry(fn, retries=2, base_delay_s=0.001)
        assert result == "ok"
        assert calls == 2

    async def test_gives_up_on_a_network_error_once_retries_are_exhausted(self):
        calls = 0

        async def fn(attempt):
            nonlocal calls
            calls += 1
            raise network_error()

        with pytest.raises(AiProviderError, match="fetch failed"):
            await with_retry(fn, retries=1, base_delay_s=0.001)
        assert calls == 2

    async def test_retries_a_retryable_http_status_with_backoff(self):
        calls = 0

        async def fn(attempt):
            nonlocal calls
            calls += 1
            if calls < 2:
                raise status_error(503)
            return "ok"

        result = await with_retry(fn, retries=2, base_delay_s=0.001)
        assert result == "ok"
        assert calls == 2

    async def test_never_retries_a_non_retryable_http_status(self):
        calls = 0

        async def fn(attempt):
            nonlocal calls
            calls += 1
            raise status_error(400)

        with pytest.raises(AiProviderError):
            await with_retry(fn, retries=2, base_delay_s=0.001)
        assert calls == 1

    async def test_never_retries_a_timeout(self):
        calls = 0

        async def fn(attempt):
            nonlocal calls
            calls += 1
            raise timeout_error()

        with pytest.raises(AiProviderError, match="timed out"):
            await with_retry(fn, retries=2, base_delay_s=0.001)
        assert calls == 1

    async def test_never_retries_a_permanent_error(self):
        calls = 0

        async def fn(attempt):
            nonlocal calls
            calls += 1
            raise AiProviderError("quota exhausted", permanent=True, quota_exhausted=True)

        with pytest.raises(AiProviderError, match="quota exhausted"):
            await with_retry(fn, retries=2, base_delay_s=0.001)
        assert calls == 1

    async def test_honors_retry_after_ms_over_exponential_backoff(self):
        calls = 0

        async def fn(attempt):
            nonlocal calls
            calls += 1
            if calls < 2:
                raise AiProviderError("rate limited", status=429, retry_after_ms=5)
            return "ok"

        start = time.monotonic()
        result = await with_retry(fn, retries=2, base_delay_s=10)
        elapsed = time.monotonic() - start

        assert result == "ok"
        assert elapsed < 1  # used the 5ms retryAfterMs, not the 10s base delay
