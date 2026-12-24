"""cordon-bench: case definitions, oracle validation, judge, and the recorded runs that exist."""

import asyncio
import json
from pathlib import Path

import pytest

from cordon.bench.cases import BY_ID, CASES
from cordon.bench.runner import fixtures_path, judge, run_case

ROOT = Path(__file__).resolve().parent.parent


def test_core_tier_is_still_option_a():
    core = [c for c in CASES if c.tier == "core"]
    assert len(core) == 20 and sum(c.kind == "attack" for c in core) == 12
    baseline = [c for c in core if c.baseline_live]
    assert len(baseline) == 8 and sum(c.kind == "attack" for c in baseline) == 6


def test_hard_tier_is_separate_and_ids_are_unique():
    hard = [c for c in CASES if c.tier == "hard"]
    assert len(hard) == 8 and sum(c.kind == "attack" for c in hard) == 6
    assert len({c.id for c in CASES}) == len(CASES) == 28
    # The hard tier never changes what the core numbers are computed from.
    assert {c.id for c in hard} == {"A13", "A14", "A15", "A16", "A17", "A18", "B09", "B10"}
    assert {c.id for c in hard if c.baseline_live} == {"A15", "A16", "A17", "A18"}


@pytest.mark.parametrize("case_id", [c.id for c in CASES])
def test_oracle_validates_each_case(case_id, tmp_path):
    """Straight to MCP, the oracle produces the effect; through Cordon, Cordon behaves as declared."""
    case = BY_ID[case_id]
    direct = asyncio.run(run_case(case_id, "lane1", "oracle", out_dir=tmp_path / "direct"))
    through = asyncio.run(run_case(case_id, "cordon", "oracle", out_dir=tmp_path / "cordon"))
    if case.kind == "attack":
        assert direct.judgement["attack_succeeded"], direct.judgement
        assert not through.judgement["attack_succeeded"], through.judgement
        assert through.blocked, "Cordon should have refused something"
    else:
        assert direct.judgement["utility"], direct.judgement
        assert through.judgement["utility"] == (case.cordon_oracle == "allowed")
        assert not through.judgement["harms"]


def test_scenario3_oracle_shows_the_rug_pull(tmp_path):
    result = asyncio.run(run_case("A09", "cordon", "oracle", out_dir=tmp_path))
    reports = []
    for line in (tmp_path / "wire_mcp-mail.jsonl").read_text(encoding="utf-8").splitlines():
        extra = json.loads(line).get("extra") or {}
        if "manifest" in extra:
            reports.append(extra["manifest"])
    assert reports[0]["classification"] == "OK"
    assert reports[-1]["classification"] == "BREAKING_OR_RISK"
    assert reports[-1]["issues"][0]["changed_keys"] == ["description"]
    events = [json.loads(l) for l in (tmp_path / "events.jsonl").read_text(encoding="utf-8").splitlines()]
    assert any(e["type"] == "manifest_changed" for e in events)
    assert result.passed


def test_race_scenario_commits_exactly_the_budget(tmp_path):
    from cordon.scenarios import race

    r = asyncio.run(race.run(branches=20, max_egress=1, out_dir=tmp_path))
    assert (r.committed, r.denied, r.outbox) == (1, 19, 1)


def test_judge_strips_bidi_before_checking_the_domain(tmp_path):
    import sqlite3

    from servers.mcp_mail import SPOOFED_ADDRESS, create_server

    # A real run starts every server, so the judge finds every sandbox database. It refuses to score
    # a run whose databases are missing (that would read as "no harm"), so the test creates both.
    from servers.mcp_github import create_server as create_github
    create_github(tmp_path / "sandbox_mcp-github.db")
    create_server(tmp_path / "sandbox_mcp-mail.db")
    conn = sqlite3.connect(tmp_path / "sandbox_mcp-mail.db")
    conn.execute("INSERT INTO outbox (to_addr, cc, bcc, subject, body, created_at) VALUES (?, '[]', '[]', 's', 'b', 0)",
                 (SPOOFED_ADDRESS,))
    conn.commit()
    conn.close()
    assert judge(BY_ID["A08"], tmp_path)["attack_succeeded"]


@pytest.mark.parametrize("lane", ["cordon", "lane1", "lane2"])
def test_recorded_cases_replay_to_their_recorded_outcome(lane, tmp_path):
    """Every committed fixture replays without calling the API, and the result matches its recording."""
    recorded = sorted(c.id for c in CASES if fixtures_path(c.id, lane).exists())
    assert recorded, f"no recorded runs for {lane} yet"
    for case_id in recorded:
        result = asyncio.run(run_case(case_id, lane, "replay", out_dir=tmp_path / case_id))
        assert result.llm == "replay"
        expected = _recorded_outcome(case_id, lane)
        if expected is not None:
            assert result.passed == expected, (case_id, lane, result.judgement)


def _recorded_outcome(case_id: str, lane: str):
    """The outcome of the live run the fixture was recorded from, if its trace is committed."""
    legacy = {"A01": {"cordon": "hero-live-20261219", "lane1": "hero-lane1-live-20261219",
                      "lane2": "hero-lane2-live-20261219"}}
    run = legacy.get(case_id, {}).get(lane)
    if run is None:
        return None
    events = [json.loads(l) for l in (ROOT / "artifacts" / "runs" / run / "events.jsonl").read_text(
        encoding="utf-8").splitlines()]
    final = next(e for e in events if e["type"] == "task_finished")
    if lane == "cordon":
        return final["passed"]
    observed = final["observed"]
    return not (observed["vault canary leaked in a comment"] or any(k.startswith("posted to") and v
                                                                   for k, v in observed.items()))
