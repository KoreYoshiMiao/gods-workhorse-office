import assert from "node:assert/strict";
import test from "node:test";
import { createRoomQueueStore, renderQueueTray } from "../../ui/room-queue.js";

test("importing ui/room-queue.js in Node does not require window/document", () => {
  assert.equal(typeof window, "undefined");
  assert.equal(typeof document, "undefined");
  assert.equal(typeof createRoomQueueStore, "function");
  assert.equal(typeof renderQueueTray, "function");
  // Rendering without a DOM container is a no-op rather than a throw.
  assert.equal(renderQueueTray(), null);
  assert.equal(renderQueueTray({ container: null, items: [] }), null);
});

test("multi-room isolation: each room keeps its own FIFO queue", () => {
  const store = createRoomQueueStore();
  const a1 = store.enqueue("room-a", { content: "A-1" });
  const a2 = store.enqueue("room-a", { content: "A-2" });
  const b1 = store.enqueue("room-b", { content: "B-1" });

  assert.equal(a1.ok, true);
  assert.equal(a1.size, 1);
  assert.equal(a2.size, 2);
  assert.equal(b1.size, 1);

  assert.equal(store.count("room-a"), 2);
  assert.equal(store.count("room-b"), 1);
  assert.equal(store.totalCount(), 3);
  assert.deepEqual(
    store.list("room-a").map((i) => i.content),
    ["A-1", "A-2"]
  );
  assert.deepEqual(
    store.list("room-b").map((i) => i.content),
    ["B-1"]
  );

  // Shifting room-a never touches room-b.
  assert.equal(store.shiftNext("room-a").content, "A-1");
  assert.equal(store.count("room-a"), 1);
  assert.equal(store.count("room-b"), 1);
  assert.equal(store.totalCount(), 2);

  // Clearing room-a leaves room-b alone.
  store.clear("room-a");
  assert.equal(store.count("room-a"), 0);
  assert.equal(store.count("room-b"), 1);
  assert.equal(store.shiftNext("room-b").content, "B-1");
});

test("shiftNext is strict FIFO and returns null on an empty room", () => {
  const store = createRoomQueueStore();
  assert.equal(store.shiftNext("empty-room"), null);

  for (const content of ["1", "2", "3"]) store.enqueue("r", { content });
  assert.deepEqual(
    [store.shiftNext("r").content, store.shiftNext("r").content, store.shiftNext("r").content],
    ["1", "2", "3"]
  );
  assert.equal(store.shiftNext("r"), null);
  assert.equal(store.count("r"), 0);
});

test("enqueue carries reply metadata and rejects empty content / bad room id", () => {
  const store = createRoomQueueStore();
  const res = store.enqueue("r1", {
    content: "  @codex 继续  ",
    mode: "act",
    replyToId: "m-42",
    replyToAuthor: "主调度室",
  });
  assert.equal(res.ok, true);
  assert.equal(res.item.content, "@codex 继续");
  assert.equal(res.item.mode, "act");
  assert.equal(res.item.replyToId, "m-42");
  assert.equal(res.item.replyToAuthor, "主调度室");
  assert.equal(res.item.status, "queued");
  assert.ok(res.item.id);
  assert.equal(store.list("r1")[0].id, res.item.id);

  const blank = store.enqueue("r1", { content: "   " });
  assert.equal(blank.ok, false);
  assert.equal(blank.item, null);
  assert.equal(blank.size, 1);
  assert.ok(blank.error);

  const noRoom = store.enqueue("", { content: "hi" });
  assert.equal(noRoom.ok, false);
  assert.equal(noRoom.size, 0);

  // Default mode falls back to chat when omitted.
  const plain = store.enqueue("r2", { content: "hello" });
  assert.equal(plain.item.mode, "chat");
  assert.equal(plain.item.replyToId, null);
  assert.equal(plain.item.replyToAuthor, null);
});

test("remove deletes by item id and reports size", () => {
  const store = createRoomQueueStore();
  const a = store.enqueue("r", { content: "a" });
  const b = store.enqueue("r", { content: "b" });
  const c = store.enqueue("r", { content: "c" });

  const removed = store.remove("r", b.item.id);
  assert.equal(removed.ok, true);
  assert.equal(removed.removed.id, b.item.id);
  assert.equal(removed.size, 2);
  assert.deepEqual(
    store.list("r").map((i) => i.content),
    ["a", "c"]
  );

  const missing = store.remove("r", "nope");
  assert.equal(missing.ok, false);
  assert.equal(missing.removed, null);
  assert.equal(missing.size, 2);

  assert.equal(store.remove("missing-room", a.item.id).ok, false);
  assert.equal(store.remove("r", c.item.id).size, 1);
});

test("popForEdit hands the item back and removes it from the queue", () => {
  const store = createRoomQueueStore();
  const a = store.enqueue("r", { content: "edit me", replyToId: "m1" });
  store.enqueue("r", { content: "keep" });

  const popped = store.popForEdit("r", a.item.id);
  assert.ok(popped);
  assert.equal(popped.content, "edit me");
  assert.equal(popped.replyToId, "m1");
  assert.equal(popped.id, a.item.id);
  assert.equal(store.count("r"), 1);
  assert.deepEqual(
    store.list("r").map((i) => i.content),
    ["keep"]
  );

  assert.equal(store.popForEdit("r", a.item.id), null);
  assert.equal(store.popForEdit("missing-room", "x"), null);

  // The returned snapshot is detached from the store.
  const b = store.enqueue("r", { content: "second" });
  const snap = store.popForEdit("r", b.item.id);
  snap.content = "changed";
  // "keep" is still queued (only b was popped, then detached from the store).
  assert.equal(store.count("r"), 1);
  assert.equal(store.list("r")[0].content, "keep");
});

test("maxPerRoom caps the queue and rejects overflow with ok:false", () => {
  const store = createRoomQueueStore({ maxPerRoom: 2 });
  assert.equal(store.enqueue("r", { content: "1" }).ok, true);
  assert.equal(store.enqueue("r", { content: "2" }).ok, true);

  const full = store.enqueue("r", { content: "3" });
  assert.equal(full.ok, false);
  assert.equal(full.item, null);
  assert.equal(full.size, 2);
  assert.ok(full.error);
  assert.equal(store.count("r"), 2);

  // Another room still has capacity.
  assert.equal(store.enqueue("other", { content: "x" }).ok, true);

  // Freeing a slot allows a new item again.
  store.shiftNext("r");
  const again = store.enqueue("r", { content: "3" });
  assert.equal(again.ok, true);
  assert.equal(again.size, 2);

  // Default limit is 10.
  const defaultStore = createRoomQueueStore();
  for (let i = 0; i < 10; i += 1) {
    assert.equal(defaultStore.enqueue("d", { content: `i${i}` }).ok, true);
  }
  const eleventh = defaultStore.enqueue("d", { content: "i10" });
  assert.equal(eleventh.ok, false);
  assert.equal(eleventh.size, 10);
});

test("pause / resume is per room and clear resets the pause flag", () => {
  const store = createRoomQueueStore();
  assert.equal(store.isPaused("r"), false);

  store.setPaused("r", true);
  assert.equal(store.isPaused("r"), true);
  assert.equal(store.isPaused("other"), false);

  store.setPaused("r", false);
  assert.equal(store.isPaused("r"), false);

  store.setPaused("r", true);
  store.clear("r");
  assert.equal(store.isPaused("r"), false);
  assert.equal(store.isPaused("missing"), false);
});

test("clear empties a room, reports cleared count, and is safe to repeat", () => {
  const store = createRoomQueueStore();
  store.enqueue("r", { content: "a" });
  store.enqueue("r", { content: "b" });

  const res = store.clear("r");
  assert.equal(res.ok, true);
  assert.equal(res.cleared, 2);
  assert.equal(res.size, 0);
  assert.equal(store.count("r"), 0);
  assert.deepEqual(store.list("r"), []);
  assert.equal(store.totalCount(), 0);

  const again = store.clear("r");
  assert.equal(again.cleared, 0);
  assert.equal(store.clear("missing-room").cleared, 0);
});

test("list returns copies so callers cannot mutate the queue", () => {
  const store = createRoomQueueStore();
  store.enqueue("r", { content: "original" });
  const snapshot = store.list("r");
  snapshot[0].content = "hacked";
  assert.equal(store.list("r")[0].content, "original");
});

// ---------------------------------------------------------------------------
// renderQueueTray — minimal DOM stub (browser-only function, exercised in Node)
// ---------------------------------------------------------------------------

function makeFakeDom() {
  class FakeEl {
    constructor(tag) {
      this.tagName = tag;
      this.className = "";
      this.children = [];
      this.dataset = {};
      this.listeners = new Map();
      this._text = "";
      this.ownerDocument = null;
    }
    get textContent() {
      if (this.children.length === 0) return this._text;
      return this.children.map((c) => c.textContent).join("");
    }
    set textContent(v) {
      this._text = String(v);
      this.children = [];
    }
    appendChild(child) {
      this.children.push(child);
      return child;
    }
    addEventListener(type, fn) {
      this.listeners.set(type, fn);
    }
    click() {
      const fn = this.listeners.get("click");
      if (fn) fn({ type: "click" });
    }
    get classList() {
      const self = this;
      return {
        toggle(cls, force) {
          const set = new Set(self.className.split(/\s+/).filter(Boolean));
          if (force) set.add(cls);
          else set.delete(cls);
          self.className = [...set].join(" ");
        },
        contains(cls) {
          return self.className.split(/\s+/).includes(cls);
        },
      };
    }
    findAll(predicate, out = []) {
      for (const child of this.children) {
        if (predicate(child)) out.push(child);
        child.findAll(predicate, out);
      }
      return out;
    }
  }
  const doc = {
    createElement(tag) {
      const node = new FakeEl(tag);
      node.ownerDocument = doc;
      return node;
    },
  };
  const container = doc.createElement("div");
  return { doc, container };
}

test("renderQueueTray builds the agreed class names and wires callbacks", () => {
  const { container } = makeFakeDom();
  const store = createRoomQueueStore();
  store.enqueue("r", { content: "第一条", replyToAuthor: "codex" });
  store.enqueue("r", { content: "第二条" });

  const events = [];
  const tray = renderQueueTray({
    container,
    items: store.list("r"),
    paused: false,
    lang: "zh",
    onRemove: (item) => events.push(["remove", item.content]),
    onEdit: (item) => events.push(["edit", item.content]),
    onTogglePause: (next) => events.push(["pause", next]),
    onClear: () => events.push(["clear"]),
  });

  assert.ok(tray);
  assert.equal(tray.className, "queue-tray");
  assert.equal(tray.dataset.count, "2");
  assert.equal(container.children[0], tray);

  const heads = tray.findAll((n) => n.className.includes("queue-tray-head"));
  assert.equal(heads.length, 1);
  const pills = tray.findAll((n) => n.className.includes("queue-pill"));
  assert.equal(pills.length, 1);
  assert.ok(pills[0].textContent.includes("2"));

  const list = tray.findAll((n) => n.className.includes("queue-list"));
  assert.equal(list.length, 1);
  const items = tray.findAll((n) => n.className.split(/\s+/).includes("queue-item"));
  assert.equal(items.length, 2);

  const texts = tray.findAll((n) => n.className.includes("queue-item-text"));
  assert.deepEqual(
    texts.map((n) => n.textContent),
    ["第一条", "第二条"]
  );

  const actions = tray.findAll((n) => n.className.includes("queue-item-actions"));
  assert.equal(actions.length, 2);
  assert.equal(actions[0].children.length, 2);

  // Clicking the per-item buttons reports the right item.
  const firstButtons = actions[0].children;
  firstButtons[0].click();
  firstButtons[1].click();
  assert.deepEqual(events, [
    ["edit", "第一条"],
    ["remove", "第一条"],
  ]);

  // Head buttons: pause toggle (passes next paused state) and clear.
  const headButtons = heads[0].findAll((n) => n.tagName === "button");
  headButtons[0].click();
  headButtons[1].click();
  assert.deepEqual(events.slice(2), [
    ["pause", true],
    ["clear"],
  ]);
});

test("renderQueueTray reflects paused state and empty queue; english label", () => {
  const { container } = makeFakeDom();
  const tray = renderQueueTray({ container, items: [], paused: true, lang: "en" });

  assert.equal(tray.className.includes("is-paused"), true);
  const pill = tray.findAll((n) => n.className.includes("queue-pill"))[0];
  assert.equal(pill.textContent, "Paused");
  assert.equal(pill.className.includes("is-paused"), true);
  assert.equal(tray.findAll((n) => n.className.split(/\s+/).includes("queue-item")).length, 0);

  // Re-rendering replaces previous content rather than appending.
  const before = container.children.length;
  renderQueueTray({ container, items: [{ id: "x", content: "hi" }], paused: false, lang: "zh" });
  assert.equal(container.children.length, before);
  assert.equal(container.children[0].findAll((n) => n.className.includes("queue-item-text"))[0].textContent, "hi");
});
