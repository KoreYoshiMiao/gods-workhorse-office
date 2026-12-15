#!/usr/bin/env bash
# AgentHub Mesh one-click launcher for macOS (also works on Linux desktops).
# Starts the hub, Gemini bridge and Muse guard on loopback only, waits for the
# health endpoint, then opens the desktop shell / browser front end.
set -euo pipefail

SCRIPT_DIR="$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
REPO_ROOT="$(CDPATH='' cd -- "$SCRIPT_DIR/.." && pwd -P)"

log() { printf '[agenthub] %s\n' "$*"; }
warn() { printf '[agenthub] WARN: %s\n' "$*" >&2; }
die() { printf '[agenthub] ERROR: %s\n' "$*" >&2; exit 1; }

# ---------------------------------------------------------------------------
# Log directory (macOS / Linux)
# ---------------------------------------------------------------------------
if [ "$(uname -s)" = "Darwin" ]; then
  LOG_DIR="$HOME/Library/Logs/AgentHubMesh"
else
  LOG_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/agenthub-mesh/logs"
fi
mkdir -p "$LOG_DIR"

# ---------------------------------------------------------------------------
# Node.js >= 22
# ---------------------------------------------------------------------------
if ! command -v node >/dev/null 2>&1; then
  die "Node.js was not found on PATH. Install Node.js >= 22 from https://nodejs.org/ and run this script again."
fi
NODE_BIN="$(command -v node)"
NODE_VERSION="$("$NODE_BIN" -p 'process.versions.node' 2>/dev/null || true)"
if [ -z "$NODE_VERSION" ]; then
  die "Node.js at $NODE_BIN could not be executed. Reinstall Node.js >= 22 from https://nodejs.org/."
fi
NODE_MAJOR="${NODE_VERSION%%.*}"
case "$NODE_MAJOR" in
  ''|*[!0-9]*) die "Could not parse the Node.js version string: $NODE_VERSION" ;;
esac
if [ "$NODE_MAJOR" -lt 22 ]; then
  die "Node.js >= 22 is required, but v$NODE_VERSION was found at $NODE_BIN. Upgrade from https://nodejs.org/ and run this script again."
fi
log "Node.js v$NODE_VERSION detected ($NODE_BIN)."

# ---------------------------------------------------------------------------
# Dependencies
# ---------------------------------------------------------------------------
ensure_node_modules() {
  local dir="$1"
  [ -f "$dir/package.json" ] || return 0
  [ -d "$dir/node_modules" ] && return 0
  if ! command -v npm >/dev/null 2>&1; then
    die "npm was not found on PATH; cannot install dependencies in $dir."
  fi
  log "Installing Node.js dependencies in $dir ..."
  if ! ( cd "$dir" && npm install --no-audit --no-fund ); then
    die "npm install failed in $dir."
  fi
  log "Dependencies installed in $dir."
}

ensure_node_modules "$REPO_ROOT/services/gemini-web-bridge"
ensure_node_modules "$REPO_ROOT/services/muse-quota-guard"

# ---------------------------------------------------------------------------
# Loopback must never go through a system proxy
# ---------------------------------------------------------------------------
add_loopback_hosts() {
  local value="$1" item
  for item in 127.0.0.1 localhost ::1; do
    case ",$value," in
      *",$item,"*) ;;
      *) value="${value:+$value,}$item" ;;
    esac
  done
  printf '%s' "$value"
}

NO_PROXY="$(add_loopback_hosts "${NO_PROXY:-}")"
no_proxy="$(add_loopback_hosts "${no_proxy:-}")"
export NO_PROXY no_proxy

# ---------------------------------------------------------------------------
# Port probing: lsof, then nc, then a tiny node connect
# ---------------------------------------------------------------------------
port_is_open() {
  local port="$1"
  if command -v lsof >/dev/null 2>&1; then
    lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1 && return 0
    return 1
  fi
  if command -v nc >/dev/null 2>&1; then
    nc -z -w 1 127.0.0.1 "$port" >/dev/null 2>&1 && return 0
    return 1
  fi
  "$NODE_BIN" -e '
    const net = require("net");
    const socket = net.connect(Number(process.argv[1]), "127.0.0.1");
    socket.on("connect", () => { socket.destroy(); process.exit(0); });
    socket.on("error", () => process.exit(1));
    setTimeout(() => process.exit(1), 800);
  ' "$port" >/dev/null 2>&1
}

# ---------------------------------------------------------------------------
# Background service starter
# ---------------------------------------------------------------------------
start_service() {
  local name="$1" workdir="$2" entry="$3" port="$4" clear_proxy="$5"
  if port_is_open "$port"; then
    log "$name is already listening on 127.0.0.1:$port."
    return 0
  fi
  if [ ! -f "$workdir/$entry" ]; then
    warn "$name entry not found: $workdir/$entry"
    return 0
  fi
  local stdout_log="$LOG_DIR/$name.out.log"
  local stderr_log="$LOG_DIR/$name.err.log"
  if [ "$clear_proxy" = "1" ]; then
    (
      cd "$workdir"
      unset HTTP_PROXY HTTPS_PROXY ALL_PROXY http_proxy https_proxy all_proxy
      NODE_USE_ENV_PROXY=0 nohup "$NODE_BIN" "$entry" >"$stdout_log" 2>"$stderr_log" &
    )
  else
    (
      cd "$workdir"
      nohup "$NODE_BIN" "$entry" >"$stdout_log" 2>"$stderr_log" &
    )
  fi
  sleep 0.4
  if port_is_open "$port"; then
    log "$name started on 127.0.0.1:$port (log: $stdout_log)."
  else
    warn "$name did not open 127.0.0.1:$port yet; check $stderr_log"
  fi
}

log "Logs: $LOG_DIR"
start_service "hub" "$REPO_ROOT/hub" "server.mjs" 47880 "0"
start_service "gemini-bridge" "$REPO_ROOT/services/gemini-web-bridge" "bridge-daemon.mjs" 8085 "1"
start_service "muse-guard" "$REPO_ROOT/services/muse-quota-guard" "guard-proxy.mjs" 47822 "1"

# ---------------------------------------------------------------------------
# Wait for the hub health endpoint (max 8 seconds)
# ---------------------------------------------------------------------------
wait_for_hub() {
  local url="http://127.0.0.1:47880/api/health"
  local deadline=$((SECONDS + 8))
  while [ "$SECONDS" -lt "$deadline" ]; do
    if command -v curl >/dev/null 2>&1; then
      if curl --noproxy '*' -fsS -m 1 -o /dev/null "$url"; then
        return 0
      fi
    else
      if "$NODE_BIN" -e '
        const url = process.argv[1];
        fetch(url, { signal: AbortSignal.timeout(1000) })
          .then((response) => process.exit(response.ok ? 0 : 1))
          .catch(() => process.exit(1));
      ' "$url" >/dev/null 2>&1; then
        return 0
      fi
    fi
    sleep 0.25
  done
  return 1
}

if wait_for_hub; then
  log "Hub health check passed (http://127.0.0.1:47880/api/health)."
else
  warn "Hub health endpoint did not respond within 8 seconds; launching the front end anyway."
fi

# ---------------------------------------------------------------------------
# Front end: packaged app > Electron dev shell > Chrome --app > system browser
# ---------------------------------------------------------------------------
launch_packaged_app() {
  local base name app
  for base in \
    "$REPO_ROOT/shell-electron/dist/mac" \
    "$REPO_ROOT/shell-electron/dist/mac-arm64" \
    "$REPO_ROOT/shell-electron/dist/mac-x64" \
    "/Applications" \
    "$HOME/Applications"; do
    for name in "AgentHub Mesh.app" "AgentHubMesh.app"; do
      app="$base/$name"
      if [ -d "$app" ]; then
        log "Launching packaged macOS app: $app"
        open "$app"
        return 0
      fi
    done
  done
  return 1
}

launch_electron_dev() {
  local electron="$REPO_ROOT/shell-electron/node_modules/.bin/electron"
  [ -f "$REPO_ROOT/shell-electron/package.json" ] || return 1
  [ -d "$REPO_ROOT/shell-electron/node_modules" ] || return 1
  [ -x "$electron" ] || return 1
  log "Launching Electron shell from shell-electron ..."
  (
    cd "$REPO_ROOT/shell-electron"
    nohup "$electron" . >>"$LOG_DIR/shell-electron.log" 2>&1 &
  )
  return 0
}

find_chrome() {
  local candidate
  if [ "$(uname -s)" = "Darwin" ]; then
    candidate="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    [ -x "$candidate" ] && { printf '%s' "$candidate"; return 0; }
    return 1
  fi
  for candidate in google-chrome google-chrome-stable chromium chromium-browser; do
    if command -v "$candidate" >/dev/null 2>&1; then
      command -v "$candidate"
      return 0
    fi
  done
  return 1
}

if launch_packaged_app; then
  :
elif launch_electron_dev; then
  :
elif CHROME_BIN="$(find_chrome)"; then
  log "Launching Google Chrome app window (--app)."
  nohup "$CHROME_BIN" --app=http://127.0.0.1:47880 >>"$LOG_DIR/chrome.log" 2>&1 &
else
  if [ "$(uname -s)" = "Darwin" ]; then
    log "Opening http://127.0.0.1:47880 in the default browser."
    open "http://127.0.0.1:47880"
  elif command -v xdg-open >/dev/null 2>&1; then
    log "Opening http://127.0.0.1:47880 in the default browser."
    xdg-open "http://127.0.0.1:47880" >/dev/null 2>&1 &
  else
    warn "No desktop front end found. Open http://127.0.0.1:47880 manually."
  fi
fi

log "AgentHub Mesh is ready."
