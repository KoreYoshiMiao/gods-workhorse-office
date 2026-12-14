<div align="center">
  <img src="./assets/icon.png" alt="God's Workhorse Office · AgentHub Mesh" width="128" height="128" />
  <h1>God's Workhorse Office · AgentHub Mesh</h1>
  <p>
    <a href="https://github.com/KoreYoshiMiao/gods-workhorse-office/releases"><img src="https://img.shields.io/github/v/release/KoreYoshiMiao/gods-workhorse-office?color=7c5cff&label=Release" alt="Release" /></a>
    <a href="https://github.com/KoreYoshiMiao/gods-workhorse-office/actions/workflows/ci.yml"><img src="https://github.com/KoreYoshiMiao/gods-workhorse-office/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
    <a href="https://github.com/KoreYoshiMiao/gods-workhorse-office/stargazers"><img src="https://img.shields.io/github/stars/KoreYoshiMiao/gods-workhorse-office?style=flat&color=f59e0b" alt="Stars" /></a>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-10b981.svg" alt="License MIT" /></a>
    <img src="https://img.shields.io/badge/Windows-10%2F11_x64-0ea5e9.svg" alt="Windows" />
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

**God's Workhorse Office (AgentHub Mesh)** brings all five engines into one cozy, pastel-friendly Windows desktop hub — **assign ANY engine as the Lead (Overseer) at any time with full bidirectional any-to-any dispatch**, enjoy one taskbar icon, an auto-hiding or pinnable mini sidebar, a cute pastel Light default theme (with Starlight Dark mode across the main workbench & Muse4AI), and strict `@mention` routing so unmentioned teammates stay quiet and never burn your tokens.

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
   - **Mobile Remote Control via Happy App (Live in v0.1)**: No need to wait for the v1.0 PWA — with `cospan`, `GemBridge`, `gemini_web`, and `muse4ai` wired into Happy's `mcp.toml` (hot-editable in our Plugins Hub), you can pull out the **Happy mobile app (iOS / Android)** anywhere and remotely command all five engines on your home Windows PC.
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

See [docs/TESTING_GUIDE.md](./docs/TESTING_GUIDE.md) for the complete 7-scenario end-to-end verification walkthrough.

---

## Roadmap & v0.2 Preview

- **v0.1 (Current)**: Single-window Windows hub, 5 core tabs, strict `@mention` Command Room, 5 animated community mascots, Light/System/Dark themes, `中 / EN` UI switch, tray-aware native docking + Chrome login reuse, Muse 95% circuit-breaker, MV3 keepalive bridge, Happy/Muse4AI zh-CN patches, and pre-push privacy gate.
- **v0.2 (Coming Next)**:
  - 🐾 **Overseer-with-Whip & Group-Chat Pet Choreography (`lokicorvus/crosspet`)**: Connect to our live `GET /api/events` SSE stream so your selected Lead acts as a playful whip-toting Overseer interacting directly with dispatched worker mascots in chat and on your desktop (see [docs/ROADMAP-PET.md](./docs/ROADMAP-PET.md)).
  - 📊 **Agent HUD Quota, Balance & Token-Speed Telemetry**: Embed live 5h/7d/weekly quota rings, balances, token throughput, active session counters, and cooldown timers right inside the workbench.
  - 💬 **Cartoon Speech-Bubble Onboarding Tour**: Mascot-led comic speech bubbles guiding manual first-time installers through account binding, proxy/routing setup, Chrome extension reload, Muse 95% guard checks, and first `@mention` dispatch.
  - 🎨 **Full Cross-App Dark Sync & Source-Built Happy Localization**: Unified dark-mode synchronization across all docked hosts (including Happy Desktop) plus clean source-built localization without touching signed official binaries.
  - 🔄 **Built-in Hub `/mcp` Reverse Endpoint & Inline Video Player**: Out-of-the-box reverse dispatch from external clients into Command Room plus native inline playback for Muse4AI generated videos.
  - ⚡ **WorkBuddy Credit Pool via DSH & Auto MCP Config Wizard**: Guided low-cost routing template plus one-click secret-free stdio proxy generation for installed AI clients.
- **v0.3**: macOS support (`launchd` services & native desktop shell).
- **v1.0**: Mobile PWA from the same web frontend.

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
