<div align="center">
  <img src="./assets/icon.png" alt="上帝的牛马办公室 · AgentHub Mesh" width="128" height="128" />
  <h1>上帝的牛马办公室 · AgentHub Mesh</h1>
  <p>
    <a href="https://github.com/KoreYoshiMiao/gods-workhorse-office/releases"><img src="https://img.shields.io/github/v/release/KoreYoshiMiao/gods-workhorse-office?color=7c5cff&label=Release" alt="Release" /></a>
    <a href="https://github.com/KoreYoshiMiao/gods-workhorse-office/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/KoreYoshiMiao/gods-workhorse-office/ci.yml?label=CI" alt="CI" /></a>
    <a href="https://github.com/KoreYoshiMiao/gods-workhorse-office/stargazers"><img src="https://img.shields.io/github/stars/KoreYoshiMiao/gods-workhorse-office?style=flat&color=f59e0b" alt="Stars" /></a>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-10b981.svg" alt="License MIT" /></a>
    <img src="https://img.shields.io/badge/Windows-10%2F11_x64-0ea5e9.svg" alt="Windows" />
    <img src="https://img.shields.io/badge/macOS-Apple%20Silicon%20%26%20Intel-111827.svg" alt="macOS" />
    <img src="https://img.shields.io/badge/Mobile-Happy%20iOS%20%2F%20iPad%20%2F%20Android-ec4899.svg" alt="Mobile Sync" />
  </p>
  <p><strong>把六位 AI 引擎请进同一个萌系桌面办公室——电脑上 @ 谁谁干活，出门用手机也能零额外 Token 远程指挥。</strong></p>
  <p><em>God's Workhorse Office (AgentHub Mesh) — Six AI teammates in one window, plus zero-token mobile control from your phone.</em></p>
  <p>
    <a href="./README.md">English</a> ·
    <a href="./docs/RELEASE_NOTES_v0.1.7.md">v0.1.7 更新日志</a> ·
    <a href="#-下载与安装">快速下载</a> ·
    <a href="#-手机--ipad-远程指挥零额外-token">手机端怎么用</a> ·
    <a href="./DEPLOY_FOR_AGENT.md">让 AI 帮你装</a> ·
    <a href="./docs/DESIGN.md">架构文档</a> ·
    <a href="./docs/ROADMAP-PET.md">v0.2 桌宠计划</a>
  </p>
  <br />
  <img src="./docs/images/hero.webp" alt="上帝的牛马办公室 Hero Banner" width="880" />
</div>

---

## 一句话看懂：它能帮你解决什么？

同时用 **DeepSeek**、**Codex**、**Claude Code**、**Gemini**、**Antigravity（反重力）** 和 **Meta Muse（小缪）** 时，最烦的就是：窗口切来切去、复制粘贴传话、一不小心群发烧光额度、网页端免费额度不会自动化、出门离开电脑就没法接着干活。

**上帝的牛马办公室**把六位 AI 收进**一个窗口**：
- **想让谁干活就 `@` 谁**：不群发、不抢话、绝不偷烧没被点名的额度；
- **出门用手机 / iPad 照样指挥**：通过 Happy 手机端实时看房间、发消息、`+` 传图、换总指挥，**额外消耗 0 Token**；
- **双原版桌面端原生协同（v0.1.6 新默认主通道）**：Gemini 桌面端与 Meta Muse 桌面端直接接管派单，8086 网页桥与 47822 多员工池作为无缝备选与专项分流；
- **统一远程 MCP 网关（`:47881`）**：洁净室 OAuth 2.1（PKCE S256）+ 一次性 PIN，任何远端客户端都能安全接入你的本机办公室；
- **v0.1.7 工作台进化**：房间生命周期与智能排序、可折叠 **Git Diff 审阅抽屉**、**Git Worktree 隔离工作区**、**统一审批与定时自动化中心**（含手机端零 Token 审批）、**最小化到系统托盘**；
- **盘活免费额度 + 自动防烧钱**：直接调用你已登录的 Gemini 与 Muse 免费周额度（生图/生视频自动落盘到本地），Muse 用到 **95%** 自动刹车，分文不动付费余额。

| 你是谁 | 打开即用的爽点 |
|---|---|
| **👨‍💻 开发者 / 工程师 / AI 重度玩家** | 告别 6 个窗口来回切；随时指定任意引擎当 **👑 总指挥** 互相派单；支持 **⚡ 执行 / 📋 规划 / 💬 对话** 三态切换；双原版桌面端原生协同，Gemini 与 Muse 直接在你桌面上干活；电脑干到一半出门，打开手机 Happy 接着看进度、发图、继续 `@` 派单。 |
| **🎬 自媒体创作者 / 一人公司** | 零额外 API 费用盘活 **Gemini** 与 **Muse 免费周额度**（支持 Muse4AI 多账号接力），生图与生视频无损回传本地（`pictures/gemini/`），顺手让大肥鱼/小缪写文案，一条龙搞定。 |

---

## 先看效果：桌面端 & 手机真机实拍

### 1. 桌面端：全动效预览 & 浅/深色双语界面

<p align="center">
  <img src="./docs/images/demo-preview.gif" alt="上帝的牛马办公室全动效演示" width="840" />
</p>

| 奶白浅色可爱风 · 中文总指挥室 | 星夜深色 · 一键切换英文 (`EN`) |
|---|---|
| ![浅色中文总指挥室](./docs/screenshots/command-light-zh.png) | ![深色英文总指挥室](./docs/screenshots/command-dark-en.png) |

| 严格 `@` 点名派单（零广播） | 原生无边框贴合（任务栏只占一个图标） |
|---|---|
| ![严格 @mention 派单实测](./docs/screenshots/command-mention-live.png) | ![原生窗口贴合效果](./docs/screenshots/dock-native-tab.png) |

### 2. 📱 手机 / iPad 远程指挥（v0.1.4 新特性 · 零额外 Token）

| Happy `Artifacts` 入口 · 专属牛马办公室 Logo | iPhone 真机实拍 · 多引擎全员在线报到（v0.1.4 实拍，v0.1.6 已扩至 6 位） |
|---|---|
| <img src="./docs/screenshots/mobile-happy-entry.png" alt="Happy 手机端 Artifacts 入口与牛马办公室 Logo" width="320" /> | <img src="./docs/screenshots/mobile-happy-chat.png" alt="Happy 手机端总指挥室多引擎实机报到" width="320" /> |

**手机 / iPad 只要 3 步就能用：**
1. **电脑端保持运行**：打开牛马办公室（轻量版或集合体版都行）以及电脑上的 Happy。
2. **打开手机 Happy → 点 `Artifacts`**：在 **`Artifacts`** 标签里找到带牛马办公室 Logo 的 **「🧭 牛马办公室 · 总指挥室」**（注意：不在 `RECENT` 聊天列表里，这样完全不占用大模型上下文，**额外 Token = 0**）。
3. **像发微信一样远程派单**：
   - 点左上角 **「房间 ▼」** 切换房间、新建房间或删除房间；
   - 点顶部 6 个 Q 版头像直接切换 **👑 总指挥**，实时同步回电脑；
   - 点左下角 **`+`** 直接选手机相册传图（自动压缩回传电脑），配合快捷 `@` 胶囊定向派单，轻点或滑动聊天区自动收起键盘。

---

## 认识六位 Q 版引擎小伙伴

v0.1.6 让 **Gemini 桌面端** 与 **Meta Muse 桌面端** 成为默认主通道：哈基米默认在你桌面的 Gemini 里干活，小缪默认在你桌面的 Meta Muse 里干活；8086 网页桥与 47822 多员工池退居为无缝备选与专项分流，随时可显式点名调用。

| 角色 | 形象 | 擅长什么 | 什么时候 `@` 她 |
|---|---|---|---|
| **大肥鱼** (`@dsh` / `@大肥鱼`) | 蓝色鲸鱼女仆 | 中文问答、极速初审、任务拆解 | 想快速理思路、做第一轮把关时 |
| **白龙女** (`@codex`) | 高冷银发白龙娘 | 写代码、重构、排错、跑测试 | 需要把代码改动稳稳落到文件里时 |
| **克劳德** (`@claude` / `@cc`) | 橙发花饰书卷少女 | 深度代码编写、复杂架构审查、长链路重构 | 需要高质量代码实现与严格架构把关时 |
| **哈基米** (`@哈基米` / `@gemini`) | 猫耳异色瞳少女 | 联网检索、读长文、网页生图 | 需要查最新资料、分析长文档或生图时 |
| **反重力** (`@反重力` / `@agy`) | 星光紫发猫耳娘 | 架构推演、跨模块排错、全局总控 | 需要复杂工程推进与全局把关时 |
| **小缪** (`@小缪` / `@muse`) | 奶白兽耳与羊驼拖鞋 | 深度调研、去 AI 味文案、创意策划 | 想把方案比透、文案写得自然动人时 |

---

## 六大核心亮点

1. **严格 `@` 点名，绝不群发烧钱**  
   聊天室里没带 `@` 就不会唤醒任何引擎；`@` 谁就只叫谁干活，彻底杜绝「说一句话、六个 AI 一起扣费」的惨案。并且新增 **双向防环**：每一次派单都携带 `traceId` / `hopCount` / `visitedEngines`，同一链路里已访问过的引擎不会被再次派单，跨引擎接力天然不会死循环。

2. **双原版桌面端原生协同（v0.1.6 默认主通道）**  
   Gemini 桌面端与 Meta Muse 桌面端成为默认派单通道，直接在你已登录的原生桌面应用里干活；**8086 网页桥**（`@网页gemini`）与 **47822 多员工池**（`@muse-ops` / `@小缪员工` / `@小缪:<岗位>`）作为无缝备选与专项分流随时待命。Gemini 桌面端不可用时自动降级回 8086 网页桥，派单永不落空。

3. **统一远程 MCP 网关（`:47881`）+ 洁净室 OAuth 2.1**  
   新增本机统一远程 MCP 网关，对外提供 Streamable HTTP MCP 入口，并自带**洁净室 OAuth 2.1 授权码 + PKCE S256** 与**一次性 PIN** 门禁（PIN 仅本机回环可获取，失败 5 次锁定 5 分钟）；**Secret Shield** 出站密钥脱敏会把 `office_*` 工具结果里的密钥、令牌与个人路径统一打码后再返回；支持 **Tailscale Funnel** 外网接入，Hub 侧只读探测 Funnel 配置、绝不暴露明文密钥。

4. **Gemini 桌面端增强：防遮挡启动 + 任务模式 + 媒体自动落盘 + 原生贴合**  
   Gemini 桌面端启动去掉预热 `--hide`，统一通过 `GEMINI_LAUNCH_ARGS` 启用防遮挡三件套（`--force-renderer-accessibility --disable-features=CalculateNativeWinOcclusion --disable-backgrounding-occluded-windows`），新增任务模式 DOM 重查与注入回读校验及**图片 / 视频（`.png` / `.mp4`）自动落盘**，生成结果直接归档到 `pictures/gemini/` 并在聊天室灯箱预览；原「Gemini 网页端」页签已更名为「Gemini 桌面端」（英文 **Gemini Desktop**），页签状态绿点同时联动 `Gemini.exe` 进程与网页桥；Windows 侧新增 **原生无边框贴合 `Gemini.exe`**，自动**排除 540×500 的迷你小窗**、支持**隐藏主窗兜底**，并加入 800ms 最小化宽限期 + 外部唤起自动脱靠，彻底根治托盘期间外部打开应用时的假闪退；想回退到旧的 Chrome 网页通道，设置 `AGENTHUB_GEMINI_MODE=chrome` 即可。

5. **Meta Muse 桌面端：异步收件箱 + 真实 Markdown 正文镜像 + 61 工具直操**  
   新增 **`office_inbox` 异步收件箱**（`office_pull_inbox` / `office_complete_inbox`）与**自动唤醒预热**，派单提示词明确直调统一远程 MCP 网关的 **61 个本机工程工具**（`read_file`/`edit_file`/`write_file`/`run_shell` 等）并走 `office_complete_inbox` 回执，默认独立完成不擅自转派；**`MuseWatcher`** 以只读方式镜像本地 SQLite，并直接从 `%APPDATA%\MuseStudio\employees\<id>\blobs\<sha256>` 读取渲染雷达/记忆文件真实 Markdown 正文（带路径穿越与二进制检测护栏、单行触发器摘要），实时同步到 **「📡 Muse 雷达与任务」** 房间并推送到手机 Happy；子岗位支持多员工路由 `@小缪:handle` / `@muse:handle`；**95% 周额度硬熔断**继续兜底，绝不动你的付费余额。Windows 侧另新增独立的「Muse 桌面端」（英文 **Muse Desktop**）**原生无边框贴合页签**，支持贴合官方 Meta Muse 桌面端（`Muse.Root.exe`，按窗口类与样式**排除 100×72 置顶悬浮小球**），同时保留原有 **Muse4AI** 与 **Happy** 页签一键切换，后台继续保持驻留预热。

6. **全量 15 套单测（221 个测试用例）覆盖 + 开箱即用的全中文体验**  
   新增房间生命周期、Git Diff、消息队列、Worktree 隔离、审批与自动化中心、工作台 UI 辅助、**4 列自动化看板（含编制预设）**与**倒后镜（Rearview）零隐私足迹账本**等 9 套新测试，**15 套单测共 221 个用例全绿**（`npm test` 一键跑完）；同时保留 **Muse4AI 2,386 条** 与 **Happy Desktop 2,821 条（99.56%）** 全量简体中文界面、一键 `中 / EN` 切换、浅/深色主题、一键系统体检与自动修复，以及 Chrome / Electron 后台防休眠加固。

<p align="center">
  <img src="./docs/images/safety.webp" alt="95% 免费周额度熔断护盾" width="760" />
</p>

<p align="center">
  <img src="./docs/screenshots/plugins-happy-config.png" alt="插件与部署库 & Happy 快捷配置" width="840" />
</p>

---

## 📥 下载与安装

所有安装包都在 GitHub **[Releases（发行版）](https://github.com/KoreYoshiMiao/gods-workhorse-office/releases/latest)** 页面底部的 **Assets** 列表中。

### 先选版本：我该下「集合体版」还是「轻量版」？

| 版本 | 一句话区别 | 推荐给谁 |
|---|---|---|
| **① 集合体一体化版（All-in-One）** | **一个安装包全配齐**：内置总指挥室 + 全中文 Happy Desktop（自动下载官方 `happy-agent`）+ 全中文 Muse4AI + 内置 Gemini 浏览器，打开即用。 | **大多数 Windows 用户**，以及所有 **macOS（M 芯片 / Intel）用户**。 |
| **② Windows 轻量包版（Lite）** | **不到 270 KB 的超轻原生壳**：不重复打包，直接无边框贴合你电脑上**已经装好**的 Happy、Meta Muse 桌面端、Muse4AI 与 Gemini 桌面端（或 Chrome），启动秒开、几乎不占内存。 | 电脑上已经装齐工具、追求极致轻量的 **Windows 进阶用户**。 |

### `v0.1.7` 对应文件一览

| 你的电脑 | 下载这个文件 |
|---|---|
| **Windows（推荐，开箱即用安装版）** | `Gods.Workhorse.Office.Setup.0.1.7.exe`（约 150 MB） |
| **Windows（免安装绿色便携版）** | `Gods.Workhorse.Office-0.1.7-win.zip`（解压后双击 `Gods Workhorse Office.exe`） |
| **Mac · Apple Silicon（M1 / M2 / M3 / M4）** | `Gods.Workhorse.Office-0.1.7-arm64.dmg`（推荐）或 `arm64-mac.zip` |
| **Mac · Intel 芯片** | `Gods.Workhorse.Office-0.1.7.dmg`（推荐）或 `-mac.zip` |
| **Windows 轻量包（完整便携包）** | `gods-workhorse-office-lite-win-x64-v0.1.7.zip`（约 10.6 MB） |
| **Windows 轻量壳（已有仓库仅升级外壳）** | `AgentHubShell-v0.1.7.exe`（`<270 KB`，替换 `shell-win\bin\AgentHubShell.exe`） |

> **首次打开小贴士**：
> - **集合体版首次点「Happy」标签**：若本机还没装 `happy-agent`，应用会自动从官方仓库下载并校验，等中文进度条走完就能直接用。
> - **macOS 首次打开提示「无法验证开发者」**：因为开源构建未经 Apple 付费公证，在「访达」右键应用点 **打开** 即可（或在终端执行一次 `xattr -cr "/Applications/Gods Workhorse Office.app"`）。
> - **想用旧版 Chrome 网页通道跑哈基米**：设置环境变量 `AGENTHUB_GEMINI_MODE=chrome` 即可一键回退，其余引擎不受影响。

### 懒人福利：直接让你的 AI Agent 帮你部署

如果你偏好源码部署，克隆仓库后直接把下面这段话发给 Antigravity / Codex / Claude Code：

```text
读这个仓库里的 DEPLOY_FOR_AGENT.md，在这台机器上部署 agenthub-mesh。
先体检环境，缺什么装什么，生成本地配置，最后跑通验证。
遇到登录、验证码、付款环节，停下来问我，不要自己往下走。
```

---

## 核心亮点总览（v0.1.7）

6 大亮点：严格 `@` 点名 + 双向防环、双原版桌面端原生协同、统一远程 MCP 网关与洁净室 OAuth 2.1、Gemini 桌面端增强、Meta Muse 桌面端增强，以及 v0.1.7 工作台进化（房间生命周期、Git Diff 抽屉、Worktree 隔离、审批与定时自动化中心、**4 列自动化看板 + 小队编制预设**、**倒后镜零隐私足迹账本**、**Secret Shield 请求头脱敏加固**、系统托盘）与 15 套单测 / 221 个用例。

## 🧩 v0.1.7 工作台能力一览

- **房间生命周期**：置顶 / 归档 / 取消归档、批量清理、`hub/data/archives/` Markdown 快照导出，自动归档与自动清理策略可配置，新消息或派单自动唤醒归档房间。
- **Git Diff 审阅抽屉**：可折叠右侧抽屉，逐文件查看改动，一键把 diff 引用给引擎复审，填写提交信息后直接提交。
- **Git Worktree 隔离**：新建房间绑定独立分支与工作目录，互不踩踏；支持查看分支状态与一键合并并归档，脏工作区保护、冲突自动中止。
- **统一审批与自动化中心**：待处理 / 定时自动化 / 已处理历史三页签，顶部实时 SSE 角标，第 8 个 MCP 工具 `office_request_approval`，60 秒调度器驱动定时任务，手机 Happy 零 Token 审批。
- **系统托盘**：关闭即最小化，托盘双击或菜单恢复，彻底退出需在托盘菜单确认；Windows 单实例 `AgentHubShell_WakeFromTray` 唤醒，停靠窗口零漏出。
- **4 列自动化看板 + 小队编制预设**：`todo → doing → review → done` 服务端状态机，点「开始执行」由服务端原子建房（可选独立 Git Worktree 分支）并注入 Standing Orders 与 `[Board context]` 派单（正文 / 上下文内误写的 `@` 自动转全角防误唤醒），完工自动滑入「待验收」（需审批标 `needsYou`），一键跳到 Diff 抽屉审查；内置 `solo` / `dev-squad` / `review-squad` / `research-squad` 4 套预设（路由 `/api/boards`）。
- **倒后镜（Rearview）零隐私足迹账本**：13 个封闭词表系统站点、fail-closed 丢弃未知名称、分钟级 UTC 时间戳、单调降级状态（`✓ → ? → !`，失败不被重试成功抹除）、60 分钟未收尾诚实落 `?`、双栏 JSONL 冻结导出自动剥离 `roomId`、零网络上传通道（路由 `/api/rearview`）。
- **Secret Shield 请求头脱敏加固**：遮盖 `Authorization: Bearer / Token / Basic / ApiKey`（8+ 字符不透明令牌）与 `X-API-Key` / `X-Auth-Token` / `Api-Key` / `Access-Token` 请求头，同时复用占位符白名单保留 `YOUR_TOKEN`、`process.env.API_KEY`、`REPLACE_ME` 等占位符与图片 base64 数据。

---

## 🔧 开发者与进阶指南（点击展开）

<details>
<summary><strong>1. 从源码一键启动 & 本地构建集合体版（Windows / macOS）</strong></summary>

前置条件：Windows 10/11 或 macOS 12+，Node.js **22.13+**（构建内嵌应用建议 Node 24 + `pnpm 10`）。

**Windows 轻量版一键启动：**
```powershell
cd services\gemini-web-bridge
npm install
cd ..\..

powershell -ExecutionPolicy Bypass -File scripts\start-agenthub.ps1
```

**macOS / Linux 一键启动：**
```bash
git clone https://github.com/KoreYoshiMiao/gods-workhorse-office.git
cd gods-workhorse-office
bash scripts/start-agenthub.sh
```

**从源码构建 Electron 45 集合体版（自动拉取 MIT 上游编译内嵌 Muse4AI 与 Happy）：**
```bash
cd shell-electron
npm install --no-audit --no-fund
npm run build:embedded
npm run check
npm start
```

**macOS 后台服务开机自启（LaunchAgents）：**
```bash
bash services/gemini-web-bridge/register-autostart.sh
bash services/muse-quota-guard/register-autostart.sh
# 卸载时追加 --uninstall
```

**跑测试（15 套单测 / 221 个用例）：**
```bash
npm test
```

完整端到端测试手册（场景一至十一 + macOS M1–M7）见 [docs/TESTING_GUIDE.md](./docs/TESTING_GUIDE.md)；提交代码前请运行 `scripts/scan-privacy.ps1`（macOS 运行 `bash scripts/scan-privacy.sh`）确保零隐私泄露。

</details>

<details>
<summary><strong>2. 核心工程原理与安全设计</strong></summary>

- **统一远程 MCP 网关（`hub/lib/remote-gateway.mjs` + `hub/lib/oauth2-gate.mjs`，`:47881`）**：本机回环监听，聚合 `office_*` 工具与受管工具引擎；提供 RFC 9728 / 8414 / 7591 元数据、动态客户端注册、OAuth 2.1 授权码 + **PKCE S256**、**一次性 PIN**（scrypt 哈希存储、5 次失败锁 5 分钟）与非轮换刷新令牌；支持 SecretPath 直连（`/mcp/c/:clientId/:secret`）与 Bearer 令牌；`/_office_auth/login` 与 Web UI 反向代理到 47880 Hub。
- **Secret Shield 出站脱敏（`hub/lib/remote-gateway.mjs`）**：`office_*` 工具响应在返回前统一过一遍洁净室脱敏，密钥、令牌、个人路径打码，同时保留代码标识符与图片 base64 数据不被误伤。
- **Tailscale Funnel 接入**：Hub 通过环境变量 `TAILSCALE_FUNNEL_URL` / `OFFICE_FUNNEL_URL` 探测 Funnel 状态，仅做只读上报，Funnel 由用户自行在 Tailscale 侧管理，Hub 永不暴露明文密钥。
- **双原版桌面端原生协同（`services/desktop-agent-bridge/`）**：`bridge.mjs` + `uia-driver.ps1` 通过 Windows UI Automation 驱动 Gemini 与 Meta Muse 桌面端；Gemini 启动去掉 `--hide` 并统一通过 `GEMINI_LAUNCH_ARGS` 启用防遮挡三件套（`--force-renderer-accessibility --disable-features=CalculateNativeWinOcclusion --disable-backgrounding-occluded-windows`），`ensureDesktopAppReady` 等待循环内连续 3 次 `running: true && uiaActive: false` 主动补调 `wake` 并修正失败分支硬编码 `running: false` 误报；`uia-driver.ps1` 加固非阻塞 `ShowWindowAsync` 唤醒、`Test-WindowHidden`、`Test-PromptReadbackMatched` 注入回读校验与任务模式按钮 DOM 重查；Meta Muse 派单提示词明确直调统一远程 MCP 网关的 61 个本机工程工具与 `office_complete_inbox` 回执（默认独立完成不擅自转派）；Gemini 失败自动降级 8086 网页桥。
- **Gemini 桌面端任务模式 + 媒体落盘 + 原生贴合**：任务模式增强与图片 / 视频（`.png` / `.mp4`）自动归档到 `pictures/gemini/`（`GEMINI_IMAGES_DIR` 可覆盖）；原「Gemini 网页端」页签更名为「Gemini 桌面端」（**Gemini Desktop**），状态绿点联动 `Gemini.exe` 进程与网页桥；Windows 侧 `shell-win/` 原生无边框贴合 `Gemini.exe`，按窗口标题与尺寸**排除 540×500 迷你小窗**，并支持隐藏主窗兜底；`AGENTHUB_GEMINI_MODE=chrome` 一键回退 Chrome 网页通道。
- **Meta Muse 桌面端异步收件箱 + 只读镜像（`hub/lib/desktop-inbox.mjs` + `hub/lib/muse-watcher.mjs`）+ Windows 原生贴合页签**：`office_inbox` 队列在桌面端繁忙或前台护栏命中时自动接住任务，由 Meta Muse 定时任务或 `office_pull_inbox` 接单、`office_complete_inbox` 回传；`MuseWatcher` 用 `node:sqlite` 以 `readOnly` 打开本地 `muse.sqlite`，直接从 `%APPDATA%\MuseStudio\employees\<id>\blobs\<sha256>` 只读渲染雷达/记忆文件真实 Markdown 正文（带路径穿越与二进制检测护栏，触发器瘦身为单行避免重复元数据气泡），同步进 **「📡 Muse 雷达与任务」** 房间并推送手机 Happy；子岗位多员工路由 `@小缪:handle` / `@muse:handle` 直连 47822 多员工池；Windows 侧新增独立的「Muse 桌面端」（**Muse Desktop**）原生无边框贴合页签，贴合官方 Meta Muse 桌面端（`Muse.Root.exe`，按窗口类与样式**排除 100×72 置顶悬浮小球**），原有 **Muse4AI** 与 **Happy** 页签一键切换照旧，后台保持驻留预热。
- **95% 周额度硬熔断（`services/muse-quota-guard/`）**：桌面端与 47822 多员工池共用同一把熔断锁，只读本地状态、不额外发请求，到 95% 立即拦截写入并中文提醒。
- **双向防环（`hub/server.mjs`）**：每次派单携带 `traceId` / `hopCount` / `visitedEngines`；`hopCount` 达上限或目标引擎已在 `visitedEngines` 中时拒绝执行并回执原因，跨引擎接力不会无限循环。
- **房间生命周期与智能排序（`hub/lib/rooms.mjs`）**：`RoomStore` 串行化全部房间变更，按「🧭 主调度室 → 置顶房间 → 活跃房间」的最新更新倒序输出摘要，归档房间沉底；归档时导出 Markdown 快照到 `hub/data/archives/`；`DEFAULT_LIFECYCLE_POLICY` 控制自动归档（默认 3 天）、活跃房间上限（15）、归档自动导出与默认关闭的自动清理，并保护主调度室 / 置顶房间 / Muse 雷达房间。
- **Git Diff 审阅与 Worktree 隔离（`hub/lib/git-diff.mjs` + `hub/lib/worktree.mjs`）**：Diff 抽屉读取 `GET /api/rooms/:id/git/status` 与 `/git/diff`，可把单文件 diff 生成复审提示词引用给引擎，或经 `/git/commit` 直接提交；Worktree 面板经 `/api/rooms/:id/worktree`、`/worktree/merge-archive` 查看分支状态并一键合并归档，合并前校验主仓库脏工作区，冲突自动中止回收。
- **工作台交互升级（`ui/command-palette.js` + `ui/room-queue.js` + `ui/diff-drawer.js` + `ui/worktree-panel.js`）**：`Ctrl+K` 命令面板按快捷动作 / 房间 / 归档房间 / 引擎分组；每房间独立消息队列串行派单；`POST /api/rooms/:id/fork` 分叉对话；侧边栏状态筛选与运行中 / 待关注状态环，任务完成桌面通知。
- **统一审批与定时自动化中心（`hub/lib/approval-center.mjs` + `ui/approval-center.js`）**：`/api/approvals`（审批创建 / 决定 / 待办理 action）与 `/api/automations`（定时任务增删改 / 立即执行）统一聚合 `desktopInbox` 待领取任务与 Muse 额度告警；顶栏 SSE 角标实时刷新，60 秒调度器串行执行到期任务；第 8 个 MCP 工具 `office_request_approval` 供任意引擎发起人工拍板；精简快照（≤ 80 KiB）经 Happy Artifact KV 下发，手机端零 Token 审批。
- **最小化到系统托盘（`shell-win/` + `shell-electron/`）**：关闭主窗即最小化到托盘，托盘双击恢复、右键菜单恢复 / 彻底退出；Windows 注册 `AgentHubShell_WakeFromTray` 消息做单实例唤醒，双壳停靠窗口在最小化时统一隐藏、恢复时重新收拢。
- **4 列自动化看板与小队编制预设（`hub/lib/boards.mjs` + `ui/boards-panel.js`）**：`todo → doing → review → done` 服务端状态机，`/api/boards` 增删改查与卡片移动；点「开始执行」由服务端原子建房（可选独立 Git Worktree 分支）并注入 Standing Orders 与 `[Board context]`（误写 `@` 转全角），完工自动滑入「待验收」，需审批标 `needsYou`，一键打开 Diff 抽屉；内置 `solo` / `dev-squad` / `review-squad` / `research-squad` 4 套预设。
- **倒后镜零隐私诚实足迹账本（`hub/lib/rearview.mjs`）**：仅记录 13 个封闭词表站点，未知名称 fail-closed 丢弃，分钟级 UTC 时间戳，单调降级 `✓ → ? → !`，60 分钟未收尾落 `?`，`POST /api/rearview/freeze` 双栏 JSONL 冻结导出自动剥离 `roomId`，零网络上传。
- **Secret Shield 请求头脱敏加固（`hub/lib/remote-gateway.mjs`）**：遮盖 `Authorization` 四种方案（Bearer / Token / Basic / ApiKey，8+ 字符令牌）与 `X-API-Key` / `X-Auth-Token` / `Api-Key` / `Access-Token` 请求头，复用占位符白名单保留 `YOUR_TOKEN`、`process.env.API_KEY`、`REPLACE_ME` 与图片 base64。
- **Windows `<270 KB` 原生无边框贴合（`shell-win/`）**：使用系统自带 `csc.exe` 本地编译，不跨进程 `SetParent`、不改 `WS_POPUP`，改用 `SetWindowRgn` + `GWLP_HWNDPARENT` + `PerMonitorV2` 实现 6 页签零白屏、零多余任务栏图标的原生贴合；主壳最小化/拖动时通过 `SetOwnerMinimized` 与 `RefreshGeometry` 自动收拢并隐藏后台停靠窗（零裸露漂浮窗），并新增 800ms 最小化宽限期与 `ReleaseDockedForExternalShow` 外部唤起自动脱靠（清 `owner`、去 `WS_EX_TOOLWINDOW`、保留 `WS_EX_APPWINDOW`），彻底根治托盘期间外部打开已停靠应用时的假闪退，且自带 Chrome / Electron 后台防节流启动参数。
- **零额外 Token 手机同步（`hub/lib/happy-sync.mjs`）**：直连本机 `happy-agent` 管道/Socket，仅用 Artifact KV 与 SSE 通道完成双向房间/消息/总指挥/图片指令同步，自动上传 `assets/icon.png` 作为封面 Logo，支持环境变量 `AGENTHUB_HAPPY_SYNC=0` 一键关闭。
- **双层防绕过可视化中枢（`hub/server.mjs` + `hub/lib/cospan-watcher.mjs`）**：提供标准 Streamable HTTP MCP（`http://127.0.0.1:47880/mcp`）与零依赖 CLI `scripts/office-dispatch.mjs`；同时通过 `scripts/install-office-rules.mjs` 写入引导规则，并以 3 秒增量镜像按 `cwd` 精准承接绕过 47880 的任务，绝不串房。
- **Gemini 多配置防冲突桥与保活（`services/gemini-web-bridge/` + `extensions/`）**：多 Chrome Profile WebSocket 连接池自动故障转移、严格单并发 FIFO + 5 秒冷却、Manifest V3 `chrome.alarms` 心跳保活，适配最新 Gemini DOM 结构。
- **零明文密钥代理与隐私门禁**：`services/mcp-stdio-proxy/` 运行时动态读取环境变量/注册表密钥；`scripts/scan-privacy.ps1` 在推送前自动拦截个人路径、Key、JWT 与构建残留。
- **自动化双版本发版 + 真 Mac 冒烟**：[`.github/workflows/release-editions.yml`](./.github/workflows/release-editions.yml) 打标签即同步构建双版本，并在 GitHub `macos-latest` 真 M 芯片 Mac 上自动挂载 `.dmg` 跑启动探活与截屏验收。

</details>

<details>
<summary><strong>3. 完整卸载与清理指引（Windows / macOS / 轻量版）</strong></summary>

所有版本默认保留共享登录态与历史数据，仅在需要彻底清理时手动删除数据目录：

- **Windows 集合体版**：完全退出应用（含托盘图标）→ 在「设置 → 应用」卸载 **Gods Workhorse Office**（便携版直接删解压目录）。可选清理 `%APPDATA%\Gods Workhorse Office`。⚠️ 如仍使用独立版 Muse4AI / Happy，**不要**删 `%APPDATA%\MuseStudio` 和 `%USERPROFILE%\.happy`。
- **macOS 集合体版**：`⌘Q` 退出 → 将 `/Applications/Gods Workhorse Office.app` 拖入废纸篓。如曾启用开机自启，卸载 `~/Library/LaunchAgents/com.agenthub.*.plist`；可选清理 `~/Library/Application Support/Gods Workhorse Office` 与 `~/Library/Logs/AgentHubMesh`。
- **Windows 轻量版 / 源码部署**：退出 `AgentHubShell.exe` 与后台 Node 进程；如曾注册计划任务，移除 `AgentHub-GeminiWeb-Bridge` 与 `AgentHub-Muse-Quota-Guard`；如曾给独立版打过汉化补丁，可先在「插件与部署库」一键还原，再删除目录即可。

</details>

---

## 版本更新与路线图

- **🎉 v0.1.7（当前版本 · 工作台进化 & 系统托盘）**
  - 🗂️ **房间生命周期与智能排序**：按最新更新倒序（🧭 主调度室置顶 → 置顶房间倒序 → 活跃房间倒序），支持置顶 / 归档 / 取消归档、批量清理与 `hub/data/archives/` Markdown 快照导出，可配置自动归档 / 自动清理策略，新消息或派单自动重新唤醒归档房间；
  - 🖥️ **工作台交互升级与 Git Diff 审阅**：侧边栏状态筛选（全部 / 运行中 / 未读 / 置顶）、运行中 / 待关注状态环、`Ctrl+K` 命令面板、任务完成桌面通知、每房间独立消息队列、对话分叉（`POST /api/rooms/:id/fork`），以及可折叠右侧 Git Diff 审阅抽屉（支持审阅提示词注入与直接提交）；
  - 🌿 **Git Worktree 隔离工作区**：新建房间可绑定独立 Git Worktree 分支，查看分支状态、一键合并并归档（内置脏工作区保护与冲突自动中止）；
  - ✅ **统一审批 / 待办与定时自动化中心 + 手机同步**：顶部实时 SSE 角标、待处理 / 定时自动化 / 已处理历史三页签、60 秒调度器、新增第 8 个 MCP 工具 `office_request_approval`，以及 Happy 手机端零 Token 审批抽屉同步；
  - 🪟 **最小化到系统托盘**：关闭即最小化、托盘双击 / 菜单恢复与彻底退出、Windows 单实例唤醒互斥量（`AgentHubShell_WakeFromTray`），`shell-win` 与 `shell-electron` 双壳停靠窗口零漏出隐藏；
  - 📋 **4 列自动化看板与小队编制预设**：`todo → doing → review → done` 服务端状态机，「开始执行」原子建房（可选独立 Git Worktree 分支）并注入 Standing Orders 与 `[Board context]` 派单，完工自动滑入「待验收」、需审批标 `needsYou`、一键跳 Diff 抽屉审查，内置 4 套编制预设；
  - 🪞 **倒后镜零隐私足迹账本**：13 个封闭词表站点、fail-closed 丢弃未知名称、分钟级 UTC 时间戳、单调降级 `✓ → ? → !`、60 分钟未收尾落 `?`、双栏 JSONL 冻结导出剥离 `roomId`、零网络上传；
  - 🛡️ **Secret Shield 请求头脱敏加固**：新增遮盖 `Authorization` 多方案与 `X-API-Key` / `X-Auth-Token` / `Api-Key` / `Access-Token` 请求头，复用占位符白名单保留占位符与图片 base64；
  - 🔧 **双桌面端贴合与桥接稳态加固**：`WindowDocker` 新增 800ms 最小化宽限期与 `ReleaseDockedForExternalShow` 外部唤起自动脱靠根治假闪退；`MuseWatcher` 从 `%APPDATA%\MuseStudio\employees\<id>\blobs\<sha256>` 只读渲染真实 Markdown 正文（带路径穿越与二进制护栏）；Gemini 去掉 `--hide` 并启用 `GEMINI_LAUNCH_ARGS` 防遮挡三件套，配合 `ensureDesktopAppReady` 补调 `wake` 与 `uia-driver.ps1` 非阻塞 `ShowWindowAsync` / `Test-WindowHidden` / `Test-PromptReadbackMatched` 加固；Meta Muse 派单提示词直调统一远程 MCP 网关 61 个本机工程工具与 `office_complete_inbox`；
  - 🧪 **质量与单测升级**：从 6 套 / 58 个用例扩展到 **15 套单测 / 221 个测试用例全绿**，CI 补齐全部新增 UI 模块语法检查与零泄露隐私扫描。
- **v0.1.6（双原版桌面端原生协同 & 统一远程 MCP 网关）**
  - 🖥️ **双原版桌面端默认主通道**：Gemini 桌面端与 Meta Muse 桌面端原生协同，8086 网页桥（`@网页gemini`）与 47822 多员工池（`@muse-ops`）作为无缝备选与专项分流；
  - 🔐 **统一远程 MCP 网关（`:47881`）**：洁净室 OAuth 2.1（PKCE S256）+ 一次性 PIN、Secret Shield 出站脱敏、Tailscale Funnel 支持；
  - 🖼️ **Gemini 桌面端增强**：任务模式、图片/视频（`.png` / `.mp4`）自动落盘 `pictures/gemini/`、原「Gemini 网页端」页签更名「Gemini 桌面端」（**Gemini Desktop**，状态绿点联动 `Gemini.exe` 进程与网页桥）、原生无边框贴合 `Gemini.exe`（排除 540×500 迷你小窗、支持隐藏主窗兜底、`AGENTHUB_GEMINI_MODE=chrome` 可回退）；
  - 📥 **Meta Muse 桌面端增强**：`office_inbox` 异步收件箱、自动唤醒预热、`MuseWatcher` 只读 SQLite 镜像（📡 Muse 雷达与任务，实时同步手机 Happy）、`@小缪:handle` / `@muse:handle` 多员工路由、95% 周额度硬熔断；Windows 侧新增独立的「Muse 桌面端」（**Muse Desktop**）原生无边框贴合页签，贴合官方 Meta Muse 桌面端（`Muse.Root.exe`，按窗口类与样式排除 100×72 置顶悬浮小球），保留原有 **Muse4AI** 与 **Happy** 页签一键切换、后台驻留预热；
  - 🛡️ **双向防环**：`traceId` / `hopCount` / `visitedEngines` 全链路防死循环；**6 套单测 / 58 个测试用例**全绿。
- **v0.1.5**：第 6 位引擎 **克劳德（`@claude` / `@cc`）** 入驻、哈基米桥（8085 / 8086）稳态重构、`TranscriptWatcher` 多 Agent 自动建房入房、Paper Ink 纸墨杂志风主题与三态派单开关。
- **v0.1.4**：手机 / iPad 双向总指挥室（Happy `Artifacts` 零额外 Token）、五位小伙伴 Q 版画风大统一、全链路稳态加固。
- **v0.1.3**：推出 macOS（Apple Silicon & Intel）+ Windows Electron 45 集合体一体化版，源码级内嵌全中文 Muse4AI & Happy Desktop，上线双层防绕过机制与云端真 Mac 冒烟验包。
- **v0.1.0 ~ v0.1.2**：Windows `<270KB` 原生无边框贴合壳、严格 `@mention` 总指挥室、Muse 95% 免费周额度熔断守卫、反向 `/mcp` 调度中枢与零隐私扫描门禁。
- **🚀 v0.2（下一大版本规划）**
  - 🐾 **「牛马办公室」监工与群聊桌宠互动**（联动 [`lokicorvus/crosspet`](https://github.com/lokicorvus/crosspet)，详见 [docs/ROADMAP-PET.md](./docs/ROADMAP-PET.md)）；
  - 📊 **内嵌各引擎额度/余额/流速遥测** 与聊天室原生播放 Muse4AI 生视频成品；
  - 💬 **漫画气泡新手引导向导** 与更多引擎/算力池模板接入。

---

## 加入交流群 & 反馈建议

欢迎扫码加入 **微信交流群**，交流部署问题、反馈 Bug、许愿 v0.2 新功能或分享你的多 Agent 玩法：

<p align="center">
  <img src="./docs/images/wechat-group-qr.png" alt="微信交流群二维码" width="220" />
</p>

<p align="center">
  <sub>微信扫一扫加入「上帝的牛马办公室」交流群 · 若二维码超过 7 天过期，欢迎在 <a href="https://github.com/KoreYoshiMiao/gods-workhorse-office/issues">GitHub Issues</a> 提醒我们更新。</sub>
</p>

---

## 致谢与授权声明

本项目全部源代码采用 **MIT License**，不夹带任何第三方闭源二进制或上游 `app.asar`。诚挚感谢以下开源项目与社区创作者（完整声明见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)）：

- **[cospan](https://github.com/keli-wen/cospan)** · **[GemBridge](https://github.com/mingzi206-gh/GemBridge)** · **[gemini-browser-mcp](https://github.com/Walkoud/gemini-browser-mcp)** · **[Happy](https://github.com/slopus/happy)** · **[Muse4AI](https://github.com/andrew-babo/muse4ai)**（以上均为 MIT）
- **[gemini-local-master-hub](https://github.com/441777523/gemini-local-master-hub)**（`AGPL-3.0-only`）— 用户按需独立安装于 `services/local-tool-engine/` 的可选外部 stdio 子进程工具内核；本 MIT 仓库不包含也不拷贝任何 AGPL 源码或二进制。
- **[savanna0425/llm-pet](https://github.com/savanna0425/llm-pet)** & **[lokicorvus/crosspet](https://github.com/lokicorvus/crosspet)** — 桌宠生态启发与社区角色立绘
- **社区同人画师与非商业范围声明**：致谢 B 站 UP 主 **ZipZipPipe**、**上善 / 上善无形**（DeepSeek 鲸鱼娘设定）及 **CrossPet / llm-pet** 社区创作者。`assets/mascots/`、`assets/icon.*`、`docs/images/`（微信群二维码除外）与 `docs/screenshots/` 中的社区同人角色立绘及衍生界面图遵循原作者署名及 **非商业使用 / CC BY-NC-SA 4.0** 条款（详见 [assets/mascots/NOTICE-LLM-PET.md](./assets/mascots/NOTICE-LLM-PET.md) 与 [assets/mascots/LICENSE.md](./assets/mascots/LICENSE.md)）。
