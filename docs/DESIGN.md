# God's Workhorse Office · AgentHub Mesh v0.1.6 — Architecture & Design Specification

## 1. Vision & Scope

**God's Workhorse Office** (`上帝的牛马办公室`, repo: `gods-workhorse-office` / `agenthub-mesh`) unifies **six AI engines** — **Codex (`@codex`)**, **Antigravity (`@agy` / `@反重力`)**, **DeepSeek Harness (`@dsh` / `@大肥鱼`)**, **Claude Code (`@claude` / `@cc`)**, **Gemini (`@哈基米` / `@gemini`, Desktop default + 8086 Web fallback)**, and **Meta Muse (`@小缪` / `@muse`, Desktop default + 47822 Muse4AI multi-employee pool)** — inside a single cross-platform desktop workbench with:

- **Strict `@mention` Zero-Broadcast Routing + Bidirectional Loop Protection** (`traceId` / `hopCount` / `visitedEngines`)
- **Dual Native Desktop Collaboration (`v0.1.6` default primary channel)** alongside seamless web/pool fallbacks
- **Unified Remote MCP Gateway (`127.0.0.1:47881`)** with clean-room OAuth 2.1 (PKCE S256), one-time PIN, and Secret Shield outbound redaction
- **Zero-Token Mobile / iPad Command Room** via Happy `Artifacts` KV + SSE
- **Bilingual `中 / EN` UI** with 4 themes (**Light**, **Paper Ink**, **System**, **Dark**), **Act / Plan / Chat** 3-state dispatch modes, and one-click Plugin & Health Hub

---

## 2. Dual-Edition Desktop Shell Architecture

All orchestration, Command Room chat, watchers, mobile sync, remote gateway, and Web UI live in cross-platform Node.js + HTML/CSS/JS (`hub/`, `ui/`, `services/`), paired with two desktop hosts:

### 2.1 Windows Lite Native Host (`shell-win/`, `<270 KB`, 6 Tabs)
Compiled locally in ~1–2s via Windows built-in `csc.exe` + Edge WebView2 (`AgentHubShell.exe`), hosting **6 tabs** in a single native window with **one taskbar icon**:

1. **🧭 总指挥室 (Command Room)**: Multi-agent group chat with workspace (`cwd`) binding, room member selection, quote-reply (`引用回复`), **⚡ 执行 (Act) / 📋 规划 (Plan) / 💬 对话 (Chat)** 3-state mode switcher, and inline image/video lightbox preview.
2. **😊 Happy**: Native borderless Win32 docking of `Happy.exe` + reproducible Simplified Chinese patch (`patches/happy-zh-cn/`, 2,821 strings / 99.56%).
3. **🖥️ Muse 桌面端 (Meta Muse Desktop)**: Native borderless Win32 docking of official Meta Muse Desktop (`Muse.Root.exe`, `WinUIDesktopWin32WindowClass`). Strictly excludes the `100×72` `WS_EX_TOPMOST` floating orb by window class and `WS_CAPTION | WS_THICKFRAME` style bits, never filters `WS_EX_TOOLWINDOW` so docked tracking remains stable, and launches via `explorer.exe shell:AppsFolder\Facebook.Muse_8xx8rvfyw5nnt!App`.
4. **✨ Muse4AI**: Native borderless Win32 docking of `Muse4AI.exe` + reproducible 2,386-entry Simplified Chinese patch (`patches/muse4ai-zh-cn/`), guarded by `127.0.0.1:47822`.
5. **🌐 Gemini 桌面端 (Gemini Desktop)**: Native borderless Win32 docking of official `Gemini.exe` (launched with `--force-renderer-accessibility`), strictly matching exact title `"Gemini"` to exclude the `540×500` `"Google Gemini"` mini window, with 4-tier fallback for hidden/minimized windows. Set `AGENTHUB_GEMINI_MODE=chrome` to roll back to standalone Chrome `--app=https://gemini.google.com/app` (reusing active Chrome profile by default, or isolated `profiles/chrome-gemini` via `AGENTHUB_GEMINI_ISOLATED=1`).
6. **⚙️ 插件与部署库 (Plugins & Deploy Hub)**: Status checks, doctor/start/restart, Chinese patch apply/restore, Happy `happy.toml`/`mcp.toml` hot-config editor with `.bak-*` backups, plus Health Check & Privacy Scan modals.

**Zero-White-Screen & Zero-Leak Win32 Docking Invariants (`WindowDocker.cs` + `MainForm.cs`):**
- Never mutates `GWL_STYLE` (preserving Chromium/WinUI 3 DirectComposition swap chains) and avoids cross-process `SetParent` IME bugs.
- Combines `GWLP_HWNDPARENT`, `WS_EX_TOOLWINDOW`, `SetWindowPos`, `SetWindowRgn`, and `PerMonitorV2` DPI tracking.
- **Resident Background Parking + Minimize/Drag Zero-Leak**: Inactive `Gemini.exe` and `Muse.Root.exe` windows park behind the Office window with `WS_VISIBLE` kept on so renderers and UIA trees stay warm. On `MainForm` minimize (`SetOwnerMinimized(true)`), all docked/parked windows immediately call `SW_HIDE` (never floating orphaned on the desktop); on `LocationChanged` / `SizeChanged` while on any tab (including Command Room), `RefreshGeometry()` keeps parked windows tucked strictly inside the main shell bounds.

### 2.2 macOS & Windows All-in-One Electron 45 Host (`shell-electron/`)
- Unified Electron 45 desktop app for **macOS (Apple Silicon & Intel)** and **Windows** (`Gods Workhorse Office`).
- Embeds source-built localized **Happy Desktop** (auto-downloads & SHA-256 verifies official `happy-agent`) and **Muse4AI** as built-in views plus an integrated **Gemini** browser view with clean Chrome User-Agent and `preload-gemini.cjs` bridge shim.
- Runs embedded Node services via `ELECTRON_RUN_AS_NODE=1` without requiring a separate system Node installation.

---

## 3. Core Subsystems & Data Flow

### 3.1 Hub & Two-Layer Transparent Dispatch (`hub/server.mjs`, `127.0.0.1:47880`)
- Exposes Web UI, REST API (`/api/health`, `/api/state`, `/api/rooms`, `/api/plugins`, `/api/media`), live SSE (`/api/events`), and Streamable HTTP MCP (`http://127.0.0.1:47880/mcp` with 7 `office_*` tools: `office_list_rooms`, `office_create_room`, `office_dispatch`, `office_read_room`, `office_desktop_status`, `office_pull_inbox`, `office_complete_inbox`).
- **Strict `@mention` & Bidirectional Loop Protection**: Messages without `@` wake 0 engines. Every dispatch carries `traceId`, `hopCount` (cap `MAX_DISPATCH_HOPS = 3`), and `visitedEngines`; re-dispatching to an already-visited engine or exceeding hop limit is rejected with a clear receipt.
- **Sub-Role Routing**: Bare `@小缪` / `@muse` routes to Meta Muse Desktop; `@muse-ops` / `@小缪员工` / `@多员工` and specialist sub-roles `@小缪:<handle>` / `@muse:<handle>` route directly to the `47822` guarded multi-employee pool. Bare `@哈基米` / `@gemini` routes to Gemini Desktop (auto-degrading to `8086` web bridge if unavailable); `@网页gemini` / `@gemini_web` targets `8086` directly.
- **Passive Watchers**:
  - `CospanWatcher` (`hub/lib/cospan-watcher.mjs`): 3s `cwd`-scoped mirroring for external `cospan` jobs.
  - `TranscriptWatcher` (`hub/lib/transcript-watcher.mjs`): mirrors multi-agent sessions automatically into dedicated rooms.
  - `MuseWatcher` (`hub/lib/muse-watcher.mjs`): passive read-only `node:sqlite` (`DatabaseSync(..., { readOnly: true })`) observer of `%APPDATA%\MuseStudio\data\muse.sqlite`; builds first-boot baseline without replaying history, mirrors new external `employee_tasks` and radar `employee_files` (`memory/YYYY-MM-DD.md`, `workspace/hotspot-radar/daily-brief/*.md` via SHA-256) into **「📡 Muse 雷达与任务」** and syncs live to Happy mobile.

### 3.2 Dual Native Desktop Bridge (`services/desktop-agent-bridge/`)
- **`bridge.mjs` + `uia-driver.ps1`**: Per-target mutex serialization (different targets run in parallel), `Promise.all` concurrent `getDesktopBridgeStatus`, auto-launch / auto-wake (`ensureDesktopAppReady` verifying `uiaActive && inputFound` for Gemini), and atomic file-receipt protocol (`~/.agenthub-mesh/receipts/`).
- **Gemini Desktop Enhancements**:
  - Exact New Chat & Task Mode activation (`^(?:发起新对话|新对话|New chat)$` + `^(?:任务|Task)$` `TogglePattern` retry & polling; hard-fails instead of silently injecting into normal chat mode).
  - Docked-window discovery via Win32 `EnumWindows` (`FindTopWindowByPidAndClass`) so docked `Gemini.exe` windows (whose `Process.MainWindowHandle` becomes `0`) stay 100% detectable.
  - Automatic `.png` / `.jpg` / `.jpeg` / `.webp` / `.mp4` media archiving (`download_media` action + completed-download polling skipping `.crdownload`/`.tmp`/`.part`) into `pictures/gemini/` (overridable via `GEMINI_IMAGES_DIR`) and rendered inline via `/api/media`.
- **Meta Muse Desktop + Async Inbox (`hub/lib/desktop-inbox.mjs`)**:
  - Pre-dispatch wake via `explorer.exe shell:AppsFolder\Facebook.Muse_8xx8rvfyw5nnt!App` + foreground restoration + 5s WebView2 UIA readiness polling.
  - When foreground guard trips or desktop is busy, tasks enqueue atomically in `~/.agenthub-mesh/desktop-inbox.json` for scheduled or manual `office_pull_inbox` / `office_complete_inbox` completion.

### 3.3 Unified Remote MCP Gateway (`127.0.0.1:47881`)
- **`hub/lib/remote-gateway.mjs` + `hub/lib/oauth2-gate.mjs` + `hub/lib/managed-tool-engine.mjs`**:
  - Aggregates the 7 `office_*` tools with an optional, user-installed external stdio tool engine in `services/local-tool-engine/` (cleanly separated from this MIT repo; strictly serializes `desktop_*` calls via resource lock).
  - **Clean-room OAuth 2.1 + PKCE S256**: RFC 9728 / 8414 / 7591 metadata, Dynamic Client Registration, scrypt-hashed **one-time PIN** (loopback-only retrieval, 5 failures → 5-minute lockout), plus per-client SecretPath (`/mcp/c/:clientId/:secret`) and Bearer auth.
  - **Secret Shield Outbound Redaction**: Redacts PEM keys, API keys (`sk-*`, `AIza*`, `gh*_*`, `github_pat_*`), Bearer tokens, and secret assignments from `office_*` responses on both `/mcp` and `/mcp/c/:clientId/:secret` while preserving code identifiers, placeholders, and `type === "image"` base64 payloads.
  - **Tailscale Funnel Integration**: Read-only probing via `TAILSCALE_FUNNEL_URL` / `OFFICE_FUNNEL_URL`; Hub never exposes plaintext credentials.

### 3.4 Zero-Token Mobile / iPad Sync (`hub/lib/happy-sync.mjs`)
- Connects directly to the local `happy-agent` socket/pipe and publishes a self-contained mobile-first web artifact (**「🧭 牛马办公室 · 总指挥室」**) with `assets/icon.png` cover logo.
- Syncs rooms, messages, commander switching, and compressed photo uploads purely over Artifact KV + SSE (`0` extra LLM tokens). Opt-out via `AGENTHUB_HAPPY_SYNC=0`.

---

## 4. Safety, Anti-Ban & Privacy Invariants

- **Loopback Only**: Hub (`47880`), Remote Gateway (`47881`), Gemini Bridge (`8085/8086`), and Muse Guard (`47822`) bind strictly to `127.0.0.1` / `::1`.
- **Zero Plaintext Secrets**: Keys resolve dynamically from OS environment variables / Keychain / Windows Registry (`services/mcp-stdio-proxy/`), never stored in Git or logs.
- **Anti-Ban Discipline**: Gemini Web Bridge enforces concurrency = 1 FIFO queue, 5s cooldown, MV3 `chrome.alarms` keepalive, and zero auto-retries on 429/CAPTCHA.
- **95% Weekly Quota Hard Fuse**: `services/muse-quota-guard/` reads local `muse.sqlite` read-only and blocks all mutating calls at `>= 95%` weekly usage or `additional.usedPercent > 0%` (shared across Meta Muse Desktop and 47822 pool).
- **Automated Verification Gates**:
  - `npm run check`: syntax verification across all 22 core JS/MJS modules;
  - `npm test`: **6 unit test suites / 56 test cases** covering desktop bridge, desktop inbox, Happy sync, MuseWatcher, remote gateway (OAuth + Secret Shield), and TranscriptWatcher;
  - `scripts/scan-privacy.ps1` / `scripts/scan-privacy.sh`: mandatory pre-push zero-leak scan blocking personal paths, keys, JWTs, emails, and forbidden binaries.
