"""Generic "call this, retry transient failures, give up on permanent ones"
helper — Python port of server/src/ai/provider/openrouter.js's withRetry.
Provider-agnostic; any provider client raises AiProviderError with the
right flags set and this handles the retry policy uniformly.
"""

import asyncio
import logging

logger = logging.getLogger("lectureai_engine")

RETRYABLE_STATUSES = {429, 500, 502, 503, 504}


class AiProviderError(Exception):
    """Raised by any provider client. `status` is the HTTP status (None for
    a network-level failure); `permanent` means never retry (a genuine 4xx
    or quota exhaustion); `timed_out` means the request was sent but never
    answered in time (never retried against the same model — the caller
    falls back to a different model instead); `network_error` means the
    request never reached an HTTP response at all (DNS/connection/TLS
    failure — classically transient, retried like a 5xx); `retry_after_ms`
    carries the API's own Retry-After hint when present."""

    def __init__(
        self,
        message: str,
        *,
        status: int | None = None,
        permanent: bool = False,
        timed_out: bool = False,
        network_error: bool = False,
        quota_exhausted: bool = False,
        retry_after_ms: float | None = None,
    ):
        super().__init__(message)
        self.status = status
        self.permanent = permanent
        self.timed_out = timed_out
        self.network_error = network_error
        self.quota_exhausted = quota_exhausted
        self.retry_after_ms = retry_after_ms


async def with_retry(fn, *, retries: int = 1, base_delay_s: float = 2.0, label: str = "AI request"):
    """`fn(attempt: int)` is called up to `retries + 1` times total. A
    timeout or permanent error is never retried. A network error or a
    retryable HTTP status is retried with backoff — the API's own
    Retry-After header is honored over exponential backoff when present,
    capped at 60s either way."""
    last_err: AiProviderError | None = None
    for attempt in range(retries + 1):
        try:
            return await fn(attempt)
        except AiProviderError as err:
            last_err = err

            if err.permanent or err.timed_out:
                logger.error(f"{label} failed permanently (attempt {attempt + 1}/{retries + 1}): {err} — not retrying.")
                raise

            is_retryable = err.network_error or (err.status in RETRYABLE_STATUSES)
            if not is_retryable or attempt == retries:
                status_desc = f"status {err.status}" if err.status else "network error"
                logger.error(f"{label} failed ({status_desc}, attempt {attempt + 1}/{retries + 1}): {err} — giving up.")
                raise

            if err.retry_after_ms is not None:
                delay_s = min(err.retry_after_ms / 1000, 60)
                reason = "honoring the API's Retry-After header"
            else:
                delay_s = min(base_delay_s * (2**attempt), 60)
                reason = "exponential backoff"
            status_desc = f"status {err.status}" if err.status else "network error"
            logger.warning(f"{label} failed ({status_desc}): {err} — retrying in {delay_s:.1f}s ({reason}, attempt {attempt + 1}/{retries})...")
            await asyncio.sleep(delay_s)

    raise last_err
