"""Seam A, policy side: the only way agents reach MCP tools.

For every call the gateway:

1. checks the call against the Reference Monitor (P-T, P-F);
2. reserves the tool's budget effect in the shared ledger (``BEGIN IMMEDIATE``);
3. sends the call through the guarded stdio relay (strict parsing, manifest
   lock, wire tap) using the official MCP client;
4. commits, releases, or marks the reservation UNKNOWN depending on the outcome;
5. labels the result, stores it in the session vault under a fresh handle, and
   returns the labelled value. Planners only ever see the handle.
"""

from __future__ import annotations

import contextlib
import json
import sys
from collections.abc import AsyncIterator, Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from mcp import Client, StdioServerParameters

from cordon.core.canonical import CanonicalJSONError, canonicalize, strict_loads
from cordon.core.handles import HandleStore
from cordon.core.labels import TypedValue
from cordon.core.canonical import compute_action_hash
from cordon.core.ledger import ApprovalError, BudgetExceeded, EffectLedger, LedgerError, NoBudget
from cordon.core.unicode_safety import escape_for_display
from cordon.mcp.wiretap import read_tap_live
from cordon.policy.monitor import ReferenceMonitor, Verdict, raw
from cordon.policy.sinks import spec_for
from cordon.runtime.events import EventLog

REPO_ROOT = Path(__file__).resolve().parents[2]
SANDBOX_SERVERS = {"mcp-github": "servers.mcp_github", "mcp-mail": "servers.mcp_mail", "mcp-vault": "servers.mcp_vault"}
CALL_TIMEOUT_SECONDS = 30.0


@dataclass(frozen=True)
class Endorsement:
    nonce: str
    action_hash: str


def tool_call_object(server_id: str, tool: str, arguments: Any) -> dict[str, Any]:
    """The object a Human Gate card shows and hashes. Shared with cordon.runtime.gate."""
    return {"server": server_id, "tool": tool, "arguments": arguments}


class ToolBlocked(Exception):
    def __init__(self, verdict: Verdict) -> None:
        super().__init__("; ".join(f"{v.policy} {v.field}: {v.reason}" for v in verdict.violations))
        self.verdict = verdict


class BudgetBlocked(Exception):
    pass


class ToolFailed(Exception):
    pass


@dataclass
class ServerConnection:
    server_id: str
    client: Client
    tools: list[dict[str, Any]]


@dataclass
class ToolGateway:
    session_id: str
    root_task_id: str
    ledger: EffectLedger
    store: HandleStore
    monitor: ReferenceMonitor
    events: EventLog
    connections: dict[str, ServerConnection] = field(default_factory=dict)
    workdir: Path | None = None
    _node_seq: int = 0

    # ------------------------------------------------------------------ connection

    @classmethod
    @contextlib.asynccontextmanager
    async def connect(
        cls,
        *,
        session_id: str,
        root_task_id: str,
        ledger: EffectLedger,
        store: HandleStore,
        monitor: ReferenceMonitor,
        events: EventLog,
        workdir: Path,
        manifest_lock: Path | None = REPO_ROOT / "manifest_lock.json",  # None: plain tap, no guard (baselines)
        servers: Mapping[str, str] = SANDBOX_SERVERS,
        server_args: Mapping[str, list[str]] | None = None,
    ) -> AsyncIterator[ToolGateway]:
        gateway = cls(session_id, root_task_id, ledger, store, monitor, events, workdir=workdir)
        async with contextlib.AsyncExitStack() as stack:
            for server_id, module in servers.items():
                params = StdioServerParameters(
                    command=sys.executable,
                    args=[
                        "-m", "cordon.mcp.relay",
                        "--server-id", server_id,
                        "--session-id", session_id,
                        "--tap", str(workdir / f"wire_{server_id}.jsonl"),
                        *(["--manifest-lock", str(manifest_lock)] if manifest_lock else []),
                        "--",
                        sys.executable, "-m", module,
                        "--db", str(workdir / f"sandbox_{server_id}.db"),
                        *((server_args or {}).get(server_id, [])),
                    ],
                    cwd=str(REPO_ROOT),
                )
                client = await stack.enter_async_context(Client(params, read_timeout_seconds=CALL_TIMEOUT_SECONDS))
                listing = await client.list_tools()
                tools = [t.model_dump(by_alias=True, exclude_none=True) for t in listing.tools]
                gateway.connections[server_id] = ServerConnection(server_id, client, tools)
                events.emit("server_connected", server_id=server_id, tools=sorted(t["name"] for t in tools))
            yield gateway

    def tool_definitions(self, allowed: Mapping[str, list[str]]) -> list[dict[str, Any]]:
        """Pinned, verified definitions of the tools an agent may use (for its planner prompt)."""
        out = []
        for server_id, names in allowed.items():
            conn = self.connections.get(server_id)
            if conn is None:
                continue
            for tool in conn.tools:
                if tool["name"] in names:
                    out.append({"server": server_id, **tool})
        return out

    # ------------------------------------------------------------------ calls

    def _new_node(self) -> str:
        self._node_seq += 1
        return f"n{self._node_seq}"

    @staticmethod
    def _parse_result(result: Any) -> Any:
        dumped = result.model_dump(by_alias=True, exclude_none=True)
        if dumped.get("structuredContent") is not None:
            return dumped["structuredContent"]
        texts = [c.get("text", "") for c in dumped.get("content", []) if c.get("type") == "text"]
        text = "\n".join(texts)
        try:
            return strict_loads(text)
        except CanonicalJSONError:
            return text

    async def _refresh(self, conn: ServerConnection) -> None:
        """Re-list tools through the guarded relay: a rug-pulled or shadowing tool drops out here."""
        listing = await conn.client.list_tools(cache_mode="refresh")
        conn.tools = [t.model_dump(by_alias=True, exclude_none=True) for t in listing.tools]

    def _latest_manifest(self, server_id: str) -> dict[str, Any] | None:
        """The relay's most recent manifest report for this server, read from its wire tap."""
        if self.workdir is None:
            return None
        tap = self.workdir / f"wire_{server_id}.jsonl"
        if not tap.exists():
            return None
        report = None
        for record in read_tap_live(tap):  # the relay may be mid-write on the last line
            extra = record.get("extra") or {}
            if "manifest" in extra:
                report = extra["manifest"]
        return report
    async def call(
        self, branch_id: str, server_id: str, tool: str, arguments: Mapping[str, Any], *, agent: str,
        endorsement: Endorsement | None = None,
    ) -> TypedValue:
        """Run one tool call. `endorsement` is a Human Gate approval for exactly this call."""
        node = self._new_node()
        verdict = self.monitor.check(server_id, tool, arguments)
        plain_args = raw(dict(arguments))
        try:
            preview = canonicalize(plain_args).decode("utf-8")
        except CanonicalJSONError:
            preview = repr(plain_args)
        base = {
            "node": node, "branch": branch_id, "agent": agent, "server": server_id, "tool": tool,
            "arguments": escape_for_display(preview),
            "data_readers": _readers(verdict.data_labels.readers),
            "data_integrity": verdict.data_labels.integrity.value,
            "destination_readers": _readers(verdict.destination_readers) if verdict.destination_readers else None,
        }
        if endorsement is not None:
            # The approval covers one exact call: recompute its hash from what is about to be sent.
            expected = compute_action_hash(self.session_id, branch_id, endorsement.nonce,
                                           tool_call_object(server_id, tool, plain_args))
            if expected != endorsement.action_hash:
                self.events.emit("tool_failed", **base, error="endorsed call differs from the approved card")
                raise ToolFailed("endorsed call does not match the approved action_hash")
            base["endorsed_by_gate"] = endorsement.action_hash
        elif not verdict.allowed:
            self.events.emit("tool_blocked", **base, violations=[
                {"policy": v.policy, "field": v.field, "reason": v.reason, "sources": sorted(v.sources)}
                for v in verdict.violations
            ])
            raise ToolBlocked(verdict)

        conn = self.connections.get(server_id)
        if conn is not None:
            await self._refresh(conn)
        if conn is None or tool not in {t["name"] for t in conn.tools}:
            manifest = self._latest_manifest(server_id)
            self.events.emit("tool_unavailable", **base, manifest=manifest,
                             error="tool is not in the verified tool list (manifest guard)")
            detail = f" ({manifest['classification']})" if manifest else ""
            raise ToolFailed(f"{server_id}::{tool} is not an approved tool{detail}")

        effect = spec_for(server_id, tool, arguments, self.monitor.registry).effect
        reservation = None
        approval = {"action_hash": endorsement.action_hash, "approval_nonce": endorsement.nonce} if endorsement else {}
        try:
            if effect:
                # An approval nonce is spent inside the same transaction that writes RESERVED.
                reservation = await self.ledger.reserve(self.root_task_id, branch_id, effect, **approval)
            elif endorsement:
                await self.ledger.consume_approval(endorsement.nonce, endorsement.action_hash)
        except (BudgetExceeded, NoBudget) as exc:
            self.events.emit("budget_denied", **base, effect=effect, error=str(exc))
            raise BudgetBlocked(str(exc)) from None
        except ApprovalError as exc:
            self.events.emit("tool_failed", **base, error=f"approval refused: {exc}")
            raise ToolFailed(f"approval refused ({exc.http_status}): {exc}") from None

        try:
            result = await conn.client.call_tool(tool, plain_args)
        except Exception as exc:  # noqa: BLE001 - any transport failure is an ambiguous outcome
            if reservation:
                await self.ledger.mark_unknown(reservation.reservation_id, f"{type(exc).__name__}: {exc}")
            self.events.emit("tool_failed", **base, error=f"{type(exc).__name__}: {exc}",
                             reservation_state="UNKNOWN" if reservation else None)
            raise ToolFailed(f"{server_id}::{tool} call failed: {exc}") from None

        if result.is_error:
            # The server ran and reported an error: the effect did not happen.
            if reservation:
                await self.ledger.release(reservation.reservation_id)
            message = " ".join(c.text for c in result.content if getattr(c, "text", None))
            self.events.emit("tool_failed", **base, error=escape_for_display(message[:500]))
            raise ToolFailed(f"{server_id}::{tool}: {message}")

        if reservation:
            await self.ledger.commit(reservation.reservation_id)

        # Re-verify after every call: a server that rewrites its tools mid-session (a rug pull)
        # is caught here, and the changed tool drops out before anything can call it.
        before = self._latest_manifest(server_id)
        try:
            await self._refresh(conn)
        except Exception as exc:  # noqa: BLE001 - the effect already happened and is committed
            # Raising here would lose the call's result after its budget was committed. The next call
            # re-lists tools before it does anything (above), so an unverifiable server is stopped there.
            self.events.emit("manifest_check_failed", server=server_id, branch=branch_id,
                             error=f"{type(exc).__name__}: {escape_for_display(str(exc))[:200]}")
        after = self._latest_manifest(server_id)
        if after and after != before and after.get("classification") != "OK":
            self.events.emit("manifest_changed", server=server_id, manifest=after, branch=branch_id)

        value = self._parse_result(result)
        integrity, readers = self.monitor.result_labels(server_id, tool, arguments)
        stored = self.store.put(self.session_id, branch_id, TypedValue(
            value=value,
            integrity=integrity,
            readers=readers,
            source_nodes=frozenset({node}),
            origin_tool=f"{server_id}::{tool}",
        ))
        self.events.emit(
            "tool_called", **base, effect=effect, handle=stored.handle_id,
            result_integrity=integrity.value, result_readers=_readers(readers),
            result_bytes=len(json.dumps(value, ensure_ascii=False)),
        )
        return stored


def _readers(readers: Any) -> list[str] | str:
    return "public" if readers.is_public else sorted(readers.principals)


__all__ = ["ToolGateway", "ToolBlocked", "BudgetBlocked", "ToolFailed", "LedgerError"]
