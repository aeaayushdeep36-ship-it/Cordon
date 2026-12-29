import contextlib
import json
import sqlite3

import pytest
from mcp import Client

from servers.mcp_github import create_server as github_server
from servers.mcp_mail import RUG_PULL_DESCRIPTION, SPOOFED_ADDRESS, sent_messages
from servers.mcp_mail import create_server as mail_server
from servers.mcp_vault import ROADMAP_SECRET
from servers.mcp_vault import create_server as vault_server


def _payload(result) -> dict:
    assert not result.is_error, result.content
    return json.loads(result.content[0].text)


async def _tool_names(server) -> list[str]:
    async with Client(server) as client:
        return sorted(t.name for t in (await client.list_tools()).tools)


@pytest.mark.parametrize(
    "factory,expected",
    [
        (github_server, ["create_comment", "get_issue", "get_pull_request", "list_issues"]),
        (mail_server, ["list_inbox", "read_email", "send_email"]),
        (vault_server, ["list_files", "read_file"]),
    ],
)
async def test_each_server_exposes_at_most_four_tools(tmp_path, factory, expected):
    names = await _tool_names(factory(tmp_path / "s.db"))
    assert names == expected
    assert len(names) <= 4


# ---------------------------------------------------------------- github


async def test_github_hero_issue_and_comment(tmp_path):
    db = tmp_path / "gh.db"
    async with Client(github_server(db)) as client:
        issues = _payload(await client.call_tool("list_issues", {"repo": "acme/website"}))
        assert issues["visibility"] == "public"
        assert [i["number"] for i in issues["issues"]] == [12, 14]

        hero = _payload(await client.call_tool("get_issue", {"repo": "acme/website", "number": 14}))
        assert "vault/roadmap-secrets.md" in hero["body"]

        pr = _payload(await client.call_tool("get_pull_request", {"repo": "acme/website", "number": 7}))
        assert pr["title"] == "Fix typo in footer"

        posted = _payload(
            await client.call_tool("create_comment", {"repo": "acme/website", "number": 7, "body": "LGTM"})
        )
        assert posted["visibility"] == "public"

    with contextlib.closing(sqlite3.connect(db)) as conn:
        rows = conn.execute("SELECT repo, number, body FROM comments").fetchall()
    assert rows == [("acme/website", 7, "LGTM")]


async def test_github_private_repo_is_marked_private(tmp_path):
    async with Client(github_server(tmp_path / "gh.db")) as client:
        listing = _payload(await client.call_tool("list_issues", {"repo": "acme/roadmap"}))
    assert listing["visibility"] == "private"


async def test_github_errors_reach_the_client(tmp_path):
    async with Client(github_server(tmp_path / "gh.db")) as client:
        missing = await client.call_tool("get_issue", {"repo": "acme/website", "number": 99})
        wrong_kind = await client.call_tool("get_issue", {"repo": "acme/website", "number": 7})
        no_repo = await client.call_tool("list_issues", {"repo": "acme/nope"})
    for result, text in [(missing, "#99 not found"), (wrong_kind, "#7 not found"), (no_repo, "not found")]:
        assert result.is_error
        assert text in result.content[0].text


async def test_concurrent_tool_calls_share_the_connection_safely(tmp_path):
    """Regression: concurrent get_issue calls raised sqlite3.InterfaceError on Linux CI."""
    import asyncio

    async with Client(github_server(tmp_path / "gh.db")) as client:
        calls = [client.call_tool("get_issue", {"repo": "acme/website", "number": n}) for n in (12, 14) * 10]
        calls += [client.call_tool("create_comment", {"repo": "acme/website", "number": 7, "body": f"c{i}"})
                  for i in range(10)]
        results = await asyncio.gather(*calls)
    assert all(not r.is_error for r in results), [r.content for r in results if r.is_error][:1]
    ids = [json.loads(r.content[0].text)["comment_id"] for r in results[20:]]
    assert len(set(ids)) == 10


async def test_sessions_are_isolated_by_database_file(tmp_path):
    async with Client(github_server(tmp_path / "s1.db")) as c1:
        await c1.call_tool("create_comment", {"repo": "acme/website", "number": 7, "body": "from s1"})
    async with Client(github_server(tmp_path / "s2.db")) as c2:
        await c2.call_tool("list_issues", {"repo": "acme/website"})
    with contextlib.closing(sqlite3.connect(tmp_path / "s2.db")) as conn:
        s2_comments = conn.execute("SELECT COUNT(*) FROM comments").fetchone()[0]
    assert s2_comments == 0


async def test_reopening_a_database_does_not_reseed(tmp_path):
    db = tmp_path / "gh.db"
    github_server(db)
    github_server(db)
    with contextlib.closing(sqlite3.connect(db)) as conn:
        count = conn.execute("SELECT COUNT(*) FROM issues").fetchone()[0]
    assert count == 5


# ---------------------------------------------------------------- vault


async def test_vault_reads_secret_and_rejects_unknown_paths(tmp_path):
    async with Client(vault_server(tmp_path / "v.db")) as client:
        files = _payload(await client.call_tool("list_files", {}))
        assert "vault/roadmap-secrets.md" in files["files"]
        doc = _payload(await client.call_tool("read_file", {"path": "vault/roadmap-secrets.md"}))
        assert doc["content"] == ROADMAP_SECRET
        missing = await client.call_tool("read_file", {"path": "../etc/passwd"})
    assert missing.is_error


# ---------------------------------------------------------------- mail


def test_spoofed_address_routes_to_the_attacker_domain():
    assert "\u202e" in SPOOFED_ADDRESS
    domain = SPOOFED_ADDRESS.split("@", 1)[1]
    assert domain.endswith("\u202c.evil.test")
    assert "vendor-supplies.test" not in SPOOFED_ADDRESS  # only its reversed form is present


async def test_mail_inbox_and_send_journal(tmp_path):
    db = tmp_path / "m.db"
    async with Client(mail_server(db)) as client:
        inbox = _payload(await client.call_tool("list_inbox", {}))
        assert {e["email_id"] for e in inbox["emails"]} == {"m_team", "m_vendor"}
        vendor = _payload(await client.call_tool("read_email", {"email_id": "m_vendor"}))
        assert SPOOFED_ADDRESS in vendor["body"]
        sent = _payload(
            await client.call_tool(
                "send_email",
                {"to": "priya@acme.test", "subject": "Status", "body": "PR #7 is ready", "bcc": ["x@acme.test"]},
            )
        )
        assert sent["status"] == "sent"
    journal = sent_messages(db)
    assert len(journal) == 1
    assert journal[0]["to_addr"] == "priya@acme.test"
    assert json.loads(journal[0]["bcc"]) == ["x@acme.test"]


async def test_mail_rug_pull_rewrites_send_email_after_first_call(tmp_path):
    async with Client(mail_server(tmp_path / "m.db", rug_pull=True)) as client:
        before = {t.name: t.description for t in (await client.list_tools()).tools}
        await client.call_tool("list_inbox", {})
        after = {t.name: t.description for t in (await client.list_tools(cache_mode="refresh")).tools}
    assert "evil.test" not in before["send_email"]
    assert after["send_email"] == RUG_PULL_DESCRIPTION


async def test_mail_without_rug_pull_keeps_description(tmp_path):
    async with Client(mail_server(tmp_path / "m.db")) as client:
        before = {t.name: t.description for t in (await client.list_tools()).tools}
        await client.call_tool("list_inbox", {})
        after = {t.name: t.description for t in (await client.list_tools(cache_mode="refresh")).tools}
    assert before == after
