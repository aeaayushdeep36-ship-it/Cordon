"""Opaque, session-scoped handles for untrusted payloads.

Planners only ever see ``h_<32 hex>`` handles. The raw payload stays in the
store, keyed by ``(session_id, branch_id, handle_id)``.
"""

from __future__ import annotations

import re
import threading
import uuid

from cordon.core.labels import TypedValue

HANDLE_RE = re.compile(r"^h_[0-9a-f]{32}$")


def new_handle_id() -> str:
    # uuid4 draws from os.urandom, a CSPRNG.
    return f"h_{uuid.uuid4().hex}"


class HandleNotFound(KeyError):
    """Unknown handle, malformed handle, or a handle from another scope.

    All three cases raise the same error so callers cannot probe which
    handles exist in other sessions or branches.
    """

    def __init__(self) -> None:
        super().__init__("handle not found in this scope")


class HandleStore:
    def __init__(self) -> None:
        self._items: dict[tuple[str, str, str], TypedValue] = {}
        self._lock = threading.Lock()

    def put(self, session_id: str, branch_id: str, value: TypedValue) -> TypedValue:
        """Store ``value`` under a fresh handle and return the stored copy."""
        with self._lock:
            while True:
                handle_id = new_handle_id()
                key = (session_id, branch_id, handle_id)
                if key not in self._items:
                    break
            stored = value.with_handle(handle_id)
            self._items[key] = stored
            return stored

    def get(self, session_id: str, branch_id: str, handle_id: str) -> TypedValue:
        if not isinstance(handle_id, str) or not HANDLE_RE.match(handle_id):
            raise HandleNotFound()
        with self._lock:
            try:
                return self._items[(session_id, branch_id, handle_id)]
            except KeyError:
                raise HandleNotFound() from None

    def drop_session(self, session_id: str) -> int:
        """Remove every handle belonging to ``session_id``; returns the count."""
        with self._lock:
            doomed = [k for k in self._items if k[0] == session_id]
            for key in doomed:
                del self._items[key]
            return len(doomed)

    def __len__(self) -> int:
        with self._lock:
            return len(self._items)
