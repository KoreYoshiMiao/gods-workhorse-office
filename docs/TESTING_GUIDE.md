# 上帝的牛马办公室（AgentHub Mesh / God's Workhorse Office v0.1.7）端到端测试验收手册

本手册用于发版前或本机部署后的全流程验收：场景一至十六为 Windows 核心场景（含 v0.1.7 房间生命周期、Diff 抽屉、Worktree 隔离、审批与自动化中心、系统托盘，以及双原版桌面端贴合、最小化零漏出、远程 MCP 网关与单测门禁）；文末附「macOS 真机首测验收清单」（M1–M7）。

## 测试记录头

- [ ] 版本：`上帝的牛马办公室 · AgentHub Mesh v0.1.7`
- [ ] Windows 版本：
- [ ] macOS 版本与芯片（Apple Silicon / Intel，可选）：
- [ ] 屏幕分辨率与 DPI 缩放比例：
- [ ] 测试日期与测试人：
- [ ] 本轮结论：通过 / 有条件通过 / 不通过

---

## 场景一：一键全开启、6 引擎与 6 标签布局

- [ ] **操作：** 运行 `powershell -NoProfile -ExecutionPolicy Bypass -File scripts\start-agenthub.ps1`。
  - **预期：** 自动检测并启动 `hub`（`127.0.0.1:47880` 与远程 MCP 网关 `127.0.0.1:47881`）、`gemini-bridge`（`8085/8086`）、`muse-guard`（`47822`），随后打开 `AgentHubShell.exe`；`%LOCALAPPDATA%\AgentHubMesh\logs\hub.err.log` 为空。
- [ ] **操作：** 检查任务栏、窗口标题栏与侧边栏品牌图标。
  - **预期：** 任务栏仅保留一个应用图标；左侧依次展示 **6 个标签**：`总指挥室`、`Happy`、`Muse 桌面端`、`Muse4AI`、`Gemini 桌面端`、`插件与部署库`，无旧版 `Gemini 网页端` 残留。
- [ ] **操作：** 检查 `GET http://127.0.0.1:47880/api/health` 与 `/api/state`。
  - **预期：** `/api/state` 包含完整 **6 位引擎**（`dsh`、`codex`、`claude`、`gemini_web`、`agy`、`muse-ops`）；`/api/health` 的 `processes` 正确上报 `happy`、`museDesktop`、`muse4ai`、`geminiDesktop`、`chromeGemini`，且 `museWatcher`、`cospanWatcher`、`transcriptWatcher` 的 `scanErrors === 0`。

## 场景二：四态主题（浅色 / 纸墨 / 系统 / 深色）& 中英双语切换

- [ ] **操作：** 点击顶栏四态主题切换器，依次切换「浅色」「纸墨（Paper Ink）」「系统」「深色」。
  - **预期：** 界面与 Windows 原生窗口标题栏同步切换；文字与气泡对比度清晰，无白字白底或卡片闪烁。
- [ ] **操作：** 点击顶栏 `EN` / `中` 按钮切换中英文界面。
  - **预期：** 导航栏（含 `Muse Desktop` / `Gemini Desktop`）、顶栏、总指挥室、贴合工具栏、插件与部署库全部即时切换为英文或简体中文，重启后保持上次选择。

## 场景三：总指挥室房间、三态模式与严格 `@mention` 零广播路由

- [ ] **操作：** 新建房间绑定本机工作区 `cwd`，测试 **⚡ 执行 / 📋 规划 / 💬 对话** 三态派单模式切换。
  - **预期：** 房间创建成功；未加入房间的引擎不会被误派单。
- [ ] **操作：** 发送一条不带 `@` 的普通消息。
  - **预期：** **0 引擎被唤醒**，仅返回精准路由引导提示，不产生任何外部 Token 消耗。
- [ ] **操作：** 发送 `@dsh 你好`（或点击角色卡片插入 `@`，支持 `@codex`、`@claude`、`@dsh`、`@反重力`、`@哈基米`、`@小缪`）。
  - **预期：** 仅被点名引擎进入思考/执行态（头像切换姿势并点亮微光环）并回复，其余 5 位保持安静。
- [ ] **操作：** 测试跨引擎接力防环（`traceId` / `hopCount` / `visitedEngines`）。
  - **预期：** 超过 `MAX_DISPATCH_HOPS = 3` 或回派给 `visitedEngines` 中已访问过的引擎时，Hub 明确拒绝并回执防环原因，绝不死循环。

## 场景四：双原版桌面端原生贴合（`Muse 桌面端` + `Gemini 桌面端`）与最小化/拖动零漏出

- [ ] **操作：** 依次点击左侧 `Muse 桌面端`、`Gemini 桌面端`、`Muse4AI`、`Happy` 页签。
  - **预期：**
    - `Muse 桌面端` 精准贴合官方 `Muse.Root.exe` 主窗口（`WinUIDesktopWin32WindowClass`），**不误抓 `100×72` 悬浮小球**；
    - `Gemini 桌面端` 精准贴合官方 `Gemini.exe` 主窗口（`title == "Gemini"`），**排除 `540×500` `"Google Gemini"` 迷你小窗**；若设置 `AGENTHUB_GEMINI_MODE=chrome`，则自动回退到复用登录态的 Chrome `--app` 窗口；
    - 无白屏、无错位、不新增任务栏图标；点击「独立窗口」可完整还原标题栏与位置。
- [ ] **操作：** 在贴合过 `Muse 桌面端` 与 `Gemini 桌面端` 后切回 `总指挥室`，**拖拽移动主壳位置**，然后**最小化主壳**，再**还原主壳**。
  - **预期：**
    - 拖拽主壳时，停靠在主壳后方的 `Gemini` 与 `Muse` 窗口同步收拢到主壳边界内，绝不探头漏边；
    - **最小化主壳时**，`Gemini` 与 `Muse` 窗口立刻 `SW_HIDE` 隐藏，桌面上**零裸露漂浮窗**；
    - **还原主壳后**，双窗重新收拢在主壳内侧；紧接着调用 `office_desktop_status`，双端依然返回 `running: true, uiaActive: true, inputFound: true`（耗时约 `4~6s` 并行探测）。
- [ ] **操作：** 在主壳最小化或退入系统托盘超过 **800ms** 后，从外部（开始菜单/快捷方式/桌面图标）重新唤起已停靠的 `Muse.Root` 或 `Gemini`（以及 `Muse4AI` / `Happy`）。
  - **预期：** `WindowDocker` 自动触发 `ReleaseDockedForExternalShow` 脱靠并恢复窗口可见，同时还原任务栏按钮（清 `owner`、去 `WS_EX_TOOLWINDOW`、保留 `WS_EX_APPWINDOW`），4 秒内不被主壳吞回隐藏、无假闪退。

## 场景五：Gemini 桌面端任务模式增强与图片/视频自动落盘

- [ ] **操作：** 在 `Gemini.exe` 已贴合在主壳内的状态下，通过总指挥室向 `@哈基米` 派单。
  - **预期：** `uia-driver.ps1` 通过 Win32 `EnumWindows`（`FindTopWindowByPidAndClass`）稳定定位贴合态主窗口，自动唤醒并确认 `uiaActive && inputFound`，默认开启新对话并激活「任务」模式（`TogglePattern` 校验），严禁静默注入到旧普通对话中。
- [ ] **操作：** 向 `@哈基米` 派发一次生图或生视频任务。
  - **预期：** 生成完成后自动点击主聊天区下载按钮（跳过左侧边栏与迷你小窗），等待 `.crdownload`/`.tmp` 落盘完毕后自动归档到 `pictures/gemini/`（支持 `.png`/`.jpg`/`.webp`/`.mp4`），并在聊天室直接内联灯箱预览。
- [ ] **操作：** 显式发送 `@网页gemini` 测试备选通道（或关闭 `Gemini.exe` 验证自动降级）。
  - **预期：** 无缝切换至 `8086` 网页桥；静置 5 分钟以上，Manifest V3 `chrome.alarms` 心跳保活维持扩展在线。

## 场景六：Meta Muse 异步收件箱、`MuseWatcher` 镜像、多员工路由与 95% 熔断

- [ ] **操作：** 检查 `GET http://127.0.0.1:47880/api/health` 中的 `museWatcher` 字段及 `hub/data/muse-watcher-state.json`。
  - **预期：** 首次启动只建基线不刷屏历史任务；当本地 `muse.sqlite` 产生新任务或雷达文件（`memory/YYYY-MM-DD.md`、`workspace/hotspot-radar/daily-brief/*.md`）更新时，只读镜像进 **「📡 Muse 雷达与任务」** 房间并同步到手机 Happy；雷达文件镜像直接从 `%APPDATA%\MuseStudio\employees\<id>\blobs\<sha256>` 只读渲染**真实 Markdown 正文**（非仅 SHA-256 元数据，且触发器为单行摘要无重复元数据气泡，带路径穿越与二进制检测护栏）。
- [ ] **操作：** 向 `@小缪` 派单测试桌面端自动唤醒与 `office_inbox` 队列（`office_pull_inbox` / `office_complete_inbox`）；并测试 `@小缪:<handle>` 或 `@muse-ops` 路由到 `47822` 多员工池。
  - **预期：** 桌面端未激活时自动预热唤醒；前台护栏命中时安全入队不打扰当前输入窗口；子岗位标签准确分流至对应员工。
- [ ] **操作：** 查看 `GET http://127.0.0.1:47822/quota`，并在周额度达到 **95%**（或 `additional.usedPercent > 0`）时测试写入型调用。
  - **预期：** 守卫只读检测并硬拦截写入型工具，绝不动用永不过期付费余额；不影响其他五位引擎正常使用。

## 场景七：统一远程 MCP 网关（`:47881`）、OAuth 2.1 与 Secret Shield

- [ ] **操作：** 访问 `GET http://127.0.0.1:47881/.well-known/oauth-authorization-server` 与 `/.well-known/oauth-protected-resource`。
  - **预期：** 返回合规 RFC 8414 / 9728 JSON 元数据，仅绑定 `127.0.0.1`。
- [ ] **操作：** 验证一次性 PIN 门禁（错误 5 次触发 5 分钟锁定）与 PKCE S256 换取令牌，并通过 `/mcp` 与 `/mcp/c/:clientId/:secret` 调用 `office_*` 工具。
  - **预期：** 鉴权严格生效；返回结果若包含类密钥/令牌字面量，经 Secret Shield 自动打码脱敏，同时保留代码标识符与 `image` base64 数据。

## 场景八：Happy 手机 / iPad 零 Token 双向总指挥室

- [ ] **操作：** 打开手机 Happy → `Artifacts` → **「🧭 牛马办公室 · 总指挥室」**。
  - **预期：** 展示牛马办公室专属 Logo，可实时切换/新建/删除房间、切换 **👑 总指挥**、`+` 上传压缩图片并 `@` 派单，额外消耗 **0 Token**。

## 场景九：插件中心、双端汉化补丁与 Happy 热配置备份

- [ ] **操作：** 打开「插件与部署库」，点击卡片的「体检」「启动/重启」「应用补丁 / 还原补丁」及 Happy 配置「保存并热更新」。
  - **预期：** 状态刷新准确；改写 `happy.toml` / `mcp.toml` 前自动生成 `.bak-*` 备份，绝不暴露明文密钥。

## 场景十：全量自动化语法检查与 15 套单测（221 个用例）

- [ ] **操作：** 在仓库根目录运行：
  ```powershell
  npm.cmd run check
  npm.cmd test
  ```
  - **预期：** 全部核心 JS/MJS 文件（含 `git-diff.mjs`、`worktree.mjs`、`approval-center.mjs`、`rearview.mjs`、`boards.mjs` 与全部新增 UI 模块）语法检查退出码 `0`；**15 套单测共 221 个用例全部通过，0 失败**（`rooms`、`git-diff`、`p1-ui-helpers`、`room-queue`、`desktop-bridge`、`desktop-inbox`、`happy-sync`、`muse-watcher`、`remote-gateway`、`transcript-watcher`、`worktree`、`approval-center`、`p2-ui-helpers`、`rearview`、`boards`）；PowerShell 脚本（`start-agenthub.ps1`、`register-hub-autostart.ps1`、`uia-driver.ps1`）解析 `0` 错误；`scripts/build-shell.ps1` 编译 `0 errors, 0 warnings`。

## 场景十一：推送前隐私扫描门禁

- [ ] **操作：** 点击左下角「隐私扫描」或运行 `powershell -NoProfile -ExecutionPolicy Bypass -File scripts\scan-privacy.ps1`。
  - **预期：** 扫描全仓库文本与产物，确保 0 硬编码本机用户路径、0 API Key/JWT、0 Tailscale 私人域名、0 `.bak`/`.log`/`.asar`/`.exe` 残留后退出码为 `0`。

## 场景十二：房间生命周期、智能排序与 Markdown 快照导出

- [ ] **操作：** 创建若干房间并分别发送消息，观察侧边栏顺序。
  - **预期：** 按最新更新倒序排列：🧭 主调度室始终置顶 → 置顶房间倒序 → 活跃房间倒序；归档房间沉底，不与管理中的房间混排。
- [ ] **操作：** 对某房间依次执行「置顶」「取消置顶」「归档」「取消归档」，再对多个房间执行批量清理（`POST /api/rooms/bulk-archive`）。
  - **预期：** 置顶房间紧随主调度室之后；归档后房间移出活跃列表但历史完整保留；`hub/data/archives/` 下生成对应房间的 Markdown 快照；批量清理只影响已归档房间，主调度室、置顶房间与 📡 Muse 雷达房间受到保护。
- [ ] **操作：** 在房间空闲超过 3 天（或临时把 `autoArchiveDays` 调到很小）后检查自动归档；再向一个已归档房间发送一条消息或 `@` 派单。
  - **预期：** 空闲房间按策略自动归档并导出快照；归档房间收到新消息或派单后自动取消归档并恢复活跃，上下文不丢；自动清理默认关闭（`autoDeleteArchivedDays: 0`），不会误删归档内容。

## 场景十三：工作台交互升级与 Git Diff 审阅抽屉

- [ ] **操作：** 在侧边栏依次点击状态筛选「全部 / 运行中 / 未读 / 置顶」。
  - **预期：** 列表按筛选条件即时变化；运行中的房间显示状态环，有待关注内容时出现提示环。
- [ ] **操作：** 按 `Ctrl+K` 打开命令面板，用键盘切换到某个房间或快捷动作。
  - **预期：** 面板按「快捷动作 / 房间 / 归档房间 / 引擎」分组，回车即可执行。
- [ ] **操作：** 在同一房间连续派发两条任务；再对当前对话执行分叉（`POST /api/rooms/:id/fork`）。
  - **预期：** 同房间派单按独立消息队列串行执行，不互相打断；分叉生成一个新房间，携带当前对话上下文且原房间不受影响。
- [ ] **操作：** 在房间工作区改一个文件，打开右侧 Git Diff 抽屉查看改动。
  - **预期：** 抽屉可折叠，逐文件显示 diff；点击「引用给引擎复审」会把该文件 diff 生成复审提示词并插入输入框；填写提交信息后点「提交」直接提交成功并显示短哈希；任务跑完后弹出桌面通知（可在顶栏开关）。

## 场景十四：Git Worktree 隔离与合并归档

- [ ] **操作：** 新建房间时勾选「绑定 Git Worktree」，选择仓库与分支名。
  - **预期：** 房间 `cwd` 指向新 worktree，分支独立创建；若房间创建失败，worktree 目录与分支自动回滚，不留孤儿目录。
- [ ] **操作：** 在该房间派单改文件，再看分支状态，然后执行「合并并归档」。
  - **预期：** 分支状态正确显示改动文件与领先/落后提交；合并成功后主仓库收到改动、房间归档；若主仓库有未提交改动则拒绝合并并提示；若产生冲突则自动中止，主仓库保持干净。

## 场景十五：统一审批 / 定时自动化中心（桌面端 + 手机端）

- [ ] **操作：** 让任意引擎通过 MCP 调用第 8 个工具 `office_request_approval` 发起一条审批，观察顶栏角标与审批中心。
  - **预期：** 顶栏 SSE 角标实时 +1；审批中心「待处理」页签出现该条目，批准 / 拒绝（可带备注）后角标回落并进入「已处理历史」。
- [ ] **操作：** 在「定时自动化」页签新建一条周期任务（`/api/automations`），等待约 1 分钟；再对某条任务点「立即执行」。
  - **预期：** 60 秒调度器按 `intervalMinutes` 到期串行执行，执行结果写回任务记录；立即执行不受周期限制。
- [ ] **操作：** 打开手机 Happy 的审批抽屉。
  - **预期：** 手机端与桌面端审批状态一致（快照 ≤ 80 KiB，经 Artifact KV 同步，零额外 Token）；在手机上批准 / 拒绝后，桌面端角标与历史同步更新。

## 场景十六：最小化到系统托盘（关闭 / 恢复 / 单实例唤醒）

- [ ] **操作：** 点击主窗口右上角「关闭」。
  - **预期：** 窗口最小化到系统托盘（托盘出现图标），进程与后台服务继续运行，关闭不会误退出。
- [ ] **操作：** 双击托盘图标；再用右键菜单「恢复」「彻底退出」分别测试。
  - **预期：** 双击或「恢复」把主窗拉回前台并保持停靠窗口收拢；「彻底退出」会真正结束主进程并清理托盘图标。
- [ ] **操作：** 在主窗已最小化到托盘的情况下，再次启动 `AgentHubShell.exe`。
  - **预期：** 不会出现第二个进程/第二个托盘图标；旧实例通过 `AgentHubShell_WakeFromTray` 消息被唤醒到前台。
- [ ] **操作：** 最小化前后各切一次 `Gemini 桌面端` / `Muse 桌面端` 页签。
  - **预期：** 托盘最小化时停靠窗口零漏出隐藏，恢复后重新贴合收拢，`shell-win` 与 `shell-electron` 行为一致。

## 场景十七：4 列自动化看板与编制预设

- [ ] **操作：** 打开 4 列看板（`todo → doing → review → done`），在 `todo` 新建一张卡片，选择编制预设（`solo` / `dev-squad` / `review-squad` / `research-squad`，可选「独立 Git Worktree 分支」），点击「开始执行」。
  - **预期：** 服务端原子建房（勾选 Worktree 时同时生成独立分支），卡片由 `todo` 移入 `doing` 并绑定 `roomId`；派单正文附带 Standing Orders 与 `[Board context]`，正文 / 上下文里误写的 `@` 全部转为全角，不会误唤醒其他引擎。
- [ ] **操作：** 等待该卡片所属房间派单完工（需要审批的卡片走审批中心），再查看卡片所在列。
  - **预期：** 完工后卡片**自动滑入「待验收」（`review`）**；需审批的卡片标记 `needsYou` 留在 `doing`；在「待验收」卡片上点击**「Diff 审阅」**一键跳到 Diff 抽屉审查该房间改动。

## 场景十八：倒后镜（Rearview）零隐私足迹账本

- [ ] **操作：** 打开「倒后镜」面板（或请求 `GET /api/rearview`），查看统计与足迹列表。
  - **预期：** 仅出现 13 个封闭词表系统站点（`dispatch`、`route`、`loop_guard`、`quota_guard`、`desktop_bridge`、`inbox`、`cospan`、`worktree`、`approval`、`board`、`mcp`、`tool`、`mobile_sync`），未知名称被丢弃；时间戳为分钟级 UTC（`YYYY-MM-DDTHH:MMZ`），状态单调降级 `✓ → ? → !`；60 分钟未收尾的开放链诚实落为 `?`。
- [ ] **操作：** 点击「冻结导出」（`POST /api/rearview/freeze`），检查导出的快照内容。
  - **预期：** 导出为双栏 JSONL / 文本快照，字段只含 `id`、`ts`、`chain`、`status`，**自动剥离 `roomId`**；全程零网络上传。

---

## macOS 真机首测验收清单

> 适用范围：macOS 12+，Apple Silicon（`arm64`）与 Intel（`x86_64`）。Windows 场景一至十一全部保留；macOS 首测按 M1–M7 逐项勾选。命令均在仓库根目录执行。

### macOS 测试记录头

- [ ] macOS 版本：
- [ ] 芯片：Apple Silicon（`arm64`） / Intel（`x86_64`）
- [ ] Node.js 版本（须 >= `22.13`）：
- [ ] 安装包来源：GitHub Actions Artifact / 源码 `bash scripts/start-agenthub.sh`
- [ ] 屏幕分辨率与缩放比例：
- [ ] 测试日期与测试人：
- [ ] 本轮结论：通过 / 有条件通过 / 不通过

### M1：Gatekeeper 首次放行

- [ ] **操作：** 将 `.dmg` 中的应用拖入 `/Applications`，先直接双击。
  - **预期：** 出现“无法验证开发者 / Apple 无法检查其是否包含恶意软件”拦截；记录弹窗原文。
- [ ] **操作：** 执行 `xattr -cr "/Applications/Gods Workhorse Office.app"`，再执行 `open "/Applications/Gods Workhorse Office.app"`。
  - **预期：** 应用正常启动；全程不关闭 Gatekeeper、不关闭 SIP。
- [ ] **操作：** 在另一份未处理的应用副本上右键（Control + 单击）→ **打开** → 再次确认 **打开**。
  - **预期：** 与 `xattr` 等效，仅对该应用完成首次放行。
- [ ] **操作：** 执行 `spctl -a -vv "/Applications/Gods Workhorse Office.app"` 查看签名/公证状态。
  - **预期：** 未公证构建显示 rejected / Unnotarized，属预期；不得因此执行 `spctl --master-disable`。

### M2：Hub / Remote Gateway / Bridge / Guard 端口与健康检查

- [ ] **操作：** 运行 `bash scripts/start-agenthub.sh`，等待日志出现 ready。
  - **预期：** Hub `47880`、远程 MCP 网关 `47881`、Gemini 桥 `8085/8086`、Muse 守卫 `47822` 全部仅在 `127.0.0.1` / `[::1]` 监听，无 `0.0.0.0` 或 `*`。
- [ ] **操作：** 依次请求 `http://127.0.0.1:47880/api/health`、`http://127.0.0.1:47880/mcp`、`http://127.0.0.1:47881/.well-known/oauth-authorization-server`、`http://127.0.0.1:8086/health`、`http://127.0.0.1:47822/quota`。
  - **预期：** 全部返回 `200 OK` 合法 JSON；重复运行启动脚本复用端口不报错；`~/Library/Logs/AgentHubMesh/` 无持续报错。

### M3：内置 Chromium 登录 Gemini 与桥接

- [ ] **操作：** 打开 shell-electron 的 Gemini 标签页，确认是内置 Chromium 视图而非外部 Chrome 窗口。
  - **预期：** 窗口内直接加载 `https://gemini.google.com`，带返回/前进/刷新/地址栏。
- [ ] **操作：** 手动登录 Google 账号并发送一条测试对话。
  - **预期：** 登录与对话成功；测试过程不自动填写账号、密码、2FA 或 CAPTCHA。
- [ ] **操作：** 检查 `http://127.0.0.1:8086/health` 及视图 `navigator.userAgent`。
  - **预期：** `extensionConnected: true`，UA 不含 `Electron/` 标识；生图可无损落盘并在总指挥室灯箱预览。

### M4：Happy 自动汉化

- [ ] **操作：** 打开 Happy 标签页，完成或复用登录并重启一次验证。
  - **预期：** 自动注入简体中文且重启后保持登录态，不改动官方 `app.asar`，无大块未翻译或错位。

### M5：Muse 额度守卫与只读 `MuseWatcher`

- [ ] **操作：** 确认本地 `muse.sqlite` 存在，检查 `http://127.0.0.1:47822/quota` 与 `/api/health` 中的 `museWatcher`。
  - **预期：** 只读返回 `usedPercent` / `remainingPercent` / `resetsOn`；独立端口测试 `MUSE_GUARD_MAX_WEEKLY_PCT=0` 时写入型工具被硬拦截，其余五引擎不受影响。

### M6：LaunchAgents 开机自启

- [ ] **操作：** 向用户确认后执行 `bash services/gemini-web-bridge/register-autostart.sh` 与 `bash services/muse-quota-guard/register-autostart.sh`，用 `plutil -lint` 与 `launchctl print` 检验，测试完成后可 `--uninstall` 清理。
  - **预期：** plist 合法加载，注销重登自动恢复，`--uninstall` 后端口干净释放。

### M7：shell-electron 窗口、快捷键与门禁

- [ ] **操作：** 启动 shell-electron，切换全部标签并测试拖拽缩放、Retina 缩放及 `Cmd+C/V/A/Z`，再在仓库根执行 `npm run check && npm test && bash scripts/scan-privacy.sh`。
  - **预期：** 单一原生窗口无白屏/错位，常规编辑快捷键有效，**221/221** 单测通过（15 套）且隐私扫描 **0 问题**。
