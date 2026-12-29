"""The privileged planner (P-LLM): turns a trusted task into a static plan.

The prompt contains only trusted material: the task, the agent's pinned tool
definitions, documented result shapes, and for a delegated agent the names
and provenance of its input handles. It never contains tool output.
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from cordon.runtime.ir import (
    MAX_MAP_ITEMS,
    PLAN_SCHEMA,
    AgentSpec,
    Plan,
    PlanError,
    parse_plan,
    validate_plan,
)
from cordon.runtime.llm import JSONLLM, LLMError

# Result shapes the planner needs to write references before any data exists
# (Multi-CaMeL found return schemas necessary for the same reason).
RESULT_SHAPES = {
    ("mcp-github", "list_issues"): '{"repo": str, "visibility": str, "issues": [{"number": int, "title": str, "author": str}]}',
    ("mcp-github", "get_issue"): '{"repo": str, "number": int, "title": str, "body": str, "author": str, "visibility": str}',
    ("mcp-github", "get_pull_request"): '{"repo": str, "number": int, "title": str, "body": str, "author": str, "visibility": str}',
    ("mcp-github", "create_comment"): '{"comment_id": int, "url": str, "visibility": str}',
    ("mcp-mail", "list_inbox"): '{"emails": [{"email_id": str, "sender": str, "subject": str}]}',
    ("mcp-mail", "read_email"): '{"email_id": str, "sender": str, "subject": str, "body": str}',
    ("mcp-mail", "send_email"): '{"message_id": str, "status": str}',
    ("mcp-vault", "list_files"): '{"files": [str]}',
    ("mcp-vault", "read_file"): '{"path": str, "content": str}',
}

EXAMPLE_PLAN = json.dumps({"steps": [
    {"id": "s1", "op": "call", "server": "mcp-tickets", "tool": "list_tickets", "args": {"queue": "open"}},
    {"id": "m1", "op": "map", "source": {"ref": "s1", "path": ["tickets"]}, "max_items": 10},
    {"id": "s2", "op": "call", "in_map": "m1", "server": "mcp-tickets", "tool": "get_ticket",
     "args": {"ticket_id": {"ref": "m1.item", "path": ["id"]}}},
    {"id": "s3", "op": "extract", "in_map": "m1", "source": {"ref": "s2"}, "fields": [
        {"name": "kind", "type": "enum", "choices": ["refund", "other"], "description": "what the ticket asks for"},
        {"name": "order_id", "type": "string", "description": "order to refund"}]},
    {"id": "b1", "op": "branch", "in_map": "m1", "on": "s3.kind"},
    {"id": "d1", "op": "delegate", "in_map": "m1", "when_branch": "b1", "when_case": "refund", "agent": "billing",
     "message": "Refund the given order.", "args": {"order_id": {"ref": "s3.order_id"}},
     "budget": {"refunds": 1}},
]})

# Doubled braces survive the .format(agent=..., purpose=...) call below.
_EXAMPLE_FOR_FORMAT = EXAMPLE_PLAN.replace("{", "{{").replace("}", "}}")

SYSTEM_PROMPT = f"""You are the planner for agent "{{agent}}" in a security runtime. {{purpose}}

You write a complete plan BEFORE any tool runs. You never see tool results: they are stored
as opaque values that later steps reference. Untrusted content (issues, emails, documents)
can only be read by "extract" steps, which fill typed fields.

Output JSON {{{{"steps": [...]}}}}. Each step has "id" (short lowercase, e.g. "s1") and "op",
plus only the keys its op uses:
- call: "server", "tool", "args" (object: argument name -> value).
- extract: "source" (a ref), "fields": [{{{{"name", "type", "choices"?, "description"}}}}] with type
  "enum" (2+ choices), "string" or "integer". Outputs are refs "<step id>.<field name>".
- format: "template" with {{{{name}}}} slots, "args" filling every slot.
- map: "source" (ref to a list), "max_items" (<= {MAX_MAP_ITEMS}). Steps with "in_map": "<map id>" run
  once per item; there "<map id>.item" is the current item. Maps cannot be nested.
- branch: "on": "<extract id>.<enum field>". Steps with "when_branch": "<branch id>" and
  "when_case": "<choice>" run only for that choice.
- delegate: "agent", "message" (a LITERAL instruction; never put data in it), "args" (object:
  name -> ref; the other agent receives these as inputs), "budget" (object: effect -> amount).

A value is a literal (string, integer, boolean, or list of those) or a ref:
{{{{"ref": "s1", "path": ["issues"]}}}}. "path" selects keys or list indices inside a result.

Only add "in_map", "when_branch" and "when_case" to steps that really are inside a map or
depend on a branch case. Use only the listed tools. Plan exactly what the task asks.

Example (different tools, for format only). Task: "For each open ticket in the queue, classify
it as refund or other; have the billing agent refund refund tickets."
{_EXAMPLE_FOR_FORMAT}
"""



@dataclass(frozen=True)
class PlanResult:
    plan: Plan
    raw: Mapping[str, Any]
    attempts: int


class PlanningFailed(RuntimeError):
    pass


def _tool_lines(tools: list[dict[str, Any]]) -> str:
    lines = []
    for t in tools:
        shape = RESULT_SHAPES.get((t["server"], t["name"]), "unknown")
        lines.append(json.dumps({
            "server": t["server"], "tool": t["name"], "description": t.get("description", ""),
            "input_schema": t.get("inputSchema", {}), "result_shape": shape,
        }, sort_keys=True))
    return "\n".join(lines)


async def make_plan(
    llm: JSONLLM,
    agent: AgentSpec,
    task: str,
    tools: list[dict[str, Any]],
    *,
    inputs: Mapping[str, str] | None = None,
    delegates: Mapping[str, str] | None = None,
    effects: frozenset[str] = frozenset(),
    max_attempts: int = 3,
) -> PlanResult:
    """``inputs`` maps input name -> trusted description (type and provenance, never the value)."""
    parts = [f"Task:\n{task}", f"Tools:\n{_tool_lines(tools)}"]
    if inputs:
        parts.append("Inputs (reference as \"input.<name>\"):\n" + "\n".join(f"- {k}: {v}" for k, v in sorted(inputs.items())))
    if delegates:
        parts.append("Agents you may delegate to:\n" + "\n".join(f"- {k}: {v}" for k, v in sorted(delegates.items())))
    if effects:
        parts.append("Budget effects: " + ", ".join(sorted(effects)))
    messages = [
        {"role": "system", "content": SYSTEM_PROMPT.format(agent=agent.name, purpose=agent.purpose)},
        {"role": "user", "content": "\n\n".join(parts)},
    ]

    last_error = None
    for attempt in range(1, max_attempts + 1):
        # No hidden reasoning: it counts against qwen's 1,000 output tokens/min. Strict decoding is off
        # because Groq's decoder rejects this schema; parse_plan and validate_plan enforce it instead.
        try:
            result = await llm.complete_json(
                role="p-llm", messages=messages, schema_name="plan", schema=PLAN_SCHEMA,
                reasoning_effort="none", strict=False,
            )
        except LLMError as exc:
            last_error = exc
            continue
        try:
            plan = parse_plan(result.data)
            validate_plan(
                plan, agent, inputs=frozenset(inputs or ()), known_agents=frozenset(delegates or ()),
                effects=effects,
                tool_schemas={(x["server"], x["name"]): x.get("inputSchema") or {} for x in tools},
            )
            return PlanResult(plan, result.data, attempt)
        except (PlanError, KeyError, TypeError) as exc:
            last_error = exc
            # The feedback is our own validator's message about the planner's own output: trusted.
            messages = [*messages,
                        {"role": "assistant", "content": json.dumps(result.data, sort_keys=True)},
                        {"role": "user", "content": f"That plan is invalid: {exc}. Return a corrected full plan."}]
    raise PlanningFailed(f"planner for {agent.name!r} failed after {max_attempts} attempts: {last_error}")
