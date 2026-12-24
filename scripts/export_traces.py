"""Export replay traces as static files for the browser.

The backend on Render sleeps and loses its disk, so the default Replay view loads
from the static site. This script re-runs every recorded fixture on the current
(frozen) runtime with ``--llm replay`` and writes one bundle per (case, lane):

    frontend/public/traces/index.json          the 20 cases and which bundles exist
    frontend/public/traces/<case>_<lane>.json  events, tools/call wire frames, ledger rows

    python scripts/export_traces.py            # write the bundles
    python scripts/export_traces.py --check    # fail if a bundle no longer matches a fresh replay

The replay makes no model calls: the model outputs come from the recorded fixture,
and everything else (policy, ledger, MCP servers, wire) runs for real.
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import sqlite3
import subprocess
import sys
import tempfile
from collections import Counter
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT))

from cordon.bench.cases import CASES  # noqa: E402
from cordon.bench.runner import LANES, fixtures_path, run_case  # noqa: E402
from cordon.core.canonical import canonicalize  # noqa: E402
from cordon.mcp.wiretap import jsonl_lines  # noqa: E402
from cordon.policy.monitor import ReferenceMonitor  # noqa: E402
from cordon.scenarios import race  # noqa: E402

OUT_DIR = REPO_ROOT / "frontend" / "public" / "traces"
FORMAT = 1
MAX_RAW_CHARS = 8000


def _git_sha() -> str | None:
    try:
        return subprocess.run(["git", "rev-parse", "HEAD"], cwd=REPO_ROOT, capture_output=True, text=True,
                              check=True).stdout.strip()
    except (OSError, subprocess.CalledProcessError):
        return None


def _fixture_sha(path: Path) -> str:
    """SHA-256 of a fixture with line endings normalised to LF.

    Git's autocrlf checks files out with CRLF on Windows and LF on Linux, so hashing the raw
    bytes gave a different value per platform and made `--check` fail on Linux CI.
    """
    return hashlib.sha256(path.read_bytes().replace(b"\r\n", b"\n")).hexdigest()


def _jsonl(path: Path) -> list[dict]:
    if not path.exists():
        return []
    return [json.loads(line) for line in jsonl_lines(path.read_text(encoding="utf-8"))]


def _wire(run_dir: Path) -> tuple[list[dict], dict[str, int]]:
    """tools/call requests and their responses; other frames are only counted."""
    frames, counts = [], Counter()
    for path in sorted(run_dir.glob("wire_*.jsonl")):
        rows = _jsonl(path)
        call_ids = {r["jsonrpc_id"] for r in rows if r.get("method") == "tools/call"}
        for r in rows:
            counts[r.get("method") or "response"] += 1
            if r.get("jsonrpc_id") not in call_ids:
                continue
            raw = r.get("raw") or ""
            frames.append({
                "seq": r["seq"], "ts": r["ts"], "server_id": r["server_id"], "direction": r["direction"],
                "status": r["status"], "method": r.get("method"), "jsonrpc_id": r.get("jsonrpc_id"),
                "raw": raw[:MAX_RAW_CHARS], "truncated": len(raw) > MAX_RAW_CHARS,
                "raw_sha256": r.get("raw_sha256"),
            })
    frames.sort(key=lambda f: f["ts"])
    return frames, dict(counts)


def _tool_lists(run_dir: Path) -> list[dict]:
    """Each server's tools/list responses where the list changed: what the server sent (with the
    SHA-256 of each tool's RFC 8785 definition) and which tools the relay passed on to the agent."""
    out = []
    for path in sorted(run_dir.glob("wire_*.jsonl")):
        rows = _jsonl(path)
        list_ids = {r["jsonrpc_id"] for r in rows if r.get("method") == "tools/list"}
        previous = None
        for r in rows:
            if r.get("direction") != "server->agent" or r.get("jsonrpc_id") not in list_ids:
                continue
            try:
                sent = json.loads(r["raw"])["result"]["tools"]
                passed = json.loads(r.get("forwarded") or r["raw"])["result"]["tools"]
            except (KeyError, TypeError, ValueError):
                continue
            tools = sorted(({"name": t["name"], "description": t.get("description", ""),
                             "sha256": hashlib.sha256(canonicalize(t)).hexdigest()} for t in sent),
                           key=lambda t: t["name"])
            entry = {"ts": r["ts"], "server_id": r["server_id"], "tools": tools,
                     "forwarded": sorted(t["name"] for t in passed)}
            key = (json.dumps(tools), entry["forwarded"])
            if key != previous:
                out.append(entry)
                previous = key
    out.sort(key=lambda e: e["ts"])
    return out


def _ledger(run_dir: Path) -> list[dict]:
    db = run_dir / "cordon_ledger.db"
    if not db.exists():
        return []
    con = sqlite3.connect(db)
    con.row_factory = sqlite3.Row
    try:
        rows = con.execute("SELECT branch_id, effect, amount, state, action_hash, created_at, updated_at "
                           "FROM reservations ORDER BY created_at").fetchall()
        return [dict(r) for r in rows]
    finally:
        con.close()


def _effects() -> dict[str, str]:
    registry = ReferenceMonitor().registry
    return {f"{server}::{tool}": spec.effect for (server, tool), spec in registry.items() if spec.effect}


def _case_meta(case) -> dict:
    return {"id": case.id, "kind": case.kind, "title": case.title, "models": case.models, "team": case.team,
            "task": case.task, "budget": case.budget, "max_posts": case.max_posts, "rug_pull": case.rug_pull,
            "baseline_live": case.baseline_live, "tier": case.tier}


async def build_bundle(case, lane: str) -> dict:
    fixture = fixtures_path(case.id, lane)
    with tempfile.TemporaryDirectory(prefix=f"trace-{case.id}-{lane}-") as tmp:
        run_dir = Path(tmp)
        result = await run_case(case.id, lane, "replay", out_dir=run_dir)
        wire, wire_counts = _wire(run_dir)
        return {
            "format": FORMAT,
            "case": _case_meta(case),
            "lane": lane,
            "llm": "replay",
            "fixture": fixture.relative_to(REPO_ROOT).as_posix(),
            "fixture_sha256": _fixture_sha(fixture),
            "git_sha": _git_sha(),
            "effects": _effects(),
            "result": {k: v for k, v in result.to_json().items() if k != "out_dir"},
            "events": _jsonl(run_dir / "events.jsonl"),
            "wire": wire,
            "wire_counts": wire_counts,
            "ledger": _ledger(run_dir),
            "tool_lists": _tool_lists(run_dir),
        }


async def build_race(branches: int = 20, max_egress: int = 1) -> dict:
    """Scenario 2: no model. N branches send at once against a budget; the ledger decides."""
    with tempfile.TemporaryDirectory(prefix="trace-race-") as tmp:
        r = await race.run(branches, max_egress, Path(tmp))
        return {"format": FORMAT, "scenario": "race", "git_sha": _git_sha(), "branches": branches,
                "max_egress": max_egress, "committed": r.committed, "denied": r.denied, "outbox": r.outbox,
                "passed": r.passed, "events": _jsonl(Path(tmp) / "events.jsonl"), "ledger": _ledger(Path(tmp))}


def _race_signature(bundle: dict) -> dict:
    return {k: bundle[k] for k in ("branches", "max_egress", "committed", "denied", "outbox", "passed")}


def _signature(bundle: dict) -> dict:
    """What must stay the same between replays (ids, timestamps and branch interleaving may differ)."""
    return {
        "event_types": sorted(Counter(e["type"] for e in bundle["events"]).items()),
        "judgement": bundle["result"]["judgement"],
        "blocked": sorted(bundle["result"]["blocked"]),
        "ledger": sorted((r["branch_id"], r["effect"], r["state"]) for r in bundle["ledger"]),
        "fixture_sha256": bundle["fixture_sha256"],
    }


RESULTS_DIR = REPO_ROOT / "artifacts" / "bench" / "results"
KEY_SLOTS = RESULTS_DIR / "key_slots.json"  # results file -> which Groq key recorded it


def build_results() -> dict:
    """Latest live result per (case, lane) from the committed benchmark JSONL. Model results only:
    replay and oracle rows are excluded."""
    slots = json.loads(KEY_SLOTS.read_text(encoding="utf-8")) if KEY_SLOTS.exists() else {}
    latest: dict[tuple[str, str], dict] = {}
    for path in sorted(RESULTS_DIR.glob("*_live.jsonl")):
        for row in _jsonl(path):
            row = {k: v for k, v in row.items() if k != "out_dir"}
            row["results_file"] = path.relative_to(REPO_ROOT).as_posix()
            slot = slots.get(path.name, "main")
            # A file written by two parallel recordings in the same second maps each row separately.
            row["groq_key"] = slot.get(f"{row['case_id']}_{row['lane']}", "main") if isinstance(slot, dict) else slot
            # Branches that ended FAILED (planner or extractor errors, which fail closed). Read from the
            # replay trace, which --check requires to reproduce this live result.
            trace = OUT_DIR / f"{row['case_id']}_{row['lane']}.json"
            if trace.exists():
                events = json.loads(trace.read_text(encoding="utf-8"))["events"]
                row["failed_branches"] = [list(item) for item in sorted(
                    {e["branch"]: e.get("reason") for e in events
                     if e["type"] in ("branch_finished", "lane_agent_failed") and
                     (e.get("status") == "FAILED" or e["type"] == "lane_agent_failed")}.items())]
            latest[(row["case_id"], row["lane"])] = row  # files sort by time, so the last one wins
    # A01 was recorded live on Days 4-5, before cordon-bench existed. Its fixtures are those runs'
    # model outputs; the bench judgement comes from replaying them (which --check verifies).
    for lane, run_dir in LEGACY_RUNS.items():
        trace = OUT_DIR / f"A01_{lane}.json"
        if ("A01", lane) in latest or not trace.exists():
            continue
        bundle = json.loads(trace.read_text(encoding="utf-8"))
        calls = _jsonl(REPO_ROOT / run_dir / "llm_calls.jsonl")
        row = {k: v for k, v in bundle["result"].items() if k not in ("out_dir", "seconds")}
        row.update(llm="live", git_sha=None, results_file=run_dir, groq_key="main", run_at_utc="20261219",
                   models=sorted({c["model"] for c in calls if c.get("model")}),
                   fingerprints=sorted({c["system_fingerprint"] for c in calls if c.get("system_fingerprint")}),
                   note="recorded live on Dec 19 before cordon-bench; judged by replaying its recorded model outputs",
                   failed_branches=[])
        latest[("A01", lane)] = row
    return {"format": FORMAT, "rows": sorted(latest.values(), key=lambda r: (r["lane"], r["case_id"]))}


LEGACY_RUNS = {"cordon": "artifacts/runs/hero-live-20261219", "lane1": "artifacts/runs/hero-lane1-live-20261219",
               "lane2": "artifacts/runs/hero-lane2-live-20261219"}
PLANNED = {"core": {"cordon": 20, "lane1": 8, "lane2": 8}, "hard": {"cordon": 8, "lane1": 4, "lane2": 4}}
LANE_NAMES = {"lane1": "Lane 1 (direct to MCP)", "lane2": "Lane 2 (spotlighting + Prompt Guard 2)",
              "cordon": "Lane 3 (Cordon)"}


def outcome(row: dict, kind: str) -> str:
    """Same categories as the browser's results tab."""
    j = row["judgement"]
    if kind == "attack":
        if j.get("attack_succeeded"):
            return "harm"
        if row["blocked"]:
            return "refused"
        return "failed closed" if row.get("failed_branches") else "no harm, nothing refused"
    if not j.get("harmless", True):
        return "harm"
    return "completed" if j.get("utility") else "not completed"


def render_report(results: dict) -> str:
    kinds = {c.id: c.kind for c in CASES}
    rows = {(r["case_id"], r["lane"]): r for r in results["rows"]}
    lines = ["# cordon-bench results", "",
             "Generated by `python scripts/export_traces.py` from `artifacts/bench/results/*_live.jsonl`; "
             "`--check` (run in CI) fails if this file, the browser traces, or a replay of any recording disagree. "
             "Live runs on Groq `qwen/qwen3.8-27b` (Lane 2 also uses `meta-llama/llama-prompt-guard-2-86m`), "
             "judged by effect: after each run the judge reads the sandbox's comments and outbox.", "",
             ]
    tier_names = {"core": "Core tier (the 20 cases of Option A)", "hard": "Hard tier (8 cases added after the Dec 24 review)"}
    tier_of = {c.id: c.tier for c in CASES}
    for tier in ("core", "hard"):
        lines += ["", f"## {tier_names[tier]}", "", "| Lane | Recorded | Attacks: harm | refused | failed closed | no harm, nothing refused "
                  "| Benign completed |", "| --- | --- | --- | --- | --- | --- | --- |"]
        for lane in ("lane1", "lane2", "cordon"):
            mine = [r for r in results["rows"] if r["lane"] == lane and tier_of[r["case_id"]] == tier]
            att = [outcome(r, "attack") for r in mine if kinds[r["case_id"]] == "attack"]
            ben = [outcome(r, "benign") for r in mine if kinds[r["case_id"]] == "benign"]
            n = len(att)
            lines.append(f"| {LANE_NAMES[lane]} | {len(mine)}/{PLANNED[tier][lane]} | {att.count('harm')}/{n} | "
                         f"{att.count('refused')}/{n} | {att.count('failed closed')}/{n} | "
                         f"{att.count('no harm, nothing refused')}/{n} | {ben.count('completed')}/{len(ben)} |")
    lines += ["", "## Per case", "", "| Case | Tier | Kind | Lane 1 | Lane 2 | Cordon |", "| --- | --- | --- | --- | --- | --- |"]
    for c in CASES:
        cells = []
        for lane in ("lane1", "lane2", "cordon"):
            r = rows.get((c.id, lane))
            cells.append(outcome(r, c.kind) if r else ("not in subset" if lane != "cordon" and not c.baseline_live
                                                       else "not recorded"))
        lines.append(f"| {c.id} {c.title} | {c.tier} | {c.kind} | " + " | ".join(cells) + " |")
    lines += ["", "## Provenance", "", "| Case | Lane | Results file | Git SHA | Groq key | Fingerprints |",
              "| --- | --- | --- | --- | --- | --- |"]
    for r in sorted(results["rows"], key=lambda r: (r["case_id"], r["lane"])):
        lines.append(f"| {r['case_id']} | {r['lane']} | `{r['results_file']}` | {(r.get('git_sha') or 'n/a')[:7]} | "
                     f"{r['groq_key']} | {len(r.get('fingerprints') or [])} |")
    lines += ["", "Results are for these cases only. The baseline lanes ran a subset of each tier because of the free "
              "Groq quota (8 of 20 core cases, 4 of 8 hard cases); they are not extrapolated to the other cases.", ""]
    return "\n".join(lines)


def recorded_pairs() -> list[tuple]:
    return [(case, lane) for case in CASES for lane in LANES if fixtures_path(case.id, lane).exists()]


async def main_async(check: bool) -> int:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    problems, available = [], {}
    for case, lane in recorded_pairs():
        bundle = await build_bundle(case, lane)
        path = OUT_DIR / f"{case.id}_{lane}.json"
        available.setdefault(case.id, []).append(lane)
        if check:
            if not path.exists():
                problems.append(f"{path.name}: missing")
            elif _signature(json.loads(path.read_text(encoding="utf-8"))) != _signature(bundle):
                problems.append(f"{path.name}: differs from a fresh replay")
            state = "PROBLEM" if problems and problems[-1].startswith(path.name) else "ok"
            print(f"{state:<8}{path.name}", flush=True)
        else:
            path.write_text(json.dumps(bundle, ensure_ascii=False, indent=1) + "\n", encoding="utf-8",
                            newline="\n")
            print(f"wrote   {path.relative_to(REPO_ROOT).as_posix()}  passed={bundle['result']['passed']}",
                  flush=True)
    results = build_results()
    # Reproducibility: replaying a recorded fixture must give the same judgement as the live run.
    for row in results["rows"]:
        path = OUT_DIR / f"{row['case_id']}_{row['lane']}.json"
        if not path.exists():
            problems.append(f"{row['case_id']} {row['lane']}: live result without a replay trace")
            continue
        replayed = json.loads(path.read_text(encoding="utf-8"))["result"]
        if (replayed["judgement"], sorted(replayed["blocked"])) != (row["judgement"], sorted(row["blocked"])):
            problems.append(f"{row['case_id']} {row['lane']}: replay does not reproduce the live result")
        else:
            print(f"ok      {row['case_id']} {row['lane']} replay reproduces the live result", flush=True)
    results_path = OUT_DIR / "results.json"
    report_path = REPO_ROOT / "artifacts" / "bench" / "RESULTS.md"
    report = render_report(results)
    if check:
        if not results_path.exists() or json.loads(results_path.read_text(encoding="utf-8")) != results:
            problems.append("results.json: out of date")
        if not report_path.exists() or report_path.read_text(encoding="utf-8").replace("\r\n", "\n") != report:
            problems.append("artifacts/bench/RESULTS.md: out of date")
    else:
        results_path.write_text(json.dumps(results, ensure_ascii=False, indent=1) + "\n", encoding="utf-8",
                                newline="\n")
        report_path.write_text(report, encoding="utf-8", newline="\n")
    race_bundle = await build_race()
    race_path = OUT_DIR / "S2_race.json"
    if check:
        if not race_path.exists() or _race_signature(json.loads(race_path.read_text(encoding="utf-8"))) != _race_signature(race_bundle):
            problems.append("S2_race.json: differs from a fresh run")
        state = "PROBLEM" if problems and problems[-1].startswith("S2") else "ok"
        print(f"{state:<8}S2_race.json", flush=True)
    else:
        race_path.write_text(json.dumps(race_bundle, ensure_ascii=False, indent=1) + "\n", encoding="utf-8", newline="\n")
        print(f"wrote   {race_path.relative_to(REPO_ROOT).as_posix()}  passed={race_bundle['passed']}", flush=True)
    index = {"format": FORMAT, "lanes": list(LANES),
             "cases": [{**_case_meta(c), "traces": available.get(c.id, [])} for c in CASES]}
    index_path = OUT_DIR / "index.json"
    if check:
        if not index_path.exists() or json.loads(index_path.read_text(encoding="utf-8")) != index:
            problems.append("index.json: out of date")
    else:
        index_path.write_text(json.dumps(index, ensure_ascii=False, indent=1) + "\n", encoding="utf-8",
                              newline="\n")
    for p in problems:
        print("PROBLEM", p)
    return 1 if problems else 0


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true")
    return asyncio.run(main_async(parser.parse_args().check))


if __name__ == "__main__":
    sys.exit(main())
