"""Two Groq keys behind one client: calls go to the primary and move to the fallback when it cannot serve.

The keys belong to separate Groq accounts, so each has its own daily quota and its own rate limiter
(``GroqClient`` builds one per model). When the primary runs out of quota, keeps returning 429, or is
rejected (401/403), the same request is sent with the fallback. A key that failed is skipped for a
while, so every later call does not first wait on a key that is already known to be spent.

It stands in for a ``GroqClient`` wherever the runtime calls ``chat`` or ``aclose``. Only the key's slot
name ("main" or "test") is ever logged, never the key.
"""

from __future__ import annotations

import time
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from cordon.config import groq_key_chain
from cordon.llm.groq import ChatResult, GroqClient, GroqError, GroqRateLimited

# How long a key is skipped after it failed. A spent daily quota will not come back within the hour;
# a per-minute 429 usually clears within one.
QUOTA_COOLDOWN_SECONDS = 30 * 60
RATE_LIMIT_COOLDOWN_SECONDS = 60
MAX_COOLDOWN_SECONDS = 6 * 60 * 60
AUTH_STATUSES = frozenset({401, 403})


@dataclass
class FailoverGroqClient:
    clients: list[GroqClient]
    clock: Callable[[], float] = time.monotonic
    _skip_until: dict[str, float] = field(default_factory=dict, init=False)
    _dead: set[str] = field(default_factory=set, init=False)  # keys Groq rejected; never retried
    served_by: str | None = field(default=None, init=False)  # slot that served the last successful call

    def __post_init__(self) -> None:
        if not self.clients:
            raise ValueError("FailoverGroqClient needs at least one client")
        if any(not c.key_slot for c in self.clients):
            raise ValueError("every client needs a key_slot so a failover can be logged and skipped by name")

    @classmethod
    def from_env(cls, *, call_log: Path | None = None, **client_kwargs: Any) -> FailoverGroqClient:
        """One client per configured key, primary first (see ``cordon.config.groq_key_chain``)."""
        return cls([GroqClient(api_key=key, key_slot=slot, call_log=call_log, **client_kwargs)
                    for slot, key in groq_key_chain()])

    @property
    def slots(self) -> list[str]:
        return [c.key_slot for c in self.clients if c.key_slot]

    def _usable(self) -> list[GroqClient]:
        now = self.clock()
        return [c for c in self.clients
                if c.key_slot not in self._dead and self._skip_until.get(c.key_slot, 0.0) <= now]

    @staticmethod
    def _cooldown(exc: GroqRateLimited) -> float:
        """How long to skip a key that was rate limited: what Groq asked for, else a guess by cause."""
        if exc.retry_after is not None:
            return min(max(exc.retry_after, RATE_LIMIT_COOLDOWN_SECONDS), MAX_COOLDOWN_SECONDS)
        return RATE_LIMIT_COOLDOWN_SECONDS if exc.status == 429 else QUOTA_COOLDOWN_SECONDS

    async def chat(self, **request: Any) -> ChatResult:
        # If every key is cooling down, still try them in order rather than refuse outright: the cooldown
        # is a guess, and the limiter inside each client will raise at once if its quota is truly gone.
        candidates = self._usable() or [c for c in self.clients if c.key_slot not in self._dead]
        last: GroqError | None = None
        for client in candidates:
            try:
                result = await client.chat(**request)
            except GroqRateLimited as exc:
                self._skip_until[client.key_slot] = self.clock() + self._cooldown(exc)
                last = exc
            except GroqError as exc:
                if exc.status not in AUTH_STATUSES:
                    raise  # a bad request or a model failure would fail the same way on the other key
                self._dead.add(client.key_slot)
                last = exc
            else:
                self.served_by = client.key_slot
                return result
        raise last or GroqRateLimited("no Groq key is available")

    async def aclose(self) -> None:
        for client in self.clients:
            await client.aclose()

    async def __aenter__(self) -> FailoverGroqClient:
        return self

    async def __aexit__(self, *exc: object) -> None:
        await self.aclose()
