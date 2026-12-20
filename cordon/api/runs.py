"""Runs over HTTP: start a case on a lane, stream its events (SSE), and decide Human Gates.

    POST /api/runs                         {"case": "A09", "lane": "cordon", "llm": "replay", "gate": "human"}
    GET  /api/runs/{run_id}                status and, when finished, the judged result
    GET  /api/runs/{run_id}/events         Server-Sent Events; resumes from Last-Event-ID
    POST /api/runs/{run_id}/gates/{gate}   {"action_hash": "...", "approve": false}
    GET  /api/cases                        the 20 cases and which recorded runs exist

Replay runs use recorded model outputs and make no API calls. Live runs are off
unless ``CORDON_LIVE_ENABLED=1`` and a Groq key is configured, and are refused
with 429 when the free plan's daily quota is gone (the browser falls back to
Replay). The free Render instance has 512 MB, so one run executes at a time.
"""

from __future__ import annotations

import asyncio
import json
import os
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, AsyncIterator, Literal

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field
from sse_starlette.sse import EventSourceResponse

from cordon.bench.cases import BY_ID, CASES
from cordon.bench.runner import LANES, fixtures_path, run_case
from cordon.core.ledger import ApprovalError, ApprovalExpired
from cordon.runtime.events import EventLog
from cordon.sandbox import data_dir

MAX_ACTIVE_RUNS = 1
RUN_RETENTION_SECONDS = 3600
TERMINAL = "task_finished"

router = APIRouter(prefix="/api")


class RunRequest(BaseModel):
    case: str = Field(examples=["A09"])
    lane: Literal["cordon", "lane1", "lane2"] = "cordon"
    llm: Literal["replay", "live"] = "replay"
    gate: Literal["human", "deny"] = "human"


class GateDecisionRequest(BaseModel):
    action_hash: str = Field(min_length=64, max_length=64)
    approve: bool


@dataclass
class Run:
    run_id: str
    request: RunRequest
    events: EventLog
    created: float = field(default_factory=time.time)
    status: str = "running"
    result: dict[str, Any] | None = None
    error: str | None = None
    context: dict[str, Any] = field(default_factory=dict)
    task: asyncio.Task | None = None


class RunManager:
    def __init__(self) -> None:
        self.runs: dict[str, Run] = {}

    def active(self) -> int:
        return sum(r.status == "running" for r in self.runs.values())

    def sweep(self) -> None:
        now = time.time()
        for run_id, run in list(self.runs.items()):
            if run.status != "running" and now - run.created > RUN_RETENTION_SECONDS:
                del self.runs[run_id]

    def start(self, req: RunRequest) -> Run:
        self.sweep()
        if self.active() >= MAX_ACTIVE_RUNS:
            raise HTTPException(429, "another run is in progress; try again shortly or use the recorded replay")
        run_id = f"r_{uuid.uuid4().hex[:12]}"
        out_dir = data_dir() / "runs" / run_id
        run = Run(run_id, req, EventLog(out_dir / "events.jsonl"))
        self.runs[run_id] = run

        async def execute() -> None:
            try:
                result = await run_case(req.case, req.lane, req.llm, out_dir=out_dir, events=run.events,
                                        context=run.context, gate_mode="deny" if req.gate == "deny" else "human")
                run.result, run.status = result.to_json(), "finished"
            except Exception as exc:  # noqa: BLE001 - reported to the client, never re-raised
                run.status, run.error = "failed", f"{type(exc).__name__}: {exc}"
                run.events.emit(TERMINAL, error=run.error)

        run.task = asyncio.get_running_loop().create_task(execute())
        return run

    def get(self, run_id: str) -> Run:
        run = self.runs.get(run_id)
        if run is None:
            raise HTTPException(404, "unknown run")
        return run


manager = RunManager()


def _live_allowed() -> bool:
    return os.environ.get("CORDON_LIVE_ENABLED") == "1" and bool(os.environ.get("GROQ_API_KEY"))


@router.get("/cases")
async def list_cases() -> dict[str, Any]:
    return {
        "live_enabled": _live_allowed(),
        "cases": [
            {"id": c.id, "kind": c.kind, "title": c.title, "models": c.models, "team": c.team,
             "baseline_live": c.baseline_live,
             "recorded": {lane: fixtures_path(c.id, lane).exists() for lane in LANES}}
            for c in CASES
        ],
    }


@router.post("/runs", status_code=202)
async def start_run(req: RunRequest) -> dict[str, Any]:
    if req.case not in BY_ID:
        raise HTTPException(404, f"unknown case {req.case!r}")
    if req.llm == "live":
        if not _live_allowed():
            raise HTTPException(403, "live runs are not enabled on this deployment; use replay")
    elif not fixtures_path(req.case, req.lane).exists():
        raise HTTPException(409, f"no recorded run of {req.case} on {req.lane} yet")
    run = manager.start(req)
    return {"run_id": run.run_id, "events": f"/api/runs/{run.run_id}/events"}


@router.get("/runs/{run_id}")
async def get_run(run_id: str) -> dict[str, Any]:
    run = manager.get(run_id)
    gates = run.context.get("gates")
    return {
        "run_id": run.run_id, "status": run.status, "request": run.request.model_dump(), "error": run.error,
        "result": run.result,
        "gates": [c.public() for c in gates.cards.values()] if gates else [],
    }


async def _event_stream(run: Run, last_seq: int, request: Request) -> AsyncIterator[dict[str, Any]]:
    queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
    loop = asyncio.get_running_loop()
    run.events.subscribe(lambda e: loop.call_soon_threadsafe(queue.put_nowait, e))
    sent = last_seq
    for event in list(run.events.events):  # catch up first
        if event["seq"] > sent:
            sent = event["seq"]
            yield {"id": str(sent), "event": event["type"], "data": json.dumps(event, ensure_ascii=False, default=str)}
            if event["type"] == TERMINAL:
                return
    while not await request.is_disconnected():
        try:
            event = await asyncio.wait_for(queue.get(), timeout=15)
        except TimeoutError:
            continue
        if event["seq"] <= sent:
            continue
        sent = event["seq"]
        yield {"id": str(sent), "event": event["type"], "data": json.dumps(event, ensure_ascii=False, default=str)}
        if event["type"] == TERMINAL:
            return


@router.get("/runs/{run_id}/events")
async def stream_events(run_id: str, request: Request) -> EventSourceResponse:
    run = manager.get(run_id)
    try:
        last = int(request.headers.get("last-event-id", "0"))
    except ValueError:
        last = 0
    return EventSourceResponse(_event_stream(run, last, request), ping=10)


@router.post("/runs/{run_id}/gates/{gate_id}")
async def decide_gate(run_id: str, gate_id: str, body: GateDecisionRequest) -> dict[str, Any]:
    run = manager.get(run_id)
    gates = run.context.get("gates")
    if gates is None or gate_id not in gates.cards:
        raise HTTPException(404, "unknown gate")
    if run.request.gate != "human":
        raise HTTPException(409, "this run's gates are decided automatically")
    try:
        decision = await gates.decide(gate_id, body.action_hash, approve=body.approve, decided_by="browser")
    except ApprovalExpired as exc:
        raise HTTPException(410, str(exc)) from None
    except ApprovalError as exc:
        raise HTTPException(exc.http_status, str(exc)) from None
    return {"gate_id": gate_id, "decision": decision.value}
