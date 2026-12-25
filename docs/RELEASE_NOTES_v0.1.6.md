# 上帝的牛马办公室 v0.1.6

这一版把 **Gemini 桌面端** 与 **Meta Muse 桌面端** 扶正为默认主通道，让六位 AI 引擎真正在你桌面上「原生协同」；同时新增 **统一远程 MCP 网关（`:47881`）**、**Gemini 桌面端任务模式与图片/视频自动落盘**、**Meta Muse 异步收件箱与只读 SQLite 镜像**，并用 **双向防环** 与 **6 套单测（58 个用例）** 把跨引擎接力彻底锁稳。

## 本版亮点

- **双原版桌面端原生协同（默认主通道）**
  - Gemini 桌面端与 Meta Muse 桌面端成为默认派单通道：`@哈基米` 默认在你桌面的 Gemini 里干活，`@小缪` 默认在你桌面的 Meta Muse 里干活。
  - **8086 网页桥**（`@网页gemini`）与 **47822 多员工池**（`@muse-ops` / `@小缪员工` / `@小缪:<岗位>`）作为无缝备选与专项分流保留；Gemini 桌面端不可用时自动降级回 8086 网页桥，派单不落空。

- **统一远程 MCP 网关（`:47881`）**
  - 新增本机统一远程 MCP 网关，提供 Streamable HTTP MCP 入口，聚合 `office_*` 工具与受管工具引擎。
  - **洁净室 OAuth 2.1 授权码 + PKCE S256**，配套 **一次性 PIN** 门禁：PIN 仅本机回环可获取，scrypt 哈希存储，连续 5 次失败锁定 5 分钟；支持 RFC 9728 / 8414 / 7591 元数据与动态客户端注册。
  - **Secret Shield 出站密钥脱敏**：`office_*` 工具结果返回前统一打码密钥、令牌与个人路径，同时保留代码标识符与图片 base64 数据。
  - **Tailscale Funnel 支持**：通过 `TAILSCALE_FUNNEL_URL` / `OFFICE_FUNNEL_URL` 只读探测 Funnel 状态，Hub 侧绝不暴露明文密钥。

- **Gemini 桌面端任务模式增强 + 媒体自动落盘 + 原生贴合**
  - 新增任务模式增强与**图片 / 视频（`.png` / `.mp4`）自动落盘**，生成结果直接归档到 `pictures/gemini/` 并在聊天室灯箱预览。
  - 原「Gemini 网页端」页签已更名为「Gemini 桌面端」（英文 **Gemini Desktop**），页签状态绿点同时联动 `Gemini.exe` 进程与网页桥。
  - Windows 侧新增**原生无边框贴合 `Gemini.exe`**：自动**排除 540×500 的迷你小窗**，并支持**隐藏主窗兜底**；贴合态下 `uia-driver.ps1` 通过 Win32 `EnumWindows` 兜底稳定定位窗口；主壳最小化/拖动时自动收拢并隐藏后台停靠窗（零裸露漂浮窗）；想回退旧通道时设置 `AGENTHUB_GEMINI_MODE=chrome` 即可。

- **Meta Muse 桌面端：异步收件箱 + 自动唤醒预热 + 只读镜像 + 95% 硬熔断**
  - 新增 **`office_inbox` 异步收件箱**（`office_pull_inbox` / `office_complete_inbox`）与**自动唤醒预热**：派单前自动拉起并唤醒桌面端，繁忙或前台护栏命中时任务自动入队，由 Meta Muse 定时任务或手动接单回传。
  - 新增 **`MuseWatcher` 只读 SQLite 镜像**：以 `readOnly` 方式镜像本地 `muse.sqlite`，把任务与雷达文件实时同步到 **「📡 Muse 雷达与任务」** 房间并推送到手机 Happy。
  - 子岗位支持**多员工路由**：`@小缪:handle` / `@muse:handle` 直连 47822 多员工池；**95% 周额度硬熔断**桌面端与多员工池共用同一把锁，绝不动付费余额。
  - Windows 侧新增独立的「Muse 桌面端」（英文 **Muse Desktop**）**原生无边框贴合页签**：支持贴合官方 Meta Muse 桌面端（`Muse.Root.exe`，按窗口类与样式**排除 100×72 置顶悬浮小球**），同时保留原有 **Muse4AI** 与 **Happy** 页签一键切换，后台继续保持驻留预热。

- **双向防环 + 全量 6 套单测（58 个测试用例）**
  - 每次派单携带 `traceId` / `hopCount` / `visitedEngines`：`hopCount` 达上限或目标引擎已在 `visitedEngines` 中时直接拒绝执行并回执原因，跨引擎接力不会死循环。
  - 新增桌面桥、收件箱、Muse 镜像、远程网关测试，**6 套单测共 58 个用例全部通过**（`npm test`）。

## 📥 下载指引

桌面端安装包全部在本页 **Releases（发行版）** 下方的 **Assets** 列表中下载：

| 你的情况 | 推荐下载 |
|---|---|
| 大多数 Windows 用户，想开箱即用 | `Gods.Workhorse.Office.Setup.0.1.6.exe` |
| Windows 用户，不想安装，解压就跑 | `Gods.Workhorse.Office-0.1.6-win.zip` |
| Apple Silicon Mac（M1 / M2 / M3 / M4） | `Gods.Workhorse.Office-0.1.6-arm64.dmg` |
| Intel 芯片 Mac | `Gods.Workhorse.Office-0.1.6.dmg` |
| 已有本机工具，追求极致轻量的 Windows 极客 | `gods-workhorse-office-lite-win-x64-v0.1.6.zip` |
| 已有本地仓库，只想更新轻量外壳 | `AgentHubShell-v0.1.6.exe` |

> **升级小贴士**：
> - 升级后 `@哈基米` 默认改走 **Gemini 桌面端**，`@小缪` 默认改走 **Meta Muse 桌面端**；如需沿用旧的 Chrome 网页通道，设置环境变量 `AGENTHUB_GEMINI_MODE=chrome` 即可回退。
> - 若你要把办公室接到远端客户端，请通过 `:47881` 的远程 MCP 网关 + 一次性 PIN 完成 OAuth 2.1 授权，不要在聊天或文档里明文粘贴密钥。

---

## 🌍 English Release Notes (`v0.1.6`)

### Highlights

- **Dual Native Desktop Collaboration (Default Primary Channel)**
  - Gemini Desktop and Meta Muse Desktop now take dispatches by default: `@哈基米` runs in your desktop Gemini app, `@小缪` runs in your desktop Meta Muse app.
  - The **8086 web bridge** (`@网页gemini`) and the **47822 multi-employee pool** (`@muse-ops` / `@小缪员工` / `@小缪:<handle>`) remain as seamless fallbacks and specialist lanes; when Gemini Desktop is unavailable, dispatches degrade automatically to the 8086 web bridge.

- **Unified Remote MCP Gateway (`:47881`)**
  - A loopback-only unified remote MCP gateway exposes Streamable HTTP MCP and aggregates `office_*` tools with the managed tool engine.
  - **Clean-room OAuth 2.1 authorization code + PKCE S256** with a **one-time PIN** gate (loopback-only retrieval, scrypt-hashed, 5 failures → 5-minute lock), plus RFC 9728 / 8414 / 7591 metadata and Dynamic Client Registration.
  - **Secret Shield outbound redaction** scrubs secrets, tokens and personal paths from `office_*` tool responses while preserving code identifiers and image base64 payloads.
  - **Tailscale Funnel support** via read-only `TAILSCALE_FUNNEL_URL` / `OFFICE_FUNNEL_URL` probing — the Hub never exposes plaintext secrets.

- **Gemini Desktop: Task Mode + Media Auto-Save + Native Docking**
  - Task-mode enhancements and **automatic `.png` / `.mp4` archiving** into `pictures/gemini/` with inline lightbox preview.
  - The former 「Gemini 网页端」 tab is now renamed **Gemini Desktop** (「Gemini 桌面端」), and its status dot links both the `Gemini.exe` process and the web bridge.
  - Windows native borderless docking for **`Gemini.exe`**, **excluding the 540×500 mini window** and supporting **hiding the main window as a fallback**, paired with Win32 `EnumWindows` docked-window discovery in `uia-driver.ps1` and minimize/drag zero-leak window hiding (`SetOwnerMinimized` + `RefreshGeometry`); set `AGENTHUB_GEMINI_MODE=chrome` to roll back to the legacy Chrome channel.

- **Meta Muse Desktop: Async Inbox + Auto-Wake Prewarm + Read-Only Mirror + 95% Hard Fuse**
  - New **`office_inbox` async inbox** (`office_pull_inbox` / `office_complete_inbox`) and **auto-wake prewarm** — the app is launched and woken before dispatch, and queued tasks are picked up by a Meta Muse scheduled task or by hand when the desktop is busy or the foreground guard fires.
  - New **`MuseWatcher` read-only SQLite mirror**: mirrors local `muse.sqlite` in `readOnly` mode, syncing tasks and radar files into the **「📡 Muse 雷达与任务」** room and straight to phone Happy.
  - Sub-role **multi-employee routing** via `@小缪:handle` / `@muse:handle` into the 47822 pool; the **95% weekly quota hard fuse** is shared by desktop and the multi-employee pool and never touches your paid balance.
  - On Windows, an independent **Muse Desktop** (「Muse 桌面端」) **native borderless dock tab** docks the official Meta Muse desktop app (`Muse.Root.exe`, excluding the 100×72 topmost floating orb by window class and style), while the existing **Muse4AI** and **Happy** tabs keep one-click switching and stay resident prewarmed in the background.

- **Bidirectional Loop Protection + Full 6-Suite Unit Coverage (58 Test Cases)**
  - Every dispatch carries `traceId` / `hopCount` / `visitedEngines`; when the hop cap is reached or a target already appears in `visitedEngines`, the dispatch is refused with an explicit reason — no infinite cross-engine relay loops.
  - New suites for the desktop bridge, inbox, Muse mirror and remote gateway: **6 suites / 58 test cases, all green** (`npm test`).

### 📥 Download Guide

| Your Machine | Download |
|---|---|
| Most Windows users, ready out of the box | `Gods.Workhorse.Office.Setup.0.1.6.exe` |
| Windows, no install, extract and run | `Gods.Workhorse.Office-0.1.6-win.zip` |
| Apple Silicon Mac (M1 / M2 / M3 / M4) | `Gods.Workhorse.Office-0.1.6-arm64.dmg` |
| Intel Mac | `Gods.Workhorse.Office-0.1.6.dmg` |
| Windows power users who want the lightest shell | `gods-workhorse-office-lite-win-x64-v0.1.6.zip` |
| Existing local repo, shell upgrade only | `AgentHubShell-v0.1.6.exe` |

> **Upgrade Tips**:
> - After upgrading, `@哈基米` defaults to **Gemini Desktop** and `@小缪` defaults to **Meta Muse Desktop**; set `AGENTHUB_GEMINI_MODE=chrome` to keep the legacy Chrome web channel.
> - To connect a remote client, authorize through the `:47881` remote MCP gateway with the one-time PIN; never paste secrets in chat or docs.
