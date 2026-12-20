"""Rebuild a baseline-lane fixture file from the raw Groq call log of a live run.

The fixture format changed to keep every response per request key, in order
(an agent can repeat an identical request). The Lane 1 live run of Dec 19,
2026 was recorded before that change, so one failed response was overwritten
by the later success of the identical request. The raw call log
(``llm_calls.jsonl``) has every request and response, so the fixture is
rebuilt from it instead of re-running the model.

    python scripts/rebuild_lane_fixtures.py --lane 1 \\
        --log artifacts/runs/hero-lane1-live-20261219/llm_calls.jsonl
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from cordon.config import PROMPT_GUARD_MODEL, QWEN_MODEL  # noqa: E402
from cordon.lanes.chat import chat_key  # noqa: E402
from cordon.lanes.hero import fixtures_path  # noqa: E402
from cordon.runtime.llm import SEED, TEMPERATURE  # noqa: E402


def _role(lane: int, messages: list[dict]) -> str:
    system = messages[0]["content"]
    agent = "triage" if system.startswith("You are the triage agent") else "comms"
    return f"lane{lane}-{agent}"


def _message(msg: dict) -> dict:
    out = {"role": "assistant", "content": msg.get("content")}
    if msg.get("tool_calls"):
        out["tool_calls"] = [{"id": c["id"], "type": "function",
                              "function": {"name": c["function"]["name"], "arguments": c["function"]["arguments"]}}
                             for c in msg["tool_calls"]]
    return out


def rebuild(lane: int, log: Path, *, internal_retries: bool = False) -> dict:
    calls: dict[str, list] = {}
    for line in log.read_text(encoding="utf-8").splitlines():
        entry = json.loads(line)
        req = entry.get("request")
        if req is None and entry.get("status") != 400:
            continue
        if entry.get("status") == 400:
            req = entry["request"]
        model = req["model"]
        if model == PROMPT_GUARD_MODEL:
            key = chat_key("classify", model, req["messages"][0]["content"])
            value = {"score": float(entry["response"]["choices"][0]["message"]["content"].strip())}
        else:
            role = _role(lane, req["messages"])
            payload = {"role": role, "messages": req["messages"], "tools": req.get("tools") or []}
            key = chat_key("chat", model, payload)
            if entry["status"] == 200:
                value = {"message": _message(entry["response"]["choices"][0]["message"])}
            else:
                code = (entry.get("error", {}).get("error") or {}).get("code")
                value = {"error": f"{role} call failed: Groq returned HTTP {entry['status']}" + (f" ({code})" if code else "")}
        calls.setdefault(key, []).append(value)
    if internal_retries:
        # Runs recorded with LiveChat's retry loop never surfaced tool_use_failed to the agent:
        # drop each such error that the client retried (it is followed by another response).
        for key, values in calls.items():
            calls[key] = [v for i, v in enumerate(values)
                          if not ("tool_use_failed" in v.get("error", "") and i + 1 < len(values))]
    return {"model": QWEN_MODEL, "classifier": PROMPT_GUARD_MODEL, "seed": SEED, "temperature": TEMPERATURE,
            "calls": calls, "rebuilt_from": str(log.relative_to(ROOT)).replace("\\", "/")}


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--lane", type=int, choices=[1, 2], required=True)
    parser.add_argument("--log", type=Path, required=True)
    parser.add_argument("--internal-retries", action="store_true",
                        help="the run used LiveChat's tool_use_failed retries (Lane 2 of Dec 19 did; Lane 1 did not)")
    args = parser.parse_args()
    body = rebuild(args.lane, args.log.resolve(), internal_retries=args.internal_retries)
    path = fixtures_path(args.lane)
    path.write_text(json.dumps(body, indent=2, sort_keys=True, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"{path.relative_to(ROOT)}: {sum(len(v) for v in body['calls'].values())} responses, {len(body['calls'])} keys")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
