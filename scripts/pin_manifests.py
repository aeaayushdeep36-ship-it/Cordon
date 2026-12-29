"""Pin the sandbox servers' tool definitions into manifest_lock.json.

The definitions are taken from the real ``tools/list`` frames on the wire
(through the relay's tap), so the pins match exactly what the guard checks.
Run after deliberately changing a sandbox tool, review the diff, commit it.

    python scripts/pin_manifests.py            # writes manifest_lock.json
    python scripts/pin_manifests.py --check    # exit 1 if the lock is out of date
"""

from __future__ import annotations

import argparse
import asyncio
import json
import sys
import tempfile
from pathlib import Path

from mcp import Client, StdioServerParameters

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from cordon.core.canonical import strict_loads  # noqa: E402
from cordon.mcp.manifest import ManifestLock  # noqa: E402
from cordon.mcp.wiretap import read_tap  # noqa: E402

LOCK_PATH = ROOT / "manifest_lock.json"
SERVERS = {"mcp-github": "servers.mcp_github", "mcp-mail": "servers.mcp_mail", "mcp-vault": "servers.mcp_vault"}


async def wire_tools(server_id: str, module: str, workdir: Path) -> list[dict]:
    tap = workdir / f"{server_id}.jsonl"
    params = StdioServerParameters(
        command=sys.executable,
        args=["-m", "cordon.mcp.relay", "--server-id", server_id, "--tap", str(tap), "--",
              sys.executable, "-m", module, "--db", str(workdir / f"{server_id}.db")],
    )
    async with Client(params) as client:
        await client.list_tools()
    rows = read_tap(tap)
    list_ids = {r["jsonrpc_id"] for r in rows if r["direction"] == "agent->server" and r["method"] == "tools/list"}
    for r in rows:
        if r["direction"] == "server->agent" and r["jsonrpc_id"] in list_ids:
            return strict_loads(r["raw"])["result"]["tools"]
    raise RuntimeError(f"no tools/list response from {server_id}")


async def build_lock() -> ManifestLock:
    lock = ManifestLock()
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
        for server_id, module in SERVERS.items():
            lock.pin(server_id, await wire_tools(server_id, module, Path(tmp)))
    lock.validate_all()
    return lock


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true", help="fail if manifest_lock.json is out of date")
    args = parser.parse_args()
    lock = asyncio.run(build_lock())
    if args.check:
        current = json.loads(LOCK_PATH.read_text(encoding="utf-8"))["servers"] if LOCK_PATH.exists() else None
        if current != lock.servers:
            print("manifest_lock.json is out of date; run scripts/pin_manifests.py and review the diff")
            return 1
        print("manifest_lock.json is up to date")
        return 0
    lock.save(LOCK_PATH)
    for server_id, tools in lock.servers.items():
        print(f"{server_id}: {', '.join(f'{n} {e['sha256'][:12]}' for n, e in sorted(tools.items()))}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
