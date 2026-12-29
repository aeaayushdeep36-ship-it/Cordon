#!/bin/sh
set -e

# Install dependencies
npm ci

# Build the React app
npm run build

# Write the backend URL to config.js (Render provides RENDER_GIT_COMMIT but no env var for sibling services)
# The backend is at a fixed URL: https://cordon-backend-u5l4.onrender.com
cat > dist/config.js <<'EOF'
// Written by build.sh on deployment
window.CORDON_API_URL = "https://cordon-backend-u5l4.onrender.com";
EOF

echo "Frontend built successfully. Backend URL: https://cordon-backend-u5l4.onrender.com"
