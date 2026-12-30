<div align="center">
  <img src="./assets/icon.png" alt="God's Workhorse Office · AgentHub Mesh" width="128" height="128" />
  <h1>God's Workhorse Office · AgentHub Mesh</h1>
  <p>
    <a href="https://github.com/KoreYoshiMiao/gods-workhorse-office/releases"><img src="https://img.shields.io/github/v/release/KoreYoshiMiao/gods-workhorse-office?color=7c5cff&label=Release" alt="Release" /></a>
    <a href="https://github.com/KoreYoshiMiao/gods-workhorse-office/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/KoreYoshiMiao/gods-workhorse-office/ci.yml?label=CI" alt="CI" /></a>
    <a href="https://github.com/KoreYoshiMiao/gods-workhorse-office/stargazers"><img src="https://img.shields.io/github/stars/KoreYoshiMiao/gods-workhorse-office?style=flat&color=f59e0b" alt="Stars" /></a>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-10b981.svg" alt="License MIT" /></a>
    <img src="https://img.shields.io/badge/Windows-10%2F11_x64-0ea5e9.svg" alt="Windows" />
    <img src="https://img.shields.io/badge/macOS-Apple%20Silicon%20%26%20Intel-111827.svg" alt="macOS" />
    <img src="https://img.shields.io/badge/Mobile-Happy%20iOS%20%2F%20iPad%20%2F%20Android-ec4899.svg" alt="Mobile Sync" />
  </p>
  <p><strong>Six AI teammates in one cozy desktop office — mention who you want, and control everything from your phone with zero extra tokens.</strong></p>
  <p><em>上帝的牛马办公室（AgentHub Mesh）— 六位 AI 同窗待命，@ 谁谁干活，手机随时零 Token 远程指挥。</em></p>
  <p>
    <a href="./README_zh.md">简体中文</a> ·
    <a href="./docs/RELEASE_NOTES_v0.1.7.md">v0.1.7 Release Notes</a> ·
    <a href="#-download--install">Download</a> ·
    <a href="#2--control-from-your-phone--ipad-v014--zero-extra-tokens">Mobile Guide</a> ·
    <a href="./DEPLOY_FOR_AGENT.md">Agent Auto-Deploy</a> ·
    <a href="./docs/DESIGN.md">Architecture</a> ·
    <a href="./docs/ROADMAP-PET.md">v0.2 Pet Roadmap</a>
  </p>
  <br />
  <img src="./docs/images/hero.webp" alt="God's Workhorse Office Hero Banner" width="880" />
</div>

---

## In One Sentence: What Does It Solve?

Using **DeepSeek**, **Codex**, **Claude Code**, **Gemini**, **Antigravity**, and **Meta Muse** together usually means juggling six windows, copy-pasting prompts, accidentally burning tokens on idle models, clicking "Save As" on web images, and losing control the moment you step away from your desk.

**God's Workhorse Office** puts all six AI teammates into **one window**:
- **Mention-only routing (`@`)**: Only the teammate you explicitly `@mention` wakes up — zero broadcast waste;
- **Control from your phone / iPad**: Open Happy on your phone to browse rooms, send prompts, upload photos (`+`), and switch the active commander with **0 extra LLM tokens**;
- **Dual native desktop collaboration (`v0.1.6` default primary channel)**: Gemini Desktop and Meta Muse Desktop take dispatches directly, while the 8086 web bridge and the 47822 multi-employee pool stay as seamless fallbacks and specialist lanes;
- **Unified remote MCP gateway (`:47881`)**: clean-room OAuth 2.1 (PKCE S256) + one-time PIN so any remote client can safely reach your local office;
- **v0.1.7 workbench upgrade**: room lifecycle & smart sorting, a collapsible **Git Diff review drawer**, **Git Worktree isolation**, a **unified approval & scheduled automation center** (with zero-token phone approvals), and **minimize to system tray**;
- **Unlock free quotas safely**: Turn your logged-in Gemini & Meta Muse quotas into local tools (saving generated images & videos straight to disk), with a **95% weekly free-quota circuit breaker** that never touches your paid balance.

| Who You Are | Instant Wins |
|---|---|
| **👨‍💻 Developers & Power Users** | End 6-window juggling; appoint any engine as **👑 Commander** with full cross-dispatch; switch cleanly between **⚡ Act / 📋 Plan / 💬 Chat** modes; native desktop collaboration so Gemini & Muse work right on your desktop; step away and keep steering tasks from your phone via Happy. |
| **🎬 Creators & Solo Builders** | Unlock **Gemini** & **Meta Muse** free/subscription quotas (with Muse4AI multi-account switching), pull lossless images & videos straight to disk (`pictures/gemini/`), and pair with DeepSeek/Muse for natural copywriting. |

---

## See It in Action: Desktop & Live iPhone Screenshots

### 1. Desktop Workbench: Motion Demo & Light / Dark Bilingual UI

<p align="center">
  <img src="./docs/images/demo-preview.gif" alt="God's Workhorse Office Motion Demo" width="840" />
</p>

| Cute Pastel Light · Chinese (`中`) | Soft Starlight Dark · Instant English (`EN`) |
|---|---|
| ![Light Chinese Command Room](./docs/screenshots/command-light-zh.png) | ![Dark English Command Room](./docs/screenshots/command-dark-en.png) |

| Strict `@mention` Dispatch (Zero Broadcast) | Native Borderless Docking (One Taskbar Icon) |
|---|---|
| ![Live @mention Dispatch](./docs/screenshots/command-mention-live.png) | ![Native Docked Tab](./docs/screenshots/dock-native-tab.png) |

### 2. 📱 Control from Your Phone / iPad (`v0.1.4` · Zero Extra Tokens)

| Happy `Artifacts` Entry · Custom Office Logo Cover | Live iPhone Capture · All Teammates Replying (v0.1.4 capture; v0.1.6 has 6) |
|---|---|
| <img src="./docs/screenshots/mobile-happy-entry.png" alt="Happy Mobile Artifacts Entry with Office Logo" width="320" /> | <img src="./docs/screenshots/mobile-happy-chat.png" alt="Happy Mobile Command Room 5-Engine Roll Call" width="320" /> |

**3 steps to open it on iPhone / iPad / Android:**
1. **Keep desktop running**: Launch God's Workhorse Office (Lite or All-in-One) and Happy on your computer.
2. **Open Happy App → `Artifacts`**: Tap **`Artifacts`** (not the `RECENT` LLM thread list — running as an Artifact guarantees **0 extra LLM tokens**) and open **「🧭 牛马办公室 · 总指挥室」** with the Office logo.
3. **Full remote control on the go**:
   - Tap **「房间 ▼」** (top-left) to switch, create, or delete rooms;
   - Tap any of the 6 chibi avatars at the top to switch the active **👑 Commander** (syncs straight back to desktop);
   - Tap **`+`** to attach compressed photos from your phone, use quick `@` pills to dispatch, and tap or scroll the chat area to dismiss the keyboard.

---

## Meet the Six Chibi Teammates

In `v0.1.6`, **Gemini Desktop** and **Meta Muse Desktop** become the default primary channels: Hakimi works in your desktop Gemini app and Xiao Miu works in your desktop Meta Muse app. The 8086 web bridge and the 47822 multi-employee pool move to seamless fallback / specialist roles and stay callable by explicit `@mention`.

| Teammate | Persona | Specialty | When to `@mention` |
|---|---|---|---|
| **Big Whale** (`@dsh`) | Blue whale maid | Fast Q&A, triage & task breakdown | Quick answers and first-pass review |
| **White Dragon** (`@codex`) | Cool silver-haired dragon | Coding, refactoring & tests | Landing clean code changes in your repo |
| **Claude** (`@claude` / `@cc`) | Orange-haired scholar with book | Deep coding & architecture review | Heavy implementation and thorough code review |
| **Hakimi** (`@gemini`) | Heterochromatic cat-ear girl | Web search, long docs & image gen | Live web lookup, long files, or generating images |
| **Starlight** (`@agy`) | Starlight purple cat-ear girl | Architecture & multi-file debugging | Complex engineering and overall coordination |
| **Xiao Miu** (`@muse`) | Cream-eared girl with alpaca slippers | Deep research & natural copywriting | Comparisons, specs, and human-sounding writing |

---

## Six Highlights Users Love

1. **Strict `@mention` Routing — Zero Accidental Broadcasts**  
   Messages without an `@mention` wake nobody up. Mention one teammate, and only that teammate spends tokens. On top of that, **bidirectional loop protection** stamps every dispatch with `traceId` / `hopCount` / `visitedEngines`, so an engine already visited on the same trace is never dispatched again — no infinite cross-engine loops.

2. **Dual Native Desktop Collaboration (`v0.1.6` default primary channel)**  
   Gemini Desktop and Meta Muse Desktop now take dispatches by default and work directly in your already signed-in desktop apps. The **8086 web bridge** (`@网页gemini`) and the **47822 multi-employee pool** (`@muse-ops` / `@小缪员工` / `@小缪:<handle>`) remain available as seamless fallbacks and specialist lanes. If Gemini Desktop is unavailable, dispatches automatically degrade to the 8086 web bridge — work never drops.

3. **Unified Remote MCP Gateway (`:47881`) + Clean-Room OAuth 2.1**  
   A local unified remote MCP gateway exposes a Streamable HTTP MCP endpoint guarded by **clean-room OAuth 2.1 authorization code + PKCE S256** and a **one-time PIN** (retrievable only on local loopback, 5 failed attempts → 5-minute lock). **Secret Shield** redacts API keys, tokens and personal paths out of `office_*` tool responses, and **Tailscale Funnel** support lets remote clients reach the office without the Hub ever exposing plaintext secrets.

4. **Gemini Desktop Enhancements: Task Mode + Media Auto-Save + Anti-Occlusion Docking**  
   Gemini Desktop launches with the `GEMINI_LAUNCH_ARGS` anti-occlusion trio (`--force-renderer-accessibility --disable-features=CalculateNativeWinOcclusion --disable-backgrounding-occluded-windows`, without prewarm `--hide`), gains task-mode enhancements (with DOM re-query & readback verification) plus **automatic image/video (`.png` / `.mp4`) archiving** into `pictures/gemini/` with inline lightbox preview. The former 「Gemini 网页端」 tab is now renamed **Gemini Desktop** (「Gemini 桌面端」), and its status dot links both the `Gemini.exe` process and the web bridge. On Windows, the native borderless shell docks **`Gemini.exe`**, **excludes the 540×500 mini window**, supports **hiding the main window as a fallback**, and auto-undocks on external launch after the 800ms minimize grace period so docked apps never look crashed; set `AGENTHUB_GEMINI_MODE=chrome` to roll back to the legacy Chrome web channel.

5. **Meta Muse Desktop: Async Inbox + Read-Only Markdown Mirror + 61-Tool MCP Direct Drive**  
   Adds an **`office_inbox` async inbox** (`office_pull_inbox` / `office_complete_inbox`) and **auto-wake prewarm**, while dispatch prompts instruct Meta Muse Desktop to call the unified remote MCP gateway's **61 local engineering tools** (`read_file`/`edit_file`/`write_file`/`run_shell`, etc.) directly and report via `office_complete_inbox` without unauthorized handoffs. **`MuseWatcher`** mirrors local SQLite in read-only mode and directly renders real Markdown bodies from `%APPDATA%\MuseStudio\employees\<id>\blobs\<sha256>` (with path-traversal & binary guards and single-line trigger summaries) into the **「📡 Muse 雷达与任务」** room and straight to your phone via Happy. Sub-roles support multi-employee routing via `@小缪:handle` / `@muse:handle`. The **95% weekly quota hard circuit-breaker** still protects your never-expiring paid balance. On Windows, an independent **Muse Desktop** (「Muse 桌面端」) native borderless tab docks the official Meta Muse desktop app (`Muse.Root.exe`, excluding the 100×72 topmost floating orb by window class and style), while the existing **Muse4AI** and **Happy** tabs keep one-click switching and stay resident prewarmed in the background.

6. **Full 15-Suite Unit Coverage (221 Test Cases) + Bilingual Polish**  
   Nine new suites cover room lifecycle, Git diff, the per-room message queue, Worktree isolation, the approval & automations center, the workbench UI helpers, the **4-column automated boards (with squad presets)** and the **Rearview zero-privacy footprint ledger** — **15 suites / 221 test cases, all green** (`npm test`). Also retained: full Simplified Chinese localization for **Muse4AI** (2,386 strings) & **Happy Desktop** (2,821 strings / 99.56%), instant **`中 / EN`** UI toggle, Light/Dark/System themes, one-click health check & repair, and background anti-throttling so Gemini & extensions stay responsive even while minimized.

<p align="center">
  <img src="./docs/images/safety.webp" alt="95% Weekly Quota Guard" width="760" />
</p>

<p align="center">
  <img src="./docs/screenshots/plugins-happy-config.png" alt="Plugins & Deploy Hub + Happy Hot Config" width="840" />
</p>

---

## 📥 Download & Install

Grab the latest build from **Assets** on the GitHub **[Releases](https://github.com/KoreYoshiMiao/gods-workhorse-office/releases/latest)** page.

### Pick Your Edition: All-in-One vs. Lite

| Edition | What's Inside | Best For |
|---|---|---|
| **1. All-in-One Edition** | **One installer with everything bundled**: Command Room + embedded Happy Desktop (auto-downloads official `happy-agent`) + embedded Muse4AI + built-in Gemini browser. | **Most Windows users** and all **macOS (Apple Silicon & Intel) users**. |
| **2. Windows Lite Edition** | **`<270 KB` native Windows shell**: borderlessly docks your **already installed** Happy, Meta Muse Desktop, Muse4AI, and Gemini Desktop (or Chrome) with instant startup and minimal RAM. | **Windows power users** who already maintain local apps and want ultra-lightweight docking. |

### `v0.1.7` Package Guide

| Your Machine | Download This File |
|---|---|
| **Windows (Recommended Installer)** | `Gods.Workhorse.Office.Setup.0.1.7.exe` (~150 MB) |
| **Windows (Portable, No Install)** | `Gods.Workhorse.Office-0.1.7-win.zip` (extract & run `Gods Workhorse Office.exe`) |
| **Mac · Apple Silicon (M1 / M2 / M3 / M4)** | `Gods.Workhorse.Office-0.1.7-arm64.dmg` (recommended) or `arm64-mac.zip` |
| **Mac · Intel** | `Gods.Workhorse.Office-0.1.7.dmg` (recommended) or `-mac.zip` |
| **Windows Lite (Full Portable Pack)** | `gods-workhorse-office-lite-win-x64-v0.1.7.zip` (~10.6 MB) |
| **Windows Lite Shell Only (Existing Repo)** | `AgentHubShell-v0.1.7.exe` (`<270 KB`, replaces `shell-win\bin\AgentHubShell.exe`) |

> **First-Launch Tips:**
> - **Happy tab on a fresh machine**: The All-in-One app automatically downloads and SHA-256 verifies official `happy-agent` from `slopus/happy-agent` — just wait for the progress bar.
> - **macOS Gatekeeper notice**: Open-source builds are not Apple-notarized yet. Right-click the app in Finder → **Open** once (or run `xattr -cr "/Applications/Gods Workhorse Office.app"`).
> - **Want the legacy Chrome web channel for Gemini?** Set the environment variable `AGENTHUB_GEMINI_MODE=chrome` to roll back; other engines are unaffected.

### Let Your AI Agent Deploy It for You

Prefer a source checkout? Clone the repo and send this to Antigravity, Codex, or Claude Code:

```text
Read DEPLOY_FOR_AGENT.md in this repo and deploy agenthub-mesh on this machine.
Check the environment, install missing pieces, generate local config, and verify.
Stop and ask me whenever a login, CAPTCHA, or payment step is required.
```

---

## Highlights at a Glance (`v0.1.7`)

Six highlights: strict `@mention` routing + loop protection, dual native desktop collaboration, the unified remote MCP gateway with clean-room OAuth 2.1, Gemini Desktop enhancements, Meta Muse Desktop enhancements, and the v0.1.7 workbench upgrade (room lifecycle, Git Diff drawer, Worktree isolation, approval & automations center, **4-column automated boards + squad presets**, **Rearview zero-privacy footprint ledger**, **Secret Shield auth header hardening**, system tray) with 15 suites / 221 test cases.

## 🧩 New in the v0.1.7 Workbench

- **Room lifecycle**: pin / archive / unarchive, bulk cleanup, Markdown snapshot export into `hub/data/archives/`, configurable auto-archive & auto-delete policy, and automatic re-wake on new message or dispatch.
- **Git Diff review drawer**: collapsible right-hand drawer showing per-file diffs, one-click review-prompt injection to an engine, and direct commit with a message.
- **Git Worktree isolation**: bind a dedicated branch and working directory when creating a room, inspect branch state, merge-and-archive in one click, with dirty-working-tree protection and automatic abort on conflict.
- **Unified approval & automations center**: Pending / Scheduled automations / History tabs, live SSE badge, the 8th MCP tool `office_request_approval`, a 60-second scheduler, and zero-token phone approvals via Happy.
- **System tray**: close-to-tray, double-click or menu restore, confirm-to-exit; Windows single-instance `AgentHubShell_WakeFromTray` wake with zero-leak docked windows.
- **4-column automated boards + squad presets**: a server-side `todo → doing → review → done` state machine; "Start" atomically creates a room server-side (optionally on a dedicated Git Worktree branch) and dispatches with Standing Orders and `[Board context]` injected (stray `@` in body/context is converted to full-width), auto-slides into "Review" on completion (`needsYou` when approval is required), jumps to the Diff drawer with one click; four presets `solo` / `dev-squad` / `review-squad` / `research-squad` (`/api/boards`).
- **Rearview zero-privacy footprint ledger**: 13 closed-vocabulary waypoints, fail-closed dropping of unknown names, minute-granularity UTC timestamps, monotonic degrading status (`✓ → ? → !`), open chains left 60 minutes honestly land as `?`, two-column JSONL freeze export that strips `roomId`, zero network upload (`/api/rearview`).
- **Secret Shield auth header hardening**: masks `Authorization: Bearer / Token / Basic / ApiKey` (8+ char opaque tokens) and `X-API-Key` / `X-Auth-Token` / `Api-Key` / `Access-Token` headers while reusing the placeholder allow-list to preserve `YOUR_TOKEN`, `process.env.API_KEY`, `REPLACE_ME` and image base64 data.

---

## 🔧 Developer & Advanced Reference (Click to Expand)

<details>
<summary><strong>1. Run from Source & Build All-in-One Locally (Windows / macOS)</strong></summary>

Requirements: Windows 10/11 or macOS 12+, Node.js **22.13+** (Node 24 + `pnpm 10` recommended for building embedded apps).

**Windows Lite quick launch:**
```powershell
cd services\gemini-web-bridge
npm install
cd ..\..

powershell -ExecutionPolicy Bypass -File scripts\start-agenthub.ps1
```

**macOS / Linux quick launch:**
```bash
git clone https://github.com/KoreYoshiMiao/gods-workhorse-office.git
cd gods-workhorse-office
bash scripts/start-agenthub.sh
```

**Build the Electron 45 All-in-One app from source (embeds MIT upstream Muse4AI & Happy):**
```bash
cd shell-electron
npm install --no-audit --no-fund
npm run build:embedded
npm run check
npm start
```

**macOS LaunchAgents (auto-start background services):**
```bash
bash services/gemini-web-bridge/register-autostart.sh
bash services/muse-quota-guard/register-autostart.sh
# Append --uninstall to remove
```

**Run the test suites (15 suites / 221 cases):**
```bash
npm test
```

See [docs/TESTING_GUIDE.md](./docs/TESTING_GUIDE.md) for the full end-to-end verification walkthrough, and run `scripts/scan-privacy.ps1` (or `bash scripts/scan-privacy.sh`) before pushing.

</details>

<details>
<summary><strong>2. Engineering Architecture & Safety Mechanisms</strong></summary>

- **Unified Remote MCP Gateway (`hub/lib/remote-gateway.mjs` + `hub/lib/oauth2-gate.mjs`, `:47881`)**: Loopback-only listener that aggregates `office_*` tools with the managed tool engine; implements RFC 9728 / 8414 / 7591 metadata, Dynamic Client Registration, OAuth 2.1 authorization code + **PKCE S256**, a **one-time PIN** (scrypt-hashed, 5 failures → 5 min lock) and non-rotating refresh tokens; supports SecretPath (`/mcp/c/:clientId/:secret`) and Bearer tokens, and reverse-proxies `/_office_auth/login` and the Web UI to the 47880 Hub.
- **Secret Shield Outbound Redaction (`hub/lib/remote-gateway.mjs`)**: Every `office_*` tool response is scrubbed by a clean-room redactor that masks secrets, tokens and personal paths while preserving code identifiers and image base64 payloads.
- **Tailscale Funnel Support**: The Hub probes `TAILSCALE_FUNNEL_URL` / `OFFICE_FUNNEL_URL` read-only and reports Funnel status; Funnel itself is managed on the Tailscale side and the Hub never exposes plaintext secrets.
- **Dual Native Desktop Collaboration (`services/desktop-agent-bridge/`)**: `bridge.mjs` + `uia-driver.ps1` drive Gemini and Meta Muse desktops through Windows UI Automation; Gemini launches without `--hide` using the `GEMINI_LAUNCH_ARGS` anti-occlusion trio (`--force-renderer-accessibility --disable-features=CalculateNativeWinOcclusion --disable-backgrounding-occluded-windows`), `ensureDesktopAppReady` actively retries `wake` after 3 consecutive `running: true && uiaActive: false` polls (fixing hardcoded `running: false` error reporting), and `uia-driver.ps1` adds non-blocking `ShowWindowAsync` wake, `Test-WindowHidden`, `Test-PromptReadbackMatched` submit verification, and task-mode toggle DOM re-query; Meta Muse prompts directly invoke the 61 local engineering tools on the unified remote MCP gateway + `office_complete_inbox` (standalone completion by default); Gemini failures degrade to the 8086 web bridge.
- **Gemini Desktop Task Mode + Media Auto-Save + Native Docking**: Task-mode enhancements plus automatic `.png` / `.mp4` archiving into `pictures/gemini/` (overridable via `GEMINI_IMAGES_DIR`); the former 「Gemini 网页端」 tab is now **Gemini Desktop** (「Gemini 桌面端」), with its status dot linked to both the `Gemini.exe` process and the web bridge; the Windows shell natively docks `Gemini.exe`, **excludes the 540×500 mini window** by title and size, and supports hiding the main window as a fallback; `AGENTHUB_GEMINI_MODE=chrome` rolls back to the Chrome web channel.
- **Meta Muse Desktop Async Inbox + Read-Only Mirror (`hub/lib/desktop-inbox.mjs` + `hub/lib/muse-watcher.mjs`) + Windows Native Dock Tab**: The `office_inbox` queue catches tasks when the desktop app is busy or the foreground guard fires, letting a Meta Muse scheduled task (or `office_pull_inbox` / `office_complete_inbox`) pick them up and reply. `MuseWatcher` opens local `muse.sqlite` via `node:sqlite` in `readOnly` mode, directly reads and renders real Markdown bodies from `%APPDATA%\MuseStudio\employees\<id>\blobs\<sha256>` (with path-traversal and binary-detection guards plus single-line trigger summaries), and mirrors tasks and radar files (`memory/YYYY-MM-DD.md`, `workspace/hotspot-radar/daily-brief/*.md`) into the **「📡 Muse 雷达与任务」** room, synced to phone Happy; sub-role routing `@小缪:handle` / `@muse:handle` connects straight to the 47822 multi-employee pool. On Windows, an independent **Muse Desktop** (「Muse 桌面端」) native borderless tab docks the official Meta Muse desktop app (`Muse.Root.exe`, excluding the 100×72 topmost floating orb by window class and style), while the existing **Muse4AI** and **Happy** tabs keep one-click switching and remain resident prewarmed in the background.
- **95% Weekly Quota Hard Fuse (`services/muse-quota-guard/`)**: Desktop and the 47822 multi-employee pool share one fuse lock; it reads local state only (no extra requests) and blocks writes at 95% with a Chinese notice.
- **Bidirectional Loop Protection (`hub/server.mjs`)**: Every dispatch carries `traceId` / `hopCount` / `visitedEngines`; when `hopCount` hits the cap or a target already appears in `visitedEngines`, the dispatch is refused with an explicit reason — cross-engine relay chains can never loop forever.
- **Room Lifecycle & Smart Sorting (`hub/lib/rooms.mjs`)**: `RoomStore` serializes every room mutation and sorts summaries by latest activity — 🧭 Command Room first, then pinned rooms, then active rooms — with archived rooms sunk to the bottom; archiving exports a Markdown snapshot into `hub/data/archives/`; `DEFAULT_LIFECYCLE_POLICY` drives auto-archive (3 days by default), the active-room cap (15), export-by-default on archive and an opt-in auto-delete, while protecting the Command Room, pinned rooms and the Muse radar room.
- **Git Diff Review & Worktree Isolation (`hub/lib/git-diff.mjs` + `hub/lib/worktree.mjs`)**: the diff drawer reads `GET /api/rooms/:id/git/status` and `/git/diff`, can inject a single-file review prompt into an engine, or commit straight through `/git/commit`; the Worktree panel uses `/api/rooms/:id/worktree` and `/worktree/merge-archive` to inspect branch state and merge-and-archive in one click, validating a clean main repo first and aborting automatically on conflict.
- **Workbench UX (`ui/command-palette.js` + `ui/room-queue.js` + `ui/diff-drawer.js` + `ui/worktree-panel.js`)**: `Ctrl+K` palette grouped into quick actions, rooms, archived rooms and engines; a per-room message queue serializes dispatches; `POST /api/rooms/:id/fork` forks a conversation; sidebar status filters and the running / needs-attention status ring; completion desktop notifications.
- **Unified Approval & Automations Center (`hub/lib/approval-center.mjs` + `ui/approval-center.js`)**: `/api/approvals` (create / decide / inbox action) and `/api/automations` (create, update, delete, run-now) aggregate approvals, pending `desktopInbox` tasks and Muse quota alerts; the top-bar SSE badge updates live and a 60-second scheduler runs due automations serially; the 8th MCP tool `office_request_approval` lets any engine request a human decision; a compact snapshot (≤ 80 KiB) rides Happy Artifact KV to the phone for zero-token approvals.
- **Minimize to System Tray (`shell-win/` + `shell-electron/`)**: closing the window minimizes to the tray; double-click restores, the context menu restores or fully exits; Windows registers the `AgentHubShell_WakeFromTray` window message for single-instance wake, and both shells hide docked windows on minimize and re-tuck them on restore.
- **4-Column Automated Boards & Squad Presets (`hub/lib/boards.mjs` + `ui/boards-panel.js`)**: server-side `todo → doing → review → done` state machine with `/api/boards` CRUD and card moves; "Start" atomically creates a room (optionally with an isolated Git Worktree branch) and injects Standing Orders + `[Board context]` (stray `@` becomes full-width), auto-slides into Review on completion, flags `needsYou` when approval is required and links straight to the Diff drawer; four squad presets `solo` / `dev-squad` / `review-squad` / `research-squad`.
- **Rearview Zero-Privacy Footprint Ledger (`hub/lib/rearview.mjs`)**: closed vocabulary of 13 waypoints with fail-closed dropping, minute-granularity UTC timestamps, monotonic degradation `✓ → ? → !`, `POST /api/rearview/freeze` two-column JSONL export that strips `roomId`, zero network upload.
- **Secret Shield Auth Header Hardening (`hub/lib/remote-gateway.mjs`)**: masks `Authorization` (Bearer / Token / Basic / ApiKey) and `X-API-Key` / `X-Auth-Token` / `Api-Key` / `Access-Token` headers, reusing the placeholder allow-list to preserve `YOUR_TOKEN`, `process.env.API_KEY`, `REPLACE_ME` and image base64.
- **`<270 KB` Native Windows Borderless Docking (`shell-win/`)**: Compiles in ~2s via built-in `csc.exe`, avoids cross-process `SetParent` and `WS_POPUP` swapchain breakage by combining `SetWindowRgn`, `GWLP_HWNDPARENT`, and `PerMonitorV2` DPI tracking across all 6 tabs; handles minimize and drag cleanly via `SetOwnerMinimized` and `RefreshGeometry` (zero orphaned floating windows), adds an 800ms minimize grace period plus `ReleaseDockedForExternalShow` auto-undock when the user externally opens a docked app (`Muse.Root`, `Muse4AI`, `Gemini`, `Happy`)—clearing `owner` & `WS_EX_TOOLWINDOW` while keeping `WS_EX_APPWINDOW` to eliminate false crashes—with Chrome / Electron anti-throttling flags built in.
- **Zero-Token Mobile Sync (`hub/lib/happy-sync.mjs`)**: Connects directly to the local `happy-agent` pipe/socket, syncs rooms, messages, commander state, and compressed photo uploads purely over Artifact KV + SSE, uploads `assets/icon.png` as the Artifact cover logo, and supports opt-out via `AGENTHUB_HAPPY_SYNC=0`.
- **Two-Layer Transparent Dispatch (`hub/server.mjs` + `hub/lib/cospan-watcher.mjs`)**: Exposes Streamable HTTP MCP at `http://127.0.0.1:47880/mcp` and zero-dep CLI `scripts/office-dispatch.mjs`; pairs proactive rules (`scripts/install-office-rules.mjs`) with a 3-second `cwd`-scoped passive mirror so external delegations stay visible without mixing projects.
- **Resilient Gemini Web Bridge (`services/gemini-web-bridge/` + `extensions/`)**: Multi-profile WebSocket pool with automatic failover, serial FIFO + 5s cooldown, MV3 `chrome.alarms` keepalive, and updated Gemini DOM extractors.
- **Zero-Plaintext Proxy & Privacy Gate**: `services/mcp-stdio-proxy/` injects secrets dynamically at runtime; `scripts/scan-privacy.ps1` blocks personal paths, keys, JWTs, and binary artifacts before push.
- **Automated Dual-Edition CI + Real-Mac Smoke Tests**: [`.github/workflows/release-editions.yml`](./.github/workflows/release-editions.yml) builds both editions on tag push and runs an automated `.dmg` mount, launch, health-probe, and screenshot smoke test on GitHub's `macos-latest` Apple Silicon runner.

</details>

<details>
<summary><strong>3. Uninstall & Cleanup Guide (Windows / macOS / Lite)</strong></summary>

Shared login profiles and history are preserved by default; delete data folders only if you want a full wipe:

- **Windows All-in-One**: Quit completely (including tray icon) → uninstall **Gods Workhorse Office** from **Settings → Apps** (or delete the extracted portable folder). Optional cleanup: `%APPDATA%\Gods Workhorse Office`. Keep `%APPDATA%\MuseStudio` and `%USERPROFILE%\.happy` if you also use standalone Muse4AI or Happy.
- **macOS All-in-One**: Quit (`⌘Q`) and move `/Applications/Gods Workhorse Office.app` to Trash. Unload `~/Library/LaunchAgents/com.agenthub.*.plist` if enabled; optional cleanup: `~/Library/Application Support/Gods Workhorse Office` and `~/Library/Logs/AgentHubMesh`.
- **Windows Lite / Source**: Close `AgentHubShell.exe` and Node processes; unregister scheduled tasks (`AgentHub-GeminiWeb-Bridge`, `AgentHub-Muse-Quota-Guard`) if added; optionally revert standalone Chinese patches from the Plugins Hub, then delete the folder.

</details>

---

## Changelog & Roadmap

- **🎉 v0.1.7 (Current · Workbench Upgrade & System Tray)**
  - 🗂️ **Room lifecycle & smart sorting**: sorted by latest activity (🧭 Command Room first → pinned rooms → active rooms), with pin / archive / unarchive, bulk cleanup, Markdown snapshot export into `hub/data/archives/`, configurable auto-archive / auto-delete policy, and automatic re-wake on new message or dispatch;
  - 🖥️ **Workbench UX & Git Diff review**: sidebar status filters (All / Running / Unread / Pinned), running / needs-attention status ring, `Ctrl+K` command palette, completion desktop notifications, per-room message queue, conversation fork (`POST /api/rooms/:id/fork`), plus a collapsible right-hand Git Diff drawer with review-prompt injection and direct commit;
  - 🌿 **Git Worktree isolation**: bind a dedicated Git Worktree branch when creating a room, inspect branch state, merge-and-archive in one click with dirty-working-tree protection and automatic abort on conflict;
  - ✅ **Unified approval & automations center + mobile sync**: live SSE badge in the top bar, Pending / Scheduled automations / History tabs, 60-second scheduler, the 8th MCP tool `office_request_approval`, and zero-token Happy mobile approval drawer sync;
  - 🪟 **Minimize to system tray**: closing minimizes to tray, double-click / menu restore and full exit, Windows single-instance wake mutex (`AgentHubShell_WakeFromTray`), and zero-leak hiding of docked windows on both `shell-win` and `shell-electron`;
  - 📋 **4-column automated boards + squad presets**: server-side `todo → doing → review → done` state machine, "Start" atomically creates a room (optionally on an isolated Git Worktree branch) with Standing Orders + `[Board context]` dispatch, auto-slides into Review, flags `needsYou` for approvals and jumps to the Diff drawer, with four built-in squad presets;
  - 🪞 **Rearview zero-privacy footprint ledger**: 13 closed-vocabulary waypoints, fail-closed dropping of unknown names, minute-granularity UTC timestamps, monotonic `✓ → ? → !` degradation, 60-minute open chains land `?`, two-column JSONL freeze export stripping `roomId`, zero network upload;
  - 🛡️ **Secret Shield auth header hardening**: masks `Authorization` schemes and `X-API-Key` / `X-Auth-Token` / `Api-Key` / `Access-Token` headers while preserving placeholders and image base64 via the allow-list;
  - 🔧 **Dual desktop docking & bridge reliability**: `WindowDocker` 800ms minimize grace period + `ReleaseDockedForExternalShow` auto-undock eliminates false crashes on external app launch; `MuseWatcher` renders real Markdown bodies read-only from `%APPDATA%\MuseStudio\employees\<id>\blobs\<sha256>` (with path-traversal & binary guards); Gemini launches without `--hide` using the `GEMINI_LAUNCH_ARGS` anti-occlusion trio alongside `ensureDesktopAppReady` wake retry and `uia-driver.ps1` non-blocking `ShowWindowAsync` / `Test-WindowHidden` / `Test-PromptReadbackMatched` hardening; Meta Muse desktop prompts directly invoke the 61 remote MCP engineering tools + `office_complete_inbox`;
  - 🧪 **Expanded quality gates**: from 6 suites / 58 cases to **15 suites / 221 test cases, all green**, with CI syntax checks for every new UI module and the zero-leak privacy scan.
- **v0.1.6 (Dual Native Desktop Collaboration & Unified Remote MCP Gateway)**
  - 🖥️ **Dual native desktop as the default channel**: Gemini Desktop and Meta Muse Desktop collaborate natively, with the 8086 web bridge (`@网页gemini`) and the 47822 multi-employee pool (`@muse-ops`) as seamless fallbacks and specialist lanes;
  - 🔐 **Unified remote MCP gateway (`:47881`)**: clean-room OAuth 2.1 (PKCE S256) + one-time PIN, Secret Shield outbound redaction, Tailscale Funnel support;
  - 🖼️ **Gemini Desktop enhancements**: task mode, automatic `.png` / `.mp4` archiving into `pictures/gemini/`, the former 「Gemini 网页端」 tab renamed **Gemini Desktop** (「Gemini 桌面端」, status dot linked to both `Gemini.exe` and the web bridge), native borderless docking of `Gemini.exe` (excludes the 540×500 mini window, supports hiding the main window as fallback, `AGENTHUB_GEMINI_MODE=chrome` rollback);
  - 📥 **Meta Muse Desktop enhancements**: `office_inbox` async inbox, auto-wake prewarm, `MuseWatcher` read-only SQLite mirror (「📡 Muse 雷达与任务」, synced live to phone Happy), `@小缪:handle` / `@muse:handle` multi-employee routing, 95% weekly quota hard fuse; an independent **Muse Desktop** (「Muse 桌面端」) native borderless tab on Windows docks the official Meta Muse desktop app (`Muse.Root.exe`, excluding the 100×72 topmost floating orb by window class and style), while existing **Muse4AI** and **Happy** tabs keep one-click switching and resident background prewarm;
  - 🛡️ **Bidirectional loop protection**: `traceId` / `hopCount` / `visitedEngines` across the whole chain; **6 suites / 58 test cases** all green.
- **v0.1.5**: Claude (`@claude` / `@cc`) joins as the 6th engine, Gemini web bridge (8085 / 8086) stability overhaul, `TranscriptWatcher` automatic multi-agent room mirroring, Paper Ink editorial theme and 3-state dispatch mode switcher.
- **v0.1.4**: Mobile & iPad two-way Command Room (Happy `Artifacts`, zero extra tokens), unified chibi art for all five characters, end-to-end stability hardening.
- **v0.1.3**: Dual-edition releases introducing the Electron 45 All-in-One app for macOS (Apple Silicon & Intel) and Windows with source-built localized Muse4AI & Happy Desktop, two-layer anti-bypass mirroring, and automated real-Mac smoke tests.
- **v0.1.0 – v0.1.2**: `<270 KB` native Windows borderless shell, strict `@mention` Command Room, Muse 95% weekly quota circuit-breaker, reverse `/mcp` dispatch hub, and privacy gate.
- **🚀 v0.2 (Planned)**
  - 🐾 **Overseer-with-Whip & Group-Chat Desktop Pets** integrating [`lokicorvus/crosspet`](https://github.com/lokicorvus/crosspet) (see [docs/ROADMAP-PET.md](./docs/ROADMAP-PET.md));
  - 📊 **Inline Quota/Balance Telemetry & Video Playback** inside the Command Room;
  - 💬 **Comic Speech-Bubble Onboarding Tour** and additional engine/pool templates.

---

## Community & Feedback (WeChat Group)

Scan the QR code with WeChat to join our community group for setup help, bug reports, v0.2 ideas, and multi-agent workflows:

<p align="center">
  <img src="./docs/images/wechat-group-qr.png" alt="WeChat Group QR Code" width="220" />
</p>

<p align="center">
  <sub>WeChat Group for God's Workhorse Office · QR codes expire every 7 days — if expired, please open a <a href="https://github.com/KoreYoshiMiao/gods-workhorse-office/issues">GitHub Issue</a> so we can refresh it.</sub>
</p>

---

## Credits & License

All source code in this repository is **MIT-licensed**, with zero bundled proprietary binaries or upstream `app.asar` files. Full attribution in [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md):

- **[cospan](https://github.com/keli-wen/cospan)** · **[GemBridge](https://github.com/mingzi206-gh/GemBridge)** · **[gemini-browser-mcp](https://github.com/Walkoud/gemini-browser-mcp)** · **[Happy](https://github.com/slopus/happy)** · **[Muse4AI](https://github.com/andrew-babo/muse4ai)** (all MIT)
- **[gemini-local-master-hub](https://github.com/441777523/gemini-local-master-hub)** (`AGPL-3.0-only`) — optional external stdio subprocess tool engine that users install on demand into `services/local-tool-engine/`; this MIT repository ships and copies **no** AGPL source or binaries.
- **[savanna0425/llm-pet](https://github.com/savanna0425/llm-pet)** & **[lokicorvus/crosspet](https://github.com/lokicorvus/crosspet)** — Desktop pet inspiration and community character sprites
- **Community Character Artists & Non-Commercial Artwork Scope**: Thanks to Bilibili creators **ZipZipPipe**, **上善 / 上善无形** (DeepSeek whale-maid concept), and **CrossPet / llm-pet** contributors. Fan-art assets and derivative icons/banners/screenshots under `assets/mascots/`, `assets/icon.*`, `docs/images/` (excluding `wechat-group-qr.png`), and `docs/screenshots/` require attribution and are **non-commercial / CC BY-NC-SA 4.0** (see [assets/mascots/NOTICE-LLM-PET.md](./assets/mascots/NOTICE-LLM-PET.md) and [assets/mascots/LICENSE.md](./assets/mascots/LICENSE.md)).
