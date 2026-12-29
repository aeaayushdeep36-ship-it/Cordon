"""Minimal async Groq chat client (OpenAI-compatible endpoint).

Uses ``httpx`` directly so every response's rate-limit headers,
``system_fingerprint`` and ``model`` are visible and logged. Every call goes
through the model's ``RateLimiter``. The API key is sent only in the
``Authorization`` header and never written to logs.
"""

from __future__ import annotations

import json
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import httpx

from cordon.llm.limiter import (
    GROQ_FREE_LIMITS,
    DailyQuotaExhausted,
    RateLimiter,
    parse_reset,
)

GROQ_BASE_URL = "https://api.groq.com/openai/v1"
MAX_RETRY_AFTER_SECONDS = 120.0  # beyond this a 429 is a spent quota, not a burst worth waiting out
RATE_HEADERS = (
    "x-ratelimit-limit-requests",
    "x-ratelimit-limit-tokens",
    "x-ratelimit-remaining-requests",
    "x-ratelimit-remaining-tokens",
    "x-ratelimit-reset-requests",
    "x-ratelimit-reset-tokens",
    "retry-after",
)


class GroqError(Exception):
    def __init__(
        self, message: str, *, status: int | None = None, body: Any = None, retry_after: float | None = None
    ) -> None:
        super().__init__(message)
        self.status = status
        self.body = body
        self.retry_after = retry_after  # seconds Groq asked us to wait, when it said


class GroqGenerationFailed(GroqError):
    """The model's output failed Groq's JSON/schema validation (HTTP 400 json_validate_failed)."""


class GroqRateLimited(GroqError):
    """Daily quota gone, or still 429 after retries. Fall back to Replay."""


@dataclass
class ChatResult:
    response: dict[str, Any]
    model: str | None
    system_fingerprint: str | None
    usage: dict[str, Any]
    latency_ms: float
    rate_headers: dict[str, str]
    call_id: str
    estimated_tokens: int

    @property
    def message(self) -> dict[str, Any]:
        return self.response["choices"][0]["message"]

    @property
    def content(self) -> str | None:
        return self.message.get("content")

    @property
    def tool_calls(self) -> list[dict[str, Any]]:
        return self.message.get("tool_calls") or []

    @property
    def total_tokens(self) -> int | None:
        return self.usage.get("total_tokens")


def estimate_tokens(body: dict[str, Any]) -> int:
    """Conservative estimate: ~3 characters per input token, plus the full output budget."""
    prompt_chars = len(json.dumps({k: v for k, v in body.items() if k != "max_completion_tokens"}))
    return prompt_chars // 3 + 1 + int(body.get("max_completion_tokens") or 0)


@dataclass
class GroqClient:
    api_key: str
    base_url: str = GROQ_BASE_URL
    limiters: dict[str, RateLimiter] = field(
        default_factory=lambda: {model: RateLimiter(limits) for model, limits in GROQ_FREE_LIMITS.items()}
    )
    transport: httpx.AsyncBaseTransport | None = None
    call_log: Path | None = None
    timeout: float = 60.0
    max_retries: int = 2
    key_slot: str | None = None  # which key this client holds ("main" or "test"); logged, never the key

    def __post_init__(self) -> None:
        if not self.api_key:
            raise ValueError("Groq API key is empty")
        self._http = httpx.AsyncClient(
            base_url=self.base_url,
            timeout=self.timeout,
            transport=self.transport,
            headers={"Authorization": f"Bearer {self.api_key}"},
        )
        if self.call_log:
            Path(self.call_log).parent.mkdir(parents=True, exist_ok=True)

    async def aclose(self) -> None:
        await self._http.aclose()

    async def __aenter__(self) -> GroqClient:
        return self

    async def __aexit__(self, *exc: object) -> None:
        await self.aclose()

    def _log(self, entry: dict[str, Any]) -> None:
        if self.call_log:
            if self.key_slot:
                entry = {**entry, "key_slot": self.key_slot}
            with Path(self.call_log).open("a", encoding="utf-8", newline="\n") as fh:
                fh.write(json.dumps(entry, ensure_ascii=False) + "\n")

    async def chat(
        self,
        *,
        model: str,
        messages: list[dict[str, Any]],
        max_completion_tokens: int = 1024,
        **params: Any,
    ) -> ChatResult:
        limiter = self.limiters.get(model)
        if limiter is None:
            raise GroqError(f"no rate limiter configured for model {model!r}")
        body: dict[str, Any] = {
            "model": model,
            "messages": messages,
            "max_completion_tokens": max_completion_tokens,
            **{k: v for k, v in params.items() if v is not None},
        }
        estimated = estimate_tokens(body)
        call_id = f"llm_{uuid.uuid4().hex[:12]}"

        for attempt in range(self.max_retries + 1):
            try:
                ticket = await limiter.acquire(estimated, output_tokens=max_completion_tokens)
            except DailyQuotaExhausted as exc:
                self._log({"call_id": call_id, "ts": time.time(), "model": model, "status": "quota_exhausted", "error": str(exc)})
                raise GroqRateLimited(str(exc)) from None

            started = time.perf_counter()
            try:
                resp = await self._http.post("/chat/completions", json=body)
            except httpx.HTTPError as exc:
                # Nothing was billed for a request that got no response; free the reservation.
                limiter.settle(ticket, 0, 0)
                self._log({"call_id": call_id, "ts": time.time(), "model": model, "status": "transport_error",
                           "attempt": attempt, "error": repr(exc)})
                if attempt == self.max_retries:
                    raise GroqError(f"request to Groq failed: {exc!r}") from None
                await limiter.sleep(2.0 * (attempt + 1))
                continue
            latency_ms = (time.perf_counter() - started) * 1000
            rate_headers = {h: resp.headers[h] for h in RATE_HEADERS if h in resp.headers}
            limiter.observe_headers(resp.headers)

            try:
                payload = resp.json()
            except ValueError:
                payload = {"raw": resp.text[:2000]}

            if resp.status_code == 429:
                limiter.settle(ticket, 0)
                retry_after = parse_reset(resp.headers.get("retry-after")) or 2.0
                limiter.block_for(retry_after)
                self._log({
                    "call_id": call_id, "ts": time.time(), "model": model, "status": 429,
                    "attempt": attempt, "rate_headers": rate_headers, "error": payload,
                })
                if retry_after > MAX_RETRY_AFTER_SECONDS:
                    # A wait this long means a daily limit, not a burst. Sleeping through it would hold
                    # the caller for hours (and stop a fallback key from taking over), so fail now.
                    raise GroqRateLimited(f"Groq returned 429 with retry-after {retry_after:.0f}s",
                                          status=429, body=payload, retry_after=retry_after)
                if attempt == self.max_retries:
                    raise GroqRateLimited("Groq returned 429 after retries", status=429, body=payload,
                                          retry_after=retry_after)
                continue

            if resp.status_code >= 400:
                limiter.settle(ticket, 0)
                self._log({
                    "call_id": call_id, "ts": time.time(), "model": model, "status": resp.status_code,
                    "request": body, "error": payload, "rate_headers": rate_headers,
                })
                code = (payload.get("error") or {}).get("code") if isinstance(payload, dict) else None
                cls = GroqGenerationFailed if code == "json_validate_failed" else GroqError
                raise cls(
                    f"Groq returned HTTP {resp.status_code}" + (f" ({code})" if code else ""),
                    status=resp.status_code, body=payload,
                )

            usage = payload.get("usage") or {}
            # Prompt Guard reports total_tokens=0 but still spends tokens/min quota
            # (observed Dec 19, 2026), so never settle below prompt + completion.
            billed = max(
                int(usage.get("total_tokens") or 0),
                int(usage.get("prompt_tokens") or 0) + int(usage.get("completion_tokens") or 0),
            )
            limiter.settle(ticket, billed if usage else None, usage.get("completion_tokens") if usage else None)
            result = ChatResult(
                response=payload,
                model=payload.get("model"),
                system_fingerprint=payload.get("system_fingerprint"),
                usage=usage,
                latency_ms=latency_ms,
                rate_headers=rate_headers,
                call_id=call_id,
                estimated_tokens=estimated,
            )
            self._log({
                "call_id": call_id, "ts": time.time(), "status": resp.status_code,
                "requested_model": model, "model": result.model,
                "system_fingerprint": result.system_fingerprint, "usage": usage,
                "estimated_tokens": estimated, "latency_ms": round(latency_ms, 1),
                "rate_headers": rate_headers, "request": body, "response": payload,
            })
            return result

        raise AssertionError("unreachable")
