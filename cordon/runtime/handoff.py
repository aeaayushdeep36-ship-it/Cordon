"""Seam B: the two-lane handoff broker.

A delegation carries two separate lanes:

* ``control_message``: a literal instruction written by the parent's P-LLM.
  It must be a plain ``str``; anything carrying labels is refused, because a
  child planner treats its instruction as trusted (Multi-CaMeL's
  instruction-channel integrity).
* ``data_handles``: named labelled values. They are copied into the child
  branch's scope of the vault with their labels intact, so the child's
  planner sees only names and provenance, and its tool calls are still
  checked against the original labels.

Budgets are attenuated: the child gets a cap per effect that may not exceed
what the parent branch is allowed (the ledger enforces this atomically).
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any

from cordon.core.handles import HandleStore
from cordon.core.labels import TypedValue
from cordon.core.ledger import EffectLedger
from cordon.runtime.events import EventLog

_NAME_RE = re.compile(r"^[a-z][a-z0-9_]{0,31}$")


class HandoffRejected(ValueError):
    pass


@dataclass(frozen=True)
class Envelope:
    root_task_id: str
    parent_branch: str
    branch_id: str
    agent: str
    control_message: str
    data_handles: Mapping[str, str]  # name -> handle id (in the child's scope)
    attenuated_budget: Mapping[str, int]

    def to_json(self) -> dict[str, Any]:
        return {
            "root_task_id": self.root_task_id,
            "branch_id": self.branch_id,
            "control_message": self.control_message,
            "data_handles": dict(self.data_handles),
            "attenuated_budget": dict(self.attenuated_budget),
        }


@dataclass
class HandoffBroker:
    session_id: str
    root_task_id: str
    store: HandleStore
    ledger: EffectLedger
    events: EventLog
    effects: tuple[str, ...]
    inputs: dict[str, dict[str, TypedValue]] = field(default_factory=dict)  # branch -> name -> value

    async def delegate(
        self,
        *,
        parent_branch: str,
        agent: str,
        control_message: Any,
        data: Mapping[str, TypedValue],
        budget: Mapping[str, int],
    ) -> Envelope:
        if not isinstance(control_message, str) or isinstance(control_message, TypedValue):
            raise HandoffRejected("control_message must be a literal string from the planner")
        if not control_message.strip():
            raise HandoffRejected("control_message is empty")
        for name, value in data.items():
            if not _NAME_RE.match(name):
                raise HandoffRejected(f"invalid handle name {name!r}")
            if not isinstance(value, TypedValue):
                raise HandoffRejected(f"data handle {name!r} must be a labelled value")

        branch_id = f"{parent_branch}/{agent}"
        # Every effect is capped for the child: unspecified effects get 0.
        caps = {effect: int(budget.get(effect, 0)) for effect in self.effects}
        for effect, amount in caps.items():
            await self.ledger.set_branch_cap(self.root_task_id, branch_id, effect, amount)

        handles: dict[str, str] = {}
        scoped: dict[str, TypedValue] = {}
        for name, value in data.items():
            # Re-scope into the child branch. Labels, sources and origin are kept as-is.
            stored = self.store.put(self.session_id, branch_id, value)
            handles[name] = stored.handle_id
            scoped[name] = stored
        self.inputs[branch_id] = scoped

        envelope = Envelope(self.root_task_id, parent_branch, branch_id, agent, control_message, handles, caps)
        self.events.emit(
            "handoff", parent_branch=parent_branch, **envelope.to_json(), agent=agent,
            handle_labels={
                n: {"integrity": v.integrity.value, "origin": v.origin_tool,
                    "readers": "public" if v.readers.is_public else sorted(v.readers.principals)}
                for n, v in scoped.items()
            },
        )
        return envelope

    def describe_inputs(self, branch_id: str) -> dict[str, str]:
        """What the child planner may know about each input: type and provenance, never the value."""
        out = {}
        for name, value in self.inputs.get(branch_id, {}).items():
            kind = type(value.value).__name__
            kind = {"str": "text", "int": "integer", "dict": "object", "list": "list", "bool": "boolean"}.get(kind, kind)
            origin = value.origin_tool or "the delegating agent"
            out[name] = f"{kind}, {value.integrity.value.lower()}, derived from {origin}"
        return out
