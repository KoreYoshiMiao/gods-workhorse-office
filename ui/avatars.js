/**
 * avatars.js — AgentHub Mesh 六位引擎二次元桌宠角色形象
 * ------------------------------------------------------------------
 * 角色立绘源自开源社区项目 savanna0425/llm-pet 与 lokicorvus/crosspet，
 * 原创画师：B 站 UP 主 ZipZipPipe（DeepSeek 设定另基于上善 / 上善无形）。
 * 署名与非商业使用条款详见 assets/mascots/NOTICE-LLM-PET.md、
 * assets/mascots/LICENSE.md 与 THIRD_PARTY_NOTICES.md。
 */

export const ENGINES = [
  {
    id: "dsh",
    name: "大肥鱼",
    nameEn: "DSH",
    fullName: "DeepSeek Harness",
    short: "DSH",
    color: "#38BDF8",
    soft: "rgba(56,189,248,0.14)",
    dir: "/assets/mascots/dsh",
    hasPoses: true,
    aliases: ["@dsh", "@deepseek", "@大肥鱼"],
    aliasEn: "@dsh",
    role: "中文问答 · 极速初审",
    roleEn: "Fast Q&A · Triage",
    dock: "happy"
  },
  {
    id: "gemini_web",
    name: "哈基米",
    nameEn: "Gemini Web",
    fullName: "Gemini 网页端（Q 版）",
    short: "GEM",
    color: "#818CF8",
    soft: "rgba(129,140,248,0.14)",
    dir: "/assets/mascots/gemini",
    hasPoses: true,
    aliases: ["@哈基米", "@gemini", "@网页gemini"],
    aliasEn: "@gemini",
    role: "联网检索 · 长文与生图",
    roleEn: "Web Search · Long Docs",
    dock: "gemini"
  },
  {
    id: "codex",
    name: "Codex",
    nameEn: "Codex",
    fullName: "OpenAI Codex",
    short: "CDX",
    color: "#34D399",
    soft: "rgba(52,211,153,0.14)",
    dir: "/assets/mascots/codex",
    hasPoses: true,
    aliases: ["@codex"],
    aliasEn: "@codex",
    role: "写码 · 重构 · 自测",
    roleEn: "Coding · Refactor · Tests",
    dock: null
  },
  {
    id: "claude",
    name: "克劳德",
    nameEn: "Claude",
    fullName: "Anthropic Claude Code",
    short: "CLD",
    color: "#D97757",
    soft: "rgba(217,119,87,0.14)",
    dir: "/assets/mascots/claude",
    hasPoses: true,
    aliases: ["@claude", "@cc"],
    aliasEn: "@claude",
    role: "深度代码 · 架构审查",
    roleEn: "Deep Coding · Code Review",
    dock: null
  },
  {
    id: "agy",
    name: "反重力",
    nameEn: "Antigravity",
    fullName: "Antigravity（标准立绘）",
    short: "AGY",
    color: "#A78BFA",
    soft: "rgba(167,139,250,0.14)",
    dir: "/assets/mascots/agy",
    hasPoses: false,
    aliases: ["@反重力", "@agy"],
    aliasEn: "@agy",
    role: "架构推演 · 跨模块排错",
    roleEn: "Architecture · Debugging",
    dock: null
  },
  {
    id: "muse-ops",
    name: "小缪",
    nameEn: "Muse",
    fullName: "Meta Muse · muse-ops",
    short: "MUSE",
    color: "#F59E0B",
    soft: "rgba(245,158,11,0.14)",
    dir: "/assets/mascots/muse",
    hasPoses: false,
    aliases: ["@小缪", "@muse", "@muse-ops"],
    aliasEn: "@muse",
    role: "调研 · 文案与创意",
    roleEn: "Research · Copywriting",
    dock: "muse4ai"
  }
];

export function engineDisplay(engine, lang = "zh") {
  if (!engine) return { name: "", role: "", alias: "" };
  if (lang === "en") {
    return {
      name: engine.nameEn || engine.name,
      role: engine.roleEn || engine.role,
      alias: engine.aliasEn || engine.aliases[0]
    };
  }
  return {
    name: engine.name,
    role: engine.role,
    alias: engine.aliases[0]
  };
}

export const ENGINE_MAP = Object.fromEntries(ENGINES.map((engine) => [engine.id, engine]));

export const STATE_LABELS = {
  idle: "",
  thinking: "思考中",
  working: "执行中",
  blocked: "已熔断"
};

export function getEngine(id) {
  if (!id) return null;
  const key = String(id).toLowerCase();
  const direct = ENGINE_MAP[key];
  if (direct) return direct;
  if (key === "gemini" || key === "gemini-web" || key === "geminiweb") return ENGINE_MAP.gemini_web;
  if (key === "muse" || key === "muse4ai" || key === "muse_ops" || key === "小缪") return ENGINE_MAP["muse-ops"];
  if (key === "antigravity" || key === "anti-gravity" || key === "反重力") return ENGINE_MAP.agy;
  if (key === "deepseek" || key === "dsh" || key === "大肥鱼") return ENGINE_MAP.dsh;
  if (key === "claude" || key === "cc" || key === "claude-code" || key === "克劳德") return ENGINE_MAP.claude;
  return null;
}

/** 把任意 @ 提及/别名解析成引擎 id */
export function engineIdFromAlias(alias) {
  if (!alias) return null;
  const clean = String(alias).trim().toLowerCase();
  for (const engine of ENGINES) {
    if (
      engine.id.toLowerCase() === clean ||
      engine.aliases.some((item) => item.toLowerCase() === clean || item.toLowerCase() === `@${clean}`)
    ) {
      return engine.id;
    }
  }
  if (clean === "muse4ai" || clean === "muse") return "muse-ops";
  if (clean === "antigravity" || clean === "anti-gravity" || clean === "反重力") return "agy";
  if (clean === "gemini" || clean === "gemini_web") return "gemini_web";
  if (clean === "claude" || clean === "cc" || clean === "claude-code" || clean === "克劳德") return "claude";
  return null;
}

function poseFile(engine, state, variant) {
  if (engine.hasPoses) {
    if (state === "thinking") return "thinking.webp";
    if (state === "working") return "writing.webp";
    if (state === "blocked") return "oops.webp";
    return variant === "full" ? "idle.webp" : "avatar.webp";
  }
  return variant === "full" ? "idle.webp" : "avatar.webp";
}

function buildTitle(engine, state) {
  const label = STATE_LABELS[state];
  return label ? `${engine.name} · ${label}` : `${engine.name} · ${engine.role}`;
}

/**
 * 渲染一个角色形象。
 * @param {string} id 引擎 id
 * @param {{size?:number,state?:string,variant?:"badge"|"full",title?:string,className?:string}} [options]
 * @returns {string} HTML 字符串
 */
export function renderAvatar(id, options = {}) {
  const engine = getEngine(id);
  if (!engine) return "";
  const state = ["idle", "thinking", "working", "blocked"].includes(options.state)
    ? options.state
    : "idle";
  const variant = options.variant === "full" ? "full" : "badge";
  const size = Number(options.size) || (variant === "full" ? 82 : 36);
  const src = `${engine.dir}/${poseFile(engine, state, variant)}`;
  const title = options.title || buildTitle(engine, state);
  const extraClass = options.className ? ` ${options.className}` : "";

  return (
    `<span class="avatar avatar--${variant} avatar--${engine.id}${extraClass}" ` +
    `data-avatar="${engine.id}" data-variant="${variant}" data-state="${state}" ` +
    `style="--av:${size}px;--av-color:${engine.color}" ` +
    `role="img" aria-label="${escapeAttr(title)}" title="${escapeAttr(title)}">` +
    `<img class="av-img" src="${escapeAttr(src)}" alt="${escapeAttr(engine.name)}" draggable="false" />` +
    `<i class="av-ring-fx" aria-hidden="true"></i>` +
    `</span>`
  );
}

/** 动态切换状态与角色表情立绘（不重建节点） */
export function setAvatarState(node, state) {
  if (!node) return;
  const next = ["idle", "thinking", "working", "blocked"].includes(state) ? state : "idle";
  if (node.dataset.state === next) return;
  node.dataset.state = next;
  const engine = getEngine(node.dataset.avatar);
  if (!engine) return;
  const variant = node.dataset.variant === "full" ? "full" : "badge";
  const img = node.querySelector(".av-img");
  const nextSrc = `${engine.dir}/${poseFile(engine, next, variant)}`;
  if (img && img.getAttribute("src") !== nextSrc) {
    img.setAttribute("src", nextSrc);
  }
  const title = buildTitle(engine, next);
  node.setAttribute("title", title);
  node.setAttribute("aria-label", title);
}

function escapeAttr(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
