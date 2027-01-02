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
import { createDiffDrawer } from "./diff-drawer.js";
import {
  filterRoomsByStatus,
  createCommandPalette,
  createDesktopNotifier
} from "./command-palette.js";
import { createRoomQueueStore, renderQueueTray as renderQueueTrayView } from "./room-queue.js";
import { formatWorktreeBadgeText, openWorktreeModal } from "./worktree-panel.js";
import { computeAttentionCount, createApprovalCenterPanel } from "./approval-center.js";
import { createBoardsController } from "./boards-panel.js?v=15";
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
const RAIL_STORAGE_KEY = "agenthub-rail-mode-v4";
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
    railMini: "固定窄栏",
    railMiniShort: "窄栏",
    railPinned: "常驻侧栏",
    railPinnedShort: "常驻",
    railAuto: "悬停展开",
    railAutoShort: "自动",
    healthBtn: "系统体检",
    healthShort: "体检",
    privacyBtn: "隐私扫描",
    privacyShort: "扫描",
    rearviewBtn: "倒后镜",
    rearviewShort: "足迹",
    rearviewTitle: "倒后镜 · 零隐私足迹账本",
    themeLight: "浅色",
    themePaper: "纸墨",
    themeSystem: "系统",
    themeDark: "深色",
    newRoom: "新建",
    roomsHead: "协作房间",
    manageRooms: "整理",
    archivedHead: "已归档",
    archivedBanner: "此房间已归档",
    unarchiveRoom: "恢复房间",
    exportArchive: "导出存档",
    cwdLabel: "工作区目录",
    membersHead: "房间引擎",
    composerPlaceholder: "输入指令，用 @ 精准唤醒指定引擎…",
    sendLabel: "发送",
    composerHint: "Enter 发送 · Shift+Enter 换行 · @ 选择引擎",
    toastDiff: "Diff 审查",
    toastCmdk: "命令面板",
    toastNotify: "桌面通知",
    notifyOn: "已开启完工桌面通知",
    notifyOff: "已关闭完工桌面通知",
    notifyDenied: "浏览器未授予通知权限",
    notifyUnsupported: "当前环境不支持桌面通知",
    filterAll: "全部",
    filterRunning: "运行中",
    filterUnread: "未读",
    filterPinned: "置顶",
    filterEmpty: "没有符合条件的房间",
    fork: "分叉",
    forkTitle: "从这条消息分叉出新房间",
    forkedToast: "已从该消息分叉新房间",
    forkFailed: "分叉失败",
    forkedFrom: "分叉自",
    queueTitle: "待发队列",
    queueQueued: "房间正在执行，已加入待发队列",
    queueEmpty: "队列为空",
    queuePaused: "已暂停",
    queuePause: "暂停",
    queueResume: "继续",
    queueClear: "清空队列",
    queueEdit: "编辑",
    queueRemove: "移除",
    queueSendNext: "发送下一条",
    queuePill: (n) => `${n} 条`,
    queueReply: (name) => `回复 ${name}`,
    queueModeAct: "执行",
    queueModePlan: "规划",
    queueModeChat: "对话",
    queueModePlain: "普通",
    diffTitle: "Git 变更审查",
    btnCmdkTitle: "命令面板 Ctrl+K",
    btnNotifyTitle: "完工桌面通知开关",
    btnDiffTitle: "Git 变更审查抽屉",
    approvalTitle: "待办审批与自动化中心",
    approvalLabel: "待办",
    boardsLabel: "看板",
    boardsTitle: "自动化看板",
    paletteApprovalTitle: "打开待办与自动化中心",
    paletteApprovalSub: "审批、桌面收件箱积压、系统告警与定时自动化",
    worktreeMerge: "合并归档",
    worktreePillTitle: "查看或管理 Git Worktree",
    worktreeMergeTitle: "合并分支并归档房间",
    newRoomWorktreeLabel: "🌿 创建独立 Git Worktree（并行改代码不冲突）",
    newRoomBranchLabel: "分支名称（留空自动生成）",
    newRoomBranchPlaceholder: "例如 office/feat-login",
    newRoomWorktreeFailed: "创建 Worktree 失败",
    mentionAlias: "提及",
    roomBadgeRunning: "运行中",
    roomBadgeUnread: "未读",
    roomBadgePinned: "置顶",
    roomBusyUpdated: "运行状态已更新",
    statusRunning: "执行中",
    statusIdle: "空闲",
    notifyNewRoom: (name) => `新房间「${name}」`,
    notifyTaskDone: (name) => `房间「${name}」的任务已完成`,
    notifyTaskFailed: (name) => `房间「${name}」的任务失败`,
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
    railMini: "Fixed Mini",
    railMiniShort: "Mini",
    railPinned: "Pinned Rail",
    railPinnedShort: "Pinned",
    railAuto: "Hover Auto",
    railAutoShort: "Auto",
    healthBtn: "Health Check",
    healthShort: "Check",
    privacyBtn: "Privacy Scan",
    privacyShort: "Scan",
    rearviewBtn: "Rearview",
    rearviewShort: "Log",
    rearviewTitle: "Rearview · Privacy-Preserving Ledger",
    themeLight: "Light",
    themePaper: "Paper",
    themeSystem: "Auto",
    themeDark: "Dark",
    newRoom: "New",
    roomsHead: "Rooms",
    manageRooms: "Clean up",
    archivedHead: "Archived",
    archivedBanner: "This room is archived",
    unarchiveRoom: "Restore",
    exportArchive: "Export MD",
    cwdLabel: "Workspace (cwd)",
    membersHead: "Room Engines",
    composerPlaceholder: "Type a message and @mention an engine…",
    sendLabel: "Send",
    composerHint: "Enter to send · Shift+Enter newline · @ to pick engine",
    toastDiff: "Diff review",
    toastCmdk: "Command palette",
    toastNotify: "Desktop notifications",
    notifyOn: "Completion desktop notifications on",
    notifyOff: "Completion desktop notifications off",
    notifyDenied: "Notification permission was not granted",
    notifyUnsupported: "Desktop notifications are not supported here",
    filterAll: "All",
    filterRunning: "Running",
    filterUnread: "Unread",
    filterPinned: "Pinned",
    filterEmpty: "No rooms match this filter",
    fork: "Fork",
    forkTitle: "Fork a new room from this message",
    forkedToast: "Forked a new room from this message",
    forkFailed: "Fork failed",
    forkedFrom: "Forked from",
    queueTitle: "Send queue",
    queueQueued: "Room is busy — message added to the send queue",
    queueEmpty: "Queue is empty",
    queuePaused: "Paused",
    queuePause: "Pause",
    queueResume: "Resume",
    queueClear: "Clear queue",
    queueEdit: "Edit",
    queueRemove: "Remove",
    queueSendNext: "Send next",
    queuePill: (n) => `${n} item${n === 1 ? "" : "s"}`,
    queueReply: (name) => `Reply to ${name}`,
    queueModeAct: "Act",
    queueModePlan: "Plan",
    queueModeChat: "Chat",
    queueModePlain: "Plain",
    diffTitle: "Git Diff Review",
    btnCmdkTitle: "Command palette Ctrl+K",
    btnNotifyTitle: "Toggle completion desktop notifications",
    btnDiffTitle: "Git diff review drawer",
    approvalTitle: "Approvals & Automation Center",
    approvalLabel: "Inbox",
    boardsLabel: "Boards",
    boardsTitle: "Automation Boards",
    paletteApprovalTitle: "Open Approvals & Automation Center",
    paletteApprovalSub: "Approvals, desktop inbox backlog, system alerts & scheduled automations",
    worktreeMerge: "Merge & Archive",
    worktreePillTitle: "View or manage Git worktree",
    worktreeMergeTitle: "Merge branch and archive room",
    newRoomWorktreeLabel: "🌿 Create an isolated Git worktree (parallel edits, no conflicts)",
    newRoomBranchLabel: "Branch name (auto-generated when empty)",
    newRoomBranchPlaceholder: "e.g. office/feat-login",
    newRoomWorktreeFailed: "Failed to create worktree",
    mentionAlias: "Mention",
    roomBadgeRunning: "Running",
    roomBadgeUnread: "Unread",
    roomBadgePinned: "Pinned",
    roomBusyUpdated: "Running state updated",
    statusRunning: "Working",
    statusIdle: "Idle",
    notifyNewRoom: (name) => `New room “${name}”`,
    notifyTaskDone: (name) => `Task finished in “${name}”`,
    notifyTaskFailed: (name) => `Task failed in “${name}”`,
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
  archivedRooms: [],
  archivedExpanded: false,
  roomPolicy: null,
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
  runningRoomIds: new Set(),
  attentionRoomIds: new Set(),
  sendingRooms: new Set(),
  roomFilter: "all",
  plugins: [],
  happyConfig: null,
  toolEngineRoots: {
    loaded: false,
    allowAllPaths: false,
    allowedRoots: []
  },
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
let currentRailMode = "mini";
let currentDispatchMode = "act";
let roomQueue = null;
let diffDrawer = null;
let approvalPanel = null;
let boardsController = null;
let commandPalette = null;
let desktopNotifier = null;
let queuedDispatchRunning = false;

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
    if (saved === "mini" || saved === "auto" || saved === "pinned") return saved;
  } catch {
    // ignore
  }
  return "mini";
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
  if (label) {
    label.textContent = pinned
      ? dict.railPinned
      : currentRailMode === "auto"
        ? dict.railAuto
        : dict.railMini;
  }
  if (short) {
    short.textContent = pinned
      ? dict.railPinnedShort
      : currentRailMode === "auto"
        ? dict.railAutoShort
        : dict.railMiniShort;
  }
  const titleText = currentRailMode === "mini"
    ? (currentLang === "en" ? "Fixed mini rail (no hover expand · click for Hover Auto)" : "侧边栏已固定为窄竖排（移入不展开 · 点击切为悬停展开）")
    : currentRailMode === "auto"
      ? (currentLang === "en" ? "Hover auto-expand rail (click to Pin)" : "侧边栏悬停自动展开（点击切为常驻展开）")
      : (currentLang === "en" ? "Pinned rail (click for Fixed Mini)" : "侧边栏常驻展开中（点击切为固定窄竖排）");
  btn.title = titleText;
  btn.setAttribute("aria-label", titleText);
}

function applyRailMode(mode, persist = true) {
  currentRailMode = mode === "pinned" || mode === "auto" ? mode : "mini";
  if (railCollapseTimer) {
    clearTimeout(railCollapseTimer);
    railCollapseTimer = 0;
  }
  if (persist) {
    try {
      localStorage.setItem(RAIL_STORAGE_KEY, currentRailMode);
    } catch {
      // ignore
    }
  }
  document.body.classList.remove("rail-hidden", "rail-expanded");
  document.body.classList.toggle("rail-mini", currentRailMode === "mini");
  document.body.classList.toggle("rail-auto", currentRailMode === "mini" || currentRailMode === "auto");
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
    const tabBtn = document.querySelector(`#rail-nav .nav-tab[data-tab="${tabKey}"]`);
    if (tabBtn) tabBtn.title = meta.label;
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
  setSpan("#btn-rearview .rail-action-label", dict.rearviewBtn);
  setSpan("#btn-rearview .rail-action-short", dict.rearviewShort);
  updateRailPinButton();
  setSpan('#theme-switch [data-theme-mode="light"] span', dict.themeLight);
  setSpan('#theme-switch [data-theme-mode="paper"] span', dict.themePaper);
  setSpan('#theme-switch [data-theme-mode="system"] span', dict.themeSystem);
  setSpan('#theme-switch [data-theme-mode="dark"] span', dict.themeDark);
  setSpan(".room-list-head-left span:first-child", dict.roomsHead);
  setSpan("#btn-room-manage", dict.manageRooms);
  setSpan(".archived-label", dict.archivedHead);
  setSpan("#btn-unarchive-current", dict.unarchiveRoom);
  setSpan("#btn-export-current", dict.exportArchive);
  setSpan('label[for="room-cwd"]', dict.cwdLabel);
  setSpan(".status-engines-label", dict.membersHead);
  setSpan("#btn-send-label", dict.sendLabel);
  setSpan('#dispatch-mode-switch [data-dispatch-mode="act"] span', currentLang === "en" ? "Act" : "执行");
  setSpan('#dispatch-mode-switch [data-dispatch-mode="plan"] span', currentLang === "en" ? "Plan" : "规划");
  setSpan('#dispatch-mode-switch [data-dispatch-mode="chat"] span', currentLang === "en" ? "Chat" : "对话");
  setSpan(".plugins-head h2", dict.pluginsTitle);
  setSpan(".plugins-head p", dict.pluginsDesc);
  setSpan("#btn-refresh-plugins", dict.refreshPlugins);
  setSpan("#btn-toggle-console", dict.toggleConsole);
  setSpan("#btn-save-happy", dict.saveHappy);
  setSpan("#btn-launch-all span", dict.launchAll);
  setSpan("#btn-lang", dict.langToggle);
  setSpan("#btn-diff-drawer .header-tool-label", dict.diffTitle);
  setSpan("#btn-boards .boards-label", dict.boardsLabel);
  setSpan("#btn-approval-center .approval-label", dict.approvalLabel);
  setSpan("#btn-worktree-merge", dict.worktreeMerge);

  const setTitle = (sel, title) => {
    const el = document.querySelector(sel);
    if (el) el.setAttribute("title", title);
  };
  setTitle("#btn-cmdk", dict.btnCmdkTitle);
  setTitle("#btn-notify-toggle", dict.btnNotifyTitle);
  setTitle("#btn-diff-drawer", dict.btnDiffTitle);
  setTitle("#btn-boards", dict.boardsTitle);
  setTitle("#btn-health", dict.healthBtn);
  setTitle("#btn-privacy", dict.privacyBtn);
  setTitle("#btn-rearview", dict.rearviewTitle);
  setTitle("#btn-approval-center", dict.approvalTitle);
  setTitle("#btn-worktree-merge", dict.worktreeMergeTitle);
  setTitle("#room-worktree-pill", dict.worktreePillTitle);

  document.querySelectorAll("#room-filter-bar .room-filter-chip").forEach((chip) => {
    const key = `filter${String(chip.dataset.roomFilter || "all")
      .charAt(0)
      .toUpperCase()}${String(chip.dataset.roomFilter || "all").slice(1)}`;
    const label = chip.querySelector(".room-filter-label");
    if (label && dict[key]) label.textContent = dict[key];
  });

  const newRoomBtn = document.getElementById("btn-new-room");
  if (newRoomBtn) {
    const svg = newRoomBtn.querySelector("svg")?.outerHTML || "";
    newRoomBtn.innerHTML = `${svg}<span>${dict.newRoom}</span>`;
    newRoomBtn.title = currentLang === "en" ? "New Collaboration Room" : "新建协作房间";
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
  renderArchivedList();
  renderRoomDetails();
  renderTimeline();
  renderQueueTray();
  diffDrawer?.setLang(currentLang);
  try {
    commandPalette?.destroy();
  } catch {
    // ignore
  }
  commandPalette = createCommandPalette({
    getState: buildPaletteState,
    onSelectRoom: (roomId) => {
      if (roomId) void selectRoom(roomId);
      commandPalette?.close();
    },
    onQuickMention: (alias) => {
      insertMentionAlias(alias);
      commandPalette?.close();
    },
    onRunAction: (actionId) => runPaletteAction(actionId),
    getLang: () => currentLang
  });
  refreshFilterCounts();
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
  return (
    state.rooms.find((r) => r.id === state.activeRoomId) ||
    state.archivedRooms.find((r) => r.id === state.activeRoomId) ||
    null
  );
}

/* --------------------------------------------------------------------------
   P1B integration: busy rooms, attention, desktop notify, send queue
   -------------------------------------------------------------------------- */
function syncBusyRoomIds(ids) {
  const next = new Set(Array.isArray(ids) ? ids.filter(Boolean) : []);
  for (const id of state.runningRoomIds) {
    if (!next.has(id)) {
      if (id !== state.activeRoomId) state.attentionRoomIds.add(id);
      queuedDispatchRunning = false;
      tryDrainRoomQueue(id);
    }
  }
  state.runningRoomIds = next;
  if (state.activeRoomId && next.has(state.activeRoomId)) state.attentionRoomIds.delete(state.activeRoomId);
  renderRoomList();
  refreshFilterCounts();
  const room = activeRoom();
  if (room && diffDrawer?.isOpen()) void diffDrawer.refresh();
}

function refreshFilterCounts() {
  const counts = filterRoomsByStatus(state.rooms, {
    filter: "all",
    runningRoomIds: state.runningRoomIds,
    unreadRoomIds: state.unreadRooms
  });
  const byFilter = {
    all: counts.length,
    running: filterRoomsByStatus(state.rooms, {
      filter: "running",
      runningRoomIds: state.runningRoomIds,
      unreadRoomIds: state.unreadRooms
    }).length,
    unread: filterRoomsByStatus(state.rooms, {
      filter: "unread",
      runningRoomIds: state.runningRoomIds,
      unreadRoomIds: state.unreadRooms
    }).length,
    pinned: filterRoomsByStatus(state.rooms, {
      filter: "pinned",
      runningRoomIds: state.runningRoomIds,
      unreadRoomIds: state.unreadRooms
    }).length
  };
  document.querySelectorAll("#room-filter-bar [data-filter-count]").forEach((el) => {
    const key = el.dataset.filterCount;
    if (key in byFilter) el.textContent = String(byFilter[key]);
  });
  document.querySelectorAll("#room-filter-bar .room-filter-chip").forEach((chip) => {
    const active = chip.dataset.roomFilter === state.roomFilter;
    chip.classList.toggle("is-active", active);
    chip.setAttribute("aria-pressed", active ? "true" : "false");
  });
}

function pageHiddenOrUnfocused() {
  try {
    if (document.visibilityState === "hidden") return true;
    if (typeof document.hasFocus === "function" && !document.hasFocus()) return true;
  } catch {
    // ignore
  }
  return false;
}

function activeRoomHasPendingAgent(roomId) {
  return state.messages.some((m) => m.status === "pending") ||
    state.optimistic.some((m) => m.roomId === roomId && m.role === "agent" && m.status === "pending");
}

function notifyTaskFinished(roomId, roomName, failed = false) {
  if (!desktopNotifier || typeof desktopNotifier.notifyCompletion !== "function") return;
  const name = roomName || state.rooms.find((r) => r.id === roomId)?.name || "";
  try {
    desktopNotifier.notifyCompletion({
      roomId,
      roomName: name,
      title: failed ? UI_I18N[currentLang].notifyTaskFailed(name) : UI_I18N[currentLang].notifyTaskDone(name)
    });
  } catch {
    // never break SSE path on notification errors
  }
}

function renderQueueTray() {
  const container = document.getElementById("queue-tray");
  if (!container || !roomQueue) return;
  const roomId = state.activeRoomId;
  const items = roomId ? roomQueue.list(roomId) : [];
  const paused = roomId ? roomQueue.isPaused(roomId) : false;
  if (!roomId || (items.length === 0 && !paused)) {
    container.hidden = true;
    container.textContent = "";
    return;
  }
  container.hidden = false;
  renderQueueTrayView({
    container,
    items,
    paused,
    lang: currentLang,
    onRemove: (item) => {
      const itemId = item?.id || item;
      if (!itemId) return;
      roomQueue.remove(roomId, itemId);
      renderQueueTray();
    },
    onEdit: (item) => {
      const itemId = item?.id || item;
      const popped = itemId ? roomQueue.popForEdit(roomId, itemId) : null;
      if (popped) {
        const input = document.getElementById("composer-input");
        if (input) {
          input.value = popped.content || "";
          autoResizeInput();
          updateComposerHint();
          input.focus();
        }
        if (popped.replyToId) {
          state.replyTo = { id: popped.replyToId, author: popped.replyToAuthor || "" };
        }
      }
      renderQueueTray();
    },
    onTogglePause: (next) => {
      roomQueue.setPaused(roomId, next !== false);
      renderQueueTray();
      if (!roomQueue.isPaused(roomId)) {
        queuedDispatchRunning = false;
        tryDrainRoomQueue(roomId);
      }
    },
    onClear: () => {
      roomQueue.clear(roomId);
      renderQueueTray();
    }
  });
}

function tryDrainRoomQueue(roomId) {
  if (!roomId || !roomQueue || queuedDispatchRunning) return;
  if (state.runningRoomIds.has(roomId) || state.sendingRooms.has(roomId)) return;
  if (roomQueue.count(roomId) === 0) return;
  if (roomQueue.isPaused(roomId)) return;
  if (!state.rooms.some((r) => r.id === roomId)) return;
  queuedDispatchRunning = true;
  void (async () => {
    try {
      if (state.activeRoomId !== roomId) await selectRoom(roomId);
      if (activeRoomHasPendingAgent(roomId)) return;
      const next = roomQueue.shiftNext(roomId);
      if (!next) return;
      renderQueueTray();
      await dispatchQueuedMessage(roomId, next);
    } catch {
      // ignore
    } finally {
      queuedDispatchRunning = false;
    }
  })();
}

async function dispatchQueuedMessage(roomId, item) {
  const room = state.rooms.find((r) => r.id === roomId);
  if (!room) return;
  state.sendingRooms.add(roomId);
  try {
    await api(`/api/rooms/${encodeURIComponent(roomId)}/send`, {
      method: "POST",
      body: {
        content: item.content,
        mode: item.mode || currentDispatchMode,
        ...(item.replyToId ? { replyToId: item.replyToId } : {})
      }
    });
    if (state.activeRoomId === roomId) {
      try {
        state.messages = await api(`/api/rooms/${encodeURIComponent(roomId)}/messages`);
        renderTimeline();
      } catch {
        // ignore
      }
    }
    void refreshRooms(state.activeRoomId);
  } catch (err) {
    showToast(
      currentLang === "en" ? `Queued send failed: ${err.message}` : `队列发送失败：${err.message}`,
      "error"
    );
  } finally {
    state.sendingRooms.delete(roomId);
    renderQueueTray();
    setTimeout(() => tryDrainRoomQueue(roomId), 80);
  }
}

function buildPaletteState() {
  const decorate = (room, archived) => ({
    ...room,
    running: !archived && state.runningRoomIds.has(room.id),
    unread: !archived && state.unreadRooms.has(room.id)
  });
  return {
    activeRooms: state.rooms.map((r) => decorate(r, false)),
    archivedRooms: state.archivedRooms.map((r) => decorate(r, true)),
    engines: ENGINES.map((engine) => ({
      id: engine.id,
      nameEn: engine.nameEn,
      aliases: engine.aliases || [`@${engine.id}`],
      short: engine.short,
      role: engine.role,
      name: engineDisplay(engine, currentLang).name
    })),
    actions: [
      {
        id: "open-approval-center",
        title: UI_I18N[currentLang].paletteApprovalTitle,
        subtitle: UI_I18N[currentLang].paletteApprovalSub,
        badge: "P2"
      },
      {
        id: "toggle-diff-drawer",
        title: UI_I18N[currentLang].btnDiffTitle,
        subtitle: "",
        badge: "Diff"
      }
    ]
  };
}

function runPaletteAction(actionId, action) {
  commandPalette?.close();
  if (actionId === "open-approval-center" || action?.id === "open-approval-center") {
    approvalPanel?.open();
    return;
  }
  if (actionId === "new-room") {
    openNewRoomModal();
    return;
  }
  if (actionId === "refresh-rooms") {
    void refreshRooms(state.activeRoomId);
    return;
  }
  if (actionId === "toggle-notify") {
    toggleNotify();
    return;
  }
  if (actionId === "toggle-diff-drawer" || action?.id === "toggle-diff-drawer") {
    toggleDiffDrawer();
  }
}

function syncDiffDrawerShellState(open) {
  const grid = document.querySelector(".command-grid");
  const drawerEl = document.getElementById("diff-drawer");
  const btn = document.getElementById("btn-diff-drawer");
  if (drawerEl) drawerEl.hidden = !open;
  grid?.classList.toggle("has-diff-drawer", open);
  if (btn) {
    btn.classList.toggle("is-active", open);
    btn.setAttribute("aria-pressed", open ? "true" : "false");
  }
}

function toggleDiffDrawer() {
  if (!diffDrawer) return;
  diffDrawer.toggle();
  syncDiffDrawerShellState(diffDrawer.isOpen());
}

function toggleNotify() {
  if (!desktopNotifier) return;
  const next = !desktopNotifier.isEnabled();
  desktopNotifier.setEnabled(next);
  const btn = document.getElementById("btn-notify-toggle");
  if (btn) {
    btn.classList.toggle("is-active", next);
    btn.setAttribute("aria-pressed", next ? "true" : "false");
  }
  const dict = UI_I18N[currentLang];
  if (!next) {
    showToast(dict.notifyOff, "ok", 1800);
    return;
  }
  let permission = "default";
  try {
    permission = desktopNotifier.requestPermission();
  } catch {
    permission = "default";
  }
  Promise.resolve(permission)
    .then((res) => {
      if (res === "denied") showToast(dict.notifyDenied, "warn");
      else if (res === "unsupported") showToast(dict.notifyUnsupported, "warn");
      else showToast(dict.notifyOn, "ok", 1800);
    })
    .catch(() => showToast(dict.notifyOn, "ok", 1800));
}

function initP1Controllers() {
  if (!roomQueue) roomQueue = createRoomQueueStore({ maxPerRoom: 10 });
  if (!desktopNotifier) {
    desktopNotifier = createDesktopNotifier({
      getLang: () => currentLang,
      onClickRoom: (roomId) => {
        if (roomId) void selectRoom(roomId);
      }
    });
  }
  const drawerEl = document.getElementById("diff-drawer");
  if (!diffDrawer && drawerEl) {
    diffDrawer = createDiffDrawer({
      container: drawerEl,
      api,
      getActiveRoom: () => activeRoom(),
      getLang: () => currentLang,
      onInsertReviewPrompt: (text) => {
        const input = document.getElementById("composer-input");
        if (!input) return;
        input.value = `${(input.value || "").trim()} ${text}`.trim();
        autoResizeInput();
        updateComposerHint();
        input.focus();
      },
      onToast: (message, kind) => showToast(message, kind === "success" ? "ok" : kind === "error" ? "error" : "info"),
      onClose: () => syncDiffDrawerShellState(false)
    });
  }

  const btnDiff = document.getElementById("btn-diff-drawer");
  if (btnDiff) {
    const open = Boolean(diffDrawer?.isOpen());
    btnDiff.classList.toggle("is-active", open);
    btnDiff.setAttribute("aria-pressed", open ? "true" : "false");
    btnDiff.addEventListener("click", toggleDiffDrawer);
  }
  const btnNotify = document.getElementById("btn-notify-toggle");
  if (btnNotify) {
    const on = Boolean(desktopNotifier?.isEnabled());
    btnNotify.classList.toggle("is-active", on);
    btnNotify.setAttribute("aria-pressed", on ? "true" : "false");
    btnNotify.addEventListener("click", toggleNotify);
  }
  const drawerElRef = document.getElementById("diff-drawer");
  if (drawerElRef) drawerElRef.hidden = !diffDrawer?.isOpen();
}

/* --------------------------------------------------------------------------
   P2 Wave 2I-B integration: worktree panel + unified approval center
   -------------------------------------------------------------------------- */
function updateApprovalBadge(snapshot) {
  const badge = document.getElementById("approval-badge");
  if (!badge) return;
  let count = 0;
  try {
    count = computeAttentionCount(snapshot);
  } catch {
    count = 0;
  }
  const total = Number.isFinite(Number(count)) ? Math.max(0, Math.trunc(Number(count))) : 0;
  badge.textContent = String(total);
  badge.hidden = total === 0;
  badge.classList.toggle("has-items", total > 0);
}

function initP2Controllers() {
  if (!approvalPanel) {
    approvalPanel = createApprovalCenterPanel({
      api,
      openModal,
      closeModal,
      onSelectRoom: (roomId) => {
        switchTab("command");
        if (roomId) void selectRoom(roomId);
      },
      onToast: (message, kind) => showToast(message, kind === "success" ? "ok" : kind || "info"),
      getLang: () => currentLang,
      getRooms: () => state.rooms
    });
  }

  const btnApproval = document.getElementById("btn-approval-center");
  if (btnApproval) {
    btnApproval.addEventListener("click", () => {
      if (!approvalPanel) return;
      if (approvalPanel.isOpen()) approvalPanel.close();
      else approvalPanel.open();
    });
  }

  if (!boardsController) {
    boardsController = createBoardsController({
      api,
      getLang: () => currentLang,
      getDefaultCwd: () => activeRoom()?.cwd || "",
      onOpenRoom: (roomId) => {
        switchTab("command");
        if (roomId) void selectRoom(roomId);
      },
      onOpenDiff: async (roomId) => {
        switchTab("command");
        if (roomId) await selectRoom(roomId);
        if (diffDrawer && !diffDrawer.isOpen()) toggleDiffDrawer();
      },
      onToast: (message, kind) => showToast(message, kind === "success" ? "ok" : kind || "info")
    });
  }

  const btnBoards = document.getElementById("btn-boards");
  if (btnBoards) {
    btnBoards.addEventListener("click", () => {
      if (!boardsController) return;
      if (boardsController.isOpen()) boardsController.close();
      else boardsController.open();
    });
  }

  const openCurrentWorktree = () => {
    const room = activeRoom();
    if (!room) return;
    void openWorktreeModal({
      room,
      api,
      openModal,
      closeModal,
      onToast: showToast,
      onRoomChanged: async () => {
        await refreshRooms(state.activeRoomId);
        if (state.activeRoomId) await selectRoom(state.activeRoomId);
      },
      getLang: () => currentLang
    });
  };
  document.getElementById("room-worktree-pill")?.addEventListener("click", openCurrentWorktree);
  document.getElementById("btn-worktree-merge")?.addEventListener("click", openCurrentWorktree);
}

function formatRelativeRoomTime(iso, lang = currentLang) {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return lang === "en" ? "now" : "刚刚";
  if (diffSec < 3600) {
    const mins = Math.floor(diffSec / 60);
    return lang === "en" ? `${mins}m` : `${mins}分前`;
  }
  const d = new Date(ms);
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) {
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday =
    d.getFullYear() === yesterday.getFullYear() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getDate() === yesterday.getDate();
  if (isYesterday) return lang === "en" ? "1d" : "昨天";
  return `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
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

function buildStatusMascotTooltip(engine, on, st, live) {
  const disp = engineDisplay(engine, currentLang);
  const aliasLabel = disp.alias.startsWith("@") ? disp.alias : `@${disp.alias}`;
  const stateLabel = STATE_LABELS[st];
  const head = stateLabel
    ? `${disp.name} (${aliasLabel}) · ${stateLabel}${live?.taskSummary ? `：${live.taskSummary}` : ""}`
    : `${disp.name} (${aliasLabel}) · ${disp.role}`;
  const roomHint = on
    ? (currentLang === "en" ? "In current room · click to remove, right-click to @" : "已在当前房间 · 点击移出，右键 @")
    : (currentLang === "en" ? "Not in room · click to add, right-click to @" : "未加入当前房间 · 点击加入，右键 @");
  return `${head} · ${roomHint}`;
}

function syncStatusMascotsRoomState() {
  const room = activeRoom();
  const members = Array.isArray(room?.members) ? room.members : [];
  const countEl = document.getElementById("member-count");
  if (countEl) countEl.textContent = `${members.length}/${ENGINES.length}`;

  document.querySelectorAll(".status-mascot[data-engine]").forEach((btn) => {
    const id = btn.dataset.engine;
    const engine = getEngine(id);
    if (!engine) return;
    const on = members.includes(id);
    const st = liveStateOf(id);
    const live = state.agentSnapshot?.activeAgents?.find((a) => a.id === id);
    const tip = buildStatusMascotTooltip(engine, on, st, live);
    btn.classList.toggle("is-in-room", on);
    btn.setAttribute("aria-pressed", on ? "true" : "false");
    btn.setAttribute("aria-label", tip);
    btn.title = tip;
  });
}

function renderStatusMascots() {
  const host = document.getElementById("status-mascots");
  if (!host) return;
  const members = Array.isArray(activeRoom()?.members) ? activeRoom().members : [];
  host.innerHTML = ENGINES.map((engine) => {
    const on = members.includes(engine.id);
    const st = liveStateOf(engine.id);
    const disp = engineDisplay(engine, currentLang);
    const live = state.agentSnapshot?.activeAgents?.find((a) => a.id === engine.id);
    const tip = buildStatusMascotTooltip(engine, on, st, live);
    return (
      `<button class="status-mascot${on ? " is-in-room" : ""}" type="button" ` +
      `data-engine="${escapeAttr(engine.id)}" data-state="${st}" ` +
      `style="--pill-color:${engine.color};" aria-pressed="${on ? "true" : "false"}" ` +
      `aria-label="${escapeAttr(tip)}" title="${escapeAttr(tip)}">` +
      renderAvatar(engine.id, { size: 18, state: st }) +
      `<span>${escapeHtml(disp.name)}</span>` +
      `<i class="mascot-room-dot" aria-hidden="true"></i>` +
      `</button>`
    );
  }).join("");

  host.querySelectorAll(".status-mascot").forEach((btn) => {
    btn.querySelector(".avatar")?.setAttribute("data-live-avatar", "1");
    btn.addEventListener("click", () => {
      void toggleRoomMember(btn.dataset.engine);
    });
    btn.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      const engine = getEngine(btn.dataset.engine);
      if (!engine) return;
      switchTab("command");
      insertMentionAlias(engineDisplay(engine, currentLang).alias);
    });
  });

  syncStatusMascotsRoomState();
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

  const members = Array.isArray(activeRoom()?.members) ? activeRoom().members : [];
  document.querySelectorAll(".status-mascot[data-engine]").forEach((btn) => {
    const id = btn.dataset.engine;
    const st = liveStateOf(id);
    const engine = getEngine(id);
    const live = snapshot.activeAgents?.find((a) => a.id === id);
    const on = members.includes(id);
    btn.dataset.state = st;
    if (engine) {
      const tip = buildStatusMascotTooltip(engine, on, st, live);
      btn.title = tip;
      btn.setAttribute("aria-label", tip);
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
      } else if (data?.type === "approval_center") {
        approvalPanel?.applySnapshot(data);
        updateApprovalBadge(data);
        if (data.action === "created" && data.source && data.source !== "ui" && data.room?.name) {
          state.unreadRooms.add(data.roomId);
          if (data.source === "fork") {
            showToast(
              currentLang === "en"
                ? `Forked room created: ${data.room.name}`
                : `⑂ 已分叉房间：「${data.room.name}」`,
              "ok",
              3200
            );
          } else {
            showToast(
              currentLang === "en"
                ? `New task room opened by ${data.source}: ${data.room.name}`
                : `🆕 ${data.source} 新开任务房间：「${data.room.name}」`,
              "ok",
              3600
            );
          }
        }
      } else if (data?.type === "board_update") {
        boardsController?.handleSseEvent("board_update", data);
      } else if (data?.type === "room_busy") {
        syncBusyRoomIds(data.busyRoomIds);
      } else if (data?.type === "room_message" && data.message) {
        const msg = data.message;
        const isCurrentRoom = data.roomId === state.activeRoomId;
        const terminal = msg.role === "agent" && (msg.status === "completed" || msg.status === "error" || msg.status === "blocked");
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
          if (terminal) {
            state.attentionRoomIds.add(data.roomId);
            notifyTaskFinished(data.roomId, data.roomName, msg.status !== "completed");
          }
          renderRoomList();
        }
        if (terminal && (isCurrentRoom && pageHiddenOrUnfocused())) {
          notifyTaskFinished(data.roomId, data.roomName, msg.status !== "completed");
        }
        if (terminal) {
          if (!isCurrentRoom) {
            // non-active room finished: refresh list to drop running ring
            refreshFilterCounts();
          }
          // a room just became idle: normalize busy set & try to drain queued messages
          state.runningRoomIds.delete(data.roomId);
          tryDrainRoomQueue(data.roomId);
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
        if (terminal || msg.status === "pending") refreshFilterCounts();
      }
    } catch {
      // ignore
    }
  };

  eventSource.addEventListener("agent_state", handlePayload);
  eventSource.addEventListener("room_list", handlePayload);
  eventSource.addEventListener("room_message", handlePayload);
  eventSource.addEventListener("room_busy", handlePayload);
  eventSource.addEventListener("board_update", handlePayload);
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

  const dict = UI_I18N[currentLang];
  const visibleRooms = filterRoomsByStatus(state.rooms, {
    filter: state.roomFilter,
    runningRoomIds: state.runningRoomIds,
    unreadRoomIds: state.unreadRooms
  });

  if (visibleRooms.length === 0) {
    const emptyLabel = state.roomFilter === "all" ? escapeHtml(dict.filterEmpty) : escapeHtml(dict.filterEmpty);
    list.innerHTML = `<li class="room-empty muted" style="list-style:none;padding:14px 8px;text-align:center;font-size:11px;opacity:.7;">${emptyLabel}</li>`;
    refreshFilterCounts();
    return;
  }

  list.innerHTML = visibleRooms
    .map((room) => {
      const active = room.id === state.activeRoomId;
      if (active) state.unreadRooms.delete(room.id);
      const unread = !active && state.unreadRooms.has(room.id);
      const pinned = Boolean(room.pinned);
      const running = state.runningRoomIds.has(room.id);
      const attention = !active && state.attentionRoomIds.has(room.id);
      const isDefault = Boolean(room.isDefault);
      const rawClean = String(room.name || "").replace(/^🧭\s*/, "");
      const cleanName = currentLang === "en" && rawClean === "主调度室" ? "Main Command Room" : rawClean;
      const activityIso = room.lastActivityAt || room.updatedAt || room.createdAt;
      const relTime = formatRelativeRoomTime(activityIso, currentLang);
      const tip = `${cleanName} · ${room.messageCount ?? 0} ${currentLang === "en" ? "msgs" : "条消息"}${relTime ? ` · ${relTime}` : ""}${room.cwd ? `\n${room.cwd}` : ""}`;
      const pinTitle = pinned
        ? (currentLang === "en" ? "Unpin" : "取消置顶")
        : (currentLang === "en" ? "Pin" : "置顶");
      const archTitle = currentLang === "en" ? "Archive" : "归档";
      const renameTitle = currentLang === "en" ? "Rename" : "重命名";
      const deleteTitle = currentLang === "en" ? "Delete" : "删除";
      return (
        `<li class="room-item${active ? " is-active" : ""}${unread ? " has-unread" : ""}${pinned ? " is-pinned" : ""}${running ? " is-running" : ""}${attention ? " needs-attention" : ""}" data-room-id="${escapeAttr(room.id)}" title="${escapeAttr(tip)}">` +
        (pinned ? `<span class="room-item-pin" aria-hidden="true">📌</span>` : "") +
        `<span class="room-item-name">${unread ? '<i class="room-unread-dot"></i>' : ""}${escapeHtml(cleanName)}</span>` +
        `<span class="room-item-time">${escapeHtml(relTime || String(room.messageCount ?? 0))}</span>` +
        `<span class="room-item-actions">` +
        (!isDefault
          ? `<button class="icon-btn${pinned ? " is-pinned" : ""}" type="button" data-room-pin="${escapeAttr(room.id)}" title="${escapeAttr(pinTitle)}">📌</button>` +
            `<button class="icon-btn" type="button" data-room-archive="${escapeAttr(room.id)}" title="${escapeAttr(archTitle)}">📦</button>`
          : "") +
        `<button class="icon-btn" type="button" data-room-rename="${escapeAttr(room.id)}" title="${escapeAttr(renameTitle)}">✎</button>` +
        (!isDefault
          ? `<button class="icon-btn" type="button" data-room-delete="${escapeAttr(room.id)}" title="${escapeAttr(deleteTitle)}">×</button>`
          : "") +
        `</span>` +
        `</li>`
      );
    })
    .join("");

  list.querySelectorAll(".room-item").forEach((item) => {
    item.addEventListener("click", (event) => {
      if (event.target.closest("[data-room-pin], [data-room-archive], [data-room-rename], [data-room-delete]")) return;
      void selectRoom(item.dataset.roomId);
    });
  });

  list.querySelectorAll("[data-room-pin]").forEach((btn) => {
    btn.addEventListener("click", (event) => {
      event.stopPropagation();
      void toggleRoomPin(btn.dataset.roomPin);
    });
  });

  list.querySelectorAll("[data-room-archive]").forEach((btn) => {
    btn.addEventListener("click", (event) => {
      event.stopPropagation();
      void archiveRoom(btn.dataset.roomArchive);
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
  refreshFilterCounts();
}

function renderArchivedList() {
  const block = document.getElementById("archived-block");
  const count = document.getElementById("archived-count");
  const toggle = document.getElementById("btn-toggle-archived");
  const list = document.getElementById("archived-room-list");
  if (!block || !list) return;

  if (state.archivedRooms.length === 0) {
    block.hidden = true;
    list.innerHTML = "";
    return;
  }
  block.hidden = false;
  if (count) count.textContent = String(state.archivedRooms.length);
  if (toggle) toggle.setAttribute("aria-expanded", state.archivedExpanded ? "true" : "false");
  list.hidden = !state.archivedExpanded;

  if (!state.archivedExpanded) return;

  list.innerHTML = state.archivedRooms
    .map((room) => {
      const active = room.id === state.activeRoomId;
      const cleanName = String(room.name || "").replace(/^🧭\s*/, "");
      const archDate = formatRelativeRoomTime(room.archivedAt || room.lastActivityAt, currentLang);
      const restoreTitle = currentLang === "en" ? "Restore" : "恢复";
      const exportTitle = currentLang === "en" ? "Export Markdown" : "导出 Markdown";
      const deleteTitle = currentLang === "en" ? "Delete permanently" : "永久删除";
      return (
        `<li class="room-item is-archived${active ? " is-active" : ""}" data-room-id="${escapeAttr(room.id)}" title="${escapeAttr(`${cleanName}\n${room.messageCount ?? 0} 条消息`)}">` +
        `<span class="room-item-name">${escapeHtml(cleanName)}</span>` +
        `<span class="room-item-time">${escapeHtml(archDate)}</span>` +
        `<span class="room-item-actions">` +
        `<button class="icon-btn" type="button" data-room-unarchive="${escapeAttr(room.id)}" title="${escapeAttr(restoreTitle)}">↩</button>` +
        `<button class="icon-btn" type="button" data-room-export="${escapeAttr(room.id)}" title="${escapeAttr(exportTitle)}">⬇</button>` +
        `<button class="icon-btn" type="button" data-room-delete="${escapeAttr(room.id)}" title="${escapeAttr(deleteTitle)}">×</button>` +
        `</span>` +
        `</li>`
      );
    })
    .join("");

  list.querySelectorAll(".room-item").forEach((item) => {
    item.addEventListener("click", (event) => {
      if (event.target.closest("[data-room-unarchive], [data-room-export], [data-room-delete]")) return;
      void selectRoom(item.dataset.roomId);
    });
  });

  list.querySelectorAll("[data-room-unarchive]").forEach((btn) => {
    btn.addEventListener("click", (event) => {
      event.stopPropagation();
      void unarchiveRoom(btn.dataset.roomUnarchive);
    });
  });

  list.querySelectorAll("[data-room-export]").forEach((btn) => {
    btn.addEventListener("click", (event) => {
      event.stopPropagation();
      void exportRoomArchive(btn.dataset.roomExport);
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
  const forkEl = document.getElementById("room-fork-tag");
  const worktreePillEl = document.getElementById("room-worktree-pill");
  const worktreeMergeEl = document.getElementById("btn-worktree-merge");
  const cwdEl = document.getElementById("room-cwd");
  const stripEl = document.getElementById("member-strip");
  const quickEl = document.getElementById("quick-mentions");

  const banner = document.getElementById("archived-banner");
  const bannerText = document.getElementById("archived-banner-text");
  if (!room) {
    if (nameEl) nameEl.textContent = "新建房间开始协作";
    if (forkEl) forkEl.hidden = true;
    if (worktreePillEl) worktreePillEl.hidden = true;
    if (worktreeMergeEl) worktreeMergeEl.hidden = true;
    if (cwdEl) cwdEl.value = "";
    syncStatusMascotsRoomState();
    if (stripEl) stripEl.innerHTML = "";
    if (quickEl) quickEl.innerHTML = "";
    if (banner) banner.hidden = true;
    return;
  }

  if (banner) {
    if (room.archived) {
      const when = room.archivedAt ? formatRelativeRoomTime(room.archivedAt, currentLang) : "";
      if (bannerText) {
        bannerText.textContent =
          `📦 ${UI_I18N[currentLang].archivedBanner}` +
          (when ? ` · ${when}` : "") +
          (room.archiveReason ? ` (${room.archiveReason})` : "");
      }
      banner.hidden = false;
    } else {
      banner.hidden = true;
    }
  }

  const rawRoomName = String(room.name || "").replace(/^🧭\s*/, "");
  if (nameEl) nameEl.textContent = currentLang === "en" && rawRoomName === "主调度室" ? "Main Command Room" : rawRoomName;
  if (forkEl) {
    const sourceName = room.forkedFrom?.roomName;
    if (sourceName) {
      forkEl.textContent =
        currentLang === "en" ? `↳ ${UI_I18N.en.forkedFrom} ${sourceName}` : `↳ ${UI_I18N.zh.forkedFrom} ${sourceName}`;
      forkEl.hidden = false;
    } else {
      forkEl.hidden = true;
      forkEl.textContent = "";
    }
  }
  if (worktreePillEl) {
    const worktree = room.worktree;
    if (worktree?.status === "active") {
      const badgeText = formatWorktreeBadgeText(worktree, null, currentLang);
      if (badgeText) {
        worktreePillEl.textContent = badgeText;
        worktreePillEl.hidden = false;
      } else {
        worktreePillEl.hidden = true;
        worktreePillEl.textContent = "";
      }
    } else {
      worktreePillEl.hidden = true;
      worktreePillEl.textContent = "";
    }
  }
  if (worktreeMergeEl) {
    worktreeMergeEl.hidden = room.worktree?.status !== "active";
    if (!worktreeMergeEl.hidden) {
      const dict = UI_I18N[currentLang];
      worktreeMergeEl.textContent = dict.worktreeMerge;
      worktreeMergeEl.title = dict.worktreeMergeTitle;
      if (worktreePillEl && !worktreePillEl.hidden) worktreePillEl.title = dict.worktreePillTitle;
    }
  }
  if (cwdEl && document.activeElement !== cwdEl) cwdEl.value = room.cwd || "";
  renderRoomCwdAuth(room.cwd || "");
  syncStatusMascotsRoomState();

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
          `<button class="msg-action" type="button" data-msg-action="fork" data-msg-id="${escapeAttr(msg.id)}" title="${escapeAttr(currentLang === "en" ? "Fork a new room from this message" : "从这条消息分叉出新房间")}">${currentLang === "en" ? "Fork" : "分叉"}</button>` +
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
  const all = await api("/api/rooms?includeArchived=1");
  state.rooms = all.filter((r) => !r.archived);
  state.archivedRooms = all.filter((r) => r.archived);
  const keepId = preferredId || state.activeRoomId;
  const exists =
    keepId &&
    (state.rooms.some((r) => r.id === keepId) || state.archivedRooms.some((r) => r.id === keepId));
  if (exists) {
    state.activeRoomId = keepId;
  } else {
    state.activeRoomId = state.rooms[0]?.id || state.archivedRooms[0]?.id || null;
  }
  renderRoomList();
  renderArchivedList();
  renderRoomDetails();
  renderQueueTray();
  refreshFilterCounts();
}

async function toggleRoomPin(roomId) {
  const room = state.rooms.find((r) => r.id === roomId);
  if (!room) return;
  try {
    await api(`/api/rooms/${encodeURIComponent(roomId)}`, {
      method: "PATCH",
      body: { pinned: !room.pinned }
    });
    await refreshRooms(state.activeRoomId);
    showToast(room.pinned ? "已取消置顶" : "已置顶房间", "ok", 1800);
  } catch (err) {
    showToast(`操作失败：${err.message}`, "error");
  }
}

async function archiveRoom(roomId) {
  try {
    await api(`/api/rooms/${encodeURIComponent(roomId)}/archive`, {
      method: "POST",
      body: { reason: "manual" }
    });
    const wasActive = state.activeRoomId === roomId;
    await refreshRooms(wasActive ? null : state.activeRoomId);
    if (wasActive && state.activeRoomId) {
      await selectRoom(state.activeRoomId);
    }
    showToast("已归档房间（已保存 Markdown 存档）", "ok", 2600);
  } catch (err) {
    showToast(`归档失败：${err.message}`, "error");
  }
}

async function unarchiveRoom(roomId) {
  try {
    await api(`/api/rooms/${encodeURIComponent(roomId)}/unarchive`, {
      method: "POST"
    });
    await refreshRooms(roomId);
    showToast("已恢复房间到活跃列表", "ok", 2200);
  } catch (err) {
    showToast(`恢复失败：${err.message}`, "error");
  }
}

async function exportRoomArchive(roomId) {
  try {
    const res = await api(`/api/rooms/${encodeURIComponent(roomId)}/export`, {
      method: "POST"
    });
    showToast(`已导出存档：${res.fileName || "room.md"}`, "ok", 3200);
  } catch (err) {
    showToast(`导出失败：${err.message}`, "error");
  }
}

async function openRoomLifecycleModal() {
  let payload;
  try {
    payload = await api("/api/rooms/policy");
  } catch (err) {
    showToast(`读取房间策略失败：${err.message}`, "error");
    return;
  }
  const policy = payload?.policy || {};
  const stats = payload?.stats || { activeCount: state.rooms.length, archivedCount: state.archivedRooms.length };
  state.roomPolicy = policy;

  const opt = (vals, current, labelFn) =>
    vals
      .map(
        (v) =>
          `<option value="${v}"${Number(current) === v ? " selected" : ""}>${escapeHtml(labelFn(v))}</option>`
      )
      .join("");

  const runPreset = async (label, body) => {
    try {
      const res = await api("/api/rooms/maintenance", {
        method: "POST",
        body: { ...body, dryRun: false }
      });
      await refreshRooms(state.activeRoomId);
      if (state.activeRoomId) await selectRoom(state.activeRoomId);
      showToast(
        `${label}：归档 ${res.archived?.length || 0} 个，清理 ${res.purged?.length || 0} 个`,
        "ok",
        3400
      );
      closeModal();
    } catch (err) {
      showToast(`整理失败：${err.message}`, "error");
    }
  };

  openModal({
    title: "房间整理与自动归档",
    bodyHtml:
      `<div class="lifecycle-section">` +
      `<div class="lifecycle-title">当前状态</div>` +
      `<div class="lifecycle-stats">活跃房间：<strong>${stats.activeCount}</strong> 个 · 已归档：<strong>${stats.archivedCount}</strong> 个</div>` +
      (stats.archiveDir
        ? `<div class="lifecycle-path">存档目录：${escapeHtml(stats.archiveDir)}</div>`
        : "") +
      `</div>` +
      `<div class="lifecycle-section">` +
      `<div class="lifecycle-title">一键快速整理（自动保护主调度室 / 置顶 / 雷达房间）</div>` +
      `<div class="lifecycle-presets">` +
      `<button class="btn btn-ghost btn-xs" type="button" data-preset="24h">归档 24 小时前</button>` +
      `<button class="btn btn-ghost btn-xs" type="button" data-preset="3d">归档 3 天前</button>` +
      `<button class="btn btn-ghost btn-xs" type="button" data-preset="cap5">仅留最近 5 个</button>` +
      (stats.archivedCount > 0
        ? `<button class="btn modal-danger btn-xs" type="button" data-preset="purge">清空已归档 (${stats.archivedCount})</button>`
        : "") +
      `</div>` +
      `</div>` +
      `<div class="lifecycle-section">` +
      `<div class="lifecycle-title">自动归档与自动清理策略（每 30 分钟后台巡检）</div>` +
      `<div class="lifecycle-grid">` +
      `<div class="field"><label for="lc-idle-days">闲置自动归档</label><select class="input" id="lc-idle-days">${opt([0, 1, 3, 7, 14, 30], policy.autoArchiveDays, (v) => (v === 0 ? "不按天数" : `${v} 天未更新`))}</select></div>` +
      `<div class="field"><label for="lc-max-active">活跃房间上限</label><select class="input" id="lc-max-active">${opt([0, 5, 10, 15, 20, 30], policy.maxActiveRooms, (v) => (v === 0 ? "不限制" : `最多 ${v} 个`))}</select></div>` +
      `<div class="field"><label for="lc-purge-days">归档自动清理</label><select class="input" id="lc-purge-days">${opt([0, 7, 14, 30, 90], policy.autoDeleteArchivedDays, (v) => (v === 0 ? "永不自动删" : `${v} 天后清理`))}</select></div>` +
      `</div>` +
      `<div class="lifecycle-checks">` +
      `<label class="lifecycle-check"><input type="checkbox" id="lc-enabled"${policy.autoArchiveEnabled !== false ? " checked" : ""} /> 启用自动归档巡检</label>` +
      `<label class="lifecycle-check"><input type="checkbox" id="lc-export"${policy.autoExportOnArchive !== false ? " checked" : ""} /> 归档/清理前自动导出 Markdown 存档</label>` +
      `<label class="lifecycle-check"><input type="checkbox" id="lc-protect-pin"${policy.protectPinnedRooms !== false ? " checked" : ""} /> 保护置顶房间不被自动归档</label>` +
      `<label class="lifecycle-check"><input type="checkbox" id="lc-protect-radar"${policy.protectRadarRooms !== false ? " checked" : ""} /> 保护 📡 雷达监控房间不被自动归档</label>` +
      `</div>` +
      `</div>`,
    actions: [
      { label: "取消", className: "btn btn-ghost", onClick: closeModal },
      {
        label: "保存策略",
        className: "btn btn-ghost",
        onClick: async ({ bodyEl, close }) => {
          try {
            await api("/api/rooms/policy", {
              method: "PATCH",
              body: readLifecycleForm(bodyEl, false)
            });
            close();
            showToast("已保存自动归档策略", "ok");
          } catch (err) {
            showToast(`保存失败：${err.message}`, "error");
          }
        }
      },
      {
        label: "保存并立即整理",
        className: "btn btn-primary",
        onClick: async ({ bodyEl, close }) => {
          try {
            const res = await api("/api/rooms/policy", {
              method: "PATCH",
              body: readLifecycleForm(bodyEl, true)
            });
            close();
            await refreshRooms(state.activeRoomId);
            if (state.activeRoomId) await selectRoom(state.activeRoomId);
            const m = res.maintenance;
            showToast(
              `已保存并整理：归档 ${m?.archived?.length || 0} 个，清理 ${m?.purged?.length || 0} 个`,
              "ok",
              3400
            );
          } catch (err) {
            showToast(`操作失败：${err.message}`, "error");
          }
        }
      }
    ]
  });

  const bodyEl = document.getElementById("modal-body");
  bodyEl?.querySelector('[data-preset="24h"]')?.addEventListener("click", () =>
    void runPreset("归档 24h 前旧房间", { olderThanHours: 24, maxActive: 0 })
  );
  bodyEl?.querySelector('[data-preset="3d"]')?.addEventListener("click", () =>
    void runPreset("归档 3 天前旧房间", { olderThanDays: 3, maxActive: 0 })
  );
  bodyEl?.querySelector('[data-preset="cap5"]')?.addEventListener("click", () =>
    void runPreset("仅留最近 5 个房间", { olderThanDays: 0, maxActive: 5 })
  );
  bodyEl?.querySelector('[data-preset="purge"]')?.addEventListener("click", async () => {
    try {
      const res = await api("/api/rooms/purge-archived", {
        method: "POST",
        body: { exportBeforeDelete: true }
      });
      await refreshRooms(state.activeRoomId);
      if (state.activeRoomId) await selectRoom(state.activeRoomId);
      showToast(`已清空 ${res.deleted?.length || 0} 个已归档房间（已保留 MD 备份）`, "ok", 3400);
      closeModal();
    } catch (err) {
      showToast(`清空失败：${err.message}`, "error");
    }
  });
}

function readLifecycleForm(bodyEl, runNow) {
  return {
    autoArchiveEnabled: Boolean(bodyEl.querySelector("#lc-enabled")?.checked),
    autoArchiveDays: Number(bodyEl.querySelector("#lc-idle-days")?.value || 0),
    maxActiveRooms: Number(bodyEl.querySelector("#lc-max-active")?.value || 0),
    autoDeleteArchivedDays: Number(bodyEl.querySelector("#lc-purge-days")?.value || 0),
    autoExportOnArchive: Boolean(bodyEl.querySelector("#lc-export")?.checked),
    protectPinnedRooms: Boolean(bodyEl.querySelector("#lc-protect-pin")?.checked),
    protectRadarRooms: Boolean(bodyEl.querySelector("#lc-protect-radar")?.checked),
    runNow: Boolean(runNow)
  };
}

async function selectRoom(roomId) {
  state.activeRoomId = roomId;
  if (roomId) state.attentionRoomIds.delete(roomId);
  clearQuote();
  renderRoomList();
  renderRoomDetails();
  renderQueueTray();
  if (diffDrawer?.isOpen()) void diffDrawer.refresh();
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

async function forkRoomFromMessage(messageId) {
  const room = activeRoom();
  if (!room || !messageId) return;
  try {
    const forked = await api(`/api/rooms/${encodeURIComponent(room.id)}/fork`, {
      method: "POST",
      body: { upToMessageId: messageId }
    });
    await refreshRooms(forked.id);
    await selectRoom(forked.id);
    showToast(
      currentLang === "en"
        ? `Forked room created: ${forked.name}`
        : `已从该消息分叉新房间「${forked.name}」`,
      "ok",
      2800
    );
  } catch (err) {
    showToast(
      currentLang === "en" ? `Fork failed: ${err.message}` : `分叉失败：${err.message}`,
      "error"
    );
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
    syncStatusMascotsRoomState();
    const eng = getEngine(engineId);
    const dispName = eng ? engineDisplay(eng, currentLang).name : engineId;
    showToast(
      currentLang === "en"
        ? (exists ? `Removed ${dispName} from room` : `Added ${dispName} to room`)
        : (exists ? `已将 ${dispName} 移出当前房间` : `已将 ${dispName} 加入当前房间`),
      "ok",
      1800
    );
  } catch (err) {
    showToast(`更新成员失败：${err.message}`, "error");
  }
}

function normalizeRootPathForUi(p) {
  let s = String(p || "").trim().replace(/\//g, "\\");
  while (s.length > 3 && s.endsWith("\\")) s = s.slice(0, -1);
  return s.toLowerCase();
}

function isCwdAuthorized(cwd) {
  if (!state.toolEngineRoots.loaded) return null;
  if (state.toolEngineRoots.allowAllPaths) return true;
  const target = normalizeRootPathForUi(cwd);
  if (!target) return null;
  for (const r of state.toolEngineRoots.allowedRoots || []) {
    const base = normalizeRootPathForUi(r);
    if (!base) continue;
    if (target === base || target.startsWith(base.endsWith("\\") ? base : `${base}\\`)) {
      return true;
    }
  }
  return false;
}

function renderRoomCwdAuth(cwd) {
  const pill = document.getElementById("room-cwd-auth-pill");
  if (!pill) return;
  const auth = isCwdAuthorized(cwd);
  pill.classList.remove("is-ok", "is-warn");
  if (auth === null) {
    pill.textContent = currentLang === "en" ? "Checking…" : "检测授权中…";
    pill.dataset.action = "manage";
  } else if (auth) {
    pill.textContent = currentLang === "en" ? "✓ Desktop Authorized" : "✓ 桌面端已授权";
    pill.classList.add("is-ok");
    pill.dataset.action = "manage";
  } else {
    pill.textContent = currentLang === "en" ? "⚠ Allow Desktop Access" : "⚠ 未授权桌面端 · 点此放行";
    pill.classList.add("is-warn");
    pill.dataset.action = "grant";
  }
}

async function loadToolEngineRoots() {
  try {
    const res = await api("/api/tool-engine/roots");
    state.toolEngineRoots = {
      loaded: true,
      allowAllPaths: Boolean(res.allowAllPaths),
      allowedRoots: Array.isArray(res.allowedRoots) ? res.allowedRoots : []
    };
  } catch {
    state.toolEngineRoots.loaded = false;
  }
  renderRoomCwdAuth(activeRoom()?.cwd || "");
}

function openToolEngineRootsModal() {
  const renderListHtml = () => {
    const roots = state.toolEngineRoots.allowedRoots || [];
    if (!roots.length) {
      return `<p class="hint">当前没有已授权目录。</p>`;
    }
    return roots
      .map(
        (r) =>
          `<div class="roots-modal-item">` +
          `<span class="roots-modal-path" title="${escapeAttr(r)}">${escapeHtml(r)}</span>` +
          `<button class="btn btn-ghost btn-xs" type="button" data-root-remove="${escapeAttr(r)}">移除</button>` +
          `</div>`
      )
      .join("");
  };

  const defaultPath = activeRoom()?.cwd || "";
  openModal({
    title: "桌面端工具引擎目录白名单",
    bodyHtml:
      `<p class="hint" style="margin-bottom:8px;">仅放行下列目录供小缪 / 哈基米桌面端通过远程 MCP 读写；新增或修改房间工作区时自动同步，无需重启。</p>` +
      `<div class="roots-modal-list" id="roots-modal-list">${renderListHtml()}</div>` +
      `<div class="roots-modal-add">` +
      `<input class="input" id="roots-modal-input" type="text" spellcheck="false" value="${escapeAttr(isCwdAuthorized(defaultPath) === false ? defaultPath : "")}" placeholder="输入要放行的绝对路径，例如 D:\\projects\\demo" />` +
      `<button class="btn btn-primary btn-xs" type="button" id="roots-modal-add-btn">添加放行</button>` +
      `</div>`,
    actions: [{ label: "关闭", className: "btn btn-ghost", onClick: closeModal }]
  });

  const modalList = document.getElementById("roots-modal-list");
  const modalInput = document.getElementById("roots-modal-input");
  const addBtn = document.getElementById("roots-modal-add-btn");

  const bindRemoveButtons = () => {
    modalList?.querySelectorAll("[data-root-remove]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const target = btn.dataset.rootRemove;
        if (!target) return;
        try {
          const res = await api("/api/tool-engine/roots", {
            method: "DELETE",
            body: { path: target }
          });
          if (!res.ok) throw new Error(res.error || "移除失败");
          await loadToolEngineRoots();
          if (modalList) {
            modalList.innerHTML = renderListHtml();
            bindRemoveButtons();
          }
          showToast("已移除目录白名单", "ok");
        } catch (err) {
          showToast(`移除失败：${err.message}`, "error");
        }
      });
    });
  };
  bindRemoveButtons();

  const doAdd = async () => {
    const val = modalInput?.value?.trim();
    if (!val) {
      showToast("请输入目录绝对路径", "warn");
      return;
    }
    try {
      const res = await api("/api/tool-engine/roots", {
        method: "POST",
        body: { path: val }
      });
      if (!res.ok) throw new Error(res.error || "添加失败");
      await loadToolEngineRoots();
      if (modalList) {
        modalList.innerHTML = renderListHtml();
        bindRemoveButtons();
      }
      if (modalInput) modalInput.value = "";
      showToast(res.alreadyCovered ? "该目录已在白名单覆盖范围内" : "已添加并同步桌面端授权（约 2 秒生效）", "ok");
    } catch (err) {
      showToast(`添加失败：${err.message}`, "error");
    }
  };
  addBtn?.addEventListener("click", () => void doAdd());
  modalInput?.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      void doAdd();
    }
  });
}

function openNewRoomModal() {
  const fallbackCwd = activeRoom()?.cwd || "";
  const dict = UI_I18N[currentLang];
  openModal({
    title: "新建协作房间",
    bodyHtml:
      `<div class="field"><label for="new-room-name">房间名称</label>` +
      `<input class="input" id="new-room-name" type="text" placeholder="例如 前端联调室" /></div>` +
      `<div class="field"><label for="new-room-cwd">工作区目录 cwd</label>` +
      `<input class="input" id="new-room-cwd" type="text" value="${escapeAttr(fallbackCwd)}" placeholder="留空使用默认工作区" /></div>` +
      `<div class="field"><label class="lifecycle-check" for="new-room-worktree" style="cursor:pointer;">` +
      `<input type="checkbox" id="new-room-worktree" /> <span>${escapeHtml(dict.newRoomWorktreeLabel)}</span></label></div>` +
      `<div class="field" id="new-room-branch-field" hidden><label for="new-room-branch">${escapeHtml(dict.newRoomBranchLabel)}</label>` +
      `<input class="input" id="new-room-branch" type="text" spellcheck="false" placeholder="${escapeAttr(dict.newRoomBranchPlaceholder)}" autocomplete="off" /></div>`,
    actions: [
      { label: "取消", className: "btn btn-ghost", onClick: closeModal },
      {
        label: "创建房间",
        className: "btn btn-primary",
        onClick: async ({ bodyEl, close }) => {
          const name = bodyEl.querySelector("#new-room-name")?.value?.trim();
          const cwd = bodyEl.querySelector("#new-room-cwd")?.value?.trim();
          const useWorktree = Boolean(bodyEl.querySelector("#new-room-worktree")?.checked);
          const branchName = bodyEl.querySelector("#new-room-branch")?.value?.trim() || "";
          if (!name) {
            showToast("请输入房间名称", "warn");
            return;
          }
          try {
            const room = await api("/api/rooms", {
              method: "POST",
              body: {
                name,
                ...(cwd ? { cwd } : {}),
                ...(useWorktree ? { useWorktree: true, ...(branchName ? { branchName } : {}) } : {})
              }
            });
            close();
            await refreshRooms(room.id);
            await selectRoom(room.id);
            if (useWorktree && !room.worktree) {
              showToast(dict.newRoomWorktreeFailed, "warn");
            } else {
              showToast(`已创建房间「${room.name}」`, "ok");
            }
          } catch (err) {
            const prefix = useWorktree ? `${dict.newRoomWorktreeFailed}: ` : "创建失败：";
            showToast(`${prefix}${err.message}`, "error");
          }
        }
      }
    ]
  });

  const bodyEl = document.getElementById("modal-body");
  const wtToggle = bodyEl?.querySelector("#new-room-worktree");
  const branchField = bodyEl?.querySelector("#new-room-branch-field");
  if (wtToggle && branchField) {
    const syncBranchField = () => {
      branchField.hidden = !wtToggle.checked;
    };
    syncBranchField();
    wtToggle.addEventListener("change", syncBranchField);
  }
}

function openRenameRoomModal(roomId) {
  const room =
    state.rooms.find((r) => r.id === roomId) ||
    state.archivedRooms.find((r) => r.id === roomId);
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
  const room =
    state.rooms.find((r) => r.id === roomId) ||
    state.archivedRooms.find((r) => r.id === roomId);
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
  const busyNow =
    state.sendingRooms.has(room.id) ||
    state.runningRoomIds.has(room.id) ||
    activeRoomHasPendingAgent(room.id);
  const targets = parseMentionsLocal(content);
  const missing = targets.filter((id) => !room.members.includes(id));
  if (missing.length > 0) {
    showToast(`请先将 ${missing.map((id) => getEngine(id)?.name || id).join("、")} 加入当前房间`, "warn");
    return;
  }

  if (busyNow) {
    const queued = roomQueue.enqueue(room.id, {
      content,
      mode: currentDispatchMode,
      replyToId,
      replyToAuthor: state.replyTo?.author || ""
    });
    if (queued?.ok) {
      closeMentionPopup();
      input.value = "";
      autoResizeInput();
      clearQuote();
      updateComposerHint();
      renderQueueTray();
      showToast(
        currentLang === "en"
          ? "Room is busy — message added to the send queue"
          : "房间正在执行，消息已加入待发队列",
        "warn",
        2600
      );
    } else {
      showToast(queued?.error || (currentLang === "en" ? "Failed to queue message" : "加入队列失败"), "error");
    }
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
  renderQueueTray();

  state.sendingRooms.add(room.id);
  try {
    await api(`/api/rooms/${encodeURIComponent(room.id)}/send`, {
      method: "POST",
      body: { content, mode: currentDispatchMode, ...(replyToId ? { replyToId } : {}) }
    });
  } catch (err) {
    showToast(`派单失败：${err.message}`, "error");
  } finally {
    state.sendingRooms.delete(room.id);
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
    renderQueueTray();
    tryDrainRoomQueue(room.id);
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

async function openRearviewModal() {
  const isEn = currentLang === "en";
  let payload;
  try {
    payload = await api("/api/rearview?limit=20");
  } catch (err) {
    showToast(
      isEn ? `Failed to load Rearview ledger: ${err.message}` : `读取倒后镜账本失败：${err.message}`,
      "error"
    );
    return;
  }

  const stats = payload?.stats || { total: 0, ok: 0, unknown: 0, fail: 0 };
  const entries = Array.isArray(payload?.entries) ? payload.entries.slice(0, 20) : [];

  openModal({
    title: isEn ? "Rearview · Privacy-Preserving Ledger" : "倒后镜 · 零隐私足迹账本",
    bodyHtml: "",
    actions: [
      {
        label: isEn ? "Export Snapshot (.jsonl)" : "导出脱敏快照 (.jsonl)",
        className: "btn btn-primary",
        onClick: async () => {
          try {
            const frozen = await api("/api/rearview/freeze", { method: "POST" });
            const text = typeof frozen?.jsonl === "string" ? frozen.jsonl : "";
            const blob = new Blob([text], { type: "application/x-ndjson;charset=utf-8" });
            const url = URL.createObjectURL(blob);
            const link = document.createElement("a");
            link.href = url;
            link.download = `rearview-snapshot-${new Date().toISOString().slice(0, 10)}.jsonl`;
            document.body.appendChild(link);
            link.click();
            link.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            showToast(
              isEn
                ? `Exported ${Number(frozen?.count || 0)} entries locally (zero upload)`
                : `已本地导出 ${Number(frozen?.count || 0)} 条脱敏快照（零上传）`,
              "ok"
            );
          } catch (err) {
            showToast(
              isEn ? `Snapshot export failed: ${err.message}` : `导出快照失败：${err.message}`,
              "error"
            );
          }
        }
      },
      {
        label: isEn ? "Close" : "关闭",
        className: "btn btn-ghost",
        onClick: closeModal
      }
    ]
  });

  const bodyEl = document.getElementById("modal-body");
  if (!bodyEl) return;

  const summary = document.createElement("div");
  summary.style.display = "grid";
  summary.style.gridTemplateColumns = "repeat(4, minmax(0, 1fr))";
  summary.style.gap = "8px";
  summary.style.marginBottom = "12px";

  const metrics = [
    { label: isEn ? "Total" : "总计", value: Number(stats.total || 0) },
    { label: "✓", value: Number(stats.ok || 0) },
    { label: "?", value: Number(stats.unknown || 0) },
    { label: "!", value: Number(stats.fail || 0) }
  ];
  for (const item of metrics) {
    const card = document.createElement("div");
    card.style.padding = "8px 10px";
    card.style.borderRadius = "8px";
    card.style.background = "var(--surface-2, rgba(127,127,127,0.1))";
    card.style.textAlign = "center";

    const valEl = document.createElement("div");
    valEl.style.fontSize = "18px";
    valEl.style.fontWeight = "700";
    valEl.textContent = String(item.value);

    const lblEl = document.createElement("div");
    lblEl.style.fontSize = "12px";
    lblEl.style.opacity = "0.75";
    lblEl.textContent = item.label;

    card.appendChild(valEl);
    card.appendChild(lblEl);
    summary.appendChild(card);
  }
  bodyEl.appendChild(summary);

  const hint = document.createElement("p");
  hint.style.fontSize = "12px";
  hint.style.opacity = "0.75";
  hint.style.margin = "0 0 8px";
  hint.textContent = isEn
    ? "Closed-vocabulary waypoints only · zero prompts, paths, or raw errors persisted."
    : "仅记录闭集站点与状态 · 绝不落盘 prompt、路径或错误原文（最近 20 条）。";
  bodyEl.appendChild(hint);

  const listWrap = document.createElement("div");
  listWrap.style.maxHeight = "280px";
  listWrap.style.overflow = "auto";
  listWrap.style.fontFamily = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
  listWrap.style.fontSize = "12px";
  listWrap.style.display = "flex";
  listWrap.style.flexDirection = "column";
  listWrap.style.gap = "4px";

  if (entries.length === 0) {
    const empty = document.createElement("div");
    empty.style.opacity = "0.7";
    empty.style.padding = "12px 0";
    empty.textContent = isEn ? "No entries recorded yet." : "暂无足迹记录。";
    listWrap.appendChild(empty);
  } else {
    for (const entry of entries) {
      const row = document.createElement("div");
      row.style.display = "grid";
      row.style.gridTemplateColumns = "132px 92px 1fr 22px";
      row.style.gap = "8px";
      row.style.padding = "4px 6px";
      row.style.borderRadius = "6px";
      row.style.background = "var(--surface-2, rgba(127,127,127,0.08))";

      const tsEl = document.createElement("span");
      tsEl.textContent = String(entry?.ts || "");

      const idEl = document.createElement("span");
      idEl.style.opacity = "0.8";
      idEl.textContent = String(entry?.id || "");

      const chainEl = document.createElement("span");
      chainEl.style.overflow = "hidden";
      chainEl.style.textOverflow = "ellipsis";
      chainEl.style.whiteSpace = "nowrap";
      chainEl.textContent = String(entry?.chain || "");

      const statusEl = document.createElement("span");
      statusEl.style.fontWeight = "700";
      statusEl.style.textAlign = "right";
      statusEl.textContent = String(entry?.status || "?");

      row.appendChild(tsEl);
      row.appendChild(idEl);
      row.appendChild(chainEl);
      row.appendChild(statusEl);
      listWrap.appendChild(row);
    }
  }
  bodyEl.appendChild(listWrap);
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
    btn.addEventListener("click", () => {
      switchTab(btn.dataset.tab);
    });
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
    const next = currentRailMode === "mini"
      ? "auto"
      : currentRailMode === "auto"
        ? "pinned"
        : "mini";
    applyRailMode(next, true);
    showToast(
      next === "mini"
        ? (currentLang === "en" ? "Sidebar locked to mini rail (no hover expand)" : "侧边栏已固定为窄竖排（移入不展开）")
        : next === "auto"
          ? (currentLang === "en" ? "Sidebar set to hover auto-expand" : "侧边栏已切为悬停自动展开")
          : (currentLang === "en" ? "Sidebar pinned open" : "侧边栏已设为常驻展开"),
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

  document.getElementById("btn-rearview")?.addEventListener("click", () => {
    void openRearviewModal();
  });

  document.getElementById("commander-badge")?.addEventListener("click", openCommanderModal);
  document.getElementById("btn-new-room")?.addEventListener("click", openNewRoomModal);
  document.getElementById("btn-room-manage")?.addEventListener("click", () => void openRoomLifecycleModal());

  document.getElementById("btn-cmdk")?.addEventListener("click", () => {
    commandPalette?.toggle();
  });

  document.querySelectorAll("#room-filter-bar .room-filter-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      const nextFilter = chip.dataset.roomFilter || "all";
      if (!["all", "running", "unread", "pinned"].includes(nextFilter)) return;
      state.roomFilter = nextFilter;
      renderRoomList();
      refreshFilterCounts();
    });
  });

  document.getElementById("btn-toggle-archived")?.addEventListener("click", () => {
    state.archivedExpanded = !state.archivedExpanded;
    renderArchivedList();
  });
  document.getElementById("btn-unarchive-current")?.addEventListener("click", () => {
    const room = activeRoom();
    if (room?.archived) void unarchiveRoom(room.id);
  });
  document.getElementById("btn-export-current")?.addEventListener("click", () => {
    const room = activeRoom();
    if (room) void exportRoomArchive(room.id);
  });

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
      await loadToolEngineRoots();
      showToast(
        isCwdAuthorized(updated.cwd)
          ? "已更新工作区目录（已同步桌面端授权）"
          : "已更新工作区目录",
        "ok"
      );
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

  document.getElementById("room-cwd-auth-pill")?.addEventListener("click", async (event) => {
    const action = event.currentTarget?.dataset?.action || "manage";
    const room = activeRoom();
    if (action === "grant" && room?.cwd) {
      try {
        const res = await api("/api/tool-engine/roots", {
          method: "POST",
          body: { path: room.cwd }
        });
        if (!res.ok) throw new Error(res.error || "放行失败");
        await loadToolEngineRoots();
        showToast("已放行当前工作区供桌面端读写（约 2 秒生效）", "ok");
      } catch (err) {
        showToast(`放行失败：${err.message}`, "error");
      }
      return;
    }
    openToolEngineRootsModal();
  });
  document.getElementById("btn-manage-roots")?.addEventListener("click", () => {
    openToolEngineRootsModal();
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
      } else if (msgBtn.dataset.msgAction === "fork") {
        await forkRoomFromMessage(msg.id);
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
  initP1Controllers();
  initP2Controllers();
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

  // P2 Wave 2I-B: initialize approval badge from the unified approvals endpoint; degrade silently on failure.
  void (async () => {
    try {
      const snap = await api("/api/approvals");
      approvalPanel?.applySnapshot(snap);
      updateApprovalBadge(snap);
    } catch {
      // endpoint may be unavailable on older hub builds — keep the badge hidden
    }
  })();

  try {
    await refreshRooms();
    await selectRoom(state.activeRoomId);
  } catch (err) {
    showToast(`初始化房间失败：${err.message}`, "error");
  }

  await Promise.all([pollHealth(), refreshPlugins(), refreshHappyConfig(), loadToolEngineRoots()]);
  setInterval(() => void pollHealth(), 5000);
  setTimeout(() => void checkRepoUpdate(false), 3500);
}

void init();
