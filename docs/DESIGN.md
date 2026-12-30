# God's Workhorse Office · AgentHub Mesh v0.1.7 — Architecture & Design Specification

## 1. Vision & Scope

**God's Workhorse Office** (`上帝的牛马办公室`, repo: `gods-workhorse-office` / `agenthub-mesh`) unifies **six AI engines** — **Codex (`@codex`)**, **Antigravity (`@agy` / `@反重力`)**, **DeepSeek Harness (`@dsh` / `@大肥鱼`)**, **Claude Code (`@claude` / `@cc`)**, **Gemini (`@哈基米` / `@gemini`, Desktop default + 8086 Web fallback)**, and **Meta Muse (`@小缪` / `@muse`, Desktop default + 47822 Muse4AI multi-employee pool)** — inside a single cross-platform desktop workbench with:

- **Strict `@mention` Zero-Broadcast Routing + Bidirectional Loop Protection** (`traceId` / `hopCount` / `visitedEngines`)
- **Dual Native Desktop Collaboration (`v0.1.6` default primary channel)** alongside seamless web/pool fallbacks
- **Unified Remote MCP Gateway (`127.0.0.1:47881`)** with clean-room OAuth 2.1 (PKCE S256), one-time PIN, and Secret Shield outbound redaction
- **Zero-Token Mobile / iPad Command Room** via Happy `Artifacts` KV + SSE
- **Bilingual `中 / EN` UI** with 4 themes (**Light**, **Paper Ink**, **System**, **Dark**), **Act / Plan / Chat** 3-state dispatch modes, and one-click Plugin & Health Hub
- **v0.1.7 Workbench**: room lifecycle & smart sorting, Git Diff review drawer, Git Worktree isolation, unified approval & scheduled automation center, and minimize-to-system-tray

---

## 2. Dual-Edition Desktop Shell Architecture

All orchestration, Command Room chat, watchers, mobile sync, remote gateway, and Web UI live in cross-platform Node.js + HTML/CSS/JS (`hub/`, `ui/`, `services/`), paired with two desktop hosts:

### 2.1 Windows Lite Native Host (`shell-win/`, `<270 KB`, 6 Tabs)
Compiled locally in ~1–2s via Windows built-in `csc.exe` + Edge WebView2 (`AgentHubShell.exe`), hosting **6 tabs** in a single native window with **one taskbar icon**:

1. **🧭 总指挥室 (Command Room)**: Multi-agent group chat with workspace (`cwd`) binding, room member selection, quote-reply (`引用回复`), **⚡ 执行 (Act) / 📋 规划 (Plan) / 💬 对话 (Chat)** 3-state mode switcher, and inline image/video lightbox preview.
2. **😊 Happy**: Native borderless Win32 docking of `Happy.exe` + reproducible Simplified Chinese patch (`patches/happy-zh-cn/`, 2,821 strings / 99.56%).
3. **🖥️ Muse 桌面端 (Meta Muse Desktop)**: Native borderless Win32 docking of official Meta Muse Desktop (`Muse.Root.exe`, `WinUIDesktopWin32WindowClass`). Strictly excludes the `100×72` `WS_EX_TOPMOST` floating orb by window class and `WS_CAPTION | WS_THICKFRAME` style bits, never filters `WS_EX_TOOLWINDOW` so docked tracking remains stable, and launches via `explorer.exe shell:AppsFolder\Facebook.Muse_8xx8rvfyw5nnt!App`.
4. **✨ Muse4AI**: Native borderless Win32 docking of `Muse4AI.exe` + reproducible 2,386-entry Simplified Chinese patch (`patches/muse4ai-zh-cn/`), guarded by `127.0.0.1:47822`.
5. **🌐 Gemini 桌面端 (Gemini Desktop)**: Native borderless Win32 docking of official `Gemini.exe` (launched without `--hide`, using the `GEMINI_LAUNCH_ARGS` anti-occlusion trio: `--force-renderer-accessibility --disable-features=CalculateNativeWinOcclusion --disable-backgrounding-occluded-windows`), strictly matching exact title `"Gemini"` to exclude the `540×500` `"Google Gemini"` mini window, with 4-tier fallback for hidden/minimized windows. Set `AGENTHUB_GEMINI_MODE=chrome` to roll back to standalone Chrome `--app=https://gemini.google.com/app` (reusing active Chrome profile by default, or isolated `profiles/chrome-gemini` via `AGENTHUB_GEMINI_ISOLATED=1`).
6. **⚙️ 插件与部署库 (Plugins & Deploy Hub)**: Status checks, doctor/start/restart, Chinese patch apply/restore, Happy `happy.toml`/`mcp.toml` hot-config editor with `.bak-*` backups, plus Health Check & Privacy Scan modals.

**Tray & Single-Instance Behavior (v0.1.7)**: Closing the window minimizes `AgentHubShell` to the system tray (`NotifyIcon`); double-click or the tray menu restores it, and the menu's Exit item fully quits. Re-launching the exe posts the `AgentHubShell_WakeFromTray` window message to wake the running tray instance instead of starting a second process.

**Zero-White-Screen & Zero-Leak Win32 Docking Invariants (`WindowDocker.cs` + `MainForm.cs`):**
- Never mutates `GWL_STYLE` (preserving Chromium/WinUI 3 DirectComposition swap chains) and avoids cross-process `SetParent` IME bugs.
- Combines `GWLP_HWNDPARENT`, `WS_EX_TOOLWINDOW`, `SetWindowPos`, `SetWindowRgn`, and `PerMonitorV2` DPI tracking.
- **Resident Background Parking + Minimize/Drag Zero-Leak + External-Show Auto-Undock**: Inactive `Gemini.exe` and `Muse.Root.exe` windows park behind the Office window with `WS_VISIBLE` kept on so renderers and UIA trees stay warm. On `MainForm` minimize (`SetOwnerMinimized(true)`), all docked/parked windows immediately call `SW_HIDE` (never floating orphaned on the desktop); on `LocationChanged` / `SizeChanged` while on any tab (including Command Room), `RefreshGeometry()` keeps parked windows tucked strictly inside the main shell bounds. An **800ms minimize grace period** paired with `ReleaseDockedForExternalShow` guarantees zero leakage while minimized or in the tray, yet automatically undocks any docked app (`Muse.Root`, `Muse4AI`, `Gemini`, `Happy`) if the user opens it externally after 800ms—restoring visibility and its taskbar button by clearing `owner` and `WS_EX_TOOLWINDOW` while preserving `WS_EX_APPWINDOW`, eliminating false crashes.

### 2.2 macOS & Windows All-in-One Electron 45 Host (`shell-electron/`)
- Unified Electron 45 desktop app for **macOS (Apple Silicon & Intel)** and **Windows** (`Gods Workhorse Office`).
- Embeds source-built localized **Happy Desktop** (auto-downloads & SHA-256 verifies official `happy-agent`) and **Muse4AI** as built-in views plus an integrated **Gemini** browser view with clean Chrome User-Agent and `preload-gemini.cjs` bridge shim.
- Runs embedded Node services via `ELECTRON_RUN_AS_NODE=1` without requiring a separate system Node installation.

---

## 3. Core Subsystems & Data Flow

### 3.1 Hub & Two-Layer Transparent Dispatch (`hub/server.mjs`, `127.0.0.1:47880`)
- Exposes Web UI, REST API (`/api/health`, `/api/state`, `/api/rooms`, `/api/plugins`, `/api/media`), live SSE (`/api/events`), and Streamable HTTP MCP (`http://127.0.0.1:47880/mcp` with all 8 `office_*` tools: `office_list_rooms`, `office_create_room`, `office_dispatch`, `office_read_room`, `office_desktop_status`, `office_pull_inbox`, `office_complete_inbox`, `office_request_approval`).
- **Strict `@mention` & Bidirectional Loop Protection**: Messages without `@` wake 0 engines. Every dispatch carries `traceId`, `hopCount` (cap `MAX_DISPATCH_HOPS = 3`), and `visitedEngines`; re-dispatching to an already-visited engine or exceeding hop limit is rejected with a clear receipt.
- **Room Lifecycle & Smart Sorting (`hub/lib/rooms.mjs`)**: `RoomStore` serializes every mutation and orders room summaries by latest activity — the 🧭 Command Room on top, then pinned rooms (newest first), then active rooms (newest first) — with archived rooms sinking to the bottom. Archiving writes a Markdown snapshot into `hub/data/archives/`; `DEFAULT_LIFECYCLE_POLICY` controls auto-archive (`autoArchiveEnabled` / `autoArchiveDays`, 3 days by default), the active-room cap (`maxActiveRooms`, 15), snapshot-on-archive (`autoExportOnArchive`) and an opt-in auto-delete (`autoDeleteArchivedDays: 0`, disabled for safety), while protecting the Command Room, pinned rooms and Muse radar rooms. A new message or dispatch into an archived room unarchives and re-wakes it. Endpoints: `POST /api/rooms/bulk-archive`, `POST /api/rooms/purge-archived`, `POST /api/rooms/:id/archive`, `POST /api/rooms/:id/unarchive`, and `POST /api/rooms/:id/fork` for conversation forking.
- **Sub-Role Routing**: Bare `@小缪` / `@muse` routes to Meta Muse Desktop; `@muse-ops` / `@小缪员工` / `@多员工` and specialist sub-roles `@小缪:<handle>` / `@muse:<handle>` route directly to the `47822` guarded multi-employee pool. Bare `@哈基米` / `@gemini` routes to Gemini Desktop (auto-degrading to `8086` web bridge if unavailable); `@网页gemini` / `@gemini_web` targets `8086` directly.
- **Passive Watchers**:
  - `CospanWatcher` (`hub/lib/cospan-watcher.mjs`): 3s `cwd`-scoped mirroring for external `cospan` jobs.
  - `TranscriptWatcher` (`hub/lib/transcript-watcher.mjs`): mirrors multi-agent sessions automatically into dedicated rooms.
  - `MuseWatcher` (`hub/lib/muse-watcher.mjs`): passive read-only `node:sqlite` (`DatabaseSync(..., { readOnly: true })`) observer of `%APPDATA%\MuseStudio\data\muse.sqlite`; builds first-boot baseline without replaying history, mirrors new external `employee_tasks` and radar `employee_files` (`memory/YYYY-MM-DD.md`, `workspace/hotspot-radar/daily-brief/*.md`) by directly reading and rendering real Markdown bodies read-only from `%APPDATA%\MuseStudio\employees\<id>\blobs\<sha256>` (with path-traversal and binary-detection guards, plus single-line trigger summaries to avoid duplicate metadata bubbles) into **「📡 Muse 雷达与任务」** and syncs live to Happy mobile.

### 3.2 Dual Native Desktop Bridge (`services/desktop-agent-bridge/`)
- **`bridge.mjs` + `uia-driver.ps1`**: Per-target mutex serialization (different targets run in parallel), `Promise.all` concurrent `getDesktopBridgeStatus`, auto-launch / auto-wake (`ensureDesktopAppReady` verifying `uiaActive && inputFound` for Gemini, actively invoking `wake` after 3 consecutive `running: true && uiaActive: false` polls in the wait loop, and fixing hardcoded `running: false` error reporting on failure), and atomic file-receipt protocol (`~/.agenthub-mesh/receipts/`).
- **Gemini Desktop Enhancements**:
  - Unified anti-occlusion launch via `GEMINI_LAUNCH_ARGS` (`--force-renderer-accessibility --disable-features=CalculateNativeWinOcclusion --disable-backgrounding-occluded-windows`, without prewarm `--hide`).
  - `uia-driver.ps1` reliability hardening: non-blocking `ShowWindowAsync` wake, hidden-window detection (`Test-WindowHidden`), prompt injection readback & submit verification (`Test-PromptReadbackMatched`), and DOM re-query for the Task Mode toggle button.
  - Exact New Chat & Task Mode activation (`^(?:发起新对话|新对话|New chat)$` + `^(?:任务|Task)$` `TogglePattern` retry & polling; hard-fails instead of silently injecting into normal chat mode).
  - Docked-window discovery via Win32 `EnumWindows` (`FindTopWindowByPidAndClass`) so docked `Gemini.exe` windows (whose `Process.MainWindowHandle` becomes `0`) stay 100% detectable.
  - Automatic `.png` / `.jpg` / `.jpeg` / `.webp` / `.mp4` media archiving (`download_media` action + completed-download polling skipping `.crdownload`/`.tmp`/`.part`) into `pictures/gemini/` (overridable via `GEMINI_IMAGES_DIR`) and rendered inline via `/api/media`.
- **Meta Muse Desktop + Async Inbox (`hub/lib/desktop-inbox.mjs`)**:
  - Pre-dispatch wake via `explorer.exe shell:AppsFolder\Facebook.Muse_8xx8rvfyw5nnt!App` + foreground restoration + 5s WebView2 UIA readiness polling.
  - Dispatch prompts explicitly instruct Meta Muse Desktop to call the unified remote MCP gateway's **61 local engineering tools** (`read_file`/`edit_file`/`write_file`/`run_shell`, etc.) directly and report completion via `office_complete_inbox` (forbidding Windows node `files.write` only for `.receipt.json` receipts), defaulting to standalone completion without unauthorized cross-engine handoffs.
  - When foreground guard trips or desktop is busy, tasks enqueue atomically in `~/.agenthub-mesh/desktop-inbox.json` for scheduled or manual `office_pull_inbox` / `office_complete_inbox` completion.

### 3.3 Unified Remote MCP Gateway (`127.0.0.1:47881`)
- **`hub/lib/remote-gateway.mjs` + `hub/lib/oauth2-gate.mjs` + `hub/lib/managed-tool-engine.mjs`**:
  - Aggregates all 8 `office_*` tools (including `office_request_approval`) with an optional, user-installed external stdio tool engine in `services/local-tool-engine/` (cleanly separated from this MIT repo; strictly serializes `desktop_*` calls via resource lock).
  - **Clean-room OAuth 2.1 + PKCE S256**: RFC 9728 / 8414 / 7591 metadata, Dynamic Client Registration, scrypt-hashed **one-time PIN** (loopback-only retrieval, 5 failures → 5-minute lockout), plus per-client SecretPath (`/mcp/c/:clientId/:secret`) and Bearer auth.
  - **Secret Shield Outbound Redaction**: Redacts PEM keys, API keys (`sk-*`, `AIza*`, `gh*_*`, `github_pat_*`), Bearer tokens, and secret assignments from `office_*` responses on both `/mcp` and `/mcp/c/:clientId/:secret` while preserving code identifiers, placeholders, and `type === "image"` base64 payloads.
  - **Secret Shield Auth Header Hardening**: The redactor additionally masks `Authorization` headers with any common scheme (`Bearer` / `Token` / `Basic` / `ApiKey`, 8+ char opaque tokens) and header-style API keys (`X-API-Key`, `X-Auth-Token`, `Api-Key`, `Access-Token`, `X-Api-Key`). A shared `isPlaceholderSecret` allow-list (`YOUR_*`, `REPLACE_WITH_*`, `REPLACE_ME`, `EXAMPLE`, `REDACTED`, `PLACEHOLDER`, `CHANGEME`, `process.env.*`, `{{...}}`, `<...>`) keeps placeholders like `YOUR_TOKEN` / `process.env.API_KEY` and image base64 payloads untouched.
  - **Tailscale Funnel Integration**: Read-only probing via `TAILSCALE_FUNNEL_URL` / `OFFICE_FUNNEL_URL`; Hub never exposes plaintext credentials.

### 3.4 Zero-Token Mobile / iPad Sync (`hub/lib/happy-sync.mjs`)
- Connects directly to the local `happy-agent` socket/pipe and publishes a self-contained mobile-first web artifact (**「🧭 牛马办公室 · 总指挥室」**) with `assets/icon.png` cover logo.
- Syncs rooms, messages, commander switching, and compressed photo uploads purely over Artifact KV + SSE (`0` extra LLM tokens). Opt-out via `AGENTHUB_HAPPY_SYNC=0`.

### 3.5 Git Diff Review Drawer & Workbench UX (`hub/lib/git-diff.mjs`, `ui/diff-drawer.js`, `ui/command-palette.js`, `ui/room-queue.js`)

- **Git Diff Drawer (`hub/lib/git-diff.mjs` + `ui/diff-drawer.js`)**: A collapsible right-hand review panel. `inspectRoomGitStatus(cwd)` backs `GET /api/rooms/:id/git/status`, `getRoomFileDiff` backs `GET /api/rooms/:id/git/diff?path=...`, and `commitRoomChanges` backs `POST /api/rooms/:id/git/commit`. `buildDiffReviewPrompt` turns a single-file diff into a review prompt that the UI injects into the active room for a chosen engine; commits take a required message (≤ 500 chars) and report the resulting hash.
- **Workbench UX**: Sidebar status filters (All / Running / Unread / Pinned) and a running / needs-attention status ring; `Ctrl+K` command palette (`ui/command-palette.js`) grouped into quick actions, rooms, archived rooms and engines; completion desktop notifications (`Notification` API, toggleable); per-room outbound message queue (`ui/room-queue.js`) so consecutive dispatches serialize instead of interleaving; conversation fork via `POST /api/rooms/:id/fork`.

### 3.6 Git Worktree Isolation (`hub/lib/worktree.mjs`, `ui/worktree-panel.js`)

- Creating a room with `useWorktree: true` calls `createRoomWorktree` and points the room's `cwd` at a dedicated worktree on its own branch; if room creation fails the worktree and branch are rolled back (`removeRoomWorktree({ deleteBranch: true })`) so no orphan directory is left behind.
- Per-room routes: `GET /api/rooms/:id/worktree` (branch state via `inspectRoomWorktree`), `POST /api/rooms/:id/worktree/merge-archive` (`mergeRoomWorktree`), and `POST /api/rooms/:id/worktree/cleanup`. Branch names are validated (`validateBranchName`), the repository root can never be removed, merges refuse a dirty main working tree, and a conflicted merge aborts automatically leaving the main repo clean.
- `parseWorktreeList` parses `git worktree list --porcelain`; `DEFAULT_WORKTREES_ROOT` is exported for tests.

### 3.7 Unified Approval & Automations Center (`hub/lib/approval-center.mjs`, `ui/approval-center.js`)

- `createApprovalCenter` aggregates **pending approvals**, pending `desktopInbox` tasks, and Muse quota-guard alerts into one store (versioned, `STORE_VERSION = 1`), with `dedupeKey`-based in-place updates for repeated requests and a `HISTORY_LIMIT` of 30.
- **Routes**: `GET /api/approvals`, `POST /api/approvals`, `POST /api/approvals/:id/decide`, `POST /api/approvals/inbox/:taskId/action`, and `GET/POST/PATCH/DELETE /api/automations` plus `POST /api/automations/:id/run`. Static routes are registered before parameterized ones so `/api/approvals/snapshot` and `/api/approvals/inbox/:taskId/action` always win.
- **Scheduler**: a **60-second ticker** in `hub/server.mjs` (`automationTick`) runs due automations serially via `approvalCenter.getDueAutomations()`, comparing `lastRunAt` against `intervalMinutes * 60_000`.
- **New 8th MCP tool `office_request_approval`**: any engine can raise a human-decision request (title required) into the center instead of asking in chat; it is exposed on both `/mcp` and the `:47881` remote gateway.
- **Mobile sync**: `getMobileSnapshot()` produces a compact snapshot capped at `MOBILE_SNAPSHOT_MAX_BYTES` (80 KiB) that `hub/lib/happy-sync.mjs` ships over Happy Artifact KV; the phone renders the approval drawer and sends `approval_decide` commands back, so approvals cost zero extra tokens.
- **UI**: top-bar live SSE badge with pending count, and three tabs — Pending / Scheduled automations / History (`ui/approval-center.js`).

### 3.8 Minimize to System Tray (`shell-win/`, `shell-electron/`)

- Closing the main window hides it to a **NotifyIcon tray icon** instead of exiting; double-click restores, and the context menu exposes restore and a confirmed full exit.
- Windows registers the `AgentHubShell_WakeFromTray` window message in `Program.cs` / `MainForm.cs` as a **single-instance wake mutex**: launching `AgentHubShell.exe` again wakes the existing tray window instead of opening a second process.
- Both `shell-win` and `shell-electron` hide all docked windows on minimize and re-tuck them on restore (`SetOwnerMinimized` + `RefreshGeometry`), so tray/minimize never leaks a floating docked window.

### 3.9 4-Column Automated Boards & Squad Presets (`hub/lib/boards.mjs`, `ui/boards-panel.js`)

- **State machine**: `BOARD_COLUMNS = ["todo", "doing", "review", "done"]` is the single source of truth; `createBoardStore()` persists boards/cards atomically (temp file + rename, corrupt/empty file self-heals to a default board) in `hub/data/boards.json`.
- **Dispatch flow**: moving a card to `doing` without an existing `roomId` triggers the server-side "Start" state machine (`POST /api/boards/:boardId/cards/:cardId/move`): it atomically creates a room (with `useWorktree: true`, a dedicated Git Worktree branch via `createRoomWorktree`, rolling back on failure), binds `card.roomId` and dispatches `buildBoardDispatchPrompt(...)` — which injects `[Standing Orders]` for the card's `squadPreset` plus a `[Board context]` block and converts every stray `@` in body/context to full-width `＠` so only the caller's `@mention` wakes the target engine.
- **Settlement hooks**: `onRoomDispatchStarted` / `onRoomDispatchSettled` keep the card in sync — success slides `doing → review` (待验收 / Review), `needsApproval` sets status `needsYou` without leaving `doing`, failures stay in `doing` with `status: "error"`. The panel exposes a one-click **Diff review** jump (`onOpenDiff`) for review cards.
- **Squad presets**: `SQUAD_PRESETS` ships `solo` (dsh), `dev-squad` (codex), `review-squad` (claude) and `research-squad` (gemini_web), each with its own Standing Orders; `getSquadPreset` resolves a preset id.

### 3.10 Rearview Zero-Privacy Honest Footprint Ledger (`hub/lib/rearview.mjs`)

- **Closed vocabulary**: records only the 13 system waypoints in `WAYPOINTS` (`dispatch`, `route`, `loop_guard`, `quota_guard`, `desktop_bridge`, `inbox`, `cospan`, `worktree`, `approval`, `board`, `mcp`, `tool`, `mobile_sync`); any unknown waypoint is dropped fail-closed, and nothing else (prompt, path, filename, error text, identity) is ever persisted.
- **Honest timestamps & status**: timestamps are minute-granularity UTC (`YYYY-MM-DDTHH:MMZ`); status degrades monotonically `✓ → ? → !` via `downgradeStatus`, so a failure is never erased by a later successful retry. Open chains left unfinished for `staleMs` (60 minutes by default) are swept honestly to `?` (unknown) rather than `✓`.
- **Export**: `freezeSnapshot()` returns a two-column JSONL (`text` + `jsonl`) freeze that strips `roomId` (public columns: `id`, `ts`, `chain`, `status`); `GET /api/rearview` exposes `stats` + `list`, `POST /api/rearview/freeze` returns the snapshot. The ledger has **zero network upload channel**.

---

## 4. Safety, Anti-Ban & Privacy Invariants

- **Loopback Only**: Hub (`47880`), Remote Gateway (`47881`), Gemini Bridge (`8085/8086`), and Muse Guard (`47822`) bind strictly to `127.0.0.1` / `::1`.
- **Zero Plaintext Secrets**: Keys resolve dynamically from OS environment variables / Keychain / Windows Registry (`services/mcp-stdio-proxy/`), never stored in Git or logs.
- **Anti-Ban Discipline**: Gemini Web Bridge enforces concurrency = 1 FIFO queue, 5s cooldown, MV3 `chrome.alarms` keepalive, and zero auto-retries on 429/CAPTCHA.
- **95% Weekly Quota Hard Fuse**: `services/muse-quota-guard/` reads local `muse.sqlite` read-only and blocks all mutating calls at `>= 95%` weekly usage or `additional.usedPercent > 0%` (shared across Meta Muse Desktop and 47822 pool).
- **Automated Verification Gates**:
  - `npm run check`: syntax verification across all core JS/MJS modules (including the new `hub/lib/git-diff.mjs`, `worktree.mjs`, `approval-center.mjs` and all new UI modules);
  - `npm test`: **15 unit test suites / 221 test cases** covering the desktop bridge, desktop inbox, Happy sync, MuseWatcher, remote gateway (OAuth + Secret Shield), TranscriptWatcher, room lifecycle (`rooms`), Git diff (`git-diff`), per-room message queue (`room-queue`), Worktree isolation (`worktree`), approval & automations center (`approval-center`), the workbench UI helpers (`p1-ui-helpers` / `p2-ui-helpers`), Rearview (`rearview`), and 4-column boards (`boards`);
  - `scripts/scan-privacy.ps1` / `scripts/scan-privacy.sh`: mandatory pre-push zero-leak scan blocking personal paths, keys, JWTs, emails, and forbidden binaries.
