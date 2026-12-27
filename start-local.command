#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
echo "Starting 3D Globe Travel Studio locally..."

open_browser() {
  local url="$1"
  if command -v open >/dev/null 2>&1; then
    (sleep 1 && open "$url") &
  elif command -v xdg-open >/dev/null 2>&1; then
    (sleep 1 && xdg-open "$url") &
  fi
}

if command -v node >/dev/null 2>&1; then
  open_browser "http://localhost:8080"
  exec node server.js
elif command -v python3 >/dev/null 2>&1; then
  open_browser "http://localhost:8080/standalone/3D-Globe-Travel-Studio.html"
  exec python3 -m http.server 8080 --bind 127.0.0.1
else
  open_browser "./standalone/3D-Globe-Travel-Studio.html"
fi
