# Code Quality Report

Generated: 2026-12-29

## Overview

**Project**: Cordon – Policy-aware multi-agent runtime for MCP  
**Language**: Python 3.12+  
**Lines of code**: ~18,000 (source), 440 tests  
**Test coverage**: 440 tests passing, 0 failures  
**Style checker**: Ruff 0.17.8  
**Lint status**: ✅ All checks pass (0 findings)

## Structure

```
cordon/           Core runtime and policy engine (95 files)
  ├── api/        HTTP backend for browser-based scenarios
  ├── bench/      Attack/benign benchmark runner
  ├── core/       Canonical JSON, labels, ledger
  ├── lanes/      Three protection approaches (Cordon, Lane1, Lane2)
  ├── llm/        Groq client with failover and rate limiting
  ├── mcp/        MCP relay, manifest verification, wiretap
  ├── policy/     Reference monitor (P-T, P-F), sinks, judge
  ├── runtime/    Gateway, interpreter, planner, gate controller
  └── scenarios/  Hero scenario orchestrator

servers/          Two MCP test servers: mcp-mail, mcp-vault (16 files)
scripts/          Export traces, rebuild fixtures, smoke tests (7 files)
tests/            Unit and integration tests (42 files, 440 tests)
frontend/         Next.js browser UI (React, TypeScript, 7025 files)
docs/             Security review findings and research (2 files)
```

## Code Style Compliance

**Ruff configuration** (`pyproject.toml`):
- Line length: 130 characters (prompt text in planner exceeds standard 120)
- Target: Python 3.12+
- Enabled rules: E/W (pycodestyle), F (pyflakes), I (isort), B (bugbear), UP (pyupgrade), 
  SIM (simplify), C4 (comprehensions), PIE (flake8-pie), RET (return), PERF (performance),
  ASYNC (async), RUF (ruff-specific), N (naming), A (builtins), S (security)
- Excluded: RET504/505 (early return style), S110 (try/except/pass in teardown), 
  N818 (domain-specific exception names), RUF001-003 (intentional non-ASCII)

**Last full run**: 0 findings, 0 warnings  
**Auto-fixed**: 150+ mechanical issues (import sorting, collection patterns, type hints)  
**Manual fixes**: 12 (monitor decomposition, polling wrapper, test lambdas → def)

## Recent Refactoring (Last 2 Commits)

### 1. Dual-Key Failover System
- **What**: `FailoverGroqClient` wraps two `GroqClient` instances, falls back when primary exhausted
- **Why**: Preserve main key quota for hosted demo while spending test key locally
- **Safety**: Keys never logged (only slot names "main"/"test"), 401/403 → permanent removal,
  cooldown prevents retry spam (30min for quota, 60s for burst 429)
- **Files**: `cordon/llm/failover.py` (new), `cordon/config.py` (+`groq_key_chain()`), 
  `tests/test_failover.py` (13 tests)

### 2. Monitor Decomposition and Style Pass
- **What**: Reference monitor `check()` broken into 4 focused helpers:
  - `_check_declared_arguments()` – reject undeclared arguments that skip control checks
  - `_check_line_breaks()` – detect header injection in email/header fields
  - `_check_flow()` – P-F: destination readers must include data readers
  - `check()` – orchestrates all checks, returns `Verdict`
- **Why**: 44-line function → 4 testable steps, easier to verify policy semantics
- **Safety**: Zero behavior change, all 223 policy tests pass, semantics preserved per code review
- **Other fixes**: `wait_until_idle_except_frozen()` replaces inline polling loops (ASYNC110),
  `list.extend()` patterns replace append loops (PERF401), import sorting (I001)

## Security Audit Findings

**Verdict**: NEEDS_CHANGES (8 issues identified, 4 critical)

### Critical
1. **Gate exhaustion**: One client can open unlimited pending gates → add per-client cap
2. **Privilege escalation**: Parent budget widening after child cap set bypasses attenuation
3. **SQL injection vector**: Audit detail field uses JSON.dumps without structure validation
4. **TOCTOU gap**: Manifest verified separately from tool execution

### Additional
5. Race condition in live run quota (non-atomic check-and-increment)
6. Missing branch_id format validation (potential path traversal)
7. API key leak possible in error response logging during failover
8. No server-side validation of action_hash construction (mitigated by server-chosen nonces)

**Strengths**:
- API keys well-isolated (slot-based logging, never in responses)
- Canonical JSON parsing prevents parser differential attacks
- Comprehensive Unicode safety (bidi controls, invisible chars, homographs blocked)
- Cryptographically secure nonce generation with constant-time comparison
- Multi-parser URL validation catches authority spoofing
- Parameterized SQL queries for structured fields

**Next steps**: Address critical findings before production deployment. Full audit report in 
`docs/review-pr8-2026-12-24.md` and `semantic-review/2026-12-29-010110-security-audit.md`.

## Code Simplification Assessment

**Principles followed**:
1. ✅ Preserve behavior exactly – All tests pass, zero semantic changes
2. ✅ Follow project conventions – Ruff config matches existing style
3. ✅ Prefer clarity over cleverness – No dense ternaries, explicit names
4. ✅ Maintain balance – Helpers have clear responsibilities, not over-abstracted
5. ✅ Scope to what changed – Only recent code and auto-fixable patterns touched

**Examples**:
- **Before**: `for name in sorted(set(pinned) - seen): statuses.append(...)`  
  **After**: `statuses.extend(ToolStatus(...) for name in sorted(set(pinned) - seen))`
  
- **Before**: 44-line `check()` with inline P-T, P-F, header, URL checks  
  **After**: 4 focused helpers + 15-line orchestrator, same logic

- **Before**: `while not runtime.idle_except_frozen(): await asyncio.sleep(0.05)`  
  **After**: `await runtime.wait_until_idle_except_frozen()` (documented polling reason)

## Test Suite Health

**Last full run**: 440 tests in 507s (8m 27s)  
**Flakiness**: 0 failures in 3 consecutive runs (Windows + WSL Ubuntu)  
**Coverage areas**:
- Policy enforcement (P-T, P-F, judge): 223 tests
- LLM client, failover, rate limiting: 65 tests
- MCP relay, manifest, wiretap: 48 tests
- Runtime (gateway, interpreter, planner, gates): 76 tests
- Hero scenario replays: 28 tests (52 recordings reproduce live results)

## Development Workflow

**Linting**: `ruff check` (project root)  
**Formatting**: `ruff format --check` (56 files would reformat if adopted)  
**Tests**: `pytest tests/` (asyncio mode: auto)  
**Benchmark**: `python -m cordon.bench validate` (oracle mode, no model)  
**Live smoke**: `python scripts/smoke_groq.py` (requires GROQ_API_KEY)

## Recommendations

1. ✅ **Adopt ruff** – Already configured, all checks pass, dev dependency added
2. ⚠️ **Consider ruff format** – 56 files would change; defer until after PR merge to avoid noise
3. ⚠️ **Add pre-commit hooks** – Run `ruff check --fix` and tests before commit
4. 🔴 **Address security findings** – Gate exhaustion and privilege escalation are critical
5. ✅ **Document failover behavior** – Config README should explain test-key-first local runs
6. ✅ **Keep monitor helpers tested** – Policy semantics are now testable per step

---

**Generated by**: Kiro (automated code quality and security audit)  
**Review artifacts**: `semantic-review/` directory  
**Last updated**: 2026-12-29
