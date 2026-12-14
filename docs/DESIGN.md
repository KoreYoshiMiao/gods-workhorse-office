# God's Workhorse Office · AgentHub Mesh v0.1 — Architecture & Design Specification

## 1. Vision & Scope
**God's Workhorse Office** (`上帝的牛马办公室`, repo: `agenthub-mesh`) unifies five AI engines (**Codex**, **Antigravity (`agy`)**, **DeepSeek Harness (`dsh`)**, **Gemini Web**, and **Meta Muse / Muse4AI**) inside a single lightweight Windows desktop shell with bilingual `中 / EN` UI, auto-hide/pinnable sidebar, Light/System/Dark themes (shell + Muse4AI; full cross-app dark sync incl. Happy planned for v0.2), anti-ban/quota-protection services, reproducible localization patches, and a one-click Plugin Hub.

- **v0.1 Target**: Windows 10/11 desktop shell (`shell-win/`) + cross-platform Node.js Hub & Web UI (`hub/`, `ui/`, `services/`).
- **Cross-Platform Separation**: All orchestration, Command Room chat, Plugin Hub logic, and UI live in cross-platform Node.js + HTML/CSS/JS so macOS (`v0.3`) and Mobile PWA (`v1.0`, replacing Happy mobile) require zero core rewrite.

## 2. Single-Window 5-Tab Desktop Architecture
Outer native Windows host (`AgentHubShell.exe`, compiled locally via Windows built-in `csc.exe` + Edge WebView2, `<2 MB`) hosts:
1. **🧭 总指挥室 (Command Room)**: Built-in Chinese multi-agent group chat. Users create rooms, pick workspace directories, invite engines, and dispatch with **strict `@mention` routing** (`@codex`, `@dsh`, `@反重力`, `@哈基米`, `@小缪`). Unmentioned agents receive **zero messages and consume zero tokens**. Supports quote-reply (`引用回复`) to pass minimal targeted context between agents.
2. **😊 Happy**: Borderless Win32 synchronized docking of real `Happy.exe` into the right viewport (hiding duplicate taskbar icon via `WS_EX_TOOLWINDOW`, zero cross-process `SetParent` IME bugs) + one-click re-applicable DOM Simplified Chinese patch (`patches/happy-zh-cn/`).
3. **✨ Muse4AI**: Borderless Win32 synchronized docking of real `Muse4AI.exe` into the right viewport + reproducible 2,386-entry Simplified Chinese patch (`patches/muse4ai-zh-cn/`), guarded by local `127.0.0.1:47822` 95% weekly quota hard circuit-breaker.
4. **🌐 Gemini**: Borderless Win32 synchronized docking of a real Chrome `--app=https://gemini.google.com/app` window reusing the user's active Chrome login & extensions by default (with opt-in isolated `profiles\chrome-gemini` via `AGENTHUB_GEMINI_ISOLATED=1`), running the enhanced `v1.2.1` Chrome extension (`extensions/gemini-browser-mcp-enhanced/`) with MV3 `chrome.alarms` keepalive.
5. **⚙️ 插件与部署库 (Plugin & Setup Hub)**: Card-based status checks, doctor/install/open actions for `cospan` & `GemBridge`, start/stop/restart for `gemini-web-bridge` (8085/8086) & `muse-quota-guard` (47822), `mcp-stdio-proxy` & patch management (`Muse4AI zh-CN`, fuse-aware `Happy zh-CN`), Happy `happy.toml`/`mcp.toml` hot-config editor, plus sidebar Health Check & Privacy Scan modals.

## 3. Core Safety, Anti-Ban & Privacy Invariants
- **Loopback Only**: All local bridges bind strictly to `127.0.0.1`.
- **Zero Plaintext Secrets**: Tokens are resolved dynamically from environment variables / Windows user registry, never hardcoded in files or Git.
- **Anti-Ban Discipline**: Gemini shared bridge enforces concurrency = 1 FIFO queue, 5s cooldown, and zero auto-retries on 429/CAPTCHA.
- **95% Weekly Quota Guard**: Muse proxy reads local `muse.sqlite` read-only via `%APPDATA%\MuseStudio\data\muse.sqlite` (overridable via `MUSE_DB_PATH`) and blocks all mutating tools at `>=95%` weekly usage or `additional.usedPercent > 0%`.
- **Zero Third-Party Binaries & Zero PII in Git**: Verified by `scripts/scan-privacy.ps1` before every push.
