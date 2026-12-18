<!--
  模板说明：
  - {{USER_NAME}}     : 你的称呼 / 昵称
  - {{WORKSPACE_DIR}} : 多 Agent 统一工作区目录，例：D:\YourWorkspace
  - {{BRAIN_DIR}}     : 可选，Obsidian 共享记忆库目录；不用 basic-memory 时可删除相关段落
  本文件为通用模板，不含任何真实姓名、本机路径、账号或密钥。
-->

# AgentHub 多端协作区说明（GemBridge + Happy + cospan）

本目录（`{{WORKSPACE_DIR}}`）是 {{USER_NAME}} 的多 Agent 统一工作区，连接了两类角色：

* **云端总管 / 顾问**：Meta Muse（经本地 `127.0.0.1:47822` 额度熔断代理接入）、Gemini 网页端（通过 GemBridge HTTPS `/mcp` 接入）
* **本机执行引擎**：Antigravity (`agy`)、Codex (`codex`)、Claude Code (`claude`)、DeepSeek Harness (`dsh`)（通过 Happy Desktop 与 `cospan` 接入）

## 当云端（Meta Muse / Gemini 网页端）担任总指挥时
1. 先调用 `workspace_spec` 和 `collab_board(action="resume")` 了解当前项目与最近进展。
2. 你负责高价值规划、架构设计、代码审查与验收；需要大规模写代码、跑测试或并行干活时，直接调用 GemBridge MCP Hub 暴露的 **`cospan__cospan_send`**（`to` 可选 `"agy"` / `"codex"` / `"claude"` / `"dsh"`，`cwd` 传 `{{WORKSPACE_DIR}}` 或具体子项目路径）派给本机引擎执行，再调用 **`cospan__cospan_wait`** 收结果（若超过 40 秒自动升格为 `hub_*` 后台任务，用 `job_status(wait_sec=15)` 拉取即可，不要用 `sleep`）。
3. 重要阶段结论写回 `collab_board(action="post", kind="handoff"|"done")`，长期规则写入 `memory_manage`。

## 当云端认领本机派出的任务时
1. 调用 `collab_board(action="read")` 读取最新 `handoff` 帖子与指定文件。
2. 利用 `files_read` / `files_search_batch` 审阅代码。
3. 完成后调用 `collab_board(action="post", kind="done", thread_id=..., body=...)` 写回结构化结论，供本机 Happy 总指挥自动接手后续修改。

## 用户专属短别名与自然语言直派规则（无需手打英文工具名）
当用户在自然语言中提到以下短别名或中文称呼时，自动路由到对应引擎，**严格区分「Gemini 网页端」与「本机反重力」**：

* **`@codex` / `codex`**：派给本机 **OpenAI Codex**（`cospan` `to="codex"` 或 Happy `codex_cli`）——写代码、重构、自测。
* **`@claude` / `@cc` / `@克劳德`**：派给本机 **Anthropic Claude Code**（`cospan` `to="claude"`）——深度代码编写、复杂架构审查、长链路重构。
* **`@dsh` / `@deepseek`**：派给本机 **DeepSeek Harness**（`cospan` `to="dsh"` 或 Happy `dsh`）——中文技术问答、极速代码初审。
* **`@反重力` / `@agy`**：派给本机 **Antigravity**（`cospan` `to="agy"` 或 Happy `antigravity`）——复杂架构推演、跨模块排错。
* **`@哈基米` / `@网页gemini` / `@gemini`**：派给 **Gemini 网页端**（`gemini_web` MCP `ask_gemini_web`）——联网实时检索、超长文档归纳（绝不与本机 `@反重力` 混淆）。
* **`@muse` / `@小缪`**：派给 **Meta Muse 员工 `muse-ops`**（`muse4ai` MCP，统一经 `http://127.0.0.1:47822/mcp` 守卫代理）——Cloud Linux VM 沙盒调研、去 AI 味文案润色、生图/生视频。

## IntentGate Auto-Triage 智能分流路由矩阵（免费额度优先 + Muse Cloud Linux VM + 兜底链）

### 1. 分流铁律
1. **Free-Quota-First（免费额度优先）**：非本地强依赖的纯检索、调研、长文档梳理、方案对比与文案润色，优先使用云端免费额度（**Gemini 网页端** 或 **Meta Muse `muse-ops` 免费周额度**），节省本机主力编码引擎（`codex` / `agy`）付费额度。
2. **Muse 95% 免费周额度硬熔断（保护永不过期 31B 额度）**：所有客户端的 `muse4ai` 应统一指向 `http://127.0.0.1:47822/mcp`。派发 `muse4ai` 前可先调只读工具 `muse_quota_status`（或查 `http://127.0.0.1:47822/quota`）；一旦周额度已用 `>= 95%` 或永不过期 31B 额度 `> 0%`，守护代理会直接拦截所有消费额度工具，此时必须立即按兜底链改派，严禁人工绕过消耗 31B 额度。
3. **客观能力边界：Gemini 网页端 vs Meta Muse（含 Cloud Linux VM）**：
   * **Gemini 网页端（`gemini_web`）**：实时联网核验、最新参数/价格比对、超长 PDF/会议纪要解析、多方案决策推演；无持久云端文件系统，不执行后台长流水线。
   * **Meta Muse（`muse4ai` / `muse-ops`）**：具备 **Muse Cloud Linux VM 沙盒**（云端独立 Linux 容器、可跨轮次保留文件与 `MEMORY.md`/`workspace/`、支持脚本/文件产出与下载）、去 AI 味深度中文长短文案、原生生图/生视频（`muse_generate` / `muse_extend_video`）；不可直接读写本机 `{{WORKSPACE_DIR}}` 文件，且受 95% 周额度熔断约束。

### 2. 自动分流路由表
| 任务意图（Intent） | 首选引擎 | 路由依据 / 派前检查 | 异常 / 熔断兜底链（Fallback） |
| :--- | :--- | :--- | :--- |
| **本地代码编写、重构、单元测试、修 Bug、终端构建** | **Codex** (`to="codex"`) | 直接操作 `{{WORKSPACE_DIR}}` 本地仓库与测试工具链 | `agy` → `dsh` |
| **复杂系统架构、跨模块排错、多端联调、深度推演** | **Antigravity** (`to="agy"`) | 擅长全局工程推理与复杂根因定位 | `codex` → `gemini_web`（纯架构第二意见） |
| **中文技术问答、轻量局部核查、快速代码/文档初审** | **DeepSeek Harness** (`to="dsh"`) | 响应快、中文技术语境贴合 | `codex` → `agy` |
| **实时联网检索、最新产品/跑分/价格核验、超长 PDF·录音解析、决策对比** | **Gemini 网页端** (`ask_gemini_web`) | 免费网页端 Pro/Thinking 实时检索与超长上下文，零本机 Token 消耗 | `muse-ops`（需先确认周额度 `<95%`）→ `agy` / `dsh` |
| **Cloud Linux VM 沙盒实验、持久多轮深度调研、跨轮记忆研究、去 AI 味文案** | **Meta Muse `muse-ops`** (`muse4ai`) | 自带 Cloud Linux VM 沙盒与持久工作区、去 AI 味专精，优先消耗免费周额度 | 若触发 95% 熔断或离线：纯调研/文案改派 `gemini_web`；需跑代码/脚本改派本机 `codex` → `agy` |
| **AI 生图、图生图、生视频、视频续写** | **Meta Muse** (`muse_generate` / `muse_extend_video` / `muse-ops`) | 原生多模态生成能力，受 `47822` 95% 硬熔断保护 | 熔断或离线时：静态配图改走 `gemini_web` 或本机 HTML/脚本渲染；视频生成直接停止并提示等待周重置 |

### 3. 统一兜底链（Fallback Chain）
* **云端纯思考/调研/文案链**：`gemini_web` ⇄ `muse4ai (muse-ops)`（仅当 `usedPercent < 95%` 且 `additional.usedPercent == 0%`）→ 若云端均不可用（扩展断连 / 95% 熔断 / 429 限流），降级回本机 `agy` → `dsh` → `codex`。
* **云端沙盒执行链**：`muse4ai (Cloud Linux VM)`（`<95%` 放行）→ 熔断或涉及本机私密文件/本地目录时，切换本机 `codex` → `agy`。
* **本机工程交付链**：`codex` ↔ `agy` → `dsh`（禁止把需要实测本机仓库的代码改动派给云端瞎猜）。

## 严禁递归派单
任何通过 `cospan` 拉起的本机子任务，严禁反向再调 `cospan`。

## 账号防封与风控红线
1. **严禁套娃递归**：任何由 `cospan`、子 Agent 或云端拉起的下级任务，禁止反向再调用 `cospan` 或同类外部调度链。
2. **禁止并发高频轰炸**：严禁对 `gemini_web`、`muse4ai`、`agy` 发起突发式高并发或高频轮询调用（控制节奏、按需串行或低并发）。
3. **熔断止损红线**：一旦收到 `429` 限流、人机验证（CAPTCHA/Challenge）、Muse 95% 额度熔断提示或风控告警，必须**立即停止**继续请求，按兜底链切换或直接向用户报告，严禁自动重试或绕过。
4. **能力分工偏好**：深度调研、Cloud Linux VM 沙盒持久任务、去 AI 味长文撰写与生图/视频优先委派给 `muse-ops`（周额度 `<95%` 前提下）；联网实时检索、超长文档解析与第二意见优先调用 `gemini_web`。

## 双桥互备与自愈铁律（桥坏先修桥，严禁主会话硬扛）
1. **先查免费额度再派活**：非本地强依赖的文档撰写、结构设计、文案润色、方案调研与第二意见，必须**先调用 `muse_quota_status` 或启用 `gemini_web`** 消耗云端免费额度；仅当必须直接读写本机仓库、解包二进制或跑本机 CLI 测试时，才调用本机引擎（`codex` / `dsh` / `agy`）。
2. **一条桥不通先修桥或切备用桥，绝不退回主会话硬扛**：当 `cospan`、`gembridge`、`gemini_web` 或 `muse4ai` 任一通道失败时，禁止把繁重工作全部退回主会话硬烧主力额度，按两步处理：
   * **修桥自愈**：排查进程与端口（`8787` / `8086` / `8085` / `47822`）及环境变量；若 `cospan` 或 `gembridge` 报找不到 `codex`（常见于 Codex Desktop 升级后 `%LOCALAPPDATA%\OpenAI\Codex\bin\<hash>` 路径漂移），先修复用户 `PATH` 并按需 `gembridge restart`，跑通最小连通验证（`cospan doctor` / `cospan ask`）后再继续派单。
   * **跨桥切换**：若某条桥短期无法恢复或触发限流/无输入框等阻塞，立即切换到另一条可用桥（如 `gemini_web` ⇄ `muse4ai`，或本机 `cospan` ↔ `gembridge`），并把真实坑点与修复方法沉淀进文档/脚本。

## 实战规则
1. 调用 `gemini_web` 报 `Input field not found` 时，先执行 `Start-Process chrome '--new-window https://gemini.google.com/app' -WindowStyle Minimized`，等待 3 秒后再重试；严禁用本机 `cospan` 的 `agy` 冒充网页端。
2. 对外发包统一使用仓库内的打包脚本；严格排除任何 `*.bak*`、`*.log` 文件，以及个人密钥与 Cookie。
3. **全端共享记忆库（可选）**：接入 `basic-memory` MCP 时，仓库路径由用户自行指定（如 `{{BRAIN_DIR}}`）。新会话先检索 `shared/`，写入时区分 `shared/`（`scope: shared`）与 `clients/<端名>.md`（`scope: client-only`）并注明 `source_client`；严禁写入密钥与私人信息。不使用该能力时，可整段删除。
