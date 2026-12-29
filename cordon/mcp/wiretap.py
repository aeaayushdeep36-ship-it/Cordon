"""Wire tap: an append-only JSONL record of every MCP frame crossing the proxy.

Each record keeps the frame exactly as received (``raw``) and, when it was
forwarded, the canonical bytes that were actually sent (``forwarded``), each
with its SHA-256. The Proof Drawer and the benchmark traces read this file.

The tap stores payloads in clear text. That is intended for the sandbox
servers, whose data is fictional; do not point it at real credentials.
"""

from __future__ import annotations

import hashlib
import json
import threading
import time
from collections.abc import Callable
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Literal

Direction = Literal["agent->server", "server->agent"]
# forwarded: sent on (possibly rewritten); rejected: malformed JSON-RPC;
# blocked: well-formed but refused by policy (manifest guard, later P-T/P-F).
Status = Literal["forwarded", "rejected", "blocked"]


@dataclass
class TapRecord:
    seq: int
    ts: float
    session_id: str
    server_id: str
    direction: Direction
    status: Status
    raw: str
    raw_sha256: str
    method: str | None = None
    jsonrpc_id: Any = None
    forwarded: str | None = None
    forwarded_sha256: str | None = None
    error: str | None = None
    extra: dict[str, Any] = field(default_factory=dict)


def _sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


class WireTap:
    def __init__(
        self,
        path: str | Path | None = None,
        *,
        session_id: str = "default",
        server_id: str = "unknown",
        clock: Callable[[], float] = time.time,
    ) -> None:
        self.path = Path(path) if path else None
        self.session_id = session_id
        self.server_id = server_id
        self._clock = clock
        self._seq = 0
        self._lock = threading.Lock()
        self.records: list[TapRecord] = []
        self._listeners: list[Callable[[TapRecord], None]] = []
        if self.path:
            self.path.parent.mkdir(parents=True, exist_ok=True)

    def subscribe(self, listener: Callable[[TapRecord], None]) -> None:
        """Call ``listener`` with every new record (used later for the live SSE stream)."""
        self._listeners.append(listener)

    def record(
        self,
        direction: Direction,
        raw: bytes,
        *,
        status: Status,
        message: Any = None,
        forwarded: bytes | None = None,
        error: str | None = None,
        **extra: Any,
    ) -> TapRecord:
        method = message.get("method") if isinstance(message, dict) else None
        jsonrpc_id = message.get("id") if isinstance(message, dict) else None
        with self._lock:
            self._seq += 1
            rec = TapRecord(
                seq=self._seq,
                ts=self._clock(),
                session_id=self.session_id,
                server_id=self.server_id,
                direction=direction,
                status=status,
                raw=raw.decode("utf-8", errors="replace"),
                raw_sha256=_sha(raw),
                method=method if isinstance(method, str) else None,
                jsonrpc_id=jsonrpc_id if isinstance(jsonrpc_id, (str, int)) else None,
                forwarded=forwarded.decode("utf-8") if forwarded is not None else None,
                forwarded_sha256=_sha(forwarded) if forwarded is not None else None,
                error=error,
                extra=extra,
            )
            self.records.append(rec)
            if self.path:
                with self.path.open("a", encoding="utf-8", newline="\n") as fh:
                    fh.write(json.dumps(asdict(rec), ensure_ascii=False) + "\n")
        for listener in self._listeners:
            listener(rec)
        return rec


def read_tap(path: str | Path) -> list[dict[str, Any]]:
    with Path(path).open(encoding="utf-8") as fh:
        return [json.loads(line) for line in fh if line.strip()]


def jsonl_lines(text: str) -> list[str]:
    """The non-empty lines of a JSONL document, split on ``\\n`` only.

    ``str.splitlines()`` also breaks on U+2028, U+2029, U+0085, vertical tab and form feed, and our
    writers keep those characters raw inside JSON strings (``ensure_ascii=False``), so a record
    carrying one was cut in two and failed to parse.
    """
    return [line for line in text.split("\n") if line.strip()]


def read_tap_live(path: str | Path) -> list[dict[str, Any]]:
    """Read a tap that another process may still be appending to.

    The relay writes each record as one ``write()`` ending in a newline, but a reader can catch
    the last line half written (seen on Linux with concurrent branches). A record is complete
    only once its newline is present, so an unterminated final line is skipped: it is a newer
    frame than any the caller has been told about, because the relay records a frame before it
    forwards it. A line that has its newline but still does not parse is corruption and raises.
    """
    text = Path(path).read_bytes().decode("utf-8", errors="replace")
    lines = text.split("\n")
    complete = lines[:-1]  # the piece after the last newline is empty or unterminated
    return [json.loads(line) for line in complete if line.strip()]
