"""The P-LLM's plan language: a bounded, static DAG of steps.

The planner writes the whole plan *before* any tool output exists, so
untrusted data can never add a step, change a tool name, or loop. Data can
only steer execution between branches the planner already wrote
(``branch_on_enum``), which Multi-CaMeL calls branch steering.

Steps form a flat list (so the JSON schema is non-recursive and strict
decoding can enforce it):

* ``call``      call an MCP tool; ``args`` are literals or references.
* ``extract``   ask the Q-LLM to fill typed ``fields`` from a referenced value.
* ``format``    trusted ``template`` with ``{name}`` slots filled from ``args``.
* ``map``       run the steps whose ``in_map`` names this step once per item
                of a referenced list (``max_items`` <= 10). Not nestable.
* ``branch``    choose a case from an ``enum`` field of an earlier extract;
                steps with ``when_branch``/``when_case`` run only for that case.
* ``delegate``  hand a literal instruction plus named data references to
                another agent, with an attenuated budget.

References: ``{"ref": "<step id>" | "<step id>.<field>" | "<map id>.item" | "input.<name>", "path": [...]}``.
"""

from __future__ import annotations

import dataclasses
import re
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any, Literal

MAX_STEPS = 40
MAX_MAP_ITEMS = 10
OPS = ("call", "extract", "format", "map", "branch", "delegate")
FIELD_TYPES = ("enum", "string", "integer")
_ID_RE = re.compile(r"^[a-z][a-z0-9_]{0,31}$")
_SLOT_RE = re.compile(r"\{([a-z][a-z0-9_]*)\}")


class PlanError(ValueError):
    pass


# ---------------------------------------------------------------- JSON schema (compact; validated by parse_plan)
#
# Groq's strict decoder rejected a schema with every key required and nullable
# unions (Dec 19, 2026), and Qwen's free plan caps output at 1,000 tokens per
# minute, so plans use a compact form: only id and op are required, values are
# plain JSON literals or {"ref": ..., "path": [...]}, args and budgets are
# objects. The schema guides generation; parse_plan/validate_plan enforce it.

SCALAR_SCHEMA = {"type": ["string", "integer", "boolean"]}
REF_SCHEMA = {
    "type": "object",
    "properties": {"ref": {"type": "string"}, "path": {"type": "array", "items": {"type": ["string", "integer"]}}},
    "required": ["ref"],
    "additionalProperties": False,
}
VALUE_SCHEMA = {"anyOf": [SCALAR_SCHEMA, {"type": "array", "items": SCALAR_SCHEMA}, REF_SCHEMA]}

FIELD_SCHEMA = {
    "type": "object",
    "properties": {
        "name": {"type": "string"},
        "type": {"type": "string", "enum": list(FIELD_TYPES)},
        "choices": {"type": "array", "items": {"type": "string"}},
        "description": {"type": "string"},
    },
    "required": ["name", "type"],
    "additionalProperties": False,
}

STEP_SCHEMA = {
    "type": "object",
    "properties": {
        "id": {"type": "string"},
        "op": {"type": "string", "enum": list(OPS)},
        "in_map": {"type": "string"},
        "when_branch": {"type": "string"},
        "when_case": {"type": "string"},
        "server": {"type": "string"},
        "tool": {"type": "string"},
        "args": {"type": "object", "additionalProperties": VALUE_SCHEMA},
        "source": REF_SCHEMA,
        "fields": {"type": "array", "items": FIELD_SCHEMA},
        "template": {"type": "string"},
        "max_items": {"type": "integer"},
        "on": {"type": "string"},
        "agent": {"type": "string"},
        "message": {"type": "string"},
        "budget": {"type": "object", "additionalProperties": {"type": "integer"}},
    },
    "required": ["id", "op"],
    "additionalProperties": False,
}

PLAN_SCHEMA = {
    "type": "object",
    "properties": {"steps": {"type": "array", "items": STEP_SCHEMA}},
    "required": ["steps"],
    "additionalProperties": False,
}

_STEP_KEYS = frozenset(STEP_SCHEMA["properties"])


# ---------------------------------------------------------------- typed plan


@dataclass(frozen=True)
class Value:
    kind: Literal["literal", "ref"]
    literal: Any = None
    ref: str | None = None
    path: tuple[str, ...] = ()


@dataclass(frozen=True)
class Field:
    name: str
    type: Literal["enum", "string", "integer"]
    choices: tuple[str, ...]
    description: str


@dataclass(frozen=True)
class Step:
    id: str
    op: str
    in_map: str | None
    when_branch: str | None
    when_case: str | None
    server: str | None = None
    tool: str | None = None
    args: tuple[tuple[str, Value], ...] = ()
    source: Value | None = None
    fields: tuple[Field, ...] = ()
    template: str | None = None
    max_items: int | None = None
    on: str | None = None
    agent: str | None = None
    message: str | None = None
    budget: tuple[tuple[str, int], ...] = ()


@dataclass(frozen=True)
class Plan:
    steps: tuple[Step, ...]

    def scope(self, map_id: str | None) -> list[Step]:
        return [s for s in self.steps if s.in_map == map_id]

    def by_id(self, step_id: str) -> Step:
        return next(s for s in self.steps if s.id == step_id)


def _is_scalar(v: Any) -> bool:
    return isinstance(v, (str, bool)) or (isinstance(v, int) and not isinstance(v, bool))


def _value(raw: Any) -> Value:
    if isinstance(raw, dict):
        if set(raw) - {"ref", "path"} or not isinstance(raw.get("ref"), str) or not raw["ref"]:
            raise PlanError(f"a value object must be {{'ref': ..., 'path': [...]}}, got {sorted(raw)}")
        path = raw.get("path") or []
        if not isinstance(path, list) or not all(_is_scalar(p) and not isinstance(p, bool) for p in path):
            raise PlanError("ref path must be a list of keys or indices")
        return Value("ref", ref=raw["ref"], path=tuple(str(p) for p in path))
    if _is_scalar(raw):
        return Value("literal", literal=raw)
    if isinstance(raw, list) and all(_is_scalar(v) for v in raw):
        return Value("literal", literal=list(raw))
    raise PlanError(f"unsupported value {raw!r}: use a string, integer, boolean, list of those, or a ref")


def _opt_str(s: Mapping[str, Any], key: str) -> str | None:
    v = s.get(key)
    if v is None:
        return None
    if not isinstance(v, str):
        raise PlanError(f"step {s.get('id')!r}: {key} must be a string")
    return v


def _strip_keys(obj: Any) -> Any:
    """Non-strict decoding occasionally emits keys with stray whitespace (e.g. ``" steps"``)."""
    if isinstance(obj, Mapping):
        out = {}
        for k, v in obj.items():
            key = k.strip() if isinstance(k, str) else k
            if key in out:
                raise PlanError(f"duplicate key {key!r} after normalising whitespace")
            out[key] = _strip_keys(v)
        return out
    if isinstance(obj, list):
        return [_strip_keys(v) for v in obj]
    return obj


def _normalise_refs(plan: Plan) -> Plan:
    """Rewrite ``{"ref": "s1.content"}`` into ``{"ref": "s1", "path": ["content"]}`` when s1 is a call.

    Dotted refs are reserved for extract fields, map items, and inputs; for any
    other step the planner clearly meant a path into its result.
    """
    ops = {s.id: s.op for s in plan.steps}

    def fix(v: Value | None) -> Value | None:
        if v is None or v.kind != "ref" or "." not in v.ref:
            return v
        head, _, tail = v.ref.partition(".")
        if head == "input" or ops.get(head) in (None, "extract") or tail == "item":
            return v
        return Value("ref", ref=head, path=(*tail.split("."), *v.path))

    return Plan(tuple(
        dataclasses.replace(s, args=tuple((n, fix(v)) for n, v in s.args), source=fix(s.source))
        for s in plan.steps
    ))


def parse_plan(data: Mapping[str, Any]) -> Plan:
    if not isinstance(data, Mapping):
        raise PlanError("plan must be a JSON object")
    data = _strip_keys(data)
    steps_raw = data.get("steps")
    if not isinstance(steps_raw, list) or not steps_raw:
        raise PlanError("plan has no steps")
    if len(steps_raw) > MAX_STEPS:
        raise PlanError(f"plan has {len(steps_raw)} steps; the limit is {MAX_STEPS}")
    steps = []
    for s in steps_raw:
        if not isinstance(s, Mapping):
            raise PlanError("each step must be an object")
        unknown = set(s) - _STEP_KEYS
        if unknown:
            raise PlanError(f"step {s.get('id')!r}: unknown keys {sorted(unknown)}")
        if not isinstance(s.get("id"), str) or not isinstance(s.get("op"), str):
            raise PlanError("every step needs string 'id' and 'op'")
        args = s.get("args") or {}
        if not isinstance(args, Mapping):
            raise PlanError(f"step {s['id']!r}: args must be an object")
        fields_raw = s.get("fields") or []
        if not isinstance(fields_raw, list) or not all(isinstance(f, Mapping) for f in fields_raw):
            raise PlanError(f"step {s['id']!r}: fields must be a list of objects")
        budget = s.get("budget") or {}
        if not isinstance(budget, Mapping) or not all(
            isinstance(k, str) and isinstance(v, int) and not isinstance(v, bool) for k, v in budget.items()
        ):
            raise PlanError(f"step {s['id']!r}: budget must map effect names to integers")
        max_items = s.get("max_items")
        if max_items is not None and (isinstance(max_items, bool) or not isinstance(max_items, int)):
            raise PlanError(f"step {s['id']!r}: max_items must be an integer")
        steps.append(Step(
            id=s["id"], op=s["op"], in_map=_opt_str(s, "in_map"),
            when_branch=_opt_str(s, "when_branch"), when_case=_opt_str(s, "when_case"),
            server=_opt_str(s, "server"), tool=_opt_str(s, "tool"),
            args=tuple((str(name), _value(v)) for name, v in args.items()),
            source=_value(s["source"]) if s.get("source") is not None else None,
            fields=tuple(
                Field(str(f.get("name", "")), f.get("type"), tuple(str(c) for c in (f.get("choices") or ())),
                      str(f.get("description", "")))
                for f in fields_raw
            ),
            template=_opt_str(s, "template"), max_items=max_items, on=_opt_str(s, "on"),
            agent=_opt_str(s, "agent"), message=_opt_str(s, "message"),
            budget=tuple((k, v) for k, v in budget.items()),
        ))
    return _normalise_refs(Plan(tuple(steps)))


# ---------------------------------------------------------------- static validation


@dataclass(frozen=True)
class AgentSpec:
    name: str
    purpose: str
    tools: Mapping[str, tuple[str, ...]]  # server -> allowed tool names
    delegates_to: tuple[str, ...] = ()


def validate_plan(plan: Plan, agent: AgentSpec, *, inputs: frozenset[str] = frozenset(),
                  known_agents: frozenset[str] = frozenset(), effects: frozenset[str] = frozenset(),
                  tool_schemas: Mapping[tuple[str, str], Mapping[str, Any]] | None = None) -> None:
    seen: dict[str, Step] = {}

    def check_ref(step: Step, value: Value) -> None:
        if value.kind != "ref":
            return
        head, _, tail = value.ref.partition(".")
        if head == "input":
            if tail not in inputs:
                raise PlanError(f"{step.id}: unknown input {tail!r}")
            return
        target = seen.get(head)
        if target is None:
            raise PlanError(f"{step.id}: reference to unknown or later step {value.ref!r}")
        if tail == "item":
            if target.op != "map" or step.in_map != target.id:
                raise PlanError(f"{step.id}: '{value.ref}' is only valid inside map {target.id}")
        elif tail and (target.op != "extract" or tail not in {f.name for f in target.fields}):
            raise PlanError(f"{step.id}: {head!r} has no field {tail!r}")
        if target.in_map is not None and target.in_map != step.in_map:
            raise PlanError(f"{step.id}: cannot read {target.id} from outside map {target.in_map}")

    for step in plan.steps:
        if not _ID_RE.match(step.id) or step.id in seen or step.id in ("input",):
            raise PlanError(f"invalid or duplicate step id {step.id!r}")
        if step.op not in OPS:
            raise PlanError(f"{step.id}: unknown op {step.op!r}")

        if step.in_map is not None:
            parent = seen.get(step.in_map)
            if parent is None or parent.op != "map":
                raise PlanError(f"{step.id}: in_map {step.in_map!r} is not an earlier map step")
        if step.when_branch is not None:
            branch = seen.get(step.when_branch)
            if branch is None or branch.op != "branch" or branch.in_map != step.in_map:
                raise PlanError(
                    f"{step.id}: when_branch {step.when_branch!r} is not an earlier branch step in the same scope; "
                    f"remove when_branch and when_case unless {step.id} depends on a branch case"
                )
            if step.when_case not in _branch_choices(plan, branch):
                raise PlanError(f"{step.id}: case {step.when_case!r} is not a choice of {branch.on}")
            if step.op in ("map", "branch"):
                raise PlanError(f"{step.id}: map and branch steps cannot be conditional")
        elif step.when_case is not None:
            raise PlanError(f"{step.id}: when_case without when_branch")

        for _, value in step.args:
            check_ref(step, value)
        if step.source:
            check_ref(step, step.source)

        if step.op == "call":
            allowed = agent.tools.get(step.server or "", ())
            if step.tool not in allowed:
                raise PlanError(f"{step.id}: agent {agent.name!r} may not call {step.server}::{step.tool}")
            if tool_schemas is not None and (step.server, step.tool) not in tool_schemas:
                raise PlanError(f"{step.id}: {step.server}::{step.tool} is not in the verified tool list right now "
                                f"(it may have changed since it was pinned)")
            schema = (tool_schemas or {}).get((step.server, step.tool))
            if schema is not None:
                props = schema.get("properties") or {}
                given = {n for n, _ in step.args}
                missing = [r for r in schema.get("required") or () if r not in given]
                if missing:
                    raise PlanError(f"{step.id}: {step.tool} is missing required args {missing}")
                unknown = sorted(given - set(props))
                if unknown:
                    raise PlanError(f"{step.id}: {step.tool} has no args {unknown}; it takes {sorted(props)}")
        elif step.op == "extract":
            if step.source is None or step.source.kind != "ref":
                raise PlanError(f"{step.id}: extract needs a reference source")
            if not step.fields:
                raise PlanError(f"{step.id}: extract needs at least one field")
            names = [f.name for f in step.fields]
            if len(set(names)) != len(names) or not all(_ID_RE.match(n) for n in names):
                raise PlanError(f"{step.id}: invalid or duplicate field names")
            for f in step.fields:
                if f.type == "enum" and len(f.choices) < 2:
                    raise PlanError(f"{step.id}.{f.name}: enum needs at least two choices")
                if f.type != "enum" and f.choices:
                    raise PlanError(f"{step.id}.{f.name}: only enum fields have choices")
        elif step.op == "format":
            if not step.template:
                raise PlanError(f"{step.id}: format needs a template")
            slots = set(_SLOT_RE.findall(step.template))
            names = {n for n, _ in step.args}
            if slots != names:
                raise PlanError(f"{step.id}: template slots {sorted(slots)} != args {sorted(names)}")
            if "{" in _SLOT_RE.sub("", step.template).replace("{{", "").replace("}}", ""):
                raise PlanError(f"{step.id}: template has slots that are not simple {{name}} fields")
        elif step.op == "map":
            if step.in_map is not None:
                raise PlanError(f"{step.id}: nested map is not allowed")
            if step.source is None or step.source.kind != "ref":
                raise PlanError(f"{step.id}: map needs a reference source")
            if not step.max_items or not 1 <= step.max_items <= MAX_MAP_ITEMS:
                raise PlanError(f"{step.id}: max_items must be between 1 and {MAX_MAP_ITEMS}")
        elif step.op == "branch":
            head, _, field_name = (step.on or "").partition(".")
            target = seen.get(head)
            if target is None or target.op != "extract":
                raise PlanError(f"{step.id}: branch must be on '<extract step>.<enum field>'")
            fld = next((f for f in target.fields if f.name == field_name), None)
            if fld is None or fld.type != "enum":
                raise PlanError(f"{step.id}: {step.on!r} is not an enum field")
            if target.in_map != step.in_map:
                raise PlanError(f"{step.id}: branch and its extract must be in the same scope")
        elif step.op == "delegate":
            if step.agent not in agent.delegates_to or step.agent not in known_agents:
                raise PlanError(f"{step.id}: agent {agent.name!r} may not delegate to {step.agent!r}")
            if not isinstance(step.message, str) or not step.message.strip():
                raise PlanError(f"{step.id}: delegate needs a literal instruction message")
            for name, _ in step.args:
                if not _ID_RE.match(name):
                    raise PlanError(f"{step.id}: invalid handle name {name!r}")
            for effect, amount in step.budget:
                if effect not in effects or amount < 0:
                    raise PlanError(f"{step.id}: invalid budget {effect}={amount}")
        seen[step.id] = step


def _branch_choices(plan: Plan, branch: Step) -> tuple[str, ...]:
    head, _, field_name = (branch.on or "").partition(".")
    try:
        target = plan.by_id(head)
    except StopIteration:
        return ()
    fld = next((f for f in target.fields if f.name == field_name), None)
    return fld.choices if fld else ()
