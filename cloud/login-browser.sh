#!/usr/bin/env bash
# Runs inside the container: shows a normal Chromium window over noVNC so the
# owner can sign in to Google. Ends when the browser is closed.
set -euo pipefail

export DISPLAY=:99
SCREEN=1280x900
chromium_path="$(node -p 'require("playwright").chromium.executablePath()')"

# The scraper and this browser must never use the profile at the same time.
# The calling script makes sure of that, so any lock left here is stale.
mkdir -p "$PROFILE_DIR"
rm -f "$PROFILE_DIR"/Singleton{Lock,Cookie,Socket} /tmp/.X99-lock /tmp/.X11-unix/X99
# Do not reopen tabs from the last check, so closing one tab ends the login.
rm -rf "$PROFILE_DIR/Default/Sessions"
trap 'kill $(jobs -p) 2>/dev/null || true' EXIT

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

base_url="${LOGIN_BASE_URL:-https://${PUBLIC_HOST:-localhost}:8443}"
cat <<MSG

  請打開這個網址登入 Google(只有你自己連得到):
  ${base_url}/vnc.html?autoconnect=true&resize=scale#password=${password}

  登入後,關掉畫面裡的瀏覽器分頁,就會自動繼續。
  手機要打字時,點左側小箭頭,再點鍵盤圖示。

MSG

while kill -0 "$browser" 2>/dev/null; do
  wait "$browser" || true
done
