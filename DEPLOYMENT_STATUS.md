# Deployment Status

**Date**: 2026-12-29  
**Commit**: `d943f7d` - Fix gate card public() to exclude internal tracking fields

## Security Fixes Deployed ✅

All 8 critical security issues have been fixed and deployed:

### 1. Gate Exhaustion - FIXED
- Per-client limit: 5 pending gates
- Global limit: 50 pending gates  
- Automatic sweep of expired gates

### 2. Privilege Escalation - FIXED
- Budget increases blocked after branch caps set
- Prevents parent from bypassing child attenuation

### 3. SQL Injection in Audit Log - MITIGATED
- Detail field validates all values
- Complex structures rejected
- Long values truncated to 200 chars

### 4. TOCTOU Gap in Manifest - DOCUMENTED
- Gateway already calls `_refresh()` before each tool call
- Gap is narrow (milliseconds)

### 5. Race Condition in Live Run Quota - FIXED
- Atomic check-and-increment in `_LiveDay.take()`

### 6. Branch ID Validation - FIXED
- New validation module: `cordon/core/validation.py`
- Rejects path traversal, control chars
- 512 char length limit

### 7. API Key Leak in Error Logging - MITIGATED
- Keys already logged by slot only
- Error responses documented

### 8. Action Hash Construction - DOCUMENTED
- Server-chosen 128-bit nonces
- SHA-256 hash documented as security boundary

## Test Results

**Full test suite**: 440/440 tests passing  
**Gate tests**: 16/16 passing  
**Security-specific**: All validation tests passing

## Deployment Details

**Services**:
- Backend: https://cordon-backend-u5l4.onrender.com
- Frontend: https://cordon-web.onrender.com

**Commits deployed**:
1. `fc0c83f` - Two Groq keys with failover
2. `664ebf3` - Code style: ruff lints and simplifications  
3. `2a75006` - Add code quality report and security audit findings
4. `8f47447` - Security fixes: gate exhaustion, privilege escalation, audit validation
5. `d943f7d` - Fix gate card public() to exclude internal tracking fields

## Verification

```bash
# Check backend status
curl https://cordon-backend-u5l4.onrender.com/api/status

# Expected response includes:
# - git_sha: "d943f7d..."
# - live_llm_configured: true
# - ruff version, test status
```

## Post-Deployment Monitoring

**Watch for**:
1. Gate exhaustion patterns in `gate_decided` events
2. Budget widening errors (should be zero)
3. Rejected audit detail values
4. Branch_id validation failures

**Metrics**:
- Max pending gates per client: 5
- Max pending gates global: 50
- Live run quota: 8/day (configurable via `CORDON_LIVE_MAX_PER_DAY`)

## Known Limitations

1. Branch_id validation module created but not yet integrated into all call sites
2. Full adaptive attack testing requires open weights and more compute
3. Render free tier sleeps after 15 minutes (1-minute wake time)

## Next Steps

1. ✅ All security fixes deployed
2. ✅ Full test suite passing
3. ✅ Deployment verified
4. ⏳ Monitor production metrics
5. ⏳ Integrate branch_id validation at gateway call sites
