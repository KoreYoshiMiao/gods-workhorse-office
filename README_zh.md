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
    <a href="./docs/RELEASE_NOTES_v0.1.5.md">v0.1.5 更新日志</a> ·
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

同时用 **DeepSeek**、**Codex**、**Claude Code**、**Gemini 网页端**、**Antigravity（反重力）** 和 **Meta Muse（小缪）** 时，最烦的就是：窗口切来切去、复制粘贴传话、一不小心群发烧光额度、网页端免费额度不会自动化、出门离开电脑就没法接着干活。

**上帝的牛马办公室**把六位 AI 收进**一个窗口**：
- **想让谁干活就 `@` 谁**：不群发、不抢话、绝不偷烧没被点名的额度；
- **出门用手机 / iPad 照样指挥**：通过 Happy 手机端实时看房间、发消息、`+` 传图、换总指挥，**额外消耗 0 Token**；
- **盘活免费网页额度 + 自动防烧钱**：直接调用你已登录的 Gemini 网页端与 Muse 免费周额度（生图/生视频自动存回本地），Muse 用到 **95%** 自动刹车，分文不动付费余额。

| 你是谁 | 打开即用的爽点 |
|---|---|
| **👨‍💻 开发者 / 工程师 / AI 重度玩家** | 告别 6 个窗口来回切；随时指定任意引擎当 **👑 总指挥** 互相派单；支持 **⚡ 执行 / 📋 规划 / 💬 对话** 三态切换；电脑干到一半出门，打开手机 Happy 接着看进度、发图、继续 `@` 派单。 |
| **🎬 自媒体创作者 / 一人公司** | 零额外 API 费用盘活 **Gemini 网页端** 与 **Muse 免费周额度**（支持 Muse4AI 多账号接力），生图与生视频无损回传本地，顺手让大肥鱼/小缪写文案，一条龙搞定。 |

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

| Happy `Artifacts` 入口 · 专属牛马办公室 Logo | iPhone 真机实拍 · 5 引擎全员在线报到 |
|---|---|
| <img src="./docs/screenshots/mobile-happy-entry.png" alt="Happy 手机端 Artifacts 入口与牛马办公室 Logo" width="320" /> | <img src="./docs/screenshots/mobile-happy-chat.png" alt="Happy 手机端总指挥室 5 引擎实机报到" width="320" /> |

**手机 / iPad 只要 3 步就能用：**
1. **电脑端保持运行**：打开牛马办公室（轻量版或集合体版都行）以及电脑上的 Happy。
2. **打开手机 Happy → 点 `Artifacts`**：在 **`Artifacts`** 标签里找到带牛马办公室 Logo 的 **「🧭 牛马办公室 · 总指挥室」**（注意：不在 `RECENT` 聊天列表里，这样完全不占用大模型上下文，**额外 Token = 0**）。
3. **像发微信一样远程派单**：
   - 点左上角 **「房间 ▼」** 切换房间、新建房间或删除房间；
   - 点顶部 5 个 Q 版头像直接切换 **👑 总指挥**，实时同步回电脑；
   - 点左下角 **`+`** 直接选手机相册传图（自动压缩回传电脑），配合快捷 `@` 胶囊定向派单，轻点或滑动聊天区自动收起键盘。

---

## 认识六位 Q 版引擎小伙伴

v0.1.5 正式迎来第 6 位引擎 **克劳德（`@claude` / `@cc`）**，全员统一为 **二头身 Q 版立绘与居中圆头像**，并新增 **Paper Ink 纸墨杂志风主题**、**⚡ 执行 / 📋 规划 / 💬 对话** 模式切换、**多 Agent 自动建房入房** 与 **哈基米桥 ACK 防休眠加固**！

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
   聊天室里没带 `@` 就不会唤醒任何引擎；`@` 谁就只叫谁干活，彻底杜绝「说一句话、六个 AI 一起扣费」的惨案。
2. **手机 / iPad 随时接力，0 额外 Token**  
   电脑建的房间、聊过的记录实时同步到手机 Happy 的 `Artifacts` 里；出门在外也能随时看进展、传截图、换总指挥、远程派活。
3. **盘活网页免费额度，生图生视频直存本地**  
   直接复用你本机已登录的 **Gemini 网页端**（聊天 + 生图）和 **Meta Muse**（聊天 + 生图 + 生视频，支持 Muse4AI 多账号接力），生成的图片与视频无损落盘到本地，并在聊天室直接灯箱预览。
4. **Muse 95% 免费周额度自动熔断护盾**  
   <p align="center"><img src="./docs/images/safety.webp" alt="95% 免费周额度熔断护盾" width="760" /></p>
   只读本地状态、不额外发请求；免费周额度一到 **95%** 自动拦截写入任务并中文提醒，**分文不动你永不过期的付费余额**，切号或其他四位引擎照常运行。
5. **六端互调全程透明，多 Agent 自动建房入房**  
   无论是你在总指挥室点名，还是外部 AI 工具发起的跨引擎协作，都会实时显示在对应项目的房间里——谁派的单、谁在干活、做到哪一步，一目了然，绝不跨项目串房。
6. **开箱即用的全中文体验 + 后台防休眠稳态**  
   内置 **Muse4AI 2,386 条** 与 **Happy Desktop 2,821 条（99.56%）** 全量简体中文界面、一键 `中 / EN` 切换、浅/深色主题、一键系统体检与自动修复；针对 Chrome / Electron 后台节流做了专门防休眠加固，切走页面后台照样秒回。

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
| **② Windows 轻量包版（Lite）** | **不到 270 KB 的超轻原生壳**：不重复打包，直接无边框贴合你电脑上**已经装好**的 Happy、Muse4AI 和 Chrome，启动秒开、几乎不占内存。 | 电脑上已经装齐工具、追求极致轻量的 **Windows 进阶用户**。 |

### `v0.1.5` 对应文件一览

| 你的电脑 | 下载这个文件 |
|---|---|
| **Windows（推荐，开箱即用安装版）** | `Gods.Workhorse.Office.Setup.0.1.5.exe`（约 150 MB） |
| **Windows（免安装绿色便携版）** | `Gods.Workhorse.Office-0.1.5-win.zip`（解压后双击 `Gods Workhorse Office.exe`） |
| **Mac · Apple Silicon（M1 / M2 / M3 / M4）** | `Gods.Workhorse.Office-0.1.5-arm64.dmg`（推荐）或 `arm64-mac.zip` |
| **Mac · Intel 芯片** | `Gods.Workhorse.Office-0.1.5.dmg`（推荐）或 `-mac.zip` |
| **Windows 轻量包（完整便携包）** | `gods-workhorse-office-lite-win-x64-v0.1.5.zip`（约 10.6 MB） |
| **Windows 轻量壳（已有仓库仅升级外壳）** | `AgentHubShell-v0.1.5.exe`（`<270 KB`，替换 `shell-win\bin\AgentHubShell.exe`） |

> **首次打开小贴士**：
> - **集合体版首次点「Happy」标签**：若本机还没装 `happy-agent`，应用会自动从官方仓库下载并校验，等中文进度条走完就能直接用。
> - **macOS 首次打开提示「无法验证开发者」**：因为开源构建未经 Apple 付费公证，在「访达」右键应用点 **打开** 即可（或在终端执行一次 `xattr -cr "/Applications/Gods Workhorse Office.app"`）。

### 懒人福利：直接让你的 AI Agent 帮你部署

如果你偏好源码部署，克隆仓库后直接把下面这段话发给 Antigravity / Codex / Claude Code：

```text
读这个仓库里的 DEPLOY_FOR_AGENT.md，在这台机器上部署 agenthub-mesh。
先体检环境，缺什么装什么，生成本地配置，最后跑通验证。
遇到登录、验证码、付款环节，停下来问我，不要自己往下走。
```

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

完整 7 步端到端测试手册见 [docs/TESTING_GUIDE.md](./docs/TESTING_GUIDE.md)；提交代码前请运行 `scripts/scan-privacy.ps1`（macOS 运行 `bash scripts/scan-privacy.sh`）确保零隐私泄露。

</details>

<details>
<summary><strong>2. 核心工程原理与安全设计</strong></summary>

- **Windows `<270 KB` 原生无边框贴合（`shell-win/`）**：使用系统自带 `csc.exe` 本地编译，不跨进程 `SetParent`、不改 `WS_POPUP`，改用 `SetWindowRgn` + `GWLP_HWNDPARENT` + `PerMonitorV2` 实现零白屏、零多余任务栏图标的原生贴合，并自带 Chrome 后台防节流启动参数。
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

- **🎉 v0.1.4（当前版本 · 手机零 Token 远程指挥 & 全员 Q 版视觉焕新）**
  - 📱 **手机 / iPad 端双向总指挥室**：通过 Happy `Artifacts` 零额外 Token 实时查看全部房间、新建/删除房间、5 列 Q 版栏一键切换 **👑 总指挥**、`+` 压缩传图、快捷 `@` 派单，并自动设置牛马办公室专属封面 Logo；
  - 🎨 **五位小伙伴画风大统一**：统一二头身 Q 版立绘与居中圆头像，桌面端空房舞台新增**顶部聚光灯 + 悬停动态开跳**效果；
  - ⚡ **全链路稳态大加固**：修复 Chrome/Electron 后台切换导致的 Gemini 休眠卡死，升级多 Profile WebSocket 连接池防踢线，适配最新 Gemini DOM 提取，修复小缪回执解析与多 `@` 派单防递归串扰。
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
- **[savanna0425/llm-pet](https://github.com/savanna0425/llm-pet)** & **[lokicorvus/crosspet](https://github.com/lokicorvus/crosspet)** — 桌宠生态启发与社区角色立绘
- **社区同人画师与非商业范围声明**：致谢 B 站 UP 主 **ZipZipPipe**、**上善 / 上善无形**（DeepSeek 鲸鱼娘设定）及 **CrossPet / llm-pet** 社区创作者。`assets/mascots/`、`assets/icon.*`、`docs/images/`（微信群二维码除外）与 `docs/screenshots/` 中的社区同人角色立绘及衍生界面图遵循原作者署名及 **非商业使用 / CC BY-NC-SA 4.0** 条款（详见 [assets/mascots/NOTICE-LLM-PET.md](./assets/mascots/NOTICE-LLM-PET.md) 与 [assets/mascots/LICENSE.md](./assets/mascots/LICENSE.md)）。
