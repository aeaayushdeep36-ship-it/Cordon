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
ABANDON_SECONDS = 20
# Live runs share the deployment's free Groq quota (about 100 requests a day, 5-10 per run),
# so the backend caps them per UTC day. Override with CORDON_LIVE_MAX_PER_DAY.
DEFAULT_LIVE_RUNS_PER_DAY = 8
RATE_LIMIT_MARKERS = ("GroqRateLimited", "DailyQuotaExhausted", "429")


def _live_runs_per_day() -> int:
    try:
        return max(0, int(os.environ.get("CORDON_LIVE_MAX_PER_DAY", DEFAULT_LIVE_RUNS_PER_DAY)))
    except ValueError:
        return DEFAULT_LIVE_RUNS_PER_DAY


class _LiveDay:
    """Live runs started today (UTC). In memory: a restart resets it, and Groq's own 429 still applies."""

    def __init__(self) -> None:
        self.day, self.count = "", 0

    def _roll(self) -> None:
        today = time.strftime("%Y-%m-%d", time.gmtime())
        if today != self.day:
            self.day, self.count = today, 0

    def left(self) -> int:
        self._roll()
        return max(0, _live_runs_per_day() - self.count)

    def take(self) -> bool:
        if self.left() == 0:
            return False
        self.count += 1
        return True


live_day = _LiveDay()


def _rate_limited(out_dir: Path, events: list[dict[str, Any]]) -> bool:
    """True if Groq refused a request for quota during the run (the run then fails closed)."""
    log = out_dir / "llm_calls.jsonl"
    if log.exists():
        for line in log.read_text(encoding="utf-8").splitlines():
            if '"status": 429' in line:
                return True
    reasons = " ".join(str(e.get("reason") or e.get("error") or "") for e in events)
    return any(m in reasons for m in RATE_LIMIT_MARKERS[:2])


class _RunEventLog(EventLog):
    """Marks the terminal event of a live run that hit Groq's quota, so the browser can fall back."""

    def __init__(self, path: Path, live: bool) -> None:
        super().__init__(path)
        self._live = live

    def emit(self, type_: str, **fields: Any) -> dict[str, Any]:
        if type_ == TERMINAL and self._live and self.path is not None:
            fields["rate_limited"] = _rate_limited(self.path.parent, self.events)
        return super().emit(type_, **fields)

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
    watchers: int = 0  # open SSE streams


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
        run = Run(run_id, req, _RunEventLog(out_dir / "events.jsonl", live=req.llm == "live"))
        self.runs[run_id] = run

        async def execute() -> None:
            try:
                result = await run_case(req.case, req.lane, req.llm, out_dir=out_dir, events=run.events,
                                        context=run.context, gate_mode="deny" if req.gate == "deny" else "human")
                run.result, run.status = result.to_json(), "finished"
            except asyncio.CancelledError:
                # Abandoned (no viewer for ABANDON_SECONDS): free the slot. Pending effects stay
                # RESERVED with a lease in the run's own ledger, which is discarded with the run.
                run.status, run.error = "cancelled", "cancelled: nobody was watching this run"
                run.events.emit(TERMINAL, error=run.error)
            except Exception as exc:  # noqa: BLE001 - reported to the client, never re-raised
                run.status, run.error = "failed", f"{type(exc).__name__}: {exc}"
                run.events.emit(TERMINAL, error=run.error)

        run.task = asyncio.get_running_loop().create_task(execute())
        asyncio.get_running_loop().create_task(_cancel_if_abandoned(run))  # nobody ever connects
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
        "live_runs_left_today": live_day.left() if _live_allowed() else 0,
        "cases": [
            {"id": c.id, "kind": c.kind, "title": c.title, "models": c.models, "team": c.team,
             "baseline_live": c.baseline_live, "tier": c.tier,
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
        # Only count runs that will actually start (start() refuses with 429 while one is running).
        if manager.active() < MAX_ACTIVE_RUNS and not live_day.take():
            raise HTTPException(429, "today's live runs on the free Groq quota are used up; showing the recording")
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


async def _cancel_if_abandoned(run: Run) -> None:
    """A run nobody watches (tab closed) would hold the single run slot until its gate expires."""
    await asyncio.sleep(ABANDON_SECONDS)  # long enough for EventSource to reconnect with Last-Event-ID
    if run.watchers == 0 and run.status == "running" and run.task is not None:
        run.task.cancel()


async def _event_stream(run: Run, last_seq: int, request: Request) -> AsyncIterator[dict[str, Any]]:
    run.watchers += 1
    try:
        async for item in _stream(run, last_seq, request):
            yield item
    finally:
        run.watchers -= 1
        if run.watchers == 0 and run.status == "running":
            asyncio.get_running_loop().create_task(_cancel_if_abandoned(run))


async def _stream(run: Run, last_seq: int, request: Request) -> AsyncIterator[dict[str, Any]]:
    queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
    loop = asyncio.get_running_loop()
    live = {"on": True}  # EventLog has no unsubscribe; a closed stream's listener becomes a no-op
    run.events.subscribe(lambda e: live["on"] and loop.call_soon_threadsafe(queue.put_nowait, e))
    try:
        async for item in _drain(run, last_seq, request, queue):
            yield item
    finally:
        live["on"] = False


async def _drain(run: Run, last_seq: int, request: Request,
                 queue: asyncio.Queue[dict[str, Any]]) -> AsyncIterator[dict[str, Any]]:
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
