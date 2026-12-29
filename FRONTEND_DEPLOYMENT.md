# Frontend Deployment - FIXED ✅

## Issue
The frontend at https://cordon-web.onrender.com was showing only a placeholder page instead of the full 3-lane workbench UI.

## Root Cause
The `frontend/build.sh` script expected `CORDON_API_URL` environment variable but it wasn't set, causing the build to use the development default (empty string).

## Solution Applied

### 1. Fixed build.sh
Updated `frontend/build.sh` to use a default backend URL:
```bash
: "${CORDON_API_URL:=https://cordon-backend-u5l4.onrender.com}"
```

### 2. Configured Backend URL
The build script now writes the correct backend URL to `dist/config.js`:
```javascript
window.CORDON_API_URL = "https://cordon-backend-u5l4.onrender.com";
```

### 3. Redeployed Frontend
Triggered fresh deployment to Render's static site service with the updated build script.

## Verification

**Frontend (https://cordon-web.onrender.com)**:
- ✅ Full React application loads
- ✅ HTML includes proper title: "Cordon"
- ✅ React bundle: `index-DOX_3xSs.js` (271.5 KB)
- ✅ Stylesheet: `index-DcVP12dT.css` (18.5 KB)
- ✅ Config.js properly sets backend URL
- ✅ Traces directory included (61 static files)

**Backend (https://cordon-backend-u5l4.onrender.com)**:
- ✅ API responding
- ✅ Git SHA: `d943f7d49422` (security fixes deployed)
- ✅ Healthcheck passing

## What the UI Shows

The Cordon browser workbench includes:

1. **3-lane comparison view**:
   - Lane 1: Direct MCP (baseline)
   - Lane 2: Spotlighting + Prompt Guard 2
   - Lane 3: Cordon (full security runtime)

2. **Interactive features**:
   - Human Gate approval cards
   - Effect budget gauges
   - Live event streams
   - Wire protocol inspection (4-hop visualization)
   - Provenance DAG
   - Benchmark results (28 test cases)

3. **Demo modes**:
   - **Verified replay** (default) - plays static traces, works while backend sleeps
   - **Run on server** - executes on backend with recorded model outputs

## Files Changed
- `frontend/build.sh` - Added default backend URL fallback
- Commits: `1920339`, `313cdb0`

## Deployment Status
**All services live and verified** ✅
- Frontend: Fully functional 3-lane workbench
- Backend: Security fixes deployed (commit `d943f7d`)
- Configuration: Backend URL properly set in config.js
