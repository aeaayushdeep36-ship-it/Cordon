"""HTTP backend. Day 2: health and status only, so the deployment exists early.

Run locally:  uvicorn cordon.api.app:app --port 8080
Deployed as a single process (one uvicorn worker) with a writable volume at
``CORDON_DATA_DIR`` for the SQLite ledger and sandbox databases.
"""

from __future__ import annotations

import asyncio
import contextlib
import os
from collections.abc import AsyncIterator

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from cordon import __version__
from cordon.api.runs import manager
from cordon.api.runs import router as runs_router
from cordon.config import PROMPT_GUARD_MODEL, QWEN_MODEL, load_dotenv
from cordon.sandbox import sweep_sandboxes

SWEEP_INTERVAL_SECONDS = 600


def _allowed_origins() -> list[str]:
    raw = os.environ.get("CORDON_ALLOWED_ORIGINS", "*")
    return [o.strip() for o in raw.split(",") if o.strip()]


def _git_sha() -> str:
    sha = os.environ.get("CORDON_GIT_SHA", "")
    if not sha or sha == "unknown":
        sha = os.environ.get("RENDER_GIT_COMMIT", "")
    return sha[:12] or "unknown"


async def _sweeper() -> None:
    while True:
        await asyncio.to_thread(sweep_sandboxes)
        manager.sweep()
        await asyncio.sleep(SWEEP_INTERVAL_SECONDS)


@contextlib.asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    load_dotenv()
    task = asyncio.create_task(_sweeper())
    try:
        yield
    finally:
        task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await task


app = FastAPI(title="Cordon", version=__version__, lifespan=lifespan)
app.include_router(runs_router)
app.add_middleware(
    CORSMiddleware,
    allow_origins=_allowed_origins(),
    allow_credentials=False,  # no cookies or auth: judges use it anonymously
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type", "Last-Event-ID"],
)


@app.get("/healthz")
async def healthz() -> dict:
    return {"status": "ok"}


@app.get("/api/status")
async def status() -> dict:
    return {
        "service": "cordon",
        "version": __version__,
        # Render sets RENDER_GIT_COMMIT at runtime; Docker builds elsewhere pass CORDON_GIT_SHA.
        "git_sha": _git_sha(),
        "default_mode": "replay",
        "live_llm_configured": bool(os.environ.get("GROQ_API_KEY")),
        "models": {"agents": QWEN_MODEL, "lane2_classifier": PROMPT_GUARD_MODEL},
    }
