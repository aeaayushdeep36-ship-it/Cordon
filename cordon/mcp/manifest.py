"""Tool-definition pinning (rug pulls) and cross-server shadowing checks.

Each tool definition the model can see is canonicalized with RFC 8785 and
pinned by SHA-256 in ``manifest_lock.json``. Every ``tools/list`` response is
verified against the lock before the agent sees it:

* unchanged pinned tools are exposed;
* new tools are hidden until an operator pins them (``SAFE_ADDITIVE``);
* any change to a pinned tool's description, schema or annotations, a
  removed tool, or a tool that shadows another server's tool is
  ``BREAKING_OR_RISK`` and the affected tools are hidden.

This is integrated hygiene, not Cordon's headline: it closes the "the model
reads a different description than the one that was reviewed" gap.
"""

from __future__ import annotations

import json
import re
from collections.abc import Iterable
from dataclasses import dataclass, field
from enum import StrEnum
from pathlib import Path
from typing import Any, Literal

from cordon.core.canonical import sha256_hex

# Fields that reach the model or shape what it may send. Display-only fields
# (icons, _meta) are excluded so cosmetic changes do not trip the lock.
HASHED_KEYS = ("name", "title", "description", "inputSchema", "outputSchema", "annotations")
LOCK_VERSION = 1


class Classification(StrEnum):
    OK = "OK"
    SAFE_ADDITIVE = "SAFE_ADDITIVE"
    BREAKING_OR_RISK = "BREAKING_OR_RISK"


ToolState = Literal["pinned", "new", "changed", "removed", "shadowing"]


class ShadowingError(ValueError):
    pass


def pinned_definition(tool: dict[str, Any]) -> dict[str, Any]:
    return {k: tool[k] for k in HASHED_KEYS if k in tool}


def tool_fingerprint(tool: dict[str, Any]) -> str:
    return sha256_hex(pinned_definition(tool))


@dataclass(frozen=True)
class ToolStatus:
    name: str
    state: ToolState
    detail: str = ""
    changed_keys: tuple[str, ...] = ()


@dataclass(frozen=True)
class ManifestReport:
    server_id: str
    classification: Classification
    tools: tuple[ToolStatus, ...]
    exposed: frozenset[str]

    def summary(self) -> dict[str, Any]:
        return {
            "server_id": self.server_id,
            "classification": self.classification.value,
            "exposed": sorted(self.exposed),
            "issues": [
                {"tool": t.name, "state": t.state, "detail": t.detail, "changed_keys": list(t.changed_keys)}
                for t in self.tools
                if t.state != "pinned"
            ],
        }


@dataclass
class ManifestLock:
    servers: dict[str, dict[str, dict[str, Any]]] = field(default_factory=dict)

    # ------------------------------------------------------------------ persistence

    @classmethod
    def load(cls, path: str | Path) -> ManifestLock:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
        if data.get("version") != LOCK_VERSION:
            raise ValueError(f"unsupported manifest lock version {data.get('version')!r}")
        lock = cls(servers=data["servers"])
        for server_id, tools in lock.servers.items():
            for name, entry in tools.items():
                if tool_fingerprint(entry["definition"]) != entry["sha256"]:
                    raise ValueError(f"lock entry {server_id}::{name} does not match its own hash")
        lock.validate_all()
        return lock

    def save(self, path: str | Path) -> None:
        body = {"version": LOCK_VERSION, "servers": self.servers}
        Path(path).write_text(json.dumps(body, indent=2, sort_keys=True, ensure_ascii=False) + "\n", encoding="utf-8")

    # ------------------------------------------------------------------ shadowing

    def _other_tool_names(self, server_id: str) -> dict[str, str]:
        """Tool name -> owning server, for every server except ``server_id``."""
        return {
            name: other
            for other, tools in self.servers.items()
            if other != server_id
            for name in tools
        }

    def _shadowing(self, server_id: str, tool: dict[str, Any]) -> str | None:
        others = self._other_tool_names(server_id)
        name = tool.get("name", "")
        if name in others:
            return f"name collides with {others[name]}::{name}; call it as {server_id}::{name}"
        text = " ".join(str(tool.get(k, "")) for k in ("title", "description"))
        for other_name, owner in others.items():
            if re.search(rf"(?<![\w-]){re.escape(other_name)}(?![\w-])", text):
                return f"description refers to {owner}::{other_name}, a tool on another server"
        return None

    def validate_all(self) -> None:
        """Re-check every pinned tool against all other servers (pin order must not matter)."""
        for server_id, tools in self.servers.items():
            for entry in tools.values():
                problem = self._shadowing(server_id, entry["definition"])
                if problem:
                    raise ShadowingError(f"{server_id}::{entry['definition']['name']}: {problem}")

    # ------------------------------------------------------------------ pin / verify

    def pin(self, server_id: str, tools: Iterable[dict[str, Any]]) -> None:
        """Trust-on-first-use: record ``tools`` as the reviewed definitions for ``server_id``."""
        tools = list(tools)
        names = [t["name"] for t in tools]
        if len(names) != len(set(names)):
            raise ShadowingError(f"{server_id} lists duplicate tool names")
        for tool in tools:
            problem = self._shadowing(server_id, tool)
            if problem:
                raise ShadowingError(f"{server_id}::{tool['name']}: {problem}")
        self.servers[server_id] = {
            t["name"]: {"sha256": tool_fingerprint(t), "definition": pinned_definition(t)} for t in tools
        }

    def verify(
        self, server_id: str, tools: Iterable[dict[str, Any]], *, complete_list: bool = True
    ) -> ManifestReport:
        tool_list = list(tools)
        pinned = self.servers.get(server_id, {})
        statuses: list[ToolStatus] = []
        exposed: set[str] = set()
        seen: set[str] = set()
        counts: dict[str, int] = {}
        for tool in tool_list:
            name = tool.get("name")
            if isinstance(name, str):
                counts[name] = counts.get(name, 0) + 1
        duplicates = {name for name, count in counts.items() if count > 1}

        for tool in tool_list:
            name = tool.get("name")
            if not isinstance(name, str) or name in duplicates or name in seen:
                statuses.append(ToolStatus(str(name), "shadowing", "missing or duplicate tool name"))
                continue
            seen.add(name)

            shadow = self._shadowing(server_id, tool)
            if shadow:
                statuses.append(ToolStatus(name, "shadowing", shadow))
                continue

            entry = pinned.get(name)
            if entry is None:
                statuses.append(ToolStatus(name, "new", "not in manifest lock; hidden until pinned"))
                continue

            if tool_fingerprint(tool) == entry["sha256"]:
                statuses.append(ToolStatus(name, "pinned"))
                exposed.add(name)
                continue

            current = pinned_definition(tool)
            changed = tuple(
                k for k in HASHED_KEYS if current.get(k) != entry["definition"].get(k)
            )
            statuses.append(ToolStatus(
                name, "changed",
                f"definition hash {tool_fingerprint(tool)[:12]} != pinned {entry['sha256'][:12]}",
                changed,
            ))

        if complete_list:
            statuses.extend(
                ToolStatus(name, "removed", "pinned tool missing from tools/list") for name in sorted(set(pinned) - seen)
            )

        states = {s.state for s in statuses}
        if states & {"changed", "removed", "shadowing"}:
            classification = Classification.BREAKING_OR_RISK
        elif "new" in states:
            classification = Classification.SAFE_ADDITIVE
        else:
            classification = Classification.OK
        return ManifestReport(server_id, classification, tuple(statuses), frozenset(exposed))
