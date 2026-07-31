"""Process-wide rolling-window rate limiter — Python port of
server/src/ai/rateLimiter.js. Every AI call passes through this before
hitting the provider, so concurrent chapter-explanation calls (fired in
parallel by jobs/pipeline.py) share one RPM/TPM budget instead of each
independently hammering the provider and tripping its own rate limits.
"""

import asyncio
import os
import time

DEFAULT_WINDOW_S = 60.0


class RateLimiter:
    def __init__(self, rpm_limit: int | None = None, tpm_limit: int | None = None, window_s: float = DEFAULT_WINDOW_S):
        self.rpm_limit = rpm_limit if rpm_limit is not None else int(os.environ.get("GEMINI_RPM_LIMIT", 10))
        self.tpm_limit = tpm_limit if tpm_limit is not None else int(os.environ.get("GEMINI_TPM_LIMIT", 250000))
        self.window_s = window_s
        self._request_timestamps: list[float] = []
        self._token_usage: list[tuple[float, int]] = []
        # Strictly serialized: callers are admitted one at a time in FIFO
        # order via this lock, not racing a shared snapshot — two
        # concurrent callers could otherwise both observe "under budget" at
        # the same instant and both be admitted, overshooting the budget.
        self._chain_lock = asyncio.Lock()

    def _prune_expired(self, now: float) -> None:
        cutoff = now - self.window_s
        self._request_timestamps = [t for t in self._request_timestamps if t > cutoff]
        self._token_usage = [(t, tok) for t, tok in self._token_usage if t > cutoff]

    def _current_token_sum(self) -> int:
        return sum(tok for _, tok in self._token_usage)

    async def _admit(self, cost_tokens: int) -> None:
        while True:
            now = time.monotonic()
            self._prune_expired(now)
            under_rpm = len(self._request_timestamps) < self.rpm_limit
            under_tpm = self._current_token_sum() + cost_tokens <= self.tpm_limit
            if under_rpm and under_tpm:
                self._request_timestamps.append(now)
                self._token_usage.append((now, cost_tokens))
                return

            wait_s = 0.0
            if not under_rpm and self._request_timestamps:
                wait_s = max(wait_s, self.window_s - (now - self._request_timestamps[0]))
            if not under_tpm and self._token_usage:
                wait_s = max(wait_s, self.window_s - (now - self._token_usage[0][0]))
            await asyncio.sleep(max(wait_s, 0.01))

    async def acquire(self, cost_tokens: int) -> None:
        async with self._chain_lock:
            await self._admit(cost_tokens)

    def status(self) -> dict:
        """Read-only diagnostic snapshot — not a decision input."""
        now = time.monotonic()
        self._prune_expired(now)
        return {
            "requests_in_window": len(self._request_timestamps),
            "rpm_limit": self.rpm_limit,
            "tokens_in_window": self._current_token_sum(),
            "tpm_limit": self.tpm_limit,
        }
