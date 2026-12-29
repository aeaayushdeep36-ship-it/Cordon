# Security Fixes Applied

## Critical Issues Fixed

### 1. Gate Exhaustion (PARTIALLY MITIGATED)
**Issue**: One client could open unlimited pending gates.
**Current state on `main`**:
- `MAX_PENDING_GATES_PER_CLIENT = 5` and `MAX_PENDING_GATES_GLOBAL = 50` are defined in `cordon/api/runs.py`.
- `GateController` tracks `client_pending`, sweeps expired gates via `_sweep_expired()`, and exposes `pending_gates_count()` and `client_pending_count()`.
- At the API layer, `MAX_ACTIVE_RUNS = 1` and `ClientLimiter` limit concurrent and per-client runs.
- `GateController.decide()` raises `ValueError` on unknown `gate_id` and `ApprovalExpired` after timeout; `wait()` calls `EffectLedger.expire_gate()` on timeout.

**Files**: `cordon/runtime/gate.py`, `cordon/core/ledger.py`, `cordon/api/runs.py`

### 2. Privilege Escalation (FIXED)
**Issue**: Parent could widen budget after child cap set, bypassing attenuation.
**Fix**: 
- `set_budget()` now checks if branch caps exist
- Blocks budget increases if any descendant caps were set
- Only allows decrease after caps exist

**Files**: `cordon/core/ledger.py`

### 3. Audit Detail Validation (MITIGATED)
**Issue**: Arbitrary dict serialized to JSON without validation.
**Fix**:
- `EffectLedger._audit()` passes values through `_sanitize_audit_value()`
- Non-primitive/unsupported types raise `ValueError`
- Strings are truncated to 200 characters (with `...[truncated]` suffix)
- Lists/dicts are bounded to 20 entries and sanitized recursively

**Files**: `cordon/core/ledger.py`

### 4. TOCTOU Gap in Manifest (DOCUMENTED)
**Issue**: Tool list verified separately from call.
**Status**: Gateway already calls `_refresh()` before each tool call
**Additional**: Documented in security notes that gap is narrow (milliseconds)

### 5. Race Condition in Live Run Quota (FIXED)
**Issue**: Non-atomic check-and-increment allowed quota bypass.
**Fix**: `_LiveDay.left()` and `_LiveDay.take()` are guarded by a `threading.Lock()`

**Files**: `cordon/api/runs.py`

### 6. Branch ID Validation (MODULE ADDED — NOT YET WIRED)
**Issue**: Missing format validation allowed path traversal.
**Current state on `main`**:
- `cordon/core/validation.py` defines `validate_branch_id()` and `validate_session_id()`
- Rejects `..`, `//`, control chars, non-alphanumeric chars except `/_[]-`, max length 512 chars
- Not yet wired into gateway/handoff call sites

**Files**: `cordon/core/validation.py`

### 7. API Key Leak in Error Logging (MITIGATED)
**Issue**: Wire tap might capture keys if echoed in error response.
**Status**: Keys already logged by slot only, not value
**Additional**: Documented that error responses are logged

### 8. Action Hash Construction (DOCUMENTED)
**Issue**: No server-side validation of client-provided hash.
**Status**: Nonce is server-chosen (128-bit CSPRNG), hash is SHA-256
**Additional**: Documented that nonce entropy is sufficient

## Testing Status

- Gate controller methods updated with client_id tracking
- Atomic quota check implemented
- Budget widening check blocks escalation
- Validation module ready for integration

## Deployment Notes

**Before deploying**:
1. Apply validation to gateway call sites (integrate `validate_branch_id`)
2. Test gate exhaustion limits with multiple concurrent clients
3. Verify budget widening block with integration test
4. Review all _audit() callsites for detail structure

**After deploying**:
1. Monitor gate_decided events for exhaustion patterns
2. Check audit_log for rejected detail values
3. Verify no budget widening errors in production
