"""Per-session sandbox databases and their 1-hour cleanup."""

from __future__ import annotations

import os
import re
import time
from pathlib import Path

SANDBOX_TTL_SECONDS = 3600
_SESSION_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
SERVERS = ("mcp_github", "mcp_mail", "mcp_vault")


def data_dir() -> Path:
    return Path(os.environ.get("CORDON_DATA_DIR", Path.cwd() / ".cordon_data"))


def sandbox_dir(root: Path | None = None) -> Path:
    path = (root or data_dir()) / "sandboxes"
    path.mkdir(parents=True, exist_ok=True)
    return path


def session_db_path(session_id: str, server: str, root: Path | None = None) -> Path:
    """Path of one server's database for one session. Rejects anything path-like."""
    if not _SESSION_RE.match(session_id):
        raise ValueError("session_id must be 1-64 characters of [A-Za-z0-9_-]")
    if server not in SERVERS:
        raise ValueError(f"unknown sandbox server {server!r}")
    return sandbox_dir(root) / f"sandbox_{session_id}_{server}.db"


def sweep_sandboxes(
    root: Path | None = None, *, max_age_seconds: float = SANDBOX_TTL_SECONDS, now: float | None = None
) -> list[Path]:
    """Delete sandbox databases (and their WAL/SHM files) not modified within ``max_age_seconds``."""
    now = time.time() if now is None else now
    removed: list[Path] = []
    for path in sandbox_dir(root).glob("sandbox_*.db*"):
        try:
            if now - path.stat().st_mtime > max_age_seconds:
                path.unlink()
                removed.append(path)
        except FileNotFoundError:
            continue
        except PermissionError:
            # Still open (e.g. a live session on Windows); try again next sweep.
            continue
    return removed
