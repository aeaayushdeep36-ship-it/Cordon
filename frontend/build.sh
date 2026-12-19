#!/bin/sh
# Static-site build step: copy the page into dist/ and write the backend URL
# for this deployment. Render runs this with CORDON_API_URL set on the site.
set -eu
: "${CORDON_API_URL:?CORDON_API_URL must be set}"
case "$CORDON_API_URL" in
  https://*) ;;
  *) echo "CORDON_API_URL must start with https://" >&2; exit 1 ;;
esac
rm -rf dist
mkdir -p dist
cp index.html dist/
printf 'window.CORDON_API_URL = "%s";\n' "$CORDON_API_URL" > dist/config.js
echo "built dist/ -> $CORDON_API_URL"
