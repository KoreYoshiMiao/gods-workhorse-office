/**
 * command-palette.js — AgentHub Mesh v0.1.7 P1B
 * 状态筛选 / Ctrl+K 命令面板 / 桌面通知（纯 ES Module，可在 Node.js 直接 import）
 *
 * 设计约束：
 *  - 顶层不引用 window / document / localStorage / Notification，Node 下 import 零副作用；
 *  - 所有 DOM、事件监听、存储访问都延迟到浏览器首次调用时才创建；
 *  - 纯函数部分（filterRoomsByStatus / buildPaletteItems）不依赖 DOM，可直接单测；
 *  - 工厂部分（createCommandPalette / createDesktopNotifier）在 Node 下安全可调用。
 */

const NOTIFY_STORAGE_KEY = "agenthub-notify-enabled";

/* --------------------------------------------------------------------------
   i18n
   -------------------------------------------------------------------------- */

const I18N = {
  zh: {
    paletteTitle: "命令面板",
    placeholder: "搜索房间、动作、引擎，或输入 @ 提及…",
    empty: "没有匹配结果",
    groupAction: "快捷动作",
    groupRoom: "协作房间",
    groupArchived: "已归档房间",
    groupEngine: "引擎",
    footerMove: "↑↓ 选择",
    footerEnter: "Enter 执行",
    footerEsc: "Esc 关闭",
    closeLabel: "关闭",
    badgeArchived: "已归档",
    badgePinned: "置顶",
    badgeRunning: "运行中",
    badgeUnread: "未读",
    newRoomTitle: "新建房间",
    newRoomSub: "创建一个新的协作房间",
    refreshTitle: "刷新房间列表",
    refreshSub: "立即拉取最新的房间与消息状态",
    notifyOnTitle: "桌面通知：开启",
    notifyOffTitle: "桌面通知：关闭",
    notifyBadge: "动作",
    mentionLabel: (name) => `提及 ${name}`,
    notifyTitle: "任务完成",
    notifyBodyRoom: (name) => `房间「${name}」里的任务已完成`,
    notifyBodyEngine: (name) => `${name} 已完成当前任务`,
    notifyBodyGeneric: "当前房间的任务已完成",
  },
  en: {
    paletteTitle: "Command palette",
    placeholder: "Search rooms, actions, engines, or type @ to mention…",
    empty: "No matches",
    groupAction: "Actions",
    groupRoom: "Rooms",
    groupArchived: "Archived rooms",
    groupEngine: "Engines",
    footerMove: "↑↓ Navigate",
    footerEnter: "Enter Run",
    footerEsc: "Esc Close",
    closeLabel: "Close",
    badgeArchived: "Archived",
    badgePinned: "Pinned",
    badgeRunning: "Running",
    badgeUnread: "Unread",
    newRoomTitle: "New room",
    newRoomSub: "Create a new collaboration room",
    refreshTitle: "Refresh rooms",
    refreshSub: "Fetch the latest room and message state now",
    notifyOnTitle: "Desktop notifications: on",
    notifyOffTitle: "Desktop notifications: off",
    notifyBadge: "Action",
    mentionLabel: (name) => `Mention ${name}`,
    notifyTitle: "Task complete",
    notifyBodyRoom: (name) => `A task in "${name}" has finished`,
    notifyBodyEngine: (name) => `${name} has finished its current task`,
    notifyBodyGeneric: "A task in the current room has finished",
  },
};

function pickStrings(lang) {
  return String(lang || "").toLowerCase().startsWith("zh") ? I18N.zh : I18N.en;
}

/* --------------------------------------------------------------------------
   Small helpers
   -------------------------------------------------------------------------- */

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function toLower(value) {
  return String(value ?? "").toLowerCase();
}

function trimmed(value) {
  return String(value ?? "").trim();
}

/** 从数组 / Set / 逗号分隔字符串里读出房间 id 集合 */
function toIdSet(value) {
  const out = new Set();
  const add = (id) => {
    if (typeof id === "string" && id) out.add(id);
    else if (typeof id === "number" && Number.isFinite(id)) out.add(String(id));
  };
  if (value instanceof Set || Array.isArray(value)) {
    for (const id of value) add(id);
  } else if (typeof value === "string" && value) {
    for (const part of value.split(",")) add(part.trim());
  }
  return out;
}

/** 标签匹配分数：标题前缀 > 标题子串 > 副标题/路径子串 > 不匹配 */
function scoreItem(query, title, subtitle) {
  const q = toLower(query);
  if (!q) return 1;
  const t = toLower(title);
  const s = toLower(subtitle);
  if (t.startsWith(q)) return 3;
  if (t.includes(q)) return 2;
  if (s.includes(q)) return 1;
  return 0;
}

/** 房间是否运行中：优先显式集合，其次看房间自身标记 */
function isRoomRunning(room, runningRoomIds) {
  if (runningRoomIds && runningRoomIds.has(room.id)) return true;
  return Boolean(room.running || room.busy || room.isRunning || room.status === "running");
}

/* --------------------------------------------------------------------------
   1. filterRoomsByStatus
   -------------------------------------------------------------------------- */

/**
 * 按状态筛选房间列表（保持原排序）。
 * filter 支持 all | running | unread | pinned；
 * query 非空时对 room.name 与 room.cwd 做不区分大小写的子串匹配。
 * @param {Array<object>} rooms
 * @param {{filter?: string, runningRoomIds?: Iterable<string>, unreadRoomIds?: Iterable<string>, query?: string}} [options]
 * @returns {Array<object>}
 */
export function filterRoomsByStatus(
  rooms,
  { filter = "all", runningRoomIds = new Set(), unreadRoomIds = new Set(), query = "" } = {}
) {
  const list = Array.isArray(rooms) ? rooms : [];
  const running = toIdSet(runningRoomIds);
  const unread = toIdSet(unreadRoomIds);
  const mode = String(filter || "all").toLowerCase();
  const q = toLower(trimmed(query));

  return list.filter((room) => {
    if (!room || typeof room !== "object") return false;
    switch (mode) {
      case "running":
        if (!isRoomRunning(room, running)) return false;
        break;
      case "unread":
        if (!unread.has(room.id)) return false;
        break;
      case "pinned":
        if (!room.pinned) return false;
        break;
      case "all":
      default:
        break;
    }
    if (q) {
      const haystack = `${toLower(room.name)} ${toLower(room.cwd)}`;
      if (!haystack.includes(q)) return false;
    }
    return true;
  });
}

/* --------------------------------------------------------------------------
   2. buildPaletteItems
   -------------------------------------------------------------------------- */

const GROUP_ORDER = { action: 0, room: 1, archived: 2, engine: 3 };
const GROUP_KEY = { action: "groupAction", room: "groupRoom", archived: "groupArchived", engine: "groupEngine" };

/**
 * 组装命令面板的扁平条目数组。
 * 输出项：{ id, group, title, subtitle, badge, payload }
 * group 为 action | room | archived | engine；有 query 时按
 * 标题前缀 > 标题子串 > 副标题/路径子串 的匹配度排序。
 */
export function buildPaletteItems(
  { activeRooms = [], archivedRooms = [], engines = [], actions = [], query = "" } = {},
  { lang = "zh" } = {}
) {
  const t = pickStrings(lang);
  const q = trimmed(query);
  const candidates = [];

  // 快捷动作
  for (const action of Array.isArray(actions) ? actions : []) {
    if (!action || typeof action !== "object") continue;
    const id = action.id || `action-${candidates.length}`;
    candidates.push({
      id: String(id),
      group: "action",
      title: action.title || action.label || String(id),
      subtitle: action.subtitle || action.desc || "",
      badge: action.badge || t.groupAction,
      payload: { actionId: action.id ?? id, action },
    });
  }

  // 活跃房间
  for (const room of Array.isArray(activeRooms) ? activeRooms : []) {
    if (!room || typeof room !== "object") continue;
    const name = trimmed(room.name) || "(未命名房间)";
    let badge = "";
    if (room.running) badge = t.badgeRunning;
    else if (room.pinned) badge = t.badgePinned;
    candidates.push({
      id: `room:${room.id}`,
      group: "room",
      title: name,
      subtitle: trimmed(room.cwd) || trimmed(room.desc) || "",
      badge,
      payload: { roomId: room.id, room },
    });
  }

  // 已归档房间
  for (const room of Array.isArray(archivedRooms) ? archivedRooms : []) {
    if (!room || typeof room !== "object") continue;
    const name = trimmed(room.name) || "(未命名房间)";
    candidates.push({
      id: `archived:${room.id}`,
      group: "archived",
      title: name,
      subtitle: trimmed(room.cwd) || "",
      badge: t.badgeArchived,
      payload: { roomId: room.id, room, archived: true },
    });
  }

  // 引擎（快速 @ 提及）
  for (const engine of Array.isArray(engines) ? engines : []) {
    if (!engine || typeof engine !== "object") continue;
    const id = engine.id || engine.name || `engine-${candidates.length}`;
    const name = trimmed(engine.name) || trimmed(engine.nameEn) || String(id);
    const nameEn = trimmed(engine.nameEn) || "";
    const alias = Array.isArray(engine.aliases) && engine.aliases[0] ? engine.aliases[0] : `@${id}`;
    candidates.push({
      id: `engine:${id}`,
      group: "engine",
      title: t.mentionLabel(name),
      subtitle: [nameEn && nameEn !== name ? nameEn : "", alias, trimmed(engine.role)].filter(Boolean).join(" · "),
      badge: engine.short || "",
      payload: { engineId: id, alias, engine },
    });
  }

  if (!q) {
    // 空查询：按 group 固定顺序（action → room → archived → engine），组内保持入参顺序
    return candidates
      .map((item, index) => ({ item, index }))
      .sort((a, b) => {
        const ga = GROUP_ORDER[a.item.group] ?? 99;
        const gb = GROUP_ORDER[b.item.group] ?? 99;
        if (ga !== gb) return ga - gb;
        return a.index - b.index;
      })
      .map((entry) => entry.item);
  }

  // 有查询：按匹配度降序，其次 group 顺序，最后入参顺序
  const scoreCandidate = (item) => {
    let best = scoreItem(q, item.title, item.subtitle);
    if (item.group === "engine" && item.payload?.engine) {
      const eng = item.payload.engine;
      const altTitles = [eng.name, eng.nameEn, eng.id, eng.short].filter(Boolean);
      for (const alt of altTitles) {
        best = Math.max(best, scoreItem(q, alt, ""));
      }
      if (Array.isArray(eng.aliases)) {
        for (const alias of eng.aliases) {
          const clean = String(alias || "").replace(/^[@＠]+/, "");
          best = Math.max(best, scoreItem(q, clean, alias));
        }
      }
    }
    return best;
  };
  return candidates
    .map((item, index) => ({ item, index, score: scoreCandidate(item) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      const ga = GROUP_ORDER[a.item.group] ?? 99;
      const gb = GROUP_ORDER[b.item.group] ?? 99;
      if (ga !== gb) return ga - gb;
      return a.index - b.index;
    })
    .map((entry) => entry.item);
}

/* --------------------------------------------------------------------------
   3. createCommandPalette
   -------------------------------------------------------------------------- */

const DEFAULT_ACTIONS = [
  { id: "new-room", titleKey: "newRoomTitle", subKey: "newRoomSub" },
  { id: "refresh-rooms", titleKey: "refreshTitle", subKey: "refreshSub" },
  { id: "toggle-notify", titleKey: "notifyOnTitle", subKey: "notifySub" },
];

/**
 * 创建命令面板控制器。
 * 绑定 Ctrl+K / Cmd+K（切换）、Escape（关闭）、ArrowUp / ArrowDown（选择）、Enter（执行）。
 * @param {object} options
 * @param {() => {activeRooms?: Array, archivedRooms?: Array, engines?: Array, actions?: Array}} [options.getState]
 * @param {(roomId: string, room?: object) => void} [options.onSelectRoom]
 * @param {(alias: string, engineId: string, engine?: object) => void} [options.onQuickMention]
 * @param {(actionId: string, action: object) => void} [options.onRunAction]
 * @param {() => string} [options.getLang]
 */
export function createCommandPalette({
  getState = () => ({}),
  onSelectRoom = null,
  onQuickMention = null,
  onRunAction = null,
  getLang = () => "zh",
} = {}) {
  const state = {
    open: false,
    query: "",
    items: [],
    index: 0,
  };
  let overlay = null;
  let panel = null;
  let input = null;
  let list = null;
  let emptyEl = null;
  let bound = false;

  function currentDoc() {
    return typeof document !== "undefined" && document ? document : null;
  }

  function lang() {
    try {
      return getLang() || "zh";
    } catch {
      return "zh";
    }
  }

  function t() {
    return pickStrings(lang());
  }

  function readState() {
    let raw;
    try {
      raw = getState() || {};
    } catch {
      raw = {};
    }
    return {
      activeRooms: Array.isArray(raw.activeRooms) ? raw.activeRooms : [],
      archivedRooms: Array.isArray(raw.archivedRooms) ? raw.archivedRooms : [],
      engines: Array.isArray(raw.engines) ? raw.engines : [],
      actions: Array.isArray(raw.actions) ? raw.actions : [],
    };
  }

  /** 默认动作（新建 / 刷新 / 通知开关）排在用户动作之后；调用方同 id 的动作优先 */
  function resolveActions(rawActions) {
    const dict = t();
    const out = [];
    const seen = new Set();
    const push = (action) => {
      if (!action || typeof action.id !== "string" || !action.id) return;
      if (seen.has(action.id)) return;
      seen.add(action.id);
      out.push(action);
    };
    for (const action of rawActions) push(action);
    for (const def of DEFAULT_ACTIONS) {
      if (seen.has(def.id)) continue;
      push({
        id: def.id,
        title: dict[def.titleKey],
        subtitle: dict[def.subKey] || "",
        badge: dict.notifyBadge,
      });
    }
    return out;
  }

  function buildItems() {
    const raw = readState();
    return buildPaletteItems(
      {
        activeRooms: raw.activeRooms,
        archivedRooms: raw.archivedRooms,
        engines: raw.engines,
        actions: resolveActions(raw.actions),
        query: state.query,
      },
      { lang: lang() }
    );
  }

  function ensureDom() {
    if (overlay) return true;
    const d = currentDoc();
    if (!d || !d.body || typeof d.createElement !== "function") return false;
    const dict = t();

    overlay = d.createElement("div");
    overlay.className = "cmdk-overlay";
    overlay.hidden = true;
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-label", dict.paletteTitle);

    panel = d.createElement("div");
    panel.className = "cmdk-panel";
    panel.setAttribute("role", "document");

    const head = d.createElement("div");
    head.className = "cmdk-head";

    input = d.createElement("input");
    input.className = "cmdk-input";
    input.type = "text";
    input.setAttribute("autocomplete", "off");
    input.setAttribute("spellcheck", "false");
    input.setAttribute("placeholder", dict.placeholder);
    input.setAttribute("aria-label", dict.paletteTitle);
    head.appendChild(input);

    const closeBtn = d.createElement("button");
    closeBtn.className = "cmdk-close";
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", dict.closeLabel);
    closeBtn.textContent = "×";
    closeBtn.addEventListener("click", () => close());
    head.appendChild(closeBtn);
    panel.appendChild(head);

    list = d.createElement("div");
    list.className = "cmdk-list";
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-label", dict.paletteTitle);
    panel.appendChild(list);

    emptyEl = d.createElement("div");
    emptyEl.className = "cmdk-empty";
    emptyEl.textContent = dict.empty;
    emptyEl.hidden = true;
    panel.appendChild(emptyEl);

    const foot = d.createElement("div");
    foot.className = "cmdk-foot";
    const hints = [
      [dict.footerMove, "↑↓"],
      [dict.footerEnter, "Enter"],
      [dict.footerEsc, "Esc"],
    ];
    for (const [text, kbd] of hints) {
      const wrap = d.createElement("span");
      wrap.className = "cmdk-foot-hint";
      wrap.textContent = text;
      const kb = d.createElement("kbd");
      kb.className = "cmdk-kbd";
      kb.textContent = kbd;
      wrap.appendChild(kb);
      foot.appendChild(wrap);
    }
    panel.appendChild(foot);

    overlay.appendChild(panel);
    overlay.addEventListener("mousedown", (event) => {
      if (event.target === overlay) close();
    });

    input.addEventListener("input", () => {
      state.query = input.value || "";
      state.index = 0;
      state.items = buildItems();
      renderList();
    });

    input.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        close();
        return;
      }
      if (event.key === "ArrowDown") {
        event.preventDefault();
        moveSelection(1);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        moveSelection(-1);
        return;
      }
      if (event.key === "Enter") {
        if (event.isComposing) return;
        event.preventDefault();
        activateSelection();
      }
    });

    d.body.appendChild(overlay);
    return true;
  }

  function groupLabel(group) {
    const dict = t();
    return dict[GROUP_KEY[group]] || group;
  }

  function renderList() {
    if (!list) return;
    const d = currentDoc();
    if (!d) return;
    const dict = t();
    while (list.firstChild) list.removeChild(list.firstChild);

    if (state.items.length === 0) {
      if (emptyEl) {
        emptyEl.hidden = false;
        emptyEl.textContent = dict.empty;
      }
      return;
    }
    if (emptyEl) emptyEl.hidden = true;

    let lastGroup = null;
    state.items.forEach((item, idx) => {
      if (item.group !== lastGroup) {
        lastGroup = item.group;
        const group = d.createElement("div");
        group.className = "cmdk-group";
        group.setAttribute("role", "group");
        group.dataset.group = item.group;
        group.textContent = groupLabel(item.group);
        list.appendChild(group);
      }
      const selected = idx === state.index;
      const row = d.createElement("button");
      row.className = `cmdk-item${selected ? " is-selected" : ""}`;
      row.type = "button";
      row.dataset.id = item.id;
      row.dataset.group = item.group;
      row.dataset.index = String(idx);
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", selected ? "true" : "false");
      row.innerHTML =
        `<span class="cmdk-item-main">` +
        `<span class="cmdk-item-title">${escapeHtml(item.title)}</span>` +
        (item.subtitle ? `<span class="cmdk-item-subtitle">${escapeHtml(item.subtitle)}</span>` : "") +
        `</span>` +
        (item.badge ? `<span class="cmdk-item-badge">${escapeHtml(item.badge)}</span>` : "");
      row.addEventListener("click", () => {
        state.index = idx;
        activateSelection();
      });
      list.appendChild(row);
    });
  }

  function moveSelection(delta) {
    if (!state.items.length || !list) return;
    state.index = (state.index + delta + state.items.length) % state.items.length;
    const rows = Array.from(list.querySelectorAll(".cmdk-item"));
    rows.forEach((row, i) => {
      const selected = i === state.index;
      row.classList.toggle("is-selected", selected);
      row.setAttribute("aria-selected", selected ? "true" : "false");
      if (selected && typeof row.scrollIntoView === "function") {
        try {
          row.scrollIntoView({ block: "nearest" });
        } catch {
          // ignore scroll errors in non-DOM environments
        }
      }
    });
  }

  function invoke(item) {
    if (!item) return;
    const { payload, group } = item;
    try {
      if (group === "room" || group === "archived") {
        if (typeof onSelectRoom === "function") onSelectRoom(payload.roomId, payload.room);
      } else if (group === "engine") {
        if (typeof onQuickMention === "function") onQuickMention(payload.alias, payload.engineId, payload.engine);
      } else if (typeof onRunAction === "function") {
        onRunAction(payload.actionId ?? item.id, payload.action);
      }
    } catch {
      // 回调异常不阻断面板关闭
    } finally {
      close();
    }
  }

  function activateSelection() {
    if (!state.items.length) return;
    invoke(state.items[state.index]);
  }

  function renderAll() {
    if (!ensureDom()) return;
    const dict = t();
    input.setAttribute("placeholder", dict.placeholder);
    input.setAttribute("aria-label", dict.paletteTitle);
    if (emptyEl) emptyEl.textContent = dict.empty;
    state.items = buildItems();
    if (state.index >= state.items.length) state.index = 0;
    if (state.index < 0) state.index = 0;
    renderList();
  }

  function handleGlobalKeydown(event) {
    const isMod = event.ctrlKey || event.metaKey;
    if (isMod && !event.altKey && toLower(event.key) === "k") {
      event.preventDefault();
      toggle();
    }
  }

  function bind() {
    if (bound) return;
    const d = currentDoc();
    if (!d || typeof d.addEventListener !== "function") return;
    d.addEventListener("keydown", handleGlobalKeydown);
    bound = true;
  }

  function unbind() {
    if (!bound) return;
    const d = currentDoc();
    if (d && typeof d.removeEventListener === "function") {
      d.removeEventListener("keydown", handleGlobalKeydown);
    }
    bound = false;
  }

  function open() {
    const hasDom = ensureDom();
    state.open = true;
    state.query = "";
    state.index = 0;
    state.items = buildItems();
    if (!hasDom) return;
    overlay.hidden = false;
    overlay.classList.add("is-open");
    input.value = "";
    renderAll();
    try {
      input.focus();
    } catch {
      // ignore
    }
  }

  function close() {
    state.open = false;
    if (overlay) {
      overlay.hidden = true;
      overlay.classList.remove("is-open");
    }
  }

  function toggle() {
    if (state.open) close();
    else open();
  }

  function isOpen() {
    return Boolean(state.open);
  }

  function destroy() {
    unbind();
    if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
    overlay = null;
    panel = null;
    input = null;
    list = null;
    emptyEl = null;
    state.open = false;
  }

  // 浏览器环境立即绑定全局 Ctrl/Cmd+K；Node 下是空操作
  bind();

  return { open, close, toggle, isOpen, destroy };
}

/* --------------------------------------------------------------------------
   4. createDesktopNotifier
   -------------------------------------------------------------------------- */

function readNotifyEnabled() {
  try {
    if (typeof localStorage === "undefined" || !localStorage) return true;
    const saved = localStorage.getItem(NOTIFY_STORAGE_KEY);
    if (saved === "0" || saved === "false") return false;
    if (saved === "1" || saved === "true") return true;
  } catch {
    // 存储受限时回退默认开启
  }
  return true;
}

function writeNotifyEnabled(value) {
  try {
    if (typeof localStorage === "undefined" || !localStorage) return;
    localStorage.setItem(NOTIFY_STORAGE_KEY, value ? "1" : "0");
  } catch {
    // ignore storage restrictions
  }
}

function pageIsVisible() {
  try {
    if (typeof document === "undefined" || !document) return false;
    const hidden = document.hidden ?? document.visibilityState === "hidden";
    if (hidden) return false;
    try {
      return typeof document.hasFocus === "function" ? document.hasFocus() : true;
    } catch {
      return true;
    }
  } catch {
    return false;
  }
}

function notificationsSupported() {
  return typeof Notification !== "undefined" && Boolean(Notification) && typeof Notification === "function";
}

/**
 * 桌面通知器。
 * 开关持久化 localStorage key「agenthub-notify-enabled」，默认开启；
 * 仅当页面不可见或未聚焦时才发送通知；点击通知聚焦窗口并回调 onClickRoom(roomId)。
 * @param {object} options
 * @param {() => string} [options.getLang]
 * @param {(roomId?: string) => void} [options.onClickRoom]
 */
export function createDesktopNotifier({ getLang = () => "zh", onClickRoom = null } = {}) {
  let enabled = readNotifyEnabled();

  function t() {
    let lang = "zh";
    try {
      lang = getLang() || "zh";
    } catch {
      lang = "zh";
    }
    return pickStrings(lang);
  }

  function isEnabled() {
    return enabled;
  }

  function setEnabled(next) {
    enabled = Boolean(next);
    writeNotifyEnabled(enabled);
    return enabled;
  }

  function requestPermission() {
    if (!notificationsSupported()) return Promise.resolve("unsupported");
    try {
      if (Notification.permission === "granted") return Promise.resolve("granted");
      if (Notification.permission === "denied") return Promise.resolve("denied");
      if (typeof Notification.requestPermission !== "function") return Promise.resolve("default");
      const result = Notification.requestPermission();
      if (result && typeof result.then === "function") return result;
      return Promise.resolve(result);
    } catch {
      return Promise.resolve("default");
    }
  }

  /**
   * 通知任务完成。
   * @param {{roomId?: string, roomName?: string, engineName?: string, title?: string, body?: string, tag?: string}} [payload]
   * @returns {boolean} 是否真的发出了通知
   */
  function notifyCompletion(payload = {}) {
    if (!enabled) return false;
    // 页面可见且聚焦时不打扰
    if (pageIsVisible()) return false;
    if (!notificationsSupported()) return false;
    if (Notification.permission !== "granted") return false;

    const dict = t();
    const title = payload.title || dict.notifyTitle;
    const body =
      payload.body ||
      (payload.roomName
        ? dict.notifyBodyRoom(payload.roomName)
        : payload.engineName
          ? dict.notifyBodyEngine(payload.engineName)
          : dict.notifyBodyGeneric);

    try {
      const notification = new Notification(title, { body, tag: payload.tag || payload.roomId || "agenthub-task" });
      notification.onclick = () => {
        try {
          if (typeof window !== "undefined" && window && typeof window.focus === "function") {
            window.focus();
          }
        } catch {
          // ignore focus restrictions
        }
        try {
          if (typeof notification.close === "function") notification.close();
        } catch {
          // ignore
        }
        if (typeof onClickRoom === "function") {
          try {
            onClickRoom(payload.roomId);
          } catch {
            // ignore callback errors
          }
        }
      };
      return true;
    } catch {
      return false;
    }
  }

  return { isEnabled, setEnabled, notifyCompletion, requestPermission };
}

export default {
  filterRoomsByStatus,
  buildPaletteItems,
  createCommandPalette,
  createDesktopNotifier,
};
