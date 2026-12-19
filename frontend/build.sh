#!/bin/sh
# Static-site build step: write the backend URL for this deployment.
# Render runs this with CORDON_API_URL set on the static site.
set -eu
: "${CORDON_API_URL:?CORDON_API_URL must be set}"
case "$CORDON_API_URL" in
  https://*) ;;
  *) echo "CORDON_API_URL must start with https://" >&2; exit 1 ;;
esac
printf 'window.CORDON_API_URL = "%s";\n' "$CORDON_API_URL" > config.js
echo "wrote config.js -> $CORDON_API_URL"
