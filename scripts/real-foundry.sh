#!/usr/bin/env bash
# Runs your own licensed copy of Foundry on this computer, with a new world each time.
# Never use it in CI, and never commit or publish anything from $cache: it holds Foundry itself and your licence.
#   FOUNDRY_SYSTEM=swade|dnd5e|pf2e scripts/real-foundry.sh start | stop      (swade if you leave it out)
set -euo pipefail

name=foundry-mcp-e2e
port=30300
world=mcp-e2e
system="${FOUNDRY_SYSTEM:-swade}"
case "$system" in
  swade) system_version=6.0.4 system_zip="https://gitlab.com/peginc/swade/-/releases/v6.0.4/downloads/swade-v6.0.4.zip" ;;
  dnd5e) system_version=6.1.2 system_zip="https://github.com/foundryvtt/dnd5e/releases/download/release-6.1.2/dnd5e-release-6.1.2.zip" ;;
  pf2e) system_version=8.7.2 system_zip="https://github.com/foundryvtt/pf2e/releases/download/pf2e-8.7.2/system.zip" ;;
  *) echo "FOUNDRY_SYSTEM must be swade, dnd5e or pf2e" >&2; exit 2 ;;
esac
importer=6.1.2
cache="${FOUNDRY_E2E_CACHE:-$HOME/.cache/foundryvtt-client-mcp}"
app="$cache/app/resources/app"
data="$cache/data"

stop() {
  # A clean stop, or Foundry leaves its data folder locked.
  docker stop --time 15 "$name" >/dev/null 2>&1 || true
  docker rm "$name" >/dev/null 2>&1 || true
}

# add <folder> <manifest> <zip url>: download a system or module once.
add() {
  if [ -f "$data/Data/$1/$2" ]; then return; fi
  tmp="$(mktemp -d "$cache/download.XXXX")"
  curl -sSfL "$3" -o "$tmp/package.zip"
  mkdir -p "$data/Data/$1"
  unzip -q "$tmp/package.zip" -d "$data/Data/$1"
  rm -r "$tmp"
}

start() {
  if [ ! -f "$app/main.mjs" ]; then
    echo "Download Foundry (Linux) from your foundryvtt.com account and unzip it into $cache/app" >&2
    exit 1
  fi
  add "systems/$system" system.json "$system_zip"
  add modules/dd-import module.json "https://github.com/moo-man/FVTT-DD-Import/releases/download/$importer/uvtt-import.zip"

  stop
  rm -rf "$data/Config/options.json.lock" "$data/Data/worlds/$world"
  mkdir -p "$data/Data/worlds/$world"
  version="$(node -p 'const r = require(process.argv[1]).release; `${r.generation}.${r.build}`' "$app/package.json")"
  cat >"$data/Data/worlds/$world/world.json" <<JSON
{ "id": "$world", "title": "The Rusty Lantern", "system": "$system", "systemVersion": "$system_version", "coreVersion": "$version",
  "compatibility": { "minimum": "14", "verified": "14" }, "version": "1.0.0" }
JSON

  # The fixed hostname matters: Foundry ties the signed licence to it.
  docker run -d --name "$name" --hostname "$name" --label foundryvtt-client-mcp=e2e \
    --user "$(id -u):$(id -g)" --memory 2g --cap-drop ALL --security-opt no-new-privileges \
    -p "127.0.0.1:$port:$port" -v "$app:/app:ro" -v "$data:/data" -w /app \
    node:26-trixie-slim node main.mjs --port="$port" --dataPath=/data --noupnp --noupdate --world="$world" >/dev/null

  for _ in $(seq 60); do
    case "$(curl -s -o /dev/null -w '%{redirect_url}' "http://localhost:$port/" || true)" in
      */join) echo "Foundry $version is ready at http://localhost:$port"; return ;;
      */license) echo "Enter your licence key at http://localhost:$port/license, then run this again." >&2; exit 1 ;;
    esac
    if [ "$(docker inspect -f '{{.State.Running}}' "$name")" != true ]; then break; fi
    sleep 1
  done
  docker logs --tail 20 "$name" >&2
  exit 1
}

case "${1:-}" in
  start) start ;;
  stop) stop ;;
  *) echo "usage: $0 start|stop" >&2; exit 2 ;;
esac
