import asyncio
import time

from lectureai_engine.ai.rate_limiter import RateLimiter


class TestRateLimiter:
    async def test_admits_requests_immediately_while_under_the_rpm_budget(self):
        limiter = RateLimiter(rpm_limit=5, tpm_limit=1000, window_s=60)
        start = time.monotonic()
        for _ in range(5):
            await limiter.acquire(10)
        elapsed = time.monotonic() - start
        assert elapsed < 0.5

    async def test_blocks_the_next_request_once_the_rpm_budget_is_exhausted(self):
        # A short window (0.3s) so the test doesn't need to wait a real 60s
        # for the budget to clear.
        limiter = RateLimiter(rpm_limit=2, tpm_limit=1000, window_s=0.3)
        await limiter.acquire(1)
        await limiter.acquire(1)

        start = time.monotonic()
        await limiter.acquire(1)  # must wait for the window to clear
        elapsed = time.monotonic() - start
        assert elapsed >= 0.2

    async def test_blocks_when_the_tpm_budget_would_be_exceeded(self):
        limiter = RateLimiter(rpm_limit=1000, tpm_limit=100, window_s=0.3)
        await limiter.acquire(80)

        start = time.monotonic()
        await limiter.acquire(50)  # 80+50 > 100, must wait
        elapsed = time.monotonic() - start
        assert elapsed >= 0.2

    async def test_admits_immediately_once_the_window_has_cleared(self):
        limiter = RateLimiter(rpm_limit=1, tpm_limit=1000, window_s=0.1)
        await limiter.acquire(1)
        await asyncio.sleep(0.15)  # let the window clear

        start = time.monotonic()
        await limiter.acquire(1)
        elapsed = time.monotonic() - start
        assert elapsed < 0.05

    async def test_serializes_concurrent_callers_so_none_overshoot_the_budget(self):
        limiter = RateLimiter(rpm_limit=3, tpm_limit=100000, window_s=60)
        results = []

        async def caller(i):
            await limiter.acquire(1)
            results.append(i)

        await asyncio.gather(*(caller(i) for i in range(3)))
        assert len(results) == 3
        assert limiter.status()["requests_in_window"] == 3

    async def test_status_reports_current_usage_without_mutating_state(self):
        limiter = RateLimiter(rpm_limit=10, tpm_limit=1000, window_s=60)
        await limiter.acquire(50)
        status = limiter.status()
        assert status["requests_in_window"] == 1
        assert status["tokens_in_window"] == 50
        assert status["rpm_limit"] == 10
        assert status["tpm_limit"] == 1000
