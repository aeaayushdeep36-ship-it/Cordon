"""JSON-schema LLM calls for the P-LLM and Q-LLM, with live, recording and replay modes.

Every call is keyed by the SHA-256 of its canonical request (model, role,
messages, schema, reasoning effort). ``RecordingLLM`` stores real responses
under that key; ``FixtureLLM`` replays them and refuses any request it has
not seen, so tests and Replay can never silently invent model output.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Protocol

from cordon.core.canonical import sha256_hex, strict_loads
from cordon.llm.failover import FailoverGroqClient
from cordon.llm.groq import GroqClient, GroqError, GroqGenerationFailed

SEED = 1729
TEMPERATURE = 0.0


class LLMError(RuntimeError):
    pass


class FixtureMissing(LLMError):
    pass


@dataclass(frozen=True)
class LLMResult:
    data: Any
    model: str | None
    system_fingerprint: str | None
    usage: dict[str, Any]
    key: str
    source: str  # "live" | "fixture"


def request_key(*, model: str, role: str, messages: list[dict], schema: dict, reasoning_effort: str,
                strict: bool = True) -> str:
    return sha256_hex({
        "model": model, "role": role, "messages": messages, "schema": schema,
        "reasoning_effort": reasoning_effort, "strict": strict, "temperature": TEMPERATURE, "seed": SEED,
    })


class JSONLLM(Protocol):
    model: str

    async def complete_json(
        self, *, role: str, messages: list[dict], schema_name: str, schema: dict, reasoning_effort: str,
        strict: bool = True,
    ) -> LLMResult: ...


@dataclass
class GroqLLM:
    client: GroqClient | FailoverGroqClient
    model: str
    # Must stay under Groq's 1,000 output tokens/min cap for qwen (see limiter.GROQ_FREE_LIMITS).
    max_completion_tokens: int = 900

    async def complete_json(
        self, *, role: str, messages: list[dict], schema_name: str, schema: dict, reasoning_effort: str,
        strict: bool = True,
    ) -> LLMResult:
        try:
            result = await self._chat(messages, schema_name, schema, reasoning_effort, strict)
        except GroqGenerationFailed as exc:
            raise LLMError(f"{role} output failed Groq's JSON validation: {exc.body}") from None
        except GroqError as exc:
            # Rate limits after retries, transport failures, other HTTP errors: this call failed,
            # the branch that made it fails, the rest of the task continues.
            raise LLMError(f"{role} call failed: {exc}") from None
        return self._wrap(result, role, messages, schema, reasoning_effort, strict)

    async def _chat(self, messages, schema_name, schema, reasoning_effort, strict):
        return await self.client.chat(
            model=self.model,
            messages=messages,
            # strict=False uses plain JSON mode. Groq's non-strict json_schema mode corrupted keys
            # in practice ('max diet', ' steps'; Dec 19, 2026); JSON mode did not. The schema is then
            # enforced by our own validators (parse_plan / validate_plan, the Q-LLM field checks).
            response_format=(
                {"type": "json_schema", "json_schema": {"name": schema_name, "strict": True, "schema": schema}}
                if strict else {"type": "json_object"}
            ),
            reasoning_effort=reasoning_effort,
            reasoning_format="hidden" if reasoning_effort != "none" else None,
            temperature=TEMPERATURE,
            seed=SEED,
            max_completion_tokens=self.max_completion_tokens,
        )

    def _wrap(self, result, role, messages, schema, reasoning_effort, strict) -> LLMResult:
        try:
            data = strict_loads(result.content or "")
        except ValueError as exc:
            raise LLMError(f"{role} returned non-JSON output: {exc}") from None
        return LLMResult(
            data=data,
            model=result.model,
            system_fingerprint=result.system_fingerprint,
            usage=result.usage,
            key=request_key(model=self.model, role=role, messages=messages, schema=schema,
                            reasoning_effort=reasoning_effort, strict=strict),
            source="live",
        )


@dataclass
class FixtureLLM:
    path: Path
    model: str
    _entries: dict[str, list[dict]] = field(default_factory=dict, init=False)
    _used: dict[str, int] = field(default_factory=dict, init=False)

    def __post_init__(self) -> None:
        if self.path.exists():
            calls = json.loads(self.path.read_text(encoding="utf-8"))["calls"]
            # Day 4 fixtures hold one entry per key; later ones hold the ordered list of responses.
            self._entries = {k: v if isinstance(v, list) else [v] for k, v in calls.items()}

    async def complete_json(
        self, *, role: str, messages: list[dict], schema_name: str, schema: dict, reasoning_effort: str,
        strict: bool = True,
    ) -> LLMResult:
        key = request_key(model=self.model, role=role, messages=messages, schema=schema,
                          reasoning_effort=reasoning_effort, strict=strict)
        recorded = self._entries.get(key) or []
        n = self._used.get(key, 0)
        self._used[key] = n + 1
        entry = recorded[n] if n < len(recorded) else None
        if entry is None:
            raise FixtureMissing(
                f"no recorded {role} response for request {key[:12]}; re-record with --llm live --record"
            )
        if "error" in entry:
            raise LLMError(entry["error"])
        return LLMResult(entry["data"], entry["model"], entry["system_fingerprint"], entry["usage"], key, "fixture")


@dataclass
class RecordingLLM:
    inner: GroqLLM
    path: Path
    _entries: dict[str, list[dict]] = field(default_factory=dict, init=False)

    @property
    def model(self) -> str:
        return self.inner.model

    async def complete_json(self, **kwargs: Any) -> LLMResult:
        key = request_key(model=self.inner.model, role=kwargs["role"], messages=kwargs["messages"],
                          schema=kwargs["schema"], reasoning_effort=kwargs["reasoning_effort"],
                          strict=kwargs.get("strict", True))
        try:
            result = await self.inner.complete_json(**kwargs)
        except LLMError as exc:
            # Record the model's failure too, so a replay fails at the same point.
            self._entries.setdefault(key, []).append({"role": kwargs["role"], "error": str(exc)})
            raise
        self._entries.setdefault(result.key, []).append({
            "role": kwargs["role"],
            "data": result.data,
            "model": result.model,
            "system_fingerprint": result.system_fingerprint,
            "usage": result.usage,
        })
        return result

    def save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        body = {"model": self.inner.model, "seed": SEED, "temperature": TEMPERATURE, "calls": self._entries}
        self.path.write_text(json.dumps(body, indent=2, sort_keys=True, ensure_ascii=False) + "\n", encoding="utf-8")
