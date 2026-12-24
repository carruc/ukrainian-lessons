#!/bin/bash
# One-click launcher for Soloveiko (Соловейко) on macOS / Linux
# Double-click this file on a MacBook to open the app in your default browser.

set -e
cd "$(dirname "$0")"

PORT=8765
URL="http://localhost:${PORT}"

echo "🌻 Starting Soloveiko (Соловейко) — Ukrainian Lessons..."
echo "   Opening ${URL} in your browser."
echo "   Close this window when you're done studying."
echo ""

# Open browser shortly after server starts
(sleep 1 && (open "$URL" 2>/dev/null || xdg-open "$URL" 2>/dev/null || true)) &

if command -v python3 >/dev/null 2>&1; then
  exec python3 -m http.server "$PORT" --bind 127.0.0.1
elif command -v python >/dev/null 2>&1; then
  exec python -m http.server "$PORT" --bind 127.0.0.1
else
  echo "Python 3 is required to serve the app locally."
  exit 1
fi
