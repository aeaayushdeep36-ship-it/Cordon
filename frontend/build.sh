#!/bin/sh
# Static-site build: install pinned dependencies, type-check and bundle the app
# into dist/, then write the backend URL for this deployment. Render runs this
# from frontend/ with CORDON_API_URL set on the site. Replay traces ship inside
# dist/traces/ (copied from public/), so the default view never needs the backend.
set -eu
: "${CORDON_API_URL:?CORDON_API_URL must be set}"
case "$CORDON_API_URL" in
  https://*) ;;
  *) echo "CORDON_API_URL must start with https://" >&2; exit 1 ;;
esac
case "$CORDON_API_URL" in
  *\"*|*\'*|*\\*|*[[:space:]]*) echo "CORDON_API_URL contains invalid characters" >&2; exit 1 ;;
esac
npm ci --no-audit --no-fund --workspaces=false
npm run build
printf 'window.CORDON_API_URL = "%s";\n' "$CORDON_API_URL" > dist/config.js
echo "built dist/ -> $CORDON_API_URL"
