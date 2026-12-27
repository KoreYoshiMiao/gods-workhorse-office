import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { RoomError, RoomStore } from "../lib/rooms.mjs";

function makeTempStore() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agenthub-rooms-test-"));
  const filePath = path.join(root, "rooms.json");
  const archiveDir = path.join(root, "archives");
  const store = new RoomStore({
    filePath,
    defaultCwd: root,
    archiveDir,
  });
  return { root, filePath, archiveDir, store };
}

function setTimes(store, id, { createdAt, updatedAt, archivedAt }) {
  const room = store.get(id);
  if (createdAt) room.createdAt = createdAt;
  if (updatedAt) room.updatedAt = updatedAt;
  if (archivedAt !== undefined) room.archivedAt = archivedAt;
}

test("list keeps default room first, then pinned, then latest activity desc", async () => {
  const { root, store } = makeTempStore();
  try {
    store.init();
    const defaultRoom = store.list()[0];
    const oldActive = store.create({ name: "Old Task", cwd: root });
    const midPinned = store.create({ name: "Pinned Mid", cwd: root, pinned: true });
    const newestActive = store.create({ name: "Newest Active", cwd: root });
    const newestPinned = store.create({ name: "Pinned New", cwd: root, pinned: true });

    setTimes(store, defaultRoom.id, {
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    setTimes(store, oldActive.id, {
      createdAt: "2026-01-02T00:00:00.000Z",
      updatedAt: "2026-01-02T00:00:00.000Z",
    });
    setTimes(store, midPinned.id, {
      createdAt: "2026-01-03T00:00:00.000Z",
      updatedAt: "2026-01-03T00:00:00.000Z",
    });
    setTimes(store, newestPinned.id, {
      createdAt: "2026-01-04T00:00:00.000Z",
      updatedAt: "2026-01-04T00:00:00.000Z",
    });
    setTimes(store, newestActive.id, {
      createdAt: "2026-01-05T00:00:00.000Z",
      updatedAt: "2026-01-05T00:00:00.000Z",
    });

    assert.deepEqual(
      store.list().map((r) => r.id),
      [defaultRoom.id, newestPinned.id, midPinned.id, newestActive.id, oldActive.id]
    );

    // Appending a message bumps activity and floats the room to the top of unpinned rooms.
    store.appendMessages(oldActive.id, [{ role: "user", content: "ping" }]);
    assert.deepEqual(
      store.list().map((r) => r.id),
      [defaultRoom.id, newestPinned.id, midPinned.id, oldActive.id, newestActive.id]
    );
  } finally {
    await store.persist();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("pin toggle does not mutate updatedAt", async () => {
  const { root, store } = makeTempStore();
  try {
    store.init();
    const room = store.create({ name: "Feature A", cwd: root });
    const fixedTime = "2026-02-01T10:00:00.000Z";
    setTimes(store, room.id, { createdAt: fixedTime, updatedAt: fixedTime });

    const pinned = store.update(room.id, { pinned: true });
    assert.equal(pinned.pinned, true);
    assert.equal(pinned.updatedAt, fixedTime);

    const unpinned = store.update(room.id, { pinned: false });
    assert.equal(unpinned.pinned, false);
    assert.equal(unpinned.updatedAt, fixedTime);
  } finally {
    await store.persist();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("archive protects default room, exports markdown, supports unarchive and auto-reopen", async () => {
  const { root, archiveDir, store } = makeTempStore();
  try {
    store.init();
    const defaultRoom = store.list()[0];
    assert.throws(() => store.archive(defaultRoom.id), (err) => err instanceof RoomError);

    const task = store.create({ name: "Sprint / Demo: Alpha", cwd: root });
    store.appendMessages(task.id, [
      { role: "user", sender: "user", content: "@codex check build" },
      { role: "agent", engine: "codex", content: "Build looks green." },
    ]);

    const archived = store.archive(task.id, { reason: "manual", exportSnapshot: true });
    assert.equal(archived.archived, true);
    assert.equal(archived.archiveReason, "manual");
    assert.ok(archived.archiveFile && fs.existsSync(archived.archiveFile));
    assert.equal(path.dirname(archived.archiveFile), archiveDir);

    const md = fs.readFileSync(archived.archiveFile, "utf8");
    assert.match(md, /Sprint \/ Demo: Alpha/);
    assert.match(md, /Build looks green\./);

    assert.equal(store.list().some((r) => r.id === task.id), false);
    assert.equal(store.list({ onlyArchived: true }).some((r) => r.id === task.id), true);
    assert.equal(store.list({ includeArchived: true }).some((r) => r.id === task.id), true);

    // Incoming message automatically reopens archived room.
    store.appendMessages(task.id, [{ role: "agent", engine: "dsh", content: "follow-up" }]);
    const reopened = store.get(task.id);
    assert.equal(reopened.archived, false);
    assert.equal(reopened.archivedAt, null);
    assert.equal(store.list().some((r) => r.id === task.id), true);

    // Archive and explicitly unarchive again.
    store.archive(task.id);
    const restored = store.unarchive(task.id);
    assert.equal(restored.archived, false);
    assert.equal(restored.archivedAt, null);
  } finally {
    await store.persist();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("runMaintenance enforces idle threshold, active cap, protections, busy rooms, and purge", async () => {
  const { root, store } = makeTempStore();
  try {
    store.init();
    const now = Date.parse("2026-12-26T12:00:00.000Z");
    const day = 86_400_000;
    const isoAgo = (days) => new Date(now - days * day).toISOString();

    const defaultRoom = store.list()[0];
    setTimes(store, defaultRoom.id, { createdAt: isoAgo(30), updatedAt: isoAgo(30) });

    const radar = store.create({ name: "📡 Muse 雷达与任务", cwd: root });
    setTimes(store, radar.id, { createdAt: isoAgo(20), updatedAt: isoAgo(20) });

    const pinned = store.create({ name: "Important Pinned", cwd: root, pinned: true });
    setTimes(store, pinned.id, { createdAt: isoAgo(20), updatedAt: isoAgo(20) });

    const busy = store.create({ name: "Busy Dispatch", cwd: root });
    setTimes(store, busy.id, { createdAt: isoAgo(10), updatedAt: isoAgo(10) });

    const idleOld = store.create({ name: "Idle 10d", cwd: root });
    setTimes(store, idleOld.id, { createdAt: isoAgo(10), updatedAt: isoAgo(10) });

    const fresh1 = store.create({ name: "Fresh 1h", cwd: root });
    setTimes(store, fresh1.id, { createdAt: isoAgo(0.1), updatedAt: isoAgo(0.1) });

    const fresh2 = store.create({ name: "Fresh 2h", cwd: root });
    setTimes(store, fresh2.id, { createdAt: isoAgo(0.2), updatedAt: isoAgo(0.2) });

    const preArchivedOld = store.create({ name: "Archived Old", cwd: root });
    store.archive(preArchivedOld.id, { exportSnapshot: false });
    setTimes(store, preArchivedOld.id, { archivedAt: isoAgo(40) });

    store.updatePolicy({
      autoArchiveEnabled: true,
      autoArchiveDays: 3,
      maxActiveRooms: 1,
      autoDeleteArchivedDays: 30,
      autoExportOnArchive: true,
      protectDefaultRoom: true,
      protectPinnedRooms: true,
      protectRadarRooms: true,
    });

    const dry = store.runMaintenance({ now, dryRun: true, activeRoomIds: [busy.id] });
    assert.equal(dry.dryRun, true);
    assert.deepEqual(dry.archived.map((r) => r.id).sort(), [fresh2.id, idleOld.id].sort());
    assert.deepEqual(dry.purged.map((r) => r.id), [preArchivedOld.id]);
    assert.equal(store.get(idleOld.id).archived, false);

    const real = store.runMaintenance({ now, dryRun: false, activeRoomIds: [busy.id] });
    assert.equal(real.dryRun, false);
    assert.deepEqual(real.archived.map((r) => r.id).sort(), [fresh2.id, idleOld.id].sort());
    assert.deepEqual(real.purged.map((r) => r.id), [preArchivedOld.id]);
    assert.equal(store.get(defaultRoom.id).archived, false);
    assert.equal(store.get(radar.id).archived, false);
    assert.equal(store.get(pinned.id).archived, false);
    assert.equal(store.get(busy.id).archived, false);
    assert.equal(store.get(fresh1.id).archived, false);
    assert.equal(store.get(preArchivedOld.id), null);
  } finally {
    await store.persist();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("bulkArchive, purgeArchived, and v1->v2 persistence reload", async () => {
  const { root, filePath, store } = makeTempStore();
  try {
    const legacy = {
      version: 1,
      rooms: [
        {
          id: "r-default",
          name: "🧭 主调度室",
          cwd: root,
          members: ["codex", "agy", "dsh", "gemini_web", "muse-ops"],
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
          messages: [],
        },
        {
          id: "r-old",
          name: "Legacy Task",
          cwd: root,
          members: ["codex", "claude", "agy", "dsh", "gemini_web", "muse-ops"],
          createdAt: "2026-01-02T00:00:00.000Z",
          updatedAt: "2026-01-02T00:00:00.000Z",
          messages: [{ id: "m1", role: "user", content: "hello", createdAt: "2026-01-02T00:00:00.000Z" }],
        },
      ],
    };
    fs.writeFileSync(filePath, JSON.stringify(legacy, null, 2), "utf8");

    store.init();
    assert.ok(store.get("r-default").members.includes("claude"));

    const res = store.bulkArchive(["r-default", "r-old", "missing-id"], { exportSnapshot: true });
    assert.equal(res.archived.length, 1);
    assert.equal(res.archived[0].id, "r-old");
    assert.equal(res.skipped.length, 2);

    store.updatePolicy({ maxActiveRooms: 20 });
    await store.persist();

    const reloaded = new RoomStore({ filePath, defaultCwd: root });
    reloaded.init();
    assert.equal(reloaded.getPolicy().maxActiveRooms, 20);
    assert.equal(reloaded.get("r-old").archived, true);

    const purged = reloaded.purgeArchived({ ids: ["r-default", "r-old"] });
    assert.equal(purged.deleted.length, 1);
    assert.equal(purged.deleted[0].id, "r-old");
    assert.ok(reloaded.get("r-default"));
    assert.equal(reloaded.get("r-old"), null);
    await reloaded.persist();
  } finally {
    await store.persist();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Conversation fork (v0.1.7 P1C)
// ---------------------------------------------------------------------------

function makeSeededRoom(store, root) {
  const room = store.create({ name: "🧭 长线排障", cwd: root });
  const appended = store.appendMessages(room.id, [
    { role: "user", sender: "user", content: "第一条：复现问题", createdAt: "2026-12-20T10:00:00.000Z" },
    { role: "agent", engine: "codex", content: "第二条：根因分析", createdAt: "2026-12-20T10:01:00.000Z" },
    { role: "user", sender: "user", content: "第三条：继续", createdAt: "2026-12-20T10:02:00.000Z" },
    { role: "agent", engine: "dsh", content: "第四条：结论", createdAt: "2026-12-20T10:03:00.000Z" },
  ]);
  // Wire replyToId now that real message ids are known (m2 -> m1, m3 -> m2, m4 -> m3).
  store.updateMessage(room.id, appended[1].id, { replyToId: appended[0].id });
  store.updateMessage(room.id, appended[2].id, { replyToId: appended[1].id });
  store.updateMessage(room.id, appended[3].id, { replyToId: appended[2].id });
  return { room, appended };
}

test("fork slices at upToMessageId and remaps replyToId to fresh UUIDs", async () => {
  const { root, store } = makeTempStore();
  try {
    store.init();
    const { room, appended } = makeSeededRoom(store, root);
    const [m1, m2, m3, m4] = appended;

    const forked = store.fork(room.id, { upToMessageId: m2.id });
    assert.equal(forked.messageCount, 2);
    assert.equal(forked.archived, false);
    assert.equal(forked.pinned, false);
    assert.equal(forked.name, "长线排障 · 分叉");

    const source = store.get(room.id);
    const copy = store.get(forked.id);
    assert.equal(copy.messages.length, 2);
    assert.equal(copy.messages[0].content, "第一条：复现问题");
    assert.equal(copy.messages[1].content, "第二条：根因分析");

    // Fresh ids, never reused from the source.
    for (const msg of copy.messages) {
      assert.notEqual(msg.id, m1.id);
      assert.notEqual(msg.id, m2.id);
      assert.match(msg.id, /^[0-9a-f-]{36}$/);
    }
    assert.notEqual(copy.messages[0].id, copy.messages[1].id);

    // replyToId inside the slice is remapped to the new id.
    assert.equal(copy.messages[1].replyToId, copy.messages[0].id);
    // Source keeps its original id/reply pointers untouched.
    assert.equal(source.messages[1].id, m2.id);
    assert.equal(source.messages[1].replyToId, m1.id);
    assert.equal(source.messages.length, 4);

    assert.equal(copy.forkedFrom.roomId, source.id);
    assert.equal(copy.forkedFrom.roomName, source.name);
    assert.equal(copy.forkedFrom.messageId, m2.id);
    assert.ok(typeof copy.forkedFrom.forkedAt === "string" && copy.forkedFrom.forkedAt);
    assert.equal(forked.forkedFrom.messageId, m2.id);

    // Messages past the slice point are excluded.
    assert.equal(copy.messages.some((msg) => msg.content.includes("第三条")), false);
    assert.equal(copy.messages.some((msg) => msg.content.includes("第四条")), false);

    // role/sender/engine/content/status/createdAt/completedAt preserved.
    assert.equal(copy.messages[1].role, "agent");
    assert.equal(copy.messages[1].engine, "codex");
    assert.equal(copy.messages[1].createdAt, "2026-12-20T10:01:00.000Z");
    assert.equal(copy.messages[0].createdAt, appended[0].createdAt);

    // A reply whose target falls outside the slice becomes null.
    const tail = store.fork(room.id, { upToMessageId: m4.id });
    const tailRoom = store.get(tail.id);
    assert.equal(tailRoom.messages.length, 4);
    assert.equal(tailRoom.messages[0].replyToId, null);
    assert.equal(tailRoom.messages[1].replyToId, tailRoom.messages[0].id);
    assert.equal(tailRoom.messages[2].replyToId, tailRoom.messages[1].id);
    assert.equal(tailRoom.messages[3].replyToId, tailRoom.messages[2].id);
  } finally {
    await store.persist();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("fork with no upToMessageId copies the full history and dedups ids", async () => {
  const { root, store } = makeTempStore();
  try {
    store.init();
    const { room, appended } = makeSeededRoom(store, root);

    const forked = store.fork(room.id);
    assert.equal(forked.messageCount, 4);
    assert.equal(forked.forkedFrom.messageId, appended.at(-1).id);

    const source = store.get(room.id);
    const copy = store.get(forked.id);
    const sourceIds = new Set(source.messages.map((m) => m.id));
    for (const msg of copy.messages) {
      assert.equal(sourceIds.has(msg.id), false);
    }
    // Deep copy: nested arrays are not shared with the source message.
    copy.messages[0].content = "mutated";
    assert.equal(source.messages[0].content, "第一条：复现问题");

    // Custom name and members are honored.
    const named = store.fork(room.id, { name: "自定义分叉", members: ["codex"], cwd: root });
    assert.equal(named.name, "自定义分叉");
    assert.deepEqual(named.members, ["codex"]);
    assert.equal(named.archived, false);

    // An over-long explicit name is truncated instead of throwing.
    const longName = "超长名字".repeat(30);
    const truncated = store.fork(room.id, { name: longName });
    assert.ok(truncated.name.length <= 80, `name too long: ${truncated.name.length}`);
  } finally {
    await store.persist();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("fork works from an archived room and keeps the source archived", async () => {
  const { root, store } = makeTempStore();
  try {
    store.init();
    const { room, appended } = makeSeededRoom(store, root);
    store.archive(room.id, { reason: "manual", exportSnapshot: false });
    assert.equal(store.get(room.id).archived, true);

    const forked = store.fork(room.id, { upToMessageId: appended[1].id });
    assert.equal(forked.archived, false);
    assert.equal(forked.messageCount, 2);
    assert.equal(store.get(room.id).archived, true);
    assert.equal(store.list().some((r) => r.id === forked.id), true);
    assert.equal(store.list({ onlyArchived: true }).some((r) => r.id === forked.id), false);
  } finally {
    await store.persist();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("forkedFrom survives a persist + reload round trip", async () => {
  const { root, filePath, store } = makeTempStore();
  try {
    store.init();
    const { room, appended } = makeSeededRoom(store, root);
    const forked = store.fork(room.id, { upToMessageId: appended[1].id });
    await store.persist();

    const reloaded = new RoomStore({ filePath, defaultCwd: root });
    reloaded.init();
    const loaded = reloaded.get(forked.id);
    assert.ok(loaded);
    assert.deepEqual(loaded.forkedFrom, forked.forkedFrom);
    assert.equal(loaded.messages.length, 2);
    assert.equal(loaded.messages[1].replyToId, loaded.messages[0].id);

    const summary = reloaded.list().find((r) => r.id === forked.id);
    assert.deepEqual(summary.forkedFrom, forked.forkedFrom);

    // Rooms created without a fork carry forkedFrom: null everywhere.
    const plain = reloaded.get(room.id);
    assert.equal(plain.forkedFrom, null);
    assert.equal(reloaded.list().find((r) => r.id === room.id).forkedFrom, null);
    await reloaded.persist();
  } finally {
    await store.persist();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("fork throws 404 when upToMessageId does not exist (and when source is missing)", async () => {
  const { root, store } = makeTempStore();
  try {
    store.init();
    const { room } = makeSeededRoom(store, root);

    assert.throws(
      () => store.fork(room.id, { upToMessageId: "does-not-exist" }),
      (err) => err instanceof RoomError && err.statusCode === 404,
      "missing upToMessageId should throw RoomError 404"
    );
    assert.throws(
      () => store.fork("missing-room-id"),
      (err) => err instanceof RoomError && err.statusCode === 404,
      "missing source room should throw RoomError 404"
    );
    // A failed fork must not create a room.
    const before = store.list({ includeArchived: true }).length;
    assert.throws(() => store.fork(room.id, { upToMessageId: "nope" }), RoomError);
    assert.equal(store.list({ includeArchived: true }).length, before);
  } finally {
    await store.persist();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Worktree metadata (v0.2 P2A)
// ---------------------------------------------------------------------------

const WT_SAMPLE = {
  repoRoot: "/tmp/repo",
  worktreePath: "/tmp/worktrees/repo/demo",
  branch: "office/demo-abc123",
  baseBranch: "main",
  createdAt: "2026-12-26T10:00:00.000Z",
  status: "active",
  mergedAt: null,
  mergeCommit: null,
};

test("worktree metadata is created, normalized, and summarized", async () => {
  const { root, store } = makeTempStore();
  try {
    store.init();
    const room = store.create({ name: "WT Task", cwd: root, worktree: WT_SAMPLE });
    assert.deepEqual(room.worktree, WT_SAMPLE);
    const loaded = store.get(room.id);
    assert.deepEqual(loaded.worktree, WT_SAMPLE);
    assert.deepEqual(store.summarizeRoom(loaded).worktree, WT_SAMPLE);

    // Rooms without worktree keep null.
    const plain = store.create({ name: "No WT", cwd: root });
    assert.equal(plain.worktree, null);
    assert.equal(store.get(plain.id).worktree, null);

    // Normalization: missing fields are filled, invalid status falls back to active.
    const room2 = store.create({
      name: "WT Partial",
      cwd: root,
      worktree: { worktreePath: "/tmp/wt/partial", repoRoot: "/tmp/repo" },
    });
    assert.deepEqual(room2.worktree, {
      repoRoot: "/tmp/repo",
      worktreePath: "/tmp/wt/partial",
      branch: "",
      baseBranch: "",
      createdAt: null,
      status: "active",
      mergedAt: null,
      mergeCommit: null,
    });

    const room3 = store.create({
      name: "WT Bad Status",
      cwd: root,
      worktree: { ...WT_SAMPLE, status: "bogus" },
    });
    assert.equal(room3.worktree.status, "active");

    // worktree without worktreePath normalizes to null.
    const room4 = store.create({
      name: "WT Empty",
      cwd: root,
      worktree: { repoRoot: "/tmp/repo" },
    });
    assert.equal(room4.worktree, null);
  } finally {
    await store.persist();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("worktree metadata persists across reload and can be updated", async () => {
  const { root, filePath, store } = makeTempStore();
  try {
    store.init();
    const room = store.create({ name: "WT Persist", cwd: root, worktree: WT_SAMPLE });
    await store.persist();

    const reloaded = new RoomStore({ filePath, defaultCwd: root });
    reloaded.init();
    assert.deepEqual(reloaded.get(room.id).worktree, WT_SAMPLE);

    // Update status via patch.worktree.
    const mergedAt = "2026-12-26T11:00:00.000Z";
    const updated = reloaded.update(room.id, {
      worktree: { ...WT_SAMPLE, status: "merged", mergedAt, mergeCommit: "abc1234" },
    });
    assert.equal(updated.worktree.status, "merged");
    assert.equal(updated.worktree.mergedAt, mergedAt);
    assert.equal(updated.worktree.mergeCommit, "abc1234");
    await reloaded.persist();

    const again = new RoomStore({ filePath, defaultCwd: root });
    again.init();
    assert.equal(again.get(room.id).worktree.status, "merged");
    assert.equal(again.get(room.id).worktree.mergeCommit, "abc1234");

    // Setting worktree back to null clears it.
    again.update(room.id, { worktree: null });
    assert.equal(again.get(room.id).worktree, null);
    await again.persist();
  } finally {
    await store.persist();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("formatRoomMarkdown includes worktree branch and merge info", async () => {
  const { root, store } = makeTempStore();
  try {
    store.init();
    const room = store.create({ name: "WT Markdown", cwd: root, worktree: WT_SAMPLE });
    const exported = store.exportRoomMarkdown(room.id, { writeFile: false });
    assert.match(exported.markdown, /Worktree Branch/);
    assert.match(exported.markdown, /office\/demo-abc123/);
    assert.match(exported.markdown, /Worktree Status/);
    assert.match(exported.markdown, /active/);
    assert.doesNotMatch(exported.markdown, /Merge Commit/);

    // After merge, mergedAt/mergeCommit appear in markdown.
    store.update(room.id, {
      worktree: {
        ...WT_SAMPLE,
        status: "merged",
        mergedAt: "2026-12-26T11:00:00.000Z",
        mergeCommit: "abc1234",
      },
    });
    const mergedExport = store.exportRoomMarkdown(room.id, { writeFile: false });
    assert.match(mergedExport.markdown, /Merged At/);
    assert.match(mergedExport.markdown, /Merge Commit/);
    assert.match(mergedExport.markdown, /abc1234/);

    // A room without worktree emits no worktree lines.
    const plain = store.create({ name: "Plain Markdown", cwd: root });
    const plainExport = store.exportRoomMarkdown(plain.id, { writeFile: false });
    assert.doesNotMatch(plainExport.markdown, /Worktree Branch/);
  } finally {
    await store.persist();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
