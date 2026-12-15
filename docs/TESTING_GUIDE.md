# 上帝的牛马办公室（AgentHub Mesh / God's Workhorse Office）端到端测试验收手册

本手册用于发版前或本机部署后的全流程验收：场景一至七为 Windows 核心场景，全部保留；文末附「macOS 真机首测验收清单」（M1–M7）。

## 测试记录头

- [ ] 版本：`上帝的牛马办公室 · AgentHub Mesh v0.1`
- [ ] Windows 版本：
- [ ] macOS 版本与芯片（Apple Silicon / Intel，可选）：
- [ ] 屏幕分辨率与 DPI 缩放比例：
- [ ] 测试日期与测试人：
- [ ] 本轮结论：通过 / 有条件通过 / 不通过

---

## 场景一：一键全开启与桌面端启动

- [ ] **操作：** 运行 `powershell -ExecutionPolicy Bypass -File scripts\start-agenthub.ps1`。
  - **预期：** 自动检测并启动 `hub` (`127.0.0.1:47880`)、`gemini-bridge` (`8085/8086`)、`muse-guard` (`47822`)，自动拉起本机已安装的 `Happy` / `Muse4AI` 与复用登录态的 `Gemini` Chrome 窗口，随后打开 `AgentHubShell.exe`。
- [ ] **操作：** 检查任务栏、窗口标题栏与侧边栏品牌图标。
  - **预期：** 任务栏仅保留一个应用图标，显示 4 角落 Q 版探头（哈基米 / 白龙女 Codex / 大肥鱼 / 小缪）+ 正中星芒的圆角方形主图标。
- [ ] **操作：** 检查左侧五个核心标签。
  - **预期：** 依次展示「总指挥室」「Happy」「Muse4AI」「Gemini 网页端」「插件与部署库」，无任何未实装的 v0.2 占位干扰元素。

## 场景二：浅色可爱风 / 星夜暗色 / 跟随系统 & 中英双语切换

- [ ] **操作：** 点击顶栏三态主题切换器，依次切换「浅色」「系统」「深色」。
  - **预期：** 界面与 Windows 原生窗口标题栏同步切换；默认首屏为轻盈柔和的浅色可爱风，无暗黑压抑感。
- [ ] **操作：** 选择「系统」后，在 Windows 系统设置中切换浅色/深色模式。
  - **预期：** 主窗口外框与界面随系统自动同步切换，文字与对比度始终清晰。
- [ ] **操作：** 点击顶栏 `EN` / `中` 按钮切换中英文界面。
  - **预期：** 导航栏、顶栏、总指挥室、贴合工具栏、插件与部署库全部即时切换为英文或简体中文，重启后保持上次选择。

## 场景三：总指挥室房间与严格 `@mention` 零广播路由

- [ ] **操作：** 点击「新建房间」，绑定一个本机工作区目录 `cwd`，仅开启两位引擎成员。
  - **预期：** 房间创建成功；未加入房间的引擎无法被误派单。
- [ ] **操作：** 发送一条不带 `@` 的普通消息。
  - **预期：** **0 引擎被唤醒**，仅返回精准路由引导提示，不产生任何外部 Token 消耗。
- [ ] **操作：** 发送 `@dsh 你好`（或点击界面角色卡片插入 `@`）。
  - **预期：** 仅大肥鱼进入思考/执行态（头像切换姿势并点亮微光环）并回复，其他四位保持安静。
- [ ] **操作：** 鼠标悬停旧消息点「引用回复」，再 `@` 指定引擎追问。
  - **预期：** 引用内容随上下文一并送达被 `@` 引擎，其他引擎仍不广播。

## 场景四：Happy / Muse4AI / Gemini 托盘唤起、无白屏贴合与免重登

- [ ] **操作：** 在 `Happy` 或 `Muse4AI` 已最小化到系统托盘的情况下，点击左侧对应标签。
  - **预期：** `WindowDocker` 自动匹配并唤醒隐藏中的主窗口，纯无边框贴合进右侧视口，无白屏、无错位。
- [ ] **操作：** 拖拽缩放主窗口、最大化/还原、或在 125%/150% DPI 缩放下切换标签。
  - **预期：** 贴合窗口紧随视口对齐，工具栏常驻可点；点击「独立窗口」可完整还原标题栏与窗口位置。
- [ ] **操作：** 在本机 Chrome 已登录 Google 账号的前提下，点击「Gemini 网页端 → 启动 / 贴合」。
  - **预期：** 直接复用本机主力 Chrome 登录态与已装好的 `gemini-browser-mcp-enhanced` 扩展，免重新登录；且不会误吸正在浏览网页的普通 `- Google Chrome` 窗口。
- [ ] **操作：** 静置 5 分钟以上后检查底部状态栏「Gemini 桥已连扩展」。
  - **预期：** Manifest V3 `chrome.alarms` 心跳保活维持 WebSocket 在线，不掉线。

## 场景五：插件中心、双端汉化补丁与 Happy 热配置备份

- [ ] **操作：** 打开「插件与部署库」，点击任意服务卡片的「体检」「启动/重启」「打开目录」。
  - **预期：** 状态准确刷新，底部命令输出面板打印完整日志。
- [ ] **操作：** 点击 Happy / Muse4AI 的「应用补丁」或「还原补丁」。
  - **预期：** 脚本自动定位本机安装路径并保留原版备份，升级上游客户端后可一键重打。
- [ ] **操作：** 修改 Happy 快捷配置并点击「保存并热更新」。
  - **预期：** 自动生成带时间戳的 `.bak-*` 备份文件后写入 `happy.toml` / `mcp.toml`，不暴露任何明文密钥。

## 场景六：Muse 95% 免费周额度自动熔断守卫

- [ ] **操作：** 查看底部状态栏与 `GET http://127.0.0.1:47822/quota`。
  - **预期：** 实时展示免费周额度使用率（`usedPercent`）、剩余百分比及重置日期，只读访问 `muse.sqlite`，不额外消耗上游请求。
- [ ] **操作：** 当周额度达到 **95%**（或 `additional.usedPercent > 0`）时，尝试向 `@小缪` 派单或调用写入型工具。
  - **预期：** 守卫硬拦截写入类调用，返回清晰的中文熔断原因与剩余比例，绝不动用永不过期的 31B 额度；同时不影响 Codex / DSH / Gemini / Antigravity 正常使用。

## 场景七：推送前隐私扫描门禁

- [ ] **操作：** 点击左下角「隐私扫描」或运行 `powershell -ExecutionPolicy Bypass -File scripts\scan-privacy.ps1`。
  - **预期：** 扫描全仓库文本与产物，确保 0 硬编码本机用户路径、0 API Key/JWT、0 Tailscale 域名、0 `.bak`/`.log`/`.asar`/`.exe` 残留后退出码为 `0`。

---

## macOS 真机首测验收清单

> 适用范围：macOS 12+，Apple Silicon（`arm64`）与 Intel（`x86_64`）。Windows 场景一至七全部保留；macOS 首测按 M1–M7 逐项勾选。命令均在仓库根目录执行。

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
- [ ] **操作：** 若 DMG 内应用名与上述路径不同，改用实际名称重复上述步骤。
  - **预期：** 文档中的路径与 DMG 实际名称一致，不产生“文件不存在”错误。

### M2：Hub / Bridge / Guard 端口与健康检查

- [ ] **操作：** 运行 `bash scripts/start-agenthub.sh`，等待日志出现 ready。
  - **预期：** Hub `47880`、Gemini 桥 `8085/8086`、Muse 守卫 `47822` 全部在 `127.0.0.1` 监听。
- [ ] **操作：** 依次执行 `lsof -nP -iTCP:47880 -sTCP:LISTEN`、`lsof -nP -iTCP:8085 -sTCP:LISTEN`、`lsof -nP -iTCP:8086 -sTCP:LISTEN`、`lsof -nP -iTCP:47822 -sTCP:LISTEN`。
  - **预期：** 仅见 `127.0.0.1` / `[::1]`，无 `*:端口` 或 `0.0.0.0:端口`。
- [ ] **操作：** 执行 `curl --noproxy '*' -fsS http://127.0.0.1:47880/api/health`、`curl --noproxy '*' -fsS http://127.0.0.1:47880/api/state`、`curl --noproxy '*' -fsS http://127.0.0.1:8086/health`、`curl --noproxy '*' -fsS http://127.0.0.1:47822/quota`。
  - **预期：** Hub 返回 `"ok": true`；Bridge 返回 `extensionConnected` 字段；Guard 返回 `usedPercent` / `remainingPercent` / `resetsOn`。
- [ ] **操作：** 重复执行一次启动脚本。
  - **预期：** 已占用端口被识别并复用，不重复拉起进程、不报端口冲突。
- [ ] **操作：** 检查 `~/Library/Logs/AgentHubMesh/`。
  - **预期：** Hub / bridge / guard 的 `.out.log` / `.err.log` 正常生成，无持续报错。

### M3：内置 Chromium 登录 Gemini 与桥接

- [ ] **操作：** 打开 shell-electron 的 Gemini 标签页，确认是内置 Chromium 视图而非外部 Chrome 窗口。
  - **预期：** 窗口内直接加载 `https://gemini.google.com`，带返回/前进/刷新/地址栏。
- [ ] **操作：** 手动登录 Google 账号并发送一条测试对话。
  - **预期：** 登录与对话成功；测试过程不自动填写账号、密码、2FA 或 CAPTCHA，遇到登录环节停下来交给人。
- [ ] **操作：** 回到总指挥室检查 Gemini 桥状态，或执行 `curl --noproxy '*' -fsS http://127.0.0.1:8086/health`。
  - **预期：** `extensionConnected: true`（Electron 预加载注入视为已连接），`127.0.0.1:8085` 存在已建立连接。
- [ ] **操作：** 在 Gemini 视图的开发者工具执行 `navigator.userAgent`。
  - **预期：** 不含 `Electron/` 标识，页面不因 UA 被 Google 拒绝。
- [ ] **操作：** 让 Gemini 生成一张图片并回传。
  - **预期：** 图片无损落盘，并在总指挥室灯箱可见（若本轮范围包含生图）。

### M4：Happy 自动汉化

- [ ] **操作：** 打开 Happy 标签页，完成或复用登录。
  - **预期：** 加载 Happy Web，不依赖外部 Happy Desktop 窗口。
- [ ] **操作：** 等待注入脚本执行，必要时刷新一次。
  - **预期：** 主要导航、按钮、设置项自动显示为简体中文；无需手动安装扩展，也不改动官方 `app.asar`。
- [ ] **操作：** 切换页面后重启应用再看。
  - **预期：** 汉化自动重新注入，不破坏登录态，不修改签名应用本体。
- [ ] **操作：** 打开 Happy 设置 / 会话列表抽查中英文混排。
  - **预期：** 无大块未翻译区域、无明显遮挡或按钮错位。

### M5：Muse 额度守卫

- [ ] **操作：** 确认 MuseStudio / Muse4AI 已启动且本地 `muse.sqlite` 存在，打开 Muse 标签页。
  - **预期：** Muse 工作台加载正常；守卫可读取 `~/Library/Application Support/MuseStudio/data/muse.sqlite`（或 `MUSE_DB_PATH` 指定路径）。
- [ ] **操作：** 执行 `curl --noproxy '*' -fsS http://127.0.0.1:47822/quota`。
  - **预期：** 返回当前账号 `usedPercent`、剩余比例与重置日期；读取为只读，不新增上游请求。
- [ ] **操作：** 可选：先停掉已运行的守卫，再用独立测试端口与 0 阈值启动 `MUSE_GUARD_PORT=47922 MUSE_GUARD_MAX_WEEKLY_PCT=0 node services/muse-quota-guard/guard-proxy.mjs`，随后向 `http://127.0.0.1:47922/mcp` 调用一次写入型工具。
  - **预期：** 写入被硬拦截并返回熔断原因；验完立即停掉测试进程，恢复默认端口与 95% 阈值，不修改用户持久配置。
- [ ] **操作：** 真实额度达到 95%（或 `additional.usedPercent > 0`）时派单 `@小缪`。
  - **预期：** 写入型调用被拦截，查询/历史与其他四引擎不受影响，永不过期附加额度不被动用。

### M6：LaunchAgents 开机自启

- [ ] **操作：** 先向用户确认，再执行 `bash services/gemini-web-bridge/register-autostart.sh` 与 `bash services/muse-quota-guard/register-autostart.sh`。
  - **预期：** `~/Library/LaunchAgents/com.agenthub.gemini-bridge.plist` 与 `com.agenthub.muse-guard.plist` 生成并通过 `plutil -lint`。
- [ ] **操作：** 执行 `launchctl print "gui/$(id -u)/com.agenthub.gemini-bridge"` 与 `launchctl print "gui/$(id -u)/com.agenthub.muse-guard"`。
  - **预期：** 两个 job 均为 loaded/running；`8085/8086` 与 `47822` 可访问。
- [ ] **操作：** 注销并重新登录 macOS（或重启）。
  - **预期：** 两个服务自动恢复，无需手动打开终端；日志继续写入 `~/Library/Logs/AgentHubMesh/`。
- [ ] **操作：** 执行 `bash services/gemini-web-bridge/register-autostart.sh --uninstall` 与 `bash services/muse-quota-guard/register-autostart.sh --uninstall`。
  - **预期：** plist 被移除、job 被 bootout，对应端口释放。

### M7：shell-electron 窗口与快捷键

- [ ] **操作：** 启动 shell-electron，检查主窗口。
  - **预期：** 单一原生窗口，总指挥室 / Gemini / Happy / Muse 标签可切换；无白屏、无错位、无多余 Dock 图标。
- [ ] **操作：** 拖拽缩放、最大化/还原、切换标签。
  - **预期：** 各 `WebContentsView` 跟随窗口尺寸；地址栏与工具栏不错位。
- [ ] **操作：** 在总指挥室输入框选中文本，按 `Cmd+C` / `Cmd+V`；再到 Gemini、Happy、Muse 标签重复。
  - **预期：** 复制粘贴在每个视图内均生效；`Cmd+A`、`Cmd+Z` 等常规编辑快捷键可用。
- [ ] **操作：** 关闭窗口后重新打开。
  - **预期：** 应用正常退出；其拉起的本地服务被清理，已存在的外部服务不被误杀。
- [ ] **操作：** 检查菜单栏与 Dock。
  - **预期：** 原生菜单含复制/粘贴/全选；Dock 图标与版本信息正常。
- [ ] **操作：** 在 Retina 与“更多空间”缩放下重复切标签。
  - **预期：** 文字与 Web 视图清晰，无缩放模糊或点击偏移。
