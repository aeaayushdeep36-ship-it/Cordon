"""Shared plumbing for the sandbox MCP servers.

Each server keeps its state in its own SQLite file. The backend gives every
demo session a fresh file (``sandbox_<session>.db``) so judges never see each
other's writes, and ``cordon.sandbox.sweep_sandboxes`` deletes old ones.
"""

from __future__ import annotations

import argparse
import os
import sqlite3
import tempfile
import time
from pathlib import Path
from typing import Callable

from mcp.server.mcpserver import MCPServer


def open_db(path: str | Path, schema: str, seed: Callable[[sqlite3.Connection], None]) -> sqlite3.Connection:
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
    return conn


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
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    return parser


def run(server: MCPServer, args: argparse.Namespace) -> None:
    if args.transport == "stdio":
        server.run("stdio")
    else:
        server.run("streamable-http", host=args.host, port=args.port)
