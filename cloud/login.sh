#!/usr/bin/env bash
# Run on the cloud host. Pauses the scraper, opens the login browser, then
# verifies the login and starts the scraper again.
set -euo pipefail
cd "$(dirname "$0")/.."

docker compose up -d --wait tailscale
docker compose stop mcp
trap 'docker compose up -d mcp' EXIT

docker compose run --rm login || true
docker compose run --rm login node cloud/check-login.js
