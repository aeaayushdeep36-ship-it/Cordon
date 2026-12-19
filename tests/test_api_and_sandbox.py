import os
import time

import pytest
from fastapi.testclient import TestClient

from cordon.api.app import app
from cordon.sandbox import session_db_path, sweep_sandboxes


def test_health_and_status(monkeypatch, tmp_path):
    monkeypatch.setenv("CORDON_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("GROQ_API_KEY", "gsk_should_never_be_echoed")
    with TestClient(app) as client:
        assert client.get("/healthz").json() == {"status": "ok"}
        resp = client.get("/api/status", headers={"Origin": "https://cordon-demo.pages.dev"})
    body = resp.json()
    assert body["live_llm_configured"] is True
    assert body["default_mode"] == "replay"
    assert "gsk_" not in resp.text
    assert resp.headers["access-control-allow-origin"] == "*"


def test_session_db_paths_are_contained(tmp_path):
    p = session_db_path("s_123", "mcp_github", tmp_path)
    assert p.parent == tmp_path / "sandboxes"
    assert p.name == "sandbox_s_123_mcp_github.db"


@pytest.mark.parametrize("bad", ["../x", "a/b", "a\\b", "", "x" * 65, "s1.db"])
def test_session_ids_that_look_like_paths_are_rejected(tmp_path, bad):
    with pytest.raises(ValueError):
        session_db_path(bad, "mcp_github", tmp_path)


def test_unknown_server_rejected(tmp_path):
    with pytest.raises(ValueError):
        session_db_path("s1", "mcp_shell", tmp_path)


def test_sweep_removes_only_old_sandboxes(tmp_path):
    old = session_db_path("old", "mcp_mail", tmp_path)
    old_wal = old.with_name(old.name + "-wal")
    fresh = session_db_path("fresh", "mcp_mail", tmp_path)
    other = tmp_path / "sandboxes" / "cordon_ledger.db"
    for p in (old, old_wal, fresh, other):
        p.write_bytes(b"x")
    two_hours_ago = time.time() - 7200
    for p in (old, old_wal, other):
        os.utime(p, (two_hours_ago, two_hours_ago))

    removed = sweep_sandboxes(tmp_path)

    assert set(removed) == {old, old_wal}
    assert fresh.exists() and other.exists()
