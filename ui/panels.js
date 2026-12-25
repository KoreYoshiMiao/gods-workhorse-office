/**
 * panels.js — 通知/模态框、插件与 Happy 热配置、底部健康状态栏与 WebView2 协议桥
 */

import { escapeAttr, escapeHtml } from "./markdown.js";

const PLUGIN_ICONS = {
  "gemini-web-bridge": "G",
  "muse-quota-guard": "M",
  "mcp-stdio-proxy": "P",
  "gemini-extension": "E",
  cospan: "C",
  gembridge: "B",
  "happy-desktop": "H",
  muse4ai: "M",
  "muse4ai-zh-cn": "中",
  "happy-zh-cn": "中"
};

export function createApiClient() {
  return async function api(path, options = {}) {
    const init = {
      method: options.method || "GET",
      headers: {
        Accept: "application/json",
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...(options.headers || {})
      },
      body: options.body ? JSON.stringify(options.body) : undefined
    };
    const response = await fetch(path, init);
    const text = await response.text();
    let data = null;
    if (text.trim()) {
      try {
        data = JSON.parse(text);
      } catch {
        data = { ok: response.ok, raw: text };
      }
    }
    if (!response.ok) {
      const msg = data?.error || data?.message || `HTTP ${response.status}`;
      throw new Error(msg);
    }
    return data;
  };
}

export function showToast(message, kind = "info", durationMs = 3200) {
  const host = document.getElementById("toasts");
  if (!host) return;
  const el = document.createElement("div");
  el.className = "toast";
  el.dataset.kind = kind;
  el.textContent = String(message || "");
  host.appendChild(el);

  while (host.children.length > 4) {
    host.firstElementChild?.remove();
  }

  const remove = () => {
    if (!el.isConnected) return;
    el.classList.add("is-leaving");
    setTimeout(() => el.remove(), 200);
  };
  setTimeout(remove, durationMs);
}

export function copyText(text) {
  const value = String(text ?? "");
  if (navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(value).catch(() => fallbackCopy(value));
  }
  return Promise.resolve(fallbackCopy(value));
}

function fallbackCopy(value) {
  const area = document.createElement("textarea");
  area.value = value;
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  try {
    document.execCommand("copy");
  } finally {
    area.remove();
  }
}

/* --------------------------------------------------------------------------
   Modal
   -------------------------------------------------------------------------- */
export function closeModal() {
  const modal = document.getElementById("modal");
  if (!modal) return;
  modal.hidden = true;
  postShellMessage({ type: "setModalVisible", visible: false });
  document.getElementById("modal-body").innerHTML = "";
  document.getElementById("modal-actions").innerHTML = "";
}

export function openModal({ title = "提示", bodyHtml = "", actions = [] } = {}) {
  const modal = document.getElementById("modal");
  const titleEl = document.getElementById("modal-title");
  const bodyEl = document.getElementById("modal-body");
  const actionsEl = document.getElementById("modal-actions");
  if (!modal || !titleEl || !bodyEl || !actionsEl) return;

  titleEl.textContent = title;
  bodyEl.innerHTML = bodyHtml;
  actionsEl.innerHTML = "";

  const list = actions.length
    ? actions
    : [{ label: "关闭", className: "btn btn-primary", onClick: closeModal }];

  for (const item of list) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = item.className || "btn btn-ghost";
    btn.textContent = item.label;
    btn.addEventListener("click", async () => {
      if (typeof item.onClick === "function") {
        await item.onClick({ modal, bodyEl, close: closeModal });
      } else {
        closeModal();
      }
    });
    actionsEl.appendChild(btn);
  }

  modal.hidden = false;
  postShellMessage({ type: "setModalVisible", visible: true });
  const focusable = bodyEl.querySelector("input, textarea, select") || actionsEl.querySelector("button");
  focusable?.focus();
}

export function openImagePreview(src) {
  openModal({
    title: "图片预览",
    bodyHtml:
      `<div style="display:flex;justify-content:center;max-height:70vh;overflow:auto;">` +
      `<img src="${escapeAttr(src)}" alt="生成图片预览" style="max-width:100%;max-height:68vh;border-radius:10px;border:1px solid var(--line);" />` +
      `</div>`,
    actions: [{ label: "关闭", className: "btn btn-primary", onClick: closeModal }]
  });
}

/* --------------------------------------------------------------------------
   Console & Plugins & Happy Config
   -------------------------------------------------------------------------- */
export function appendConsole(title, text, ok = true) {
  const output = document.getElementById("console-output");
  const hint = document.getElementById("console-hint");
  const panel = document.getElementById("console");
  if (!output) return;

  const stamp = new Date().toLocaleTimeString("zh-CN", { hour12: false });
  const prefix = ok ? "✓" : "✗";
  const body = String(text || "").trim() || (ok ? "执行成功" : "执行失败");
  const chunk = `[${stamp}] ${prefix} ${title}\n${body}\n\n`;
  output.textContent = (output.textContent + chunk).slice(-24000);
  output.scrollTop = output.scrollHeight;
  if (hint) hint.textContent = `${prefix} ${title}`;
  if (panel) panel.classList.remove("is-collapsed");
}

function cardToneStatus(card) {
  if (/熔断|blocked/i.test(card.statusText || "")) return "blocked";
  if (card.running) return "running";
  if (card.installed) return "ready";
  return "missing";
}

export function renderPluginCards(cards, { onAction, onOpenExternal }) {
  const grid = document.getElementById("plugin-grid");
  if (!grid) return;

  // 仅展示当前可用插件，隐藏未实装的 v0.2 占位卡片
  const visible = Array.isArray(cards) ? cards.filter((c) => !c.comingSoon) : [];
  if (visible.length === 0) {
    grid.innerHTML = `<p class="muted">暂无可用插件卡片。</p>`;
    return;
  }

  grid.innerHTML = visible
    .map((card) => {
      const statusKey = cardToneStatus(card);
      const badge = PLUGIN_ICONS[card.id] || "•";
      const versionText = card.version
        ? ` · ${/^\d/.test(String(card.version)) ? "v" : ""}${escapeHtml(card.version)}`
        : "";
      const update = card.updateInfo;
      const updateBadge = update?.hasUpdate
        ? `<a href="${escapeAttr(update.releaseUrl || card.docsUrl || "#")}" data-external-url="${escapeAttr(update.releaseUrl || card.docsUrl || "")}" class="plugin-update-pill" title="本机 ${escapeAttr(update.localVersion || "未知")} → 最新 v${escapeAttr(update.latestVersion)}">🆕 新版 v${escapeHtml(update.latestVersion)} ↗</a>`
        : update?.ok && update?.latestVersion
          ? `<span class="plugin-latest-tag">最新 v${escapeHtml(update.latestVersion)}</span>`
          : "";
      const extraUpgradeAction =
        update?.hasUpdate && update?.canAutoUpgrade
          ? `<button class="btn btn-primary" type="button" data-plugin-id="${escapeAttr(card.id)}" data-plugin-action="upgrade">一键升级</button>`
          : "";
      const actionsHtml =
        extraUpgradeAction +
        (card.actions || [])
          .map(
            (act) =>
              `<button class="btn btn-ghost" type="button" data-plugin-id="${escapeAttr(card.id)}" data-plugin-action="${escapeAttr(act.id)}">${escapeHtml(act.label)}</button>`
          )
          .join("");

      const docsBtn =
        card.docsUrl && card.docsUrl.startsWith("http")
          ? `<a href="${escapeAttr(card.docsUrl)}" data-external-url="${escapeAttr(card.docsUrl)}" class="plugin-doc-link">文档 ↗</a>`
          : "";

      return (
        `<article class="plugin-card">` +
        `<div class="plugin-card-head">` +
        `<span class="plugin-icon">${escapeHtml(badge)}</span>` +
        `<div class="plugin-card-title">` +
        `<strong>${escapeHtml(card.name)}</strong>` +
        `<span>${escapeHtml(card.category || "Plugin")}${versionText}</span>` +
        `</div>` +
        `<span class="plugin-status" data-status="${statusKey}"><i></i>${escapeHtml(card.statusText || "")}</span>` +
        `</div>` +
        `<p class="plugin-desc">${escapeHtml(card.description || "")}</p>` +
        `<div class="plugin-meta"><span>${escapeHtml(card.id)}</span><span class="plugin-meta-right">${updateBadge}${docsBtn}</span></div>` +
        `<div class="plugin-actions">${actionsHtml}</div>` +
        `</article>`
      );
    })
    .join("");

  grid.querySelectorAll("[data-plugin-action]").forEach((btn) => {
    btn.addEventListener("click", () => {
      onAction?.(btn.dataset.pluginId, btn.dataset.pluginAction, btn);
    });
  });

  grid.querySelectorAll("[data-external-url]").forEach((link) => {
    link.addEventListener("click", (event) => {
      event.preventDefault();
      onOpenExternal?.(link.dataset.externalUrl);
    });
  });
}

function buildSelectOptions(choices, current) {
  const list = [...choices];
  if (current && !list.some((item) => item.value === current)) {
    list.push({ value: current, label: `${current}（当前）` });
  }
  return list
    .map(
      (item) =>
        `<option value="${escapeAttr(item.value)}"${item.value === (current || "") ? " selected" : ""}>${escapeHtml(item.label)}</option>`
    )
    .join("");
}

export function renderHappyConfig(config) {
  const container = document.getElementById("happy-config-body");
  if (!container) return;
  if (!config) {
    container.innerHTML = `<p class="muted panel-loading">无法读取 Happy 配置。</p>`;
    return;
  }

  const effortChoices = [
    { value: "", label: "（未设置）" },
    { value: "low", label: "low（快速）" },
    { value: "medium", label: "medium（均衡）" },
    { value: "high", label: "high（深度）" },
    { value: "xhigh", label: "xhigh（极限）" }
  ];
  const permChoices = [
    { value: "", label: "（未设置）" },
    { value: "default", label: "default（询问确认）" },
    { value: "acceptEdits", label: "acceptEdits（自动改文件）" },
    { value: "bypassPermissions", label: "bypassPermissions（免确认）" },
    { value: "plan", label: "plan（只读规划）" }
  ];

  const mcpRows = (config.mcpServers || [])
    .map((srv) => {
      const desc = srv.url || srv.command || (srv.enabled_tools || []).join(", ") || "本机 MCP 服务";
      return (
        `<div class="switch-row">` +
        `<div class="switch-copy">` +
        `<strong>MCP · ${escapeHtml(srv.name)}</strong>` +
        `<span title="${escapeAttr(desc)}">${escapeHtml(desc)}</span>` +
        `</div>` +
        `<button class="switch" type="button" role="switch" aria-checked="${srv.enabled ? "true" : "false"}" data-happy-mcp="${escapeAttr(srv.name)}"></button>` +
        `</div>`
      );
    })
    .join("");

  const notice = !config.files?.happyExists
    ? `<p class="hint" style="grid-column:1/-1;">本机尚未检测到 <code>~/happy/config/happy.toml</code>；填写后点「保存并热更新」将自动生成。</p>`
    : "";

  container.innerHTML =
    notice +
    `<div class="happy-field">` +
    `<label for="happy-provider">默认 Provider</label>` +
    `<input class="input" id="happy-provider" type="text" value="${escapeAttr(config.provider || "")}" placeholder="openai / anthropic / deepseek" />` +
    `</div>` +
    `<div class="happy-field">` +
    `<label for="happy-model">默认 Model</label>` +
    `<input class="input" id="happy-model" type="text" value="${escapeAttr(config.model || "")}" placeholder="gpt-5.4 / claude-sonnet" />` +
    `</div>` +
    `<div class="happy-field">` +
    `<label for="happy-effort">推理强度 effort</label>` +
    `<select class="select" id="happy-effort">${buildSelectOptions(effortChoices, config.effort)}</select>` +
    `</div>` +
    `<div class="happy-field">` +
    `<label for="happy-permission">权限模式 permission_mode</label>` +
    `<select class="select" id="happy-permission">${buildSelectOptions(permChoices, config.permission_mode)}</select>` +
    `</div>` +
    `<div class="switch-list">` +
    `<div class="switch-row">` +
    `<div class="switch-copy"><strong>完成提示音 (completion_chime)</strong><span>任务完成时播放提示音</span></div>` +
    `<button class="switch" type="button" role="switch" aria-checked="${config.completion_chime ? "true" : "false"}" data-happy-setting="completion_chime"></button>` +
    `</div>` +
    `<div class="switch-row">` +
    `<div class="switch-copy"><strong>展示用量统计 (show_usage)</strong><span>在对话底部展示 Token 消耗</span></div>` +
    `<button class="switch" type="button" role="switch" aria-checked="${config.show_usage ? "true" : "false"}" data-happy-setting="show_usage"></button>` +
    `</div>` +
    mcpRows +
    `</div>`;

  container.querySelectorAll(".switch").forEach((sw) => {
    sw.addEventListener("click", () => {
      const next = sw.getAttribute("aria-checked") !== "true";
      sw.setAttribute("aria-checked", next ? "true" : "false");
    });
  });
}

export function collectHappyConfigPayload() {
  const container = document.getElementById("happy-config-body");
  if (!container) return null;
  const payload = {};
  const map = [
    ["provider", "#happy-provider"],
    ["model", "#happy-model"],
    ["effort", "#happy-effort"],
    ["permission_mode", "#happy-permission"]
  ];
  for (const [key, selector] of map) {
    const val = container.querySelector(selector)?.value?.trim();
    if (val) payload[key] = val;
  }

  container.querySelectorAll("[data-happy-setting]").forEach((btn) => {
    payload[btn.dataset.happySetting] = btn.getAttribute("aria-checked") === "true";
  });

  const mcpServers = {};
  let hasMcp = false;
  container.querySelectorAll("[data-happy-mcp]").forEach((btn) => {
    mcpServers[btn.dataset.happyMcp] = { enabled: btn.getAttribute("aria-checked") === "true" };
    hasMcp = true;
  });
  if (hasMcp) payload.mcpServers = mcpServers;

  return payload;
}

/* --------------------------------------------------------------------------
   Status Bar & Health / Privacy Modals
   -------------------------------------------------------------------------- */
function setSvc(id, tone, text) {
  const el = document.getElementById(id);
  if (!el) return;
  el.dataset.tone = tone;
  el.innerHTML = `<i></i>${escapeHtml(text)}`;
}

function setNavDot(tab, tone) {
  const dot = document.querySelector(`.nav-dot[data-dot="${tab}"]`);
  if (dot) dot.dataset.tone = tone;
}

export function applyHealthUi(health, agentSnapshot, lang = "zh") {
  if (!health) return;
  const en = lang === "en";
  const gem = health.geminiBridge || {};
  const muse = health.museGuard || {};
  const cospan = health.cospan || {};
  const proc = health.processes || {};
  const gb = health.gemBridge || {};

  if (gem.busy) {
    setSvc("svc-gemini", gem.online ? "busy" : "muted", en ? "Gemini Generating" : "Gemini 生成中");
    setNavDot("gemini", "busy");
  } else if (gem.extensionConnected) {
    setSvc("svc-gemini", "ok", en ? "Gemini Bridge Live" : "Gemini 桥已连扩展");
    setNavDot("gemini", "ok");
  } else if (proc.geminiDesktop) {
    setSvc("svc-gemini", gem.online ? "ok" : "muted", gem.online ? (en ? "Gemini Desktop Live" : "Gemini 桌面端在线") : (en ? "Gemini Bridge Offline" : "Gemini 桥离线"));
    setNavDot("gemini", "ok");
  } else if (!gem.online) {
    setSvc("svc-gemini", "muted", en ? "Gemini Bridge Offline" : "Gemini 桥离线");
    setNavDot("gemini", "off");
  } else {
    setSvc("svc-gemini", "warn", en ? "Gemini Waiting Ext" : "Gemini 待连扩展");
    setNavDot("gemini", "warn");
  }

  if (!muse.online) {
    setSvc("svc-muse", "muted", en ? "Muse Guard Offline" : "Muse 守卫离线");
  } else if (muse.blocked) {
    setSvc("svc-muse", "warn", en ? "Muse 95% Tripped" : "Muse 95% 熔断");
  } else {
    const pct = muse.remainingPercent ?? "?";
    setSvc("svc-muse", "ok", en ? `Muse ${pct}% Left` : `Muse 周余 ${pct}%`);
  }

  setNavDot("muse", proc.museDesktop ? "ok" : "off");
  if (muse.blocked) setNavDot("muse4ai", "warn");
  else if (proc.muse4ai || muse.online) setNavDot("muse4ai", "ok");
  else setNavDot("muse4ai", "off");

  const totalCount = Object.keys(cospan.engines || {}).length || 4;
  const readyCount = Object.values(cospan.engines || {}).filter(Boolean).length;
  if (cospan.available) {
    setSvc("svc-cospan", readyCount > 0 ? "ok" : "warn", `cospan ${readyCount}/${totalCount}`);
  } else {
    setSvc("svc-cospan", "warn", en ? "cospan Missing" : "cospan 未就绪");
  }

  if (proc.happy || proc.happyAgent) {
    setSvc("svc-happy", "ok", en ? "Happy Running" : "Happy 运行中");
    setNavDot("happy", "ok");
  } else {
    setSvc("svc-happy", "muted", en ? "Happy Idle" : "Happy 未运行");
    setNavDot("happy", "off");
  }

  if (gb.online) {
    setSvc("svc-gembridge", "ok", en ? "GemBridge Online" : "GemBridge 在线");
  } else if (gb.installed === false) {
    setSvc("svc-gembridge", "muted", en ? "GemBridge Optional" : "GemBridge 可选");
  } else {
    setSvc("svc-gembridge", "warn", en ? "GemBridge Offline" : "GemBridge 离线");
  }
  setNavDot("plugins", health.ok ? "ok" : "off");

  const agents = agentSnapshot?.activeAgents || [];
  if (agents.some((a) => a.state === "working" || a.state === "thinking")) {
    setNavDot("command", "busy");
  } else if (agents.some((a) => a.state === "blocked")) {
    setNavDot("command", "warn");
  } else {
    setNavDot("command", "ok");
  }
}

function renderUpdateBoxHtml(updateInfo, en = false) {
  if (!updateInfo) {
    return (
      `<div class="health-update-box">` +
      `<div class="health-update-head"><strong>${en ? "GitHub Updates" : "GitHub 仓库版本"}</strong>` +
      `<span class="pill pill-soft">${en ? "Not checked" : "未检查"}</span></div>` +
      `<p class="hint">${en ? 'Click "Check Updates" to query GitHub for new releases.' : "点击下方「检查更新」，自动对比 GitHub 仓库最新提交。"}</p>` +
      `</div>`
    );
  }
  const verTag = `v${escapeHtml(updateInfo.version || "0.1.0")}${updateInfo.localHash ? ` · ${escapeHtml(updateInfo.localHash)}` : ""}`;
  if (!updateInfo.supported) {
    return (
      `<div class="health-update-box">` +
      `<div class="health-update-head"><strong>${en ? "GitHub Updates" : "GitHub 仓库版本"}</strong>` +
      `<span class="pill pill-soft">${verTag}</span></div>` +
      `<p class="hint">${escapeHtml(updateInfo.reason || "")}</p>` +
      `</div>`
    );
  }
  if (!updateInfo.ok) {
    return (
      `<div class="health-update-box is-warn">` +
      `<div class="health-update-head"><strong>${en ? "GitHub Updates" : "GitHub 仓库版本"}</strong>` +
      `<span class="pill pill-soft">${verTag}</span></div>` +
      `<p class="hint">${escapeHtml(updateInfo.error || (en ? "Cannot reach GitHub" : "暂无法连接 GitHub"))}</p>` +
      `</div>`
    );
  }
  if (updateInfo.hasUpdate) {
    return (
      `<div class="health-update-box is-update">` +
      `<div class="health-update-head"><strong>${en ? "New Update Available" : "发现 GitHub 新版本"}</strong>` +
      `<span class="pill pill-ok">+${escapeHtml(updateInfo.behindCount)} ${en ? "commits" : "个新提交"}</span></div>` +
      `<p class="health-update-meta">${verTag} → <code>${escapeHtml(updateInfo.remoteHash || "")}</code>${updateInfo.latestSubject ? ` · ${escapeHtml(updateInfo.latestSubject)}` : ""}</p>` +
      (updateInfo.dirty
        ? `<p class="hint">${en ? "Local uncommitted edits detected — stash/commit before pulling." : "⚠️ 检测到本地有未提交改动，安全拉取前请先 git stash 或提交。"}</p>`
        : `<p class="hint">${en ? 'Click "Pull Update" for a safe fast-forward update.' : "工作区干净，可点击「一键拉取更新」安全快进升级。"}</p>`) +
      `</div>`
    );
  }
  return (
    `<div class="health-update-box is-ok">` +
    `<div class="health-update-head"><strong>${en ? "GitHub Updates" : "GitHub 仓库版本"}</strong>` +
    `<span class="pill pill-ok">${en ? "Up to date" : "已是最新版"} · ${verTag}</span></div>` +
    (updateInfo.latestSubject
      ? `<p class="hint">${en ? "Latest:" : "当前提交："}${escapeHtml(updateInfo.latestSubject)}</p>`
      : "") +
    `</div>`
  );
}

function renderRepairResultHtml(repairResult, en = false) {
  if (!repairResult) return "";
  const iconMap = { repaired: "🛠️", ok: "✅", warn: "⚠️", error: "❌", info: "ℹ️" };
  const rows = (repairResult.actions || [])
    .map(
      (item) =>
        `<div class="health-step is-${escapeAttr(item.status || "info")}">` +
        `<span class="health-step-icon">${iconMap[item.status] || "•"}</span>` +
        `<div class="health-step-body"><strong>${escapeHtml(item.name || item.id || "")}</strong>` +
        `<span>${escapeHtml(item.detail || "")}</span></div></div>`
    )
    .join("");
  return (
    `<div class="health-repair-box">` +
    `<div class="health-repair-summary">${escapeHtml(repairResult.summary || (en ? "Auto-repair finished" : "自动修复完成"))}</div>` +
    (rows ? `<div class="health-repair-list">${rows}</div>` : "") +
    `</div>`
  );
}

function renderApplyResultHtml(applyResult) {
  if (!applyResult) return "";
  const cls = applyResult.ok ? "is-ok" : "is-warn";
  const extra = [];
  if (applyResult.ok && applyResult.updated) {
    if (applyResult.shellRebuildRecommended) {
      extra.push("本次包含桌面壳更新，建议重启运行 scripts/start-agenthub.ps1 重新编译壳子。");
    } else if (applyResult.restartRecommended) {
      extra.push("本次包含后台服务更新，建议重启桌面端生效。");
    } else {
      extra.push("本次为前端/文档更新，按 Ctrl+R 刷新页面即可生效。");
    }
  }
  return (
    `<div class="health-update-box ${cls}">` +
    `<div class="health-update-head"><strong>${applyResult.ok ? "✅ 更新结果" : "⚠️ 更新提示"}</strong></div>` +
    `<p class="hint">${escapeHtml(applyResult.ok ? applyResult.output : applyResult.error || "更新失败")}</p>` +
    (extra.length ? `<p class="hint">${escapeHtml(extra.join(" "))}</p>` : "") +
    `</div>`
  );
}

export function showHealthModal(health, options = {}) {
  const {
    lang = "zh",
    updateInfo = null,
    repairResult = null,
    applyResult = null,
    onRepair = null,
    onCheckUpdate = null,
    onApplyUpdate = null,
  } = options;
  const en = lang === "en";
  const gem = health?.geminiBridge || {};
  const muse = health?.museGuard || {};
  const cospan = health?.cospan || {};
  const proc = health?.processes || {};
  const gb = health?.gemBridge || {};
  const engines = Object.entries(cospan.engines || {})
    .map(([k, ok]) => `${k}:${ok ? "✓" : "✗"}`)
    .join("  ");

  const gbText = gb.online
    ? (en ? "127.0.0.1:8787 Online" : "127.0.0.1:8787 在线")
    : gb.installed === false
      ? (en ? "Not installed (Optional)" : "未安装（可选组件）")
      : (en ? "Installed · Offline (Click Auto-Repair)" : "已安装 · 离线（可一键修复）");

  const actions = [];

  if (typeof onRepair === "function") {
    actions.push({
      label: en ? "Auto-Repair" : "一键自动修复",
      className: "btn btn-primary",
      onClick: async ({ modal }) => {
        const btns = modal.querySelectorAll(".modal-actions button");
        btns.forEach((b) => { b.disabled = true; });
        try {
          const res = await onRepair();
          showHealthModal(res?.health || health, {
            ...options,
            repairResult: res,
          });
        } catch (err) {
          showToast(`${en ? "Auto-repair failed: " : "自动修复失败："}${err.message}`, "error");
          btns.forEach((b) => { b.disabled = false; });
        }
      },
    });
  }

  if (typeof onCheckUpdate === "function") {
    actions.push({
      label: en ? "Check Updates" : "检查更新",
      className: "btn btn-ghost",
      onClick: async ({ modal }) => {
        const btns = modal.querySelectorAll(".modal-actions button");
        btns.forEach((b) => { b.disabled = true; });
        try {
          const nextUpdate = await onCheckUpdate();
          showHealthModal(health, {
            ...options,
            updateInfo: nextUpdate,
            applyResult: null,
          });
        } catch (err) {
          showToast(`${en ? "Update check failed: " : "检查更新失败："}${err.message}`, "error");
          btns.forEach((b) => { b.disabled = false; });
        }
      },
    });
  }

  if (typeof onApplyUpdate === "function" && updateInfo?.hasUpdate) {
    actions.push({
      label: en ? "Pull Update" : "一键拉取更新",
      className: "btn btn-primary",
      onClick: async ({ modal }) => {
        const btns = modal.querySelectorAll(".modal-actions button");
        btns.forEach((b) => { b.disabled = true; });
        try {
          const res = await onApplyUpdate();
          const refreshedUpdate = res?.ok && typeof onCheckUpdate === "function"
            ? await onCheckUpdate()
            : updateInfo;
          showHealthModal(health, {
            ...options,
            updateInfo: refreshedUpdate,
            applyResult: res,
          });
        } catch (err) {
          showToast(`${en ? "Update failed: " : "拉取更新失败："}${err.message}`, "error");
          btns.forEach((b) => { b.disabled = false; });
        }
      },
    });
  }

  actions.push({
    label: en ? "Done" : "完成",
    className: "btn btn-ghost",
    onClick: closeModal,
  });

  openModal({
    title: en ? "System Health & Updates" : "系统体检与更新",
    bodyHtml:
      `<dl class="kv">` +
      `<dt>${en ? "Hub Port" : "Hub 端口"}</dt><dd>127.0.0.1:${escapeHtml(health?.hubPort ?? 47880)} · ${en ? "Online" : "在线"}</dd>` +
      `<dt>${en ? "Gemini Bridge" : "Gemini 桥"}</dt><dd>${gem.online ? (gem.extensionConnected ? (en ? "Online · Extension Live" : "在线 · Chrome 扩展已握手") : (en ? "Online · Waiting Chrome Extension" : "在线 · 等待 Chrome 扩展")) : (en ? "Offline" : "离线")}</dd>` +
      `<dt>${en ? "Muse Guard" : "Muse 守卫"}</dt><dd>${muse.online ? (muse.blocked ? (en ? "Online · 95% Tripped" : "在线 · 已触发 95% 熔断") : (en ? `Online · ${muse.remainingPercent ?? "?"}% Left` : `在线 · 剩余 ${muse.remainingPercent ?? "?"}%`)) : (en ? "Offline" : "离线")}</dd>` +
      `<dt>cospan</dt><dd>${cospan.available ? engines : (en ? "Unavailable" : "不可用")}</dd>` +
      `<dt>GemBridge</dt><dd>${escapeHtml(gbText)}</dd>` +
      `<dt>${en ? "Desktop Apps" : "桌面宿主"}</dt><dd>Happy:${proc.happy ? (en ? "Running" : "运行中") : (en ? "Idle" : "未运行")} · Muse4AI:${proc.muse4ai ? (en ? "Running" : "运行中") : (en ? "Idle" : "未运行")}</dd>` +
      `</dl>` +
      renderRepairResultHtml(repairResult, en) +
      renderUpdateBoxHtml(updateInfo, en) +
      renderApplyResultHtml(applyResult) +
      `<p class="hint">${en ? "Checked at: " : "检查时间："}${escapeHtml(health?.timestamp || "")}</p>`,
    actions,
  });
}

export function showPrivacyModal(result) {
  const ok = Boolean(result?.ok);
  openModal({
    title: ok ? "隐私扫描通过" : "隐私扫描发现需复核项",
    bodyHtml:
      `<p>${ok ? "未检测到硬编码个人目录、密钥或遗留备份日志。" : "请先核对以下输出再推送公开仓库："}</p>` +
      `<pre class="drawer-json" style="max-height:260px;">${escapeHtml(result?.output || result?.error || "")}</pre>`,
    actions: [{ label: "关闭", className: "btn btn-primary", onClick: closeModal }]
  });
}

/* --------------------------------------------------------------------------
   Desktop Shell Bridge (WebView2 / Electron)
   -------------------------------------------------------------------------- */
export function getShellHost() {
  if (window.agenthubShell?.postMessage) return "electron";
  if (window.chrome?.webview?.postMessage) return "webview2";
  return "browser";
}

function postShellMessage(payload) {
  try {
    if (window.agenthubShell?.postMessage) {
      window.agenthubShell.postMessage(payload);
      return true;
    }
    if (window.chrome?.webview?.postMessage) {
      window.chrome.webview.postMessage(payload);
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

export function isShellMode() {
  const params = new URLSearchParams(window.location.search);
  return getShellHost() !== "browser" || params.get("shell") === "1";
}

export function getViewportRect(tab) {
  const vp = document.getElementById(`dock-viewport-${tab}`);
  if (!vp) {
    return { x: 0, y: 0, w: 0, h: 0, dpr: window.devicePixelRatio || 1 };
  }
  const rect = vp.getBoundingClientRect();
  return {
    x: Math.round(rect.left),
    y: Math.round(rect.top),
    w: Math.max(0, Math.round(rect.width)),
    h: Math.max(0, Math.round(rect.height)),
    dpr: window.devicePixelRatio || 1
  };
}

export function createShellBridge({ onDockStatus }) {
  function post(payload) {
    return postShellMessage(payload);
  }

  function handleMessage(raw) {
    let data = raw;
    if (typeof data === "string") {
      try {
        data = JSON.parse(data);
      } catch {
        return;
      }
    }
    if (data?.type === "dockStatus") {
      onDockStatus?.(data);
    }
  }

  window.agenthubShell?.onMessage?.(handleMessage);
  window.chrome?.webview?.addEventListener?.("message", (event) => handleMessage(event?.data));

  return {
    host: getShellHost(),
    platform:
      window.agenthubShell?.platform ||
      (navigator.platform?.toLowerCase().includes("mac") ? "darwin" : "win32"),
    post,
    switchTab(tab) {
      return post({ type: "switchTab", tab, viewport: getViewportRect(tab) });
    },
    updateViewport(tab) {
      const viewport = getViewportRect(tab);
      if (viewport.w <= 0 || viewport.h <= 0) return false;
      return post({ type: "updateViewport", viewport });
    },
    launchApp(target) {
      return post({ type: "launchApp", target, viewport: getViewportRect(target) });
    },
    launchAll() {
      return post({ type: "launchAll" });
    },
    reattach(tab) {
      return post({ type: "reattach", tab, viewport: getViewportRect(tab) });
    },
    undockCurrent() {
      return post({ type: "undockCurrent" });
    },
    openExternal(url) {
      if (!url) return;
      if (post({ type: "openExternal", url })) return;
      window.open(url, "_blank", "noopener,noreferrer");
    },
    setTheme(theme) {
      return post({ type: "setTheme", theme });
    },
    setLang(lang) {
      return post({ type: "setLang", lang });
    },
    browserAction(tab, action, extra = {}) {
      return post({ type: "browserAction", tab, action, ...extra });
    }
  };
}
