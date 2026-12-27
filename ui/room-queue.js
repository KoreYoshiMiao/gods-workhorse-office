/**
 * room-queue.js — 房间消息排队引擎（纯 ES Module，可在 Node.js 里直接 import）
 *
 * 设计目标：
 *  - 每个房间一条独立的 FIFO 队列，互不串扰；
 *  - 队列项只描述「待发送内容」，轮询/发送由调用方控制；
 *  - 渲染函数只在浏览器调用，Node 下无 window/document 依赖。
 *
 * 用法：
 *   const store = createRoomQueueStore({ maxPerRoom: 10 });
 *   const res = store.enqueue(roomId, { content: "@codex 修一下", mode: "act" });
 *   const next = store.shiftNext(roomId);
 *   renderQueueTray({ container: el, items: store.list(roomId), paused: store.isPaused(roomId) });
 */

const DEFAULT_MAX_PER_ROOM = 10;
const MAX_CONTENT_LENGTH = 64_000;

const TRY_ZH = {
  title: "待发送队列",
  empty: "队列是空的",
  paused: "已暂停",
  running: "自动发送中",
  pause: "暂停",
  resume: "继续",
  sendNext: "发送下一条",
  edit: "编辑",
  remove: "移除",
  clear: "清空队列",
  pillPaused: "暂停",
  pillCount: (n) => `${n} 条`,
  replyTo: (name) => `回复 ${name}`,
  modeAct: "执行",
  modePlan: "规划",
  modeChat: "聊天",
  modeUnknown: "普通",
};

const TRY_EN = {
  title: "Send queue",
  empty: "Queue is empty",
  paused: "Paused",
  running: "Sending",
  pause: "Pause",
  resume: "Resume",
  sendNext: "Send next",
  edit: "Edit",
  remove: "Remove",
  clear: "Clear queue",
  pillPaused: "Paused",
  pillCount: (n) => `${n} item${n === 1 ? "" : "s"}`,
  replyTo: (name) => `Reply to ${name}`,
  modeAct: "Act",
  modePlan: "Plan",
  modeChat: "Chat",
  modeUnknown: "Plain",
};

function pickStrings(lang) {
  return String(lang || "").toLowerCase().startsWith("zh") ? TRY_ZH : TRY_EN;
}

function makeItemId() {
  if (typeof globalThis !== "undefined" && globalThis.crypto && typeof globalThis.crypto.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `q-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function normalizeItemId(value) {
  return typeof value === "string" && value ? value : null;
}

function normalizeRoomId(value) {
  if (typeof value === "string") return value.trim() || null;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

function cleanContent(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > MAX_CONTENT_LENGTH) return trimmed.slice(0, MAX_CONTENT_LENGTH);
  return trimmed;
}

function cleanMode(value) {
  const mode = typeof value === "string" ? value.trim() : "";
  if (!mode) return "chat";
  return mode;
}

function cleanReplyToId(value) {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

function cleanReplyToAuthor(value) {
  if (typeof value === "string" && value.trim()) return value.trim();
  return null;
}

function cleanPauseFlag(value) {
  if (value && typeof value === "object" && "paused" in value) return Boolean(value.paused);
  return Boolean(value);
}

/**
 * Create an in-memory per-room queue store.
 *
 * Every mutating call returns a plain object so the caller can inspect
 * `{ ok, ... }` without throwing.
 */
export function createRoomQueueStore({ maxPerRoom = DEFAULT_MAX_PER_ROOM } = {}) {
  const limit = Number.isFinite(Number(maxPerRoom))
    ? Math.max(1, Math.trunc(Number(maxPerRoom)))
    : DEFAULT_MAX_PER_ROOM;

  /** @type {Map<string, Array<object>>} */
  const queues = new Map();
  /** @type {Map<string, boolean>} */
  const paused = new Map();

  function ensureQueue(roomId) {
    let list = queues.get(roomId);
    if (!list) {
      list = [];
      queues.set(roomId, list);
    }
    return list;
  }

  function normalizeNewItem(item) {
    if (!item || typeof item !== "object") return { error: "消息内容不能为空" };
    const content = cleanContent(item.content);
    if (content === null) return { error: "消息内容不能为空" };
    return {
      fields: {
        content,
        mode: cleanMode(item.mode),
        replyToId: cleanReplyToId(item.replyToId),
        replyToAuthor: cleanReplyToAuthor(item.replyToAuthor),
      },
    };
  }

  function enqueue(roomId, item = {}) {
    const id = normalizeRoomId(roomId);
    if (!id) return { ok: false, item: null, size: 0, error: "房间 ID 不能为空" };
    const { fields, error } = normalizeNewItem(item);
    if (error) {
      return { ok: false, item: null, size: queues.get(id)?.length ?? 0, error };
    }
    const list = ensureQueue(id);
    if (list.length >= limit) {
      return {
        ok: false,
        item: null,
        size: list.length,
        error: `队列已满（最多 ${limit} 条）`,
      };
    }
    const entry = {
      id: makeItemId(),
      roomId: id,
      content: fields.content,
      mode: fields.mode,
      replyToId: fields.replyToId,
      replyToAuthor: fields.replyToAuthor,
      status: "queued",
      createdAt: new Date().toISOString(),
    };
    list.push(entry);
    return { ok: true, item: { ...entry }, size: list.length };
  }

  function list(roomId) {
    const id = normalizeRoomId(roomId);
    if (!id) return [];
    return (queues.get(id) ?? []).map((entry) => ({ ...entry }));
  }

  function count(roomId) {
    const id = normalizeRoomId(roomId);
    if (!id) return 0;
    return queues.get(id)?.length ?? 0;
  }

  function totalCount() {
    let total = 0;
    for (const list of queues.values()) total += list.length;
    return total;
  }

  function remove(roomId, itemId) {
    const id = normalizeRoomId(roomId);
    const target = normalizeItemId(itemId);
    if (!id || !target) return { ok: false, removed: null, size: count(id) };
    const list = queues.get(id);
    if (!list) return { ok: false, removed: null, size: 0 };
    const index = list.findIndex((entry) => entry.id === target);
    if (index === -1) return { ok: false, removed: null, size: list.length };
    const [removed] = list.splice(index, 1);
    return { ok: true, removed: { ...removed }, size: list.length };
  }

  function popForEdit(roomId, itemId) {
    const id = normalizeRoomId(roomId);
    const target = normalizeItemId(itemId);
    if (!id || !target) return null;
    const list = queues.get(id);
    if (!list) return null;
    const index = list.findIndex((entry) => entry.id === target);
    if (index === -1) return null;
    const [item] = list.splice(index, 1);
    return { ...item };
  }

  function clear(roomId) {
    const id = normalizeRoomId(roomId);
    if (!id) return { ok: false, cleared: 0, size: 0 };
    const list = queues.get(id);
    const cleared = list ? list.length : 0;
    queues.delete(id);
    paused.delete(id);
    return { ok: cleared > 0, cleared, size: 0 };
  }

  function shiftNext(roomId) {
    const id = normalizeRoomId(roomId);
    if (!id) return null;
    const list = queues.get(id);
    if (!list || list.length === 0) return null;
    const next = list.shift();
    return { ...next };
  }

  function isPaused(roomId) {
    const id = normalizeRoomId(roomId);
    if (!id) return false;
    return Boolean(paused.get(id));
  }

  function setPaused(roomId, value = true) {
    const id = normalizeRoomId(roomId);
    if (!id) return false;
    const next = cleanPauseFlag(value);
    paused.set(id, next);
    return next;
  }

  return {
    enqueue,
    list,
    count,
    totalCount,
    remove,
    popForEdit,
    clear,
    shiftNext,
    isPaused,
    setPaused,
  };
}

function el(tag, doc, className = null, text = null) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== null && text !== undefined) node.textContent = String(text);
  return node;
}

function button(doc, className, label, onClick) {
  const node = el("button", doc, className, label);
  node.type = "button";
  if (typeof onClick === "function") node.addEventListener("click", onClick);
  return node;
}

/**
 * Render the pending-message tray. Browser only (needs a real DOM container).
 * Returns the tray element so callers can re-render or query it.
 */
export function renderQueueTray({
  container,
  items = [],
  paused = false,
  lang = "zh",
  onRemove = null,
  onEdit = null,
  onTogglePause = null,
  onClear = null,
} = {}) {
  if (!container || typeof container.appendChild !== "function" || !container.ownerDocument) {
    return null;
  }
  const doc = container.ownerDocument;
  const t = pickStrings(lang);
  const list = Array.isArray(items) ? items : [];

  container.textContent = "";

  const tray = el("div", doc, "queue-tray");
  tray.classList.toggle("is-paused", Boolean(paused));
  tray.dataset.count = String(list.length);

  const head = el("div", doc, "queue-tray-head");
  const title = el("span", doc, "queue-tray-title", t.title);
  head.appendChild(title);

  const pill = el("span", doc, "queue-pill", paused ? t.pillPaused : t.pillCount(list.length));
  pill.classList.toggle("is-paused", Boolean(paused));
  head.appendChild(pill);

  head.appendChild(
    button(doc, "queue-tray-btn", paused ? t.resume : t.pause, (evt) => {
      if (typeof onTogglePause === "function") onTogglePause(!paused, evt);
    })
  );
  head.appendChild(
    button(doc, "queue-tray-btn", t.clear, (evt) => {
      if (typeof onClear === "function") onClear(evt);
    })
  );
  tray.appendChild(head);

  const listEl = el("div", doc, "queue-list");
  if (list.length === 0) {
    listEl.appendChild(el("div", doc, "queue-empty", t.empty));
  } else {
    for (const item of list) {
      const row = el("div", doc, "queue-item");
      row.dataset.itemId = item.id || "";
      if (item.roomId) row.dataset.roomId = item.roomId;

      if (item.replyToAuthor) {
        row.appendChild(el("span", doc, "queue-reply", t.replyTo(item.replyToAuthor)));
      }

      row.appendChild(el("div", doc, "queue-item-text", item.content ?? ""));

      const actions = el("div", doc, "queue-item-actions");
      actions.appendChild(
        button(doc, "queue-item-btn", t.edit, (evt) => {
          if (typeof onEdit === "function") onEdit(item, evt);
        })
      );
      actions.appendChild(
        button(doc, "queue-item-btn", t.remove, (evt) => {
          if (typeof onRemove === "function") onRemove(item, evt);
        })
      );
      row.appendChild(actions);
      listEl.appendChild(row);
    }
  }
  tray.appendChild(listEl);

  container.appendChild(tray);
  return tray;
}

export default { createRoomQueueStore, renderQueueTray };
