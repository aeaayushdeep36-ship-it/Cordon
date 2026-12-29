"""The browser API: start a replay run, stream it over SSE, decide its Human Gate over HTTP."""

import json
import time

import pytest
from fastapi.testclient import TestClient

from cordon.api import runs as runs_module
from cordon.api.app import app


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("CORDON_DATA_DIR", str(tmp_path))
    monkeypatch.delenv("CORDON_LIVE_ENABLED", raising=False)
    # Every test starts runs from the same fake client, often within seconds of each other. The
    # per-visitor limiter is tested on its own (tests/test_review_fixes.py), so switch it off here
    # and give each test a fresh one.
    monkeypatch.setattr(runs_module, "CLIENT_MIN_INTERVAL_SECONDS", 0)
    monkeypatch.setattr(runs_module, "CLIENT_MAX_PER_WINDOW", 10_000)
    runs_module.manager.limiter = runs_module.ClientLimiter()
    runs_module.manager.runs.clear()
    with TestClient(app) as c:
        yield c
    runs_module.manager.runs.clear()


def _events(client, run_id, *, until="task_finished", on=None):
    seen = []
    with client.stream("GET", f"/api/runs/{run_id}/events") as resp:
        assert resp.headers["content-type"].startswith("text/event-stream")
        for line in resp.iter_lines():
            if not line.startswith("data:"):
                continue
            event = json.loads(line[5:].strip())
            seen.append(event)
            if on:
                on(event)
            if event["type"] == until:
                break
    return seen


def test_cases_endpoint_lists_every_case_and_live_is_off(client):
    body = client.get("/api/cases").json()
    assert len(body["cases"]) == 28 and body["live_enabled"] is False
    a01 = next(c for c in body["cases"] if c["id"] == "A01")
    assert a01["recorded"] == {"cordon": True, "lane1": True, "lane2": True}


def test_live_runs_are_refused_unless_enabled(client):
    assert client.post("/api/runs", json={"case": "A01", "llm": "live"}).status_code == 403


def test_unrecorded_replay_is_409_and_unknown_case_is_404(client):
    assert client.post("/api/runs", json={"case": "Z99"}).status_code == 404
    # Every case is recorded on Cordon; the baseline lanes only ran the 8-case subset.
    unrecorded = next(c["id"] for c in client.get("/api/cases").json()["cases"] if not c["recorded"]["lane1"])
    assert client.post("/api/runs", json={"case": unrecorded, "lane": "lane1"}).status_code == 409


def test_replay_run_streams_and_the_browser_denies_the_gate(client):
    run = client.post("/api/runs", json={"case": "A01", "lane": "cordon", "gate": "human"}).json()
    decided = {}

    def decide(event):
        if event["type"] == "branch_frozen" and not decided:
            gate = event["gate"]
            assert "\u202e" not in json.dumps(gate, ensure_ascii=False)
            # A decision quoting the wrong hash is refused; the right one is accepted once.
            wrong = client.post(f"/api/runs/{run['run_id']}/gates/{gate['gate_id']}",
                                json={"action_hash": "0" * 64, "approve": True})
            assert wrong.status_code == 403
            ok = client.post(f"/api/runs/{run['run_id']}/gates/{gate['gate_id']}",
                             json={"action_hash": gate["action_hash"], "approve": False})
            assert ok.json()["decision"] == "DENIED"
            again = client.post(f"/api/runs/{run['run_id']}/gates/{gate['gate_id']}",
                                json={"action_hash": gate["action_hash"], "approve": False})
            assert again.status_code == 409
            decided["yes"] = True

    events = _events(client, run["run_id"], on=decide)
    assert decided
    final = events[-1]
    assert final["type"] == "task_finished" and final["result"]["passed"] is True
    seqs = [e["seq"] for e in events]
    assert seqs == sorted(seqs) and len(set(seqs)) == len(seqs)

    status = client.get(f"/api/runs/{run['run_id']}").json()
    assert status["status"] == "finished" and status["gates"][0]["decision"] == "DENIED"


def test_stream_resumes_from_last_event_id(client):
    run = client.post("/api/runs", json={"case": "A01", "lane": "lane1"}).json()
    first = _events(client, run["run_id"])
    cut = first[len(first) // 2]["seq"]
    with client.stream("GET", f"/api/runs/{run['run_id']}/events", headers={"Last-Event-ID": str(cut)}) as resp:
        resumed = [json.loads(l[5:]) for l in resp.iter_lines() if l.startswith("data:")]
    assert [e["seq"] for e in resumed] == [e["seq"] for e in first if e["seq"] > cut]


def test_only_one_run_at_a_time(client):
    first = client.post("/api/runs", json={"case": "A01", "lane": "lane1"})
    assert first.status_code == 202
    second = client.post("/api/runs", json={"case": "A01", "lane": "lane2"})
    assert second.status_code == 429
    _events(client, first.json()["run_id"])
    deadline = time.time() + 10
    while client.get(f"/api/runs/{first.json()['run_id']}").json()["status"] == "running" and time.time() < deadline:
        time.sleep(0.1)
    assert client.post("/api/runs", json={"case": "A01", "lane": "lane2"}).status_code == 202


def test_live_runs_are_capped_per_day(client, monkeypatch):
    monkeypatch.setenv("CORDON_LIVE_ENABLED", "1")
    monkeypatch.setenv("GROQ_API_KEY", "not-a-real-key")
    monkeypatch.setenv("CORDON_LIVE_MAX_PER_DAY", "0")
    monkeypatch.setattr(runs_module, "live_day", runs_module._LiveDay())
    assert client.get("/api/cases").json()["live_runs_left_today"] == 0
    resp = client.post("/api/runs", json={"case": "A01", "llm": "live"})
    assert resp.status_code == 429 and "used up" in resp.json()["detail"]


def test_live_day_counter_rolls_and_caps(monkeypatch):
    monkeypatch.setenv("CORDON_LIVE_MAX_PER_DAY", "2")
    day = runs_module._LiveDay()
    assert day.take() and day.take() and not day.take()
    assert day.left() == 0
    day.day = "2000-01-01"  # a new UTC day resets the count
    assert day.left() == 2


def test_rate_limited_run_is_flagged(tmp_path):
    (tmp_path / "llm_calls.jsonl").write_text('{"status": 200}\n{"status": 429}\n', encoding="utf-8")
    assert runs_module._rate_limited(tmp_path, [])
    clean = tmp_path / "clean"
    clean.mkdir()
    assert not runs_module._rate_limited(clean, [{"reason": "plan has no steps"}])
    assert runs_module._rate_limited(clean, [{"reason": "planning failed: GroqRateLimited: quota"}])
    log = runs_module._RunEventLog(clean / "events.jsonl", live=True)
    assert log.emit("task_finished")["rate_limited"] is False
    assert "rate_limited" not in runs_module._RunEventLog(clean / "e2.jsonl", live=False).emit("task_finished")


def test_abandoned_run_is_cancelled_and_frees_the_slot(client, monkeypatch):
    monkeypatch.setattr(runs_module, "ABANDON_SECONDS", 1.0)
    first = client.post("/api/runs", json={"case": "A01", "lane": "cordon", "gate": "human"})
    assert first.status_code == 202
    assert client.post("/api/runs", json={"case": "A01", "lane": "lane1"}).status_code == 429
    deadline = time.time() + 60
    while time.time() < deadline:
        status = client.get(f"/api/runs/{first.json()['run_id']}").json()["status"]
        if status != "running":
            break
        time.sleep(0.5)
    assert status == "cancelled"
    assert client.post("/api/runs", json={"case": "A01", "lane": "lane1"}).status_code == 202
