# macOS Adaptation & Unified Electron Shell Design Spec

**Date:** 2026-12-15  
**Base Version:** AgentHub Mesh v0.1.2 (`gods-workhorse-office`)  
**Target Platforms:** macOS (`arm64` Apple Silicon + `x86_64` Intel) & Windows 10/11 (100% backward compatible)

## 1. Intent & Strategy
Bring **God's Workhorse Office (AgentHub Mesh)** to macOS with a true all-in-one native desktop experience where users operate the Command Room, built-in Chromium browser (Gemini Web + bridge), Happy, and Muse inside a single native app window — without fighting macOS cross-process window-docking restrictions.

Because development occurs on Windows without a local Mac on hand, adopting an **Electron (`WebContentsView`) unified desktop shell (`shell-electron/`)** gives two major advantages:
1. **Live local validation on Windows**: 90%+ of UI, multi-tab Chromium views, Gemini bridge injection, Happy embedding, and Phase 2 Muse4AI module integration can be run and interactively verified directly on Windows.
2. **Automated macOS packaging via CI**: GitHub Actions `macos-latest` builds, syntax-checks, privacy-scans, and packages macOS `.dmg` / `.zip` artifacts (`arm64` + `x86_64`).

Existing Windows lightweight shell (`shell-win/`, `<270KB` WinForms + WebView2) remains **100% intact and untouched**.

## 2. Two-Phase Roadmap

### Phase 1: Cross-Platform Core + Unified Electron Shell + macOS CI
1. **Cross-platform Node backend & services**:
   - `hub/lib/plugins.mjs`: `darwin` process probing (`ps`/`pgrep`/`lsof`), app path probing (`/Applications/*.app`, `~/Applications/*.app`, Homebrew paths), `stopByPort` (`lsof`/`kill`), `openFolder` (`open`), `autostart` (`LaunchAgents`), `privacyScan` (including `/Users/<realname>` detection).
   - `hub/server.mjs` & `services/mcp-stdio-proxy/proxy.mjs`: cross-platform `MUSE4AI_KEY` lookup (env + macOS Keychain fallback alongside Windows `reg.exe`).
   - `hub/lib/happy-config.mjs`: macOS `~/.happy` / `~/Library/Application Support/Happy` support and `/Users/<name>` sanitization.
   - `services/muse-quota-guard/guard-proxy.mjs`: cross-platform `muse.sqlite` discovery (`~/Library/Application Support/MuseStudio/data/muse.sqlite` on macOS, `~/.config/MuseStudio/data/muse.sqlite` on Linux, `%APPDATA%\MuseStudio\data\muse.sqlite` on Windows).
2. **macOS native scripts, LaunchAgents, & localization patches**:
   - `scripts/start-agenthub.sh`: one-click launcher (starts Hub 47880, Gemini Bridge 8085/8086, Muse Guard 47822 with loopback proxy immunity, launches `shell-electron` or falls back to browser).
   - `scripts/scan-privacy.sh`: POSIX bash parity with `scripts/scan-privacy.ps1` (also detects hardcoded `/Users/<name>` paths and excludes `shell-electron/dist`, `shell-electron/out`, `shell-electron/release`).
   - `services/gemini-web-bridge/register-autostart.sh` & `services/muse-quota-guard/register-autostart.sh`: `~/Library/LaunchAgents/com.agenthub.*.plist` install/uninstall scripts.
   - `patches/happy-zh-cn/patch-happy-zh-cn.py` & `patches/muse4ai-zh-cn/patch-zh-cn.py`: macOS `.app/Contents/Resources/app.asar` discovery, macOS binary ASAR fuse detection, and post-patch `codesign --force --deep --sign -` warning/helper.
3. **Frontend Host Bridge Abstraction (`ui/panels.js`, `ui/app.js`, `ui/index.html`)**:
   - Support Windows WebView2 (`window.chrome?.webview`), unified Electron shell (`window.agenthubShell`), and pure browser fallback gracefully.
   - Platform-aware copy (avoid hardcoding `AgentHubShell.exe` when running in Electron or on macOS).
4. **Unified Electron Shell (`shell-electron/`)**:
   - Multi-tab native window using Electron `WebContentsView`:
     - **Command Room & Plugins**: renders `http://127.0.0.1:47880/?shell=1&host=electron` in the main view.
     - **Gemini Web Tab**: built-in Chromium `WebContentsView` (`partition: "persist:gemini"`) with navigation bar (back/forward/reload/URL + "Open in System Chrome" fallback for Google auth edge cases), sanitized Chrome User-Agent (removes `Electron/`), and automatic preload injection bridging `gemini.google.com` directly to `ws://127.0.0.1:8085` (zero manual Chrome extension install).
     - **Happy Tab**: built-in `WebContentsView` (`partition: "persist:happy"`) loading Happy Web (`https://app.happy.engineering`, overrideable via `AGENTHUB_HAPPY_URL`), automatically injecting `patches/happy-zh-cn/happy-zh-cn.js` Simplified Chinese overlay, plus optional local `happy` daemon status/launch.
     - **Muse Tab (Phase 1)**: built-in `WebContentsView` (`partition: "persist:muse"`) for Meta Muse Studio web workspace (`AGENTHUB_MUSE_URL`, default `https://muse.meta.ai`) + external Muse4AI launch/status button + live 95% quota guard bar.
   - Auto-bootstraps local Node services (`hub`, `gemini-bridge`, `muse-guard`) when not already listening on loopback, cleaning up only processes it spawned on quit.
   - Native macOS application menu & tray/dock polish; `electron-builder` config for macOS `.dmg`/`.zip` (`arm64` + `x86_64`, ad-hoc signing when no Apple Developer ID is configured) and Windows portable build.
5. **CI & Docs**:
   - `.github/workflows/ci.yml`: `windows-latest` + `macos-latest` matrix running `npm run check`, script syntax checks (`pwsh` / `bash -n`), privacy scan (`scan-privacy.ps1` / `scan-privacy.sh`), Python patch `py_compile`, and `shell-electron` lint/syntax + build verification.
   - Update `README_zh.md`, `README.md`, `DEPLOY_FOR_AGENT.md`, `docs/TESTING_GUIDE.md` (including Mac first-run `xattr -cr` checklist).

### Phase 2: Source-Level Integration of Muse4AI (MIT)
- Fetch and dissect `andrew-babo/muse4ai` (MIT) at build/integration time (keeping Git free of third-party binaries).
- Refactor its Electron main-process REST/MCP server, Meta Muse session manager, preload bridge (with isolated `muse4ai:*` IPC namespace), and renderer UI (with 2,386-entry `patches/muse4ai-zh-cn/zh-cn.json` compiled in directly) into an embedded module inside `shell-electron/`.
- Verify live end-to-end on Windows (UI + login + MCP/REST + 95% quota guard reading unified `muse.sqlite` path), then verify macOS `arm64`/`x86_64` packaging on GitHub Actions `macos-latest`.

## 3. Global Constraints
- **Zero Windows regressions**: `shell-win/` untouched; all Windows scripts and CI checks remain green.
- **Strict privacy & zero third-party binaries in Git**: verified by both `scripts/scan-privacy.ps1` and `scripts/scan-privacy.sh`.
- **Loopback security**: all local services bind strictly to `127.0.0.1` with proxy env immunity.
- **MIT compliance**: retain full upstream MIT attributions in `THIRD_PARTY_NOTICES.md`.
