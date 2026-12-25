#!/usr/bin/env bash
# Entry point for GitHub Codespaces. Shows the Google login window until the
# profile is signed in, then serves the web app.
#   cloud/codespace.sh         start if needed, then follow the output
#   cloud/codespace.sh login   force a new Google login
set -euo pipefail
cd "$(dirname "$0")/.."

LOG=/tmp/codespace.log
PID_FILE=/tmp/codespace.pid

port_url() {
  if [ -n "${CODESPACE_NAME:-}" ]; then
    echo "https://${CODESPACE_NAME}-$1.${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN:-app.github.dev}"
  else
    echo "http://localhost:$1"
  fi
}

# The login window and the scraper share one profile, so they run one at a time.
worker() {
  local base_url
  base_url="$(port_url 6080)"
  if [ "${1:-}" = login ]; then
    LOGIN_BASE_URL="$base_url" bash cloud/login-browser.sh
  fi
  echo "檢查 Google 登入狀態..."
  until node cloud/check-login.js; do
    LOGIN_BASE_URL="$base_url" bash cloud/login-browser.sh
    echo "檢查 Google 登入狀態..."
  done
  printf '\n  已登入。打開這個網址抓取評論:\n  %s\n\n' "$(port_url 3000)"
  exec node server.js
}

is_running() {
  [ -f "$PID_FILE" ] && grep -qs codespace-worker "/proc/$(cat "$PID_FILE")/environ"
}

if [ "${1:-}" = worker ]; then
  worker "${2:-}"
fi

if [ "${1:-}" = login ] && is_running; then
  kill -TERM -- "-$(cat "$PID_FILE")" || true
  while is_running; do sleep 0.2; done
fi

if ! is_running; then
  # Runs in its own session, so closing the browser tab does not stop it.
  WORKER_TAG=codespace-worker setsid nohup bash cloud/codespace.sh worker "${1:-}" >"$LOG" 2>&1 </dev/null &
  echo $! >"$PID_FILE"
fi
exec tail -n +1 -F "$LOG"
