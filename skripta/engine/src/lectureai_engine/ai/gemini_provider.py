"""Google Gemini provider client — Python port of
server/src/ai/provider/gemini.js. Talks to Google's Generative Language API
directly via httpx (no vendor SDK, matching the existing app's no-SDK
convention). Reuses retry.py's with_retry rather than duplicating it.
"""

import os
import re

import httpx

from .rate_limiter import RateLimiter
from .retry import RETRYABLE_STATUSES, AiProviderError, with_retry

DEFAULT_BASE_URL = "https://generativelanguage.googleapis.com/v1beta"
DEFAULT_MODEL = "gemini-2.5-flash"
DEFAULT_FALLBACK_MODEL = "gemini-2.5-flash-lite"

# Rough, deliberately conservative ~4-chars/token heuristic — matches
# openrouter.js's estimateTokensFromChars. Used only to feed the rate
# limiter's TPM budget and is never a billing figure; the real prompt/
# completion token counts come back in usageMetadata after the call.
CHARS_PER_TOKEN = 4


def estimate_tokens_from_chars(char_count: int) -> int:
    return -(-max(char_count, 0) // CHARS_PER_TOKEN)  # ceil division


class AiResponse:
    def __init__(self, text: str, finish_reason: str, model: str, usage: dict):
        self.text = text
        self.finish_reason = finish_reason
        self.model = model
        self.usage = usage

    def __eq__(self, other):
        return isinstance(other, AiResponse) and vars(self) == vars(other)

    def __repr__(self):
        return f"AiResponse(text={self.text!r}, finish_reason={self.finish_reason!r}, model={self.model!r}, usage={self.usage!r})"


_FINISH_REASON_MAP = {"MAX_TOKENS": "length", "SAFETY": "content_filter", "RECITATION": "content_filter", "STOP": "stop"}


def _normalize_finish_reason(raw: str | None) -> str:
    return _FINISH_REASON_MAP.get(raw, "stop")


_QUOTA_MESSAGE_RE = re.compile(r"credit|quota|balance|insufficient.{0,10}(funds|credits)", re.IGNORECASE)


def _is_quota_exhaustion(status: int, body: dict) -> bool:
    if status != 429:
        return False
    error = body.get("error", {}) if isinstance(body, dict) else {}
    if error.get("status") == "RESOURCE_EXHAUSTED":
        return True
    return bool(_QUOTA_MESSAGE_RE.search(str(error.get("message", ""))))


def _build_request_body(*, system: str | None, user_text: str, max_tokens: int, json_mode: bool) -> dict:
    body = {
        "contents": [{"role": "user", "parts": [{"text": user_text}]}],
        "generationConfig": {"maxOutputTokens": max_tokens},
    }
    if system:
        body["systemInstruction"] = {"parts": [{"text": system}]}
    if json_mode:
        body["generationConfig"]["responseMimeType"] = "application/json"
    return body


async def _fetch_json(client: httpx.AsyncClient, url: str, body: dict, timeout_s: float, headers: dict) -> dict:
    try:
        res = await client.post(url, json=body, headers=headers, timeout=timeout_s)
    except httpx.TimeoutException as err:
        raise AiProviderError(f"The AI service did not respond within {timeout_s:.0f}s.", timed_out=True) from err
    except httpx.HTTPError as err:
        # A connection-level failure (DNS/connection/TLS — never got an HTTP
        # response at all), distinct from both a timeout and an HTTP error
        # response. Classically transient, worth retrying with backoff.
        raise AiProviderError(f"Could not reach the AI service: {err}", network_error=True) from err

    if res.status_code >= 400:
        try:
            body_json = res.json()
        except Exception:
            body_json = {"error": {"message": res.text}}

        if _is_quota_exhaustion(res.status_code, body_json):
            raise AiProviderError(
                "AI quota temporarily exhausted. Please try again later.",
                status=res.status_code,
                permanent=True,
                quota_exhausted=True,
            )

        message = body_json.get("error", {}).get("message", f"HTTP {res.status_code}")
        retry_after_header = res.headers.get("retry-after")
        retry_after_ms = None
        if retry_after_header:
            try:
                retry_after_ms = float(retry_after_header) * 1000
            except ValueError:
                pass
        raise AiProviderError(
            message,
            status=res.status_code,
            permanent=res.status_code not in RETRYABLE_STATUSES,
            retry_after_ms=retry_after_ms,
        )

    return res.json()


class GeminiProvider:
    """Reads config lazily (at call time, not import time) so tests can set
    environment variables per-test without needing to reload the module."""

    def __init__(self, client: httpx.AsyncClient | None = None, rate_limiter: RateLimiter | None = None):
        self._client = client
        self._owns_client = client is None
        # A limiter is always created (never None) so every call goes
        # through the same admission gate whether or not a caller supplied
        # one — matches callAi.js's "every single call, regardless of kind,
        # passes through the global rate limiter" rule.
        self._rate_limiter = rate_limiter or RateLimiter()

    def _config(self):
        api_key = os.environ.get("GEMINI_API_KEY")
        base_url = os.environ.get("GEMINI_BASE_URL", DEFAULT_BASE_URL)
        model = os.environ.get("GEMINI_MODEL", DEFAULT_MODEL)
        fallback_model = os.environ.get("GEMINI_FALLBACK_MODEL", DEFAULT_FALLBACK_MODEL)
        return api_key, base_url, model, fallback_model

    def is_configured(self) -> bool:
        return bool(os.environ.get("GEMINI_API_KEY"))

    async def _attempt_model(self, client, base_url, api_key, model, *, system, user_text, max_tokens, timeout_s, json_mode, label):
        url = f"{base_url}/models/{model}:generateContent"
        headers = {"Content-Type": "application/json", "x-goog-api-key": api_key}
        body = _build_request_body(system=system, user_text=user_text, max_tokens=max_tokens, json_mode=json_mode)

        # Blocks here (potentially for seconds) until the process-wide
        # rate limiter has RPM/TPM budget for this call — see rate_limiter.py
        # for why per-job concurrency caps alone aren't enough (multiple
        # jobs' chapters can all be calling the provider at once).
        input_chars = len(system or "") + len(user_text)
        await self._rate_limiter.acquire(estimate_tokens_from_chars(input_chars) + max_tokens)

        async def call(_attempt):
            return await _fetch_json(client, url, body, timeout_s, headers)

        data = await with_retry(call, retries=1, label=f"{label} ({model})")

        candidates = data.get("candidates") or [{}]
        candidate = candidates[0]
        parts = candidate.get("content", {}).get("parts", [])
        text = "".join(p.get("text", "") for p in parts)
        finish_reason = _normalize_finish_reason(candidate.get("finishReason"))
        usage_meta = data.get("usageMetadata", {})
        usage = {
            "prompt_tokens": usage_meta.get("promptTokenCount"),
            "completion_tokens": usage_meta.get("candidatesTokenCount"),
            "total_tokens": usage_meta.get("totalTokenCount"),
        }
        return AiResponse(text=text, finish_reason=finish_reason, model=model, usage=usage)

    async def chat_complete(
        self,
        *,
        system: str | None = None,
        user_text: str,
        max_tokens: int,
        timeout_s: float = 120,
        json_mode: bool = False,
        label: str = "AI request",
    ) -> AiResponse:
        api_key, base_url, model, fallback_model = self._config()
        if not api_key:
            raise AiProviderError(
                "The AI service's API key is invalid or missing. Check the server's GEMINI_API_KEY configuration.",
                permanent=True,
            )

        client = self._client or httpx.AsyncClient()
        try:
            try:
                return await self._attempt_model(
                    client, base_url, api_key, model, system=system, user_text=user_text, max_tokens=max_tokens, timeout_s=timeout_s, json_mode=json_mode, label=label
                )
            except AiProviderError as err:
                # Automatic model fallback: ONLY on a timeout, and only once
                # — a 4xx/permanent error would fail identically on any
                # model, and a transient 5xx/429 already got its own retry
                # against the same model inside with_retry above.
                if err.timed_out and fallback_model and fallback_model != model:
                    return await self._attempt_model(
                        client, base_url, api_key, fallback_model, system=system, user_text=user_text, max_tokens=max_tokens, timeout_s=timeout_s, json_mode=json_mode, label=label
                    )
                raise
        finally:
            if self._owns_client:
                await client.aclose()
