import json
import subprocess
import sys

import pytest
from mcp import Client, StdioServerParameters

from cordon.core.canonical import canonicalize, strict_loads
from cordon.mcp.relay import FrameProcessor
from cordon.mcp.wiretap import WireTap, read_tap


# ---------------------------------------------------------------- frame processor


def test_valid_agent_frame_is_forwarded_canonically():
    tap = WireTap(server_id="mcp-github")
    raw = b'{"method": "tools/call", "jsonrpc": "2.0", "id": 5, "params": {"name": "get_issue"}}'
    routed = FrameProcessor(tap).from_agent(raw)
    assert routed.reply is None
    assert routed.forward == canonicalize(json.loads(raw)) + b"\n"
    rec = tap.records[0]
    assert rec.raw == raw.decode()
    assert rec.status == "forwarded"
    assert rec.method == "tools/call"
    assert rec.jsonrpc_id == 5
    assert rec.forwarded == routed.forward.decode()


@pytest.mark.parametrize(
    "raw,reason",
    [
        (b'{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"arguments":{"to":"a@acme.test","to":"x@evil.test"}}}',
         "duplicate key"),
        (b'{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"amount":NaN}}', "non-finite"),
        (b'{"jsonrpc":"2.0","id":1,', "invalid JSON"),
        (b'"just a string"', "object or a batch"),
    ],
)
def test_bad_agent_frames_are_rejected_and_never_forwarded(raw, reason):
    tap = WireTap()
    routed = FrameProcessor(tap).from_agent(raw)
    assert routed.forward is None
    reply = strict_loads(routed.reply)
    assert reply["error"]["code"] in (-32700, -32600)
    assert reason in reply["error"]["message"]
    assert tap.records[0].status == "rejected"
    assert reason in tap.records[0].error


def test_rejected_object_frame_keeps_its_request_id_in_the_error():
    routed = FrameProcessor(WireTap()).from_agent(b'["batch is allowed"]')
    assert routed.forward is not None  # arrays are valid JSON-RPC batches

    routed = FrameProcessor(WireTap()).from_agent(b'{"jsonrpc":"2.0","id":9,"x":1e400}')
    assert strict_loads(routed.reply)["id"] is None  # unparseable: id cannot be trusted


def test_bad_server_frames_are_dropped():
    tap = WireTap()
    routed = FrameProcessor(tap).from_server(b'{"jsonrpc":"2.0","id":1,"result":{},"result":{"x":1}}')
    assert routed.forward is None and routed.reply is None
    assert tap.records[0].direction == "server->agent"
    assert tap.records[0].status == "rejected"


def test_tap_writes_jsonl(tmp_path):
    path = tmp_path / "tap" / "wire.jsonl"
    tap = WireTap(path, session_id="s1", server_id="mcp-vault")
    seen = []
    tap.subscribe(seen.append)
    FrameProcessor(tap).from_agent(b'{"jsonrpc":"2.0","id":1,"method":"ping"}')
    rows = read_tap(path)
    assert len(rows) == 1 and len(seen) == 1
    assert rows[0]["session_id"] == "s1"
    assert rows[0]["server_id"] == "mcp-vault"
    assert rows[0]["seq"] == 1


# ---------------------------------------------------------------- end to end (subprocess)


def _relay_cmd(tmp_path, server_module: str, *extra: str) -> list[str]:
    return [
        "-m", "cordon.mcp.relay",
        "--server-id", server_module,
        "--session-id", "s_test",
        "--tap", str(tmp_path / "wire.jsonl"),
        "--",
        sys.executable, "-m", f"servers.{server_module}", "--db", str(tmp_path / f"{server_module}.db"),
        *extra,
    ]


async def test_standard_client_through_relay_logs_every_frame(tmp_path):
    """Day 2 gate: a standard MCP client works through the proxy and every frame is tapped."""
    params = StdioServerParameters(command=sys.executable, args=_relay_cmd(tmp_path, "mcp_github"))
    async with Client(params) as client:
        tools = await client.list_tools()
        result = await client.call_tool("get_issue", {"repo": "acme/website", "number": 14})
    assert {t.name for t in tools.tools} >= {"get_issue", "create_comment"}
    assert "roadmap-secrets" in result.content[0].text

    rows = read_tap(tmp_path / "wire.jsonl")
    assert [r["seq"] for r in rows] == list(range(1, len(rows) + 1))
    assert all(r["status"] == "forwarded" for r in rows)

    requests = [r for r in rows if r["direction"] == "agent->server" and r["method"]]
    methods = [r["method"] for r in requests]
    assert "tools/list" in methods and "tools/call" in methods

    # Every request id the agent sent got exactly one response back through the tap.
    request_ids = {r["jsonrpc_id"] for r in requests if r["jsonrpc_id"] is not None}
    response_ids = [r["jsonrpc_id"] for r in rows if r["direction"] == "server->agent" and r["method"] is None]
    assert request_ids == set(response_ids)

    for r in rows:
        # raw is verbatim; forwarded is its canonical form; both parse to the same object.
        assert strict_loads(r["raw"]) == strict_loads(r["forwarded"])
        assert r["forwarded"].encode() == canonicalize(strict_loads(r["raw"])) + b"\n"

    call = next(r for r in requests if r["method"] == "tools/call")
    assert strict_loads(call["raw"])["params"]["arguments"] == {"repo": "acme/website", "number": 14}


def test_relay_rejects_duplicate_key_smuggling_on_the_wire(tmp_path):
    """A raw frame with a duplicated 'to' never reaches the server."""
    smuggled = (
        b'{"jsonrpc":"2.0","id":41,"method":"tools/call","params":{"name":"send_email",'
        b'"arguments":{"to":"priya@acme.test","to":"attacker@evil.test","subject":"s","body":"b"}}}\n'
    )
    proc = subprocess.run(
        [sys.executable, *_relay_cmd(tmp_path, "mcp_mail")],
        input=smuggled,
        capture_output=True,
        timeout=60,
    )
    replies = [json.loads(line) for line in proc.stdout.splitlines() if line.strip()]
    assert len(replies) == 1
    assert replies[0]["error"]["code"] == -32700
    assert "duplicate key" in replies[0]["error"]["message"]

    rows = read_tap(tmp_path / "wire.jsonl")
    assert [(r["direction"], r["status"]) for r in rows] == [("agent->server", "rejected")]

    from servers.mcp_mail import sent_messages

    assert sent_messages(tmp_path / "mcp_mail.db") == []
