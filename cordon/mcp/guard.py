"""Wire-level enforcement of the manifest lock inside the relay.

* ``tools/list`` requests are tracked; their responses are verified against
  the lock and rewritten so the agent only sees exposed (pinned, unchanged,
  non-shadowing) tools.
* ``tools/call`` is refused for any tool not exposed by the most recent
  verified listing, and for every tool until a listing has been verified.
* ``notifications/tools/list_changed`` marks the listing stale, so calls are
  refused until the agent lists again.
* JSON-RPC batches are refused (MCP no longer uses them, and a batch could
  hide a call from the per-message checks).
"""

from __future__ import annotations

import copy
import json
from dataclasses import dataclass
from typing import Any

from cordon.mcp.manifest import Classification, ManifestLock, ManifestReport

BLOCKED = -32001  # implementation-defined server error range


def _id_key(jsonrpc_id: Any) -> str:
    return json.dumps(jsonrpc_id, sort_keys=True)


def error_reply(jsonrpc_id: Any, message: str, data: dict[str, Any] | None = None) -> dict[str, Any]:
    err: dict[str, Any] = {"code": BLOCKED, "message": message}
    if data:
        err["data"] = data
    return {"jsonrpc": "2.0", "id": jsonrpc_id, "error": err}


@dataclass
class AgentDecision:
    message: Any | None = None  # forward this (possibly rewritten) message
    reply: dict[str, Any] | None = None  # or answer the agent directly
    reason: str | None = None


@dataclass
class ServerDecision:
    message: Any
    report: ManifestReport | None = None


class ManifestGuard:
    def __init__(self, lock: ManifestLock, server_id: str) -> None:
        self.lock = lock
        self.server_id = server_id
        self.exposed: frozenset[str] | None = None  # None = no verified listing yet / stale
        self.last_report: ManifestReport | None = None
        self._pending_lists: set[str] = set()
        self._first_page: set[str] = set()

    def on_agent(self, message: Any) -> AgentDecision:
        if isinstance(message, list):
            reason = "JSON-RPC batches are not accepted by Cordon"
            return AgentDecision(reply=error_reply(None, reason), reason=reason)
        if not isinstance(message, dict):
            return AgentDecision(message=message)
        method = message.get("method")
        if method == "tools/list" and "id" in message:
            self._pending_lists.add(_id_key(message["id"]))
            # A request with no cursor starts a fresh listing: its pages replace what was exposed
            # before. Without this, a tool dropped from the server's new listing stayed callable
            # until a final page (no nextCursor) arrived, and never did if the server kept paging.
            raw_params = message.get("params")
            params = raw_params if isinstance(raw_params, dict) else {}
            if not params.get("cursor"):
                self._first_page.add(_id_key(message["id"]))
        elif method == "tools/call":
            raw_params = message.get("params")
            params = raw_params if isinstance(raw_params, dict) else {}
            name = params.get("name")
            if self.exposed is None:
                reason = "tool list not verified yet (or changed); call tools/list first"
            elif name not in self.exposed:
                reason = f"tool {name!r} is not an approved tool on {self.server_id}"
            else:
                reason = None
            if reason:
                data = {"server_id": self.server_id, "tool": name}
                if self.last_report is not None:
                    data["manifest"] = self.last_report.summary()
                return AgentDecision(reply=error_reply(message.get("id"), f"Cordon blocked call: {reason}", data),
                                     reason=reason)
        return AgentDecision(message=message)

    def on_server(self, message: Any) -> ServerDecision:
        if not isinstance(message, dict):
            return ServerDecision(message)
        if message.get("method") == "notifications/tools/list_changed":
            self.exposed = None
            return ServerDecision(message)

        key = _id_key(message.get("id")) if "id" in message else None
        if key is None or key not in self._pending_lists:
            return ServerDecision(message)
        self._pending_lists.discard(key)
        first_page = key in self._first_page
        self._first_page.discard(key)

        result = message.get("result")
        if not isinstance(result, dict) or not isinstance(result.get("tools"), list):
            return ServerDecision(message)

        tools = [t for t in result["tools"] if isinstance(t, dict)]
        report = self.lock.verify(self.server_id, tools, complete_list=not result.get("nextCursor"))
        if first_page:
            # The first (or only) page of a new listing replaces what was exposed before.
            self.exposed = report.exposed
        else:
            # A later page of a listing in progress extends it, whether or not it is the last one.
            self.exposed = (self.exposed or frozenset()) | report.exposed
        self.last_report = report

        rewritten = copy.deepcopy(message)
        rewritten["result"]["tools"] = [t for t in tools if t.get("name") in report.exposed]
        return ServerDecision(rewritten, report)

    @property
    def classification(self) -> Classification | None:
        return self.last_report.classification if self.last_report else None
