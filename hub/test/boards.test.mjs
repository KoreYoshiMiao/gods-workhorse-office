import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  BOARD_COLUMNS,
  SQUAD_PRESETS,
  buildBoardDispatchPrompt,
  createBoardStore,
} from "../lib/boards.mjs";

/* --------------------------------------------------------------------------
   Temp workspace helper
   -------------------------------------------------------------------------- */

function makeTempFile(prefix = "agenthub-boards-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return path.join(dir, "boards.json");
}

function cleanup(filePath) {
  try {
    fs.rmSync(path.dirname(filePath), { recursive: true, force: true });
  } catch {
    // ignore cleanup failure
  }
}

/* --------------------------------------------------------------------------
   Constants & presets
   -------------------------------------------------------------------------- */

test("BOARD_COLUMNS is the 4-column state machine in order", () => {
  assert.deepEqual([...BOARD_COLUMNS], ["todo", "doing", "review", "done"]);
});

test("SQUAD_PRESETS exposes 4 presets with pure engine IDs (no @) and Standing Orders", () => {
  assert.ok(Array.isArray(SQUAD_PRESETS));
  assert.equal(SQUAD_PRESETS.length, 4);

  const byId = new Map(SQUAD_PRESETS.map((squad) => [squad.id, squad]));
  assert.deepEqual([...byId.keys()].sort(), ["dev-squad", "research-squad", "review-squad", "solo"]);

  for (const squad of SQUAD_PRESETS) {
    assert.equal(typeof squad.engine, "string");
    assert.ok(squad.engine.length > 0);
    assert.ok(!squad.engine.includes("@"), `engine id must not carry @: ${squad.engine}`);
    assert.ok(Array.isArray(squad.standingOrders));
  }

  assert.equal(byId.get("solo").standingOrders.length, 0);

  const dev = byId.get("dev-squad");
  assert.equal(dev.engine, "codex");
  assert.ok(dev.standingOrders.some((line) => /worktree/i.test(line)));
  assert.ok(dev.standingOrders.some((line) => /main/i.test(line)));
  assert.ok(dev.standingOrders.some((line) => /测试/.test(line)));

  const review = byId.get("review-squad");
  assert.equal(review.engine, "claude");
  assert.ok(review.standingOrders.some((line) => /只读/.test(line)));
  assert.ok(review.standingOrders.some((line) => /P0/.test(line)));
  assert.ok(review.standingOrders.some((line) => /位置/.test(line)));

  const research = byId.get("research-squad");
  assert.equal(research.engine, "gemini_web");
  assert.ok(research.standingOrders.some((line) => /一手/.test(line)));
  assert.ok(research.standingOrders.some((line) => /引用/.test(line)));
  assert.ok(research.standingOrders.some((line) => /不确定/.test(line)));
});

/* --------------------------------------------------------------------------
   Default board initialization
   -------------------------------------------------------------------------- */

test("createBoardStore auto-creates the default board when the store file is missing or empty", () => {
  const filePath = makeTempFile();
  try {
    const store = createBoardStore({ filePath });
    const boards = store.listBoards();
    assert.equal(boards.length, 1);
    assert.equal(boards[0].id, "default");
    assert.equal(boards[0].name, "默认看板");
    assert.equal(boards[0].cwd, "");
    assert.deepEqual(boards[0].cards, []);
    assert.equal(store.getBoard("default").id, "default");
    assert.equal(store.getBoard("missing"), null);
  } finally {
    cleanup(filePath);
  }
});

test("createBoardStore recovers from an empty file", () => {
  const filePath = makeTempFile();
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, "", "utf8");
    const store = createBoardStore({ filePath });
    assert.equal(store.listBoards().length, 1);
    assert.equal(store.listBoards()[0].id, "default");
  } finally {
    cleanup(filePath);
  }
});

/* --------------------------------------------------------------------------
   Board & card CRUD
   -------------------------------------------------------------------------- */

test("board CRUD: createBoard / listBoards / getBoard", () => {
  const filePath = makeTempFile();
  try {
    const store = createBoardStore({ filePath });
    const created = store.createBoard({ name: "发布看板", cwd: "D:\\repo" });
    assert.ok(created.id);
    assert.equal(created.name, "发布看板");
    assert.equal(created.cwd, "D:\\repo");
    assert.deepEqual(created.cards, []);

    const ids = store.listBoards().map((board) => board.id);
    assert.ok(ids.includes("default"));
    assert.ok(ids.includes(created.id));
    assert.equal(store.getBoard(created.id).name, "发布看板");
  } finally {
    cleanup(filePath);
  }
});

test("card CRUD: createCard / listCards / getCard / updateCard / deleteCard", () => {
  const filePath = makeTempFile();
  try {
    const store = createBoardStore({ filePath });
    const card = store.createCard("default", {
      title: "实现登录页",
      description: "补齐 OAuth 登录流程",
      cwd: "D:\\repo",
      engine: "codex",
      squadPreset: "dev-squad",
      useWorktree: true,
    });
    assert.ok(card.id);
    assert.equal(card.title, "实现登录页");
    assert.equal(card.engine, "codex");
    assert.equal(card.squadPreset, "dev-squad");
    assert.equal(card.useWorktree, true);
    assert.equal(card.column, "todo");

    assert.equal(store.listCards("default").length, 1);
    assert.equal(store.getCard("default", card.id).id, card.id);
    assert.equal(store.getCard("default", "nope"), null);

    const updated = store.updateCard("default", card.id, {
      title: "实现登录页（已修订）",
      squadPreset: "review-squad",
      engine: "claude",
    });
    assert.equal(updated.title, "实现登录页（已修订）");
    assert.equal(updated.squadPreset, "review-squad");
    assert.equal(updated.engine, "claude");

    // invalid engine / squad fall back safely instead of corrupting the card
    const sanitized = store.updateCard("default", card.id, { engine: "@codex", squadPreset: "unknown" });
    assert.equal(sanitized.engine, "codex");
    assert.equal(sanitized.squadPreset, "solo");

    assert.equal(store.deleteCard("default", card.id), true);
    assert.equal(store.deleteCard("default", card.id), false);
    assert.equal(store.listCards("default").length, 0);
  } finally {
    cleanup(filePath);
  }
});

test("createCard rejects an unknown board and moveCard rejects an invalid column", () => {
  const filePath = makeTempFile();
  try {
    const store = createBoardStore({ filePath });
    assert.throws(() => store.createCard("missing", { title: "x" }), /看板不存在/);

    const card = store.createCard("default", { title: "x" });
    assert.throws(() => store.moveCard("default", card.id, "archived"), /目标列不合法/);
    assert.equal(store.getCard("default", card.id).column, "todo");
  } finally {
    cleanup(filePath);
  }
});

test("moveCard updates the column and optional extra patch", () => {
  const filePath = makeTempFile();
  try {
    const store = createBoardStore({ filePath });
    const card = store.createCard("default", { title: "修复分页" });
    const moved = store.moveCard("default", card.id, "doing", { status: "working", roomId: "room-1" });
    assert.equal(moved.column, "doing");
    assert.equal(moved.status, "working");
    assert.equal(moved.roomId, "room-1");
    assert.equal(store.findCardByRoomId("room-1").card.id, card.id);
  } finally {
    cleanup(filePath);
  }
});

/* --------------------------------------------------------------------------
   Atomic persistence & reload
   -------------------------------------------------------------------------- */

test("store persists atomically (tmp + rename) and reloads from disk", () => {
  const filePath = makeTempFile();
  try {
    const store = createBoardStore({ filePath });
    const board = store.createBoard({ name: "持久化看板", cwd: "D:\\work" });
    const card = store.createCard(board.id, {
      title: "持久化卡片",
      description: "写入磁盘",
      engine: "dsh",
      squadPreset: "research-squad",
    });

    assert.equal(fs.existsSync(filePath), true);
    const dirFiles = fs.readdirSync(path.dirname(filePath));
    assert.ok(!dirFiles.some((name) => name.includes(".tmp-")), `no tmp files should remain: ${dirFiles.join(",")}`);

    const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
    assert.equal(raw.version, 1);
    assert.ok(Array.isArray(raw.boards));
    assert.ok(raw.boards.some((b) => b.id === board.id && b.cards.some((c) => c.id === card.id)));

    // Fresh store instance must see the same data (reload from disk)
    const reloaded = createBoardStore({ filePath });
    assert.equal(reloaded.getBoard(board.id).name, "持久化看板");
    assert.equal(reloaded.getCard(board.id, card.id).title, "持久化卡片");
    assert.equal(reloaded.getCard(board.id, card.id).squadPreset, "research-squad");
  } finally {
    cleanup(filePath);
  }
});

test("a corrupted store file falls back to the default board instead of crashing", () => {
  const filePath = makeTempFile();
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, "{ not json", "utf8");
    const store = createBoardStore({ filePath });
    assert.equal(store.listBoards().length, 1);
    assert.equal(store.listBoards()[0].id, "default");
  } finally {
    cleanup(filePath);
  }
});

/* --------------------------------------------------------------------------
   buildBoardDispatchPrompt
   -------------------------------------------------------------------------- */

test("buildBoardDispatchPrompt starts with the target mention, then title + description + Standing Orders", () => {
  const board = {
    id: "default",
    name: "默认看板",
    cards: [],
  };
  const card = {
    id: "card-1",
    title: "重构登录页",
    description: "把登录表单拆成独立组件。",
    squadPreset: "dev-squad",
    column: "todo",
  };

  const prompt = buildBoardDispatchPrompt(board, card, { mentionPrefix: "@codex" });
  assert.ok(prompt.startsWith("@codex"), "prompt must start with the mention prefix");
  assert.ok(prompt.includes("重构登录页"));
  assert.ok(prompt.includes("把登录表单拆成独立组件。"));
  assert.ok(prompt.includes("Standing Orders"));
  assert.ok(prompt.includes("独立 Git Worktree 分支"));
  assert.ok(prompt.includes("严禁直推 main 分支"));

  // Board context block at the tail
  assert.ok(prompt.includes("\n\n---\n[Board context]"));
  const tail = prompt.slice(prompt.indexOf("[Board context]"));
  assert.ok(tail.includes("默认看板"));
  assert.ok(tail.includes("card-1"));
  assert.ok(tail.includes("todo"));
});

test("buildBoardDispatchPrompt escapes every @ in description / Standing Orders / board context to full-width ＠", () => {
  const board = {
    id: "default",
    name: "团队看板",
    cards: [
      { id: "other-1", title: "通知 @claude 与 @dsh", column: "todo" },
      { id: "other-2", title: "另一张 @agy", column: "review" },
      { id: "other-3", title: "已完成 @codex", column: "done" },
      { id: "card-1", title: "当前卡片", column: "todo" },
    ],
  };
  const card = {
    id: "card-1",
    title: "标题里有 @gemini_web",
    description: "描述里提到了 @claude 和 @codex，还有 ＠ 全角本身。",
    squadPreset: "review-squad",
    column: "todo",
  };

  const prompt = buildBoardDispatchPrompt(board, card, { mentionPrefix: "@claude" });
  assert.ok(prompt.startsWith("@claude"));

  // Every '@' after the leading mention must be gone.
  const body = prompt.slice("@claude".length);
  assert.equal(body.includes("@"), false, `unexpected raw @ in prompt body: ${body}`);

  assert.ok(body.includes("标题里有 ＠gemini_web"));
  assert.ok(body.includes("描述里提到了 ＠claude 和 ＠codex"));
  assert.ok(body.includes("通知 ＠claude 与 ＠dsh"));
  assert.ok(body.includes("另一张 ＠agy"));

  // done cards are excluded from the "other unfinished cards" list
  assert.equal(prompt.includes("已完成"), false);

  // the tail block itself carries no raw @
  const tail = prompt.slice(prompt.indexOf("[Board context]"));
  assert.equal(tail.includes("@"), false);
});

test("buildBoardDispatchPrompt includes at most 8 other unfinished cards in [Board context]", () => {
  const cards = [];
  for (let i = 0; i < 12; i++) {
    cards.push({ id: `other-${i}`, title: `其他卡片 ${i}`, column: i % 3 === 0 ? "todo" : i % 3 === 1 ? "doing" : "review" });
  }
  cards.push({ id: "current", title: "当前卡片", column: "todo" });
  const board = { id: "default", name: "大看板", cards };
  const card = cards[cards.length - 1];

  const prompt = buildBoardDispatchPrompt(board, card, { mentionPrefix: "@dsh" });
  const tail = prompt.slice(prompt.indexOf("[Board context]"));
  const listed = tail.split("\n").filter((line) => line.trim().startsWith("- ") && line.includes("·") && !line.includes("卡片:") && !line.includes("看板:"));
  assert.equal(listed.length, 8);
  assert.equal(tail.includes("其他卡片 8"), false);
  assert.equal(tail.includes("其他卡片 7"), true);
});

test("buildBoardDispatchPrompt works without a mention prefix and omits Standing Orders for solo", () => {
  const prompt = buildBoardDispatchPrompt(
    { id: "default", name: "默认看板", cards: [] },
    { id: "c1", title: "简单任务", description: "说明", squadPreset: "solo", column: "todo" },
    {}
  );
  assert.ok(prompt.startsWith("## 简单任务"));
  assert.equal(prompt.includes("Standing Orders"), false);
  assert.ok(prompt.includes("[Board context]"));
});

/* --------------------------------------------------------------------------
   Room dispatch hooks
   -------------------------------------------------------------------------- */

test("onRoomDispatchStarted marks the matching card as working", () => {
  const filePath = makeTempFile();
  try {
    const store = createBoardStore({ filePath });
    const card = store.createCard("default", { title: "执行中卡片" });
    store.moveCard("default", card.id, "doing", { roomId: "room-42" });

    const started = store.onRoomDispatchStarted("room-42");
    assert.equal(started.status, "working");
    assert.equal(started.column, "doing");
    assert.equal(started.error, "");
    assert.equal(store.onRoomDispatchStarted("room-unknown"), null);
  } finally {
    cleanup(filePath);
  }
});

test("onRoomDispatchSettled: doing + ok moves the card to review with status stopped", () => {
  const filePath = makeTempFile();
  try {
    const store = createBoardStore({ filePath });
    const card = store.createCard("default", { title: "完成任务" });
    store.moveCard("default", card.id, "doing", { roomId: "room-1", status: "working" });

    const settled = store.onRoomDispatchSettled("room-1", { ok: true, needsApproval: false, error: null });
    assert.equal(settled.column, "review");
    assert.equal(settled.status, "stopped");
    assert.equal(settled.error, "");
    assert.ok(settled.settledAt);
    assert.equal(store.getCard("default", card.id).column, "review");
  } finally {
    cleanup(filePath);
  }
});

test("onRoomDispatchSettled: needsApproval marks needsYou and keeps the card in doing", () => {
  const filePath = makeTempFile();
  try {
    const store = createBoardStore({ filePath });
    const card = store.createCard("default", { title: "待审批任务" });
    store.moveCard("default", card.id, "doing", { roomId: "room-2", status: "working" });

    const settled = store.onRoomDispatchSettled("room-2", { ok: false, needsApproval: true, error: null });
    assert.equal(settled.column, "doing");
    assert.equal(settled.status, "needsYou");
    assert.equal(settled.error, "");
  } finally {
    cleanup(filePath);
  }
});

test("onRoomDispatchSettled: failure keeps the card in doing and writes status error + error text", () => {
  const filePath = makeTempFile();
  try {
    const store = createBoardStore({ filePath });
    const card = store.createCard("default", { title: "失败任务" });
    store.moveCard("default", card.id, "doing", { roomId: "room-3", status: "working" });

    const settled = store.onRoomDispatchSettled("room-3", { ok: false, needsApproval: false, error: "引擎超时" });
    assert.equal(settled.column, "doing");
    assert.equal(settled.status, "error");
    assert.equal(settled.error, "引擎超时");
  } finally {
    cleanup(filePath);
  }
});

test("onRoomDispatchSettled: unknown room is a no-op returning null", () => {
  const filePath = makeTempFile();
  try {
    const store = createBoardStore({ filePath });
    assert.equal(store.onRoomDispatchSettled("room-missing", { ok: true }), null);
  } finally {
    cleanup(filePath);
  }
});

test("dispatch hooks survive a store reload", () => {
  const filePath = makeTempFile();
  try {
    const store = createBoardStore({ filePath });
    const card = store.createCard("default", { title: "持久化流转" });
    store.moveCard("default", card.id, "doing", { roomId: "room-9" });
    store.onRoomDispatchStarted("room-9");
    store.onRoomDispatchSettled("room-9", { ok: true });

    const reloaded = createBoardStore({ filePath });
    const found = reloaded.findCardByRoomId("room-9");
    assert.ok(found);
    assert.equal(found.card.column, "review");
    assert.equal(found.card.status, "stopped");
    assert.equal(found.board.id, "default");
  } finally {
    cleanup(filePath);
  }
});
