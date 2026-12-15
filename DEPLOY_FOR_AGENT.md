# DEPLOY_FOR_AGENT.md — AI Agent Automated Deployment Playbook

> **Audience**: Coding agents (Antigravity, Codex, Claude Code, DeepSeek Harness) running on the user's local machine.
> **Human-in-the-loop rule**: NEVER attempt to bypass logins, CAPTCHAs, 2FA codes, OAuth consent screens, or billing/payment prompts. Pause and ask the user to complete those steps manually.

---

## Step 1: Environment Health Check

Run non-destructive checks first and report a short table to the user:

1. **OS & Architecture**: Windows 10/11 x64, or macOS 12+ on Apple Silicon (`arm64`) / Intel (`x86_64`). The macOS desktop shell is `shell-electron/`; Linux desktops can run the Hub, bridges, and `scripts/start-agenthub.sh`, but no packaged desktop shell is provided.
2. **Node.js >= 22.13 (24+ recommended)** (`node:sqlite` built-in for `muse-quota-guard`; if on Node 20/22 without `node:sqlite`, Python 3 is required as fallback): `node -v` and `npm -v`
3. **Python >= 3.10** (required for Muse4AI/Happy localization patches and as SQLite fallback on older Node): `python --version` (or `py -3 --version`)
4. **Windows only — .NET Framework 4.x compiler** (built into Windows): check `C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe`
5. **Windows only — Edge WebView2 Runtime** (pre-installed on Windows 11 and modern Windows 10)
6. **Optional installed apps & CLIs** (none are strictly mandatory to open the Command Room):
   - `cospan` CLI (for `@codex`, `@dsh`, `@agy` dispatch)
   - Windows: `Happy.exe` (`%LOCALAPPDATA%\Programs\happy-desktop\Happy.exe`), `Muse4AI.exe` (`%LOCALAPPDATA%\Programs\Muse4AI\app-*\Muse4AI.exe`), Google Chrome (`chrome.exe`)
   - macOS: `Happy.app` / `Muse4AI.app` in `/Applications` (when installed), Google Chrome at `/Applications/Google Chrome.app`

---

## Step 2: Install Local Service Dependencies

Only `services/gemini-web-bridge` has a single npm dependency (`ws`). Everything else in `hub/`, `services/muse-quota-guard`, and `services/mcp-stdio-proxy` is zero-dependency Node.js.

```powershell
cd services\gemini-web-bridge
npm install
cd ..\..
```

---

## Step 3: Build the Native Windows Shell (`AgentHubShell.exe`)

Compile the `<2 MB` WebView2 + Win32 docking host (auto-fetches official `Microsoft.Web.WebView2` NuGet DLLs into gitignored `shell-win/packages/` and outputs `shell-win/bin/AgentHubShell.exe`):

```powershell
powershell -ExecutionPolicy Bypass -File scripts\build-shell.ps1
```

Verify that `shell-win\bin\AgentHubShell.exe` exists and the compiler exited with `0` errors.

---

## Step 4: Configure Optional Bridges & Secrets Safely

**NEVER write API keys or tokens into any file inside this repository.**

1. **Muse 95% Weekly Quota Guard (`127.0.0.1:47822`)**:
   - Reads `%APPDATA%\MuseStudio\data\muse.sqlite` in read-only mode (override with `MUSE_DB_PATH` if custom).
   - If the user uses Muse4AI MCP, ask the user to set their Muse API key in the OS environment (`MUSE4AI_KEY`; Windows User Environment Variable, or macOS shell environment / Keychain). Never echo the raw key back in logs.
2. **Gemini Anti-Ban Shared Bridge (`127.0.0.1:8085/8086`)**:
   - Load unpacked Chrome extension (`v1.2.1`) from `extensions\gemini-browser-mcp-enhanced\` inside your active Chrome profile (the desktop shell defaults to reusing your active Chrome profile's login & extensions; set `AGENTHUB_GEMINI_ISOLATED=1` only if you want an isolated `profiles\chrome-gemini` profile).
   - Pause and ask the user to sign in to `https://gemini.google.com/app` manually if not already signed in.
   - Note on Muse4AI employee handle: `@小缪` defaults to employee `muse-ops` (override with `MUSE_EMPLOYEE=<handle>` if you created a different employee handle in Muse4AI).
3. **Optional Autostart Registration** (ask the user first):
   - Windows: `services\gemini-web-bridge\register-autostart.ps1` and `services\muse-quota-guard\register-autostart.ps1`
   - macOS: use the `register-autostart.sh` scripts in the macOS section below (`LaunchAgents`).
4. **Optional Simplified Chinese Patches** (always confirm with user first, and close target app before patching):
   - `python patches\muse4ai-zh-cn\patch-zh-cn.py` (restorable with `--restore`)
   - `python patches\happy-zh-cn\patch-happy-zh-cn.py` (restorable with `--restore`)
5. **Office Dispatch Guard** (recommended; Windows / macOS / Linux):
   Install lightweight rules into detected Antigravity, Codex, and DSH homes so cross-agent work goes through the visible Office at `127.0.0.1:47880` instead of bypassing it with `cospan.mjs`:

   ```bash
   node scripts/install-office-rules.mjs --dry-run
   node scripts/install-office-rules.mjs
   node scripts/install-office-rules.mjs --register-mcp
   node scripts/install-office-rules.mjs --check
   ```

   - `--dry-run` previews every planned write without touching files. `--check` exits `1` when any detected rule is missing or out of date.
   - `--register-mcp` adds an `agenthub-office` HTTP MCP entry (`http://127.0.0.1:47880/mcp`) to `<home>/.gemini/antigravity/mcp_config.json` only when that file already exists and is valid JSON. Restart Antigravity afterward.
   - Existing files are copied to `.bak` before the first change. The managed block is delimited by `<!-- agenthub-office-dispatch:start -->` and `<!-- agenthub-office-dispatch:end -->`, so user content is preserved.
   - Detection covers `~/.gemini`, `~/.codex` (or `CODEX_HOME`), `~/.dsh`, and `~/.config/dsh`. Use `--force` only when the user wants rules created for absent agent homes, and rerun the installer after moving the repository.
   - While the health endpoint is online, the rules prefer `office_dispatch` MCP or `scripts/office-dispatch.mjs --cwd ...`; direct low-level dispatch is allowed only when port 47880 is offline.

---

## Step 5: Launch & Verify

> On macOS, use the dedicated [macOS / POSIX Deployment](#macos--posix-deployment-apple-silicon--intel) section below instead of the PowerShell commands here.

1. Start the Hub + local bridges + Windows Desktop Shell:
   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\start-agenthub.ps1
   ```
2. Verify loopback health & real-time SSE stream:
   - `GET http://127.0.0.1:47880/api/health` returns `{ "ok": true, ... }`
   - `GET http://127.0.0.1:47880/api/state` returns live 5-engine state JSON
   - `GET http://127.0.0.1:47880/api/events` streams an initial `agent_state` SSE payload
   - `GET http://127.0.0.1:47880/api/plugins` returns plugin cards
3. Optional desktop shortcut:
   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\create-desktop-shortcut.ps1
   ```
4. If the user intends to fork/push modifications, ALWAYS run the privacy scanner first:
   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\scan-privacy.ps1
   ```

---

## macOS / POSIX Deployment (Apple Silicon & Intel)

Use this path when `uname -s` reports `Darwin`. Steps 1–5 above cover the Windows path; the checks below are the macOS equivalent. The Hub, bridges, and guard already run cross-platform; the `.dmg` and the unified Electron shell must still be verified on a real Mac.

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

`services/muse-quota-guard` and `services/mcp-stdio-proxy` remain zero-dependency. If `shell-electron/package-lock.json` is absent, use `npm install --no-audit --no-fund`; never commit `node_modules/`.

### M3. Privacy gate before any push

```bash
bash scripts/scan-privacy.sh
```

Expected final line: `[scan-privacy] PASS: 0 privacy leaks or forbidden artifacts found.` Never bypass a FAIL by deleting the scanner or excluding files.

### M4. One-click start and health checks

```bash
bash scripts/start-agenthub.sh
```

The launcher starts Hub `127.0.0.1:47880`, Gemini bridge `127.0.0.1:8085/8086`, and Muse guard `127.0.0.1:47822`, then opens the packaged app, the Electron shell, or a browser fallback. Verify:

```bash
curl --noproxy '*' -fsS http://127.0.0.1:47880/api/health
curl --noproxy '*' -fsS http://127.0.0.1:8086/health
curl --noproxy '*' -fsS http://127.0.0.1:47822/quota
lsof -nP -iTCP:47880 -sTCP:LISTEN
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
npm start                 # if package.json defines a start script
# fallback:
./node_modules/.bin/electron .
```

For a local package: `npm run build:mac`. For a CI-built package, download the `.dmg` / `.zip` artifact from the **Release macOS** workflow. First launch of the unnotarized build:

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

- Never write API keys, JWTs, cookies, or `MUSE4AI_KEY` into repository files, shell history, plists, or workflow YAML. Use environment variables or the macOS Keychain, and never echo the value back.
- Never disable Gatekeeper (`spctl --master-disable`), SIP, or FileVault; only clear quarantine on the specific app bundle.
- Never run the Electron shell with `--no-sandbox`, `--disable-web-security`, or a disabled ASAR integrity fuse.
- Never bind Hub/bridge/guard ports beyond loopback, and never expose them through a public reverse proxy or tunnel without explicit user approval.
- Never patch a signed third-party app without a backup and explicit confirmation; ad-hoc re-signing (`codesign --force --deep --sign -`) invalidates the original signature.
- Never auto-submit logins, 2FA, CAPTCHA, OAuth consent, or payment. Pause and hand control to the user.
- Never `sudo` write into `/Applications`, `~/Library/LaunchAgents`, or another user's home; never delete the user's Muse/Happy data.
- Never commit `shell-electron/dist/`, `.dmg`, `.zip`, `node_modules/`, logs, `muse.sqlite`, or `.env` files. Keep `scan-privacy.sh` green before every push.
