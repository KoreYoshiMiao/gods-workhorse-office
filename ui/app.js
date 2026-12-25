/**
 * app.js — AgentHub Mesh 前端主控制器（纯原生 ES Module）
 */

import {
  ENGINES,
  STATE_LABELS,
  engineDisplay,
  engineIdFromAlias,
  getEngine,
  renderAvatar,
  setAvatarState
} from "./avatars.js";
import { escapeAttr, escapeHtml, renderMarkdown } from "./markdown.js";
import {
  appendConsole,
  applyHealthUi,
  closeModal,
  collectHappyConfigPayload,
  copyText,
  createApiClient,
  createShellBridge,
  getShellHost,
  isShellMode,
  openImagePreview,
  openModal,
  renderHappyConfig,
  renderPluginCards,
  showHealthModal,
  showPrivacyModal,
  showToast
} from "./panels.js";

const TABS = {
  command: { eyebrow: "按 @ 精准路由 · 零广播消耗", title: "总指挥室", dock: false },
  happy: { eyebrow: "原生窗口贴合 · 本机编码助手", title: "Happy", dock: true },
  muse: { eyebrow: "官方 Meta Muse · 原生窗口贴合", title: "Muse 桌面端", dock: true },
  muse4ai: { eyebrow: "原生窗口贴合 · 95% 额度守卫", title: "Muse4AI", dock: true },
  gemini: { eyebrow: "原生窗口贴合 · 任务模式与自动落盘", title: "Gemini 桌面端", dock: true },
  plugins: { eyebrow: "本地桥接、补丁与热配置中心", title: "插件与部署库", dock: false }
};

const THEME_STORAGE_KEY = "agenthub-theme-mode";
const LANG_STORAGE_KEY = "agenthub-ui-lang";
const RAIL_STORAGE_KEY = "agenthub-rail-mode";
const DISPATCH_MODE_STORAGE_KEY = "agenthub-dispatch-mode";
const themeMedia = window.matchMedia?.("(prefers-color-scheme: dark)") || null;

const UI_I18N = {
  zh: {
    pageTitle: "上帝的牛马办公室 — AgentHub Mesh",
    brandName: "上帝的牛马办公室",
    brandSub: "AgentHub Mesh",
    brandMini: "牛马办",
    launchAll: "一键全启动",
    launchAllToast: "正在后台静默拉起 Happy / Muse / Muse4AI / Gemini（无多余任务栏窗口）…",
    tabs: {
      command: { label: "总指挥室", short: "指挥", title: "总指挥室", eyebrow: "按 @ 精准路由 · 零广播消耗" },
      happy: { label: "Happy", short: "Happy", title: "Happy", eyebrow: "原生窗口贴合 · 本机编码助手" },
      muse: { label: "Muse 桌面端", short: "Meta", title: "Muse 桌面端", eyebrow: "官方 Meta Muse · 原生窗口贴合" },
      muse4ai: { label: "Muse4AI", short: "Muse", title: "Muse4AI", eyebrow: "原生窗口贴合 · 95% 额度守卫" },
      gemini: { label: "Gemini 桌面端", short: "Gemini", title: "Gemini 桌面端", eyebrow: "原生窗口贴合 · 任务模式与自动落盘" },
      plugins: { label: "插件与部署库", short: "插件", title: "插件与部署库", eyebrow: "本地桥接、补丁与热配置中心" }
    },
    railPinned: "常驻侧栏",
    railPinnedShort: "常驻",
    railAuto: "自动隐藏",
    railAutoShort: "自动",
    healthBtn: "系统体检",
    healthShort: "体检",
    privacyBtn: "隐私扫描",
    privacyShort: "扫描",
    themeLight: "浅色",
    themePaper: "纸墨",
    themeSystem: "系统",
    themeDark: "深色",
    newRoom: "新建房间",
    roomsHead: "协作房间",
    cwdLabel: "工作区目录",
    membersHead: "房间引擎",
    composerPlaceholder: "输入指令，用 @ 精准唤醒指定引擎…",
    sendLabel: "发送",
    composerHint: "Enter 发送 · Shift+Enter 换行 · @ 选择引擎",
    pluginsTitle: "插件与部署库",
    pluginsDesc: "管理本地桥接、额度守卫、中文补丁与 Happy 热配置。",
    refreshPlugins: "刷新状态",
    toggleConsole: "命令输出",
    saveHappy: "保存并热更新",
    dockLaunch: "启动 / 贴合",
    dockReattach: "重新贴合",
    dockReattachReload: "刷新页面",
    dockReattachHome: "回到主窗口",
    dockUndock: "独立窗口",
    dockPatch: "重打汉化",
    dockSubtitles: {
      happy: { legacy: "本机编码助手", electron: "内置模块 · 本机编码助手" },
      muse: { legacy: "官方 Meta Muse · 原生窗口贴合", electron: "官方 Meta Muse · 桌面端贴合" },
      muse4ai: { legacy: "95% 额度守卫", electron: "内置模块 · 95% 额度守卫" },
      gemini: { legacy: "原生窗口贴合 · 任务模式与自动落盘（可设 AGENTHUB_GEMINI_MODE=chrome 回退）", electron: "内置浏览器 · 网页直连桥接" }
    },
    dockBuiltIn: {
      running: "内置运行中",
      loading: "加载中…",
      detached: "独立窗口",
      runningDesc: "内置模块已占满主内容区，需要重载时点击「刷新页面」。",
      loadingDesc: "正在启动内置模块，加载完成后自动铺满主内容区。",
      detachedDesc: "已弹出独立窗口，点击「回到主窗口」即可嵌回主内容区。"
    },
    langToggle: "EN"
  },
  en: {
    pageTitle: "God's Workhorse Office — AgentHub Mesh",
    brandName: "God's Workhorse Office",
    brandSub: "AgentHub Mesh",
    brandMini: "Office",
    launchAll: "Launch All",
    launchAllToast: "Silently warming Happy / Muse / Muse4AI / Gemini without extra taskbar popups…",
    tabs: {
      command: { label: "Command Room", short: "Room", title: "Command Room", eyebrow: "Strict @mention routing · zero broadcast waste" },
      happy: { label: "Happy", short: "Happy", title: "Happy Desktop", eyebrow: "Native docked window · local coding harness" },
      muse: { label: "Muse Desktop", short: "Meta", title: "Muse Desktop", eyebrow: "Official Meta Muse · native docked window" },
      muse4ai: { label: "Muse4AI", short: "Muse", title: "Muse4AI", eyebrow: "Native docked window · 95% weekly quota guard" },
      gemini: { label: "Gemini Desktop", short: "Gemini", title: "Gemini Desktop", eyebrow: "Native docked window · task mode & auto-save" },
      plugins: { label: "Plugins & Deploy", short: "Hub", title: "Plugins & Deploy Hub", eyebrow: "Bridges, guards, patches & live config" }
    },
    railPinned: "Pinned Rail",
    railPinnedShort: "Pinned",
    railAuto: "Auto-Hide",
    railAutoShort: "Auto",
    healthBtn: "Health Check",
    healthShort: "Check",
    privacyBtn: "Privacy Scan",
    privacyShort: "Scan",
    themeLight: "Light",
    themePaper: "Paper",
    themeSystem: "Auto",
    themeDark: "Dark",
    newRoom: "New Room",
    roomsHead: "Rooms",
    cwdLabel: "Workspace (cwd)",
    membersHead: "Room Engines",
    composerPlaceholder: "Type a message and @mention an engine…",
    sendLabel: "Send",
    composerHint: "Enter to send · Shift+Enter newline · @ to pick engine",
    pluginsTitle: "Plugins & Deploy Hub",
    pluginsDesc: "Detect, start/stop local bridges, apply patches, and hot-edit Happy config.",
    refreshPlugins: "Refresh",
    toggleConsole: "Console",
    saveHappy: "Save & Hot Reload",
    dockLaunch: "Launch / Dock",
    dockReattach: "Re-attach",
    dockReattachReload: "Reload Page",
    dockReattachHome: "Back to Main Window",
    dockUndock: "Pop Out",
    dockPatch: "Apply ZH Patch",
    dockSubtitles: {
      happy: { legacy: "Local coding harness", electron: "Built-in Module · Local Coding Harness" },
      muse: { legacy: "Official Meta Muse · native docked window", electron: "Official Meta Muse · Desktop Dock" },
      muse4ai: { legacy: "95% quota guard", electron: "Built-in Module · 95% Quota Guard" },
      gemini: {
        legacy: "Native docked window · task mode & auto-save (AGENTHUB_GEMINI_MODE=chrome to roll back)",
        electron: "Built-in Browser · Direct Web Bridge"
      }
    },
    dockBuiltIn: {
      running: "Built-in running",
      loading: "Loading…",
      detached: "Popped Out",
      runningDesc: "The built-in module fills the content area; use Reload Page to refresh it.",
      loadingDesc: "Starting the built-in module; it fills the content area once loaded.",
      detachedDesc: "Open in its own window. Back to Main Window docks it into the content area again."
    },
    langToggle: "中"
  }
};

const MENTION_MATCH_RE =
  /[@＠](codex|claude-code|claude|cc|克劳德|dsh|deepseek|大肥鱼|agy|antigravity|anti-gravity|反重力|gemini_web|网页gemini|哈基米|gemini|muse-ops|muse|小缪)(?![A-Za-z0-9_-])/gi;

const api = createApiClient();

const state = {
  activeTab: "command",
  rooms: [],
  activeRoomId: null,
  messages: [],
  optimistic: [],
  replyTo: null,
  agentSnapshot: {
    type: "agent_state",
    commander: "agy",
    activeAgents: ENGINES.map((e) => ({ id: e.id, state: "idle", taskSummary: "" })),
    timestamp: new Date().toISOString()
  },
  healthSnapshot: null,
  updateInfo: null,
  updateToastShown: false,
  pluginUpdates: null,
  unreadRooms: new Set(),
  plugins: [],
  happyConfig: null,
  mentionMenu: {
    open: false,
    start: 0,
    end: 0,
    items: [],
    selected: 0
  }
};

let shell = null;
let eventSource = null;
let resizeRaf = 0;
let currentThemeMode = "light";
let currentLang = "zh";
let currentRailMode = "auto";
let currentDispatchMode = "act";

function readSavedDispatchMode() {
  try {
    const saved = localStorage.getItem(DISPATCH_MODE_STORAGE_KEY);
    if (saved === "act" || saved === "plan" || saved === "chat") return saved;
  } catch {
    // ignore storage restrictions
  }
  return "act";
}

function applyDispatchMode(mode, persist = true) {
  const next = mode === "plan" || mode === "chat" ? mode : "act";
  currentDispatchMode = next;
  if (persist) {
    try {
      localStorage.setItem(DISPATCH_MODE_STORAGE_KEY, next);
    } catch {
      // ignore storage restrictions
    }
  }
  document.querySelectorAll("#dispatch-mode-switch .mode-btn").forEach((btn) => {
    btn.classList.toggle("is-active", btn.dataset.dispatchMode === next);
  });
}
let railCollapseTimer = 0;

function readSavedRailMode() {
  try {
    const saved = localStorage.getItem(RAIL_STORAGE_KEY);
    if (saved === "auto" || saved === "pinned") return saved;
  } catch {
    // ignore
  }
  return "auto";
}

function syncRailViewportTransition() {
  if (!TABS[state.activeTab]?.dock) return;
  const started = performance.now();
  const step = () => {
    shell?.updateViewport(state.activeTab);
    if (performance.now() - started < 220) {
      requestAnimationFrame(step);
    }
  };
  requestAnimationFrame(step);
}

function updateRailPinButton() {
  const btn = document.getElementById("btn-rail-pin");
  if (!btn) return;
  const dict = UI_I18N[currentLang];
  const pinned = currentRailMode === "pinned";
  btn.classList.toggle("is-pinned", pinned);
  btn.setAttribute("aria-pressed", pinned ? "true" : "false");
  const label = btn.querySelector(".rail-action-label");
  const short = btn.querySelector(".rail-action-short");
  if (label) label.textContent = pinned ? dict.railPinned : dict.railAuto;
  if (short) short.textContent = pinned ? dict.railPinnedShort : dict.railAutoShort;
  btn.title = pinned
    ? (currentLang === "en" ? "Sidebar pinned (click for Auto-Hide)" : "侧边栏常驻中（点击切为自动隐藏）")
    : (currentLang === "en" ? "Sidebar Auto-Hide (click to Pin)" : "侧边栏自动隐藏中（点击固定常驻）");
}

function applyRailMode(mode, persist = true) {
  currentRailMode = mode === "pinned" ? "pinned" : "auto";
  if (persist) {
    try {
      localStorage.setItem(RAIL_STORAGE_KEY, currentRailMode);
    } catch {
      // ignore
    }
  }
  document.body.classList.toggle("rail-auto", currentRailMode === "auto");
  if (currentRailMode === "pinned") {
    document.body.classList.remove("rail-expanded");
  }
  updateRailPinButton();
  syncRailViewportTransition();
}

function readSavedLang() {
  try {
    const saved = localStorage.getItem(LANG_STORAGE_KEY);
    if (saved === "en" || saved === "zh") return saved;
  } catch {
    // ignore
  }
  return "zh";
}

function applyLang(lang, persist = true) {
  currentLang = lang === "en" ? "en" : "zh";
  if (persist) {
    try {
      localStorage.setItem(LANG_STORAGE_KEY, currentLang);
    } catch {
      // ignore
    }
  }
  document.documentElement.lang = currentLang === "en" ? "en" : "zh-CN";
  const dict = UI_I18N[currentLang];
  document.title = dict.pageTitle;
  shell?.setLang(currentLang);

  const brandName = document.getElementById("brand-name");
  if (brandName) brandName.textContent = dict.brandName;
  const brandSub = document.querySelector(".brand-sub");
  if (brandSub) brandSub.textContent = dict.brandSub;
  const brandMini = document.getElementById("brand-mini");
  if (brandMini) brandMini.textContent = dict.brandMini;

  for (const [tabKey, meta] of Object.entries(dict.tabs)) {
    const lbl = document.querySelector(`#rail-nav .nav-tab[data-tab="${tabKey}"] .nav-label`);
    if (lbl) lbl.textContent = meta.label;
    const sht = document.querySelector(`#rail-nav .nav-tab[data-tab="${tabKey}"] .nav-short`);
    if (sht) sht.textContent = meta.short;
    TABS[tabKey].title = meta.title;
    TABS[tabKey].eyebrow = dockEyebrow(tabKey, meta.eyebrow);
  }

  const activeMeta = TABS[state.activeTab];
  const titleEl = document.getElementById("view-title");
  const eyeEl = document.getElementById("view-eyebrow");
  if (titleEl && activeMeta) titleEl.textContent = activeMeta.title;
  if (eyeEl && activeMeta) eyeEl.textContent = activeMeta.eyebrow;

  const setSpan = (sel, val) => {
    const el = document.querySelector(sel);
    if (el) el.textContent = val;
  };
  setSpan("#btn-health .rail-action-label", dict.healthBtn);
  setSpan("#btn-health .rail-action-short", dict.healthShort);
  setSpan("#btn-privacy .rail-action-label", dict.privacyBtn);
  setSpan("#btn-privacy .rail-action-short", dict.privacyShort);
  updateRailPinButton();
  setSpan('#theme-switch [data-theme-mode="light"] span', dict.themeLight);
  setSpan('#theme-switch [data-theme-mode="paper"] span', dict.themePaper);
  setSpan('#theme-switch [data-theme-mode="system"] span', dict.themeSystem);
  setSpan('#theme-switch [data-theme-mode="dark"] span', dict.themeDark);
  setSpan(".room-list-head span:first-child", dict.roomsHead);
  setSpan('label[for="room-cwd"]', dict.cwdLabel);
  setSpan(".block-title span:first-child", dict.membersHead);
  setSpan("#btn-send-label", dict.sendLabel);
  setSpan(".plugins-head h2", dict.pluginsTitle);
  setSpan(".plugins-head p", dict.pluginsDesc);
  setSpan("#btn-refresh-plugins", dict.refreshPlugins);
  setSpan("#btn-toggle-console", dict.toggleConsole);
  setSpan("#btn-save-happy", dict.saveHappy);
  setSpan("#btn-launch-all span", dict.launchAll);
  setSpan("#btn-lang", dict.langToggle);

  const newRoomBtn = document.getElementById("btn-new-room");
  if (newRoomBtn) {
    const svg = newRoomBtn.querySelector("svg")?.outerHTML || "";
    newRoomBtn.innerHTML = `${svg}${dict.newRoom}`;
  }
  const input = document.getElementById("composer-input");
  if (input) input.placeholder = dict.composerPlaceholder;

  for (const [tabKey, copy] of Object.entries(dict.dockSubtitles || {})) {
    const legacy = document.querySelector(`[data-dock-sub-legacy="${tabKey}"]`);
    if (legacy) legacy.textContent = copy.legacy;
    const electron = document.querySelector(`[data-dock-sub-electron="${tabKey}"]`);
    if (electron) electron.textContent = copy.electron;
  }
  updateDockActionLabels();

  const sseEl = document.getElementById("sse-indicator");
  const sseText = document.getElementById("sse-text");
  if (sseEl && sseText) {
    const s = sseEl.dataset.state;
    sseText.textContent =
      s === "open"
        ? (currentLang === "en" ? "Live" : "实时已连接")
        : s === "down"
          ? (currentLang === "en" ? "Reconnecting" : "重连中")
          : (currentLang === "en" ? "Connecting" : "连接中");
  }

  renderStatusMascots();
  updateCommanderBadge();
  renderRoomList();
  renderRoomDetails();
  renderTimeline();
  if (state.healthSnapshot) applyHealthUi(state.healthSnapshot, state.agentSnapshot, currentLang);
  updateComposerHint();
}

function readSavedThemeMode() {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === "light" || saved === "paper" || saved === "dark" || saved === "system") return saved;
  } catch {
    // ignore storage restrictions
  }
  return "light";
}

function resolveTheme(mode) {
  if (mode === "dark") return "dark";
  if (mode === "paper") return "paper";
  if (mode === "light") return "light";
  return themeMedia?.matches ? "dark" : "light";
}

function applyTheme(mode, persist = true) {
  const nextMode = mode === "dark" || mode === "paper" || mode === "system" ? mode : "light";
  currentThemeMode = nextMode;
  if (persist) {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, nextMode);
    } catch {
      // ignore
    }
  }
  const resolved = resolveTheme(nextMode);
  const hostTheme = resolved === "dark" ? "dark" : "light";
  document.documentElement.dataset.theme = resolved;
  document.documentElement.dataset.themeMode = nextMode;
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute("content", resolved === "dark" ? "#111422" : resolved === "paper" ? "#F7F6F0" : "#F7F8FC");
  }
  document.querySelectorAll("#theme-switch .theme-btn").forEach((btn) => {
    btn.classList.toggle("is-active", btn.dataset.themeMode === nextMode);
  });
  shell?.setTheme(hostTheme);
  fetch("/api/theme", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ theme: hostTheme })
  }).catch(() => {});
}

function activeRoom() {
  return state.rooms.find((r) => r.id === state.activeRoomId) || null;
}

function liveStateOf(engineId) {
  const found = state.agentSnapshot?.activeAgents?.find((a) => a.id === engineId);
  return found?.state || "idle";
}

function parseMentionsLocal(text) {
  const ids = [];
  const seen = new Set();
  MENTION_MATCH_RE.lastIndex = 0;
  let m;
  while ((m = MENTION_MATCH_RE.exec(String(text || ""))) !== null) {
    const raw = m[1];
    const id =
      engineIdFromAlias(raw) ||
      getEngine(raw)?.id ||
      (raw.toLowerCase() === "anti-gravity" ? "agy" : null);
    if (id && !seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}

function formatClockTime(iso) {
  const date = iso ? new Date(iso) : new Date();
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString("zh-CN", {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  });
}

/* --------------------------------------------------------------------------
   Tab switching & WebView2 Shell Sync
   -------------------------------------------------------------------------- */
function switchTab(tab) {
  if (!TABS[tab]) return;
  state.activeTab = tab;

  document.querySelectorAll("#rail-nav .nav-tab").forEach((btn) => {
    btn.classList.toggle("is-active", btn.dataset.tab === tab);
  });

  document.querySelectorAll(".stage .view").forEach((view) => {
    const active = view.dataset.view === tab;
    view.hidden = !active;
    view.classList.toggle("is-active", active);
  });

  const meta = TABS[tab];
  const eyebrow = document.getElementById("view-eyebrow");
  const title = document.getElementById("view-title");
  if (eyebrow) eyebrow.textContent = meta.eyebrow;
  if (title) title.textContent = meta.title;

  if (tab === "plugins") {
    void refreshPlugins();
    if (!state.happyConfig) void refreshHappyConfig();
  }

  shell?.switchTab(tab);
  if (meta.dock) {
    requestAnimationFrame(() => shell?.updateViewport(tab));
  }
}

function scheduleViewportSync() {
  if (!TABS[state.activeTab]?.dock) return;
  if (resizeRaf) cancelAnimationFrame(resizeRaf);
  resizeRaf = requestAnimationFrame(() => {
    resizeRaf = 0;
    shell?.updateViewport(state.activeTab);
  });
}

/* --------------------------------------------------------------------------
   Electron integrated shell vs. Windows light shell (WebView2)
   --------------------------------------------------------------------------
   The Electron shell runs Happy / Muse4AI as built-in modules and Gemini as a
   built-in browser. It therefore keeps none of the light shell's "launch and
   dock an external window" wording or controls; `shell-win/` is untouched. */
const ELECTRON_EYEBROWS = {
  zh: {
    happy: "内置模块 · 本机编码助手",
    muse: "官方 Meta Muse · 桌面端贴合",
    muse4ai: "内置模块 · 95% 额度守卫",
    gemini: "内置浏览器 · 网页直连桥接"
  },
  en: {
    happy: "Built-in Module · Local Coding Harness",
    muse: "Official Meta Muse · Desktop Dock",
    muse4ai: "Built-in Module · 95% Quota Guard",
    gemini: "Built-in Browser · Direct Web Bridge"
  }
};

/** Latest dockStatus per tab, so labels can follow whether a tab is popped out. */
const dockStates = new Map();

function isElectronHost() {
  return document.body.classList.contains("host-electron");
}

/** The tab subtitle: the Electron shell names its built-in module instead. */
function dockEyebrow(tab, fallback) {
  if (!isElectronHost()) return fallback;
  return ELECTRON_EYEBROWS[currentLang]?.[tab] || fallback;
}

/** "刷新页面" while docked, "回到主窗口" once popped out; light shell unchanged. */
function dockReattachLabel(tab) {
  const dict = UI_I18N[currentLang];
  if (!isElectronHost()) return dict.dockReattach;
  return dockStates.get(tab)?.detached ? dict.dockReattachHome : dict.dockReattachReload;
}

function updateDockActionLabels() {
  const dict = UI_I18N[currentLang];
  document.querySelectorAll(".dock-actions [data-dock-action]").forEach((btn) => {
    const action = btn.dataset.dockAction;
    if (action === "launch") btn.textContent = dict.dockLaunch;
    else if (action === "reattach") btn.textContent = dockReattachLabel(btn.dataset.dock);
    else if (action === "undock") btn.textContent = dict.dockUndock;
    else if (action === "patch") btn.textContent = dict.dockPatch;
  });
}

function handleDockStatus(status) {
  const badge = document.getElementById(`dock-status-${status.tab}`);
  const desc = document.getElementById(`dock-desc-${status.tab}`);
  dockStates.set(status.tab, status);
  updateDockActionLabels();
  if (!badge) return;
  const msg = String(status.message || "");
  const en = currentLang === "en";
  badge.title = msg;

  // Built-in modules have no window to attach: say what the tab is doing in
  // this shell's own terms instead of "已贴合 / 待贴合 / 正在检测本机窗口".
  if (isElectronHost()) {
    const copy = UI_I18N[currentLang].dockBuiltIn;
    if (status.detached) {
      badge.dataset.tone = "muted";
      badge.textContent = copy.detached;
      if (desc) desc.textContent = copy.detachedDesc;
    } else if (status.docked) {
      badge.dataset.tone = "ok";
      badge.textContent = copy.running;
      if (desc) desc.textContent = copy.runningDesc;
    } else if (/modal/i.test(msg)) {
      // A modal hides every embedded view for a moment; keep the last real
      // state instead of flashing "加载中…".
      return;
    } else {
      badge.dataset.tone = "busy";
      badge.textContent = copy.loading;
      if (desc) desc.textContent = copy.loadingDesc;
    }
    return;
  }

  if (status.docked) {
    badge.dataset.tone = "ok";
    badge.textContent = en ? "Docked" : "已贴合";
    if (desc) desc.textContent = en ? "Native window docked in viewport." : "原生窗口已贴合就绪。";
  } else if (status.hwndFound) {
    badge.dataset.tone = "warn";
    badge.textContent = /Detached/i.test(msg) ? (en ? "Popped Out" : "独立窗口") : (en ? "Ready" : "待贴合");
    if (desc) {
      desc.textContent = en
        ? "Window is popped out. Click Re-attach to embed it back."
        : "窗口已弹出为独立窗口，点击「重新贴合」即可嵌回工作台。";
    }
  } else if (/not found|failed|could not/i.test(msg)) {
    badge.dataset.tone = "warn";
    badge.textContent = en ? "Missing" : "未安装";
    if (desc) desc.textContent = en ? `App not found: ${msg}` : `未在本机找到对应程序：${msg}`;
  } else if (/Launching/i.test(msg)) {
    badge.dataset.tone = "busy";
    badge.textContent = en ? "Launching…" : "启动中…";
    if (desc) {
      desc.textContent = en
        ? "Starting silently and docking into viewport…"
        : "正在静默启动原生窗口，稍候自动贴合…";
    }
  } else if (/closed/i.test(msg)) {
    badge.dataset.tone = "muted";
    badge.textContent = en ? "Closed" : "已关闭";
    if (desc) {
      desc.textContent = en
        ? "Window closed. Click below to launch and dock again."
        : "窗口已关闭，点击下方按钮可重新启动并贴合。";
    }
  } else if (/Waiting/i.test(msg)) {
    badge.dataset.tone = "muted";
    badge.textContent = en ? "Not Running" : "未启动";
    if (desc) {
      desc.textContent = en
        ? "No running window detected. Click below to launch and dock."
        : "未检测到运行中的窗口，点击下方按钮即可启动并贴合到此区域。";
    }
  } else {
    badge.dataset.tone = "muted";
    badge.textContent = msg || (en ? "Pending" : "待贴合");
  }
}

/* --------------------------------------------------------------------------
   Live SSE & Avatar Animations
   -------------------------------------------------------------------------- */
function renderStaticDockAvatars() {
  document.querySelectorAll("[data-dock-avatar]").forEach((slot) => {
    const id = slot.dataset.dockAvatar;
    slot.innerHTML = renderAvatar(id, { size: 26, state: liveStateOf(id) });
    slot.querySelector(".avatar")?.setAttribute("data-live-avatar", "1");
  });

  document.querySelectorAll("[data-dock-hero]").forEach((slot) => {
    const id = slot.dataset.dockHero;
    slot.innerHTML = renderAvatar(id, { size: 88, variant: "full", state: liveStateOf(id) });
    slot.querySelector(".avatar")?.setAttribute("data-live-avatar", "1");
  });
}

function renderStatusMascots() {
  const host = document.getElementById("status-mascots");
  if (!host) return;
  host.innerHTML = ENGINES.map((engine) => {
    const st = liveStateOf(engine.id);
    const disp = engineDisplay(engine, currentLang);
    const label = STATE_LABELS[st];
    const title = label ? `${disp.name} · ${label}` : `${disp.name} · ${disp.role}`;
    return (
      `<button class="status-mascot" type="button" data-engine="${escapeAttr(engine.id)}" ` +
      `data-state="${st}" title="${escapeAttr(title)}">` +
      renderAvatar(engine.id, { size: 18, state: st }) +
      `<span>${escapeHtml(disp.name)}</span>` +
      `</button>`
    );
  }).join("");

  host.querySelectorAll(".status-mascot").forEach((btn) => {
    btn.querySelector(".avatar")?.setAttribute("data-live-avatar", "1");
    btn.addEventListener("click", () => {
      const engine = getEngine(btn.dataset.engine);
      if (!engine) return;
      switchTab("command");
      insertMentionAlias(engineDisplay(engine, currentLang).alias);
    });
  });
}

function updateCommanderBadge() {
  const badge = document.getElementById("commander-badge");
  if (!badge) return;
  const commander = getEngine(state.agentSnapshot?.commander) || getEngine("agy") || ENGINES[0];
  const disp = engineDisplay(commander, currentLang);
  const st = liveStateOf(commander.id);
  const prefix = currentLang === "en" ? "Lead" : "总指挥";
  badge.innerHTML =
    renderAvatar(commander.id, { size: 22, state: st }) +
    `<span>${prefix}</span><strong>${escapeHtml(disp.name)}</strong>`;
  badge.querySelector(".avatar")?.setAttribute("data-live-avatar", "1");
  badge.title = currentLang === "en" ? `Current lead: ${disp.name} (click to switch)` : `当前总指挥：${disp.name}（点击切换）`;
}

function openCommanderModal() {
  const currentId = state.agentSnapshot?.commander || "agy";
  const buttonsHtml = ENGINES.map((engine) => {
    const selected = engine.id === currentId;
    return (
      `<button class="btn ${selected ? "btn-primary" : "btn-ghost"}" type="button" ` +
      `data-pick-commander="${escapeAttr(engine.id)}" style="justify-content:flex-start;height:42px;">` +
      renderAvatar(engine.id, { size: 26, state: liveStateOf(engine.id) }) +
      `<span><strong>${escapeHtml(engine.name)}</strong> <small style="opacity:.75;">${escapeHtml(engine.role)}</small></span>` +
      `</button>`
    );
  }).join("");

  openModal({
    title: "切换当前总指挥",
    bodyHtml: `<div style="display:flex;flex-direction:column;gap:7px;">${buttonsHtml}</div>`,
    actions: [{ label: "取消", className: "btn btn-ghost", onClick: closeModal }]
  });

  document.querySelectorAll("[data-pick-commander]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        const next = await api("/api/state/commander", {
          method: "POST",
          body: { commander: btn.dataset.pickCommander }
        });
        applyAgentSnapshot(next);
        closeModal();
        showToast("已切换总指挥", "ok");
      } catch (err) {
        showToast(`切换失败：${err.message}`, "error");
      }
    });
  });
}

function applyAgentSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== "object") return;
  state.agentSnapshot = snapshot;

  document.querySelectorAll(".avatar[data-live-avatar]").forEach((node) => {
    const id = node.dataset.avatar;
    if (id) setAvatarState(node, liveStateOf(id));
  });

  document.querySelectorAll(".status-mascot[data-engine]").forEach((btn) => {
    const id = btn.dataset.engine;
    const st = liveStateOf(id);
    const engine = getEngine(id);
    const live = snapshot.activeAgents?.find((a) => a.id === id);
    btn.dataset.state = st;
    if (engine) {
      const label = STATE_LABELS[st];
      btn.title = label
        ? `${engine.name} · ${label}${live?.taskSummary ? `：${live.taskSummary}` : ""}`
        : `${engine.name} · ${engine.role}`;
    }
  });

  const statusWrap = document.getElementById("composer-status");
  const statusAvatar = document.getElementById("composer-avatar");
  const statusText = document.getElementById("composer-status-text");
  const active = snapshot.activeAgents?.find(
    (a) => a.state === "working" || a.state === "thinking"
  );
  if (statusWrap && statusAvatar && statusText) {
    if (active) {
      const engine = getEngine(active.id);
      statusAvatar.innerHTML = renderAvatar(active.id, { size: 18, state: active.state });
      statusAvatar.querySelector(".avatar")?.setAttribute("data-live-avatar", "1");
      statusText.textContent =
        `${engine?.name || active.id} ${STATE_LABELS[active.state] || ""}` +
        (active.taskSummary ? ` · ${active.taskSummary}` : "…");
      statusWrap.hidden = false;
    } else {
      statusWrap.hidden = true;
    }
  }

  updateCommanderBadge();
  if (state.healthSnapshot) applyHealthUi(state.healthSnapshot, state.agentSnapshot, currentLang);
}

function connectSse() {
  const indicator = document.getElementById("sse-indicator");
  const text = document.getElementById("sse-text");
  const setStatus = (s, label) => {
    if (indicator) indicator.dataset.state = s;
    if (text) text.textContent = label;
  };

  setStatus("connecting", currentLang === "en" ? "Connecting" : "连接中");
  if (eventSource) eventSource.close();
  eventSource = new EventSource("/api/events");

  eventSource.onopen = () => setStatus("open", currentLang === "en" ? "Live" : "实时已连接");
  eventSource.onerror = () => setStatus("down", currentLang === "en" ? "Reconnecting" : "重连中");

  const handlePayload = (event) => {
    try {
      const data = JSON.parse(event.data);
      if (data?.type === "agent_state") {
        applyAgentSnapshot(data);
        const ag = data.agent || data;
        if (ag?.id === "gemini_web" && (ag?.state === "thinking" || ag?.state === "working")) {
          try {
            window.chrome?.webview?.postMessage({ type: "wakeGemini" });
          } catch {
            // ignore outside WebView2 host
          }
        }
      } else if (data?.type === "room_list") {
        void refreshRooms(state.activeRoomId);
        if (data.action === "created" && data.source && data.source !== "ui" && data.room?.name) {
          state.unreadRooms.add(data.roomId);
          showToast(
            currentLang === "en"
              ? `New task room opened by ${data.source}: ${data.room.name}`
              : `🆕 ${data.source} 新开任务房间：「${data.room.name}」`,
            "ok",
            3600
          );
        }
      } else if (data?.type === "room_message" && data.message) {
        const msg = data.message;
        if (data.roomId === state.activeRoomId) {
          // Drop matching optimistic placeholders once real server message arrives
          if (msg.role === "user") {
            state.optimistic = state.optimistic.filter(
              (o) => !(o.roomId === data.roomId && o.role === "user" && o.content === msg.content)
            );
          } else if (msg.role === "agent" && msg.engine) {
            state.optimistic = state.optimistic.filter(
              (o) => !(o.roomId === data.roomId && o.role === "agent" && o.engine === msg.engine)
            );
          }
          const idx = state.messages.findIndex((m) => m.id === msg.id);
          if (idx >= 0) state.messages[idx] = msg;
          else state.messages.push(msg);
          renderTimeline();
        } else {
          state.unreadRooms.add(data.roomId);
          renderRoomList();
        }
        // Notify operator when an external main agent dispatches visibly
        if (data.op === "append" && msg.role === "user" && msg.sender && msg.sender !== "user") {
          const sEng = getEngine(msg.sender);
          const sName = sEng ? engineDisplay(sEng, currentLang).name : msg.sender;
          showToast(
            currentLang === "en"
              ? `${sName} dispatched in ${data.roomName || "Command Room"}`
              : `📡 ${sName} 在「${String(data.roomName || "主调度室").replace(/^🧭\s*/, "")}」发起了新派单`,
            "ok",
            3200
          );
        }
        void refreshRooms(state.activeRoomId);
      }
    } catch {
      // ignore
    }
  };

  eventSource.addEventListener("agent_state", handlePayload);
  eventSource.addEventListener("room_list", handlePayload);
  eventSource.addEventListener("room_message", handlePayload);
  eventSource.onmessage = handlePayload;
}

/* --------------------------------------------------------------------------
   Command Room: Rooms, Members, Timeline, @Mention
   -------------------------------------------------------------------------- */
function renderRoomList() {
  const list = document.getElementById("room-list");
  const count = document.getElementById("room-count");
  if (count) count.textContent = String(state.rooms.length);
  if (!list) return;

  list.innerHTML = state.rooms
    .map((room) => {
      const active = room.id === state.activeRoomId;
      if (active) state.unreadRooms.delete(room.id);
      const unread = !active && state.unreadRooms.has(room.id);
      const rawClean = String(room.name || "").replace(/^🧭\s*/, "");
      const cleanName = currentLang === "en" && rawClean === "主调度室" ? "Main Command Room" : rawClean;
      return (
        `<li class="room-item${active ? " is-active" : ""}${unread ? " has-unread" : ""}" data-room-id="${escapeAttr(room.id)}">` +
        `<span class="room-item-name" title="${escapeAttr(cleanName)}">${unread ? '<i class="room-unread-dot"></i>' : ""}${escapeHtml(cleanName)}</span>` +
        `<span class="room-item-meta">${escapeHtml(String(room.messageCount ?? 0))}</span>` +
        `<span class="room-item-actions">` +
        `<button class="icon-btn" type="button" data-room-rename="${escapeAttr(room.id)}" title="重命名">✎</button>` +
        `<button class="icon-btn" type="button" data-room-delete="${escapeAttr(room.id)}" title="删除">×</button>` +
        `</span>` +
        `</li>`
      );
    })
    .join("");

  list.querySelectorAll(".room-item").forEach((item) => {
    item.addEventListener("click", (event) => {
      if (event.target.closest("[data-room-rename], [data-room-delete]")) return;
      void selectRoom(item.dataset.roomId);
    });
  });

  list.querySelectorAll("[data-room-rename]").forEach((btn) => {
    btn.addEventListener("click", (event) => {
      event.stopPropagation();
      openRenameRoomModal(btn.dataset.roomRename);
    });
  });

  list.querySelectorAll("[data-room-delete]").forEach((btn) => {
    btn.addEventListener("click", (event) => {
      event.stopPropagation();
      openDeleteRoomModal(btn.dataset.roomDelete);
    });
  });
}

function renderRoomDetails() {
  const room = activeRoom();
  const nameEl = document.getElementById("room-name");
  const cwdEl = document.getElementById("room-cwd");
  const countEl = document.getElementById("member-count");
  const pillsEl = document.getElementById("member-pills");
  const stripEl = document.getElementById("member-strip");
  const quickEl = document.getElementById("quick-mentions");

  if (!room) {
    if (nameEl) nameEl.textContent = "新建房间开始协作";
    if (cwdEl) cwdEl.value = "";
    if (countEl) countEl.textContent = `0/${ENGINES.length}`;
    if (pillsEl) pillsEl.innerHTML = "";
    if (stripEl) stripEl.innerHTML = "";
    if (quickEl) quickEl.innerHTML = "";
    return;
  }

  const rawRoomName = String(room.name || "").replace(/^🧭\s*/, "");
  if (nameEl) nameEl.textContent = currentLang === "en" && rawRoomName === "主调度室" ? "Main Command Room" : rawRoomName;
  if (cwdEl && document.activeElement !== cwdEl) cwdEl.value = room.cwd || "";
  if (countEl) countEl.textContent = `${room.members.length}/${ENGINES.length}`;

  if (pillsEl) {
    pillsEl.innerHTML = ENGINES.map((engine) => {
      const on = room.members.includes(engine.id);
      const st = liveStateOf(engine.id);
      const disp = engineDisplay(engine, currentLang);
      return (
        `<button class="member-pill${on ? " is-on" : ""}" type="button" ` +
        `data-engine="${escapeAttr(engine.id)}" style="--pill-color:${engine.color};">` +
        renderAvatar(engine.id, { size: 22, state: st }) +
        `<span>${escapeHtml(disp.name)}</span>` +
        `<span class="member-tag">${on ? escapeHtml(disp.alias) : (currentLang === "en" ? "Off" : "未加入")}</span>` +
        `</button>`
      );
    }).join("");

    pillsEl.querySelectorAll(".member-pill").forEach((pill) => {
      pill.querySelector(".avatar")?.setAttribute("data-live-avatar", "1");
      pill.addEventListener("click", () => void toggleRoomMember(pill.dataset.engine));
    });
  }

  if (stripEl) {
    stripEl.innerHTML = room.members
      .map((id) => renderAvatar(id, { size: 24, state: liveStateOf(id) }))
      .join("");
    stripEl.querySelectorAll(".avatar").forEach((av) => av.setAttribute("data-live-avatar", "1"));
  }

  if (quickEl) {
    quickEl.innerHTML = room.members
      .map((id) => {
        const engine = getEngine(id);
        if (!engine) return "";
        const disp = engineDisplay(engine, currentLang);
        return (
          `<button class="mention-pill" type="button" data-quick-alias="${escapeAttr(disp.alias)}" ` +
          `style="--engine-color:${engine.color};" title="${escapeAttr(`${disp.name} · ${disp.role}`)}">` +
          renderAvatar(id, { size: 18, state: liveStateOf(id) }) +
          `<span>${escapeHtml(disp.alias)}</span>` +
          `</button>`
        );
      })
      .join("");

    quickEl.querySelectorAll("[data-quick-alias]").forEach((btn) => {
      btn.querySelector(".avatar")?.setAttribute("data-live-avatar", "1");
      btn.addEventListener("click", () => insertMentionAlias(btn.dataset.quickAlias));
    });
  }

  updateComposerHint();
}

function renderTimeline() {
  const container = document.getElementById("timeline");
  if (!container) return;

  const roomOpt = state.optimistic.filter((m) => m.roomId === state.activeRoomId);
  const all = [...state.messages, ...roomOpt];

  if (all.length === 0) {
    const cards = ENGINES.map((engine) => {
      const disp = engineDisplay(engine, currentLang);
      return (
        `<button class="hero-card" type="button" data-hero-alias="${escapeAttr(disp.alias)}" ` +
        `data-hero-engine="${escapeAttr(engine.id)}" ` +
        `style="--engine-color:${engine.color};">` +
        `<span class="hero-lamp" aria-hidden="true"></span>` +
        `<span class="hero-stage-wrap">` +
        renderAvatar(engine.id, { size: 128, variant: "full", state: liveStateOf(engine.id) }) +
        `</span>` +
        `<strong>${escapeHtml(disp.name)}</strong>` +
        `<span>${escapeHtml(disp.role)}</span>` +
        `</button>`
      );
    }).join("");

    const emptyTitle =
      currentLang === "en" ? "Click a teammate or type @ to dispatch" : "点击角色或输入 @ 精准派单";
    const emptyDesc =
      currentLang === "en"
        ? "Strict @mention routing — unmentioned teammates stay quiet and never waste quota."
        : "系统只唤醒被 @ 点名的引擎，绝不向无关引擎广播消耗额度。";

    container.innerHTML =
      `<div class="timeline-empty">` +
      `<h3>${escapeHtml(emptyTitle)}</h3>` +
      `<p>${escapeHtml(emptyDesc)}</p>` +
      `<div class="hero-roster">${cards}</div>` +
      `</div>`;

    container.querySelectorAll(".avatar").forEach((av) => av.setAttribute("data-live-avatar", "1"));
    container.querySelectorAll("[data-hero-alias]").forEach((btn) => {
      const eng = getEngine(btn.dataset.heroEngine);
      const img = btn.querySelector(".avatar img");
      if (eng && img) {
        const stillSrc = `${eng.dir}/idle.webp`;
        const liveSrc = `${eng.dir}/idle.gif`;
        img.src = stillSrc;
        btn.addEventListener("mouseenter", () => { img.src = liveSrc; });
        btn.addEventListener("mouseleave", () => { img.src = stillSrc; });
        btn.addEventListener("focus", () => { img.src = liveSrc; });
        btn.addEventListener("blur", () => { img.src = stillSrc; });
      }
      btn.addEventListener("click", () => insertMentionAlias(btn.dataset.heroAlias));
    });
    return;
  }

  const byId = new Map(all.map((m) => [m.id, m]));

  container.innerHTML = all
    .map((msg) => {
      const engine = msg.engine && msg.engine !== "system" ? getEngine(msg.engine) : null;
      const isUser = msg.role === "user";
      const isSystem = msg.role === "system";
      const isPending = msg.status === "pending";
      const isBlocked = msg.status === "blocked";
      const isError = msg.status === "error";

      const cls = [
        "msg",
        isUser ? "msg--user" : isSystem ? "msg--system" : "msg--agent",
        isPending ? "msg--pending" : ""
      ]
        .filter(Boolean)
        .join(" ");

      const disp = engine ? engineDisplay(engine, currentLang) : null;
      const color = isUser ? "#38bdf8" : isSystem ? "#f59e0b" : engine?.color || "#818cf8";
      const senderEng = isUser && msg.sender && msg.sender !== "user" ? getEngine(msg.sender) : null;
      const senderDisp = senderEng ? engineDisplay(senderEng, currentLang) : null;
      let avatarHtml;
      if (isUser) {
        if (senderEng) {
          avatarHtml = renderAvatar(senderEng.id, { size: 36, state: liveStateOf(senderEng.id) });
        } else if (msg.sender && msg.sender !== "user") {
          avatarHtml = `<span class="avatar avatar--badge" style="--av:36px;--av-color:#7c5cff;font-size:11px;font-weight:700;color:#c4b5fd;">${escapeHtml(String(msg.sender).slice(0, 3).toUpperCase())}</span>`;
        } else {
          avatarHtml = `<span class="avatar avatar--badge" style="--av:36px;--av-color:#38bdf8;font-size:12px;font-weight:600;color:#93dcff;">${currentLang === "en" ? "Me" : "我"}</span>`;
        }
      } else if (isSystem) {
        avatarHtml = `<span class="avatar avatar--badge" style="--av:36px;--av-color:#f59e0b;font-size:12px;font-weight:600;color:#fcd34d;">@</span>`;
      } else {
        const avState = isPending ? liveStateOf(engine?.id) : isBlocked ? "blocked" : "idle";
        avatarHtml = renderAvatar(engine?.id || msg.engine, { size: 36, state: avState });
      }

      const author = isUser
        ? senderDisp
          ? `${senderDisp.name} · ${currentLang === "en" ? "Dispatch" : "派单"}`
          : msg.sender && msg.sender !== "user"
            ? `${msg.sender} · ${currentLang === "en" ? "Dispatch" : "派单"}`
            : (currentLang === "en" ? "You" : "你")
        : isSystem
          ? (currentLang === "en" ? "Strict Router Hint" : "精准路由提示")
          : disp?.name || msg.engine || (currentLang === "en" ? "Engine" : "引擎");
      const roleText = isUser ? "" : isSystem ? "" : disp?.role || "";

      let targetTag = "";
      if (isUser) {
        const targets = parseMentionsLocal(msg.content);
        if (targets.length > 0) {
          targetTag = targets
            .map((id) => {
              const tEng = getEngine(id);
              const tName = tEng ? engineDisplay(tEng, currentLang).name : id;
              return `<span class="msg-target">→ ${escapeHtml(tName)}</span>`;
            })
            .join("");
        }
      } else if (isPending) {
        targetTag = `<span class="msg-target">${currentLang === "en" ? "Working…" : "执行中…"}</span>`;
      } else if (isBlocked) {
        targetTag = `<span class="msg-target" style="--engine-color:#f59e0b;">${currentLang === "en" ? "Tripped" : "已熔断"}</span>`;
      } else if (isError) {
        targetTag = `<span class="msg-target" style="--engine-color:#fb7185;">${currentLang === "en" ? "Error" : "失败"}</span>`;
      }

      let quoteHtml = "";
      if (msg.replyToId) {
        const ref = byId.get(msg.replyToId);
        if (ref) {
          const refEng = getEngine(ref.engine);
          const refAuthor =
            ref.role === "user"
              ? (currentLang === "en" ? "You" : "你")
              : ref.role === "system"
                ? (currentLang === "en" ? "Router Hint" : "路由提示")
                : (refEng ? engineDisplay(refEng, currentLang).name : ref.engine) || "Engine";
          quoteHtml =
            `<div class="msg-quote">` +
            `<strong>↩ ${escapeHtml(refAuthor)}</strong>` +
            `<span>${escapeHtml(String(ref.content || "").replace(/\s+/g, " ").slice(0, 120))}</span>` +
            `</div>`;
        }
      }

      const bodyHtml = isPending && !msg.content
        ? `<div class="md"><p class="muted">${currentLang === "en" ? "Thinking and executing…" : "正在思考并执行中…"}</p></div>`
        : `<div class="md">${renderMarkdown(msg.content)}</div>`;

      const imagesHtml =
        Array.isArray(msg.images) && msg.images.length > 0
          ? `<div class="msg-images">${msg.images
              .map(
                (imgPath) =>
                  `<img src="/api/media?path=${encodeURIComponent(imgPath)}" alt="生成图片" loading="lazy" />`
              )
              .join("")}</div>`
          : "";

      const actionsHtml = !isPending
        ? `<div class="msg-actions">` +
          `<button class="msg-action" type="button" data-msg-action="quote" data-msg-id="${escapeAttr(msg.id)}">${currentLang === "en" ? "Quote" : "引用回复"}</button>` +
          `<button class="msg-action" type="button" data-msg-action="copy" data-msg-id="${escapeAttr(msg.id)}">${currentLang === "en" ? "Copy" : "复制"}</button>` +
          `</div>`
        : "";

      return (
        `<article class="${cls}" style="--engine-color:${color};" data-msg-id="${escapeAttr(msg.id)}"${isPending ? ' data-pending="1"' : ""}>` +
        `<div class="msg-avatar">${avatarHtml}</div>` +
        `<div class="msg-main">` +
        `<div class="msg-head">` +
        `<span class="msg-name">${escapeHtml(author)}</span>` +
        (roleText ? `<span class="msg-role">${escapeHtml(roleText)}</span>` : "") +
        `<span class="msg-time">${escapeHtml(formatClockTime(msg.createdAt))}</span>` +
        targetTag +
        `</div>` +
        `<div class="msg-bubble">${quoteHtml}${bodyHtml}${imagesHtml}</div>` +
        actionsHtml +
        `</div>` +
        `</article>`
      );
    })
    .join("");

  container.querySelectorAll('[data-pending="1"] .avatar').forEach((av) => {
    av.setAttribute("data-live-avatar", "1");
  });

  container.scrollTop = container.scrollHeight;
}

async function refreshRooms(preferredId = null) {
  state.rooms = await api("/api/rooms");
  const keepId = preferredId || state.activeRoomId;
  if (keepId && state.rooms.some((r) => r.id === keepId)) {
    state.activeRoomId = keepId;
  } else {
    state.activeRoomId = state.rooms[0]?.id || null;
  }
  renderRoomList();
  renderRoomDetails();
}

async function selectRoom(roomId) {
  state.activeRoomId = roomId;
  clearQuote();
  renderRoomList();
  renderRoomDetails();
  if (!roomId) {
    state.messages = [];
    renderTimeline();
    return;
  }
  try {
    state.messages = await api(`/api/rooms/${encodeURIComponent(roomId)}/messages`);
    renderTimeline();
  } catch (err) {
    showToast(`加载房间消息失败：${err.message}`, "error");
  }
}

async function toggleRoomMember(engineId) {
  const room = activeRoom();
  if (!room) return;
  const exists = room.members.includes(engineId);
  const next = exists
    ? room.members.filter((id) => id !== engineId)
    : [...room.members, engineId];
  try {
    const updated = await api(`/api/rooms/${encodeURIComponent(room.id)}`, {
      method: "PATCH",
      body: { members: next }
    });
    const idx = state.rooms.findIndex((r) => r.id === room.id);
    if (idx !== -1) state.rooms[idx] = updated;
    renderRoomDetails();
  } catch (err) {
    showToast(`更新成员失败：${err.message}`, "error");
  }
}

function openNewRoomModal() {
  const fallbackCwd = activeRoom()?.cwd || "";
  openModal({
    title: "新建协作房间",
    bodyHtml:
      `<div class="field"><label for="new-room-name">房间名称</label>` +
      `<input class="input" id="new-room-name" type="text" placeholder="例如 前端联调室" /></div>` +
      `<div class="field"><label for="new-room-cwd">工作区目录 cwd</label>` +
      `<input class="input" id="new-room-cwd" type="text" value="${escapeAttr(fallbackCwd)}" placeholder="留空使用默认工作区" /></div>`,
    actions: [
      { label: "取消", className: "btn btn-ghost", onClick: closeModal },
      {
        label: "创建房间",
        className: "btn btn-primary",
        onClick: async ({ bodyEl, close }) => {
          const name = bodyEl.querySelector("#new-room-name")?.value?.trim();
          const cwd = bodyEl.querySelector("#new-room-cwd")?.value?.trim();
          if (!name) {
            showToast("请输入房间名称", "warn");
            return;
          }
          try {
            const room = await api("/api/rooms", {
              method: "POST",
              body: { name, ...(cwd ? { cwd } : {}) }
            });
            close();
            await refreshRooms(room.id);
            await selectRoom(room.id);
            showToast(`已创建房间「${room.name}」`, "ok");
          } catch (err) {
            showToast(`创建失败：${err.message}`, "error");
          }
        }
      }
    ]
  });
}

function openRenameRoomModal(roomId) {
  const room = state.rooms.find((r) => r.id === roomId);
  if (!room) return;
  openModal({
    title: "重命名房间",
    bodyHtml:
      `<div class="field"><label for="rename-room-input">新名称</label>` +
      `<input class="input" id="rename-room-input" type="text" value="${escapeAttr(String(room.name || "").replace(/^🧭\s*/, ""))}" /></div>`,
    actions: [
      { label: "取消", className: "btn btn-ghost", onClick: closeModal },
      {
        label: "保存",
        className: "btn btn-primary",
        onClick: async ({ bodyEl, close }) => {
          const name = bodyEl.querySelector("#rename-room-input")?.value?.trim();
          if (!name) {
            showToast("房间名称不能为空", "warn");
            return;
          }
          try {
            const updated = await api(`/api/rooms/${encodeURIComponent(room.id)}`, {
              method: "PATCH",
              body: { name }
            });
            const idx = state.rooms.findIndex((r) => r.id === room.id);
            if (idx !== -1) state.rooms[idx] = updated;
            renderRoomList();
            renderRoomDetails();
            close();
            showToast("已更新房间名称", "ok");
          } catch (err) {
            showToast(`更新失败：${err.message}`, "error");
          }
        }
      }
    ]
  });
}

function openDeleteRoomModal(roomId) {
  const room = state.rooms.find((r) => r.id === roomId);
  if (!room) return;
  openModal({
    title: "删除房间",
    bodyHtml: `<p>确定要删除房间「<strong>${escapeHtml(room.name)}</strong>」及其聊天记录吗？</p>`,
    actions: [
      { label: "取消", className: "btn btn-ghost", onClick: closeModal },
      {
        label: "确认删除",
        className: "btn modal-danger",
        onClick: async ({ close }) => {
          try {
            await api(`/api/rooms/${encodeURIComponent(room.id)}`, { method: "DELETE" });
            close();
            await refreshRooms();
            await selectRoom(state.activeRoomId);
            showToast("已删除房间", "ok");
          } catch (err) {
            showToast(`删除失败：${err.message}`, "error");
          }
        }
      }
    ]
  });
}

function setQuote(msg) {
  if (!msg) return;
  const author =
    msg.role === "user"
      ? "你"
      : msg.role === "system"
        ? "精准路由提示"
        : getEngine(msg.engine)?.name || msg.engine || "引擎";
  state.replyTo = {
    id: msg.id,
    author,
    text: String(msg.content || "").replace(/\s+/g, " ").trim()
  };
  const banner = document.getElementById("quote-banner");
  const authorEl = document.getElementById("quote-author");
  const textEl = document.getElementById("quote-text");
  if (authorEl) authorEl.textContent = `引用 · ${author}`;
  if (textEl) textEl.textContent = state.replyTo.text;
  if (banner) banner.hidden = false;
  document.getElementById("composer-input")?.focus();
}

function clearQuote() {
  state.replyTo = null;
  const banner = document.getElementById("quote-banner");
  if (banner) banner.hidden = true;
}

function insertMentionAlias(alias) {
  const input = document.getElementById("composer-input");
  if (!input) return;
  const value = input.value;
  const pos = input.selectionStart ?? value.length;
  const before = value.slice(0, pos);
  const after = value.slice(input.selectionEnd ?? pos);
  const prefixSpace = before && !/\s$/.test(before) ? " " : "";
  const insertion = `${prefixSpace}${alias} `;
  input.value = `${before}${insertion}${after}`;
  const cursor = before.length + insertion.length;
  input.setSelectionRange(cursor, cursor);
  autoResizeInput();
  updateComposerHint();
  input.focus();
}

function autoResizeInput() {
  const input = document.getElementById("composer-input");
  if (!input) return;
  input.style.height = "auto";
  input.style.height = `${Math.min(160, Math.max(24, input.scrollHeight))}px`;
}

function updateComposerHint() {
  const input = document.getElementById("composer-input");
  const hint = document.getElementById("composer-hint");
  if (!input || !hint) return;
  const text = input.value.trim();
  if (!text) {
    hint.classList.remove("is-warn");
    hint.textContent = UI_I18N[currentLang].composerHint;
    return;
  }
  const targets = parseMentionsLocal(text);
  const room = activeRoom();
  if (targets.length === 0) {
    hint.classList.add("is-warn");
    hint.textContent =
      currentLang === "en"
        ? "No @engine detected — zero broadcast, returns router hint only"
        : "未检测到 @引擎 —— 不会广播，发送后仅返回路由提示";
    return;
  }
  const missing = room ? targets.filter((id) => !room.members.includes(id)) : [];
  if (missing.length > 0) {
    hint.classList.add("is-warn");
    const names = missing.map((id) => `@${engineDisplay(getEngine(id), currentLang).name || id}`).join(", ");
    hint.textContent =
      currentLang === "en"
        ? `${names} not in this room`
        : `${names} 不在当前房间成员中`;
    return;
  }
  hint.classList.remove("is-warn");
  const targetNames = targets.map((id) => engineDisplay(getEngine(id), currentLang).name || id).join(", ");
  hint.textContent =
    currentLang === "en"
      ? `Routing strictly to: ${targetNames}`
      : `将精准派单给：${targetNames}`;
}

function closeMentionPopup() {
  state.mentionMenu.open = false;
  const popup = document.getElementById("mention-popup");
  if (popup) {
    popup.hidden = true;
    popup.innerHTML = "";
  }
}

function renderMentionPopup() {
  const popup = document.getElementById("mention-popup");
  if (!popup) return;
  if (!state.mentionMenu.open || state.mentionMenu.items.length === 0) {
    closeMentionPopup();
    return;
  }
  const room = activeRoom();
  popup.innerHTML = state.mentionMenu.items
    .map((engine, index) => {
      const inRoom = !room || room.members.includes(engine.id);
      const selected = index === state.mentionMenu.selected;
      return (
        `<button class="mention-item${selected ? " is-selected" : ""}" type="button" ` +
        `role="option" aria-selected="${selected ? "true" : "false"}" data-mention-index="${index}">` +
        renderAvatar(engine.id, { size: 26, state: liveStateOf(engine.id) }) +
        `<div class="mention-item-copy">` +
        `<strong>${escapeHtml(engine.name)}${inRoom ? "" : "（不在本房）"}</strong>` +
        `<span>${escapeHtml(engine.role)}</span>` +
        `</div>` +
        `<span class="mention-item-alias">${escapeHtml(engine.aliases[0])}</span>` +
        `</button>`
      );
    })
    .join("");

  popup.querySelectorAll("[data-mention-index]").forEach((btn) => {
    btn.addEventListener("mousedown", (event) => {
      event.preventDefault();
      applyMentionSelection(Number(btn.dataset.mentionIndex));
    });
  });
  popup.hidden = false;
}

function updateMentionPopup() {
  const input = document.getElementById("composer-input");
  if (!input) return;
  const pos = input.selectionStart ?? 0;
  const before = input.value.slice(0, pos);
  const match = before.match(/(?:^|\s)([@＠][^\s@＠]*)$/);
  if (!match) {
    closeMentionPopup();
    return;
  }
  const token = match[1];
  const query = token.slice(1).toLowerCase();
  const start = pos - token.length;
  const room = activeRoom();

  const items = ENGINES.filter((e) => {
    if (!query) return true;
    return (
      e.id.toLowerCase().includes(query) ||
      e.name.toLowerCase().includes(query) ||
      e.short.toLowerCase().includes(query) ||
      e.aliases.some((a) => a.toLowerCase().includes(query))
    );
  }).sort((a, b) => {
    const aIn = room?.members.includes(a.id) ? 0 : 1;
    const bIn = room?.members.includes(b.id) ? 0 : 1;
    return aIn - bIn;
  });

  if (items.length === 0) {
    closeMentionPopup();
    return;
  }
  state.mentionMenu = {
    open: true,
    start,
    end: pos,
    items,
    selected: Math.min(state.mentionMenu.selected, items.length - 1)
  };
  renderMentionPopup();
}

function applyMentionSelection(index) {
  const input = document.getElementById("composer-input");
  const engine = state.mentionMenu.items[index];
  if (!input || !engine) return;
  const alias = `${engine.aliases[0]} `;
  const val = input.value;
  input.value = val.slice(0, state.mentionMenu.start) + alias + val.slice(state.mentionMenu.end);
  const cursor = state.mentionMenu.start + alias.length;
  input.setSelectionRange(cursor, cursor);
  closeMentionPopup();
  autoResizeInput();
  updateComposerHint();
  input.focus();
}

async function sendMessage() {
  const room = activeRoom();
  const input = document.getElementById("composer-input");
  if (!room || !input) return;
  const content = input.value.trim();
  if (!content) return;

  const replyToId = state.replyTo?.id || null;
  const targets = parseMentionsLocal(content);
  const missing = targets.filter((id) => !room.members.includes(id));
  if (missing.length > 0) {
    showToast(`请先将 ${missing.map((id) => getEngine(id)?.name || id).join("、")} 加入当前房间`, "warn");
    return;
  }

  closeMentionPopup();
  input.value = "";
  autoResizeInput();
  clearQuote();
  updateComposerHint();

  const stamp = Date.now().toString(36);
  const optIds = [];
  const now = new Date().toISOString();
  const optUserId = `opt-u-${stamp}`;
  optIds.push(optUserId);
  state.optimistic.push({
    id: optUserId,
    roomId: room.id,
    role: "user",
    engine: null,
    content,
    replyToId,
    status: "completed",
    createdAt: now
  });

  for (const engineId of targets) {
    const optAgentId = `opt-a-${stamp}-${engineId}`;
    optIds.push(optAgentId);
    state.optimistic.push({
      id: optAgentId,
      roomId: room.id,
      role: "agent",
      engine: engineId,
      content: "",
      replyToId: optUserId,
      status: "pending",
      createdAt: now
    });
  }
  renderTimeline();

  try {
    await api(`/api/rooms/${encodeURIComponent(room.id)}/send`, {
      method: "POST",
      body: { content, mode: currentDispatchMode, ...(replyToId ? { replyToId } : {}) }
    });
  } catch (err) {
    showToast(`派单失败：${err.message}`, "error");
  } finally {
    const drop = new Set(optIds);
    state.optimistic = state.optimistic.filter((m) => !drop.has(m.id));
    if (state.activeRoomId === room.id) {
      try {
        state.messages = await api(`/api/rooms/${encodeURIComponent(room.id)}/messages`);
        renderTimeline();
      } catch {
        // ignore
      }
    }
    void refreshRooms(state.activeRoomId);
  }
}

/* --------------------------------------------------------------------------
   Plugins, Happy Config & Health Polling
   -------------------------------------------------------------------------- */
async function refreshPlugins() {
  try {
    const raw = await api("/api/plugins");
    const items = state.pluginUpdates?.items || {};
    state.plugins = raw.map((c) => ({
      ...c,
      updateInfo: items[c.id] || null,
    }));
    renderPluginCards(state.plugins, {
      onAction: runPluginAction,
      onOpenExternal: (url) => shell?.openExternal(url)
    });
  } catch (err) {
    showToast(`加载插件列表失败：${err.message}`, "error");
  }
}

async function checkUpstreamPluginUpdates(force = true) {
  const btn = document.getElementById("btn-check-plugin-updates");
  if (btn) btn.disabled = true;
  try {
    const res = await api(force ? "/api/plugins/updates?force=1" : "/api/plugins/updates");
    state.pluginUpdates = res;
    await refreshPlugins();
    if (force) {
      showToast(
        res?.updatesCount > 0
          ? (currentLang === "en"
              ? `Found ${res.updatesCount} upstream plugin update(s)!`
              : `发现 ${res.updatesCount} 个上游插件有新版本！`)
          : (currentLang === "en"
              ? "All checked upstream plugins are up to date"
              : "已检上游插件均为最新版本"),
        "ok",
        3200
      );
    }
  } catch (err) {
    if (force) showToast(`检查插件更新失败：${err.message}`, "warn");
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function runPluginAction(pluginId, action, button = null) {
  button?.classList.add("is-busy");
  try {
    const res = await api(`/api/plugins/${encodeURIComponent(pluginId)}/action`, {
      method: "POST",
      body: { action }
    });
    const text = res.output || res.error || (res.ok ? "完成" : "失败");
    appendConsole(`${pluginId} · ${action}`, text, Boolean(res.ok));
    showToast(res.ok ? `${pluginId} ${action} 成功` : `${pluginId} ${action} 失败`, res.ok ? "ok" : "warn");
    await Promise.all([refreshPlugins(), pollHealth()]);
  } catch (err) {
    appendConsole(`${pluginId} · ${action}`, err.message, false);
    showToast(`执行失败：${err.message}`, "error");
  } finally {
    button?.classList.remove("is-busy");
  }
}

async function refreshHappyConfig() {
  try {
    state.happyConfig = await api("/api/happy/config");
    renderHappyConfig(state.happyConfig);
  } catch (err) {
    showToast(`读取 Happy 配置失败：${err.message}`, "error");
  }
}

async function saveHappyConfig() {
  const btn = document.getElementById("btn-save-happy");
  const payload = collectHappyConfigPayload();
  if (!payload) return;
  if (btn) btn.disabled = true;
  try {
    const res = await api("/api/happy/config", { method: "POST", body: payload });
    state.happyConfig = res.config;
    renderHappyConfig(res.config);
    const changed = res.changed?.length ? res.changed.join(", ") : "无改动";
    const backups = res.backups?.length ? `（已备份 ${res.backups.join(", ")}）` : "";
    appendConsole("happy-config · save", `更新：${changed} ${backups}`, true);
    showToast(`已保存 Happy 配置${backups}`, "ok");
  } catch (err) {
    showToast(`保存失败：${err.message}`, "error");
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function pollHealth() {
  try {
    state.healthSnapshot = await api("/api/health");
    applyHealthUi(state.healthSnapshot, state.agentSnapshot, currentLang);
    return state.healthSnapshot;
  } catch {
    return null;
  }
}

async function checkRepoUpdate(force = false) {
  try {
    const info = await api(force ? "/api/update/check?force=1" : "/api/update/check");
    state.updateInfo = info;
    const dot = document.getElementById("health-update-dot");
    if (dot) dot.hidden = !info?.hasUpdate;
    if (!force && info?.hasUpdate && !state.updateToastShown) {
      state.updateToastShown = true;
      showToast(
        currentLang === "en"
          ? `New GitHub update available (+${info.behindCount} commits) — open Health Check to pull`
          : `发现 GitHub 新版本（领先 ${info.behindCount} 个提交），点击左下角「系统体检」可一键更新`,
        "ok",
        5000
      );
    }
    return info;
  } catch {
    return null;
  }
}

async function openHealthCheckModal() {
  const h = await pollHealth();
  if (!h) {
    showToast(currentLang === "en" ? "Cannot connect to Hub /api/health" : "无法连接 Hub /api/health", "error");
    return;
  }
  showHealthModal(h, {
    lang: currentLang,
    updateInfo: state.updateInfo,
    onRepair: async () => {
      const res = await api("/api/health/repair", { method: "POST" });
      if (res?.health) {
        state.healthSnapshot = res.health;
        applyHealthUi(res.health, state.agentSnapshot, currentLang);
      }
      void refreshPlugins();
      showToast(res?.summary || (currentLang === "en" ? "Auto-repair finished" : "一键自动修复完成"), res?.ok ? "ok" : "warn", 3200);
      return res;
    },
    onCheckUpdate: async () => {
      const info = await checkRepoUpdate(true);
      if (info?.ok) {
        showToast(
          info.hasUpdate
            ? (currentLang === "en" ? `Found ${info.behindCount} new commit(s)` : `发现 ${info.behindCount} 个 GitHub 新提交`)
            : (currentLang === "en" ? "Already up to date" : "当前已是 GitHub 最新版本"),
          "ok",
          2600
        );
      }
      return info;
    },
    onApplyUpdate: async () => {
      const res = await api("/api/update/apply", { method: "POST" });
      showToast(
        res?.ok
          ? (res.updated ? (currentLang === "en" ? `Updated ${res.fromHash} -> ${res.toHash}` : `已更新 ${res.fromHash} → ${res.toHash}`) : (currentLang === "en" ? "Already up to date" : "已是最新版本"))
          : (res?.error || (currentLang === "en" ? "Update failed" : "更新失败")),
        res?.ok ? "ok" : "warn",
        4200
      );
      return res;
    },
  });
}

function updateClock() {
  const el = document.getElementById("status-clock");
  if (!el) return;
  el.textContent = new Date().toLocaleTimeString("zh-CN", {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit"
  });
}

/* --------------------------------------------------------------------------
   Event Wiring & Boot
   -------------------------------------------------------------------------- */
function bindEvents() {
  document.querySelectorAll("#rail-nav .nav-tab").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  const railEl = document.getElementById("rail");
  railEl?.addEventListener("mouseenter", () => {
    if (currentRailMode !== "auto") return;
    if (railCollapseTimer) {
      clearTimeout(railCollapseTimer);
      railCollapseTimer = 0;
    }
    if (!document.body.classList.contains("rail-expanded")) {
      document.body.classList.add("rail-expanded");
      syncRailViewportTransition();
    }
  });
  railEl?.addEventListener("mouseleave", () => {
    if (currentRailMode !== "auto") return;
    if (railCollapseTimer) clearTimeout(railCollapseTimer);
    railCollapseTimer = setTimeout(() => {
      railCollapseTimer = 0;
      if (document.body.classList.contains("rail-expanded")) {
        document.body.classList.remove("rail-expanded");
        syncRailViewportTransition();
      }
    }, 180);
  });

  document.getElementById("btn-rail-pin")?.addEventListener("click", () => {
    const next = currentRailMode === "pinned" ? "auto" : "pinned";
    applyRailMode(next, true);
    showToast(
      next === "pinned"
        ? (currentLang === "en" ? "Sidebar pinned" : "侧边栏已设为常驻展开")
        : (currentLang === "en" ? "Sidebar set to Auto-Hide (hover to expand)" : "侧边栏已设为自动隐藏（鼠标移入展开）"),
      "ok",
      2200
    );
  });

  document.querySelectorAll("#theme-switch .theme-btn").forEach((btn) => {
    btn.addEventListener("click", () => applyTheme(btn.dataset.themeMode, true));
  });

  document.querySelectorAll("#dispatch-mode-switch .mode-btn").forEach((btn) => {
    btn.addEventListener("click", () => applyDispatchMode(btn.dataset.dispatchMode, true));
  });
  applyDispatchMode(readSavedDispatchMode(), false);

  document.getElementById("btn-lang")?.addEventListener("click", () => {
    applyLang(currentLang === "zh" ? "en" : "zh", true);
  });

  document.getElementById("btn-launch-all")?.addEventListener("click", () => {
    if (!isShellMode()) {
      showToast(UI_I18N[currentLang].launchAllToast, "warn");
      return;
    }
    shell?.launchAll();
    showToast(UI_I18N[currentLang].launchAllToast, "ok");
  });

  themeMedia?.addEventListener?.("change", () => {
    if (currentThemeMode === "system") applyTheme("system", false);
  });

  document.querySelectorAll("[data-dock-action]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const action = btn.dataset.dockAction;
      const dock = btn.dataset.dock;
      if (action === "patch") {
        void runPluginAction(btn.dataset.plugin, "apply-patch", btn);
        return;
      }
      if (!isShellMode()) {
        showToast("窗口贴合需通过桌面壳（Windows AgentHubShell.exe / macOS 上帝的牛马办公室.app）运行", "warn");
        return;
      }
      if (action === "launch") shell.launchApp(dock);
      else if (action === "reattach") {
        // Electron: a popped-out tab comes home; a docked built-in module
        // reloads in place (it has no external window to re-attach).
        if (isElectronHost() && !dockStates.get(dock)?.detached) {
          shell.browserAction(dock, "reload");
        } else {
          shell.reattach(dock);
        }
      } else if (action === "undock") shell.undockCurrent();
    });
  });

  document.getElementById("btn-health")?.addEventListener("click", () => void openHealthCheckModal());

  document.getElementById("btn-privacy")?.addEventListener("click", async () => {
    try {
      const res = await api("/api/plugins/mcp-stdio-proxy/action", {
        method: "POST",
        body: { action: "privacy-scan" }
      });
      appendConsole("privacy-scan", res.output || res.error, Boolean(res.ok));
      showPrivacyModal(res);
    } catch (err) {
      showToast(`隐私扫描失败：${err.message}`, "error");
    }
  });

  document.getElementById("commander-badge")?.addEventListener("click", openCommanderModal);
  document.getElementById("btn-new-room")?.addEventListener("click", openNewRoomModal);

  const cwdInput = document.getElementById("room-cwd");
  const commitCwd = async () => {
    const room = activeRoom();
    if (!room || !cwdInput) return;
    const nextCwd = cwdInput.value.trim();
    if (!nextCwd || nextCwd === room.cwd) {
      cwdInput.value = room.cwd;
      return;
    }
    try {
      const updated = await api(`/api/rooms/${encodeURIComponent(room.id)}`, {
        method: "PATCH",
        body: { cwd: nextCwd }
      });
      const idx = state.rooms.findIndex((r) => r.id === room.id);
      if (idx !== -1) state.rooms[idx] = updated;
      cwdInput.value = updated.cwd;
      showToast("已更新工作区目录", "ok");
    } catch (err) {
      cwdInput.value = room.cwd;
      showToast(`工作区无效：${err.message}`, "error");
    }
  };
  cwdInput?.addEventListener("change", () => void commitCwd());
  cwdInput?.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      cwdInput.blur();
    }
  });

  document.getElementById("quote-cancel")?.addEventListener("click", clearQuote);

  const composer = document.getElementById("composer-input");
  composer?.addEventListener("input", () => {
    autoResizeInput();
    updateMentionPopup();
    updateComposerHint();
  });
  composer?.addEventListener("keydown", (event) => {
    if (state.mentionMenu.open) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        state.mentionMenu.selected = (state.mentionMenu.selected + 1) % state.mentionMenu.items.length;
        renderMentionPopup();
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        state.mentionMenu.selected =
          (state.mentionMenu.selected - 1 + state.mentionMenu.items.length) %
          state.mentionMenu.items.length;
        renderMentionPopup();
        return;
      }
      if ((event.key === "Enter" || event.key === "Tab") && !event.isComposing) {
        event.preventDefault();
        applyMentionSelection(state.mentionMenu.selected);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        closeMentionPopup();
        return;
      }
    }
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      void sendMessage();
    }
  });
  composer?.addEventListener("blur", () => {
    setTimeout(closeMentionPopup, 140);
  });

  document.getElementById("btn-send")?.addEventListener("click", () => void sendMessage());

  document.getElementById("timeline")?.addEventListener("click", async (event) => {
    const copyCode = event.target.closest(".code-copy");
    if (copyCode) {
      const codeEl = copyCode.closest(".code-block")?.querySelector("pre code");
      if (codeEl) {
        await copyText(codeEl.textContent || "");
        copyCode.textContent = "已复制";
        setTimeout(() => {
          copyCode.textContent = "复制";
        }, 1200);
      }
      return;
    }

    const img = event.target.closest(".msg-images img");
    if (img) {
      openImagePreview(img.src);
      return;
    }

    const link = event.target.closest(".md a");
    if (link) {
      event.preventDefault();
      shell?.openExternal(link.href);
      return;
    }

    const msgBtn = event.target.closest("[data-msg-action]");
    if (msgBtn) {
      const id = msgBtn.dataset.msgId;
      const msg = [...state.messages, ...state.optimistic].find((m) => m.id === id);
      if (!msg) return;
      if (msgBtn.dataset.msgAction === "quote") setQuote(msg);
      else if (msgBtn.dataset.msgAction === "copy") {
        await copyText(msg.content || "");
        showToast("已复制消息内容", "ok", 1800);
      }
    }
  });

  document.getElementById("btn-refresh-plugins")?.addEventListener("click", () => void refreshPlugins());
  document.getElementById("btn-check-plugin-updates")?.addEventListener("click", () => void checkUpstreamPluginUpdates(true));
  document.getElementById("btn-save-happy")?.addEventListener("click", () => void saveHappyConfig());
  document.getElementById("btn-toggle-console")?.addEventListener("click", () => {
    document.getElementById("console")?.classList.toggle("is-collapsed");
  });
  document.getElementById("btn-clear-console")?.addEventListener("click", () => {
    const out = document.getElementById("console-output");
    const hint = document.getElementById("console-hint");
    if (out) out.textContent = "";
    if (hint) hint.textContent = "已清空";
  });

  document.querySelectorAll("[data-modal-close]").forEach((el) => el.addEventListener("click", closeModal));
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      if (!document.getElementById("modal")?.hidden) closeModal();
    }
  });

  if (typeof ResizeObserver !== "undefined") {
    const ro = new ResizeObserver(scheduleViewportSync);
    document.querySelectorAll(".dock-viewport").forEach((vp) => ro.observe(vp));
  }
  window.addEventListener("resize", scheduleViewportSync);
}

async function init() {
  const shellHost = getShellHost();
  document.body.classList.toggle("is-shell", isShellMode());
  document.body.classList.toggle("host-electron", shellHost === "electron");
  shell = createShellBridge({ onDockStatus: handleDockStatus });
  applyTheme(readSavedThemeMode(), false);
  applyRailMode(readSavedRailMode(), false);
  applyLang(readSavedLang(), false);
  shell.switchTab(state.activeTab);

  renderStaticDockAvatars();
  renderStatusMascots();
  updateCommanderBadge();
  updateClock();
  setInterval(updateClock, 1000);

  bindEvents();
  connectSse();

  try {
    const initial = await api("/api/state");
    applyAgentSnapshot(initial);
  } catch {
    // SSE will deliver snapshot on connect
  }

  try {
    await refreshRooms();
    await selectRoom(state.activeRoomId);
  } catch (err) {
    showToast(`初始化房间失败：${err.message}`, "error");
  }

  await Promise.all([pollHealth(), refreshPlugins(), refreshHappyConfig()]);
  setInterval(() => void pollHealth(), 5000);
  setTimeout(() => void checkRepoUpdate(false), 3500);
}

void init();
