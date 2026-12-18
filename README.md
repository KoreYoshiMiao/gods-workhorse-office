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
    <a href="./docs/RELEASE_NOTES_v0.1.5.md">v0.1.5 Release Notes</a> ·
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

Using **DeepSeek**, **Codex**, **Claude Code**, **Gemini Web**, **Antigravity**, and **Meta Muse** together usually means juggling six windows, copy-pasting prompts, accidentally burning tokens on idle models, clicking "Save As" on web images, and losing control the moment you step away from your desk.

**God's Workhorse Office** puts all six AI teammates into **one window**:
- **Mention-only routing (`@`)**: Only the teammate you explicitly `@mention` wakes up — zero broadcast waste;
- **Control from your phone / iPad**: Open Happy on your phone to browse rooms, send prompts, upload photos (`+`), and switch the active commander with **0 extra LLM tokens**;
- **Unlock free web quotas safely**: Turn your logged-in Gemini Web & Meta Muse quotas into local tools (saving generated images & videos straight to disk), with a **95% weekly free-quota circuit breaker** that never touches your paid balance.

| Who You Are | Instant Wins |
|---|---|
| **👨‍💻 Developers & Power Users** | End 6-window juggling; appoint any engine as **👑 Commander** with full cross-dispatch; switch cleanly between **⚡ Act / 📋 Plan / 💬 Chat** modes; step away from your desk and keep steering tasks right from your phone via Happy. |
| **🎬 Creators & Solo Builders** | Unlock **Gemini Web** & **Meta Muse** free/subscription web quotas (with Muse4AI multi-account switching), pull lossless images & videos straight to disk, and pair with DeepSeek/Muse for natural copywriting. |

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

| Happy `Artifacts` Entry · Custom Office Logo Cover | Live iPhone Capture · All 5 Teammates Replying |
|---|---|
| <img src="./docs/screenshots/mobile-happy-entry.png" alt="Happy Mobile Artifacts Entry with Office Logo" width="320" /> | <img src="./docs/screenshots/mobile-happy-chat.png" alt="Happy Mobile Command Room 5-Engine Roll Call" width="320" /> |

**3 steps to open it on iPhone / iPad / Android:**
1. **Keep desktop running**: Launch God's Workhorse Office (Lite or All-in-One) and Happy on your computer.
2. **Open Happy App → `Artifacts`**: Tap **`Artifacts`** (not the `RECENT` LLM thread list — running as an Artifact guarantees **0 extra LLM tokens**) and open **「🧭 牛马办公室 · 总指挥室」** with the Office logo.
3. **Full remote control on the go**:
   - Tap **「房间 ▼」** (top-left) to switch, create, or delete rooms;
   - Tap any of the 5 chibi avatars at the top to switch the active **👑 Commander** (syncs straight back to desktop);
   - Tap **`+`** to attach compressed photos from your phone, use quick `@` pills to dispatch, and tap or scroll the chat area to dismiss the keyboard.

---

## Meet the Six Chibi Teammates

In `v0.1.5`, **Claude (`@claude` / `@cc`)** joins as the 6th engine with matching **2-head-tall chibi art**, alongside the new **Paper Ink editorial theme**, **⚡ Act / 📋 Plan / 💬 Chat** mode switcher, **automatic multi-agent room mirroring**, and **ACK + auto-tab hardening** for Gemini Web!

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
   Messages without an `@mention` wake nobody up. Mention one teammate, and only that teammate spends tokens.
2. **Zero-Token Mobile & iPad Control (`v0.1.4`)**  
   Every desktop room, history, commander switch, and mobile photo upload syncs live through Happy's local Artifact channel without touching any LLM context window.
3. **Turn Free Web Quotas into Local Tools**  
   Reuse your existing **Gemini Web** (chat + image) and **Meta Muse** (chat + image + video, plus Muse4AI multi-account switching) quotas — generated images and videos save losslessly to disk with inline lightbox preview.
4. **95% Free Weekly Quota Circuit-Breaker for Muse**  
   <p align="center"><img src="./docs/images/safety.webp" alt="95% Weekly Quota Guard" width="760" /></p>
   Reads local quota status in read-only mode and automatically pauses write dispatches at **95%** so your never-expiring paid balance stays untouched, while switching accounts or using the other 4 engines keeps working.
5. **Transparent Multi-Agent Collaboration — No Black-Box Runs**  
   Whether you dispatch from the Command Room or an external coding agent delegates work behind the scenes, every task appears live in the matching project room (strictly isolated by working directory).
6. **Bilingual Polish & Anti-Sleep Reliability**  
   Full Simplified Chinese localization for **Muse4AI** (2,386 strings) & **Happy Desktop** (2,821 strings / 99.56%), instant **`中 / EN`** UI toggle, Light/Dark/System themes, one-click health check & repair, and background anti-throttling so Gemini & extensions stay responsive even while minimized.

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
| **2. Windows Lite Edition** | **`<270 KB` native Windows shell**: borderlessly docks your **already installed** Happy, Muse4AI, and Chrome with instant startup and minimal RAM. | **Windows power users** who already maintain local apps and want ultra-lightweight docking. |

### `v0.1.5` Package Guide

| Your Machine | Download This File |
|---|---|
| **Windows (Recommended Installer)** | `Gods.Workhorse.Office.Setup.0.1.5.exe` (~150 MB) |
| **Windows (Portable, No Install)** | `Gods.Workhorse.Office-0.1.5-win.zip` (extract & run `Gods Workhorse Office.exe`) |
| **Mac · Apple Silicon (M1 / M2 / M3 / M4)** | `Gods.Workhorse.Office-0.1.5-arm64.dmg` (recommended) or `arm64-mac.zip` |
| **Mac · Intel** | `Gods.Workhorse.Office-0.1.5.dmg` (recommended) or `-mac.zip` |
| **Windows Lite (Full Portable Pack)** | `gods-workhorse-office-lite-win-x64-v0.1.5.zip` (~10.6 MB) |
| **Windows Lite Shell Only (Existing Repo)** | `AgentHubShell-v0.1.5.exe` (`<270 KB`, replaces `shell-win\bin\AgentHubShell.exe`) |

> **First-Launch Tips:**
> - **Happy tab on a fresh machine**: The All-in-One app automatically downloads and SHA-256 verifies official `happy-agent` from `slopus/happy-agent` — just wait for the progress bar.
> - **macOS Gatekeeper notice**: Open-source builds are not Apple-notarized yet. Right-click the app in Finder → **Open** once (or run `xattr -cr "/Applications/Gods Workhorse Office.app"`).

### Let Your AI Agent Deploy It for You

Prefer a source checkout? Clone the repo and send this to Antigravity, Codex, or Claude Code:

```text
Read DEPLOY_FOR_AGENT.md in this repo and deploy agenthub-mesh on this machine.
Check the environment, install missing pieces, generate local config, and verify.
Stop and ask me whenever a login, CAPTCHA, or payment step is required.
```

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

See [docs/TESTING_GUIDE.md](./docs/TESTING_GUIDE.md) for the full end-to-end verification walkthrough, and run `scripts/scan-privacy.ps1` (or `bash scripts/scan-privacy.sh`) before pushing.

</details>

<details>
<summary><strong>2. Engineering Architecture & Safety Mechanisms</strong></summary>

- **`<270 KB` Native Windows Borderless Docking (`shell-win/`)**: Compiles in ~2s via built-in `csc.exe`, avoids cross-process `SetParent` and `WS_POPUP` swapchain breakage by combining `SetWindowRgn`, `GWLP_HWNDPARENT`, and `PerMonitorV2` DPI tracking, with Chrome anti-throttling flags built in.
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

- **🎉 v0.1.4 (Current · Zero-Token Mobile Control & Unified Chibi Visuals)**
  - 📱 **Mobile & iPad Two-Way Command Room**: Syncs via Happy `Artifacts` with **0 extra LLM tokens** — browse/create/delete rooms, switch **👑 Commander** via a 5-column chibi bar, upload compressed photos (`+`), dispatch `@mentions`, and display the Office logo cover;
  - 🎨 **Unified 5-Character Chibi Art & Desktop Stage**: Consistent 2-head-tall chibi art & circular avatars everywhere, plus a top-down **stage spotlight & hover dance** on the desktop empty-room screen;
  - ⚡ **End-to-End Stability**: Fixed Chrome/Electron background sleep throttling, upgraded Gemini bridge to a multi-profile WebSocket failover pool, updated Gemini DOM selectors, and hardened Muse response parsing & multi-`@mention` routing.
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
- **[savanna0425/llm-pet](https://github.com/savanna0425/llm-pet)** & **[lokicorvus/crosspet](https://github.com/lokicorvus/crosspet)** — Desktop pet inspiration and community character sprites
- **Community Character Artists & Non-Commercial Artwork Scope**: Thanks to Bilibili creators **ZipZipPipe**, **上善 / 上善无形** (DeepSeek whale-maid concept), and **CrossPet / llm-pet** contributors. Fan-art assets and derivative icons/banners/screenshots under `assets/mascots/`, `assets/icon.*`, `docs/images/` (excluding `wechat-group-qr.png`), and `docs/screenshots/` require attribution and are **non-commercial / CC BY-NC-SA 4.0** (see [assets/mascots/NOTICE-LLM-PET.md](./assets/mascots/NOTICE-LLM-PET.md) and [assets/mascots/LICENSE.md](./assets/mascots/LICENSE.md)).
