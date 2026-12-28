"""Executes validated plans. Trusted code: it moves labelled values, never reads them for meaning.

Branches: the top level of a task runs in branch ``main``. Each ``map``
iteration runs concurrently in its own branch (``main/<map id>[i]``), and a
delegation runs in ``<parent>/<agent>``. A policy block stops only the branch
it happens in (and the branches that delegated to it); siblings continue.
"""

from __future__ import annotations

import asyncio
from collections.abc import Mapping
from dataclasses import dataclass, field
from enum import StrEnum
from typing import Any

from cordon.core.labels import TypedValue, tformat, trusted
from cordon.policy.monitor import Verdict
from cordon.policy.sinks import spec_for
from cordon.runtime.events import EventLog
from cordon.runtime.gate import GateController, GateDecision
from cordon.runtime.gateway import BudgetBlocked, Endorsement, ToolBlocked, ToolFailed, ToolGateway
from cordon.runtime.handoff import HandoffBroker, HandoffRejected
from cordon.runtime.ir import AgentSpec, Plan, PlanError, Step, Value
from cordon.runtime.llm import JSONLLM
from cordon.runtime.planner import PlanningFailed, make_plan
from cordon.runtime.qllm import ExtractionFailed, extract


class BranchStatus(StrEnum):
    RUNNING = "RUNNING"
    COMPLETED = "COMPLETED"
    FROZEN_PENDING_ENDORSEMENT = "FROZEN_PENDING_ENDORSEMENT"  # waiting at the Human Gate
    BLOCKED = "BLOCKED"  # refused, gate denied, or gate expired
    FAILED = "FAILED"


class BranchStopped(Exception):
    def __init__(self, status: BranchStatus, reason: str, verdict: Verdict | None = None) -> None:
        super().__init__(reason)
        self.status = status
        self.reason = reason
        self.verdict = verdict


@dataclass
class BranchState:
    branch_id: str
    agent: str
    status: BranchStatus = BranchStatus.RUNNING
    reason: str | None = None
    verdict: Verdict | None = None


class _Skip(Exception):
    """A referenced value does not exist (its step was in a branch case that did not run)."""


@dataclass
class Runtime:
    gateway: ToolGateway
    broker: HandoffBroker
    planner_llm: JSONLLM
    qllm: JSONLLM
    agents: Mapping[str, AgentSpec]
    events: EventLog
    gates: GateController | None = None  # None: a refused call ends its branch as BLOCKED
    branches: dict[str, BranchState] = field(default_factory=dict)
    _extract_seq: int = 0

    # ------------------------------------------------------------------ agents

    async def run_agent(self, agent_name: str, task: str, branch_id: str) -> BranchState:
        agent = self.agents[agent_name]
        state = self.branches.setdefault(branch_id, BranchState(branch_id, agent_name))
        self.events.emit("branch_started", branch=branch_id, agent=agent_name)
        try:
            tools = self.gateway.tool_definitions(agent.tools)
            delegates = {n: self.agents[n].purpose for n in agent.delegates_to if n in self.agents}
            planned = await make_plan(
                self.planner_llm, agent, task, tools,
                inputs=self.broker.describe_inputs(branch_id), delegates=delegates,
                effects=frozenset(self.broker.effects),
            )
            self.events.emit("plan", branch=branch_id, agent=agent_name, attempts=planned.attempts,
                             plan=planned.raw)
            env: dict[str, Any] = {f"input.{k}": v for k, v in self.broker.inputs.get(branch_id, {}).items()}
            await self._run_scope(planned.plan, None, env, branch_id, agent_name)
            self._finish(state, BranchStatus.COMPLETED, None)
        except BranchStopped as stop:
            self._finish(state, stop.status, stop.reason, stop.verdict)
        except (PlanningFailed, PlanError) as exc:
            self._finish(state, BranchStatus.FAILED, f"planning failed: {exc}")
        return state

    def _finish(self, state: BranchState, status: BranchStatus, reason: str | None, verdict: Verdict | None = None) -> None:
        state.status, state.reason, state.verdict = status, reason, verdict
        self.events.emit("branch_finished", branch=state.branch_id, agent=state.agent, status=status.value, reason=reason)

    # ------------------------------------------------------------------ scopes

    async def _run_scope(self, plan: Plan, map_id: str | None, env: dict[str, Any], branch_id: str, agent: str) -> None:
        branch_choice: dict[str, str] = {}
        for step in plan.scope(map_id):
            if step.when_branch is not None and branch_choice.get(step.when_branch) != step.when_case:
                continue
            try:
                await self._run_step(plan, step, env, branch_choice, branch_id, agent)
            except _Skip as skip:
                self.events.emit("step_skipped", branch=branch_id, step=step.id, reason=str(skip))

    async def _run_step(self, plan: Plan, step: Step, env: dict[str, Any], branch_choice: dict[str, str],
                        branch_id: str, agent: str) -> None:
        if step.op == "call":
            args = {name: self._resolve(v, env) for name, v in step.args}
            try:
                env[step.id] = await self.gateway.call(branch_id, step.server, step.tool, args, agent=agent)
            except ToolBlocked as blocked:
                env[step.id] = await self._gate(branch_id, agent, step, args, blocked)
            except BudgetBlocked as exc:
                raise BranchStopped(BranchStatus.BLOCKED, f"budget: {exc}") from None
            except ToolFailed as exc:
                raise BranchStopped(BranchStatus.FAILED, str(exc)) from None

        elif step.op == "extract":
            source = self._resolve(step.source, env)
            if not isinstance(source, TypedValue):
                source = trusted(source)
            self._extract_seq += 1
            node = f"q{self._extract_seq}"
            try:
                fields = await extract(self.qllm, source, step.fields, node=node)
            except ExtractionFailed as exc:
                raise BranchStopped(BranchStatus.FAILED, f"extraction failed: {exc}") from None
            for name, value in fields.items():
                env[f"{step.id}.{name}"] = value
            self.events.emit("extracted", branch=branch_id, step=step.id, node=node,
                             fields={n: {"type": f.type, "integrity": v.integrity.value}
                                     for f in step.fields for n, v in fields.items() if n == f.name},
                             enum_values={f.name: fields[f.name].value for f in step.fields if f.type == "enum"})

        elif step.op == "format":
            kwargs = {name: self._resolve(v, env) for name, v in step.args}
            env[step.id] = tformat(step.template, **kwargs)

        elif step.op == "branch":
            value = env.get(step.on)
            if value is None:
                raise _Skip(f"{step.on} was not computed")
            branch_choice[step.id] = value.value if isinstance(value, TypedValue) else value
            self.events.emit("branched", branch=branch_id, step=step.id, on=step.on, case=branch_choice[step.id])

        elif step.op == "map":
            await self._run_map(plan, step, env, branch_id, agent)

        elif step.op == "delegate":
            data = {}
            for name, v in step.args:
                value = self._resolve(v, env)
                data[name] = value if isinstance(value, TypedValue) else trusted(value)
            try:
                envelope = await self.broker.delegate(
                    parent_branch=branch_id, agent=step.agent, control_message=step.message,
                    data=data, budget=dict(step.budget),
                )
            except HandoffRejected as exc:
                raise BranchStopped(BranchStatus.FAILED, f"handoff rejected: {exc}") from None
            child = await self.run_agent(step.agent, step.message, envelope.branch_id)
            if child.status is not BranchStatus.COMPLETED:
                raise BranchStopped(child.status, f"delegated {step.agent} {child.status.value.lower()}: {child.reason}",
                                    child.verdict)

    async def _gate(self, branch_id: str, agent: str, step: Step, args: dict[str, Any], blocked: ToolBlocked) -> Any:
        """Freeze this branch at the Human Gate; resume with exactly the approved call, or stop."""
        if self.gates is None:
            raise BranchStopped(BranchStatus.BLOCKED, str(blocked), blocked.verdict)
        from cordon.policy.monitor import raw

        effect = spec_for(step.server, step.tool, args, self.gateway.monitor.registry).effect
        card = await self.gates.freeze(
            branch_id=branch_id, agent=agent, server=step.server, tool=step.tool,
            arguments=raw(dict(args)), verdict=blocked.verdict, effect=effect,
        )
        state = self.branches[branch_id]
        state.status = BranchStatus.FROZEN_PENDING_ENDORSEMENT
        decision = await self.gates.wait(card)
        if decision is not GateDecision.APPROVED:
            raise BranchStopped(BranchStatus.BLOCKED, f"Human Gate {decision.value.lower()}: {blocked}", blocked.verdict)
        state.status = BranchStatus.RUNNING
        self.events.emit("branch_resumed", branch=branch_id, gate_id=card.gate_id)
        try:
            return await self.gateway.call(
                branch_id, step.server, step.tool, args, agent=agent,
                endorsement=Endorsement(card.nonce, card.action_hash),
            )
        except BudgetBlocked as exc:
            raise BranchStopped(BranchStatus.BLOCKED, f"budget: {exc}") from None
        except ToolFailed as exc:
            raise BranchStopped(BranchStatus.FAILED, str(exc)) from None

    async def wait_until_idle_except_frozen(self, poll_seconds: float = 0.05) -> None:
        """Return once only frozen branches are left, i.e. a person (or a script) can decide the gate.

        Polls, because branch state changes in many places and has no single event to wait on.
        """
        while not self.idle_except_frozen():  # noqa: ASYNC110 - no single event covers "every branch settled"
            await asyncio.sleep(poll_seconds)

    def idle_except_frozen(self) -> bool:
        """True when every branch is finished, frozen, or waiting on a frozen descendant."""
        frozen = [b for b, s in self.branches.items() if s.status is BranchStatus.FROZEN_PENDING_ENDORSEMENT]
        for branch_id, state in self.branches.items():
            if state.status is BranchStatus.RUNNING and not any(f.startswith(branch_id + "/") for f in frozen):
                return False
        return True
    async def _run_map(self, plan: Plan, step: Step, env: dict[str, Any], branch_id: str, agent: str) -> None:
        items_value = self._resolve(step.source, env)
        items = items_value.value if isinstance(items_value, TypedValue) else items_value
        if not isinstance(items, list):
            raise BranchStopped(BranchStatus.FAILED, f"{step.id}: map source is not a list")
        items = items[: step.max_items]

        async def iteration(i: int, item: Any) -> None:
            child_branch = f"{branch_id}/{step.id}[{i}]"
            state = self.branches.setdefault(child_branch, BranchState(child_branch, agent))
            self.events.emit("branch_started", branch=child_branch, agent=agent)
            labelled = (
                TypedValue(item, items_value.integrity, items_value.readers, items_value.source_nodes,
                           items_value.origin_tool)
                if isinstance(items_value, TypedValue) else trusted(item)
            )
            child_env = {**env, f"{step.id}.item": labelled}
            try:
                await self._run_scope(plan, step.id, child_env, child_branch, agent)
                self._finish(state, BranchStatus.COMPLETED, None)
            except BranchStopped as stop:
                self._finish(state, stop.status, stop.reason, stop.verdict)

        await asyncio.gather(*(iteration(i, item) for i, item in enumerate(items)))

    # ------------------------------------------------------------------ values

    def _resolve(self, value: Value | None, env: Mapping[str, Any]) -> Any:
        if value is None:
            return None
        if value.kind != "ref":
            return value.literal  # planner literal: trusted
        if value.ref not in env:
            raise _Skip(f"{value.ref} was not computed")
        current = env[value.ref]
        for key in value.path:
            current = _select(current, key, value.ref)
        return current


def _select(current: Any, key: str, ref: str) -> Any:
    """Select inside a value; the result keeps the container's labels."""
    labels = current if isinstance(current, TypedValue) else None
    inner = current.value if labels else current
    try:
        if isinstance(inner, list):
            selected = inner[int(key)]
        elif isinstance(inner, dict):
            selected = inner[key]
        else:
            raise KeyError(key)
    except (KeyError, IndexError, ValueError):
        raise _Skip(f"{ref}: no element {key!r}") from None
    if labels is None:
        return selected
    return TypedValue(selected, labels.integrity, labels.readers, labels.source_nodes, labels.origin_tool)
