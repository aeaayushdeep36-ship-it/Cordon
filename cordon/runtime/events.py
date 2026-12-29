"""Append-only event log for one task run (the source for traces and, later, SSE)."""

from __future__ import annotations

import json
import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any


class EventLog:
    def __init__(self, path: str | Path | None = None, clock: Callable[[], float] = time.time) -> None:
        self.path = Path(path) if path else None
        self._clock = clock
        self._lock = threading.Lock()
        self.events: list[dict[str, Any]] = []
        self._listeners: list[Callable[[dict[str, Any]], None]] = []
        if self.path:
            self.path.parent.mkdir(parents=True, exist_ok=True)

    def subscribe(self, listener: Callable[[dict[str, Any]], None]) -> None:
        self._listeners.append(listener)

    def emit(self, type_: str, **fields: Any) -> dict[str, Any]:
        with self._lock:
            event = {"seq": len(self.events) + 1, "ts": self._clock(), "type": type_, **fields}
            self.events.append(event)
            if self.path:
                with self.path.open("a", encoding="utf-8", newline="\n") as fh:
                    fh.write(json.dumps(event, ensure_ascii=False, default=str) + "\n")
        for listener in self._listeners:
            listener(event)
        return event

    def of_type(self, type_: str) -> list[dict[str, Any]]:
        return [e for e in self.events if e["type"] == type_]
