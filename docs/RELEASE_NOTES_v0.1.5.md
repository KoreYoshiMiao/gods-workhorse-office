# 上帝的牛马办公室 v0.1.5

这一版正式迎来第 6 位引擎 **克劳德（`@claude` / `@cc`）**，同步彻底根治了前两版反复出现的 **哈基米（Gemini 网页端）桥接超时** 与 **多 Agent 协同无法自动入房** 两大顽疾，并新增 **Paper Ink 纸墨杂志风主题** 与 **⚡ 执行 / 📋 规划 / 💬 对话** 三态派单开关。

## 本版亮点

- **第 6 位引擎 Claude（`@claude` / `@cc`）全链路正式入驻**
  - 新增同画风二头身 Q 版立绘与全套动作资产（`assets/mascots/claude/`：`avatar` / `idle` / `thinking` / `writing` / `oops`），源自 `savanna0425/llm-pet`（画师 ZipZipPipe，`CC BY-NC-SA 4.0` 非商用署名）。
  - 后端 `events` / `rooms` / `plugins` / `server` / `cospan-watcher` / `transcript-watcher` 及前端桌面端、Happy 手机端全部升级为 **6 引擎阵容**（老版本 5 引擎默认全员房自动平滑升级补齐 `claude`，无需手动重建）。
  - 全新升级主图标（**小缪宝宝居中 C 位 + 哈基米 / 白龙女 / 大肥鱼 / 克劳德四角扒边框探头**）以及 6 引擎主视觉横幅（`docs/images/hero.webp`）与路由图（`docs/images/routing.webp`）。

- **哈基米桥（8085 / 8086）彻底稳态重构**
  - **消灭黑洞连接劫持**：移除了盲目信任首个裸连接的旧兼容逻辑，强制 4 秒内完成扩展握手（`identify`）才放行，`/health` 真实上报 `extensionVersion`、`readyExtensionCount` 与 `hasGeminiTab`。
  - **5 秒 ACK 快速止损 + 5 秒 MV3 休眠重连缓冲**：扩展收到 `ask` 第一时间回执 `ack`，僵死连接 5 秒内自动剔除并故障转移，彻底告别白等 10 分钟超时。
  - **实时查 Tab + 无 Tab 自动后台拉起**：不再依赖 MV3 休眠会清空的内存缓存，未打开 Gemini 网页时自动后台打开 `https://gemini.google.com/app` 并等待就绪后派活。

- **多 Agent 协同全自动建房 / 入房（零人工拉房、零额外 Token）**
  - **新增 `TranscriptWatcher`**：本地只读增量监听 Antigravity 会话日志（`transcript.jsonl`），自动解包工具参数、过滤只读状态查询；仅在检测到真实多 Agent 协同（子代理 / Swarm / 工作流 / 哈基米 / 小缪 / cospan）时，自动提取首句真实需求作为房间名并建房同步，纯单聊不打扰。
  - **新增 `POST /api/mirror/ingest` 旁路镜像**：绕过 47880 直接调 8086 哈基米桥的外部任务也会自动同步进活跃房间。
  - **修复规则不生效问题**：`scripts/install-office-rules.mjs` 为 Antigravity 规则强制注入 `trigger: always_on` 头，确保每次新开会话自动生效。

- **显式「⚡ 执行 / 📋 规划 / 💬 对话」三态切换 + Paper Ink 纸墨杂志风**
  - 指挥室输入框上方新增三态模式开关（默认 **`⚡ 执行`**），向代码引擎注入明确执行契约，避免改代码任务退化为纯聊天；`office_dispatch` MCP 工具同步支持 `mode` 参数。
  - 新增受 Sharkode 启发的 **Paper Ink 纸墨杂志风主题**（桌面端 + Happy 手机端同步适配），修复左下角 `6/6` 成员计数与底栏 `cospan 4/4` 动态统计。

## 📥 下载指引

桌面端安装包全部在本页 **Releases（发行版）** 下方的 **Assets** 列表中下载：

| 你的情况 | 推荐下载 |
|---|---|
| 大多数 Windows 用户，想开箱即用 | `Gods.Workhorse.Office.Setup.0.1.5.exe` |
| Windows 用户，不想安装，解压就跑 | `Gods.Workhorse.Office-0.1.5-win.zip` |
| Apple Silicon Mac（M1 / M2 / M3 / M4） | `Gods.Workhorse.Office-0.1.5-arm64.dmg` |
| Intel 芯片 Mac | `Gods.Workhorse.Office-0.1.5.dmg` |
| 已有本机工具，追求极致轻量的 Windows 极客 | `gods-workhorse-office-lite-win-x64-v0.1.5.zip` |
| 已有本地仓库，只想更新轻量外壳 | `AgentHubShell-v0.1.5.exe` |

> **升级小贴士**：如果你正在使用外置 Chrome 扩展连接哈基米，升级到 `v0.1.5` 后请在 Chrome `chrome://extensions` 中点击一次刷新重载 **Gemini Bridge** 扩展，以启用新的握手与 ACK 防超时协议。

---

## 🌍 English Release Notes (`v0.1.5`)

### Highlights

- **Claude (`@claude` / `@cc`) Joins as the 6th Engine**
  - Added full matching 2-head-tall chibi mascot poses (`assets/mascots/claude/`) sourced from `savanna0425/llm-pet` (artist ZipZipPipe, `CC BY-NC-SA 4.0` non-commercial attribution).
  - Upgraded backend routing, SSE state streams, watchers, desktop UI, and the zero-token Happy mobile Artifact to all 6 engines (existing 5-engine default rooms auto-upgrade seamlessly to include `claude`).
  - Refreshed the app icon (Muse centered with Gemini, Codex, DeepSeek, and Claude peeking from the four rounded corners) along with 6-engine `docs/images/hero.webp` and `docs/images/routing.webp`.

- **Gemini Web Bridge (`8085 / 8086`) Stability Overhaul**
  - Removed the blind `first-connection` socket fallback; extensions must identify within 4s, reporting real `extensionVersion`, `readyExtensionCount`, and `hasGeminiTab`.
  - Added 5s ACK fast-failover (ending 10-minute silent hangs) and a 5s reconnect grace window for Chrome MV3 service worker wakes.
  - Extension now live-queries tabs on every request and auto-opens `https://gemini.google.com/app` in the background when no Gemini tab is open.

- **Automatic Multi-Agent Room Mirroring (Zero Manual Dragging, Zero Extra Tokens)**
  - Added `hub/lib/transcript-watcher.mjs` to passively watch local Antigravity transcripts, extract real user topics as room names, and mirror multi-agent dispatches while ignoring plain single-agent chats and read-only status checks.
  - Added `POST /api/mirror/ingest` for side-channel mirroring and fixed `scripts/install-office-rules.mjs` to emit `trigger: always_on` frontmatter for Antigravity rules.

- **Explicit `Act / Plan / Chat` Mode Switcher & Paper Ink Theme**
  - Added a 3-state dispatch mode bar (`⚡ Act` default / `📋 Plan` / `💬 Chat`) in the Command Room composer and `office_dispatch` MCP tool to prevent coding tasks from drifting into chat-only replies.
  - Added the Sharkode-inspired **Paper Ink** editorial theme across desktop and Happy mobile, and fixed dynamic `6/6` member & `cospan 4/4` status counters.
