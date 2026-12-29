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
import shutil
import threading
import time
import uuid
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field
from sse_starlette.sse import EventSourceResponse

from cordon.bench.cases import BY_ID, CASES
from cordon.bench.runner import LANES, fixtures_path, run_case
from cordon.core.ledger import ApprovalError, ApprovalExpired
from cordon.mcp.wiretap import jsonl_lines
from cordon.runtime.events import EventLog
from cordon.sandbox import data_dir

MAX_ACTIVE_RUNS = 1
MAX_PENDING_GATES_PER_CLIENT = 5  # limit open gates a single visitor can have undecided
MAX_PENDING_GATES_GLOBAL = 50  # deployment-wide cap: reject new gates when this many are pending
RUN_RETENTION_SECONDS = 3600
TERMINAL = "task_finished"
ABANDON_SECONDS = 20
# Hard ceiling per run: a replay (including a Human Gate nobody decides, 60 s) and a live run (Groq output cap).
MAX_RUN_SECONDS = {"replay": 120, "live": 420}
# One visitor may start a run every few seconds and only so many per window.
CLIENT_MIN_INTERVAL_SECONDS = 3
CLIENT_WINDOW_SECONDS = 600
CLIENT_MAX_PER_WINDOW = 12
# Live runs share the deployment's free Groq quota (100 requests a day). In the recorded Cordon runs
# a run makes 2 to 10 Qwen requests (median 5; A01's older fixture has a different layout and is
# excluded), so 8 runs a day is at most about 80 requests and leaves headroom. Override with
# CORDON_LIVE_MAX_PER_DAY.
LIVE_REQUESTS_PER_RUN = 10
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
        self._lock = threading.Lock()

    def _roll(self) -> None:
        today = time.strftime("%Y-%m-%d", time.gmtime())
        if today != self.day:
            self.day, self.count = today, 0

    def left(self) -> int:
        with self._lock:
            self._roll()
            return max(0, _live_runs_per_day() - self.count)

    def take(self) -> bool:
        """Atomically check and decrement the daily quota. Returns False if exhausted."""
        with self._lock:
            self._roll()
            if self.count >= _live_runs_per_day():
                return False
            self.count += 1
            return True


live_day = _LiveDay()


def _rate_limited(out_dir: Path, events: list[dict[str, Any]]) -> bool:
    """True if Groq refused a request for quota during the run (the run then fails closed)."""
    log = out_dir / "llm_calls.jsonl"
    if log.exists():
        for line in jsonl_lines(log.read_text(encoding="utf-8")):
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
    idle_since: float = 0.0  # when the last viewer left (or the run started)


class ClientLimiter:
    """Per-client brake on starting runs. The API is public and anonymous, and one run holds the single
    slot (and writes ~0.4 MB) until it ends, so without this one client could keep every visitor on
    the replay forever by starting a run the moment the last one ended."""

    def __init__(self) -> None:
        self.starts: dict[str, list[float]] = {}

    def check(self, client: str, now: float | None = None) -> None:
        now = time.time() if now is None else now
        recent = [t for t in self.starts.get(client, []) if now - t < CLIENT_WINDOW_SECONDS]
        if recent and now - recent[-1] < CLIENT_MIN_INTERVAL_SECONDS:
            raise HTTPException(429, "slow down: one run at a time per visitor")
        if len(recent) >= CLIENT_MAX_PER_WINDOW:
            raise HTTPException(429, "this visitor has started many runs recently; the recorded replay is still available")
        self.starts[client] = [*recent, now]
        if len(self.starts) > 5000:  # bound memory: drop clients with no recent start
            self.starts = {c: ts for c, ts in self.starts.items() if ts and now - ts[-1] < CLIENT_WINDOW_SECONDS}


def client_id(request: Request) -> str:
    """The caller's address. Behind Render's proxy the rightmost X-Forwarded-For entry is the one the
    proxy itself appended; anything to its left is client-supplied and must not be trusted."""
    forwarded = request.headers.get("x-forwarded-for", "")
    if forwarded:
        return forwarded.split(",")[-1].strip() or "unknown"
    return request.client.host if request.client else "unknown"


class RunManager:
    def __init__(self) -> None:
        self.runs: dict[str, Run] = {}
        self.limiter = ClientLimiter()

    def active(self) -> int:
        return sum(r.status == "running" for r in self.runs.values())

    def sweep(self) -> None:
        now = time.time()
        for run_id, run in list(self.runs.items()):
            if run.status != "running" and now - run.created > RUN_RETENTION_SECONDS:
                del self.runs[run_id]
        # Run directories (events, wire taps, SQLite files) were never deleted, so a busy day filled the
        # free instance's disk. Remove every directory that is not a run still in memory and not recent.
        runs_dir = data_dir() / "runs"
        if runs_dir.is_dir():
            keep = set(self.runs)
            for child in runs_dir.iterdir():
                try:
                    stale = now - child.stat().st_mtime > RUN_RETENTION_SECONDS
                except OSError:
                    continue
                if child.is_dir() and child.name not in keep and stale:
                    shutil.rmtree(child, ignore_errors=True)

    def start(self, req: RunRequest, client: str = "local") -> Run:
        self.sweep()
        if self.active() >= MAX_ACTIVE_RUNS:
            raise HTTPException(429, "another run is in progress; try again shortly or use the recorded replay")
        self.limiter.check(client)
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
            except Exception as exc:
                run.status, run.error = "failed", f"{type(exc).__name__}: {exc}"
                run.events.emit(TERMINAL, error=run.error)

        run.task = asyncio.get_running_loop().create_task(execute())
        run.idle_since = time.time()
        asyncio.get_running_loop().create_task(_cancel_if_abandoned(run))  # nobody ever connects
        asyncio.get_running_loop().create_task(_cancel_if_too_long(run))
        return run

    def get(self, run_id: str) -> Run:
        run = self.runs.get(run_id)
        if run is None:
            raise HTTPException(404, "unknown run")
        return run


manager = RunManager()


def _public_error(error: str | None) -> str | None:
    """Exception text can name files and library internals; strangers get the exception type only."""
    if error is None or error.startswith("cancelled"):
        return error
    return error.split(":", 1)[0] + " (details are in the server log)"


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
async def start_run(req: RunRequest, request: Request) -> dict[str, Any]:
    if req.case not in BY_ID:
        raise HTTPException(404, f"unknown case {req.case!r}")
    if req.llm == "live":
        if not _live_allowed():
            raise HTTPException(403, "live runs are not enabled on this deployment; use replay")
        # A live run spends the deployment's own Groq quota, so it is restricted to the lane the demo
        # shows live (Cordon) and costs are budgeted per run (see LIVE_REQUESTS_PER_RUN).
        if req.lane != "cordon":
            raise HTTPException(403, "live runs are available for the Cordon lane only; the baselines replay")
        # Only count runs that will actually start (start() refuses with 429 while one is running).
        if manager.active() < MAX_ACTIVE_RUNS and not live_day.take():
            raise HTTPException(429, "today's live runs on the free Groq quota are used up; showing the recording")
    elif not fixtures_path(req.case, req.lane).exists():
        raise HTTPException(409, f"no recorded run of {req.case} on {req.lane} yet")
    run = manager.start(req, client_id(request))
    return {"run_id": run.run_id, "events": f"/api/runs/{run.run_id}/events"}


@router.get("/runs/{run_id}")
async def get_run(run_id: str) -> dict[str, Any]:
    run = manager.get(run_id)
    gates = run.context.get("gates")
    return {
        "run_id": run.run_id, "status": run.status, "request": run.request.model_dump(), "error": _public_error(run.error),
        "result": run.result,
        "gates": [c.public() for c in gates.cards.values()] if gates else [],
    }


async def _cancel_if_abandoned(run: Run) -> None:
    """A run nobody watches (tab closed) would hold the single run slot until its gate expires.

    A viewer who reconnects (EventSource retries on its own) resets ``idle_since``, so this only
    cancels a run that has been unwatched for a full ABANDON_SECONDS, never one that just flickered."""
    while run.status == "running" and run.task is not None:
        if run.watchers > 0:
            return  # watched again; the stream's exit re-arms this check
        wait = ABANDON_SECONDS - (time.time() - run.idle_since)
        if wait <= 0:
            run.task.cancel()
            return
        await asyncio.sleep(wait)


async def _cancel_if_too_long(run: Run) -> None:
    """Whatever the viewer does, a run cannot hold the slot longer than its mode allows (a Human Gate
    that nobody decides lasts 60 s; a live run waits on Groq's output-token cap, about 4 minutes)."""
    await asyncio.sleep(MAX_RUN_SECONDS["live" if run.request.llm == "live" else "replay"])
    if run.status == "running" and run.task is not None:
        run.task.cancel()


async def _event_stream(run: Run, last_seq: int, request: Request) -> AsyncIterator[dict[str, Any]]:
    run.watchers += 1
    try:
        async for item in _stream(run, last_seq, request):
            yield item
    finally:
        run.watchers -= 1
        if run.watchers == 0:
            run.idle_since = time.time()
            if run.status == "running":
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
    if run.status != "running" and run.events.events and sent >= run.events.events[-1]["seq"]:
        return  # the client already has everything, including the terminal event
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
