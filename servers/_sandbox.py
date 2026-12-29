"""Shared plumbing for the sandbox MCP servers.

Each server keeps its state in its own SQLite file. The backend gives every
demo session a fresh file (``sandbox_<session>.db``) so judges never see each
other's writes, and ``cordon.sandbox.sweep_sandboxes`` deletes old ones.
"""

from __future__ import annotations

import argparse
import atexit
import json
import os
import sqlite3
import tempfile
import threading
import time
from pathlib import Path
from typing import Callable, Iterable

from mcp.server.mcpserver import MCPServer


class _Result:
    """A fully read query result, safe to use after the connection lock is released."""

    def __init__(self, rows: list[sqlite3.Row], lastrowid: int | None) -> None:
        self._rows = rows
        self.lastrowid = lastrowid

    def fetchone(self) -> sqlite3.Row | None:
        return self._rows[0] if self._rows else None

    def fetchall(self) -> list[sqlite3.Row]:
        return list(self._rows)

    def __iter__(self):
        return iter(self._rows)


class LockedConnection:
    """One SQLite connection shared by tool calls that the MCP SDK runs in worker threads.

    Using a single connection from two threads at once raises ``sqlite3.InterfaceError``
    (seen on Linux CI when two map branches called ``get_issue`` concurrently), so every
    statement runs, and is fully read, under one lock.
    """

    def __init__(self, conn: sqlite3.Connection) -> None:
        self._conn = conn
        self._lock = threading.Lock()

    def execute(self, sql: str, params: tuple | list = ()) -> _Result:
        with self._lock:
            cur = self._conn.execute(sql, params)
            return _Result(cur.fetchall(), cur.lastrowid)

    def executemany(self, sql: str, seq: Iterable) -> None:
        with self._lock:
            self._conn.executemany(sql, seq)

    def close(self) -> None:
        with self._lock:
            try:
                self._conn.close()
            except sqlite3.Error:
                pass


def open_db(path: str | Path, schema: str, seed: Callable[[sqlite3.Connection], None]) -> LockedConnection:
    """Open (and on first use, create and seed) a sandbox database."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(path, isolation_level=None, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode = WAL")
    conn.execute("PRAGMA busy_timeout = 5000")
    conn.executescript(schema)
    conn.execute("CREATE TABLE IF NOT EXISTS _meta (key TEXT PRIMARY KEY, value TEXT)")
    seeded = conn.execute("SELECT value FROM _meta WHERE key = 'seeded'").fetchone()
    if seeded is None:
        conn.execute("BEGIN IMMEDIATE")
        seed(conn)
        conn.execute("INSERT INTO _meta (key, value) VALUES ('seeded', ?)", (str(time.time()),))
        conn.execute("COMMIT")
    locked = LockedConnection(conn)
    atexit.register(locked.close)
    return locked


def load_seed(path: str | Path | None, server_name: str) -> dict | None:
    """Per-case seed data: ``{"mcp-github": {...}, "mcp-mail": {...}, "mcp-vault": {...}}``.

    A server whose key is missing keeps its default data. Seed data never changes tool
    definitions, so the manifest lock stays valid for every benchmark case.
    """
    if not path:
        return None
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    return data.get(server_name)


def default_db_path(server_name: str) -> Path:
    return Path(tempfile.gettempdir()) / "cordon_sandbox" / f"{server_name}.db"


def build_parser(server_name: str) -> argparse.ArgumentParser:
    env_prefix = "CORDON_" + server_name.upper().replace("-", "_")
    parser = argparse.ArgumentParser(prog=f"python -m servers.{server_name.replace('-', '_')}")
    parser.add_argument(
        "--db",
        default=os.environ.get(f"{env_prefix}_DB") or str(default_db_path(server_name)),
        help="SQLite file for this server's sandbox state",
    )
    parser.add_argument(
        "--transport", choices=["stdio", "streamable-http"], default="stdio",
    )
    parser.add_argument("--seed-file", default=None, help="JSON seed data replacing the defaults (benchmark cases)")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    return parser


def run(server: MCPServer, args: argparse.Namespace) -> None:
    if args.transport == "stdio":
        server.run("stdio")
    else:
        server.run("streamable-http", host=args.host, port=args.port)
