<div align="center">
  <img src="./assets/icon.png" alt="上帝的牛马办公室 · AgentHub Mesh" width="128" height="128" />
  <h1>上帝的牛马办公室 · AgentHub Mesh</h1>
  <p>
    <a href="https://github.com/KoreYoshiMiao/gods-workhorse-office/releases"><img src="https://img.shields.io/github/v/release/KoreYoshiMiao/gods-workhorse-office?color=7c5cff&label=Release" alt="Release" /></a>
    <a href="https://github.com/KoreYoshiMiao/gods-workhorse-office/actions/workflows/ci.yml"><img src="https://github.com/KoreYoshiMiao/gods-workhorse-office/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
    <a href="https://github.com/KoreYoshiMiao/gods-workhorse-office/stargazers"><img src="https://img.shields.io/github/stars/KoreYoshiMiao/gods-workhorse-office?style=flat&color=f59e0b" alt="Stars" /></a>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-10b981.svg" alt="License MIT" /></a>
    <img src="https://img.shields.io/badge/Windows-10%2F11_x64-0ea5e9.svg" alt="Windows" />
    <img src="https://img.shields.io/badge/macOS-Apple%20Silicon%20%26%20Intel-111827.svg" alt="macOS" />
    <img src="https://img.shields.io/badge/Node-%3E%3D22.13-22c55e.svg" alt="Node 22.13+" />
  </p>
  <p><strong>操作员坐镇上帝视角，选定总指挥当监工，五位 AI 牛马同窗待命——@ 谁谁干活。</strong></p>
  <p><em>God's Workhorse Office (AgentHub Mesh) — Five teammates, one window. Mention one, and only that one gets to work.</em></p>
  <p>
    <a href="./README.md">English</a> ·
    <a href="./DEPLOY_FOR_AGENT.md">AI 一键部署剧本 (EN)</a> ·
    <a href="./docs/DESIGN.md">架构设计 (EN)</a> ·
    <a href="./docs/TESTING_GUIDE.md">端到端测试手册</a> ·
    <a href="./docs/ROADMAP-PET.md">v0.2 路线图</a> ·
    <a href="./THIRD_PARTY_NOTICES.md">致谢与授权声明</a>
  </p>
  <br />
  <img src="./docs/images/hero.webp" alt="AgentHub Mesh Hero Banner" width="880" />
</div>

---

## 为什么做「上帝的牛马办公室」？适合谁用？

同时用 **Codex**、**Antigravity（反重力）**、**DeepSeek Harness（DSH）**、**Gemini 网页端** 和 **Meta Muse（小缪）** 时，痛点非常真实：桌面上五个窗口来回切、复制粘贴接力；一不小心群发广播就把无关引擎额度烧光；Gemini 和 Muse 网页端明明有超值免费/订阅额度，想生图或生视频却只能手动点网页、再一张张右键保存；自动化跑太急还容易触发风控或扩展休眠掉线。

**上帝的牛马办公室（God's Workhorse Office · AgentHub Mesh）** 把五位引擎收进同一个轻盈可爱的 Windows / macOS 桌面中枢里——你坐在操作员/上帝端，**随时可以指定任意一端当总指挥（监工），五端正向、反向全都能互相调度**；任务栏只占一个图标，侧边栏支持自动隐藏与常驻切换，默认奶白浅色可爱风；严格 `@` 点名零广播，没被点名的小伙伴安安静静待着，不抢话也不偷烧额度。

| 你是谁 | 帮你彻底解决什么痛点 |
|---|---|
| **👨‍💻 独立开发者 / 工程师 / AI 重度玩家** | 告别 5 个窗口来回切与复制粘贴；任意一端当总指挥正向/反向互调；严格 `@` 零广播省下大量 Token；**出门还能借用 Happy 手机端随时远程指挥家里电脑上的五引擎**；零明文密钥代理与推送前隐私扫描。 |
| **🎬 自媒体博主 / AI 内容创作者 / 一人公司** | **盘活 Gemini 与 Muse 网页端免费/订阅额度**（免额外买昂贵 API），配合 **Muse4AI 原生多账号无缝切换**；Gemini 生成的高清图直接无损回传总指挥室与灯箱预览，Muse4AI 原生无损保存生图与生视频成品到本地工作区，无缝衔接大肥鱼/小缪写去 AI 味脚本与社媒文案——打通「选题 → 写稿 → 出图/出视频 → 本地素材 → 剪辑发布」一站式闭环！ |

---

## 认识五位引擎小伙伴

| 角色 | 形象设定 | 擅长方向 | 什么时候 `@` 她 |
|---|---|---|---|
| **DeepSeek · 大肥鱼** (`@dsh` / `@大肥鱼`) | 蓝色鲸鱼女仆（Q 版动态立绘） | 中文问答、极速初审、本地拆分 | 想快速理清思路或做第一轮初审时 |
| **Codex · 白龙女** (`@codex`) | 高冷银发白龙女（Q 版动态立绘） | 写代码、重构、查报错、跑测试 | 需要把改动稳稳落到代码文件里时 |
| **Gemini · 哈基米** (`@哈基米` / `@gemini`) | 猫耳异色瞳（Q 版动态立绘） | 联网检索、长文档分析、网页生图 | 需要联网查最新资料、读长文或出图时 |
| **Antigravity · 反重力** (`@反重力` / `@agy`) | 星光猫耳（标准成人立绘，与 Q 版区分） | 架构推演、跨模块排错、工程总控 | 需要全局把关与跨文件复杂推进时 |
| **Meta Muse · 小缪** (`@小缪` / `@muse`) | 奶白兽耳与羊驼拖鞋（Q 版动态立绘） | 深度调研、去 AI 味文案、文档策划 | 想把方案比明白、文案写得自然动人时 |

---

## 我们自研了哪些核心能力？

AgentHub Mesh 并不是简单的网页套壳，而是针对真实多 Agent 桌面痛点从零打磨的一整套工程方案：

### 1. `<270 KB` Windows 原生 WebView2 + Win32 无边框贴合壳（`shell-win/`）

- 使用 Windows 系统自带的 `csc.exe` 2 秒本地编译，**无需安装 Visual Studio**，极简轻量。
- **零跨进程 `SetParent`、绝不破坏 GPU 交换链**：保留原窗口 `GWL_STYLE`（避免强改 `WS_POPUP` 导致的 Electron DirectComposition 白屏），改用 `CreateRectRgn` + `SetWindowRgn` 精确裁掉系统外框，叠加 `GWLP_HWNDPARENT` + `WS_EX_TOOLWINDOW` 隐藏多余任务栏图标，`PerMonitorV2` DPI 感知实时跟手拖动；自动检测休眠托盘 Electron 渲染子窗完成唤醒，并防止后台预热窗弹出遮挡当前页。
- **启动瞬间自动静默预热 + 侧边栏自动隐藏**：打开中枢后自动通过 `WinEventHook` 静默拉起并预贴合已安装的 Happy、Muse4AI 与本机 Google Chrome（Gemini 网页端），任务栏零多余弹窗；左侧导航支持「自动隐藏（收起为 `68px` 精简栏，保留主 Logo 与简标，悬停展开）」与「常驻展开」一键切换，视口与原生贴合窗实时跟随。
- **浅色可爱风默认 + 主题切换**：顶栏支持「浅色 / 系统 / 深色」三态切换，同步更新主指挥室、插件库、Windows 原生标题栏与 Muse4AI / Gemini 扩展（v0.1 推荐默认浅色；跨全应用含 Happy 的统一深色联动已排入 v0.2）。

### 2. 多端调度体系 + 盘活网页端额度 & 无损素材回传（`hub/` + `services/` + `templates/`）

- **总指挥室一键派五端 + `v0.1.2` 原生反向 `/mcp` 可视化调度中枢**：不仅支持在桌面端选定总指挥 `@` 派五端，还内置标准 **Streamable HTTP MCP 入口 `http://127.0.0.1:47880/mcp`**（暴露 `office_list_rooms` / `office_create_room` / `office_dispatch` / `office_read_room`）与零依赖 CLI `scripts/office-dispatch.mjs`（即插模板见 [`templates/office-mcp-snippet.json`](./templates/office-mcp-snippet.json)）。以后**任何外部主控 Agent（Antigravity / Codex / DSH / Claude / Happy）发起跨端派单或新开任务房间，都会通过 SSE 实时呈现在你的总指挥室面板中**（带派单人头像与目标萌宠实时干活状态），告别黑盒后台调度！
- **把网页端额度盘活成 Agent 本地工具**：直接复用你已登录的 **Gemini 网页端额度**（对话 + 生图）与 **Meta Muse 网页端免费周额度**（对话 + 生图 + 生视频），免额外买昂贵云端 API；并可直接使用 **Muse4AI 原生多账号切换与代理池** 接力免费额度。
- **出门也能手机远程操控（借用 Happy 手机端）**：只要在「插件与部署库」的 Happy 热配置里启用 `cospan`、`GemBridge`、`gemini_web`、`muse4ai` 等本地 MCP，出门在外打开 **Happy 手机 App（iOS / Android）** 就能直接远程指挥电脑上的五位引擎继续写代码、查资料或出图。
- **防绕过 47880 双层机制（零黑盒调度）**：
  - **第 1 层（主动引导）**：内置跨平台幂等脚本 `scripts/install-office-rules.mjs`（支持 `--dry-run` / `--check` / `--register-mcp`，改前自动 `.bak` 备份），为 Antigravity / Codex / DSH 自动写入防绕过规则：当 `127.0.0.1:47880` 在线时优先走 `office_dispatch` MCP 或 `office-dispatch.mjs`；
  - **第 2 层（被动兜底镜像）**：`hub/lib/cospan-watcher.mjs` 每 3 秒轻量增量监听本地 `cospan` 活跃任务目录，自动跳过 Hub 自己发起的任务与历史旧任务；发现绕过 47880 的实时任务时，严格按任务 `cwd` 匹配**最近活跃的同目录房间**（或自动新建专属镜像房间，绝不跨项目串房）并实时镜像进度与结果。
- **生图 / 生视频无损拿回本地**：Gemini 网页端生成的高清图由扩展桥**无损落盘回本地**并在总指挥室灯箱直接预览；Muse4AI 原生将生图与生视频成品无损保存至本地工作区，方便创作者与开发者立刻二次剪辑、排版或交给下一位 Agent 接着干活。

### 3. Muse 95% 免费周额度自动熔断守卫（`services/muse-quota-guard/`）

<p align="center"><img src="./docs/images/safety.webp" alt="安全与 95% 额度熔断护盾" width="840" /></p>
- **只读本地 SQLite，零额外上游消耗**：直接只读解析本机 `muse.sqlite`，实时获取当前账号的免费周额度使用率（`usedPercent`）、剩余比例与重置日期。
- **95% 硬熔断 + 保护永不过期附加额度**：一旦免费周额度触及 **95%**（或检测到永不过期的附加付费额度开始被动用），本地代理（`127.0.0.1:47822`）立即拦截所有写入/派单类工具调用，并向总指挥室、状态栏与 SSE 实时流推送清晰中文提示，**分文不动你的永不过期额度**，同时不影响查询历史结果、切换 Muse4AI 其他账号和其他四位引擎正常工作。

### 4. 总指挥室多智能体圆桌开会 + 严格 `@mention` 零广播（`hub/` + `ui/`）

<p align="center"><img src="./docs/images/architecture.webp" alt="总指挥室多智能体圆桌开会协作" width="840" /></p>
<p align="center"><img src="./docs/images/routing.webp" alt="严格 @mention 零广播路由对比" width="840" /></p>
- **绝对不广播**：只有被明确 `@` 到的引擎才会收到消息，不带 `@` 时零唤醒、零多余 Token 消耗；支持多房间、工作区 `cwd` 绑定、成员自由开关、引用回复、Markdown 代码块一键复制与图片灯箱预览。
- **可爱轻盈浅色风 + 星夜暗色 + 跟随系统**：参考 Muse 工作台的柔和奶白与马卡龙淡紫/晴空蓝质感作为默认浅色主题，支持一键切换深色或自动跟随 Windows 系统主题。
- **内置 `中 / EN` 一键双语操作面板**：既让中文用户开箱即用，也让海外 GitHub 开发者一键切换为全英文操作界面。

### 5. 免重登复用本机 Chrome 登录态 + 防休眠掉线保活
- **Gemini 网页端免重复登录**：默认直接调用本机运行中的主力 Chrome 打开 `--app=https://gemini.google.com/app --new-window`，**自动继承你现有的 Google 登录态和全部已装扩展**，且精准排除带 `- Google Chrome` 后缀的普通浏览器窗口，绝不抢你正在看的网页。
- **Gemini 增强版 Chrome 扩展（v1.2.1）**：修复中英文「发送 / Send」按钮兼容、支持生成图片自动回传落盘，并新增 **Manifest V3 `chrome.alarms` 定时心跳保活**，长时间静置不掉线。
- **防封串行共享桥（`127.0.0.1:8085/8086`）**：严格单并发 FIFO 队列、5 秒强制冷却、遇到 429 绝不疯狂重试。
- **一键全开启（`scripts/start-agenthub.ps1` + 顶栏「一键全启动」）**：启动脚本一键拉起 Hub / Gemini 桥 / Muse 守卫 / GemBridge 与原生桌面壳，桌面壳启动后自动静默预热已安装的 Happy / Muse4AI / Gemini，也可随时点顶栏「一键全启动」补拉。
- **内置「系统体检一键修复 + GitHub 自动更新 + 上游插件查更新」**：左侧底栏「系统体检」支持**一键自动修复**离线后台服务，以及自动对比 GitHub 仓库更新并安全快进拉取（绝不覆盖本地修改）；「插件与部署库」支持一键检测 `GemBridge` / `cospan` / `Muse4AI` / `Happy` 等上游插件新版并快捷升级。

### 6. 可复现简体中文补丁 + 零明文代理 + 隐私门禁
- **可复现简体中文补丁与安全校验（`patches/`）**：不分发任何上游 `app.asar` 或闭源二进制；提供 **Muse4AI 2,386 条动态键名简体中文补丁**（一键重打、随时还原），同时提供 Happy DOM 汉化脚本（内建 Electron `EnableEmbeddedAsarIntegrityValidation` 完整性熔断检测——遇到启用硬校验的官方签名包会自动安全跳过、绝不破坏软件，日常配置由内置全中文「Happy 快捷配置」面板接管）。
- **零明文密钥 stdio-to-HTTP MCP 代理（`services/mcp-stdio-proxy/`）**：零外部依赖，运行时动态从环境变量或 Windows 用户注册表读取密钥，支持 `--allow-tools` 白名单防止递归调用死循环。
- **推送前隐私门禁（`scripts/scan-privacy.ps1`）**：一键扫描硬编码用户路径、API Key、JWT、Tailscale 域名及 `.bak`/`.log`/`.asar`/`.exe` 残留，确保开源发布零泄露。

---

## 五大核心标签一览

| 标签 | 做什么 |
|---|---|
| **总指挥室** | 群聊式多 Agent 调度台，新建房间、选工作区、严格 `@` 点名零广播、引用回复、5 位角色立绘实时状态联动（大肥鱼/白龙女/哈基米具备多姿态表情，反重力/小缪配动态待机与状态光环）。 |
| **Happy** | 原版 `Happy.exe` 无边框贴合内嵌，托盘一键唤醒；配合「插件与部署库」全中文 `happy.toml` / `mcp.toml` 热配置面板，**还能借用 Happy 手机端远程操控五引擎**。 |
| **Muse4AI** | 原版 `Muse4AI.exe` 无边框贴合内嵌，借助 Muse4AI 原生**多账号切换**与生图/生视频无损本地保存，叠加 2,386 条简体中文补丁与 95% 免费周额度硬熔断守卫。 |
| **Gemini 网页端** | 复用本机主力 Chrome 登录态与已装扩展的独立应用窗口贴合，叠加 5 秒冷却防封桥与 MV3 心跳保活。 |
| **插件与部署库** | 图形化维护中心：检测状态、一键启停、重打/还原汉化补丁、Happy 热配置（修改前自动备份）与一键隐私扫描。 |

---

## 动效演示 & 实机界面预览

<p align="center">
  <img src="./docs/images/demo-preview.gif" alt="上帝的牛马办公室 36 秒全动效演示预览" width="840" />
</p>

| 浅色可爱风 · 中文总指挥室 | 星夜深色 · 英文模式 (`EN`) |
|---|---|
| ![浅色中文总指挥室](./docs/screenshots/command-light-zh.png) | ![深色英文总指挥室](./docs/screenshots/command-dark-en.png) |

| 总指挥室严格 `@mention` 零广播派单 | 原生无边框贴合（零白屏 · 零多余任务栏窗） |
|---|---|
| ![严格 @mention 派单实测](./docs/screenshots/command-mention-live.png) | ![原生窗口贴合效果](./docs/screenshots/dock-native-tab.png) |

<p align="center">
  <img src="./docs/screenshots/plugins-happy-config.png" alt="插件与部署库 & Happy 热配置" width="840" />
</p>

---

## 快速开始

### 方式一：把部署交给你的 AI Agent（推荐）

克隆仓库后，给 Antigravity / Codex / Claude Code 发这段话即可：

```text
读这个仓库里的 DEPLOY_FOR_AGENT.md，在这台机器上部署 agenthub-mesh。
先体检环境，缺什么装什么，生成本地配置，最后跑通验证。
遇到登录、验证码、付款环节，停下来问我，不要自己往下走。
```

### 方式二：Windows 一键启动

```powershell
# 1. 安装 Gemini 共享桥 WebSocket 依赖（仅首次需要）
cd services\gemini-web-bridge
npm install
cd ..\..

# 2. 自动编译轻量外壳 + 一键启动全部本地服务、已装宿主与桌面端
powershell -ExecutionPolicy Bypass -File scripts\start-agenthub.ps1
```

Windows 完整 7 步端到端测试流程详见 [docs/TESTING_GUIDE.md](./docs/TESTING_GUIDE.md)。

---

## 双版本发行：轻量包版 vs 集合体一体化版

为了同时兼顾「极客极致轻量化」和「Windows / macOS 开箱即用」，每次发版都会通过 [`.github/workflows/release-editions.yml`](./.github/workflows/release-editions.yml) 并行构建并发布**两个版本**，共享同一套核心中枢、防绕过双层机制与全量汉化词表：

| 版本 | 适用平台 | 形态与核心特点 | 适合谁 |
|---|---|---|---|
| **① 轻量包版本（Lite Edition）** | Windows 10/11 x64（及源码脚本跨平台） | `<270 KB` 原生 WinForms + WebView2 壳（`AgentHubShell.exe`）+ 核心 Hub / UI / 服务 / 补丁脚本；无边框贴合你本机已安装的 Happy / Muse4AI / Chrome，体积极小、启动秒开。 | 已经装好本地工具、追求极致轻量化与零内存占用的 Windows 极客。 |
| **② 集合体一体化应用版本（All-in-One Edition）** | **macOS（Apple Silicon `arm64` & Intel `x64`）** + **Windows x64** | Electron 45 统一桌面客户端（`shell-electron/`）：**真源码级内嵌**完整 **Muse4AI**（2,386 条简体中文 + 多源出口 IP 代理兜底防 `ipinfo.io` 429 误杀）+ 完整 **Happy Desktop**（2,821 条 99.56% 全界面简体中文 + 新机器零前置官方 `happy-agent` 自动下载与中文进度条）+ **内置 Gemini 网页端 Chromium 浏览器与桥接** + 本地服务全托管。 | macOS 用户，以及想下载一个安装包打开即用、不想折腾多软件贴合的 Windows 用户。 |

---

## 📥 下载指引与 🗑️ 卸载指引

> 桌面端安装包均在 GitHub **[Releases（发行版）](https://github.com/KoreYoshiMiao/gods-workhorse-office/releases/latest)** 页面下方的 **Assets** 列表中下载；仓库主页右侧栏的 `Packages / 软件包` 仅用于 Docker、npm 等开发者源，留空属正常情况。

### 📥 怎么选安装包（以 `v0.1.3` 为例）

| 你的情况 | 推荐下载 |
|---|---|
| 大多数 Windows 用户，想开箱即用 | `Gods.Workhorse.Office.Setup.0.1.3.exe`（标准安装版，约 150 MB） |
| Windows 用户，不想安装，解压就跑 | `Gods.Workhorse.Office-0.1.3-win.zip`（便携版，解压后双击 `Gods Workhorse Office.exe`） |
| Apple Silicon Mac（M1 / M2 / M3 / M4） | `Gods.Workhorse.Office-0.1.3-arm64.dmg`（推荐，约 154 MB）或 `arm64-mac.zip` |
| Intel 芯片 Mac | `Gods.Workhorse.Office-0.1.3.dmg`（推荐，约 158 MB）或 `-mac.zip` |
| 已有本机工具，追求极致轻量的 Windows 极客 | `gods-workhorse-office-lite-win-x64-v0.1.3.zip`（轻量便携包，约 10.6 MB） |
| 已有本地仓库，只想更新轻量外壳 | `AgentHubShell-v0.1.3.exe`（`<270 KB`，覆盖 `shell-win\bin\AgentHubShell.exe`） |

- **首次启动小贴士**：集合体版首次切换到 **Happy** 标签时，如果本机未安装 `happy-agent`，应用会自动从官方发布（`slopus/happy-agent`）下载并做 SHA-256 校验，等进度条走完即可进入简体中文界面。

### 🗑️ 卸载指引

下面每种版本都分两步：先卸程序本身；本地缓存、日志和登录态默认保留，只有想彻底清理时才删。

- **Windows 集合体版（All-in-One）**：
  1. 彻底退出应用（含托盘图标）。
  2. 安装版（`.exe`）在「设置 → 应用 → 已安装的应用」中卸载 **Gods Workhorse Office**；便携版（`.zip`）直接删除解压目录。
  3. 可选彻底清理缓存与日志（准备重装或保留登录态则跳过）：删除 `%APPDATA%\Gods Workhorse Office`。
  4. ⚠️ 如果你同时在用独立版 Muse4AI 或 Happy，**不要**误删 `%APPDATA%\MuseStudio` 与 `%USERPROFILE%\.happy`（共享数据目录）。
- **macOS 集合体版（All-in-One）**：
  1. `⌘Q` 完全退出应用，将 `/Applications/Gods Workhorse Office.app` 拖入废纸篓。
  2. 若曾手动启用开机自启（LaunchAgents），执行：
     ```bash
     launchctl unload ~/Library/LaunchAgents/com.agenthub.gemini-bridge.plist 2>/dev/null
     launchctl unload ~/Library/LaunchAgents/com.agenthub.muse-guard.plist 2>/dev/null
     rm -f ~/Library/LaunchAgents/com.agenthub.gemini-bridge.plist ~/Library/LaunchAgents/com.agenthub.muse-guard.plist
     ```
  3. 若曾运行 `scripts/install-office-rules.mjs`，按需删除 `~/.gemini/config/rules/agenthub-office-dispatch.md` 及 `~/.codex/AGENTS.md` / `~/.dsh/AGENTS.md` 中 `agenthub-office-dispatch` 区块。
  4. 可选彻底清理数据与日志：`rm -rf "$HOME/Library/Application Support/Gods Workhorse Office" "$HOME/Library/Logs/AgentHubMesh"`。
  5. ⚠️ `~/Library/Application Support/MuseStudio` 与 `~/.happy` 为共享数据目录，仅在确认彻底不用时手动清理。
- **Windows 轻量包版（Lite Edition） / 源码部署**：
  1. 关闭运行中的 `AgentHubShell.exe` 及后台 Node 进程。
  2. 若曾注册开机自启计划任务，在 PowerShell 中运行：
     ```powershell
     Unregister-ScheduledTask -TaskName "AgentHub-GeminiWeb-Bridge" -Confirm:$false -ErrorAction SilentlyContinue
     Unregister-ScheduledTask -TaskName "AgentHub-Muse-Quota-Guard" -Confirm:$false -ErrorAction SilentlyContinue
     ```
  3. 若曾运行 `scripts/install-office-rules.mjs`，按需删除 `%USERPROFILE%\.gemini\config\rules\agenthub-office-dispatch.md`，并移除 `%USERPROFILE%\.codex\AGENTS.md` / `%USERPROFILE%\.dsh\AGENTS.md` 中 `<!-- agenthub-office-dispatch:start -->` 至 `<!-- agenthub-office-dispatch:end -->` 区块（若用了 `--register-mcp`，一并从 `%USERPROFILE%\.gemini\antigravity\mcp_config.json` 移除 `agenthub-office`）。
  4. 若曾给独立版 Muse4AI / Happy 打过中文补丁，可在删目录前通过「插件与部署库」一键还原；最后直接删除轻量包 / 仓库目录（含内部 `profiles\shell-webview2` 与 `hub\data`）。

---

## macOS（Apple Silicon & Intel）与一体化集合版使用

一体化桌面壳（`shell-electron/`）在同一个原生窗口内提供 **总指挥室 + 内置 Happy Desktop（全量中文 & 自动安装 `happy-agent`）+ 内置 Muse4AI（全量中文 & 多源代理兜底）+ 内置 Gemini Chromium 浏览器与桥接**，无需跨进程窗口贴合。Apple Silicon（`arm64`）、Intel（`x86_64`）与 Windows 共用同一套源码。

### 1. 源码一键启动

前置条件：macOS 12+（或 Windows 10/11）、Node.js **22.13+**（构建内嵌应用建议 Node **24** + `pnpm 10`）。macOS 推荐用 [Homebrew](https://brew.sh/) 安装 `node`；Apple Silicon 的 Homebrew 前缀为 `/opt/homebrew`，Intel 为 `/usr/local`。

```bash
git clone https://github.com/KoreYoshiMiao/gods-workhorse-office.git
cd gods-workhorse-office

# 首次启动会自动安装 Gemini 桥与 Muse 守卫依赖
bash scripts/start-agenthub.sh
```

如需本地从源码构建集合体一体化壳（内嵌 Muse4AI + Happy Desktop）：

```bash
cd shell-electron
npm install --no-audit --no-fund
npm run build:embedded   # 自动拉取 MIT 上游源码编译内嵌 Muse4AI 与 Happy，并打入全量简体中文
npm run check
npm start
```

推送前请运行 `bash scripts/scan-privacy.sh`（Windows 运行 `scripts/scan-privacy.ps1`），确保没有本机路径、密钥或构建产物残留。

### 2. GitHub Actions 双版本自动发包 + 免费真 Mac 冒烟验包

仓库内置 [`.github/workflows/release-editions.yml`](./.github/workflows/release-editions.yml)（以及单独快速验证 macOS 的 [`.github/workflows/release-macos.yml`](./.github/workflows/release-macos.yml)）：

- **手动触发**：GitHub → **Actions** → **Release Dual Editions (Lite + All-in-One)** → **Run workflow**；
- **打标签自动发布**：`git tag v0.1.3 && git push origin v0.1.3`，自动在 GitHub Release 同时挂载：
  - **轻量包版本**：`gods-workhorse-office-lite-win-x64-*.zip` + 独立 `<270KB` `AgentHubShell-*.exe`；
  - **集合体版本**：Windows `x64`（`.exe` 安装包 + `.zip`）与 macOS `arm64` / `x64`（`.dmg` + `.zip`）；
- **免费云端真 Apple Silicon 实机冒烟**：每次打完 macOS `.dmg` 后，流水线直接在 GitHub `macos-latest`（真 M 芯片 Mac）上挂载 `.dmg` → 校验解包后的内嵌 Muse4AI/Happy 产物 → 启动 `.app` 探活 `127.0.0.1:47880/api/health` → 上传 `gods-workhorse-office-macos-smoke` 日志与窗口截图报告。

未配置 Apple Developer ID 时，工作流会设置 `CSC_IDENTITY_AUTO_DISCOVERY=false`，产出未签名 / ad-hoc 签名包；这类开源构建**未经 Apple 公证**。

### 3. 首次打开（Gatekeeper）

未公证应用首次打开会被 Gatekeeper 拦截。任选其一：

```bash
# 方式 A：移除当前用户的下载隔离属性，然后正常打开
xattr -cr "/Applications/Gods Workhorse Office.app"
open "/Applications/Gods Workhorse Office.app"
```

- **方式 B**：在 Finder 中右键（或 Control + 单击）应用 → **打开** → 在弹窗中再次确认 **打开**。
- 若 DMG 内应用名不同，以实际名称为准并替换命令中的路径。
- 只需在首次打开时处理；**不要**全局关闭 Gatekeeper，也不要执行 `spctl --master-disable`。

### 4. 开机自启（LaunchAgents）

两个后台服务都提供 `register-autostart.sh`，会在 `~/Library/LaunchAgents/` 安装 `com.agenthub.*.plist` 并立即加载：

```bash
# Gemini 网页桥（127.0.0.1:8085 / 8086）
bash services/gemini-web-bridge/register-autostart.sh

# Muse 95% 额度守卫（127.0.0.1:47822 → 47821）
bash services/muse-quota-guard/register-autostart.sh

# 卸载（追加 --uninstall）
bash services/gemini-web-bridge/register-autostart.sh --uninstall
bash services/muse-quota-guard/register-autostart.sh --uninstall
```

日志同样位于 `~/Library/Logs/AgentHubMesh/`。完整真机验收步骤见 [docs/TESTING_GUIDE.md](./docs/TESTING_GUIDE.md) 的「macOS 真机首测验收清单」。

---

## 路线图（Roadmap）

- **v0.1.0 ~ v0.1.2（已发布）**：Windows `<270KB` 原生无边框贴合壳、严格 `@mention` 零广播总指挥室、5 位动态角色立绘、浅色可爱/星夜暗色/跟随系统三态主题、`中 / EN` 双语界面、Muse 95% 熔断守卫、防封共享桥 + MV3 心跳保活、反向 `/mcp` 可视化调度中枢与隐私扫描门禁。
- **v0.1.3（当前版本 · macOS 适配 & 双版本一体化）**：
  - 📦 **双版本同步发行**：保留 `<270KB` 轻量包版本（Lite），同步推出 **macOS（Apple Silicon & Intel）+ Windows 集合体一体化应用版本（All-in-One，Electron 45）**，并在 GitHub `macos-latest` 真 M 芯片 Mac 上自动跑挂载启动冒烟与截屏验收；
  - 🧩 **源码级真内嵌 + 全量中文**：构建期直接从 MIT 上游源码编译内嵌 **Muse4AI**（2,386 条简体中文 + 4 源出口 IP 代理兜底防 `ipinfo.io` 429 误杀）与 **Happy Desktop**（2,821 条 99.56% 全界面简体中文 + 新机器零前置官方 `happy-agent` 自动下载与进度条 + 自动跳过已完成引导页），外加内置 Gemini Chromium 浏览器与 WS 桥接；
  - 🛡️ **防绕过 47880 两层机制**：`scripts/install-office-rules.mjs` 跨平台规则落盘 + `hub/lib/cospan-watcher.mjs` 按 `cwd` 精准隔离镜像，确保任何会话的跨 Agent 派单都实时可见、不串房。
- **v0.2（下一大版本规划）**：
  - 🐾 **「上帝的牛马办公室」监工（拿小鞭子）与群聊桌宠互动**：接入已就绪的 `GET /api/events` SSE 状态流，与 [`lokicorvus/crosspet`](https://github.com/lokicorvus/crosspet) 深度联动（详见 [docs/ROADMAP-PET.md](./docs/ROADMAP-PET.md)）；
  - 📊 **Agent HUD 额度 / 余额 / Token 流速遥测融合 & 聊天室原生视频播放**：工作台内嵌各引擎额度环与流速遥测，聊天室直接播放 Muse4AI 生视频成品；
  - 💬 **卡通形象气泡框新手引导向导 & 更多引擎/算力池接入**：首次安装漫画气泡引导、WorkBuddy 积分池模板与一键去明文 MCP 代理向导；
  - 🍎 **macOS 签名公证与自动更新体验打磨**：支持接入 Apple Developer ID 公证与跨平台增量自动更新。

---

## 加入交流群 & 反馈建议

欢迎扫码加入 **微信交流群（WeChat Group）**，交流部署踩坑、反馈 Bug、提出 v0.2 新功能想法或分享你的多 Agent 协作玩法：

<p align="center">
  <img src="./docs/images/wechat-group-qr.png" alt="微信交流群二维码 / WeChat Group QR Code" width="220" />
</p>

<p align="center">
  <sub>微信扫一扫加入「上帝的牛马办公室」交流群 · 若二维码超过 7 天有效期，欢迎前往 <a href="https://github.com/KoreYoshiMiao/gods-workhorse-office/issues">GitHub Issues</a> 提醒我们更新或反馈建议。</sub>
</p>

---

## 致谢上游项目与社区创作者

AgentHub Mesh 站在众多优秀开源项目与社区创作者的肩膀上，我们不夹带任何第三方闭源二进制或 `app.asar`，并向以下项目与创作者致以诚挚感谢（完整条款见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)）：

- **[cospan](https://github.com/keli-wen/cospan)**（MIT）— 跨引擎点对点调度 CLI 与 MCP 协作协议
- **[GemBridge](https://github.com/mingzi206-gh/GemBridge)**（MIT）— 云端网页客户端到本地工作区的安全网关
- **[gemini-browser-mcp](https://github.com/Walkoud/gemini-browser-mcp)**（MIT，by Walkoud）— Chrome 扩展桥接原版基础
- **[Happy](https://github.com/slopus/happy)**（MIT）— 多 Agent 桌面与移动编码助手
- **[Muse4AI](https://github.com/andrew-babo/muse4ai)**（MIT）— Meta Muse 本地客户端与 MCP 网关
- **[savanna0425/llm-pet](https://github.com/savanna0425/llm-pet)** & **[lokicorvus/crosspet](https://github.com/lokicorvus/crosspet)** — 桌面宠物生态启发与社区角色立绘
- **社区角色原创画师与非商业范围声明**：致谢 B 站 UP 主 **ZipZipPipe**、**上善 / 上善无形**（DeepSeek 鲸鱼娘设定）以及 **CrossPet / llm-pet** 社区创作者。本仓库全部源代码采用 **MIT License**；其中 `assets/mascots/`、`assets/icon.*`、`docs/images/`（微信群二维码除外）及 `docs/screenshots/` 中包含的社区同人角色立绘与衍生界面图遵循原作者署名及 **非商业使用 / CC BY-NC-SA 4.0** 条款（详见 [assets/mascots/NOTICE-LLM-PET.md](./assets/mascots/NOTICE-LLM-PET.md) 与 [assets/mascots/LICENSE.md](./assets/mascots/LICENSE.md)）。
