# 上帝的牛马办公室 v0.1.7

这一版把总指挥室从「能聊天」推进到「能干活、能管房、能审 diff」的工作台：**房间生命周期与智能排序**、**工作台交互升级与 Git Diff 审阅抽屉**、**Git Worktree 隔离工作区**、**统一审批/待办与定时自动化中心（含 Happy 手机端同步）**、**4 列自动化看板与小队编制预设**、**倒后镜（Rearview）零隐私诚实足迹账本**、**Secret Shield 请求头脱敏加固**、**双桌面端贴合与桥接稳态加固**，并补上桌面端的**最小化到系统托盘**；单测也从 6 套 / 58 个用例扩到 **15 套 / 221 个用例全绿**。

## 本版亮点

- **房间生命周期与智能排序（Room Lifecycle & Smart Sorting）**
  - 房间按**最新更新倒序**排列：🧭 主调度室置顶 → 置顶房间倒序 → 活跃房间倒序；归档房间自动沉底，不再和前一天的讨论混在一起。
  - 支持**置顶 / 归档 / 取消归档**、**批量清理**（`POST /api/rooms/bulk-archive`、`POST /api/rooms/purge-archived`）以及 **Markdown 快照导出**：归档时把房间沉淀成 Markdown 快照，保存在 `hub/data/archives/`。
  - **可配置的自动归档 / 自动清理策略**：默认 3 天未活跃自动归档（`autoArchiveEnabled` / `autoArchiveDays`）、最多保留 15 个活跃房间（`maxActiveRooms`）、归档时自动导出快照（`autoExportOnArchive`）；自动清理归档默认关闭（`autoDeleteArchivedDays: 0`，安全优先），并默认保护主调度室、置顶房间与 Muse 雷达房间。
  - **自动重新唤醒**：归档房间收到新消息或被派单时自动取消归档并恢复活跃，历史上下文不丢。

- **工作台交互升级与 Git Diff 审阅（Workbench UX & Git Diff Drawer）**
  - 侧边栏新增**状态筛选**：全部 / 运行中 / 未读 / 置顶，配合**运行中 / 待关注状态环**，一眼看出哪个房间在跑、哪个房间有话没看。
  - **Ctrl+K 命令面板**：按组列出快捷动作、房间、归档房间与引擎，键盘直达。
  - **任务完成桌面通知**：任务跑完弹系统通知，可一键开关。
  - **每房间独立消息队列** + **对话分叉**（`POST /api/rooms/:id/fork`）：同一个房间连续派单按队列串行，不抢话；想另开一条思路时直接把当前对话分叉成新房间。
  - 新增可折叠的**右侧 Git Diff 审阅抽屉**：查看房间工作区的改动状态与逐文件 diff，支持**审阅提示词注入**（把 diff 引用给指定引擎复审）与**直接提交**（填写提交信息后提交改动）。

- **Git Worktree 隔离工作区（Git Worktree Isolation）**
  - 新建房间时可勾选 **绑定独立 Git Worktree 分支**，房间的 `cwd` 自动指向该 worktree，多个房间并行改同一个仓库互不踩踏。
  - 房间内可**查看分支状态**（改动文件、领先/落后提交），并可**一键合并并归档**（`merge-archive`）。
  - 内置**脏工作区保护**与**冲突自动中止**：主仓库有未提交改动时拒绝合并，合并冲突自动中止并保持主仓库干净，不留半成品。

- **统一审批 / 待办与定时自动化中心 + 手机同步（Unified Approval & Automations Center + Mobile Sync）**
  - 顶栏新增**实时 SSE 角标**，待处理数量即时刷新。
  - 面板分三个页签：**待处理 / 定时自动化 / 已处理历史**；审批支持批准 / 拒绝与备注，审批与桌面的 `desktopInbox` 待领取任务、Muse 额度守卫告警统一聚合。
  - 新增第 8 个 MCP 工具 **`office_request_approval`**，任何引擎都能把「需要人拍板」的动作挂到统一审批中心，不再靠聊天里喊一声。
  - **60 秒调度器**按 `intervalMinutes` 轮询到期的定时自动化任务并串行执行（`/api/automations` 增删改与立即执行）。
  - **Happy 手机端零 Token 审批抽屉同步**：审批快照（≤ 80 KiB）经 Artifact KV 下发到手机，手机上可直接批准 / 拒绝并回传指令。

- **最小化到系统托盘（Minimize to System Tray）**
  - **关闭即最小化到托盘**，不再误退出；托盘图标**双击恢复**，右键菜单提供恢复与彻底退出。
  - Windows 新增**单实例唤醒互斥量**（注册窗口消息 `AgentHubShell_WakeFromTray`）：再次启动不再开第二个进程，而是唤醒已在托盘里的主窗口。
  - `shell-win` 与 `shell-electron` **双壳统一**：停靠窗口在最小化时零漏出隐藏，恢复后重新收拢。

- **4 列自动化看板与小队编制预设（4-Column Automated Boards & Squad Presets）**
  - 看板采用服务端状态机 **`todo → doing → review → done`** 四列（`hub/lib/boards.mjs` + `ui/boards-panel.js`，路由 `/api/boards`）。
  - 点击**「开始执行」**由服务端**原子建房**（可选同时创建**独立 Git Worktree 分支**），自动注入 **Standing Orders** 与 **`[Board context]`** 派单；正文 / 上下文内误写的 `@` 一律转为全角以防误唤醒。
  - 完工后卡片**自动滑入「待验收」**列（`review`）；若派发需要审批则标记 **`needsYou`** 留在 `doing` 列；待验收卡片可**一键跳到 Diff 抽屉**进行审阅。
  - 内置 **4 套编制预设**：`solo`（单兵直派）/ `dev-squad`（开发小队）/ `review-squad`（审查小队）/ `research-squad`（调研小队），各自附带对应的常设指令（Standing Orders）。

- **倒后镜（Rearview）零隐私诚实足迹账本（Rearview Zero-Privacy Honest Footprint Ledger）**
  - 仅记录 **13 个封闭词表系统站点**（`dispatch`、`route`、`loop_guard`、`quota_guard`、`desktop_bridge`、`inbox`、`cospan`、`worktree`、`approval`、`board`、`mcp`、`tool`、`mobile_sync`），**fail-closed 丢弃未知名称**，不写 prompt、路径、文件名或身份。
  - 使用**分钟级 UTC 时间戳**（`YYYY-MM-DDTHH:MMZ`）与**单调降级状态**（`✓ → ? → !`，失败不被后续重试成功抹除）。
  - **60 分钟未收尾**的开放链诚实落为 `?`（未知），而不是 `✓`。
  - 支持**双栏 JSONL / 文本冻结导出**（`POST /api/rearview/freeze`），导出时自动剥离 `roomId`；全程**零网络上传通道**。

- **Secret Shield 请求头脱敏加固（Secret Shield Auth Header Hardening）**
  - 新增遮盖 **`Authorization: Bearer / Token / Basic / ApiKey`**（8+ 字符不透明令牌）以及 **`X-API-Key` / `X-Auth-Token` / `Api-Key` / `Access-Token`** 请求头。
  - 继续复用**占位符白名单**，保留 `YOUR_TOKEN`、`process.env.API_KEY`、`REPLACE_ME` 等占位符与图片 base64 数据，不被误伤。

- **双桌面端贴合与桥接稳态加固（Dual Desktop Docking & Bridge Reliability）**
  - **`MuseWatcher` 真实 Markdown 正文渲染**：直接从 `%APPDATA%\MuseStudio\employees\<id>\blobs\<sha256>` 以只读方式读取并渲染雷达/记忆文件真实 Markdown 正文（内置路径穿越与二进制检测护栏，触发器瘦身为单行避免重复元数据气泡）。
  - **`WindowDocker` 最小化/托盘外部唤起自动脱靠**：新增 800ms 最小化宽限期与 `ReleaseDockedForExternalShow`——主壳最小化/托盘期间保持停靠窗口零漏出；超过 800ms 后若用户从外部打开已停靠应用（`Muse.Root`、`Muse4AI`、`Gemini`、`Happy`），自动脱靠恢复可见并还原任务栏按钮（清 `owner`、去 `WS_EX_TOOLWINDOW`、保留 `WS_EX_APPWINDOW`），彻底根治假闪退。
  - **双桌面端防遮挡、非阻塞唤醒与 61 工具直操提示词**：Gemini 启动去掉预热 `--hide`，统一通过 `GEMINI_LAUNCH_ARGS` 启用防遮挡三件套（`--force-renderer-accessibility --disable-features=CalculateNativeWinOcclusion --disable-backgrounding-occluded-windows`）；`ensureDesktopAppReady` 等待循环内连续 3 次 `running: true` 且 `uiaActive: false` 主动补调 `wake` 并修正失败分支硬编码 `running: false` 误报；`uia-driver.ps1` 加固非阻塞 `ShowWindowAsync` 唤醒、`Test-WindowHidden`、`Test-PromptReadbackMatched` 注入回读校验与任务模式按钮 DOM 重查；Meta Muse 桌面端派单提示词明确直调统一远程 MCP 网关的 61 个本机工程工具（`read_file`/`edit_file`/`write_file`/`run_shell` 等）与 `office_complete_inbox` 回执（仅回执禁用 Windows 节点 `files.write` 写 `.receipt.json`），默认独立完成不擅自转派。

- **质量与单测升级（Expanded Test & CI Gates）**
  - 单测从 **6 套 / 58 个用例**扩展到 **15 套 / 221 个测试用例全绿**（`npm test`）：新增房间生命周期 `rooms`、Git Diff `git-diff`、工作台 UI 辅助 `p1-ui-helpers` / `p2-ui-helpers`、消息队列 `room-queue`、Worktree 隔离 `worktree`、审批与自动化中心 `approval-center`、倒后镜 `rearview`、4 列看板 `boards` 共 9 套新测试。
  - CI 补齐全部新增 UI 模块的语法检查，并继续强制执行零泄露隐私扫描。

## 📥 下载指引

桌面端安装包全部在本页 **Releases（发行版）** 下方的 **Assets** 列表中下载：

| 你的情况 | 推荐下载 |
|---|---|
| 大多数 Windows 用户，想开箱即用 | `Gods.Workhorse.Office.Setup.0.1.7.exe` |
| Windows 用户，不想安装，解压就跑 | `Gods.Workhorse.Office-0.1.7-win.zip` |
| Apple Silicon Mac（M1 / M2 / M3 / M4） | `Gods.Workhorse.Office-0.1.7-arm64.dmg` |
| Intel 芯片 Mac | `Gods.Workhorse.Office-0.1.7.dmg` |
| 已有本机工具，追求极致轻量的 Windows 极客 | `gods-workhorse-office-lite-win-x64-v0.1.7.zip` |
| 已有本地仓库，只想更新轻量外壳 | `AgentHubShell-v0.1.7.exe` |

> **升级小贴士**：
> - 房间归档不会删除内容：快照保存在 `hub/data/archives/`，给归档房间发消息或派单会自动唤醒它。
> - 想恢复旧习惯的「关窗即退出」，可在系统托盘右键菜单选择「彻底退出」，或在设置里关闭最小化到托盘。

---

## 🌍 English Release Notes (`v0.1.7`)

### Highlights

- **Room Lifecycle & Smart Sorting**
  - Rooms are sorted by latest activity, newest first: the 🧭 Command Room stays on top, then pinned rooms, then active rooms; archived rooms sink to the bottom so yesterday's thread never mixes with today's.
  - **Pin / archive / unarchive**, **bulk cleanup** (`POST /api/rooms/bulk-archive`, `POST /api/rooms/purge-archived`) and **Markdown snapshot export**: archiving writes a Markdown snapshot into `hub/data/archives/`.
  - **Configurable auto-archive / auto-delete policy**: default 3-day inactivity auto-archive (`autoArchiveEnabled` / `autoArchiveDays`), max 15 active rooms (`maxActiveRooms`), snapshot export on archive (`autoExportOnArchive`), and archived auto-delete off by default (`autoDeleteArchivedDays: 0`, safety first), with the Command Room, pinned rooms and Muse radar room protected.
  - **Automatic re-wake**: a new message or dispatch in an archived room unarchives it and restores it to active with its full history intact.

- **Workbench UX & Git Diff Drawer**
  - Sidebar **status filters** (All / Running / Unread / Pinned) plus a **running / needs-attention status ring** so you can tell at a glance which room is working and which has unread replies.
  - **Ctrl+K command palette** grouped into quick actions, rooms, archived rooms and engines.
  - **Desktop notification on task completion**, toggleable.
  - **Per-room message queue** plus **conversation fork** (`POST /api/rooms/:id/fork`): dispatches in one room serialize instead of stepping on each other, and any thread can be forked into a new room.
  - A collapsible **right-hand Git Diff review drawer** shows working-tree status and per-file diffs, and supports **review prompt injection** (quote a file's diff to an engine for review) as well as **direct commit**.

- **Git Worktree Isolation**
  - Optionally bind a **dedicated Git Worktree branch** when creating a room; the room's `cwd` points at that worktree, so several rooms can work in the same repository without stepping on each other.
  - Inspect branch state (changed files, ahead/behind commits) from inside the room, and **merge and archive in one click** (`merge-archive`).
  - Built-in **dirty working-tree protection** and **automatic abort on conflict**: merging refuses when the main repository has uncommitted changes, and a conflicted merge aborts cleanly leaving the main repo untouched.

- **Unified Approval & Automations Center + Mobile Sync**
  - A live **SSE badge** in the top bar tracks pending items in real time.
  - Three tabs — **Pending / Scheduled automations / History** — with approve / reject plus notes; approvals, pending `desktopInbox` tasks and Muse quota-guard alerts are aggregated in one place.
  - New 8th MCP tool **`office_request_approval`**: any engine can route a "needs a human decision" step to the unified center instead of asking in chat.
  - A **60-second scheduler** runs due scheduled automations serially by `intervalMinutes` (`/api/automations` create / update / delete / run-now).
  - **Zero-token Happy mobile approval drawer sync**: the approval snapshot (≤ 80 KiB) is pushed to the phone through Artifact KV, and approvals can be decided right from the phone.

- **Minimize to System Tray**
  - **Closing the window minimizes to the tray** instead of exiting; **double-click the tray icon** to restore, and the context menu offers restore and full exit.
  - Windows gains a **single-instance wake mutex** (registered window message `AgentHubShell_WakeFromTray`): a second launch wakes the existing tray window instead of spawning another process.
  - **`shell-win` and `shell-electron` behave the same**, and docked windows hide with zero leakage when minimized, then re-tuck on restore.

- **4-Column Automated Boards & Squad Presets**
  - A server-side **`todo → doing → review → done`** state machine (`hub/lib/boards.mjs` + `ui/boards-panel.js`, routes under `/api/boards`).
  - Clicking **"Start"** creates the room **atomically on the server** (optionally with a **dedicated Git Worktree branch**) and dispatches with **Standing Orders** and **`[Board context]`** injected; stray `@` characters in the body or context are converted to full-width to avoid false engine wakes.
  - On completion the card **slides automatically into "Review"** (`review`); when a dispatch needs approval it is flagged **`needsYou`** and stays in `doing`; a review card can **jump straight to the Diff drawer**.
  - Four built-in **squad presets**: `solo`, `dev-squad`, `review-squad` and `research-squad`, each with its own Standing Orders.

- **Rearview Zero-Privacy Honest Footprint Ledger**
  - Records only a **closed vocabulary of 13 system waypoints** (`dispatch`, `route`, `loop_guard`, `quota_guard`, `desktop_bridge`, `inbox`, `cospan`, `worktree`, `approval`, `board`, `mcp`, `tool`, `mobile_sync`), **fails closed by dropping any unknown name**, and never writes prompts, paths, filenames or identities.
  - Uses **minute-granularity UTC timestamps** (`YYYY-MM-DDTHH:MMZ`) and a **monotonic degrading status** (`✓ → ? → !`), so a failure is never erased by a later successful retry.
  - Chains left **open for 60 minutes** honestly land as `?` (unknown) rather than `✓`.
  - Supports a **two-column JSONL / text freeze export** (`POST /api/rearview/freeze`) that strips `roomId`, with **zero network upload channel**.

- **Secret Shield Auth Header Hardening**
  - Now also masks **`Authorization: Bearer / Token / Basic / ApiKey`** (8+ character opaque tokens) and **`X-API-Key` / `X-Auth-Token` / `Api-Key` / `Access-Token`** headers.
  - Still reuses the **placeholder allow-list**, preserving placeholders such as `YOUR_TOKEN`, `process.env.API_KEY` and `REPLACE_ME` as well as image base64 data.

- **Dual Desktop Docking & Bridge Reliability**
  - **`MuseWatcher` real Markdown body rendering**: directly reads and renders radar/memory Markdown bodies read-only from `%APPDATA%\MuseStudio\employees\<id>\blobs\<sha256>` with path-traversal and binary-detection guards, slimming triggers to a single line to avoid duplicate metadata bubbles.
  - **`WindowDocker` auto-undock on external launch**: adds an 800ms minimize grace period and `ReleaseDockedForExternalShow`—docked windows stay zero-leak hidden while the main shell is minimized or in the tray, and after 800ms externally opening any docked app (`Muse.Root`, `Muse4AI`, `Gemini`, `Happy`) automatically undocks it to restore visibility and its taskbar button (clearing `owner` & `WS_EX_TOOLWINDOW`, keeping `WS_EX_APPWINDOW`), eliminating false crashes.
  - **Anti-occlusion launch, non-blocking wake & 61-tool MCP direct-call prompts**: Gemini drops prewarm `--hide` and uses the `GEMINI_LAUNCH_ARGS` anti-occlusion trio (`--force-renderer-accessibility --disable-features=CalculateNativeWinOcclusion --disable-backgrounding-occluded-windows`); `ensureDesktopAppReady` actively calls `wake` after 3 consecutive `running: true && uiaActive: false` polls and fixes hardcoded `running: false` error reporting; `uia-driver.ps1` adds non-blocking `ShowWindowAsync` wake, `Test-WindowHidden`, `Test-PromptReadbackMatched` submit verification, and task-mode toggle DOM re-query; Meta Muse desktop dispatch prompts directly invoke the 61 local engineering tools on the unified remote MCP gateway (`read_file`/`edit_file`/`write_file`/`run_shell`, etc.) + `office_complete_inbox` (forbidding Windows node `files.write` only for `.receipt.json` receipts) and default to standalone completion without unauthorized handoffs.

- **Expanded Test & CI Gates**
  - Unit coverage grew from **6 suites / 58 cases** to **15 suites / 221 test cases, all green** (`npm test`): nine new suites cover room lifecycle (`rooms`), Git diff (`git-diff`), workbench UI helpers (`p1-ui-helpers` / `p2-ui-helpers`), message queue (`room-queue`), Worktree isolation (`worktree`), the approval & automations center (`approval-center`), Rearview (`rearview`) and 4-column boards (`boards`).
  - CI now syntax-checks every new UI module and keeps the mandatory zero-leak privacy scan.

### 📥 Download Guide

| Your Machine | Download |
|---|---|
| Most Windows users, ready out of the box | `Gods.Workhorse.Office.Setup.0.1.7.exe` |
| Windows, no install, extract and run | `Gods.Workhorse.Office-0.1.7-win.zip` |
| Apple Silicon Mac (M1 / M2 / M3 / M4) | `Gods.Workhorse.Office-0.1.7-arm64.dmg` |
| Intel Mac | `Gods.Workhorse.Office-0.1.7.dmg` |
| Windows power users who want the lightest shell | `gods-workhorse-office-lite-win-x64-v0.1.7.zip` |
| Existing local repo, shell upgrade only | `AgentHubShell-v0.1.7.exe` |

> **Upgrade Tips**:
> - Archiving never deletes anything: snapshots live in `hub/data/archives/`, and sending a message or dispatch to an archived room wakes it back up.
> - To restore the old "close window exits the app" habit, use **Exit** from the tray context menu or turn off minimize-to-tray in settings.
