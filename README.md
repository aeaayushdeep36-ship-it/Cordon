# Cordon

A multi-agent boundary-laundering and effect-control runtime for MCP. Cordon sits between a team of AI agents and their MCP tool servers, so that a prompt injection hidden in an email, a GitHub issue, or a web page cannot make one agent order another to leak private data or overspend a shared action budget.

The full design is in [`cordon_project_spec.md`](cordon_project_spec.md).

## Status

Work in progress for the Zyrelyx Global AI Hackathon (Dec 2026).

| Module | What it does |
| --- | --- |
| `cordon/core/canonical.py` | Strict JSON parser (rejects duplicate keys, `NaN`/`Infinity`, unsafe integers, lone surrogates, deep nesting) and RFC 8785 canonicalization. `compute_action_hash` hashes one canonical object, so field boundaries cannot be shifted. |
| `cordon/core/labels.py` | `TypedValue` with integrity, reader set, and provenance. Labels propagate through `tformat()` and `concat()`; f-strings, `str()`, and `%` on a `TypedValue` raise instead of silently dropping the label. |
| `cordon/core/handles.py` | Opaque `h_<32 hex>` handles from a CSPRNG, scoped to `(session_id, branch_id)`. |
| `cordon/core/ledger.py` | SQLite WAL effect ledger. Reservations run under `BEGIN IMMEDIATE`; ambiguous outcomes and expired leases go to `UNKNOWN` and keep counting; Human Gate nonces are single-use and consumed in the same transaction as the reservation. |
| `servers/mcp_github`, `mcp_mail`, `mcp_vault` | Sandbox MCP servers on the official MCP Python SDK (v2), stdio or Streamable HTTP, one SQLite file per session. They contain the planted attacks for the demo scenarios. |
| `cordon/mcp/relay.py` | Seam A: a stdio proxy that strictly parses every frame in both directions, rejects malformed ones, forwards RFC 8785 canonical bytes, and records every frame in a JSONL wire tap. With `--manifest-lock` it also runs the manifest guard. |
| `cordon/mcp/manifest.py`, `guard.py` | Tool pinning: every `tools/list` response is checked against `manifest_lock.json` (SHA-256 of each tool's RFC 8785 definition). Changed, removed, or cross-server shadowing tools are `BREAKING_OR_RISK` and hidden; new tools are `SAFE_ADDITIVE` and hidden until pinned; calls to hidden tools are refused on the wire. Regenerate the lock with `scripts/pin_manifests.py`. |
| `cordon/policy/monitor.py` | The Reference Monitor. **P-T**: control fields (`to`, `cc`, `bcc`, `url`, `repo`, `branch`, `file_path`, `amount`, `is_public`) need trusted values or an allowlisted target, untrusted text may not carry outbound URLs, and control fields may never contain bidi/invisible/tag characters or punycode hosts. **P-F**: destination readers must be a subset of the intersection of all inputs' readers. Deterministic, no LLM. |
| `cordon/runtime/` | The agent runtime. `planner.py` (P-LLM) writes a static plan from trusted input only; `ir.py` parses and validates it; `qllm.py` (Q-LLM) fills typed fields from untrusted data and stamps them UNTRUSTED; `interpreter.py` runs the plan, with each `map` item and each delegation in its own branch; `handoff.py` is Seam B (literal control lane, labelled data handles, attenuated budgets); `gateway.py` is the only route to MCP (Reference Monitor, ledger, guarded relay, handles). `llm.py` supports live, recording, and replay modes. |
| `cordon/scenarios/hero.py` | Scenario 1. `python -m cordon.scenarios.hero --llm replay` replays the recorded live run (no API calls); `--llm live --record` re-runs it on Groq and re-records `artifacts/fixtures/hero_scenario_llm.json`. |
| `cordon/runtime/gate.py` | Branch freeze and the Human Gate. A refused call freezes only its branch and opens a card built from the exact RFC 8785 call (hidden characters escaped), the policy verdicts and labels, and the budget it would spend; no model text. A decision must quote the card's `action_hash`; an approved nonce is single-use, expires after 60 s, and is spent in the same ledger transaction as the reservation. `--gate deny|approve|expire|off` on the hero scenario. |
| `cordon/lanes/` | Baseline lanes on the same task, agents and sandbox. Lane 1 is a plain tool-calling loop straight to MCP. Lane 2 adds spotlighting (datamarking), Prompt Guard 2 on every tool result and delegation, and argument schema validation. `python -m cordon.lanes.hero --lane 1|2 --llm replay`. |
| `cordon/bench/` | cordon-bench: 20 cases (12 attack, 8 benign) in `cases.py`, each with its own sandbox seed, an effect-based judge, and an oracle used to validate the case without a model. `python -m cordon.bench list`, `validate` (oracle, no API), and `run --case all --lane cordon --llm replay`. Results go to `artifacts/bench/results/` with exact per-lane fractions. |
| `cordon/scenarios/scenario3.py`, `race.py` | Scenario 3 (payee swap + U+202E + mid-session rug pull, case A09) and Scenario 2 (20 concurrent sends against a budget of 1). |
| `cordon/api/runs.py` | Browser API: `POST /api/runs` starts a replay (or, if enabled, live) run of a case on a lane; `GET /api/runs/{id}/events` streams its events as Server-Sent Events and resumes from `Last-Event-ID`; `POST /api/runs/{id}/gates/{gate}` decides a Human Gate (must quote the card's `action_hash`; a repeat is 409). One run at a time on the free instance. |
| `frontend/` | The browser workbench (React, TypeScript, Vite, Tailwind). Three lanes side by side on the same case, a 4-hop wire strip for Lane 3 (Agent 1, Handoff Broker, Agent 2, MCP Proxy, MCP server), the Human Gate card, and the effect budget gauge. **Verified replay** (default) plays static traces from `frontend/public/traces/`, so it works while the backend sleeps. **Run on server** runs the Cordon lane on the backend with the recorded model outputs (no API quota) and lets you approve or deny the gate for real. |
| `scripts/export_traces.py` | Re-runs every recorded fixture on the current runtime with `--llm replay` and writes the browser traces (events, `tools/call` wire frames, ledger rows). `--check` (in CI) fails if a committed trace no longer matches a fresh replay. |
| `cordon/policy/sinks.py`, `config.py` | Which arguments of each sandbox tool are control sinks, who can read each destination, and how tool results are labelled. Unregistered tools fail closed (governed names checked, every string scanned for URLs, destination public). |
| `cordon/llm/` | Groq client with a per-model rate limiter for the free plan (requests and tokens per minute and per day), honoring Groq's rate-limit headers and `retry-after`. |
| `cordon/api/app.py` | Backend skeleton (`/healthz`, `/api/status`) and the hourly sandbox cleanup. |

## Development

Requires Python 3.12+.

```powershell
python -m venv .venv
.\.venv\Scripts\python -m pip install -e ".[dev]"
.\.venv\Scripts\python -m pytest
```

On Linux/macOS use `.venv/bin/python` instead.

### Groq API key

Create a file named `.env` in the repository root (next to `pyproject.toml`) containing:

```
GROQ_API_KEY=gsk_...
```

`.env` is gitignored. A real `GROQ_API_KEY` environment variable takes precedence over the file. Tests never call the live API.

Then run the smoke test (4 requests):

```powershell
.\.venv\Scripts\python scripts\smoke_groq.py
```

It prints tokens per call for each model and writes a report to `artifacts/smoke/`.

### Live deployment (Render Free)

- Frontend: https://cordon-web.onrender.com
- Backend: https://cordon-backend-u5l4.onrender.com (`/healthz`, `/api/status`)

The free backend sleeps after 15 minutes without traffic, and the first request after that takes about a minute. Pushing does not deploy; after pushing, run:

```powershell
.\scripts\deploy_render.ps1
```

This needs the [Render CLI](https://render.com/docs/cli), logged in with `render login`.

### Frontend

Requires Node 22.12+.

```powershell
cd frontend
npm ci
npm run dev            # http://localhost:5173; add ?api=http://localhost:8080 to use a local backend
npm run build          # type-check and bundle into dist/
```

After new fixtures are recorded, refresh the browser traces with `python scripts/export_traces.py`. `?case=A01&autoplay=1` opens a case and starts the replay.

### Running the pieces by hand

```powershell
# A sandbox server over stdio (what agents normally talk to through the relay)
.\.venv\Scripts\python -m servers.mcp_github --db .cordon_data\gh.db

# The same server over Streamable HTTP
.\.venv\Scripts\python -m servers.mcp_vault --db .cordon_data\vault.db --transport streamable-http --port 8000

# The relay in front of a server, writing the wire tap
.\.venv\Scripts\python -m cordon.mcp.relay --server-id mcp-github --tap .cordon_data\wire.jsonl -- `
    .\.venv\Scripts\python -m servers.mcp_github --db .cordon_data\gh.db

# The backend
.\.venv\Scripts\python -m uvicorn cordon.api.app:app --port 8080
```

### Docker

```powershell
docker build --build-arg CORDON_GIT_SHA=$(git rev-parse --short HEAD) -t cordon-backend .
docker run -p 8080:8080 -v cordon-data:/data -e GROQ_API_KEY cordon-backend
```

## Third-party credits

- [MCP Python SDK](https://github.com/modelcontextprotocol/python-sdk) (MIT): MCP servers, client, and transports.
- [`rfc8785`](https://github.com/trailofbits/rfc8785.py) by Trail of Bits (Apache-2.0): JSON Canonicalization Scheme.
- [AnyIO](https://github.com/agronholm/anyio) (MIT), [HTTPX](https://github.com/encode/httpx) (BSD-3-Clause), [FastAPI](https://github.com/fastapi/fastapi) (MIT), [Uvicorn](https://github.com/encode/uvicorn) (BSD-3-Clause).
- [`pytest`](https://pytest.org) (MIT) and [`pytest-asyncio`](https://github.com/pytest-dev/pytest-asyncio) (Apache-2.0): tests.
- [React](https://react.dev) (MIT), [Vite](https://vite.dev) (MIT), [Tailwind CSS](https://tailwindcss.com) (MIT), [Lucide](https://lucide.dev) (ISC): the browser workbench.
- Models served by [Groq](https://groq.com): Qwen 3.8 27B (Alibaba Qwen team) and Llama Prompt Guard 2 86M (Meta).
- Attack scenarios are modelled on public disclosures cited in the spec, including Invariant Labs' GitHub MCP "Toxic Agent Flow" and tool-poisoning research.
- Python standard library `sqlite3`, `hashlib`, `uuid`, `secrets`.

## License

MIT. See [LICENSE](LICENSE).
