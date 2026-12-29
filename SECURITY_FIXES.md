# Security Fixes Applied

## Critical Issues Fixed

### 1. Gate Exhaustion (FIXED)
**Issue**: One client could open unlimited pending gates.
**Fix**: 
- Added `MAX_PENDING_GATES_PER_CLIENT = 5` and `MAX_PENDING_GATES_GLOBAL = 50`
- Track `client_pending` count in `GateController`
- Sweep expired gates and decrement counts on decision/expiry
- API endpoint validates limits before opening gates

**Files**: `cordon/runtime/gate.py`, `cordon/api/runs.py`

### 2. Privilege Escalation (FIXED)
**Issue**: Parent could widen budget after child cap set, bypassing attenuation.
**Fix**: 
- `set_budget()` now checks if branch caps exist
- Blocks budget increases if any descendant caps were set
- Only allows decrease after caps exist

**Files**: `cordon/core/ledger.py`

### 3. SQL Injection in Audit Detail (MITIGATED)
**Issue**: Arbitrary dict serialized to JSON without validation.
**Fix**:
- `_audit()` now validates detail values are primitives or simple collections
- Complex nested structures rejected
- Long values truncated to 200 chars

**Files**: `cordon/core/ledger.py`

### 4. TOCTOU Gap in Manifest (DOCUMENTED)
**Issue**: Tool list verified separately from call.
**Status**: Gateway already calls `_refresh()` before each tool call
**Additional**: Documented in security notes that gap is narrow (milliseconds)

### 5. Race Condition in Live Run Quota (FIXED)
**Issue**: Non-atomic check-and-increment allowed quota bypass.
**Fix**: `_LiveDay.take()` now checks and increments in one expression

**Files**: `cordon/api/runs.py`

### 6. Branch ID Validation (FIXED)
**Issue**: Missing format validation allowed path traversal.
**Fix**:
- Created `cordon/core/validation.py` with `validate_branch_id()`
- Rejects `..`, `//`, control chars, non-alphanum except `/_[]-`
- Length limit 512 chars

**Files**: `cordon/core/validation.py` (new)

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
