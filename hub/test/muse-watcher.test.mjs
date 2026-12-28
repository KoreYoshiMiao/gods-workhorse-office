/**
 * MuseWatcher unit tests.
 *
 * Each test builds a throwaway MuseStudio-shaped SQLite database with
 * `node:sqlite` and a throwaway RoomStore, then exercises the passive mirror
 * contract: baseline on first boot, external task mirroring, owned-task
 * suppression, radar file sha256 change mirroring and restart persistence.
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { RoomStore } from "../lib/rooms.mjs";
import { MuseWatcher, MIRROR_MARKER } from "../lib/muse-watcher.mjs";

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createMuseDb(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE employees (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      handle TEXT NOT NULL UNIQUE
    );
    CREATE TABLE employee_tasks (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id TEXT NOT NULL,
      employee_name TEXT NOT NULL,
      employee_handle TEXT NOT NULL,
      title TEXT NOT NULL,
      prompt TEXT NOT NULL DEFAULT '',
      state TEXT NOT NULL DEFAULT 'queued',
      owner_id TEXT,
      owner_label TEXT,
      client_request_id TEXT,
      error TEXT,
      note TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      started_at INTEGER,
      ended_at INTEGER,
      rev INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE employee_files (
      employee_id TEXT NOT NULL,
      path TEXT NOT NULL,
      sha256 TEXT NOT NULL,
      size INTEGER NOT NULL,
      mtime INTEGER,
      PRIMARY KEY (employee_id, path)
    );
  `);
  db.prepare("INSERT INTO employees (id, name, handle) VALUES (?, ?, ?)").run(
    "em_1",
    "小缪 · 智囊",
    "muse-ops"
  );
  return db;
}

function insertTask(db, { title, state = "queued", handle = "muse-ops", error = null, now = Date.now() }) {
  const info = db
    .prepare(
      `INSERT INTO employee_tasks
        (employee_id, employee_name, employee_handle, title, prompt, state, error, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run("em_1", "小缪 · 智囊", handle, title, title, state, error, now, now);
  return Number(info.lastInsertRowid);
}

function upsertFile(db, { filePath, sha256, size = 100, mtime = Date.now(), employeeId = "em_1" }) {
  db.prepare(
    `INSERT INTO employee_files (employee_id, path, sha256, size, mtime)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(employee_id, path) DO UPDATE SET
       sha256 = excluded.sha256, size = excluded.size, mtime = excluded.mtime`
  ).run(employeeId, filePath, sha256, size, mtime);
}

function makeRoomStore(root) {
  const roomStore = new RoomStore({
    filePath: path.join(root, "rooms.json"),
    defaultCwd: root,
    defaultRoomName: "🧭 主调度室",
  });
  roomStore.init();
  return roomStore;
}

function makeEventBus() {
  const events = [];
  return {
    events,
    broadcastEvent(type, payload) {
      events.push({ type, payload });
    },
  };
}

function mirrorMessages(roomStore, roomName) {
  const room = roomStore.list().find((r) => r.name === roomName);
  if (!room) return { room: null, messages: [] };
  return { room, messages: roomStore.messages(room.id) };
}

function taskBubbles(messages) {
  return messages.filter((m) => m.role === "agent" && String(m.content).includes("Muse 镜像 · 任务"));
}

function fileBubbles(messages) {
  return messages.filter((m) => m.role === "agent" && String(m.content).includes("Muse 镜像 · 文件更新"));
}

test("first boot without state file only builds a baseline and skips historical tasks", async () => {
  const root = makeTempDir("agenthub-muse-test-");
  const dbPath = path.join(root, "muse.sqlite");
  const db = createMuseDb(dbPath);
  try {
    insertTask(db, { title: "历史任务 A", state: "done" });
    insertTask(db, { title: "历史任务 B", state: "done" });
    insertTask(db, { title: "历史任务 C", state: "done" });
    upsertFile(db, { filePath: "memory/2026-12-24.md", sha256: "a".repeat(64) });

    const roomStore = makeRoomStore(root);
    const eventBus = makeEventBus();
    const stateFile = path.join(root, "muse-watcher-state.json");
    const watcher = new MuseWatcher({ dbPath, stateFile, roomStore, eventBus, fallbackCwd: root });

    const before = roomStore.list().length;
    const stats = await watcher.scanOnce();

    assert.equal(stats.dbAvailable, true);
    assert.equal(stats.mirroredTasks, 0, "history tasks must not be mirrored on first boot");
    assert.equal(stats.mirroredFiles, 0, "existing files must not be mirrored on first boot");
    assert.equal(stats.skippedHistory, 4, "3 tasks + 1 file counted as skipped history");
    assert.equal(stats.roomsCreated, 0);
    assert.equal(roomStore.list().length, before, "no room should be created for a baseline-only scan");
    assert.equal(eventBus.events.length, 0);
    assert.equal(fs.existsSync(stateFile), true, "state file should be persisted");
  } finally {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("mirrors a new external task into a dedicated room", async () => {
  const root = makeTempDir("agenthub-muse-test-");
  const dbPath = path.join(root, "muse.sqlite");
  const db = createMuseDb(dbPath);
  try {
    insertTask(db, { title: "旧任务", state: "done" });

    const roomStore = makeRoomStore(root);
    const eventBus = makeEventBus();
    const stateFile = path.join(root, "muse-watcher-state.json");
    const watcher = new MuseWatcher({ dbPath, stateFile, roomStore, eventBus, fallbackCwd: root });
    await watcher.scanOnce();

    insertTask(db, { title: "外部新任务", state: "done" });
    const stats = await watcher.scanOnce();

    assert.equal(stats.mirroredTasks, 1);
    assert.equal(stats.roomsCreated, 1);
    assert.equal(stats.scanErrors, 0);

    const { room, messages } = mirrorMessages(roomStore, "📡 Muse 雷达与任务");
    assert.ok(room, "dedicated room should be created with the default name");
    const bubbles = taskBubbles(messages);
    assert.equal(bubbles.length, 1);
    assert.ok(String(bubbles[0].content).includes(MIRROR_MARKER));
    assert.ok(String(bubbles[0].content).includes("V-0002"), "task code V-0002 should appear in the bubble");

    const trigger = messages.find((m) => m.role === "user" && m.sender === "muse-watcher");
    assert.ok(trigger, "a trigger bubble should be appended");
    assert.ok(String(trigger.content).includes("V-0002"));

    const roomEvents = eventBus.events.filter((e) => e.type === "room_message");
    assert.ok(roomEvents.length >= 2, "append events should be broadcast for trigger + agent bubbles");
    assert.ok(roomEvents.every((e) => e.payload.roomId === room.id));
    assert.ok(eventBus.events.some((e) => e.type === "room_list" && e.payload.action === "created"));

    // A later unrelated file change must not re-mirror the same task.
    upsertFile(db, { filePath: "memory/2026-12-25.md", sha256: "b".repeat(64) });
    await watcher.scanOnce();
    const again = mirrorMessages(roomStore, "📡 Muse 雷达与任务");
    assert.equal(taskBubbles(again.messages).length, 1, "task bubble must not be duplicated");
  } finally {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("markOwnedTask suppresses the office's own task and counts it as skippedOwned", async () => {
  const root = makeTempDir("agenthub-muse-test-");
  const dbPath = path.join(root, "muse.sqlite");
  const db = createMuseDb(dbPath);
  try {
    insertTask(db, { title: "旧任务", state: "done" });

    const roomStore = makeRoomStore(root);
    const eventBus = makeEventBus();
    const stateFile = path.join(root, "muse-watcher-state.json");
    const watcher = new MuseWatcher({ dbPath, stateFile, roomStore, eventBus, fallbackCwd: root });
    await watcher.scanOnce();

    const seq = insertTask(db, { title: "办公室派出的任务", state: "done" });
    const code = `V-${String(seq).padStart(4, "0")}`;
    assert.equal(watcher.markOwnedTask(code), true);
    assert.equal(watcher.markOwnedTask(code), false, "marking twice should report not-new");

    const stats = await watcher.scanOnce();
    assert.equal(stats.mirroredTasks, 0);
    assert.equal(stats.skippedOwned, 1);
    assert.equal(stats.roomsCreated, 0);
    const { messages } = mirrorMessages(roomStore, "📡 Muse 雷达与任务");
    assert.equal(taskBubbles(messages).length, 0, "owned task must not be mirrored");

    // A later external task is still mirrored.
    insertTask(db, { title: "真正的外部任务", state: "done" });
    const next = await watcher.scanOnce();
    assert.equal(next.mirroredTasks, 1);
    const { messages: after } = mirrorMessages(roomStore, "📡 Muse 雷达与任务");
    assert.equal(taskBubbles(after).length, 1);
  } finally {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("mirrors radar file sha256 changes and ignores unrelated files", async () => {
  const root = makeTempDir("agenthub-muse-test-");
  const dbPath = path.join(root, "muse.sqlite");
  const db = createMuseDb(dbPath);
  try {
    upsertFile(db, { filePath: "memory/2026-12-24.md", sha256: "1".repeat(64), size: 100 });
    upsertFile(db, { filePath: "workspace/hotspot-radar/daily-brief/2026-12-24.md", sha256: "2".repeat(64), size: 200 });
    upsertFile(db, { filePath: "IDENTITY.md", sha256: "3".repeat(64), size: 10 });

    const roomStore = makeRoomStore(root);
    const eventBus = makeEventBus();
    const stateFile = path.join(root, "muse-watcher-state.json");
    const watcher = new MuseWatcher({ dbPath, stateFile, roomStore, eventBus, fallbackCwd: root });
    const baseline = await watcher.scanOnce();
    assert.equal(baseline.skippedHistory, 2, "only the two watched file paths are baselined");

    // Unchanged sha256 -> no mirror.
    upsertFile(db, { filePath: "memory/2026-12-24.md", sha256: "1".repeat(64), size: 100, mtime: Date.now() + 5_000 });
    let stats = await watcher.scanOnce();
    assert.equal(stats.mirroredFiles, 0);

    // memory daily note sha256 change -> mirrored.
    upsertFile(db, { filePath: "memory/2026-12-24.md", sha256: "4".repeat(64), size: 150 });
    stats = await watcher.scanOnce();
    assert.equal(stats.mirroredFiles, 1);
    assert.equal(stats.roomsCreated, 1);
    let { messages } = mirrorMessages(roomStore, "📡 Muse 雷达与任务");
    assert.equal(fileBubbles(messages).length, 1);
    assert.ok(fileBubbles(messages)[0].content.includes("4".repeat(64)));

    // radar daily-brief sha256 change -> mirrored.
    upsertFile(db, { filePath: "workspace/hotspot-radar/daily-brief/2026-12-24.md", sha256: "5".repeat(64), size: 260 });
    stats = await watcher.scanOnce();
    assert.equal(stats.mirroredFiles, 2);
    ({ messages } = mirrorMessages(roomStore, "📡 Muse 雷达与任务"));
    assert.equal(fileBubbles(messages).length, 2);

    // Unrelated file change -> ignored.
    upsertFile(db, { filePath: "IDENTITY.md", sha256: "6".repeat(64), size: 20 });
    stats = await watcher.scanOnce();
    assert.equal(stats.mirroredFiles, 2, "non-watched paths must be ignored");
  } finally {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("restart persists state and does not replay mirrored or historical items", async () => {
  const root = makeTempDir("agenthub-muse-test-");
  const dbPath = path.join(root, "muse.sqlite");
  const db = createMuseDb(dbPath);
  try {
    insertTask(db, { title: "历史任务", state: "done" });
    upsertFile(db, { filePath: "memory/2026-12-24.md", sha256: "a".repeat(64) });

    const stateFile = path.join(root, "muse-watcher-state.json");
    const firstRoomStore = makeRoomStore(root);
    const firstWatcher = new MuseWatcher({
      dbPath,
      stateFile,
      roomStore: firstRoomStore,
      eventBus: makeEventBus(),
      fallbackCwd: root,
    });
    await firstWatcher.scanOnce(); // baseline

    const seq = insertTask(db, { title: "重启前的外部任务", state: "done" });
    firstWatcher.markOwnedTask("V-0001"); // historical owned code
    const beforeRestart = await firstWatcher.scanOnce();
    assert.equal(beforeRestart.mirroredTasks, 1);

    const persisted = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    assert.equal(persisted.seenTaskSeq, seq);
    assert.ok(persisted.ownedTaskCodes.includes("V-0001"));
    assert.equal(persisted.seenFileHashes["memory/2026-12-24.md"].sha256, "a".repeat(64));

    // Restart: a fresh watcher + fresh RoomStore over the same state file.
    const secondRoomStore = makeRoomStore(root);
    const secondEventBus = makeEventBus();
    const secondWatcher = new MuseWatcher({
      dbPath,
      stateFile,
      roomStore: secondRoomStore,
      eventBus: secondEventBus,
      fallbackCwd: root,
    });
    const afterRestart = await secondWatcher.scanOnce();
    assert.equal(afterRestart.mirroredTasks, 0, "restart must not replay already-mirrored tasks");
    assert.equal(afterRestart.mirroredFiles, 0, "restart must not replay unchanged file hashes");
    assert.equal(afterRestart.skippedHistory, 0, "baseline must not be rebuilt when state exists");
    assert.equal(afterRestart.roomsCreated, 0, "the existing room is reused after restart");

    const { room, messages } = mirrorMessages(secondRoomStore, "📡 Muse 雷达与任务");
    assert.ok(room, "the room created before restart should be reused");
    assert.equal(taskBubbles(messages).length, 1, "only the task discovered before the restart exists");
    assert.ok(taskBubbles(messages)[0].content.includes(`V-${String(seq).padStart(4, "0")}`));

    // New task after restart is mirrored once, without replaying old bubbles.
    insertTask(db, { title: "重启后的外部任务", state: "done" });
    const afterNew = await secondWatcher.scanOnce();
    assert.equal(afterNew.mirroredTasks, 1);
    const after = mirrorMessages(secondRoomStore, "📡 Muse 雷达与任务");
    assert.equal(taskBubbles(after.messages).length, 2);
    assert.equal(after.room.id, room.id, "no extra room should be created after restart");
    // Owned historical code must still be skipped after restart.
    assert.equal(secondWatcher.ownedTaskCodes.has("V-0001"), true);
    assert.equal(
      secondWatcher.markOwnedTask("V-0001"),
      false,
      "owned task codes must survive the restart"
    );
  } finally {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("missing database is a silent no-op", async () => {
  const root = makeTempDir("agenthub-muse-test-");
  try {
    const roomStore = makeRoomStore(root);
    const watcher = new MuseWatcher({
      dbPath: path.join(root, "does-not-exist.sqlite"),
      stateFile: path.join(root, "muse-watcher-state.json"),
      roomStore,
      fallbackCwd: root,
    });
    const stats = await watcher.scanOnce();
    assert.equal(stats.dbAvailable, false);
    assert.equal(stats.mirroredTasks, 0);
    assert.equal(stats.scanErrors, 0);
    assert.equal(watcher.start(), true);
    watcher.stop();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("mirrors real Markdown blob body and emits a concise single-line file trigger", async () => {
  const root = makeTempDir("agenthub-muse-test-");
  const dbPath = path.join(root, "data", "muse.sqlite");
  const db = createMuseDb(dbPath);
  try {
    const roomStore = makeRoomStore(root);
    const eventBus = makeEventBus();
    const stateFile = path.join(root, "muse-watcher-state.json");
    const watcher = new MuseWatcher({ dbPath, stateFile, roomStore, eventBus, fallbackCwd: root });
    await watcher.scanOnce(); // baseline

    const sha = "a1b2c3d4".repeat(8);
    const markdown = "# 热点雷达日报\n\n- 要点 1：AgentHub Mesh 正文直出\n- 要点 2：消除左右重复复读";
    const blobPath = path.join(root, "employees", "em_1", "blobs", sha);
    fs.mkdirSync(path.dirname(blobPath), { recursive: true });
    fs.writeFileSync(blobPath, markdown, "utf8");

    const relPath = "workspace/hotspot-radar/daily-brief/2026-12-28.md";
    const size = Buffer.byteLength(markdown, "utf8");
    upsertFile(db, { filePath: relPath, sha256: sha, size });

    const stats = await watcher.scanOnce();
    assert.equal(stats.mirroredFiles, 1);
    assert.equal(stats.scanErrors, 0);

    const { messages } = mirrorMessages(roomStore, "📡 Muse 雷达与任务");
    const bubbles = fileBubbles(messages);
    assert.equal(bubbles.length, 1);
    assert.ok(bubbles[0].content.includes("Muse 镜像 · 文件更新"));
    assert.ok(bubbles[0].content.includes(sha));
    assert.ok(bubbles[0].content.includes("# 热点雷达日报"));
    assert.ok(bubbles[0].content.includes("AgentHub Mesh 正文直出"));

    const trigger = messages.find((m) => m.id === bubbles[0].replyToId);
    assert.ok(trigger, "trigger bubble should exist");
    assert.equal(trigger.content.includes("\n"), false, "trigger bubble must be a single line");
    assert.ok(trigger.content.includes(MIRROR_MARKER));
    assert.ok(trigger.content.includes(relPath));
    assert.ok(trigger.content.includes(`${size} 字节`));
    assert.equal(trigger.content.includes(sha), false, "trigger must not repeat sha256 metadata");
    assert.equal(trigger.content.includes("修改时间"), false, "trigger must not repeat mtime metadata");
  } finally {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("fails closed to metadata-only bubble on path traversal employee_id or missing blob", async () => {
  const root = makeTempDir("agenthub-muse-test-");
  const dbPath = path.join(root, "data", "muse.sqlite");
  const db = createMuseDb(dbPath);
  try {
    const roomStore = makeRoomStore(root);
    const eventBus = makeEventBus();
    const stateFile = path.join(root, "muse-watcher-state.json");
    const watcher = new MuseWatcher({ dbPath, stateFile, roomStore, eventBus, fallbackCwd: root });
    await watcher.scanOnce(); // baseline

    const evilSha = "e".repeat(64);
    const decoyPath = path.join(root, "evil", "blobs", evilSha);
    fs.mkdirSync(path.dirname(decoyPath), { recursive: true });
    fs.writeFileSync(decoyPath, "TOP_SECRET_SHOULD_NOT_LEAK", "utf8");

    const missingSha = "f".repeat(64);
    upsertFile(db, {
      employeeId: "../evil",
      filePath: "memory/2026-12-28.md",
      sha256: evilSha,
      size: 42,
    });
    upsertFile(db, {
      employeeId: "em_1",
      filePath: "workspace/hotspot-radar/daily-brief/2026-12-28.md",
      sha256: missingSha,
      size: 84,
    });

    const stats = await watcher.scanOnce();
    assert.equal(stats.mirroredFiles, 2);
    assert.equal(stats.scanErrors, 0);

    const { messages } = mirrorMessages(roomStore, "📡 Muse 雷达与任务");
    const bubbles = fileBubbles(messages);
    assert.equal(bubbles.length, 2);
    for (const bubble of bubbles) {
      assert.ok(bubble.content.includes("Muse 镜像 · 文件更新"));
      assert.equal(bubble.content.includes("TOP_SECRET_SHOULD_NOT_LEAK"), false);
      assert.equal(bubble.content.includes("\n\n---\n\n"), false);
    }
    assert.ok(bubbles.some((b) => b.content.includes(evilSha)));
    assert.ok(bubbles.some((b) => b.content.includes(missingSha)));
  } finally {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
