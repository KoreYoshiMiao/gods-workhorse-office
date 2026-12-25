#!/usr/bin/env bash
# Pre-push privacy and forbidden-artifact scanner for agenthub-mesh.
# Bash parity with scripts/scan-privacy.ps1:
#   - excluded directories, forbidden extensions/backups, handoff file
#   - hardcoded Windows / macOS user paths (placeholder-aware)
#   - legacy private workspace paths
#   - API keys / JWTs, private Tailscale domains, CGNAT addresses
# Exits 0 when clean, 1 when any finding is reported.
set -uo pipefail

SCRIPT_DIR="$(CDPATH='' cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
REPO_ROOT="${1:-$(CDPATH='' cd -- "$SCRIPT_DIR/.." && pwd -P)}"

if [ ! -d "$REPO_ROOT" ]; then
  printf '[scan-privacy] ERROR: repository root not found: %s\n' "$REPO_ROOT" >&2
  exit 2
fi

cd "$REPO_ROOT" || exit 2

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/scan-privacy.XXXXXX")"
LIST_FILE="$TMP_DIR/files.txt"
FINDINGS_FILE="$TMP_DIR/findings.txt"
: > "$FINDINGS_FILE"
findings_count=0
scanned_files=0

trap 'rm -rf "$TMP_DIR"' EXIT

# Same exclusions as the PowerShell scanner (generic names prune at any depth).
find . \
  \( \
    -name .git -o \
    -name node_modules -o \
    -name __pycache__ -o \
    -name profiles -o \
    -name pictures -o \
    -path ./shell-win/bin -o \
    -path ./shell-win/packages -o \
    -path ./shell-electron/dist -o \
    -path ./shell-electron/out -o \
    -path ./shell-electron/release -o \
    -path ./shell-electron/.cache -o \
    -path ./shell-electron/embedded -o \
    -path ./hub/data -o \
    -path ./scripts/run-hub-hidden.vbs \
  \) -prune -o -type f -print > "$LIST_FILE"

record() {
  local rel="$1" line_no="$2" name="$3" text="$4"
  local snippet
  snippet="$(printf '%s' "$text" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')"
  if [ "${#snippet}" -gt 120 ]; then
    snippet="$(printf '%s' "$snippet" | cut -c1-120)..."
  fi
  printf '%s:%s\t%s\t%s\n' "$rel" "$line_no" "$name" "$snippet" >> "$FINDINGS_FILE"
  findings_count=$((findings_count + 1))
}

# The scanners and hub/lib/plugins.mjs legitimately carry the detection
# patterns themselves; ignore those definition lines only.
skip_definition_line() {
  local rel="$1" text="$2"
  case "$rel" in
    scripts/scan-privacy.sh|scripts/scan-privacy.ps1|hub/lib/plugins.mjs) ;;
    *) return 1 ;;
  esac
  case "$text" in
    *"scan_rule"*|*"scan_user_path_rule"*|*"Pattern"*=*|*"re.compile"*|*"REGEX"*|*"_RE ="*) return 0 ;;
  esac
  return 1
}

grep_lines() {
  local rel="$1" flags="$2" regex="$3"
  if [ -n "$flags" ]; then
    grep -nE -I "$flags" -- "$regex" "$rel" 2>/dev/null || true
  else
    grep -nE -I -- "$regex" "$rel" 2>/dev/null || true
  fi
}

scan_simple_rule() {
  local rel="$1" name="$2" flags="$3" regex="$4" skip_files="${5:-}"
  local hit line_no text
  case " $skip_files " in
    *" $rel "*) return 0 ;;
  esac
  while IFS= read -r hit; do
    [ -n "$hit" ] || continue
    line_no="${hit%%:*}"
    text="${hit#*:}"
    case "$line_no" in
      ''|*[!0-9]*) continue ;;
    esac
    skip_definition_line "$rel" "$text" && continue
    record "$rel" "$line_no" "$name" "$text"
  done < <(grep_lines "$rel" "$flags" "$regex")
}

scan_user_path_rule() {
  local rel="$1" name="$2" flags="$3" regex="$4" allow_shared_runner="$5"
  local hit line_no text segment found
  local placeholders=" <username> <user> yourname your_name username example demo user {{user_name}} "
  while IFS= read -r hit; do
    [ -n "$hit" ] || continue
    line_no="${hit%%:*}"
    text="${hit#*:}"
    case "$line_no" in
      ''|*[!0-9]*) continue ;;
    esac
    skip_definition_line "$rel" "$text" && continue
    found=0
    while IFS= read -r segment; do
      [ -n "$segment" ] || continue
      segment="${segment##*sers}"
      segment="${segment#/}"
      segment="${segment#\\}"
      segment="$(printf '%s' "$segment" | tr '[:upper:]' '[:lower:]')"
      case "$segment" in
        ''|'<'*|'{'*) continue ;;
      esac
      case "$placeholders" in
        *" $segment "*) continue ;;
      esac
      if [ "$allow_shared_runner" = "1" ]; then
        if [ "$segment" = "shared" ] || [ "$segment" = "runner" ]; then
          continue
        fi
      fi
      found=1
    done < <(printf '%s\n' "$text" | grep -oE -- "$regex" 2>/dev/null || true)
    if [ "$found" = "1" ]; then
      record "$rel" "$line_no" "$name" "$text"
    fi
  done < <(grep_lines "$rel" "$flags" "$regex")
}

while IFS= read -r rel; do
  [ -n "$rel" ] || continue
  rel="${rel#./}"
  base="${rel##*/}"
  lower_base="$(printf '%s' "$base" | tr '[:upper:]' '[:lower:]')"
  lower_rel="$(printf '%s' "$rel" | tr '[:upper:]' '[:lower:]')"

  if [ "$lower_rel" = "handoff_next_session.md" ]; then
    record "$rel" 1 "Temporary handoff file must be removed before public push" "$base"
    continue
  fi

  case "$lower_base" in
    *.*) ext="${lower_base##*.}" ;;
    *) ext="" ;;
  esac

  case "$ext" in
    log|asar|sqlite|sqlite3|db|zip|exe|msi|pyc|dmg)
      record "$rel" 1 "Forbidden artifact/binary/backup file" "$base"
      continue
      ;;
  esac

  case "$lower_base" in
    *.bak|*.bak[-_.]*)
      record "$rel" 1 "Forbidden artifact/binary/backup file" "$base"
      continue
      ;;
  esac

  case "$ext" in
    png|ico|jpg|jpeg|webp|gif|woff|woff2|ttf|eot|dll|nupkg) continue ;;
  esac

  scanned_files=$((scanned_files + 1))

  # Windows hardcoded user path (case-insensitive, optional backslash).
  scan_user_path_rule "$rel" "Hardcoded Windows user path" "-i" \
    '(^|[^A-Za-z0-9_])[A-Za-z]:\\?[Uu]sers[/\\][A-Za-z0-9._<>{}-]+' "0"
  # macOS hardcoded user path (/Users/<name>), placeholder/shared/runner ignored.
  scan_user_path_rule "$rel" "Hardcoded macOS user path" "" \
    '/[Uu]sers/[A-Za-z0-9._<>{}-]+' "1"
  # Legacy private workspace path (same exemptions as the PowerShell scanner).
  scan_simple_rule "$rel" "Legacy private workspace path" "-i" \
    '(^|[^A-Za-z0-9_])[Dd]:[\\/]+(AgentHub|digital-brain)' \
    'scripts/scan-privacy.ps1 hub/lib/plugins.mjs'
  # Common API keys and JWTs.
  scan_simple_rule "$rel" "Potential API key / token" "" \
    '(sk-[A-Za-z0-9]{16,}|AIza[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|eyJ[A-Za-z0-9_-]{12,}[.][A-Za-z0-9_-]{12,}[.][A-Za-z0-9_-]{12,})'
  # Private Tailscale domain.
  scan_simple_rule "$rel" "Private Tailscale domain" "-i" \
    '(^|[^A-Za-z0-9_])[A-Za-z0-9-]+[.]ts[.]net([^A-Za-z0-9_]|$)'
  # Tailscale CGNAT range (100.64/10) addresses.
  scan_simple_rule "$rel" "Tailscale / CGNAT IP" "" \
    '(^|[^0-9A-Za-z_])100[.](6[4-9]|[7-9][0-9]|1[0-1][0-9]|12[0-7])[.][0-9]{1,3}[.][0-9]{1,3}([^0-9A-Za-z_]|$)'
done < "$LIST_FILE"

printf '[scan-privacy] Scanned %s files in %s\n' "$scanned_files" "$REPO_ROOT"

if [ "$findings_count" -eq 0 ]; then
  printf '[scan-privacy] PASS: 0 privacy leaks or forbidden artifacts found.\n'
  exit 0
fi

printf '[scan-privacy] FAIL: %s issue(s) found:\n' "$findings_count"
while IFS=$'\t' read -r location rule snippet; do
  printf '  %s [%s] %s\n' "$location" "$rule" "$snippet"
done < "$FINDINGS_FILE"
exit 1
