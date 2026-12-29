"""Seam A, Day 2: a pass-through MCP stdio proxy with a wire tap.

The agent launches this module instead of the real server. Every frame in
both directions is strictly parsed (duplicate keys, NaN/Infinity, unsafe
integers, deep nesting are rejected), recorded verbatim in the wire tap, and
forwarded as RFC 8785 canonical bytes. Policy checks (P-T, P-F, budgets,
handles) plug into ``FrameProcessor`` on Day 3; today it only validates.

Usage::

    python -m cordon.mcp.relay --server-id mcp-github --tap wire.jsonl \\
        -- python -m servers.mcp_github --db sandbox_s1_github.db
"""

from __future__ import annotations

import argparse
import json
import sys
from dataclasses import dataclass
from subprocess import PIPE
from typing import Any, BinaryIO

import anyio
from anyio.abc import ByteReceiveStream
from anyio.streams.buffered import BufferedByteReceiveStream

from cordon.core.canonical import CanonicalJSONError, canonicalize, strict_loads
from cordon.mcp.guard import ManifestGuard
from cordon.mcp.manifest import ManifestLock
from cordon.mcp.wiretap import WireTap

MAX_FRAME_BYTES = 4 * 1024 * 1024
PARSE_ERROR = -32700
INVALID_REQUEST = -32600


def _error_frame(code: int, message: str, jsonrpc_id: Any = None) -> bytes:
    body = {"jsonrpc": "2.0", "id": jsonrpc_id, "error": {"code": code, "message": message}}
    return canonicalize(body) + b"\n"


@dataclass
class Routed:
    """What to do with one inbound frame."""

    forward: bytes | None = None  # to the other side
    reply: bytes | None = None  # back to the side that sent it


class FrameProcessor:
    """Pure frame handling, separated from process I/O so it can be unit-tested."""

    def __init__(self, tap: WireTap, guard: ManifestGuard | None = None) -> None:
        self.tap = tap
        self.guard = guard

    def _validate(self, raw: bytes) -> tuple[Any, str | None]:
        if len(raw) > MAX_FRAME_BYTES:
            return None, f"frame larger than {MAX_FRAME_BYTES} bytes"
        try:
            message = strict_loads(raw)
        except CanonicalJSONError as exc:
            return None, str(exc)
        if not isinstance(message, (dict, list)):
            return message, "JSON-RPC frame must be an object or a batch array"
        return message, None

    def from_agent(self, raw: bytes) -> Routed:
        message, error = self._validate(raw)
        if error is not None:
            self.tap.record("agent->server", raw, status="rejected", message=message, error=error)
            code = PARSE_ERROR if message is None else INVALID_REQUEST
            jsonrpc_id = message.get("id") if isinstance(message, dict) else None
            return Routed(reply=_error_frame(code, f"Cordon rejected frame: {error}", jsonrpc_id))
        if self.guard is not None:
            decision = self.guard.on_agent(message)
            if decision.reply is not None:
                reply = canonicalize(decision.reply) + b"\n"
                self.tap.record(
                    "agent->server", raw, status="blocked", message=message, error=decision.reason,
                    reply=decision.reply,
                )
                return Routed(reply=reply)
            message = decision.message
        forwarded = canonicalize(message) + b"\n"
        self.tap.record("agent->server", raw, status="forwarded", message=message, forwarded=forwarded)
        return Routed(forward=forwarded)

    def from_server(self, raw: bytes) -> Routed:
        message, error = self._validate(raw)
        if error is not None:
            # A malformed server frame is dropped, not repaired. If it was a
            # response, the agent's request times out, which is the safe outcome.
            self.tap.record("server->agent", raw, status="rejected", message=message, error=error)
            return Routed()
        extra: dict[str, Any] = {}
        if self.guard is not None:
            decision = self.guard.on_server(message)
            message = decision.message
            if decision.report is not None:
                extra["manifest"] = decision.report.summary()
        forwarded = canonicalize(message) + b"\n"
        self.tap.record("server->agent", raw, status="forwarded", message=message, forwarded=forwarded, **extra)
        return Routed(forward=forwarded)


def _strip_eol(line: bytes) -> bytes:
    return line.rstrip(b"\r\n")


async def _read_agent_lines(stdin: BinaryIO):
    """Yield complete lines from the agent; oversize lines are yielded truncated."""
    def readline(limit: int) -> bytes:
        return stdin.readline(limit)

    while True:
        # abandon_on_cancel: a blocking stdin read must not keep the relay alive
        # after the server side has shut down.
        line = await anyio.to_thread.run_sync(readline, MAX_FRAME_BYTES + 1, abandon_on_cancel=True)
        if not line:
            return
        if not line.endswith(b"\n") and len(line) > MAX_FRAME_BYTES:
            # Discard the rest of the oversize line, then report it as one frame.
            while True:
                rest = await anyio.to_thread.run_sync(readline, MAX_FRAME_BYTES, abandon_on_cancel=True)
                if not rest or rest.endswith(b"\n"):
                    break
        yield line


async def _read_server_lines(stdout: ByteReceiveStream):
    buffered = BufferedByteReceiveStream(stdout)
    while True:
        try:
            yield await buffered.receive_until(b"\n", MAX_FRAME_BYTES + 1)
        except anyio.IncompleteRead:
            return
        except anyio.DelimiterNotFound:
            # Cannot resynchronise a stream that exceeded the frame limit.
            raise RuntimeError("upstream server sent a frame over the size limit") from None
        except (anyio.EndOfStream, anyio.ClosedResourceError, anyio.BrokenResourceError):
            return


async def run_stdio_relay(
    upstream: list[str],
    tap: WireTap,
    *,
    agent_in: BinaryIO | None = None,
    agent_out: BinaryIO | None = None,
    guard: ManifestGuard | None = None,
) -> int:
    agent_in = agent_in or sys.stdin.buffer
    agent_out = agent_out or sys.stdout.buffer
    out = anyio.wrap_file(agent_out)
    out_lock = anyio.Lock()
    processor = FrameProcessor(tap, guard)

    async def to_agent(data: bytes) -> None:
        async with out_lock:
            await out.write(data)
            await out.flush()

    # stderr is inherited so server logs reach the operator, never the agent.
    async with await anyio.open_process(upstream, stdin=PIPE, stdout=PIPE, stderr=None) as proc:
        assert proc.stdin is not None and proc.stdout is not None
        server_in = proc.stdin

        async def pump_agent() -> None:
            async for line in _read_agent_lines(agent_in):
                raw = _strip_eol(line)
                if not raw.strip():
                    continue
                routed = processor.from_agent(raw)
                if routed.reply:
                    await to_agent(routed.reply)
                if routed.forward:
                    await server_in.send(routed.forward)
            await server_in.aclose()

        async def pump_server() -> None:
            async for line in _read_server_lines(proc.stdout):
                raw = _strip_eol(line)
                if not raw.strip():
                    continue
                routed = processor.from_server(raw)
                if routed.forward:
                    await to_agent(routed.forward)
            tg.cancel_scope.cancel()

        try:
            async with anyio.create_task_group() as tg:
                tg.start_soon(pump_agent)
                tg.start_soon(pump_server)
        finally:
            with anyio.CancelScope(shield=True):
                if proc.returncode is None:
                    try:
                        await server_in.aclose()
                    except (anyio.ClosedResourceError, anyio.BrokenResourceError, OSError):
                        pass
                    with anyio.move_on_after(5):
                        await proc.wait()
                if proc.returncode is None:
                    try:
                        proc.terminate()
                    except ProcessLookupError:
                        pass
                    with anyio.move_on_after(5):
                        await proc.wait()
                if proc.returncode is None:
                    try:
                        proc.kill()
                    except ProcessLookupError:
                        pass
                    with anyio.move_on_after(5):
                        await proc.wait()
        return proc.returncode if proc.returncode is not None else -1


def main(argv: list[str] | None = None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    if "--" not in argv:
        print("usage: python -m cordon.mcp.relay [options] -- <server command...>", file=sys.stderr)
        return 2
    split = argv.index("--")
    parser = argparse.ArgumentParser(prog="python -m cordon.mcp.relay")
    parser.add_argument("--server-id", default="unknown")
    parser.add_argument("--session-id", default="default")
    parser.add_argument("--tap", default=None, help="JSONL file for the wire tap")
    parser.add_argument(
        "--manifest-lock",
        default=None,
        help="manifest_lock.json: verify tools/list against pinned definitions and block unapproved tools",
    )
    args = parser.parse_args(argv[:split])
    upstream = argv[split + 1 :]
    if not upstream:
        parser.error("missing server command after --")
    tap = WireTap(args.tap, session_id=args.session_id, server_id=args.server_id)
    guard = ManifestGuard(ManifestLock.load(args.manifest_lock), args.server_id) if args.manifest_lock else None
    return anyio.run(lambda: run_stdio_relay(upstream, tap, guard=guard))


if __name__ == "__main__":
    raise SystemExit(main())
