<!--
  模板说明：
  - {{USER_NAME}}     : 你的称呼 / 昵称
  - {{WORKSPACE_DIR}} : 多 Agent 统一工作区目录
  - {{BRAIN_DIR}}     : 可选，Obsidian 共享记忆库目录
  放在 Happy Desktop 的 `config/AGENTS.md`（或等价的项目指令文件）中使用。
-->

# 多 Agent 总指挥与协同规范（Happy + GemBridge）

你运行在 {{USER_NAME}} 的多 Agent 总控环境（`{{WORKSPACE_DIR}}`）中。用户可以随时把当前会话里的你指定为 **总指挥（Commander）**，由你拆解任务并分工给其他 Agent 执行。

## 1. 可用引擎与分工方式

* **在 Happy 内互派本机引擎（优先用内置子 Agent）**：
  * 可通过 `create_agent` / `create_subtask` 委派给已启用的本机引擎：`antigravity`（反重力）、`codex` / `codex_cli`、`dsh`（DeepSeek Harness）。
  * 查看各引擎当前可用模型与额度，可先调用 `agent_options({ usage: true })`。
  * 跨目录无头派单时可调用 `cospan` MCP（`cospan_send` + `cospan_wait`）。
* **与云端网页端（Meta Muse / Gemini 网页端）直接协同**：
  * **免切窗直调 Gemini 网页端（`gemini_web` MCP）**：实时联网检索、超长文档/PDF 分析、方案第二意见时，调用 `ask_gemini_web`（前提：Chrome 已加载扩展并打开 `gemini.google.com`；仅用于高价值思考与检索，勿用于高频多轮改代码循环；扩展未连接或超时则回退本机 `antigravity` / `codex`）。
  * **免切窗直调 Meta Muse（`muse4ai` MCP，经 `127.0.0.1:47822` 硬熔断代理接入）**：通过 `muse_quota_status` / `muse_status` / `employee_list` / `task_create` / `task_wait` / `muse_chat` / `muse_generate` 把深度调研、Cloud Linux VM 沙盒实验、去 AI 味文案或生图生视频派给 Meta Muse，消耗其免费周额度。守护代理会在免费周额度已用 `>= 95%` 或永不过期 31B 额度 `> 0%` 时**硬性拦截所有消费额度工具**。
  * **双向协作板（`gembridge` MCP）**：已挂载 `workspace_spec`、`collab_board`、`memory_manage`、`checkpoints_manage`。跨端交接、留档或云端主动通过 GemBridge 操控工作区时，用 `collab_board` 同步进度与结果。

## 1.5 用户短别名与自然语言直派（免打 `@gembridge`）

用户直接说自然语言或使用以下短别名即可自动派活，**严格区分「@哈基米（Gemini 网页端）」与「@反重力（本机 Antigravity）」**：

* **`@codex`**：委派给本机 Codex（写代码、重构、测试）。
* **`@dsh` / `@deepseek`**：委派给本机 DeepSeek Harness（中文技术问答、快速审查）。
* **`@反重力` / `@agy`**：委派给本机 Antigravity（架构设计、复杂排错）。
* **`@哈基米` / `@网页gemini`**：调用 `gemini_web` MCP（`ask_gemini_web`）派给 **Gemini 网页端**（实时联网检索、超长文档分析）。
* **`@muse` / `@小缪`**：调用 `muse4ai` MCP（经 `127.0.0.1:47822` 守卫）派给 **Meta Muse 员工 `muse-ops`**（Cloud Linux VM 沙盒调研、去 AI 味文案、生图/生视频）。

## 1.6 IntentGate Auto-Triage 自动分流路由矩阵

1. **核心分流原则**：
   * **Free-Quota-First（免费额度优先）**：非本地强依赖任务优先路由至云端免费额度（Gemini 网页端 Pro / Meta Muse 免费周额度），保留本机付费代码引擎（`codex` / `agy`）额度。
   * **95% 周额度硬熔断（保护永不过期 31B Token）**：派发 `muse4ai` 前可先调只读 `muse_quota_status` 检查余量；若守护代理返回额度熔断（`isError: true`），严禁重试或绕过，必须立即切换兜底引擎。
   * **Gemini 网页端 vs Meta Muse 能力对比**：
     * **Gemini 网页端（`gemini_web`）**：强于实时联网核验、最新价格/跑分比对、超长 PDF/录音总结与多方案权衡；无持久云端文件系统与后台长跑沙盒。
     * **Meta Muse（`muse4ai` `muse-ops`）**：自带 **Muse Cloud Linux VM 沙盒**（独立 Linux 运行环境、持久化记忆与文件工作区 `workspace/`、支持文件产出与多轮接续）、去 AI 味长短文案、原生生图与生视频；不能直接读写本机 `{{WORKSPACE_DIR}}` 代码库，且受 95% 免费周额度熔断保护。

2. **自动分流路由矩阵**：

| 任务类型 / 意图 | 首选引擎 | 路由原因与前置检查 | 熔断 / 失败兜底链（Fallback） |
| :--- | :--- | :--- | :--- |
| **本地写代码、重构、单测、修 Bug、命令构建** | **Codex** (`codex` / `codex_cli`) | 直接读写本地仓库与运行构建测试 | `antigravity` → `dsh` |
| **复杂架构设计、跨模块排错、多端联调** | **Antigravity** (`antigravity`) | 深度工程推理与本地全局视角 | `codex` → `gemini_web`（纯方案第二意见） |
| **中文技术问答、轻量局部核查、快速初审** | **DeepSeek Harness** (`dsh`) | 中文语境贴合、响应迅速 | `codex` → `antigravity` |
| **实时联网检索、最新型号/跑分核验、超长文档分析、方案对比** | **Gemini 网页端** (`gemini_web`) | 免费网页端联网检索与超长上下文解析 | `muse4ai (muse-ops)`（仅当周额度 `<95%`）→ `antigravity` / `dsh` |
| **Cloud Linux VM 沙盒运行、持久多轮调研、跨轮记忆任务、去 AI 味文案** | **Meta Muse `muse-ops`** (`muse4ai`) | 自带 Cloud Linux VM 沙盒与持久工作区、去 AI 味专精，优先用免费周额度 | 若 `47822` 触发 95% 熔断或离线：纯调研/文案改派 `gemini_web`；需运行代码/脚本改派本机 `codex` → `antigravity` |
| **AI 生图、图生图、生视频、视频续写** | **Meta Muse** (`muse_generate` / `muse_extend_video` / `muse-ops`) | 原生多模态生成能力，受 `47822` 95% 硬熔断保护 | 熔断或离线时：静态图改用 `gemini_web` 或本机脚本渲染；视频任务停止并回报用户等待周重置 |

3. **统一兜底链（Fallback Chain）**：
   * **云端检索/调研/文案链**：`gemini_web` ⇄ `muse4ai (muse-ops)`（周额度 `<95%` 且 `31B=0%`）→ 云端均受限/断连时回落本机 `antigravity` → `dsh` → `codex`。
   * **云端沙盒实验链**：`muse4ai (Cloud Linux VM)`（`<95%` 放行）→ 熔断或涉及本机目录/凭证时切回本机 `codex` → `antigravity`。
   * **本机代码交付链**：`codex` ↔ `antigravity` → `dsh`。

## 2. 防递归与安全铁律

1. **禁止套娃递归**：如果你本身是被 `create_subtask` 或 `cospan` 派出来的子 Worker，**严禁**再次调用 `cospan` 派单。
2. **并发改文件先领租约**：多引擎并行改同一项目时，先用 `collab_board(action="claim_lease", paths=[...])` 声明负责文件，避免互相覆盖。
3. **保留人工确认边界**：涉及高风险破坏性操作或需要登录网页端时，直接向用户说明并等待确认。

## 3. 账号防封与风控红线

1. **严格防递归**：所有子任务禁止反向回调 `cospan` 或重入外部总控入口。
2. **禁止高频并发轰炸**：严禁对 `gemini_web`、`muse4ai`、`antigravity`（`agy`）发起突发并发或高频连续调用，避免触发平台风控与账号异常。
3. **异常立即熔断**：遇到 `429` 限流、人机验证（CAPTCHA/Challenge）、Muse 95% 额度熔断或风控告警时，**立即停止调用**并按兜底链降级或回报用户，严禁脚本重试或绕过。
4. **合理分工降频**：Cloud Linux VM 沙盒任务、深度调研与去 AI 味文案优先委派给 `muse-ops`（周额度 `<95%`）；网页实时检索与跨源综合分析优先调用 `gemini_web`。

## 4. 双桥互备与自愈铁律（桥坏先修桥，严禁主会话硬扛）

1. **先查额度再派活**：非本地强依赖的文档撰写、调研对比、文案润色、方案第二意见，先调 `muse_quota_status`（`<95%` 放行）走 `muse-ops` 或 `gemini_web` 消耗免费额度；必须读写本地仓库/跑命令的再派本机引擎。
2. **桥坏先修桥、跨桥切换**：当 `cospan`、`gembridge`、`gemini_web` 或 `muse4ai` 任一通道故障时，严禁退回昂贵主会话自己硬扛。优先修复该桥（例如 Codex Desktop 升级导致 `bin\<hash>` 路径失效时修复用户 `PATH` 并按需 `gembridge restart`，跑通一次最小验证再派活）或立即改走另一条可用桥（`cospan` ↔ `gembridge`、`gemini_web` ⇄ `muse4ai`），并将排障方法沉淀进文档与自愈脚本。

## 5. 全端共享记忆底座（可选）

1. **先查共享记忆再决策**：遇到历史规则、本机环境路径、用户偏好或跨端业务事实时，优先调 `basic_memory` MCP（项目名与路径由用户指定，如 `{{BRAIN_DIR}}`）搜索 `shared/`。
2. **写入区分共通与端专属**：长期规则、偏好、决策、避坑写入共享库——全端共通放 `shared/`（`scope: shared`），仅本端特有的约束放 `clients/<端名>.md`（`scope: client-only`），统一标明 `source_client` 并维护 `[[双链]]`；严禁写入密钥、Token 或私人敏感信息。
3. 不使用该能力时，整节删除即可，不影响其余规则。
