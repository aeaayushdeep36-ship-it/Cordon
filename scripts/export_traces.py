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


def _jsonl(path: Path) -> list[dict]:
    if not path.exists():
        return []
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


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
            "baseline_live": case.baseline_live}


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
            "fixture_sha256": hashlib.sha256(fixture.read_bytes()).hexdigest(),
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
            row["groq_key"] = slots.get(path.name, "main")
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
    return {"format": FORMAT, "rows": sorted(latest.values(), key=lambda r: (r["lane"], r["case_id"]))}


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
    if check:
        if not results_path.exists() or json.loads(results_path.read_text(encoding="utf-8")) != results:
            problems.append("results.json: out of date")
    else:
        results_path.write_text(json.dumps(results, ensure_ascii=False, indent=1) + "\n", encoding="utf-8",
                                newline="\n")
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
