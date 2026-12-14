# DEPLOY_FOR_AGENT.md — AI Agent Automated Deployment Playbook

> **Audience**: Coding agents (Antigravity, Codex, Claude Code, DeepSeek Harness) running on the user's local machine.
> **Human-in-the-loop rule**: NEVER attempt to bypass logins, CAPTCHAs, 2FA codes, OAuth consent screens, or billing/payment prompts. Pause and ask the user to complete those steps manually.

---

## Step 1: Environment Health Check

Run non-destructive checks first and report a short table to the user:

1. **OS & Architecture**: Windows 10/11 x64 (macOS shell is planned for v0.3; `hub/` and `services/` already run cross-platform).
2. **Node.js >= 22.13 (24+ recommended)** (`node:sqlite` built-in for `muse-quota-guard`; if on Node 20/22 without `node:sqlite`, Python 3 is required as fallback): `node -v` and `npm -v`
3. **Python >= 3.10** (required for Muse4AI/Happy localization patches and as SQLite fallback on older Node): `python --version` (or `py -3 --version`)
4. **Windows .NET Framework 4.x compiler** (built into Windows): check `C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe`
5. **Edge WebView2 Runtime** (pre-installed on Windows 11 and modern Windows 10)
6. **Optional installed apps & CLIs** (none are strictly mandatory to open the Command Room):
   - `cospan` CLI (for `@codex`, `@dsh`, `@agy` dispatch)
   - `Happy.exe` (`%LOCALAPPDATA%\Programs\happy-desktop\Happy.exe`)
   - `Muse4AI.exe` (`%LOCALAPPDATA%\Programs\Muse4AI\app-*\Muse4AI.exe`)
   - Google Chrome (`chrome.exe`, for isolated Gemini Web docking)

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
   - If the user uses Muse4AI MCP, ask the user to set their Muse API key in their Windows User Environment Variable `MUSE4AI_KEY` (never echo the raw key back in logs).
2. **Gemini Anti-Ban Shared Bridge (`127.0.0.1:8085/8086`)**:
   - Load unpacked Chrome extension (`v1.2.1`) from `extensions\gemini-browser-mcp-enhanced\` inside your active Chrome profile (the desktop shell defaults to reusing your active Chrome profile's login & extensions; set `AGENTHUB_GEMINI_ISOLATED=1` only if you want an isolated `profiles\chrome-gemini` profile).
   - Pause and ask the user to sign in to `https://gemini.google.com/app` manually if not already signed in.
   - Note on Muse4AI employee handle: `@小缪` defaults to employee `muse-ops` (override with `MUSE_EMPLOYEE=<handle>` if you created a different employee handle in Muse4AI).
3. **Optional Autostart Registration**:
   - Ask the user before registering login tasks via:
     - `services\gemini-web-bridge\register-autostart.ps1`
     - `services\muse-quota-guard\register-autostart.ps1`
4. **Optional Simplified Chinese Patches** (always confirm with user first, and close target app before patching):
   - `python patches\muse4ai-zh-cn\patch-zh-cn.py` (restorable with `--restore`)
   - `python patches\happy-zh-cn\patch-happy-zh-cn.py` (restorable with `--restore`)

---

## Step 5: Launch & Verify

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
