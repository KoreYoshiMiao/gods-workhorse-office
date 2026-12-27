import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";

import { EventHub } from "../lib/events.mjs";
import { RoomStore } from "../lib/rooms.mjs";
import {
  HappySyncBridge,
  HAPPY_ARTIFACT_SUMMARY,
  HAPPY_ARTIFACT_TITLE,
  resolveHappyAgentSocketPath,
} from "../lib/happy-sync.mjs";

const TOKEN = "test-token";
const LIMIT_BYTES = 180 * 1024;

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(fn, { timeout = 5000, interval = 20, label = "condition" } = {}) {
  const started = Date.now();
  let lastError = null;
  while (Date.now() - started < timeout) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      lastError = err;
    }
    await delay(interval);
  }
  throw lastError || new Error(`Timed out waiting for ${label}`);
}

async function makeTempDir() {
  return fs.promises.mkdtemp(path.join(os.tmpdir(), "happy-sync-test-"));
}

function makeSocketPath(dir) {
  if (process.platform === "win32") {
    return `\\\\.\\pipe\\happy-agent-test-${randomUUID()}`;
  }
  const short = path.join(os.tmpdir(), `hs-${randomUUID().slice(0, 8)}.sock`);
  return short || path.join(dir, "server.sock");
}

function jsonResponse(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

async function readRequestBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString("utf8");
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

class MockHappyDaemon {
  constructor({ socketPath }) {
    this.socketPath = socketPath;
    this.server = null;
    this.ready = true;
    this.artifacts = new Map();
    this.artifactHtml = new Map();
    this.patches = [];
    this.kv = new Map();
    this.kvWrites = [];
    this.subscribers = new Set();
    this.requests = [];
  }

  async start() {
    if (process.platform !== "win32") {
      try {
        fs.rmSync(this.socketPath, { force: true });
      } catch {
        // Ignore a stale socket path.
      }
    }
    this.server = http.createServer((req, res) => {
      void this.handle(req, res).catch((err) => {
        jsonResponse(res, 500, { error: err?.message || String(err) });
      });
    });
    await new Promise((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(this.socketPath, () => resolve());
    });
  }

  async close() {
    for (const subscriber of [...this.subscribers]) {
      try {
        subscriber.res.end();
      } catch {
        // Already closed.
      }
    }
    this.subscribers.clear();
    if (this.server) {
      await new Promise((resolve) => {
        this.server.close(() => resolve());
        setTimeout(resolve, 300).unref?.();
      });
    }
    if (process.platform !== "win32") {
      try {
        fs.rmSync(this.socketPath, { force: true });
      } catch {
        // Ignore.
      }
    }
  }

  authOk(req) {
    return req.headers.authorization === `Bearer ${TOKEN}`;
  }

  makeArtifact({ id, title, type, summary, html }) {
    const entryText = html || "";
    return {
      id,
      type: type || "html",
      title,
      status: "active",
      latestVersion: 1,
      latestMajor: 1,
      latestMinor: 0,
      entry: {
        path: "index.html",
        mimeType: "text/html",
        size: Buffer.byteLength(entryText),
        sha256: createHash("sha256").update(entryText).digest("hex"),
      },
      fileCount: 1,
      size: Buffer.byteLength(entryText),
      background: null,
      display: null,
      cover: null,
      summary: summary ?? null,
      live: null,
      source: null,
      createdBy: { kind: "user", userId: "tester" },
      createdAt: Date.now(),
      updatedBy: { kind: "user", userId: "tester" },
      updatedSource: null,
      updatedAt: Date.now(),
      deletedBy: null,
      deletedSource: null,
      deletedAt: null,
      version: randomUUID(),
    };
  }

  getArtifact(id) {
    return this.artifacts.get(id) || null;
  }

  getEntry(key) {
    return this.kv.get(key) || null;
  }

  listEntries(prefix = "") {
    return [...this.kv.values()]
      .filter((entry) => !entry.deleted && entry.key.startsWith(prefix))
      .sort((a, b) => a.key.localeCompare(b.key));
  }

  writeEntry(key, value, { deleted = false } = {}) {
    const entry = {
      key,
      value: deleted ? null : value,
      deleted,
      version: randomUUID(),
      updatedBy: { kind: "user", userId: "tester" },
      updatedAt: Date.now(),
      writeId: null,
    };
    this.kv.set(key, entry);
    this.kvWrites.push({ key, value: entry.value, deleted, at: Date.now() });
    this.broadcastEntry(entry);
    return entry;
  }

  broadcastEntry(entry) {
    for (const subscriber of [...this.subscribers]) {
      if (entry.key && !entry.key.startsWith(subscriber.prefix)) continue;
      try {
        subscriber.res.write(
          `event: change\ndata: ${JSON.stringify(entry)}\nid: ${entry.version}\n\n`
        );
      } catch {
        this.subscribers.delete(subscriber);
      }
    }
  }

  async handle(req, res) {
    const url = new URL(req.url || "/", "http://happy.local");
    const pathname = url.pathname;
    this.requests.push({ method: req.method, pathname, search: url.search });

    if (!this.authOk(req)) {
      jsonResponse(res, 401, { error: "unauthorized" });
      return;
    }

    if (req.method === "GET" && pathname === "/v0/health") {
      jsonResponse(res, 200, {
        healthy: true,
        ready: this.ready,
        status: this.ready ? "ready" : "starting",
        version: { protocol: 22, daemon: "mock" },
      });
      return;
    }

    if (req.method === "GET" && pathname === "/v0/artifacts") {
      const type = url.searchParams.get("type");
      const limit = Math.max(1, Math.min(100, Number(url.searchParams.get("limit")) || 50));
      const artifacts = [...this.artifacts.values()]
        .filter((artifact) => artifact.status === "active" && (!type || artifact.type === type))
        .slice(0, limit);
      jsonResponse(res, 200, { artifacts, nextPageCursor: null, cursor: null });
      return;
    }

    if (req.method === "POST" && pathname === "/v0/artifacts") {
      const body = (await readRequestBody(req)) || {};
      const html = Array.isArray(body.files)
        ? body.files.find((file) => file?.path === "index.html")?.text || ""
        : "";
      const id = `art_${randomUUID().replace(/-/g, "").slice(0, 18)}`;
      const artifact = this.makeArtifact({
        id,
        title: body.title,
        type: body.type,
        summary: body.summary,
        html,
      });
      this.artifacts.set(id, artifact);
      this.artifactHtml.set(id, html);
      jsonResponse(res, 201, { artifact });
      return;
    }

    const artifactMatch = /^\/v0\/artifacts\/([^/]+)$/.exec(pathname);
    if (artifactMatch && req.method === "GET") {
      const artifact = this.getArtifact(decodeURIComponent(artifactMatch[1]));
      if (!artifact) {
        jsonResponse(res, 404, { error: "not found", code: "not_found" });
        return;
      }
      jsonResponse(res, 200, { artifact });
      return;
    }

    if (artifactMatch && req.method === "PATCH") {
      const id = decodeURIComponent(artifactMatch[1]);
      const artifact = this.getArtifact(id);
      if (!artifact) {
        jsonResponse(res, 404, { error: "not found", code: "not_found" });
        return;
      }
      const ifMatch = String(req.headers["if-match"] || "").replace(/^"|"$/g, "");
      if (ifMatch !== artifact.version) {
        jsonResponse(res, 409, {
          error: "conflict",
          code: "conflict",
          currentVersion: artifact.version,
          artifact,
        });
        return;
      }
      const body = (await readRequestBody(req)) || {};
      const html = Array.isArray(body.files)
        ? body.files.find((file) => file?.path === "index.html")?.text || ""
        : "";
      this.patches.push({ id, ifMatch, body });
      artifact.version = randomUUID();
      artifact.latestVersion += 1;
      artifact.latestMinor += 1;
      artifact.updatedAt = Date.now();
      if (typeof body.summary === "string") artifact.summary = body.summary;
      artifact.entry = {
        path: "index.html",
        mimeType: "text/html",
        size: Buffer.byteLength(html),
        sha256: createHash("sha256").update(html).digest("hex"),
      };
      artifact.fileCount = 1;
      artifact.size = Buffer.byteLength(html);
      this.artifacts.set(id, artifact);
      this.artifactHtml.set(id, html);
      jsonResponse(res, 200, { artifact });
      return;
    }

    const kvEventsMatch = /^\/v0\/artifacts\/([^/]+)\/api\/v1\/kv\/events$/.exec(pathname);
    if (kvEventsMatch && req.method === "GET") {
      if (!this.artifacts.has(decodeURIComponent(kvEventsMatch[1]))) {
        jsonResponse(res, 404, { error: "not found" });
        return;
      }
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      });
      res.flushHeaders?.();
      res.write("retry: 500\n\n");
      res.write(`event: ready\ndata: ${JSON.stringify({ cursor: null })}\n\n`);
      this.subscribers.add({
        res,
        prefix: url.searchParams.get("prefix") || "",
      });
      return;
    }

    const kvEntryMatch = /^\/v0\/artifacts\/([^/]+)\/api\/v1\/kv\/entry$/.exec(pathname);
    if (kvEntryMatch) {
      if (!this.artifacts.has(decodeURIComponent(kvEntryMatch[1]))) {
        jsonResponse(res, 404, { error: "not found" });
        return;
      }
      const key = url.searchParams.get("key") || "";
      if (req.method === "GET") {
        const entry = this.getEntry(key);
        jsonResponse(res, 200, { entry, cursor: entry?.version || null });
        return;
      }
      if (req.method === "PUT") {
        const body = (await readRequestBody(req)) || {};
        const entry = this.writeEntry(key, body.value);
        jsonResponse(res, 200, { entry, replayed: false });
        return;
      }
      if (req.method === "DELETE") {
        const entry = this.writeEntry(key, null, { deleted: true });
        jsonResponse(res, 200, { entry, replayed: false });
        return;
      }
    }

    const kvListMatch = /^\/v0\/artifacts\/([^/]+)\/api\/v1\/kv$/.exec(pathname);
    if (kvListMatch && req.method === "GET") {
      if (!this.artifacts.has(decodeURIComponent(kvListMatch[1]))) {
        jsonResponse(res, 404, { error: "not found" });
        return;
      }
      const prefix = url.searchParams.get("prefix") || "";
      const limit = Math.max(1, Math.min(1000, Number(url.searchParams.get("limit")) || 100));
      jsonResponse(res, 200, {
        entries: this.listEntries(prefix).slice(0, limit),
        nextPageCursor: null,
        cursor: null,
      });
      return;
    }

    jsonResponse(res, 404, { error: "not found" });
  }
}

async function setup({ html = "<!doctype html><h1>office</h1>", stubs = {} } = {}) {
  const dir = await makeTempDir();
  const socketPath = makeSocketPath(dir);
  const mock = new MockHappyDaemon({ socketPath });
  await mock.start();

  const roomStore = new RoomStore({
    filePath: path.join(dir, "rooms.json"),
    defaultCwd: dir,
  });
  roomStore.init();
  const eventHub = new EventHub({ heartbeatMs: 60_000 });

  const htmlPath = path.join(dir, "artifact.html");
  fs.writeFileSync(htmlPath, html, "utf8");
  const stateFile = path.join(dir, "data", "happy-sync.json");

  const bridge = new HappySyncBridge({
    roomStore,
    eventHub,
    socketPath,
    token: TOKEN,
    stateFile,
    artifactHtmlPath: htmlPath,
    retryBaseMs: 80,
    onSendCommand:
      stubs.onSendCommand ||
      (async ({ roomId, content, replyToId }) => ({
        roomId,
        content,
        replyToId,
        userMessage: { id: randomUUID() },
      })),
    onCreateRoomCommand:
      stubs.onCreateRoomCommand ||
      (async ({ name }) => ({ id: randomUUID(), name })),
    onDeleteRoomCommand:
      stubs.onDeleteRoomCommand ||
      (async ({ roomId }) => ({ ok: true, roomId })),
    onSetCommanderCommand:
      stubs.onSetCommanderCommand ||
      (async ({ commander }) => ({ commander })),
    onApprovalDecideCommand: stubs.onApprovalDecideCommand || null,
    onInboxActionCommand: stubs.onInboxActionCommand || null,
    onRunAutomationCommand: stubs.onRunAutomationCommand || null,
  });

  const removeListener = eventHub.addListener((event, payload) =>
    bridge.onHubEvent(event, payload)
  );

  return {
    dir,
    socketPath,
    mock,
    roomStore,
    eventHub,
    htmlPath,
    stateFile,
    bridge,
    async close() {
      bridge.stop();
      removeListener();
      eventHub.close();
      await mock.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("resolveHappyAgentSocketPath matches upstream parity", () => {
  const windowsDir = "C:\\happy-home\\agent";
  const digest = createHash("sha256")
    .update(path.win32.resolve(windowsDir).toLowerCase())
    .digest("hex");
  assert.equal(
    resolveHappyAgentSocketPath(windowsDir, "win32"),
    `\\\\.\\pipe\\happy-agent-${digest}`
  );
  assert.equal(
    resolveHappyAgentSocketPath("/home/example/.happy/agent", "linux"),
    path.join("/home/example/.happy/agent", "server.sock")
  );
});

test("mobile artifact is self-contained, mobile-first, and uses only Happy KV", () => {
  const html = fs.readFileSync(
    new URL("../lib/happy-mobile-artifact.html", import.meta.url),
    "utf8"
  );
  assert.match(html, /<link rel="stylesheet" href="\/api\/v1\/style\.css"/);
  assert.match(html, /<script src="\/api\/v1\/client\.js"/);
  assert.doesNotMatch(html, /<(?:script|link)[^>]+(?:src|href)="https?:/i);
  assert.match(html, /font-size:\s*16px/);
  assert.match(html, /happy\.kv\.track\("state\/agents"\)/);
  assert.match(html, /happy\.kv\.track\("rooms\/" \+ roomId \+ "\/messages"\)/);
  assert.match(html, /action: "send"/);
  assert.match(html, /action: "create_room"/);
  assert.doesNotMatch(html, /innerHTML/);
});

test("artifact creation, persistence, idempotent reuse, and If-Match upgrade", async () => {
  const ctx = await setup({ html: "<!doctype html><h1>A</h1>" });
  const { mock, bridge, dir, stateFile, htmlPath } = ctx;
  try {
    assert.equal(await bridge.start(), true);
    assert.equal(mock.artifacts.size, 1);
    const created = [...mock.artifacts.values()][0];
    const initialVersion = created.version;
    assert.equal(created.title, HAPPY_ARTIFACT_TITLE);
    assert.equal(created.type, "html");
    assert.equal(created.summary, HAPPY_ARTIFACT_SUMMARY);

    const firstState = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    assert.equal(firstState.artifactId, created.id);
    assert.match(firstState.htmlHash, /^[a-f0-9]{64}$/);
    bridge.stop();

    const second = new HappySyncBridge({
      roomStore: ctx.roomStore,
      eventHub: ctx.eventHub,
      socketPath: ctx.socketPath,
      token: TOKEN,
      stateFile,
      artifactHtmlPath: htmlPath,
      retryBaseMs: 80,
    });
    try {
      assert.equal(await second.start(), true);
      assert.equal(mock.artifacts.size, 1);
      assert.equal(mock.patches.length, 0);
    } finally {
      second.stop();
    }

    mock.writeEntry("keep/me", { ok: true, note: "preserve KV across PATCH" });
    fs.writeFileSync(htmlPath, "<!doctype html><h1>B</h1>", "utf8");

    const third = new HappySyncBridge({
      roomStore: ctx.roomStore,
      eventHub: ctx.eventHub,
      socketPath: ctx.socketPath,
      token: TOKEN,
      stateFile,
      artifactHtmlPath: htmlPath,
      retryBaseMs: 80,
    });
    try {
      assert.equal(await third.start(), true);
      assert.equal(mock.artifacts.size, 1);
      assert.equal(mock.patches.length, 1);
      assert.equal(mock.patches[0].ifMatch, initialVersion);
      assert.equal(mock.artifactHtml.get(created.id), "<!doctype html><h1>B</h1>");
      assert.equal(mock.getEntry("keep/me")?.value?.ok, true);
      const upgradedState = JSON.parse(fs.readFileSync(stateFile, "utf8"));
      assert.notEqual(upgradedState.htmlHash, firstState.htmlHash);
      assert.equal(upgradedState.artifactId, created.id);
    } finally {
      third.stop();
    }
  } finally {
    await ctx.close();
    assert.ok(fs.existsSync(dir) === false);
  }
});

test("live EventHub sync works with zero SSE clients and cleans up deleted rooms", async () => {
  const ctx = await setup();
  const { bridge, eventHub, roomStore, mock } = ctx;
  try {
    assert.equal(await bridge.start(), true);
    assert.equal(eventHub.clients.size, 0);

    await waitFor(() => mock.getEntry("state/agents"), { label: "initial agent sync" });
    await waitFor(() => mock.getEntry("rooms/index"), { label: "initial room index" });

    const room = roomStore.create({ name: "联调房间", cwd: ctx.dir });
    eventHub.broadcastEvent("room_list", {
      type: "room_list",
      action: "created",
      room,
      roomId: room.id,
      source: "test",
      timestamp: new Date().toISOString(),
    });
    roomStore.appendMessages(room.id, [
      {
        role: "user",
        sender: "tester",
        content: "hello happy mobile",
        status: "completed",
      },
    ]);
    eventHub.broadcastEvent("room_message", {
      type: "room_message",
      op: "append",
      roomId: room.id,
      roomName: room.name,
      message: roomStore.messages(room.id)[0],
      timestamp: new Date().toISOString(),
    });
    eventHub.setAgentState("codex", "working", "同步测试");

    await waitFor(
      () =>
        mock
          .getEntry("state/agents")
          ?.value?.activeAgents?.find((agent) => agent.id === "codex")?.state === "working",
      { label: "codex state" }
    );
    await waitFor(
      () =>
        mock
          .getEntry(`rooms/${room.id}/messages`)
          ?.value?.messages?.some((message) => message.content === "hello happy mobile"),
      { label: "room message sync" }
    );
    await waitFor(
      () => mock.getEntry("rooms/index")?.value?.rooms?.some((item) => item.id === room.id),
      { label: "room index sync" }
    );

    roomStore.remove(room.id);
    eventHub.broadcastEvent("room_list", {
      type: "room_list",
      action: "removed",
      roomId: room.id,
      source: "test",
      timestamp: new Date().toISOString(),
    });

    await waitFor(() => mock.getEntry(`rooms/${room.id}/messages`)?.deleted === true, {
      label: "room deletion cleanup",
    });
    assert.equal(
      mock.listEntries("rooms/").some((entry) => entry.key === `rooms/${room.id}/messages`),
      false
    );
    assert.ok(
      mock.requests.every(
        (request) =>
          !request.pathname.startsWith("/v0/agents") && !request.pathname.includes("/send")
      )
    );
  } finally {
    await ctx.close();
  }
});

test("room message payload stays strictly below 180 KiB", async () => {
  const ctx = await setup();
  const { bridge, eventHub, roomStore, mock } = ctx;
  try {
    assert.equal(await bridge.start(), true);
    const room = roomStore.create({ name: "大消息房间", cwd: ctx.dir });

    for (let index = 0; index < 100; index += 1) {
      roomStore.appendMessages(room.id, [
        {
          role: "agent",
          engine: "dsh",
          content: `${index}:` + "x".repeat(4000),
          status: "completed",
        },
      ]);
    }
    roomStore.appendMessages(room.id, [
      {
        role: "agent",
        engine: "codex",
        content: "y".repeat(220_000),
        status: "completed",
      },
    ]);

    eventHub.broadcastEvent("room_message", {
      type: "room_message",
      op: "append",
      roomId: room.id,
      roomName: room.name,
      message: roomStore.messages(room.id).at(-1),
      timestamp: new Date().toISOString(),
    });

    const entry = await waitFor(
      () => {
        const current = mock.getEntry(`rooms/${room.id}/messages`);
        return current?.value?.totalCount === 101 ? current : null;
      },
      { label: "bounded room payload" }
    );

    const serialized = JSON.stringify(entry.value);
    assert.ok(Buffer.byteLength(serialized, "utf8") < LIMIT_BYTES);
    assert.ok(entry.value.messages.length <= 80);
    assert.equal(entry.value.truncated, true);
    assert.equal(entry.value.totalCount, 101);
    assert.ok(entry.value.messages.at(-1).content.length < 220_000);
  } finally {
    await ctx.close();
  }
});

test("SSE cmd consumption dispatches send and create_room exactly once", async () => {
  const calls = { send: [], create: [] };
  const ctx = await setup({
    stubs: {
      onSendCommand: async (args) => {
        calls.send.push(args);
        return { userMessage: { id: "msg-from-mobile" } };
      },
      onCreateRoomCommand: async (args) => {
        calls.create.push(args);
        return { id: "room-created-by-mobile", name: args.name };
      },
    },
  });
  const { bridge, mock } = ctx;
  try {
    const initialCreate = mock.writeEntry("cmd/create-initial", {
      id: "create-initial",
      action: "create_room",
      name: "手机新建房间",
      cwd: null,
      createdAt: new Date().toISOString(),
      status: "queued",
    });

    assert.equal(await bridge.start(), true);
    await waitFor(() => calls.create.length === 1, { label: "initial create_room command" });
    assert.equal(calls.create[0].name, "手机新建房间");
    await waitFor(
      () => mock.getEntry("cmd/create-initial")?.value?.status === "done",
      { label: "create_room done status" }
    );
    assert.equal(
      mock.getEntry("cmd/create-initial")?.value?.roomId,
      "room-created-by-mobile"
    );

    const liveSend = mock.writeEntry("cmd/send-live", {
      id: "send-live",
      action: "send",
      roomId: "room-1",
      content: "@codex 严格派单测试",
      replyToId: "message-7",
      createdAt: new Date().toISOString(),
      status: "queued",
    });

    await waitFor(() => calls.send.length === 1, { label: "live send command" });
    assert.deepEqual(calls.send[0], {
      roomId: "room-1",
      content: "@codex 严格派单测试",
      replyToId: "message-7",
    });
    await waitFor(() => mock.getEntry("cmd/send-live")?.value?.status === "done", {
      label: "send done status",
    });

    const statuses = mock.kvWrites
      .filter((write) => write.key === "cmd/send-live")
      .map((write) => write.value?.status);
    assert.ok(statuses.includes("processing"));
    assert.equal(statuses.at(-1), "done");
    assert.ok(statuses.indexOf("processing") < statuses.lastIndexOf("done"));

    mock.broadcastEntry(liveSend);
    mock.broadcastEntry(initialCreate);
    await delay(300);
    assert.equal(calls.send.length, 1);
    assert.equal(calls.create.length, 1);

    assert.ok(
      mock.requests.every(
        (request) =>
          !request.pathname.startsWith("/v0/agents") &&
          !request.pathname.endsWith("/send") &&
          !request.pathname.includes("/v0/agents/")
      )
    );
  } finally {
    await ctx.close();
  }
});

test("graceful degradation when the daemon socket is absent or disabled", async () => {
  const dir = await makeTempDir();
  const eventHub = new EventHub({ heartbeatMs: 60_000 });
  const roomStore = new RoomStore({
    filePath: path.join(dir, "rooms.json"),
    defaultCwd: dir,
  });
  roomStore.init();
  const bridge = new HappySyncBridge({
    roomStore,
    eventHub,
    socketPath: makeSocketPath(dir),
    token: TOKEN,
    stateFile: path.join(dir, "state.json"),
    artifactHtmlPath: path.join(dir, "artifact.html"),
    retryBaseMs: 60,
  });
  fs.writeFileSync(path.join(dir, "artifact.html"), "<h1>offline</h1>", "utf8");

  try {
    const started = await bridge.start();
    assert.equal(started, false);
    const status = bridge.getStatus();
    assert.equal(status.enabled, true);
    assert.equal(status.connected, false);
    assert.ok(["offline", "waiting", "starting"].includes(status.status));
    assert.equal(typeof status.lastError, "string");
  } finally {
    bridge.stop();
  }

  const disabled = new HappySyncBridge({
    roomStore,
    eventHub,
    socketPath: makeSocketPath(dir),
    token: TOKEN,
    stateFile: path.join(dir, "state.json"),
    disabled: true,
  });
  assert.equal(await disabled.start(), false);
  const disabledStatus = disabled.getStatus();
  assert.equal(disabledStatus.enabled, false);
  assert.equal(disabledStatus.status, "disabled");
  assert.equal(disabledStatus.connected, false);
  disabled.stop();

  const previous = process.env.AGENTHUB_HAPPY_SYNC;
  try {
    process.env.AGENTHUB_HAPPY_SYNC = "off";
    const envDisabled = new HappySyncBridge({
      roomStore,
      eventHub,
      socketPath: makeSocketPath(dir),
      token: TOKEN,
      stateFile: path.join(dir, "state.json"),
    });
    assert.equal(envDisabled.getStatus().enabled, false);
    envDisabled.stop();
  } finally {
    if (previous === undefined) delete process.env.AGENTHUB_HAPPY_SYNC;
    else process.env.AGENTHUB_HAPPY_SYNC = previous;
    eventHub.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("review regressions: mobile HTML form refs, owner guard, and rate limit", async () => {
  const html = fs.readFileSync(
    path.resolve("hub/lib/happy-mobile-artifact.html"),
    "utf8"
  );
  assert.ok(!html.includes("app.roomNameInput"), "must use el.roomNameInput");
  assert.ok(!html.includes("app.roomCwdInput"), "must use el.roomCwdInput");
  assert.ok(html.includes("el.roomNameInput.value = \"\""), "must clear el.roomNameInput");
  assert.ok(html.includes("[hidden] { display: none !important; }"), "hidden attribute must override display:flex");
  assert.ok(html.includes("visualViewport"), "must adapt to iOS virtual keyboard");
  assert.ok(html.includes("set_commander"), "must support selecting commander from mobile");
  assert.ok(html.includes("delete_room"), "must support deleting rooms from mobile");

  const calls = [];
  const commanderCalls = [];
  const ctx = await setup({
    stubs: {
      onSendCommand: async (args) => {
        calls.push(args);
        return { userMessage: { id: "m-owner" } };
      },
      onSetCommanderCommand: async (args) => {
        commanderCalls.push(args);
        return { commander: args.commander };
      },
    },
  });
  const { mock, bridge } = ctx;
  try {
    assert.equal(await bridge.start(), true);
    bridge.ownerUserId = "owner-user-1";

    // Different user's command (both object and string updatedBy shapes) must be rejected.
    const foreign = {
      key: "cmd/foreign-1",
      value: {
        id: "foreign-1",
        action: "send",
        roomId: ctx.roomStore.list()[0].id,
        content: "@codex should be blocked",
        status: "queued",
      },
      updatedBy: { kind: "user", userId: "other-user-2" },
      deleted: false,
    };
    await bridge.handleCommandEntry(foreign);
    assert.equal(calls.length, 0);
    const stored = mock.getEntry("cmd/foreign-1");
    assert.equal(stored?.value?.status, "error");
    assert.match(String(stored?.value?.error || ""), /仅限本机所属账号/);

    // Rate limit should block after 20 commands within 60 seconds.
    bridge.commandTimestamps = Array.from({ length: 20 }, () => Date.now());
    await bridge.handleCommandEntry({
      key: "cmd/rate-1",
      value: {
        id: "rate-1",
        action: "send",
        roomId: ctx.roomStore.list()[0].id,
        content: "@codex rate limited",
        status: "queued",
      },
      updatedBy: { kind: "user", userId: "owner-user-1" },
      deleted: false,
    });
    assert.equal(calls.length, 0);
    const rateStored = mock.getEntry("cmd/rate-1");
    assert.equal(rateStored?.value?.status, "error");
    assert.match(String(rateStored?.value?.error || ""), /指令过于频繁/);

    // Commander switch command should dispatch cleanly for the owner.
    bridge.commandTimestamps = [];
    await bridge.handleCommandEntry({
      key: "cmd/commander-1",
      value: {
        id: "commander-1",
        action: "set_commander",
        commander: "codex",
        status: "queued",
      },
      updatedBy: { kind: "user", userId: "owner-user-1" },
      deleted: false,
    });
    assert.deepEqual(commanderCalls, [{ commander: "codex" }]);
    const cmdStored = mock.getEntry("cmd/commander-1");
    assert.equal(cmdStored?.value?.status, "done");
    assert.equal(cmdStored?.value?.commander, "codex");
  } finally {
    await ctx.close();
  }
});

test("approvals KV sync and approval/inbox/automation commands dispatch to callbacks", async () => {
  const calls = { approve: [], inbox: [], automation: [], events: [] };
  let approvalsVersion = 1;
  const approvalCenter = {
    getMobileSnapshot() {
      const version = approvalsVersion;
      approvalsVersion += 1;
      return {
        version: 1,
        generatedAt: new Date().toISOString(),
        pendingCount: 2,
        totalCounts: { approvals: 1, history: 0, inboxPending: 1, automations: 1 },
        approvals: [
          {
            id: "apr-1",
            kind: "shell",
            title: version === 1 ? "首次审批：删除临时文件" : "二次审批：推送发布",
            severity: "high",
            status: "pending",
            roomId: "room-1",
            roomName: "联调房间",
            engine: "codex",
            summary: "rm -rf ./dist 并重新打包",
            createdAt: new Date().toISOString()
          }
        ],
        inboxPending: [
          {
            taskId: "task-1",
            roomId: "room-1",
            roomName: "联调房间",
            prompt: "整理今天的会议纪要",
            status: "pending",
            target: "claude",
            createdAt: new Date().toISOString()
          }
        ],
        alerts: [],
        automations: [
          {
            id: "auto-1",
            name: "每日站会提醒",
            enabled: true,
            intervalMinutes: 60,
            lastRunAt: null,
            lastStatus: null,
            lastSummary: "",
            runCount: 0
          }
        ]
      };
    }
  };

  const ctx = await setup({
    stubs: {
      onApprovalDecideCommand: async (args) => {
        calls.approve.push(args);
        return { approvalId: args.approvalId, decision: args.decision };
      },
      onInboxActionCommand: async (args) => {
        calls.inbox.push(args);
        return { taskId: args.taskId, action: args.action };
      },
      onRunAutomationCommand: async (args) => {
        calls.automation.push(args);
        return { automationId: args.automationId };
      }
    }
  });
  const { bridge, mock, eventHub } = ctx;
  bridge.approvalCenter = approvalCenter;
  const originalHubEvent = bridge.onHubEvent.bind(bridge);
  eventHub.addListener((event, payload) => {
    calls.events.push(event);
    originalHubEvent(event, payload);
  });
  try {
    assert.equal(await bridge.start(), true);

    // 初始整量同步即写入 state/approvals。
    const initialApprovals = await waitFor(() => mock.getEntry("state/approvals"), {
      label: "initial approvals sync",
    });
    assert.equal(initialApprovals.value.pendingCount, 2);
    assert.equal(initialApprovals.value.approvals.length, 1);
    assert.equal(initialApprovals.value.approvals[0].title, "首次审批：删除临时文件");
    assert.equal(initialApprovals.value.inboxPending[0].taskId, "task-1");
    assert.equal(initialApprovals.value.automations[0].id, "auto-1");

    // approval_center 事件只让 state/approvals 变脏并触发一次增量重写。
    eventHub.broadcastEvent("approval_center", { type: "approval_center", timestamp: new Date().toISOString() });
    await waitFor(
      () => mock.getEntry("state/approvals")?.value?.approvals?.[0]?.title === "二次审批：推送发布",
      { label: "approvals re-sync after event" }
    );

    // approval_decide
    mock.writeEntry("cmd/approve-1", {
      id: "approve-1",
      action: "approval_decide",
      approvalId: "apr-1",
      decision: "approved",
      note: "同意",
      status: "queued"
    });
    await waitFor(() => calls.approve.length === 1, { label: "approval_decide callback" });
    assert.deepEqual(calls.approve[0], { approvalId: "apr-1", decision: "approved", note: "同意" });
    await waitFor(() => mock.getEntry("cmd/approve-1")?.value?.status === "done", {
      label: "approval_decide done",
    });
    assert.equal(mock.getEntry("cmd/approve-1").value.decision, "approved");

    // inbox_action
    mock.writeEntry("cmd/inbox-1", {
      id: "inbox-1",
      action: "inbox_action",
      taskId: "task-1",
      inboxAction: "complete",
      note: "已处理",
      status: "queued"
    });
    await waitFor(() => calls.inbox.length === 1, { label: "inbox_action callback" });
    assert.deepEqual(calls.inbox[0], { taskId: "task-1", action: "complete", note: "已处理" });
    await waitFor(() => mock.getEntry("cmd/inbox-1")?.value?.status === "done", {
      label: "inbox_action done",
    });

    // run_automation
    mock.writeEntry("cmd/auto-1", {
      id: "auto-1",
      action: "run_automation",
      automationId: "auto-1",
      status: "queued"
    });
    await waitFor(() => calls.automation.length === 1, { label: "run_automation callback" });
    assert.deepEqual(calls.automation[0], { automationId: "auto-1" });
    await waitFor(() => mock.getEntry("cmd/auto-1")?.value?.status === "done", {
      label: "run_automation done",
    });

    // 非法 decision / 缺 approvalId 直接回写 error，不触发回调。
    mock.writeEntry("cmd/approve-bad", {
      id: "approve-bad",
      action: "approval_decide",
      approvalId: "apr-2",
      decision: "maybe",
      status: "queued"
    });
    await waitFor(() => mock.getEntry("cmd/approve-bad")?.value?.status === "error", {
      label: "invalid decision error",
    });
    assert.equal(calls.approve.length, 1);

    // 未注入 approvalCenter 时 approvalsPayload 回落为空骨架。
    const bare = new HappySyncBridge({ disabled: true });
    const fallback = bare.approvalsPayload();
    assert.equal(fallback.pendingCount, 0);
    assert.deepEqual(fallback.approvals, []);
    assert.deepEqual(fallback.inboxPending, []);
    assert.deepEqual(fallback.automations, []);
    assert.equal(typeof fallback.updatedAt, "string");

    assert.ok(calls.events.includes("approval_center"));
  } finally {
    await ctx.close();
  }
});
