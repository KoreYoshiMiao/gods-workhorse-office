import assert from "node:assert/strict";
import test from "node:test";

import {
  buildPaletteItems,
  createCommandPalette,
  createDesktopNotifier,
  filterRoomsByStatus,
} from "../../ui/command-palette.js";

/* --------------------------------------------------------------------------
   Fixtures
   -------------------------------------------------------------------------- */

function makeRooms() {
  return [
    { id: "r1", name: "Alpha 前端联调", cwd: "D:\\work\\frontend", pinned: true },
    { id: "r2", name: "Beta 后端接口", cwd: "D:\\work\\api", pinned: false },
    { id: "r3", name: "Gamma 发布检查", cwd: "D:\\work\\release", pinned: true },
    { id: "r4", name: "Delta 数据迁移", cwd: "C:\\data\\migrate", pinned: false },
  ];
}

const ENGINES = [
  { id: "codex", name: "Codex", nameEn: "Codex", short: "CDX", aliases: ["@codex"], role: "写码" },
  { id: "dsh", name: "大肥鱼", nameEn: "DSH", short: "DSH", aliases: ["@dsh"], role: "中文问答" },
  { id: "muse-ops", name: "小缪", nameEn: "Muse", short: "MUSE", aliases: ["@小缪"], role: "调研" },
];

const ACTIONS = [
  { id: "new-room", title: "新建房间", subtitle: "创建一个新的协作房间", badge: "动作" },
  { id: "open-diff", title: "打开 Diff 抽屉", subtitle: "查看当前房间的变更", badge: "动作" },
];

/* --------------------------------------------------------------------------
   Module surface (Node import must not touch window/document)
   -------------------------------------------------------------------------- */

test("importing ui/command-palette.js in Node requires no window/document", () => {
  assert.equal(typeof window, "undefined");
  assert.equal(typeof document, "undefined");
  assert.equal(typeof filterRoomsByStatus, "function");
  assert.equal(typeof buildPaletteItems, "function");
  assert.equal(typeof createCommandPalette, "function");
  assert.equal(typeof createDesktopNotifier, "function");
});

/* --------------------------------------------------------------------------
   filterRoomsByStatus
   -------------------------------------------------------------------------- */

test("filterRoomsByStatus: all keeps every room in original order", () => {
  const rooms = makeRooms();
  const out = filterRoomsByStatus(rooms);
  assert.deepEqual(out.map((r) => r.id), ["r1", "r2", "r3", "r4"]);
  // same order as input, same object identity
  assert.equal(out[0], rooms[0]);
});

test("filterRoomsByStatus: running uses runningRoomIds and keeps order", () => {
  const rooms = makeRooms();
  const out = filterRoomsByStatus(rooms, {
    filter: "running",
    runningRoomIds: new Set(["r3", "r1"]),
  });
  // order follows the input list, not the set iteration order
  assert.deepEqual(out.map((r) => r.id), ["r1", "r3"]);
});

test("filterRoomsByStatus: running falls back to room.running flags", () => {
  const rooms = [
    { id: "a", name: "A", cwd: "", running: true },
    { id: "b", name: "B", cwd: "", running: false },
    { id: "c", name: "C", cwd: "", status: "running" },
  ];
  const out = filterRoomsByStatus(rooms, { filter: "running" });
  assert.deepEqual(out.map((r) => r.id), ["a", "c"]);
});

test("filterRoomsByStatus: unread uses unreadRoomIds", () => {
  const rooms = makeRooms();
  const out = filterRoomsByStatus(rooms, {
    filter: "unread",
    unreadRoomIds: new Set(["r2", "r4"]),
  });
  assert.deepEqual(out.map((r) => r.id), ["r2", "r4"]);
  // no unread ids -> empty
  assert.deepEqual(filterRoomsByStatus(rooms, { filter: "unread" }), []);
});

test("filterRoomsByStatus: pinned uses room.pinned", () => {
  const rooms = makeRooms();
  const out = filterRoomsByStatus(rooms, { filter: "pinned" });
  assert.deepEqual(out.map((r) => r.id), ["r1", "r3"]);
});

test("filterRoomsByStatus: query matches room.name case-insensitively and keeps order", () => {
  const rooms = makeRooms();
  const out = filterRoomsByStatus(rooms, { query: "ALPHA" });
  assert.deepEqual(out.map((r) => r.id), ["r1"]);
  const beta = filterRoomsByStatus(rooms, { query: "beta" });
  assert.deepEqual(beta.map((r) => r.id), ["r2"]);
  const none = filterRoomsByStatus(rooms, { query: "不存在的房间" });
  assert.deepEqual(none, []);
});

test("filterRoomsByStatus: query also matches room.cwd case-insensitively", () => {
  const rooms = makeRooms();
  const out = filterRoomsByStatus(rooms, { query: "d:\\work\\" });
  assert.deepEqual(out.map((r) => r.id), ["r1", "r2", "r3"]);
  const api = filterRoomsByStatus(rooms, { query: "API" });
  assert.deepEqual(api.map((r) => r.id), ["r2"]);
});

test("filterRoomsByStatus: query composes with status filters", () => {
  const rooms = makeRooms();
  const out = filterRoomsByStatus(rooms, {
    filter: "pinned",
    query: "release",
  });
  assert.deepEqual(out.map((r) => r.id), ["r3"]);

  const running = filterRoomsByStatus(rooms, {
    filter: "running",
    runningRoomIds: new Set(["r1", "r2"]),
    query: "api",
  });
  assert.deepEqual(running.map((r) => r.id), ["r2"]);
});

test("filterRoomsByStatus: tolerates empty / malformed input", () => {
  assert.deepEqual(filterRoomsByStatus(undefined), []);
  assert.deepEqual(filterRoomsByStatus(null, { filter: "running" }), []);
  assert.deepEqual(
    filterRoomsByStatus([{ id: "x", name: "X" }, null, "bad"], { filter: "all" }).map((r) => r.id),
    ["x"]
  );
});

/* --------------------------------------------------------------------------
   buildPaletteItems
   -------------------------------------------------------------------------- */

test("buildPaletteItems: empty query -> flat list ordered action/room/archived/engine, input order kept", () => {
  const rooms = makeRooms();
  const items = buildPaletteItems({
    activeRooms: rooms.slice(0, 2),
    archivedRooms: [rooms[3]],
    engines: ENGINES,
    actions: ACTIONS,
    query: "",
  });

  assert.equal(Array.isArray(items), true);
  assert.deepEqual(
    items.map((i) => i.group),
    ["action", "action", "room", "room", "archived", "engine", "engine", "engine"]
  );
  // default output order: actions first in input order
  assert.deepEqual(items.filter((i) => i.group === "action").map((i) => i.id), ["new-room", "open-diff"]);
  // rooms keep their input order and are prefixed to avoid collisions
  assert.deepEqual(items.filter((i) => i.group === "room").map((i) => i.id), ["room:r1", "room:r2"]);
  assert.deepEqual(items.filter((i) => i.group === "archived").map((i) => i.id), ["archived:r4"]);
  assert.deepEqual(
    items.filter((i) => i.group === "engine").map((i) => i.id),
    ["engine:codex", "engine:dsh", "engine:muse-ops"]
  );
  // every item has the documented shape
  for (const item of items) {
    assert.deepEqual(Object.keys(item).sort(), ["badge", "group", "id", "payload", "subtitle", "title"]);
  }
});

test("buildPaletteItems: query ranks title prefix > title substring > subtitle/path substring", () => {
  const items = buildPaletteItems({
    activeRooms: [
      { id: "r-title-sub", name: "xxcodex room", cwd: "D:\\plain" },
      { id: "r-path", name: "Plain room", cwd: "D:\\work\\codex" },
    ],
    archivedRooms: [{ id: "r-arch", name: "old codex", cwd: "D:\\work" }],
    engines: [{ id: "codex", name: "Codex", short: "CDX", aliases: ["@codex"], role: "写码" }],
    actions: [{ id: "codex-action", title: "Codex 动作", subtitle: "", badge: "动作" }],
    query: "codex",
  });

  // prefix matches first (title prefix); the two prefix matches keep input order
  // (actions are pushed before engines), then title-substring, then path-substring
  assert.deepEqual(
    items.map((i) => i.id),
    ["codex-action", "engine:codex", "room:r-title-sub", "archived:r-arch", "room:r-path"]
  );
  assert.equal(items.length, 5);
});

test("buildPaletteItems: query matches archived rooms by name and by cwd", () => {
  const byName = buildPaletteItems({
    archivedRooms: [{ id: "old-1", name: "历史归档室", cwd: "D:\\old" }],
    query: "归档",
  });
  assert.deepEqual(byName.map((i) => i.id), ["archived:old-1"]);
  assert.equal(byName[0].payload.archived, true);

  const byCwd = buildPaletteItems({
    archivedRooms: [{ id: "old-2", name: "Another", cwd: "E:\\legacy\\project" }],
    query: "legacy",
  });
  assert.deepEqual(byCwd.map((i) => i.id), ["archived:old-2"]);
});

test("buildPaletteItems: actions and engines participate in query matching", () => {
  const items = buildPaletteItems({
    activeRooms: makeRooms(),
    engines: ENGINES,
    actions: ACTIONS,
    query: "diff",
  });
  assert.deepEqual(items.map((i) => i.id), ["open-diff"]);
  assert.equal(items[0].group, "action");

  const engineMatch = buildPaletteItems({ engines: ENGINES, query: "codex" });
  assert.deepEqual(engineMatch.map((i) => i.id), ["engine:codex"]);
  const aliasMatch = buildPaletteItems({ engines: ENGINES, query: "muse" });
  assert.ok(aliasMatch.some((i) => i.id === "engine:muse-ops"));
  const roleMatch = buildPaletteItems({ engines: ENGINES, query: "中文问答" });
  assert.deepEqual(roleMatch.map((i) => i.id), ["engine:dsh"]);
});

test("buildPaletteItems: query that matches nothing returns []", () => {
  const items = buildPaletteItems({
    activeRooms: makeRooms(),
    engines: ENGINES,
    actions: ACTIONS,
    query: "zzz-no-such-thing",
  });
  assert.deepEqual(items, []);
});

test("buildPaletteItems: empty inputs do not throw", () => {
  assert.deepEqual(buildPaletteItems(), []);
  assert.deepEqual(buildPaletteItems({ query: "x" }), []);
  assert.deepEqual(buildPaletteItems({ activeRooms: [], archivedRooms: [], engines: [], actions: [] }), []);
});

test("buildPaletteItems: room badges reflect running / pinned state", () => {
  const items = buildPaletteItems({
    activeRooms: [
      { id: "r-run", name: "Running room", cwd: "", running: true, pinned: true },
      { id: "r-pin", name: "Pinned room", cwd: "", pinned: true },
      { id: "r-plain", name: "Plain room", cwd: "" },
    ],
  });
  const byId = Object.fromEntries(items.map((i) => [i.id, i]));
  assert.equal(byId["room:r-run"].badge, "运行中");
  assert.equal(byId["room:r-pin"].badge, "置顶");
  assert.equal(byId["room:r-plain"].badge, "");
});

test("buildPaletteItems: English locale switches labels", () => {
  const items = buildPaletteItems(
    {
      activeRooms: [{ id: "r1", name: "Alpha", cwd: "D:\\x" }],
      archivedRooms: [{ id: "r2", name: "Old", cwd: "D:\\old" }],
      engines: [{ id: "codex", name: "Codex", short: "CDX", aliases: ["@codex"] }],
      actions: [{ id: "a1", title: "Do it" }],
    },
    { lang: "en" }
  );
  assert.equal(items.find((i) => i.id === "room:r1").badge, "");
  assert.equal(items.find((i) => i.id === "archived:r2").badge, "Archived");
  assert.equal(items.find((i) => i.id === "engine:codex").title, "Mention Codex");
  assert.equal(items.find((i) => i.id === "a1").badge, "Actions");
});

/* --------------------------------------------------------------------------
   createCommandPalette — Node-safe behaviour only
   -------------------------------------------------------------------------- */

test("createCommandPalette: returns the controller surface and is Node-safe without DOM", () => {
  const palette = createCommandPalette({
    getState: () => ({ activeRooms: makeRooms(), engines: ENGINES, actions: ACTIONS }),
    getLang: () => "zh",
  });
  for (const key of ["open", "close", "toggle", "isOpen", "destroy"]) {
    assert.equal(typeof palette[key], "function", `${key} should be a function`);
  }
  assert.equal(palette.isOpen(), false);
  // No document in Node: must not throw, state still toggles.
  palette.open();
  assert.equal(palette.isOpen(), true);
  palette.close();
  assert.equal(palette.isOpen(), false);
  palette.toggle();
  assert.equal(palette.isOpen(), true);
  palette.toggle();
  assert.equal(palette.isOpen(), false);
  palette.destroy();
  assert.equal(palette.isOpen(), false);
});

/* --------------------------------------------------------------------------
   createDesktopNotifier — Node-safe behaviour only
   -------------------------------------------------------------------------- */

test("createDesktopNotifier: defaults on, toggles, and never throws without Notification", async () => {
  // Node 22+ 暴露只读的 globalThis.localStorage，默认回退开启且在受限时不得抛错
  assert.equal(typeof document, "undefined");
  assert.equal(typeof Notification, "undefined");
  const notifier = createDesktopNotifier({
    getLang: () => "zh",
    onClickRoom: () => {},
  });
  for (const key of ["isEnabled", "setEnabled", "notifyCompletion", "requestPermission"]) {
    assert.equal(typeof notifier[key], "function", `${key} should be a function`);
  }
  assert.equal(notifier.isEnabled(), true);

  assert.equal(notifier.setEnabled(false), false);
  assert.equal(notifier.isEnabled(), false);
  assert.equal(notifier.setEnabled(true), true);
  assert.equal(notifier.isEnabled(), true);

  // No Notification API -> no notification, no throw.
  assert.equal(notifier.notifyCompletion({ roomId: "r1", roomName: "Alpha" }), false);
  assert.equal(await notifier.requestPermission(), "unsupported");
});

/* --------------------------------------------------------------------------
   Browser-path smoke tests — minimal in-file DOM / Notification fakes.
   These do not replace a real browser check; they pin the interaction logic:
   Ctrl/Cmd+K, ArrowUp/Down, Enter, Escape, click, and notification gating.
   -------------------------------------------------------------------------- */

function installDom() {
  const makeClassList = () => {
    const set = new Set();
    return {
      set,
      add(...names) {
        names.forEach((n) => set.add(n));
      },
      remove(...names) {
        names.forEach((n) => set.delete(n));
      },
      toggle(name, force) {
        const on = force === undefined ? !set.has(name) : Boolean(force);
        if (on) set.add(name);
        else set.delete(name);
        return on;
      },
      contains(name) {
        return set.has(name);
      },
    };
  };

  const makeElement = (tag) => {
    const el = {
      tagName: String(tag).toUpperCase(),
      children: [],
      parentNode: null,
      dataset: {},
      attributes: {},
      listeners: new Map(),
      hidden: false,
      value: "",
      focused: false,
      _text: "",
      _html: "",
      classList: makeClassList(),
      get className() {
        return [...el.classList.set].join(" ");
      },
      set className(v) {
        el.classList.set.clear();
        String(v)
          .split(/\s+/)
          .filter(Boolean)
          .forEach((n) => el.classList.set.add(n));
      },
      appendChild(child) {
        child.parentNode = el;
        el.children.push(child);
        return child;
      },
      removeChild(child) {
        const i = el.children.indexOf(child);
        if (i !== -1) el.children.splice(i, 1);
        child.parentNode = null;
        return child;
      },
      get firstChild() {
        return el.children[0] || null;
      },
      setAttribute(name, value) {
        el.attributes[name] = String(value);
      },
      getAttribute(name) {
        return Object.prototype.hasOwnProperty.call(el.attributes, name) ? el.attributes[name] : null;
      },
      addEventListener(type, fn) {
        if (!el.listeners.has(type)) el.listeners.set(type, []);
        el.listeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const arr = el.listeners.get(type) || [];
        const i = arr.indexOf(fn);
        if (i !== -1) arr.splice(i, 1);
      },
      dispatch(type, event = {}) {
        for (const fn of el.listeners.get(type) || []) fn(event);
      },
      focus() {
        el.focused = true;
      },
      scrollIntoView() {},
      querySelectorAll(sel) {
        const out = [];
        const cls = sel.startsWith(".") ? sel.slice(1) : null;
        const walk = (node) => {
          for (const child of node.children) {
            if (cls && child.classList.contains(cls)) out.push(child);
            walk(child);
          }
        };
        walk(el);
        return out;
      },
      get textContent() {
        return el._text;
      },
      set textContent(v) {
        el._text = String(v);
      },
      get innerHTML() {
        return el._html;
      },
      set innerHTML(v) {
        el._html = String(v);
      },
    };
    return el;
  };

  const docListeners = new Map();
  const body = makeElement("body");
  const doc = {
    body,
    createElement: (tag) => makeElement(tag),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const arr = docListeners.get(type) || [];
      const i = arr.indexOf(fn);
      if (i !== -1) arr.splice(i, 1);
    },
    dispatch(type, event = {}) {
      for (const fn of docListeners.get(type) || []) fn(event);
    },
    hidden: false,
    hasFocus: () => true,
  };
  return { doc, body, docListeners };
}

test("createCommandPalette: Ctrl+K / arrows / Enter / Escape with a fake DOM", async (t) => {
  const { doc, body, docListeners } = installDom();
  const prevDoc = globalThis.document;
  globalThis.document = doc;
  t.after(() => {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  });

  const rooms = [
    { id: "r1", name: "Alpha 前端", cwd: "D:\\work\\frontend", pinned: true },
    { id: "r2", name: "Beta 后端", cwd: "D:\\work\\api" },
  ];
  const engines = [{ id: "codex", name: "Codex", short: "CDX", aliases: ["@codex"], role: "写码" }];
  const calls = { room: null, mention: null, action: null };

  const palette = createCommandPalette({
    getState: () => ({ activeRooms: rooms, engines, actions: [] }),
    onSelectRoom: (id) => {
      calls.room = id;
    },
    onQuickMention: (alias) => {
      calls.mention = alias;
    },
    onRunAction: (id) => {
      calls.action = id;
    },
    getLang: () => "zh",
  });

  const ctrlK = { key: "k", ctrlKey: true, metaKey: false, altKey: false, preventDefault() {} };
  doc.dispatch("keydown", ctrlK);
  assert.equal(palette.isOpen(), true);
  assert.ok((docListeners.get("keydown") || []).length > 0, "global keydown handler bound");

  const overlay = body.children.find((c) => c.classList.contains("cmdk-overlay"));
  assert.ok(overlay, "overlay mounted");
  assert.equal(overlay.hidden, false);
  const input = overlay.querySelectorAll(".cmdk-input")[0];
  assert.ok(input, "input exists");
  assert.ok(input.focused, "input focused on open");

  // Rendered: default actions (new-room / refresh-rooms / toggle-notify) + rooms + engine
  let rows = overlay.querySelectorAll(".cmdk-item");
  assert.equal(rows.length, 3 + 2 + 1);
  assert.ok(overlay.querySelectorAll(".cmdk-group").length >= 3, "groups rendered");
  assert.equal(rows[0].dataset.id, "new-room");
  assert.equal(rows[0].classList.contains("is-selected"), true);

  // ArrowDown moves selection; Enter activates the selected action and closes
  input.dispatch("keydown", { key: "ArrowDown", preventDefault() {} });
  rows = overlay.querySelectorAll(".cmdk-item");
  assert.equal(rows[0].classList.contains("is-selected"), false);
  assert.equal(rows[1].classList.contains("is-selected"), true);
  input.dispatch("keydown", { key: "Enter", isComposing: false, preventDefault() {} });
  assert.equal(calls.action, "refresh-rooms");
  assert.equal(palette.isOpen(), false, "closes after activation");

  // query narrows to one room, Enter selects it
  palette.open();
  assert.equal(palette.isOpen(), true);
  input.value = "前端";
  input.dispatch("input", {});
  rows = overlay.querySelectorAll(".cmdk-item");
  assert.equal(rows.length, 1);
  input.dispatch("keydown", { key: "Enter", isComposing: false, preventDefault() {} });
  assert.equal(calls.room, "r1");

  // engine quick mention via click
  palette.open();
  input.value = "codex";
  input.dispatch("input", {});
  const engineRow = overlay.querySelectorAll(".cmdk-item").find((r) => r.dataset.id === "engine:codex");
  assert.ok(engineRow, "engine row present");
  engineRow.dispatch("click", {});
  assert.equal(calls.mention, "@codex");

  // unmatched query -> empty state
  palette.open();
  input.value = "zzzz";
  input.dispatch("input", {});
  assert.equal(overlay.querySelectorAll(".cmdk-item").length, 0);
  assert.equal(overlay.querySelectorAll(".cmdk-empty")[0].hidden, false);

  // Escape closes
  input.dispatch("keydown", { key: "Escape", preventDefault() {} });
  assert.equal(palette.isOpen(), false);
  assert.equal(overlay.hidden, true);

  // Cmd+K toggles open on macOS
  doc.dispatch("keydown", { key: "k", ctrlKey: false, metaKey: true, altKey: false, preventDefault() {} });
  assert.equal(palette.isOpen(), true);
  palette.destroy();
  assert.equal(body.children.length, 0, "overlay removed on destroy");
});

test("createDesktopNotifier: gating, persistence and click handling with fakes", async (t) => {
  const { doc } = installDom();
  const prevDoc = globalThis.document;
  const prevNotification = globalThis.Notification;
  const prevWindow = globalThis.window;
  const prevStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

  const store = new Map();
  const fakeStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };

  const emitted = [];
  class FakeNotification {
    constructor(title, options) {
      this.title = title;
      this.options = options;
      this.onclick = null;
      emitted.push(this);
    }
    close() {}
  }
  FakeNotification.permission = "granted";
  FakeNotification.requestPermission = () => Promise.resolve("granted");

  const focusCalls = [];
  globalThis.document = doc;
  globalThis.Notification = FakeNotification;
  globalThis.window = {
    focus() {
      focusCalls.push(1);
    },
  };
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    writable: true,
    value: fakeStorage,
  });

  t.after(() => {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
    if (prevNotification === undefined) delete globalThis.Notification;
    else globalThis.Notification = prevNotification;
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
    if (prevStorage) Object.defineProperty(globalThis, "localStorage", prevStorage);
    else delete globalThis.localStorage;
  });

  const clicked = [];
  const notifier = createDesktopNotifier({ getLang: () => "zh", onClickRoom: (id) => clicked.push(id) });

  // default on, persisted under the documented localStorage key
  assert.equal(notifier.isEnabled(), true);
  assert.equal(fakeStorage.getItem("agenthub-notify-enabled"), null);

  // visible + focused -> suppressed
  doc.hidden = false;
  doc.hasFocus = () => true;
  assert.equal(notifier.notifyCompletion({ roomId: "r1", roomName: "Alpha" }), false);
  assert.equal(emitted.length, 0);

  // hidden -> fires; click focuses window and reports the room
  doc.hidden = true;
  assert.equal(notifier.notifyCompletion({ roomId: "r1", roomName: "Alpha" }), true);
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].options.tag, "r1");
  assert.ok(emitted[0].options.body.includes("Alpha"));
  emitted[0].onclick();
  assert.equal(focusCalls.length, 1);
  assert.deepEqual(clicked, ["r1"]);

  // visible but unfocused -> fires
  doc.hidden = false;
  doc.hasFocus = () => false;
  assert.equal(notifier.notifyCompletion({ roomId: "r2" }), true);

  // toggling off persists to localStorage and suppresses notifications
  notifier.setEnabled(false);
  assert.equal(fakeStorage.getItem("agenthub-notify-enabled"), "0");
  assert.equal(notifier.notifyCompletion({ roomId: "r2" }), false);
  notifier.setEnabled(true);
  assert.equal(fakeStorage.getItem("agenthub-notify-enabled"), "1");

  // permission denied -> suppressed
  FakeNotification.permission = "denied";
  assert.equal(notifier.notifyCompletion({ roomId: "r1" }), false);
  FakeNotification.permission = "granted";

  // persisted "0" is restored as disabled by a fresh notifier
  store.set("agenthub-notify-enabled", "0");
  const restored = createDesktopNotifier({ getLang: () => "en" });
  assert.equal(restored.isEnabled(), false);
});
