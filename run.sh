#!/usr/bin/env sh
# Start MyAuto Email on macOS / Linux, then open http://127.0.0.1:5050
cd "$(dirname "$0")"
[ -d node_modules ] || npm install --omit=dev
exec node dev-server.mjs
