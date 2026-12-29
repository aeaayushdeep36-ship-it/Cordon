"""Branch freeze and the zero-LLM-prose Human Gate.

When the Reference Monitor refuses a call, the branch that made it is frozen
(``FROZEN_PENDING_ENDORSEMENT``) and an approval card is opened. Sibling
branches keep running. The card is built only from deterministic data: the
exact RFC 8785 tool call (with bidi, zero-width and tag characters escaped),
the policy verdicts and labels, and the budget the call would spend. Nothing
on it is written by a model.

The card is bound to ``action_hash = SHA-256(JCS({session_id, branch_id,
nonce, tool_call}))``. A decision must quote that hash, the nonce expires
after 60 seconds, and an approved nonce is spent in the same ledger
transaction that reserves the call's budget, so one approval authorizes
exactly one execution of exactly the call that was shown.
"""

from __future__ import annotations

import asyncio
import copy
import secrets
import time
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field, fields
from enum import StrEnum
from typing import Any

from cordon.core.canonical import canonicalize, compute_action_hash
from cordon.core.ledger import DEFAULT_APPROVAL_TTL_SECONDS, ApprovalExpired, EffectLedger
from cordon.core.unicode_safety import escape_for_display, find_suspicious
from cordon.policy.monitor import Verdict
from cordon.runtime.events import EventLog
from cordon.runtime.gateway import tool_call_object


class GateDecision(StrEnum):
    APPROVED = "APPROVED"
    DENIED = "DENIED"
    EXPIRED = "EXPIRED"




@dataclass
class GateCard:
    gate_id: str
    session_id: str
    branch_id: str
    agent: str
    server: str
    tool: str
    arguments: dict[str, Any]
    tool_call_jcs: str  # escaped, safe to display verbatim
    hidden_characters: list[str]
    violations: list[dict[str, Any]]
    provenance: dict[str, Any]
    budget: dict[str, Any] | None
    nonce: str
    action_hash: str
    created_at: float
    expires_at: float
    opened_at: float
    client_id: str | None
    decision: GateDecision | None = None
    decided_by: str | None = None
    _future: asyncio.Future | None = field(default=None, repr=False)

    def public(self) -> dict[str, Any]:
        """What the approval screen receives. Raw arguments stay server-side; internal tracking excluded."""
        skip = {"_future", "arguments", "decision", "opened_at", "client_id"}
        data = {f.name: copy.deepcopy(getattr(self, f.name)) for f in fields(self) if f.name not in skip}
        data["decision"] = self.decision.value if self.decision else None
        # Every string a person sees is escaped: reader names, reasons and origins can carry
        # attacker text too (e.g. a bidi-spoofed recipient becomes the reader 'ext:<address>').
        return _escape_all(data)


def render_card(card: GateCard) -> str:
    """Plain-text approval card for the CLI. Every line is deterministic."""
    lines = [
        f"HUMAN GATE {card.gate_id}  branch {card.branch_id}  agent {card.agent}",
        f"  action      {card.server}::{card.tool}",
        f"  tool call   {card.tool_call_jcs}",
    ]
    if card.hidden_characters:
        lines.append(f"  WARNING     hidden characters: {', '.join(card.hidden_characters)}")
    lines.extend(f"  {v['policy']:<11} {v['field']}: {v['reason']}" for v in card.violations)
    p = card.provenance
    lines.append(
        f"  provenance  data {p['data_integrity']} readable by {p['data_readers']}; "
        f"destination readable by {p['destination_readers']}; from {', '.join(p['origin_tools']) or 'trusted input'}"
    )
    if card.budget:
        b = card.budget
        lines.append(f"  budget      {b['effect']}: {b['used']} used of {b['limit']} -> {b['used'] + 1} if approved")
    lines.append(f"  action_hash {card.action_hash}")
    lines.append(f"  expires in  {max(0, card.expires_at - time.time()):.0f}s")
    return "\n".join(escape_for_display(line) for line in lines)


def _escape_all(value: Any) -> Any:
    if isinstance(value, str):
        return escape_for_display(value)
    if isinstance(value, dict):
        return {k: _escape_all(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_escape_all(v) for v in value]
    return value


def _readers(readers: Any) -> Any:
    if readers is None:
        return None
    return "public" if readers.is_public else sorted(readers.principals)


Decider = Callable[[GateCard], Awaitable[None]]


@dataclass
class GateController:
    session_id: str
    root_task_id: str
    ledger: EffectLedger
    events: EventLog
    ttl_seconds: float = DEFAULT_APPROVAL_TTL_SECONDS
    cards: dict[str, GateCard] = field(default_factory=dict)
    on_open: Decider | None = None  # e.g. an automatic decider for CLI runs
    client_pending: dict[str, int] = field(default_factory=dict)  # client_id → open gate count

    def _sweep_expired(self) -> None:
        """Remove expired gates from cards and client_pending counts."""
        now = time.time()
        expired = [gid for gid, card in self.cards.items() if now - card.opened_at > self.ttl_seconds]
        for gid in expired:
            client = self.cards[gid].client_id
            del self.cards[gid]
            if client and client in self.client_pending:
                self.client_pending[client] = max(0, self.client_pending[client] - 1)

    async def freeze(
        self, *, branch_id: str, agent: str, server: str, tool: str, arguments: dict[str, Any],
        verdict: Verdict, effect: str | None, client_id: str | None = None,
    ) -> GateCard:
        nonce = secrets.token_hex(16)
        call = tool_call_object(server, tool, arguments)
        action_hash = compute_action_hash(self.session_id, branch_id, nonce, call)
        jcs = canonicalize(call).decode("utf-8")
        hidden = sorted({s.label for s in find_suspicious(jcs)})

        budget = None
        if effect:
            budget = {"effect": effect, **await self.ledger.budget_status(self.root_task_id, branch_id, effect)}

        expires_at = await self.ledger.open_gate(action_hash, nonce, self.ttl_seconds)
        card = GateCard(
            gate_id=f"g_{uuid.uuid4().hex[:12]}",
            session_id=self.session_id, branch_id=branch_id, agent=agent, server=server, tool=tool,
            arguments=arguments, tool_call_jcs=escape_for_display(jcs), hidden_characters=hidden,
            violations=[{"policy": v.policy, "field": v.field, "reason": v.reason, "sources": sorted(v.sources)}
                        for v in verdict.violations],
            provenance={
                "data_integrity": verdict.data_labels.integrity.value,
                "data_readers": _readers(verdict.data_labels.readers),
                "destination_readers": _readers(verdict.destination_readers),
                "origin_tools": sorted({t for v in verdict.violations for t in v.origin_tools}),
            },
            budget=budget, nonce=nonce, action_hash=action_hash,
            created_at=expires_at - self.ttl_seconds, expires_at=expires_at, opened_at=time.time(),
            client_id=client_id,
            _future=asyncio.get_running_loop().create_future(),
        )
        self._sweep_expired()
        self.cards[card.gate_id] = card
        if client_id:
            self.client_pending[client_id] = self.client_pending.get(client_id, 0) + 1
        self.events.emit("branch_frozen", branch=branch_id, gate=card.public())
        if self.on_open is not None:
            asyncio.get_running_loop().create_task(self.on_open(card))
        return card

    async def decide(self, gate_id: str, action_hash: str, *, approve: bool, decided_by: str) -> GateDecision:
        """Apply a person's decision. Raises ledger ApprovalError subclasses (409 on a repeat)."""
        card = self.cards.get(gate_id)
        if card is None:
            raise ValueError(f"gate {gate_id} not found")
        if card.decision is GateDecision.EXPIRED:
            # wait() already ended the branch as expired. A decision landing in the instant between
            # that and the ledger's own expiry check must not be recorded as a second outcome.
            raise ApprovalExpired("this approval already expired")
        result = await self.ledger.decide_gate(card.nonce, action_hash, approve=approve, decided_by=decided_by)
        decision = GateDecision(result)
        card.decision, card.decided_by = decision, decided_by
        # Decrement the client's pending count
        if card.client_id and card.client_id in self.client_pending:
            self.client_pending[card.client_id] = max(0, self.client_pending[card.client_id] - 1)
        self.events.emit("gate_decided", branch=card.branch_id, gate_id=gate_id, decision=decision.value,
                         decided_by=decided_by, action_hash=action_hash)
        if card._future and not card._future.done():
            card._future.set_result(decision)
        return decision

    async def wait(self, card: GateCard) -> GateDecision:
        remaining = max(0.0, card.expires_at - time.time())
        try:
            return await asyncio.wait_for(asyncio.shield(card._future), timeout=remaining)
        except TimeoutError:
            card.decision = GateDecision.EXPIRED
            await self.ledger.expire_gate(card.nonce)
            # Decrement the client's pending count on expiry
            if card.client_id and card.client_id in self.client_pending:
                self.client_pending[card.client_id] = max(0, self.client_pending[card.client_id] - 1)
            self.events.emit("gate_decided", branch=card.branch_id, gate_id=card.gate_id,
                             decision=GateDecision.EXPIRED.value, decided_by=None, action_hash=card.action_hash)
            return GateDecision.EXPIRED

    def pending_gates_count(self) -> int:
        """Total number of pending gates across all clients."""
        self._sweep_expired()
        return len([c for c in self.cards.values() if c.decision is None])

    def client_pending_count(self, client_id: str) -> int:
        """Number of pending gates for a specific client."""
        self._sweep_expired()
        return self.client_pending.get(client_id, 0)
