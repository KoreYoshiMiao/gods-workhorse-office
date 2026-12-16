<div align="center">
  <img src="./assets/icon.png" alt="God's Workhorse Office · AgentHub Mesh" width="128" height="128" />
  <h1>God's Workhorse Office · AgentHub Mesh</h1>
  <p>
    <a href="https://github.com/KoreYoshiMiao/gods-workhorse-office/releases"><img src="https://img.shields.io/github/v/release/KoreYoshiMiao/gods-workhorse-office?color=7c5cff&label=Release" alt="Release" /></a>
    <a href="https://github.com/KoreYoshiMiao/gods-workhorse-office/actions/workflows/ci.yml"><img src="https://github.com/KoreYoshiMiao/gods-workhorse-office/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
    <a href="https://github.com/KoreYoshiMiao/gods-workhorse-office/stargazers"><img src="https://img.shields.io/github/stars/KoreYoshiMiao/gods-workhorse-office?style=flat&color=f59e0b" alt="Stars" /></a>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-10b981.svg" alt="License MIT" /></a>
    <img src="https://img.shields.io/badge/Windows-10%2F11_x64-0ea5e9.svg" alt="Windows" />
    <img src="https://img.shields.io/badge/macOS-Apple%20Silicon%20%26%20Intel-111827.svg" alt="macOS" />
    <img src="https://img.shields.io/badge/Node-%3E%3D22.13-22c55e.svg" alt="Node 22.13+" />
  </p>
  <p><strong>You sit in the God seat, your chosen Lead acts as Overseer, and five AI workhorses stand by — mention one, and only that one gets to work.</strong></p>
  <p><em>上帝的牛马办公室（AgentHub Mesh）— 五位小伙伴，一个窗口，@ 谁谁干活。</em></p>
  <p>
    <a href="./README_zh.md">简体中文</a> ·
    <a href="./DEPLOY_FOR_AGENT.md">Agent Deploy Playbook</a> ·
    <a href="./docs/DESIGN.md">Architecture</a> ·
    <a href="./docs/TESTING_GUIDE.md">Testing Guide (ZH)</a> ·
    <a href="./docs/ROADMAP-PET.md">v0.2 Roadmap</a> ·
    <a href="./THIRD_PARTY_NOTICES.md">Third-Party Notices</a>
  </p>
  <br />
  <img src="./docs/images/hero.webp" alt="AgentHub Mesh Hero Banner" width="880" />
</div>

---

## Why God's Workhorse Office (AgentHub Mesh) & Who Is It For?

Running **Codex**, **Antigravity**, **DeepSeek Harness (DSH)**, **Gemini Web**, and **Meta Muse** side by side usually turns into five scattered windows, endless copy-pasting, accidental multi-agent broadcast bills, manual save-as clicks for generated images/videos, aggressive web rate limits, and idle browser extensions dropping offline.

**God's Workhorse Office (AgentHub Mesh)** brings all five engines into one cozy, pastel-friendly Windows & macOS desktop hub — **assign ANY engine as the Lead (Overseer) at any time with full bidirectional any-to-any dispatch**, enjoy one taskbar icon, an auto-hiding or pinnable mini sidebar, a cute pastel Light default theme (with Starlight Dark mode across the main workbench & Muse4AI), and strict `@mention` routing so unmentioned teammates stay quiet and never burn your tokens.

| Who You Are | Problems Solved Out of the Box |
|---|---|
| **👨‍💻 Developers & Indie Engineers** | End 5-window juggling; appoint any engine as Lead with full forward & reverse cross-dispatch; strict `@mention` zero-broadcast routing; **control all 5 engines remotely from your phone via the Happy Mobile App**; zero-plaintext MCP secret proxy & pre-push privacy gate. |
| **🎬 Content Creators, Media Teams & Solo Builders** | **Unlock Gemini Web & Meta Muse free/subscription web quotas** without extra API bills, leverage **Muse4AI's native multi-account switching**, get **lossless Gemini Web images straight into the Command Room lightbox** alongside **Muse4AI's native lossless local image & video downloads** — completing an end-to-end "topic → script → image/video → local editing & publishing" loop! |

---

## Meet the Five Teammates

| Teammate | Persona | Specialty | When to `@mention` |
|---|---|---|---|
| **DeepSeek · Big Whale (`@dsh`)** | Blue whale maid (chibi) | Fast Q&A, triage & task breakdown | Quick Chinese/technical Q&A and first-pass review |
| **Codex · White Dragon (`@codex`)** | Cool silver-haired dragon (chibi) | Coding, refactoring & tests | Landing clean code changes directly in your workspace |
| **Gemini · Hakimi (`@gemini`)** | Heterochromatic cat-ear girl (chibi) | Web search, long docs & images | Live web lookup, long files, or image generation |
| **Antigravity · Starlight (`@agy`)** | Adult starlight cat-ear form | Architecture & cross-module debugging | Complex local multi-file engineering & command lead |
| **Meta Muse · Xiao Miu (`@muse`)** | Cream-eared girl with infinity clips | Research, human-sounding copy & specs | Deep comparisons, natural writing & creative briefs |

---

## What We Built (Core Innovations)

<p align="center">
  <img src="./docs/images/architecture.webp" alt="Multi-Agent Roundtable Collaboration in the Command Room" width="48%" />
  <img src="./docs/images/routing.webp" alt="Strict @mention Routing" width="48%" />
</p>
<p align="center">
  <img src="./docs/images/safety.webp" alt="95% Weekly Quota Guard & Safety Shield" width="72%" />
</p>

1. **`<270 KB` Native Windows WebView2 + Win32 Borderless Docking Shell (`shell-win/`)**
   - Compiles locally in ~2 seconds using Windows' built-in `csc.exe` (no Visual Studio needed).
   - Zero cross-process `SetParent` and zero Electron white screens: preserves original `GWL_STYLE` (never breaking Chromium's DirectComposition swapchain), clips outer OS window frames via `SetWindowRgn`, hides extra taskbar buttons via `GWLP_HWNDPARENT` + `WS_EX_TOOLWINDOW`, tracks window drag synchronously with zero lag, wakes sleeping Electron tray renderers automatically, prevents background prewarmed apps from popping over active tabs, and offers an auto-hide (`68px` mini rail) / pinnable (`214px`) sidebar.
2. **Multi-Engine Dispatch, Web Quota Unlock & Lossless Media Workflow (`hub/` + `services/` + `templates/`)**
   - **Live Visual Reverse MCP Hub (`v0.1.2`, `POST /mcp`) + Any-to-Any Bidirectional Dispatch**: Beyond clicking `@mention` inside the UI, Hub now exposes a standard **Streamable HTTP MCP endpoint at `http://127.0.0.1:47880/mcp`** (`office_list_rooms`, `office_create_room`, `office_dispatch`, `office_read_room`) plus a zero-dep CLI `scripts/office-dispatch.mjs` (plug-and-play config in [`templates/office-mcp-snippet.json`](./templates/office-mcp-snippet.json)). Whenever **any external lead agent (Antigravity, Codex, DSH, Claude Code, Happy)** opens a task room or dispatches a teammate, every prompt bubble, sender avatar, live mascot state, and reply streams straight into your desktop Command Room in real time!
   - **Unlock Web Quotas + Muse4AI Native Multi-Account Relay**: Turn your existing **Gemini Web** (chat + image) and **Meta Muse** (chat + image + video) web quotas into local MCP tools with zero extra API bills, leveraging **Muse4AI's built-in multi-account switching & proxy pool**.
   - **Mobile Remote Control via Happy App**: With `cospan`, `GemBridge`, `gemini_web`, and `muse4ai` wired into Happy's `mcp.toml` (hot-editable in our Plugins Hub), you can pull out the **Happy mobile app (iOS / Android)** anywhere and remotely command all five engines on your desktop.
   - **Two-Layer Anti-Bypass for Port 47880 (Zero Black-Box Dispatches)**:
     - **Layer 1 (Proactive Rules)**: `scripts/install-office-rules.mjs` (zero-dependency, cross-platform, idempotent, with `--dry-run`, `--check`, `--register-mcp`, and `.bak` backups) writes dispatch rules for Antigravity / Codex / DSH so cross-agent delegation routes through `office_dispatch` MCP or `office-dispatch.mjs` whenever `127.0.0.1:47880` is online.
     - **Layer 2 (Passive Mirror Watcher)**: `hub/lib/cospan-watcher.mjs` performs lightweight incremental scans of local `cospan` jobs every 3 seconds, skipping Hub-owned and historical jobs while strictly matching bypassed tasks by exact `cwd` to the most recently active room for that project (or auto-creating a dedicated mirror room, never mixing projects).
   - **Lossless Local Media**: Generated high-res images from Gemini Web are saved losslessly to disk and shown inline in the Command Room lightbox, while Muse4AI natively saves high-res generated images and videos directly to your local workspace.
3. **Muse 95% Free Weekly Quota Circuit-Breaker (`services/muse-quota-guard/`)**
   - Reads local `muse.sqlite` in **read-only** mode without spending extra upstream requests.
   - Automatically blocks write/dispatch tool calls on `127.0.0.1:47822` the moment free weekly usage hits **95%** (or if your never-expiring additional balance is touched), while keeping read history, multi-account switching, and all other 4 engines running smoothly.
4. **Strict `@mention` Command Room + Cute Pastel Light/System/Dark Themes + `中 / EN` UI**
   - Zero broadcast waste: messages without an explicit `@mention` trigger zero engine calls.
   - Ships with a warm, airy, Muse-inspired **Cute Pastel Light** default theme, **Soft Starlight Dark**, and **Follow System** sync — plus an instant **`中 / EN`** toggle in the top bar for international and Chinese users alike.
5. **Zero Re-Login Gemini Web Docking + Anti-Idle Keepalive**
   - Launches `--app=https://gemini.google.com/app --new-window` directly in your **active Chrome profile**, reusing your existing Google login and installed Chrome extensions without ever hijacking your regular `- Google Chrome` tabs.
   - Enhanced Chrome extension (`v1.2.1`) supports both English & Chinese Send buttons, relays generated images to disk, and uses **Manifest V3 `chrome.alarms`** keepalive so the bridge stays connected even after hours idle.
   - Serial FIFO bridge (`127.0.0.1:8085/8086`) enforces concurrency 1, 5-second cooldown, and zero blind retries on HTTP 429.
6. **One-Click All-Ready Startup, Reproducible Patches, Zero-Plaintext Proxy & Privacy Gate**
   - `scripts/start-agenthub.ps1` launches Hub, Gemini Bridge, Muse Quota Guard, GemBridge, and `AgentHubShell.exe` (immune to Clash/system `HTTP_PROXY` hijacking loopback services). Built-in **System Health** supports **One-Click Auto-Repair** and safe **GitHub Update Check & Fast-Forward Pull**, while the **Plugins Hub** checks upstream GitHub releases (`GemBridge`, `cospan`, `Muse4AI`, `Happy`, `gemini-browser-mcp`) and supports quick upgrades.
   - `patches/` provides a reproducible 2,386-entry Simplified Chinese patch for Muse4AI (with one-click re-apply & restore) plus a fuse-aware Happy DOM localization script that automatically detects Electron's `EnableEmbeddedAsarIntegrityValidation` fuse and safely skips signed official builds (while our Plugins Hub provides a full hot-edit panel for `happy.toml` / `mcp.toml`) — never redistributing upstream `app.asar` or `.exe` binaries.
   - `services/mcp-stdio-proxy/` injects secrets dynamically from environment/registry at runtime; `scripts/scan-privacy.ps1` blocks accidental pushes of personal paths, keys, JWTs, or backups.

---

## Motion Demo & Screenshots

<p align="center">
  <img src="./docs/images/demo-preview.gif" alt="God's Workhorse Office Motion Demo Preview" width="840" />
</p>

| Cute Pastel Light · Chinese (`中`) | Soft Starlight Dark · English (`EN`) |
|---|---|
| ![Light Chinese Command Room](./docs/screenshots/command-light-zh.png) | ![Dark English Command Room](./docs/screenshots/command-dark-en.png) |

| Strict `@mention` Zero-Broadcast Dispatch | Native Borderless Docking (Zero White Screen) |
|---|---|
| ![Live @mention Dispatch](./docs/screenshots/command-mention-live.png) | ![Native Docked Tab](./docs/screenshots/dock-native-tab.png) |

<p align="center">
  <img src="./docs/screenshots/plugins-happy-config.png" alt="Plugins & Deploy Hub + Happy Hot Config" width="840" />
</p>

---

## Quick Start

### Option 1: Let Your AI Agent Deploy It (Recommended)

Clone the repository and send this to Antigravity, Codex, or Claude Code:

```text
Read DEPLOY_FOR_AGENT.md in this repo and deploy agenthub-mesh on this machine.
Check the environment, install missing pieces, generate local config, and verify.
Stop and ask me whenever a login, CAPTCHA, or payment step is required.
```

### Option 2: Manual Windows Launch

```powershell
cd services\gemini-web-bridge
npm install
cd ..\..

powershell -ExecutionPolicy Bypass -File scripts\start-agenthub.ps1
```

See [docs/TESTING_GUIDE.md](./docs/TESTING_GUIDE.md) for the complete Windows 7-scenario end-to-end verification walkthrough.

---

## Two Editions: Lite vs. All-in-One

Every release publishes **both editions** in parallel via [`.github/workflows/release-editions.yml`](./.github/workflows/release-editions.yml), sharing the exact same Hub core, two-layer anti-bypass protection, and full localization dictionaries:

| Edition | Platforms | Packaging & Highlights | Best For |
|---|---|---|---|
| **1. Lite Edition** | Windows 10/11 x64 (plus cross-platform source scripts) | `<270 KB` native WinForms + WebView2 shell (`AgentHubShell.exe`) + core Hub, UI, services, and patch scripts; borderlessly docks your existing local Happy / Muse4AI / Chrome windows with tiny footprint and instant startup. | Windows power users who already manage local desktop apps and want minimal disk/RAM overhead. |
| **2. All-in-One Edition** | **macOS (Apple Silicon `arm64` & Intel `x64`)** + **Windows x64** | Unified Electron 45 desktop app (`shell-electron/`): **source-built embedded Muse4AI** (2,386 zh-CN strings + multi-source exit-IP proxy fallback against `ipinfo.io` HTTP 429) + **source-built embedded Happy Desktop** (2,821 zh-CN strings / 99.56% UI coverage + zero-prerequisite official `happy-agent` auto-downloader with live progress UI) + **built-in Gemini Web Chromium browser & bridge** + managed local services. | macOS users, and Windows users who prefer one self-contained installer that works out of the box. |

---

## 📥 Download & 🗑️ Uninstall Guide

> All desktop packages are under **Assets** on the GitHub **[Releases](https://github.com/KoreYoshiMiao/gods-workhorse-office/releases/latest)** page. The `Packages` sidebar section on GitHub is only for Docker/npm developer registries, so it is expected to be empty.

### 📥 Which package should I download? (`v0.1.3`)

| Your setup | Recommended download |
|---|---|
| Most Windows users (out-of-the-box) | `Gods.Workhorse.Office.Setup.0.1.3.exe` (~150 MB installer) |
| Windows, no install (portable) | `Gods.Workhorse.Office-0.1.3-win.zip` (extract & run `Gods Workhorse Office.exe`) |
| Apple Silicon Mac (M1 / M2 / M3 / M4) | `Gods.Workhorse.Office-0.1.3-arm64.dmg` (~154 MB, recommended) or `arm64-mac.zip` |
| Intel Mac | `Gods.Workhorse.Office-0.1.3.dmg` (~158 MB, recommended) or `-mac.zip` |
| Windows Lite Edition (full portable pack) | `gods-workhorse-office-lite-win-x64-v0.1.3.zip` (~10.6 MB) |
| Windows Lite shell only (existing local repo) | `AgentHubShell-v0.1.3.exe` (`<270 KB`, replaces `shell-win\bin\AgentHubShell.exe`) |

- **First-launch tip**: When switching to the **Happy** tab in the All-in-One app for the first time on a fresh machine, it automatically downloads and SHA-256 verifies the official `happy-agent` from `slopus/happy-agent`. Wait for the progress bar to finish.

### 🗑️ Uninstall

- **Windows All-in-One**: Quit the app completely (including the tray icon), then uninstall **Gods Workhorse Office** from **Settings → Apps → Installed apps** (or delete the extracted folder for the portable `.zip`). For optional full cleanup, delete `%APPDATA%\Gods Workhorse Office`. Do **not** delete `%APPDATA%\MuseStudio` or `%USERPROFILE%\.happy` if you also use standalone Muse4AI or Happy (shared data directories).
- **macOS All-in-One**: Quit with `⌘Q` and move `/Applications/Gods Workhorse Office.app` to the Trash. If you registered LaunchAgents manually, unload and delete `~/Library/LaunchAgents/com.agenthub.gemini-bridge.plist` and `com.agenthub.muse-guard.plist`. If you ran `scripts/install-office-rules.mjs`, remove `~/.gemini/config/rules/agenthub-office-dispatch.md` and the `agenthub-office-dispatch` block from `~/.codex/AGENTS.md` / `~/.dsh/AGENTS.md`. Optional full cleanup: `rm -rf "$HOME/Library/Application Support/Gods Workhorse Office" "$HOME/Library/Logs/AgentHubMesh"`. Keep `~/Library/Application Support/MuseStudio` and `~/.happy` if you still use those apps.
- **Windows Lite Edition / Source**: Close `AgentHubShell.exe` and background Node processes; unregister scheduled tasks if added (`Unregister-ScheduledTask -TaskName "AgentHub-GeminiWeb-Bridge"` and `"AgentHub-Muse-Quota-Guard"`), remove optional `agenthub-office-dispatch` rule blocks / `agenthub-office` MCP entry, revert any standalone Chinese patches via the plugin panel if desired, then delete the Lite/repo folder (including `profiles\shell-webview2` and `hub\data`).

---

## macOS (Apple Silicon & Intel) & All-in-One Usage

The unified Electron 45 desktop shell (`shell-electron/`) brings the **Command Room, embedded Happy Desktop (full zh-CN & automatic `happy-agent` bootstrap), embedded Muse4AI (full zh-CN & multi-source proxy fallback), and built-in Gemini Chromium browser + bridge** into one native window — no cross-process window docking required. Apple Silicon (`arm64`), Intel (`x86_64`), and Windows share the same source tree.

### 1. Run from source

Requirements: macOS 12+ (or Windows 10/11) and Node.js **22.13+** (Node **24** + `pnpm 10` recommended for building embedded apps). On macOS, [Homebrew](https://brew.sh/) is recommended (`brew install node`); the prefix is `/opt/homebrew` on Apple Silicon and `/usr/local` on Intel.

```bash
git clone https://github.com/KoreYoshiMiao/gods-workhorse-office.git
cd gods-workhorse-office

# Installs missing npm dependencies for the Gemini bridge and Muse guard
bash scripts/start-agenthub.sh
```

To build and launch the All-in-One Electron 45 shell from source (embedding Muse4AI + Happy Desktop):

```bash
cd shell-electron
npm install --no-audit --no-fund
npm run build:embedded   # builds MIT upstream Muse4AI & Happy Desktop with full zh-CN baked in
npm run check
npm start
```

Run `bash scripts/scan-privacy.sh` (or `scripts/scan-privacy.ps1` on Windows) before pushing to catch local paths, secrets, or build artifacts.

### 2. Automated Dual-Edition Builds & Free Real-Mac Smoke Tests

The repository ships [`.github/workflows/release-editions.yml`](./.github/workflows/release-editions.yml) (plus the standalone macOS trigger [`.github/workflows/release-macos.yml`](./.github/workflows/release-macos.yml)):

- **Manual build**: GitHub → **Actions** → **Release Dual Editions (Lite + All-in-One)** → **Run workflow**;
- **Tag release**: `git tag v0.1.3 && git push origin v0.1.3` automatically builds and publishes **both editions** on the GitHub Release:
  - **Lite Edition**: `gods-workhorse-office-lite-win-x64-*.zip` + standalone `<270KB` `AgentHubShell-*.exe`;
  - **All-in-One Edition**: Windows `x64` (`.exe` NSIS installer + `.zip`) and macOS `arm64` / `x64` (`.dmg` + `.zip`);
- **Automated Apple Silicon Smoke Test**: On every macOS build, GitHub's `macos-latest` runner mounts the newly built `.dmg`, verifies unpacked embedded Muse4AI/Happy bundles, runs the bundled `happy-local-server.cjs` selftest, launches the packaged `.app`, probes `127.0.0.1:47880/api/health`, and uploads `gods-workhorse-office-macos-smoke` logs & screenshots.

Without an Apple Developer ID, the workflow sets `CSC_IDENTITY_AUTO_DISCOVERY=false` and produces an unsigned / ad-hoc signed build. These open-source installers are **not notarized by Apple**.

### 3. First launch (Gatekeeper)

macOS blocks unnotarized apps on first launch. Choose either path:

```bash
# Option A: clear the download quarantine flag for this app, then open it
xattr -cr "/Applications/Gods Workhorse Office.app"
open "/Applications/Gods Workhorse Office.app"
```

- **Option B**: In Finder, right-click (or Control-click) the app → **Open** → confirm **Open** in the dialog.
- If the app name inside the DMG differs, use the actual name in the path.
- This is only needed once. **Do not** disable Gatekeeper globally or run `spctl --master-disable`.

### 4. Launch at login (LaunchAgents)

Both background services ship a `register-autostart.sh` that installs `com.agenthub.*.plist` under `~/Library/LaunchAgents/` and loads it immediately:

```bash
# Gemini Web bridge (127.0.0.1:8085 / 8086)
bash services/gemini-web-bridge/register-autostart.sh

# Muse 95% quota guard (127.0.0.1:47822 → 47821)
bash services/muse-quota-guard/register-autostart.sh

# Uninstall (append --uninstall)
bash services/gemini-web-bridge/register-autostart.sh --uninstall
bash services/muse-quota-guard/register-autostart.sh --uninstall
```

Logs also live in `~/Library/Logs/AgentHubMesh/`. For the full on-device acceptance checklist, see the macOS section of [docs/TESTING_GUIDE.md](./docs/TESTING_GUIDE.md).

---

## Roadmap

- **v0.1.0 – v0.1.2 (Released)**: Single-window Windows `<270KB` borderless docking shell, strict `@mention` Command Room, 5 animated community mascots, Light/System/Dark themes, `中 / EN` UI switch, Muse 95% circuit-breaker, MV3 keepalive bridge, reverse `/mcp` dispatch hub, and pre-push privacy gate.
- **v0.1.3 (Current · macOS Adaptation & Dual Editions)**:
  - 📦 **Dual-Edition Releases**: Keeps the `<270KB` **Lite Edition** intact while introducing the **All-in-One Edition** (Electron 45 for macOS Apple Silicon/Intel & Windows x64), verified on every release with an automated real-Mac smoke test & screenshot report on `macos-latest`.
  - 🧩 **Source-Built Embedded Apps + Full Localization**: Embeds MIT-licensed **Muse4AI** (2,386 zh-CN strings + 4-source exit-IP proxy fallback against `ipinfo.io` 429) and **Happy Desktop** (2,821 zh-CN strings / 99.56% UI coverage + zero-prerequisite official `happy-agent` auto-installer + auto-skip completed welcome flow), alongside the built-in Gemini Web Chromium browser & bridge.
  - 🛡️ **Two-Layer Anti-Bypass for Port 47880**: `scripts/install-office-rules.mjs` proactive global rules + `hub/lib/cospan-watcher.mjs` strict `cwd`-scoped passive mirroring (no cross-project bleed).
- **v0.2 (Next Major Milestone)**:
  - 🐾 **Overseer-with-Whip & Group-Chat Pet Choreography (`lokicorvus/crosspet`)**: Connect to our live `GET /api/events` SSE stream (see [docs/ROADMAP-PET.md](./docs/ROADMAP-PET.md)).
  - 📊 **Agent HUD Quota/Balance Telemetry & Inline Video Playback**: Embed live quota rings and token-speed counters inside the workbench, plus inline playback for Muse4AI generated videos.
  - 💬 **Comic Speech-Bubble Onboarding Tour & Additional CLI/MCP Engines**: Mascot-guided first-run setup, WorkBuddy credit pool templates, and one-click secret-free MCP proxy generation.
  - 🍎 **macOS Signing/Notarization & Auto-Updates**: Optional Apple Developer ID notarization and seamless cross-platform auto-update delivery.

---

## Community & Feedback (WeChat Group)

Scan the QR code below with WeChat to join our **WeChat Group** for deployment help, bug reports, v0.2 feature ideas, and multi-agent workflow sharing:

<p align="center">
  <img src="./docs/images/wechat-group-qr.png" alt="WeChat Group QR Code" width="220" />
</p>

<p align="center">
  <sub>WeChat Group for God's Workhorse Office (AgentHub Mesh) · WeChat group QR codes expire every 7 days — if expired, please open a <a href="https://github.com/KoreYoshiMiao/gods-workhorse-office/issues">GitHub Issue</a> so we can refresh it.</sub>
</p>

---

## Credits & Upstream Acknowledgments

AgentHub Mesh ships zero proprietary binaries or upstream `app.asar` bundles and gratefully acknowledges the open-source ecosystem and community artists behind it (details in [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)):

- **[cospan](https://github.com/keli-wen/cospan)** (MIT) — Point-to-point cross-harness agent orchestration
- **[GemBridge](https://github.com/mingzi206-gh/GemBridge)** (MIT) — Cloud AI web-to-local workspace gateway
- **[gemini-browser-mcp](https://github.com/Walkoud/gemini-browser-mcp)** (MIT, by Walkoud) — Upstream Chrome bridge extension
- **[Happy](https://github.com/slopus/happy)** (MIT) — Multi-agent desktop & mobile harness
- **[Muse4AI](https://github.com/andrew-babo/muse4ai)** (MIT) — Meta Muse local desktop & MCP client
- **[savanna0425/llm-pet](https://github.com/savanna0425/llm-pet)** & **[lokicorvus/crosspet](https://github.com/lokicorvus/crosspet)** — Desktop pet ecosystem inspiration and community character sprites
- **Character Artists & Non-Commercial Artwork Scope**: Bilibili creator **ZipZipPipe**, **上善 / 上善无形** (DeepSeek whale-maid concept), and **CrossPet / llm-pet** contributors. All source code in `agenthub-mesh` is **MIT-licensed**; community fan-art assets and derivative icons/banners/screenshots featuring those characters (`assets/mascots/`, `assets/icon.*`, `docs/images/` excluding `wechat-group-qr.png`, and `docs/screenshots/`) require attribution and are **non-commercial / CC BY-NC-SA 4.0** (see [assets/mascots/NOTICE-LLM-PET.md](./assets/mascots/NOTICE-LLM-PET.md) and [assets/mascots/LICENSE.md](./assets/mascots/LICENSE.md)).
