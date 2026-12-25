#!/usr/bin/env bash
# Runs inside the "login" container: shows a normal Chromium window over noVNC
# so the owner can sign in to Google. Ends when the browser is closed.
set -euo pipefail

export DISPLAY=:99
SCREEN=1280x900
chromium_path="$(node -p 'require("playwright").chromium.executablePath()')"

# The scraper and this browser must never use the profile at the same time.
# cloud/login.sh stops the scraper first, so any lock left here is stale.
rm -f "$PROFILE_DIR"/Singleton{Lock,Cookie,Socket}

umask 077
password="$(node -p 'require("crypto").randomBytes(4).toString("hex")')"
printf '%s\n' "$password" > /tmp/vnc-password

Xvfb "$DISPLAY" -screen 0 "${SCREEN}x24" -nolisten tcp >/tmp/xvfb.log 2>&1 &
for _ in $(seq 50); do
  [ -S /tmp/.X11-unix/X99 ] && break
  sleep 0.1
done

x11vnc -display "$DISPLAY" -localhost -rfbport 5900 -passwdfile /tmp/vnc-password \
  -forever -shared -quiet >/tmp/x11vnc.log 2>&1 &
websockify --web /usr/share/novnc 127.0.0.1:6080 127.0.0.1:5900 >/tmp/websockify.log 2>&1 &

# --password-store=basic matches Playwright, so the scraper can read the cookies.
"$chromium_path" --user-data-dir="$PROFILE_DIR" --password-store=basic \
  --no-sandbox --no-first-run --no-default-browser-check \
  --lang=zh-TW --window-position=0,0 --window-size="${SCREEN/x/,}" \
  "${LOGIN_START_URL:-https://accounts.google.com/ServiceLogin?hl=zh-TW&continue=https%3A%2F%2Fwww.google.com%2Fmaps}" \
  >/tmp/chromium.log 2>&1 &
browser=$!

# SIGTERM makes Chromium exit before it saves new cookies, so close its windows
# the way a user would instead.
close_browser() {
  local window
  for window in $(xdotool search --onlyvisible --class chrom); do
    xdotool windowfocus "$window" key --window 0 ctrl+shift+w || true
  done
}
trap close_browser INT TERM

cat <<MSG

  Open:     https://${PUBLIC_HOST}:8443/vnc.html?autoconnect=true&resize=scale
            (only devices signed in to your Tailscale network can reach it)
  Password: ${password}

  Sign in to Google, then close the browser window (or press Ctrl+C here).

MSG

while kill -0 "$browser" 2>/dev/null; do
  wait "$browser" || true
done
