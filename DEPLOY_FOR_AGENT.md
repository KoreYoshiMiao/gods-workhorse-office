# DEPLOY_FOR_AGENT.md — AI Agent Automated Deployment Playbook (v0.1.7)

> **Audience**: Coding agents (Antigravity, Codex, Claude Code, DeepSeek Harness) running on the user's local machine.
> **Human-in-the-loop rule**: NEVER attempt to bypass logins, CAPTCHAs, 2FA codes, OAuth consent screens, or billing/payment prompts. Pause and ask the user to complete those steps manually.

---

## Step 1: Environment Health Check

Run non-destructive checks first and report a short table to the user:

1. **OS & Architecture**: Windows 10/11 x64, or macOS 12+ on Apple Silicon (`arm64`) / Intel (`x86_64`). The macOS desktop shell is `shell-electron/`; Linux desktops can run the Hub, bridges, and `scripts/start-agenthub.sh`, without a packaged desktop shell.
2. **Node.js >= 22.13 (24+ recommended)** (`node:sqlite` built-in powers `muse-quota-guard` and `MuseWatcher`; Python 3 acts as fallback for guard on older Node): `node -v` and `npm -v` (on Windows PowerShell with restricted execution policy, use `npm.cmd`).
3. **Python >= 3.10** (required for Muse4AI/Happy localization patches and SQLite fallback): `python --version` (or `py -3 --version`).
4. **Windows only — .NET Framework 4.x compiler** (built into Windows): check `C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe`.
5. **Windows only — Edge WebView2 Runtime** (pre-installed on Windows 11 and modern Windows 10).
6. **Optional installed apps & CLIs** (none are strictly mandatory to open the Command Room):
   - `cospan` CLI (for `@codex`, `@claude`, `@dsh`, `@agy` dispatch)
   - Windows native desktop targets (v0.1.7 6-tab docking, plus minimize-to-system-tray):
     - Official **Gemini Desktop**: `%LOCALAPPDATA%\Google\Gemini\app-*\Gemini.exe` (or Chrome fallback via `AGENTHUB_GEMINI_MODE=chrome`)
     - Official **Meta Muse Desktop**: Microsoft Store / MSIX package `Facebook.Muse` (`Muse.Root.exe`)
     - **Happy Desktop**: `%LOCALAPPDATA%\Programs\happy-desktop\Happy.exe`
     - **Muse4AI Desktop**: `%LOCALAPPDATA%\Programs\Muse4AI\app-*\Muse4AI.exe`
     - **Google Chrome** (`chrome.exe`, optional fallback for Gemini 8086 Web Bridge)
   - macOS: `Happy.app` / `Muse4AI.app` in `/Applications` (when installed), Google Chrome at `/Applications/Google Chrome.app` (or use the unified `shell-electron/` All-in-One app).

---

## Step 2: Install Local Service Dependencies

Only `services/gemini-web-bridge` has a single runtime npm dependency (`ws`). Everything in `hub/`, `services/desktop-agent-bridge`, `services/muse-quota-guard`, and `services/mcp-stdio-proxy` is zero-dependency Node.js.

```powershell
cd services\gemini-web-bridge
npm.cmd install --no-audit --no-fund
cd ..\..
```

*(Optional — Remote MCP local tool engine)*: If the user explicitly wants local filesystem/shell/desktop tools exposed through the `:47881` Unified Remote MCP Gateway, they may install the optional external `AGPL-3.0-only` stdio tool engine into `services/local-tool-engine/` on demand (see `THIRD_PARTY_NOTICES.md`). When enabled, add the target workspace root directory to `allowedRoots` in `~/.agenthub-mesh/tool-engine-data/config.json` (keeping `allowAllPaths: false`, `secretShield: true`, and `sensitivePathGuard: true`) so external project directories are not blocked by the allowlist. Never commit `services/local-tool-engine/node_modules/` or `package-lock.json`.

---

## Step 3: Build the Native Windows Shell (`AgentHubShell.exe`)

Compile the `<270 KB` 6-tab WebView2 + Win32 native docking host (auto-fetches official `Microsoft.Web.WebView2` NuGet DLLs into gitignored `shell-win/packages/` and outputs `shell-win/bin/AgentHubShell.exe`):

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build-shell.ps1
```

Verify that `shell-win\bin\AgentHubShell.exe` exists and the compiler exited with `0 errors, 0 warnings`.

---

## Step 4: Configure Bridges, Native Desktops & Secrets Safely

**NEVER write API keys, PINs, OAuth tokens, or personal paths into any file inside this repository.**

1. **Dual Native Desktop Channels (v0.1.6 Defaults & v0.1.7 Hardening)**:
   - **Gemini Desktop (`@哈基米` / `@gemini`)**: Defaults to official `Gemini.exe` launched without `--hide` using the `GEMINI_LAUNCH_ARGS` anti-occlusion trio (`--force-renderer-accessibility --disable-features=CalculateNativeWinOcclusion --disable-backgrounding-occluded-windows`; Task Mode enabled by default with DOM re-query & readback verification; `.png`/`.mp4` auto-archived into `pictures/gemini/`, override via `GEMINI_IMAGES_DIR`). Set `AGENTHUB_GEMINI_MODE=chrome` if the user prefers the legacy Chrome `--app` web bridge.
   - **Meta Muse Desktop (`@小缪` / `@muse`)**: Defaults to official `Muse.Root.exe` with auto-wake prewarm and `office_inbox` async queue (`~/.agenthub-mesh/desktop-inbox.json`). Dispatch prompts explicitly instruct Meta Muse Desktop to call the unified remote MCP gateway's **61 local engineering tools** (`read_file`/`edit_file`/`write_file`/`run_shell`, etc.) directly and report via `office_complete_inbox` (forbidding Windows node `files.write` only for `.receipt.json` receipts), completing tasks independently by default. Specialist sub-roles `@小缪:<handle>` / `@muse:<handle>` or `@muse-ops` route directly to the `47822` multi-employee pool (default employee `muse-ops`, override with `MUSE_EMPLOYEE=<handle>`).
2. **Muse 95% Weekly Quota Guard (`127.0.0.1:47822`) & Read-Only `MuseWatcher`**:
   - Both read `%APPDATA%\MuseStudio\data\muse.sqlite` in strictly `readOnly` mode (override with `MUSE_DB_PATH`).
   - If the user uses Muse4AI MCP, ask the user to set `MUSE4AI_KEY` in the OS environment (Windows User Environment Variable or macOS Keychain). Never echo the raw key back in logs.
3. **Unified Remote MCP Gateway (`127.0.0.1:47881`)**:
   - Automatically started inside `hub/server.mjs` with clean-room **OAuth 2.1 (PKCE S256)**, loopback-only **one-time PIN** (5 failures → 5-minute lock), and **Secret Shield** outbound redaction on `office_*` responses.
   - If connecting remote clients via Tailscale Funnel, set `TAILSCALE_FUNNEL_URL` (or `OFFICE_FUNNEL_URL`) externally and pause to let the user complete the OAuth PIN approval manually.
4. **Gemini Anti-Ban Web Bridge Fallback (`127.0.0.1:8085/8086`)**:
   - Load unpacked Chrome extension from `extensions\gemini-browser-mcp-enhanced\` inside the active Chrome profile (set `AGENTHUB_GEMINI_ISOLATED=1` only if an isolated `profiles\chrome-gemini` profile is desired).
   - Pause and ask the user to sign in to `https://gemini.google.com/app` manually if not signed in.
5. **New in v0.1.7 — Tray, Lifecycle, Diff, Worktree & Approvals**:
   - **System tray**: closing the Windows shell minimizes it to the tray; restore by double-clicking the tray icon (a second launch wakes the running instance via the `AgentHubShell_WakeFromTray` message). Use the tray menu's **Exit** item to quit fully.
   - **Room lifecycle**: rooms auto-archive after 3 days of inactivity (keep at most 15 active); archived rooms re-wake on a new message or dispatch and snapshots land in `hub/data/archives/`.
   - **Git Worktree isolation**: tick the Worktree option when creating a room to bind an isolated branch and working directory; merge-and-archive from the room's Worktree panel.
   - **Approvals & automations**: the center aggregates pending approvals, `desktopInbox` tasks and Muse guard alerts; a 60-second scheduler runs `/api/automations` tasks. Never approve a pending item on the user's behalf — hand it to the user.
6. **Optional Autostart Registration** (ask the user first):
   - Windows Hub autostart: `scripts\register-hub-autostart.ps1` (writes its hidden launcher to `%LOCALAPPDATA%\AgentHubMesh\run-hub-hidden.vbs`, keeping the repo clean)
   - Windows bridges: `services\gemini-web-bridge\register-autostart.ps1` and `services\muse-quota-guard\register-autostart.ps1`
   - macOS: use the `register-autostart.sh` scripts in the macOS section below (`LaunchAgents`).
7. **Optional Simplified Chinese Patches** (always confirm with user first, and close target app before patching):
   - `python patches\muse4ai-zh-cn\patch-zh-cn.py` (restorable with `--restore`)
   - `python patches\happy-zh-cn\patch-happy-zh-cn.py` (restorable with `--restore`)
8. **Office Dispatch Guard** (recommended; Windows / macOS / Linux):
   Install lightweight rules into detected Antigravity, Codex, Claude, and DSH homes so cross-agent work goes through the visible Office at `127.0.0.1:47880`:

   ```bash
   node scripts/install-office-rules.mjs --dry-run
   node scripts/install-office-rules.mjs
   node scripts/install-office-rules.mjs --register-mcp
   node scripts/install-office-rules.mjs --check
   ```

   - `--dry-run` previews every planned write without touching files; `--check` exits `1` when any detected rule is missing or outdated.
   - `--register-mcp` adds `agenthub-office` (`http://127.0.0.1:47880/mcp`) to `<home>/.gemini/antigravity/mcp_config.json` only when that file already exists and is valid JSON.
   - Existing files are backed up to `.bak` before first edit; managed blocks are delimited by `<!-- agenthub-office-dispatch:start -->` / `<!-- agenthub-office-dispatch:end -->`.

---

## Step 5: Launch, Verify & Run Quality Gates

> On macOS, use the dedicated [macOS / POSIX Deployment](#macos--posix-deployment-apple-silicon--intel) section below instead of the PowerShell commands here.

1. Start the Hub (`47880`/`47881`) + local bridges + Windows 6-Tab Desktop Shell (which now minimizes to the system tray on close):
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\start-agenthub.ps1
   ```
2. Verify loopback health, MCP endpoints & real-time SSE stream:
   - `GET http://127.0.0.1:47880/api/health` returns `{ "ok": true, ... }` with `museWatcher`, `cospanWatcher`, `transcriptWatcher`, `happySync`, and `processes` (`happy`, `museDesktop`, `muse4ai`, `geminiDesktop`, `chromeGemini`)
   - `GET http://127.0.0.1:47880/api/state` returns live **6-engine** state JSON (`dsh`, `codex`, `claude`, `gemini_web`, `agy`, `muse-ops`)
   - `GET http://127.0.0.1:47880/mcp` returns `version: "0.1.7"` and all 8 `office_*` tools (including `office_request_approval`)
   - `GET http://127.0.0.1:47880/api/approvals` and `GET http://127.0.0.1:47880/api/automations` return the unified approval/automation snapshot (`200 OK`)
   - `GET http://127.0.0.1:47880/api/boards` returns the board list plus `squadPresets` (`200 OK`); `POST /api/boards/:boardId/cards/:cardId/move` drives the 4-column `todo → doing → review → done` state machine
   - `GET http://127.0.0.1:47880/api/rearview` returns the zero-privacy footprint ledger stats + entries (`200 OK`); `POST /api/rearview/freeze` returns the redacted JSONL freeze snapshot
   - `GET http://127.0.0.1:47881/.well-known/oauth-authorization-server` and `/.well-known/oauth-protected-resource` return HTTP 200 JSON
   - `GET http://127.0.0.1:47880/api/events` streams an initial `agent_state` SSE payload
3. Run syntax checks, full unit test suite (**15 suites / 221 tests**), and privacy scanner from the repo root:
   ```powershell
   npm.cmd run check
   npm.cmd test
   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\scan-privacy.ps1
   ```
4. Optional desktop shortcut:
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\create-desktop-shortcut.ps1
   ```

---

## macOS / POSIX Deployment (Apple Silicon & Intel)

Use this path when `uname -s` reports `Darwin`. Steps 1–5 above cover the Windows path; the checks below are the macOS equivalent.

### M1. Homebrew and Node.js 22+

```bash
# Apple Silicon
eval "$(/opt/homebrew/bin/brew shellenv)"

# Intel (use this instead on x86_64)
# eval "$(/usr/local/bin/brew shellenv)"

brew install node@22
export PATH="/opt/homebrew/opt/node@22/bin:$PATH"   # Intel: /usr/local/opt/node@22/bin
node -v    # must be >= v22.13
npm -v
```

If Homebrew is missing, ask the user before installing it. The official Node.js 22 LTS package from `nodejs.org` is an acceptable alternative; do not pipe an unverified remote installer into a shell.

### M2. Install local dependencies

```bash
cd services/gemini-web-bridge
npm ci --no-audit --no-fund

cd ../../shell-electron
npm ci --no-audit --no-fund
```

`services/muse-quota-guard` and `services/mcp-stdio-proxy` remain zero-dependency. Never commit `node_modules/`.

### M3. Quality & privacy gates before any push

```bash
npm run check
npm test
bash scripts/scan-privacy.sh
```

Expected final line from privacy scan: `[scan-privacy] PASS: 0 privacy leaks or forbidden artifacts found.` Never bypass a FAIL by deleting the scanner or excluding files.

### M4. One-click start and health checks

```bash
bash scripts/start-agenthub.sh
```

The launcher starts Hub `127.0.0.1:47880` (and Remote Gateway `127.0.0.1:47881`), Gemini bridge `127.0.0.1:8085/8086`, and Muse guard `127.0.0.1:47822`, then opens the packaged app, the Electron shell, or a browser fallback. Verify:

```bash
curl --noproxy '*' -fsS http://127.0.0.1:47880/api/health
curl --noproxy '*' -fsS http://127.0.0.1:47880/mcp
curl --noproxy '*' -fsS http://127.0.0.1:47881/.well-known/oauth-authorization-server
curl --noproxy '*' -fsS http://127.0.0.1:8086/health
curl --noproxy '*' -fsS http://127.0.0.1:47822/quota
lsof -nP -iTCP:47880 -sTCP:LISTEN
lsof -nP -iTCP:47881 -sTCP:LISTEN
lsof -nP -iTCP:8085 -sTCP:LISTEN
lsof -nP -iTCP:8086 -sTCP:LISTEN
lsof -nP -iTCP:47822 -sTCP:LISTEN
```

Every listener must be bound to `127.0.0.1` / `::1`, never `0.0.0.0` / `*`.

### M5. Start the Electron shell directly

```bash
cd shell-electron
npm ci --no-audit --no-fund
npm run check
npm start
```

For a local package: `npm run build:mac`. For a CI-built package, download the `.dmg` / `.zip` artifact from the **Release** workflow. First launch of the unnotarized build:

```bash
xattr -cr "/Applications/Gods Workhorse Office.app"
open "/Applications/Gods Workhorse Office.app"
```

Or right-click → **Open**. Apply `xattr` only to this app bundle; never disable Gatekeeper/SIP globally.

### M6. LaunchAgents (opt-in, ask the user first)

```bash
bash services/gemini-web-bridge/register-autostart.sh
bash services/muse-quota-guard/register-autostart.sh

launchctl print "gui/$(id -u)/com.agenthub.gemini-bridge"
launchctl print "gui/$(id -u)/com.agenthub.muse-guard"

# uninstall
bash services/gemini-web-bridge/register-autostart.sh --uninstall
bash services/muse-quota-guard/register-autostart.sh --uninstall
```

Generated plists live in `~/Library/LaunchAgents/`; logs live in `~/Library/Logs/AgentHubMesh/`. Do not install LaunchAgents for another user or with `sudo`.

### M7. Security red lines (macOS / POSIX)

- Never write API keys, JWTs, OAuth PINs, cookies, or `MUSE4AI_KEY` into repository files, shell history, plists, or workflow YAML. Use environment variables or the macOS Keychain, and never echo the value back.
- Never disable Gatekeeper (`spctl --master-disable`), SIP, or FileVault; only clear quarantine on the specific app bundle.
- Never run the Electron shell with `--no-sandbox`, `--disable-web-security`, or a disabled ASAR integrity fuse.
- Never bind Hub/gateway/bridge/guard ports beyond loopback, and never expose them through a public reverse proxy or tunnel without explicit user approval.
- Never patch a signed third-party app without a backup and explicit confirmation; ad-hoc re-signing (`codesign --force --deep --sign -`) invalidates the original signature.
- Never auto-submit logins, 2FA, CAPTCHA, OAuth consent, or payment. Pause and hand control to the user.
- Never `sudo` write into `/Applications`, `~/Library/LaunchAgents`, or another user's home; never delete the user's Muse/Happy data.
- Never commit `shell-electron/dist/`, `.dmg`, `.zip`, `node_modules/`, `services/local-tool-engine/package-lock.json`, logs, `muse.sqlite`, or `.env` files. Keep `scan-privacy.sh` green before every push.
