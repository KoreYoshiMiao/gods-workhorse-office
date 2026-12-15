#!/usr/bin/env bash
# Install / uninstall the AgentHub Muse quota guard as a macOS LaunchAgent.
#
#   ./register-autostart.sh             install and start
#   ./register-autostart.sh --uninstall stop and remove
#
# The agent keeps guard-proxy.mjs alive on 127.0.0.1:47822 (forwarding to the
# local Muse endpoint on 127.0.0.1:47821), with loopback traffic excluded from
# any proxy.
set -euo pipefail

LABEL="com.agenthub.muse-guard"
LOG_NAME="muse-guard"
DAEMON_FILE="guard-proxy.mjs"

SCRIPT_DIR="$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
DAEMON_PATH="$SCRIPT_DIR/$DAEMON_FILE"
PLIST_DIR="$HOME/Library/LaunchAgents"
PLIST_PATH="$PLIST_DIR/$LABEL.plist"
LOG_DIR="$HOME/Library/Logs/AgentHubMesh"

log() { printf '[%s] %s\n' "$LABEL" "$*"; }
die() { printf '[%s] ERROR: %s\n' "$LABEL" "$*" >&2; exit 1; }

UNINSTALL=0
for arg in "$@"; do
  case "$arg" in
    --uninstall|-u) UNINSTALL=1 ;;
    --help|-h)
      printf 'Usage: %s [--uninstall]\n' "$(basename "$0")"
      exit 0
      ;;
    *)
      die "Unknown argument: $arg (use --uninstall or --help)"
      ;;
  esac
done

[ "$(uname -s)" = "Darwin" ] || die "This installer targets macOS LaunchAgents only."
UID_NUM="$(id -u)"
DOMAIN="gui/$UID_NUM"

if [ "$UNINSTALL" = "1" ]; then
  launchctl bootout "$DOMAIN/$LABEL" >/dev/null 2>&1 || \
    launchctl unload -w "$PLIST_PATH" >/dev/null 2>&1 || true
  if [ -f "$PLIST_PATH" ]; then
    rm -f "$PLIST_PATH"
    log "Removed $PLIST_PATH"
  else
    log "No plist installed at $PLIST_PATH"
  fi
  log "Uninstalled $LABEL."
  exit 0
fi

[ -f "$DAEMON_PATH" ] || die "Daemon not found: $DAEMON_PATH"
NODE_BIN="$(command -v node || true)"
[ -n "$NODE_BIN" ] || die "node was not found on PATH. Install Node.js >= 22 from https://nodejs.org/."
[ -x "$NODE_BIN" ] || die "node is not executable: $NODE_BIN"
NODE_BIN="$(CDPATH='' cd -- "$(dirname -- "$NODE_BIN")" && pwd -P)/$(basename -- "$NODE_BIN")"

mkdir -p "$PLIST_DIR" "$LOG_DIR"

xml_escape() {
  printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'
}

NODE_XML="$(xml_escape "$NODE_BIN")"
DAEMON_XML="$(xml_escape "$DAEMON_PATH")"
WORKDIR_XML="$(xml_escape "$SCRIPT_DIR")"
OUT_XML="$(xml_escape "$LOG_DIR/$LOG_NAME.out.log")"
ERR_XML="$(xml_escape "$LOG_DIR/$LOG_NAME.err.log")"

cat > "$PLIST_PATH" <<PLIST_EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE_XML</string>
    <string>$DAEMON_XML</string>
  </array>
  <key>WorkingDirectory</key>
  <string>$WORKDIR_XML</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>EnvironmentVariables</key>
  <dict>
    <key>NODE_USE_ENV_PROXY</key>
    <string>0</string>
    <key>NO_PROXY</key>
    <string>127.0.0.1,localhost,::1</string>
    <key>no_proxy</key>
    <string>127.0.0.1,localhost,::1</string>
  </dict>
  <key>StandardOutPath</key>
  <string>$OUT_XML</string>
  <key>StandardErrorPath</key>
  <string>$ERR_XML</string>
</dict>
</plist>
PLIST_EOF

chmod 644 "$PLIST_PATH"

if command -v plutil >/dev/null 2>&1; then
  plutil -lint "$PLIST_PATH" >/dev/null || die "Generated plist failed validation: $PLIST_PATH"
fi

# Replace any previous instance, then load with the modern API and fall back
# to the legacy unload/load pair on older macOS releases.
launchctl bootout "$DOMAIN/$LABEL" >/dev/null 2>&1 || \
  launchctl unload -w "$PLIST_PATH" >/dev/null 2>&1 || true

if launchctl bootstrap "$DOMAIN" "$PLIST_PATH" >/dev/null 2>&1; then
  launchctl enable "$DOMAIN/$LABEL" >/dev/null 2>&1 || true
  launchctl kickstart -k "$DOMAIN/$LABEL" >/dev/null 2>&1 || true
elif launchctl load -w "$PLIST_PATH" >/dev/null 2>&1; then
  log "Loaded with the legacy launchctl interface."
else
  die "launchctl could not load $PLIST_PATH"
fi

log "Installed $PLIST_PATH"
log "Node:    $NODE_BIN"
log "Daemon:  $DAEMON_PATH"
log "Logs:    $LOG_DIR/$LOG_NAME.out.log"
log "         $LOG_DIR/$LOG_NAME.err.log"
log "Runs at login and keeps the guard alive (127.0.0.1:47822 -> 127.0.0.1:47821)."
