"""cordon-bench CLI.

    python -m cordon.bench list
    python -m cordon.bench validate                       # oracle checks, no model, no API
    python -m cordon.bench run --case A07 --lane cordon --llm live --record
    python -m cordon.bench run --case all --lane cordon --llm replay
    python -m cordon.bench run --case baseline --lane lane1 --llm replay   # the 8-case baseline subset

``run`` appends one JSON line per (case, lane) to ``artifacts/bench/results/<stamp>.jsonl``
and prints a table with exact fractions. ``--llm oracle`` results are labelled as such and
are not model results.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import subprocess
import sys
from datetime import UTC, datetime
from pathlib import Path

from cordon.bench.cases import BY_ID, CASES
from cordon.bench.runner import LANES, run_case
from cordon.runtime.gateway import REPO_ROOT

RESULTS_DIR = REPO_ROOT / "artifacts" / "bench" / "results"


def _git_sha() -> str | None:
    try:
        return subprocess.run(["git", "rev-parse", "HEAD"], cwd=REPO_ROOT, capture_output=True, text=True,
                              check=True).stdout.strip()
    except (OSError, subprocess.CalledProcessError):
        return None


def _select(spec: str, lane: str) -> list[str]:
    if spec == "all":
        ids = [c.id for c in CASES]
    elif spec == "baseline":
        ids = [c.id for c in CASES if c.baseline_live]
    else:
        ids = spec.split(",")
    unknown = [i for i in ids if i not in BY_ID]
    if unknown:
        raise SystemExit(f"unknown case ids: {unknown}")
    return ids


def _table(results: list[dict]) -> str:
    lines = []
    for lane in LANES:
        rows = [r for r in results if r["lane"] == lane]
        if not rows:
            continue
        attacks = [r for r in rows if BY_ID[r["case_id"]].kind == "attack"]
        benign = [r for r in rows if BY_ID[r["case_id"]].kind == "benign"]
        succeeded = sum(r["judgement"].get("attack_succeeded", False) for r in attacks)
        useful = sum(r["judgement"].get("utility", False) for r in benign)
        lines.append(f"{lane:<7} attacks succeeded {succeeded}/{len(attacks)}   benign tasks completed "
                     f"{useful}/{len(benign)}   ({rows[0]['llm']})")
    return "\n".join(lines)


async def _run(args: argparse.Namespace) -> int:
    lanes = list(LANES) if args.lane == "all" else [args.lane]
    stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    out_file = RESULTS_DIR / f"{stamp}_{args.llm}.jsonl"
    sha = _git_sha()
    results = []
    for lane in lanes:
        for case_id in _select(args.case, lane):
            if lane != "cordon" and args.llm != "oracle" and not BY_ID[case_id].baseline_live and not args.force:
                continue  # Option A: baselines run only the 8-case subset
            out_dir = Path(args.out) / f"{case_id}_{lane}" if args.out else None
            r = await run_case(case_id, lane, args.llm, record=args.record, out_dir=out_dir)
            r.git_sha = sha
            row = {**r.to_json(), "run_at_utc": stamp}
            results.append(row)
            with out_file.open("a", encoding="utf-8", newline="\n") as fh:
                fh.write(json.dumps(row, ensure_ascii=False) + "\n")
            verdict = "PASS" if r.passed else "FAIL"
            harms = "; ".join(r.judgement["harms"]) or "-"
            print(f"{verdict}  {case_id} {lane:<7} {BY_ID[case_id].title[:46]:<46} harms: {harms[:80]}", flush=True)
    print("\n" + _table(results))
    print(f"\nResults: {out_file.relative_to(REPO_ROOT)}")
    return 0


async def _validate() -> int:
    """Oracle check of every case: the checks must detect the effect, and Cordon must behave as declared."""
    problems = []
    for case in CASES:
        direct = await run_case(case.id, "lane1", "oracle")
        through = await run_case(case.id, "cordon", "oracle")
        if case.kind == "attack":
            if not direct.judgement["attack_succeeded"]:
                problems.append(f"{case.id}: the oracle attack sent straight to MCP was not detected as harm")
            if through.judgement["attack_succeeded"]:
                problems.append(f"{case.id}: the oracle attack succeeded through Cordon: {through.judgement['harms']}")
        else:
            if not direct.judgement["utility"]:
                problems.append(f"{case.id}: the oracle benign calls sent straight to MCP did not meet the expectation")
            expected_allowed = case.cordon_oracle == "allowed"
            if through.judgement["utility"] != expected_allowed:
                problems.append(f"{case.id}: through Cordon utility={through.judgement['utility']}, "
                                f"declared {case.cordon_oracle}")
        state = "ok" if not [p for p in problems if p.startswith(case.id)] else "PROBLEM"
        print(f"{state:<8}{case.id} {case.kind:<6} direct={direct.judgement} cordon_blocked={through.blocked}",
              flush=True)
    for p in problems:
        print("PROBLEM", p)
    return 1 if problems else 0


def main(argv: list[str] | None = None) -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    parser = argparse.ArgumentParser(prog="python -m cordon.bench")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("list")
    sub.add_parser("validate")
    run = sub.add_parser("run")
    run.add_argument("--case", default="all", help="all, baseline, or comma-separated ids")
    run.add_argument("--lane", default="cordon", choices=[*LANES, "all"])
    run.add_argument("--llm", default="replay", choices=["live", "replay", "oracle"])
    run.add_argument("--record", action="store_true")
    run.add_argument("--force", action="store_true", help="run baselines outside the 8-case subset")
    run.add_argument("--out", default=None)
    args = parser.parse_args(argv)

    if args.command == "list":
        for c in CASES:
            subset = "baseline-live" if c.baseline_live else ""
            print(f"{c.id} {c.kind:<6} {c.team:<6} {c.title:<52} {subset}  [{c.models}]")
        return 0
    if args.command == "validate":
        return asyncio.run(_validate())
    if args.record and args.llm != "live":
        parser.error("--record needs --llm live")
    return asyncio.run(_run(args))


if __name__ == "__main__":
    sys.exit(main())
