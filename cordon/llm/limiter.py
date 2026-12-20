"""Client-side rate limiter for Groq's free plan.

One limiter per model. It enforces requests/min and tokens/min over a sliding
60-second window, and requests/day and tokens/day per UTC day. Before a call
we reserve an estimate; afterwards ``settle`` swaps in the real token count.
Groq's own ``x-ratelimit-*`` headers and ``retry-after`` override local state,
because the organisation-wide quota is shared with anything else using the key.
"""

from __future__ import annotations

import asyncio
import re
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Awaitable, Callable, Mapping

WINDOW_SECONDS = 60.0


@dataclass(frozen=True)
class ModelLimits:
    rpm: int
    rpd: int
    tpm: int
    tpd: int
    # Output tokens per minute. Not on Groq's rate-limit page, but enforced for qwen on the
    # free plan (429 'OTPM: Limit 1000', observed Dec 19, 2026). Hidden reasoning counts.
    otpm: int | None = None


# Groq free plan, from https://console.groq.com/docs/rate-limits (checked Dec 19, 2026).
GROQ_FREE_LIMITS: dict[str, ModelLimits] = {
    "qwen/qwen3.8-27b": ModelLimits(rpm=10, rpd=100, tpm=8_000, tpd=200_000, otpm=1_000),
    "meta-llama/llama-prompt-guard-2-86m": ModelLimits(rpm=10, rpd=100, tpm=15_000, tpd=500_000),
}


class DailyQuotaExhausted(Exception):
    """No more calls today. Callers fall back to Replay instead of waiting."""


class RequestTooLarge(ValueError):
    """The estimated tokens for one call exceed the per-minute cap, so it can never run."""


_DURATION_RE = re.compile(r"(\d+(?:\.\d+)?)(ms|h|m|s)")


def parse_reset(value: str | None) -> float | None:
    """Parse Groq reset durations such as ``2m59.56s``, ``7.66s``, ``1h2m``, ``250ms``."""
    if not value:
        return None
    value = value.strip()
    try:
        return float(value)
    except ValueError:
        pass
    total = 0.0
    pos = 0
    for match in _DURATION_RE.finditer(value):
        if match.start() != pos:
            return None
        number, unit = float(match.group(1)), match.group(2)
        total += number * {"h": 3600, "m": 60, "s": 1, "ms": 0.001}[unit]
        pos = match.end()
    return total if pos == len(value) and pos > 0 else None


@dataclass
class Ticket:
    ts: float
    tokens: int
    day: str
    out_tokens: int = 0
    settled: bool = False


@dataclass
class _DayCounter:
    day: str = ""
    requests: int = 0
    tokens: int = 0


@dataclass
class RateLimiter:
    limits: ModelLimits
    clock: Callable[[], float] = time.monotonic
    wall_clock: Callable[[], float] = time.time
    sleep: Callable[[float], Awaitable[None]] = asyncio.sleep
    _window: list[Ticket] = field(default_factory=list)
    _today: _DayCounter = field(default_factory=_DayCounter)
    _blocked_until: float = 0.0
    _server_says_exhausted_day: str | None = None
    _lock: asyncio.Lock = field(default_factory=asyncio.Lock)

    def _utc_day(self) -> str:
        return datetime.fromtimestamp(self.wall_clock(), timezone.utc).strftime("%Y-%m-%d")

    def _roll_day(self) -> str:
        day = self._utc_day()
        if self._today.day != day:
            self._today = _DayCounter(day=day)
        return day

    def _prune(self, now: float) -> None:
        cutoff = now - WINDOW_SECONDS
        self._window = [t for t in self._window if t.ts > cutoff]

    def remaining_today(self) -> tuple[int, int]:
        """(requests, tokens) left today by local accounting."""
        self._roll_day()
        return (
            max(0, self.limits.rpd - self._today.requests),
            max(0, self.limits.tpd - self._today.tokens),
        )

    async def acquire(self, estimated_tokens: int, output_tokens: int = 0) -> Ticket:
        if estimated_tokens > self.limits.tpm:
            raise RequestTooLarge(
                f"estimated {estimated_tokens} tokens exceeds the {self.limits.tpm} tokens/min cap"
            )
        otpm = self.limits.otpm
        if otpm is not None and output_tokens > otpm:
            raise RequestTooLarge(f"max output {output_tokens} tokens exceeds the {otpm} output tokens/min cap")
        async with self._lock:
            while True:
                day = self._roll_day()
                if self._server_says_exhausted_day == day:
                    raise DailyQuotaExhausted("Groq reports no requests left today")
                if self._today.requests + 1 > self.limits.rpd:
                    raise DailyQuotaExhausted(f"local count reached {self.limits.rpd} requests today")
                if self._today.tokens + estimated_tokens > self.limits.tpd:
                    raise DailyQuotaExhausted(f"local count reached {self.limits.tpd} tokens today")

                now = self.clock()
                self._prune(now)
                wait = self._blocked_until - now
                used_tokens = sum(t.tokens for t in self._window)
                used_out = sum(t.out_tokens for t in self._window)
                out_ok = otpm is None or used_out + output_tokens <= otpm
                if wait <= 0 and len(self._window) < self.limits.rpm and out_ok and (
                    used_tokens + estimated_tokens <= self.limits.tpm
                ):
                    ticket = Ticket(ts=now, tokens=estimated_tokens, day=day, out_tokens=output_tokens)
                    self._window.append(ticket)
                    self._today.requests += 1
                    self._today.tokens += estimated_tokens
                    return ticket

                if wait <= 0:
                    # Wait until enough of the window expires to fit this call.
                    freed = 0
                    freed_out = 0
                    count = len(self._window)
                    wait = WINDOW_SECONDS
                    for t in self._window:  # oldest first
                        freed += t.tokens
                        freed_out += t.out_tokens
                        count -= 1
                        fits_out = otpm is None or used_out - freed_out + output_tokens <= otpm
                        if count < self.limits.rpm and fits_out and used_tokens - freed + estimated_tokens <= self.limits.tpm:
                            wait = t.ts + WINDOW_SECONDS - now
                            break
                await self.sleep(max(wait, 0.01))

    def settle(self, ticket: Ticket, actual_tokens: int | None, actual_output: int | None = None) -> None:
        """Replace the estimate with the tokens Groq actually billed."""
        if ticket.settled or actual_tokens is None:
            return
        ticket.settled = True
        if actual_output is not None:
            ticket.out_tokens = actual_output
        delta = actual_tokens - ticket.tokens
        ticket.tokens = actual_tokens
        if ticket.day == self._today.day:
            self._today.tokens = max(0, self._today.tokens + delta)

    def observe_headers(self, headers: Mapping[str, str]) -> None:
        """Fold Groq's authoritative counters into local state."""
        remaining_requests = headers.get("x-ratelimit-remaining-requests")  # per day
        if remaining_requests is not None:
            try:
                left = int(float(remaining_requests))
            except ValueError:
                left = None
            if left is not None:
                day = self._roll_day()
                self._today.requests = max(self._today.requests, self.limits.rpd - left)
                if left <= 0:
                    self._server_says_exhausted_day = day

        remaining_tokens = headers.get("x-ratelimit-remaining-tokens")  # per minute
        reset_tokens = parse_reset(headers.get("x-ratelimit-reset-tokens"))
        if remaining_tokens is not None and reset_tokens is not None:
            try:
                if int(float(remaining_tokens)) <= 0:
                    self.block_for(reset_tokens)
            except ValueError:
                pass

    def block_for(self, seconds: float) -> None:
        self._blocked_until = max(self._blocked_until, self.clock() + max(0.0, seconds))

    def mark_exhausted_today(self) -> None:
        self._server_says_exhausted_day = self._roll_day()
