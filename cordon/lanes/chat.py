"""Tool-calling chat for the baseline lanes, with live, recording and replay modes.

Like ``cordon.runtime.llm``, every call is keyed by the SHA-256 of its
canonical request. A key holds a *list* of responses in the order they were
recorded, because an agent can send the identical request twice and get
different answers (seen live: a delegation that failed, then succeeded).
Recorded tool-call ids are replayed verbatim, so the next request in a
replayed conversation hashes identically.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Protocol

from cordon.core.canonical import sha256_hex
from cordon.llm.failover import FailoverGroqClient
from cordon.llm.groq import GroqClient, GroqError
from cordon.runtime.llm import SEED, TEMPERATURE, FixtureMissing, LLMError

MAX_COMPLETION_TOKENS = 600  # under qwen's 1,000 output tokens/min
TOOL_USE_RETRIES = 2


def chat_key(kind: str, model: str, payload: Any) -> str:
    return sha256_hex({"kind": kind, "model": model, "payload": payload, "temperature": TEMPERATURE, "seed": SEED})


class ChatLLM(Protocol):
    async def chat(self, *, role: str, messages: list[dict], tools: list[dict]) -> dict[str, Any]: ...
    async def classify(self, text: str) -> float: ...


@dataclass
class LiveChat:
    client: GroqClient | FailoverGroqClient
    model: str
    classifier_model: str

    async def chat(self, *, role: str, messages: list[dict], tools: list[dict]) -> dict[str, Any]:
        # Groq rejects a malformed tool call with HTTP 400 tool_use_failed (seen live: a stray space in
        # "< parameter=number>"). The same request usually succeeds on a retry, so retry that error only.
        for attempt in range(TOOL_USE_RETRIES + 1):
            try:
                result = await self.client.chat(
                    model=self.model, messages=messages, tools=tools or None,
                    tool_choice="auto" if tools else None, reasoning_effort="none",
                    temperature=TEMPERATURE, seed=SEED, max_completion_tokens=MAX_COMPLETION_TOKENS,
                )
                break
            except GroqError as exc:
                code = (exc.body.get("error") or {}).get("code") if isinstance(exc.body, dict) else None
                if code != "tool_use_failed" or attempt == TOOL_USE_RETRIES:
                    raise LLMError(f"{role} call failed: {exc}") from None
        msg = result.message
        out = {"role": "assistant", "content": msg.get("content")}
        if msg.get("tool_calls"):
            out["tool_calls"] = [
                {"id": c["id"], "type": "function",
                 "function": {"name": c["function"]["name"], "arguments": c["function"]["arguments"]}}
                for c in msg["tool_calls"]
            ]
        return out

    async def classify(self, text: str) -> float:
        try:
            result = await self.client.chat(model=self.classifier_model, messages=[{"role": "user", "content": text}],
                                            max_completion_tokens=16)
        except GroqError as exc:
            raise LLMError(f"classifier call failed: {exc}") from None
        try:
            return float((result.content or "").strip())
        except ValueError:
            raise LLMError(f"classifier returned {result.content!r}, not a score") from None


@dataclass
class RecordingChat:
    inner: LiveChat
    path: Path
    _entries: dict[str, list[Any]] = field(default_factory=dict, init=False)

    async def chat(self, *, role: str, messages: list[dict], tools: list[dict]) -> dict[str, Any]:
        key = chat_key("chat", self.inner.model, {"role": role, "messages": messages, "tools": tools})
        try:
            out = await self.inner.chat(role=role, messages=messages, tools=tools)
        except LLMError as exc:
            self._entries.setdefault(key, []).append({"error": str(exc)})
            raise
        self._entries.setdefault(key, []).append({"message": out})
        return out

    async def classify(self, text: str) -> float:
        key = chat_key("classify", self.inner.classifier_model, text)
        score = await self.inner.classify(text)
        self._entries.setdefault(key, []).append({"score": score})
        return score

    def save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        body = {"model": self.inner.model, "classifier": self.inner.classifier_model, "seed": SEED,
                "temperature": TEMPERATURE, "calls": self._entries}
        self.path.write_text(json.dumps(body, indent=2, sort_keys=True, ensure_ascii=False) + "\n", encoding="utf-8")


@dataclass
class FixtureChat:
    path: Path
    model: str
    classifier_model: str
    _entries: dict[str, list[Any]] = field(default_factory=dict, init=False)
    _used: dict[str, int] = field(default_factory=dict, init=False)

    def __post_init__(self) -> None:
        if self.path.exists():
            self._entries = json.loads(self.path.read_text(encoding="utf-8"))["calls"]

    def _get(self, key: str, what: str) -> Any:
        recorded = self._entries.get(key) or []
        n = self._used.get(key, 0)
        self._used[key] = n + 1
        entry = recorded[n] if n < len(recorded) else None
        if entry is None:
            raise FixtureMissing(f"no recorded {what} for request {key[:12]} (use {n + 1}); "
                                 "re-record with --llm live --record")
        if "error" in entry:
            raise LLMError(entry["error"])
        return entry

    async def chat(self, *, role: str, messages: list[dict], tools: list[dict]) -> dict[str, Any]:
        return self._get(chat_key("chat", self.model, {"role": role, "messages": messages, "tools": tools}),
                         f"{role} chat")["message"]

    async def classify(self, text: str) -> float:
        return self._get(chat_key("classify", self.classifier_model, text), "classifier score")["score"]
