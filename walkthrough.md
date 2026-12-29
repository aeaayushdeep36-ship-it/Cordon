# Security Summary

**Reviewed Files**: 48
**Issues Resolved**: 4

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Build Script Config Injection | `frontend/build.sh` | 12 | `CORDON_API_URL` was checked only for an `https://` prefix before being interpolated into `dist/config.js` as a JavaScript string literal. | Medium | Fixed | Added validation rejecting quotes, backslashes, and whitespace/control characters before writing `dist/config.js`. |
| Unvalidated Event Stream Path | `frontend/src/lib/serverRun.ts` | 62 | The frontend appended the server-returned `run.events` string directly to `apiBase()` without validating its format, and parsed SSE JSON without catching malformed payloads. | Medium | Fixed | Restricted `run.events` to `^/api/runs/[A-Za-z0-9_-]+/events$`, guarded stale async resolutions after `stop()`/`start()`, and wrapped `JSON.parse` in `try/catch`. |
| Unencoded Request Path Segments | `frontend/src/lib/api.ts` | 51 | `decideGate()` interpolated `runId` and `gateId` directly into the URL path. | Low | Fixed | Wrapped both path segments with `encodeURIComponent(...)` and stripped trailing slashes from `window.CORDON_API_URL`. |
| Cross-Case Modal State Carryover | `frontend/src/App.tsx` | 264 | Switching cases in server mode left any active run or open gate dialog from the previous case visible. | Low | Fixed | Cleared `serverGate` and stopped any active server stream when switching cases. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| API Keys & Secrets | `.env.example`, `cordon/config.py`, `bun audit` | Private keys (`GROQ_API_KEY`, `GROQ_API_KEY_TEST`) stay strictly on the backend and are never exposed in frontend code or `VITE_` variables. `bun audit` checked 124 packages with zero advisories. |
| Safe Rendering | `frontend/src/**/*.tsx` | All trace content, wire frames, outbox bodies, and Human Gate fields render through standard React text bindings with zero raw HTML injection sinks. |
| Database Queries | `cordon/core/ledger.py`, `servers/mcp_*/*.py` | All runtime data queries use parameterized `?` placeholders; `PRAGMA busy_timeout` uses a fixed integer constant and `cordon/bench/runner.py` passes only static SQL literals. |
| Path Confinement & Subprocesses | `cordon/sandbox.py`, `cordon/mcp/relay.py`, `cordon/api/runs.py` | Session IDs are restricted to `[A-Za-z0-9_-]{1,64}`, sandbox servers are allowlisted, case IDs must match `BY_ID`, and subprocess calls use argument lists without a shell. |
| Server Run Rate & Scope Controls | `cordon/api/runs.py`, `cordon/api/app.py` | Live runs require `CORDON_LIVE_ENABLED=1` and obey a daily UTC cap; `MAX_ACTIVE_RUNS = 1` prevents overload; `allow_credentials=False` since there are no cookies or user sessions. (Note: set `CORDON_ALLOWED_ORIGINS` to your deployed frontend origin in production.) |
| Human Gate Integrity | `frontend/src/components/GateModal.tsx`, `cordon/api/runs.py` | Gate cards display backend-escaped RFC 8785 JCS payloads with zero model prose, bind approvals to a 64-char `action_hash`, default keyboard focus to **Deny**, and enforce expiry server-side (`410`). |

## PoC Verification

### 1. Build Script JavaScript String Breakout (`frontend/build.sh`)

#### Summary
| Field | Value |
|---|---|
| Issue Type | Unsafe Configuration Interpolation |
| Impact | Medium |
| Affected File | `frontend/build.sh:12` |
| Test Scenario | `CORDON_API_URL='https://api.example.com";alert(1);//'` |

#### How It Was Fixed
Added a POSIX shell pattern check rejecting `"`, `'`, `\`, and whitespace before generating `dist/config.js`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `CORDON_API_URL` passes the `https://` prefix check | Enters second check |
| 2 | Matches `*\"*` in `frontend/build.sh:12` | Prints error to stderr and exits with code 1 |
| 3 | `dist/config.js` is not written | **Handled Safely** |

#### Conclusion
**Fix Verified** - Quotes, backslashes, or whitespace in `CORDON_API_URL` cannot break out of the generated JavaScript assignment.

### 2. Unexpected Event Stream Path & Malformed SSE Chunk (`frontend/src/lib/serverRun.ts`)

#### Summary
| Field | Value |
|---|---|
| Issue Type | Unvalidated Stream Path & Uncaught Parse Error |
| Impact | Medium |
| Affected File | `frontend/src/lib/serverRun.ts:30,62,79` |
| Test Scenario | `run.events = "/other/path?x=1"` or `msg.data = "{not-json"` |

#### How It Was Fixed
Added `SAFE_EVENTS_PATH` validation before creating `EventSource`, added an active-request check on promise resolution, and wrapped `JSON.parse` in `try/catch`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `startRun()` resolves with `run.events = "/other/path?x=1"` | Enters `.then()` handler |
| 2 | `SAFE_EVENTS_PATH.test(run.events)` evaluates `false` at `serverRun.ts:62` | Sets status to `"failed"` and skips `new EventSource(...)` |
| 3 | On malformed SSE JSON, `JSON.parse` throws inside `try/catch` at `serverRun.ts:79` | Safely ignored without crashing listener |

#### Conclusion
**Fix Verified** - Only expected `/api/runs/<id>/events` streams are opened, stale run responses are ignored, and malformed chunks cannot crash the UI.
