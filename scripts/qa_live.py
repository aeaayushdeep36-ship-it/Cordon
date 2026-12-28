"""Incognito-style QA of a deployment: N concurrent anonymous sessions load the site the way a
browser does (page, config, replay traces), and every backend response is checked for CORS.

    python scripts/qa_live.py --web https://cordon-web.onrender.com --api https://cordon-backend-u5l4.onrender.com
    python scripts/qa_live.py --web http://localhost:4173 --api http://localhost:8080 --sessions 30

Exits non-zero if any request fails, returns 5xx or 429, or a backend response lacks the CORS header
the static site needs. Only GET requests: it starts no runs and spends no Groq quota.
"""

from __future__ import annotations

import argparse
import asyncio
import statistics
import sys
import time
from collections import Counter

import httpx


async def session(client: httpx.AsyncClient, web: str, api: str, origin: str, cases: list[str]) -> list[tuple]:
    out = []

    async def get(url: str, *, cors: bool = False) -> httpx.Response | None:
        started = time.perf_counter()
        try:
            r = await client.get(url, headers={"Origin": origin} if cors else {})
        except httpx.HTTPError as exc:
            out.append((url, f"error {type(exc).__name__}", time.perf_counter() - started, None))
            return None
        acao = r.headers.get("access-control-allow-origin") if cors else "n/a"
        out.append((url, r.status_code, time.perf_counter() - started, acao))
        return r

    await get(f"{web}/")
    await get(f"{web}/config.js")
    index = await get(f"{web}/traces/index.json")
    await get(f"{web}/traces/results.json")
    if index is not None and index.status_code == 200:
        listed = [(c["id"], lane) for c in index.json()["cases"] for lane in c["traces"]]
        for case_id, lane in [p for p in listed if p[0] in cases][:3]:
            await get(f"{web}/traces/{case_id}_{lane}.json")
    await get(f"{api}/api/status", cors=True)
    await get(f"{api}/api/cases", cors=True)
    return out


async def main_async(args: argparse.Namespace) -> int:
    web, api = args.web.rstrip("/"), args.api.rstrip("/")
    origin = args.origin or web
    async with httpx.AsyncClient(timeout=args.timeout, follow_redirects=True) as client:
        # Wake the backend first (the free tier sleeps), so latency below is for a warm instance.
        t0 = time.perf_counter()
        try:
            warm = await client.get(f"{api}/healthz", timeout=150)
            print(f"backend wake: {warm.status_code} in {time.perf_counter() - t0:.1f}s")
        except httpx.HTTPError as exc:
            print(f"backend wake failed: {exc!r}")
        results = await asyncio.gather(*(session(client, web, api, origin, ["A01", "A09", "A07"])
                                         for _ in range(args.sessions)))
    rows = [r for s in results for r in s]
    codes = Counter(str(r[1]) for r in rows)
    bad = [r for r in rows if not isinstance(r[1], int) or r[1] >= 500 or r[1] == 429 or r[1] >= 400]
    cors_bad = [r for r in rows if r[3] not in ("n/a", "*", origin)]
    lat = sorted(r[2] for r in rows)
    print(f"{args.sessions} sessions, {len(rows)} requests; status codes {dict(codes)}")
    print(f"latency p50 {statistics.median(lat) * 1000:.0f} ms, p95 {lat[int(len(lat) * 0.95) - 1] * 1000:.0f} ms")
    print(f"failed / 4xx / 5xx / 429: {len(bad)} ({100 * len(bad) / len(rows):.1f}%)")
    print(f"backend responses without a usable Access-Control-Allow-Origin: {len(cors_bad)}")
    for r in (bad + cors_bad)[:10]:
        print("  ", r)
    return 1 if bad or cors_bad else 0


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--web", default="https://cordon-web.onrender.com")
    p.add_argument("--api", default="https://cordon-backend-u5l4.onrender.com")
    p.add_argument("--origin", default=None, help="Origin header to send (default: the --web URL)")
    p.add_argument("--sessions", type=int, default=30)
    p.add_argument("--timeout", type=float, default=60)
    return asyncio.run(main_async(p.parse_args()))


if __name__ == "__main__":
    sys.exit(main())
