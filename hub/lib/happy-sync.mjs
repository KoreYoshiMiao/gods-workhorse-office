/**
 * Zero-token bridge between AgentHub Mesh and a local happy-agent daemon.
 *
 * The bridge only uses happy-agent's local artifact/KV REST and SSE routes. It
 * never calls agent send routes, never creates bots or tasks, and never touches
 * Happy's MCP configuration. When the daemon is absent every failure stays in
 * memory and is retried quietly in the background.
 */

import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

export const HAPPY_ARTIFACT_TITLE = "🧭 牛马办公室 · 总指挥室";
export const HAPPY_ARTIFACT_SUMMARY =
  "牛马办公室实时群聊与多引擎 @ 派单看板（零额外 Token 消耗）";

const MESSAGES_BUDGET_BYTES = 64 * 1024;
const MAX_MESSAGES = 40;
const MAX_MESSAGE_IMAGES = 8;
const MAX_IMAGE_URL_CHARS = 1024;
const DEBOUNCE_MS = 150;
const RETRY_CAP_MS = 120_000;
const MAX_HANDLED_COMMANDS = 2000;
const COMMAND_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_COMMANDS_PER_MINUTE = 20;
const MAX_KV_PAGES = 10;
const MAX_ARTIFACT_PAGES = 5;
const TRUNCATION_SUFFIX = "\n…（内容过长已截断）";

const DISABLED_VALUES = new Set(["0", "false", "off", "no", "disabled"]);

function nowIso() {
  return new Date().toISOString();
}

function safeError(err) {
  const raw = typeof err === "string" ? err : err?.message || String(err || "");
  const text = raw
    .replace(/\\\\\.\\pipe\\happy-agent-[0-9a-f]{64}/gi, "\\\\.\\pipe\\happy-agent-<hash>")
    .replace(/[^\s]*[\\/]\.happy[\\/]agent[\\/]server\.sock/gi, "<happy-agent-socket>");
  return text.replace(/\s+/g, " ").trim().slice(0, 300);
}

function isConnectionError(err) {
  const code = String(err?.code || "");
  if (
    ["ECONNREFUSED", "ENOENT", "ECONNRESET", "EPIPE", "ETIMEDOUT", "EHOSTUNREACH"].includes(
      code
    )
  ) {
    return true;
  }
  return /timeout|socket hang up|connect|pipe/i.test(String(err?.message || ""));
}

function describeError(err) {
  const code = String(err?.code || "");
  if (["ENOENT", "ECONNREFUSED", "EHOSTUNREACH"].includes(code)) {
    return "happy-agent 未运行或不可达";
  }
  if (code === "ETIMEDOUT") return "happy-agent 请求超时";
  return safeError(err);
}

function expandHome(input) {
  const raw = typeof input === "string" ? input.trim() : "";
  if (!raw) return raw;
  if (raw === "~") return os.homedir();
  if (raw.startsWith("~/") || raw.startsWith("~\\")) {
    return path.join(os.homedir(), raw.slice(2));
  }
  return raw;
}

function isDisabledValue(value) {
  return DISABLED_VALUES.has(String(value ?? "").trim().toLowerCase());
}

/**
 * Exact parity with happy-agent's localAgentSocketPath().
 */
export function resolveHappyAgentSocketPath(agentDir, platform = process.platform) {
  const dir = String(agentDir || "");
  if (platform === "win32") {
    const digest = createHash("sha256")
      .update(path.win32.resolve(dir).toLowerCase())
      .digest("hex");
    return `\\\\.\\pipe\\happy-agent-${digest}`;
  }
  return path.join(dir, "server.sock");
}

function byteLength(value) {
  return Buffer.byteLength(JSON.stringify(value), "utf8");
}

function normalizeMessage(message) {
  const images = Array.isArray(message?.images)
    ? message.images
        .filter((item) => typeof item === "string" && item)
        .slice(0, MAX_MESSAGE_IMAGES)
        .map((item) => item.slice(0, MAX_IMAGE_URL_CHARS))
    : [];

  return {
    id: typeof message?.id === "string" ? message.id : "",
    role: typeof message?.role === "string" ? message.role : "agent",
    sender: message?.sender ?? null,
    engine: message?.engine ?? null,
    content: typeof message?.content === "string" ? message.content : "",
    images,
    replyToId: message?.replyToId ?? null,
    status: message?.status ?? "completed",
    createdAt: message?.createdAt ?? null,
    completedAt: message?.completedAt ?? null,
  };
}

/**
 * Build the bounded KV payload for one room. The result is always strictly
 * smaller than 180 KiB, even when a single message is enormous.
 */
export function buildRoomMessagesPayload(room, messages) {
  const source = Array.isArray(messages) ? messages : [];
  const totalCount = source.length;
  let truncated = totalCount > MAX_MESSAGES;
  let list = source.slice(-MAX_MESSAGES).map(normalizeMessage);

  const makePayload = (items) => ({
    roomId: room?.id ?? "",
    roomName: room?.name ?? "",
    totalCount,
    truncated,
    messages: items,
  });

  let payload = makePayload(list);
  while (byteLength(payload) >= MESSAGES_BUDGET_BYTES && list.length > 1) {
    list = list.slice(1);
    truncated = true;
    payload = makePayload(list);
  }

  if (byteLength(payload) >= MESSAGES_BUDGET_BYTES && list.length === 1) {
    const single = { ...list[0], images: [] };
    truncated = true;
    const source = String(single.content || "");
    let low = 0;
    let high = source.length;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      single.content = `${source.slice(0, mid)}${TRUNCATION_SUFFIX}`;
      if (byteLength(makePayload([single])) < MESSAGES_BUDGET_BYTES) low = mid;
      else high = mid - 1;
    }
    single.content = `${source.slice(0, low)}${TRUNCATION_SUFFIX}`;
    list = [single];
    payload = makePayload(list);
    if (byteLength(payload) >= MESSAGES_BUDGET_BYTES) {
      single.content = "";
      payload = makePayload(list);
    }
  }

  while (byteLength(payload) >= MESSAGES_BUDGET_BYTES && list.length > 0) {
    list = list.slice(1);
    truncated = true;
    payload = makePayload(list);
  }

  return payload;
}

export class HappySyncBridge {
  constructor({
    roomStore = null,
    eventHub = null,
    onSendCommand = async () => ({}),
    onCreateRoomCommand = async () => ({}),
    onDeleteRoomCommand = async () => ({}),
    onSetCommanderCommand = async () => ({}),
    approvalCenter = null,
    onApprovalDecideCommand = null,
    onInboxActionCommand = null,
    onRunAutomationCommand = null,
    socketPath = null,
    token = null,
    happyHomeDir = null,
    stateFile = null,
    artifactHtmlPath = null,
    disabled = null,
    retryBaseMs = 15_000,
    platform = process.platform,
  } = {}) {
    this.roomStore = roomStore;
    this.eventHub = eventHub;
    this.onSendCommand = onSendCommand;
    this.onCreateRoomCommand = onCreateRoomCommand;
    this.onDeleteRoomCommand = onDeleteRoomCommand;
    this.onSetCommanderCommand = onSetCommanderCommand;
    this.approvalCenter = approvalCenter;
    this.onApprovalDecideCommand = onApprovalDecideCommand;
    this.onInboxActionCommand = onInboxActionCommand;
    this.onRunAutomationCommand = onRunAutomationCommand;
    this.platform = platform;

    this.happyHomeDir = path.resolve(
      expandHome(happyHomeDir || process.env.HAPPY_HOME_DIR || "~/.happy")
    );
    this.agentDir = path.join(this.happyHomeDir, "agent");
    this.tokenPath = path.join(this.agentDir, "token");
    this.tokenOverride = typeof token === "string" ? token.trim() : null;
    this.socketPath =
      socketPath || resolveHappyAgentSocketPath(this.agentDir, this.platform);

    this.stateFile =
      stateFile ||
      fileURLToPath(new URL("../data/happy-sync.json", import.meta.url));
    this.fallbackStateFile = stateFile
      ? null
      : path.join(os.homedir(), ".agenthub-mesh", "happy-sync.json");
    this.artifactHtmlPath =
      artifactHtmlPath ||
      fileURLToPath(new URL("./happy-mobile-artifact.html", import.meta.url));
    this.artifactIconPath = fileURLToPath(
      new URL("../../assets/icon.png", import.meta.url)
    );

    this.disabled =
      typeof disabled === "boolean"
        ? disabled
        : isDisabledValue(process.env.AGENTHUB_HAPPY_SYNC);
    this.retryBaseMs = Math.max(10, Number(retryBaseMs) || 15_000);

    this.running = false;
    this.connected = false;
    this.status = this.disabled ? "disabled" : "stopped";
    this.artifactId = null;
    this.htmlHash = null;
    this.lastSyncAt = null;
    this.lastError = null;

    this.retryAttempt = 0;
    this.retryTimer = null;
    this.connectPromise = null;
    this.writeQueue = Promise.resolve();
    this.debounceTimers = new Map();
    this.handledCommands = new Set();
    this.commandTimestamps = [];
    this.ownerUserId = null;

    this.sseReq = null;
    this.sseRes = null;
    this.streamGen = 0;
    this.streamEnded = false;
  }

  readToken() {
    if (this.tokenOverride) return this.tokenOverride;
    try {
      return fs.readFileSync(this.tokenPath, "utf8").trim();
    } catch {
      return "";
    }
  }

  readState() {
    const candidates = [this.stateFile, this.fallbackStateFile].filter(Boolean);
    for (const candidate of candidates) {
      try {
        const parsed = JSON.parse(fs.readFileSync(candidate, "utf8"));
        if (parsed && typeof parsed === "object") {
          if (typeof parsed.artifactId === "string") this.artifactId = parsed.artifactId;
          if (typeof parsed.htmlHash === "string") this.htmlHash = parsed.htmlHash;
          return;
        }
      } catch {
        // Missing or malformed state is normal on first run.
      }
    }
  }

  saveState(artifact) {
    const next = {
      artifactId: artifact?.id || this.artifactId,
      htmlHash: this.htmlHash,
      updatedAt: nowIso(),
    };
    const writeTarget = (target) => {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const tmp = `${target}.tmp-${process.pid}-${Date.now()}`;
      fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, "utf8");
      try {
        fs.renameSync(tmp, target);
      } catch {
        fs.copyFileSync(tmp, target);
        fs.rmSync(tmp, { force: true });
      }
    };
    const candidates = [this.stateFile, this.fallbackStateFile].filter(Boolean);
    for (const candidate of candidates) {
      try {
        writeTarget(candidate);
        return;
      } catch {
        // Try fallback path (e.g. read-only macOS .app bundle Resources dir).
      }
    }
  }

  getStatus() {
    return {
      enabled: !this.disabled,
      connected: this.connected,
      status: this.status,
      artifactId: this.artifactId,
      artifactTitle: HAPPY_ARTIFACT_TITLE,
      lastSyncAt: this.lastSyncAt,
      lastError: this.lastError,
    };
  }

  async start() {
    if (this.disabled) {
      this.status = "disabled";
      return false;
    }
    if (this.running) {
      if (!this.connectPromise) return this.connected;
      try {
        return await this.connectPromise;
      } catch {
        return false;
      }
    }
    this.running = true;
    this.status = "connecting";
    this.lastError = null;
    this.retryAttempt = 0;
    this.readState();
    return this.attemptConnect();
  }

  stop() {
    this.running = false;
    this.connected = false;
    this.status = this.disabled ? "disabled" : "stopped";
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    for (const timer of this.debounceTimers.values()) clearTimeout(timer);
    this.debounceTimers.clear();
    this.closeStream();
  }

  closeStream() {
    const req = this.sseReq;
    this.sseReq = null;
    this.sseRes = null;
    if (req) {
      try {
        req.destroy();
      } catch {
        // Stream already gone.
      }
    }
  }

  scheduleRetry() {
    if (!this.running || this.retryTimer) return;
    const delay = Math.min(
      this.retryBaseMs * 2 ** Math.min(this.retryAttempt, 6),
      RETRY_CAP_MS
    );
    this.retryAttempt += 1;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.attemptConnect();
    }, delay);
    this.retryTimer.unref?.();
  }

  async attemptConnect() {
    if (!this.running || (this.connected && this.sseReq)) return this.connected;
    if (this.connectPromise) return this.connectPromise;

    this.connectPromise = this.connectInternal();
    try {
      return await this.connectPromise;
    } catch (err) {
      this.connected = false;
      if (!this.running) {
        this.status = this.disabled ? "disabled" : "stopped";
        return false;
      }
      this.status = this.disabled ? "disabled" : "offline";
      this.lastError = describeError(err);
      this.closeStream();
      this.scheduleRetry();
      return false;
    } finally {
      this.connectPromise = null;
    }
  }

  async connectInternal() {
    const token = this.readToken();
    if (!token) throw new Error("happy-agent token 不可用");
    this.token = token;

    const health = await this.request("GET", "/v0/health", { timeoutMs: 3000 });
    if (health.status !== 200) {
      throw new Error(`happy-agent health HTTP ${health.status}`);
    }
    if (health.json?.ready !== true) {
      this.status = "starting";
      this.lastError = null;
      this.scheduleRetry();
      return false;
    }
    if (!this.running) return false;

    let html;
    try {
      html = fs.readFileSync(this.artifactHtmlPath, "utf8");
    } catch {
      throw new Error("happy-agent artifact HTML 不可用");
    }
    const artifact = await this.ensureArtifact(html);
    if (!this.running) return false;
    const withImage = await this.ensureArtifactImage(artifact);
    if (!this.running) return false;
    this.artifactId = (withImage || artifact).id;
    this.saveState(withImage || artifact);
    await this.probeOwnerUser();

    this.streamEnded = false;
    const gen = await this.openCommandStream();
    if (!this.running) {
      this.closeStream();
      return false;
    }
    this.status = "syncing";

    try {
      await this.fetchQueuedCommands();
      await this.syncAllNow();
      if (!this.running) return false;
      if (this.streamEnded || gen !== this.streamGen || !this.sseReq) {
        throw new Error("happy-agent 命令流已断开");
      }
      this.connected = true;
      this.status = "online";
      this.lastError = null;
      this.retryAttempt = 0;
      this.lastSyncAt = nowIso();
      void this.cleanupCommands();
      return true;
    } catch (err) {
      this.connected = false;
      this.closeStream();
      throw err;
    }
  }

  request(method, requestPath, { headers = {}, body = null, timeoutMs = 5000 } = {}) {
    return new Promise((resolve, reject) => {
      const payload =
        body === null || body === undefined ? null : Buffer.from(JSON.stringify(body), "utf8");
      const allHeaders = {
        Authorization: `Bearer ${this.token || this.readToken()}`,
        Accept: "application/json",
        ...(payload
          ? { "Content-Type": "application/json", "Content-Length": payload.length }
          : {}),
        ...headers,
      };

      let req;
      try {
        req = http.request(
          {
            socketPath: this.socketPath,
            method,
            path: requestPath,
            headers: allHeaders,
          },
          (res) => {
            const chunks = [];
            res.on("data", (chunk) => chunks.push(chunk));
            res.on("end", () => {
              const text = Buffer.concat(chunks).toString("utf8");
              let json = null;
              try {
                json = text ? JSON.parse(text) : null;
              } catch {
                json = null;
              }
              resolve({ status: res.statusCode || 0, headers: res.headers, text, json });
            });
            res.on("error", reject);
          }
        );
      } catch (err) {
        reject(err);
        return;
      }

      req.setTimeout(timeoutMs, () => {
        const err = new Error("happy-agent 请求超时");
        err.code = "ETIMEDOUT";
        req.destroy(err);
      });
      req.on("error", reject);
      if (payload) req.write(payload);
      req.end();
    });
  }

  async getArtifact(id) {
    const res = await this.request("GET", `/v0/artifacts/${encodeURIComponent(id)}`);
    if (res.status === 404) return null;
    if (res.status !== 200 || !res.json?.artifact) {
      throw new Error(`happy-agent artifact HTTP ${res.status}`);
    }
    return res.json.artifact;
  }

  async findArtifactByTitle() {
    let cursor = null;
    for (let page = 0; page < MAX_ARTIFACT_PAGES; page += 1) {
      const qs = cursor
        ? `/v0/artifacts?type=html&limit=50&pageCursor=${encodeURIComponent(cursor)}`
        : "/v0/artifacts?type=html&limit=50";
      const res = await this.request("GET", qs);
      if (res.status === 404) return null;
      if (res.status !== 200) {
        throw new Error(`happy-agent artifacts HTTP ${res.status}`);
      }
      const list = Array.isArray(res.json?.artifacts) ? res.json.artifacts : [];
      const found = list.find(
        (item) =>
          item?.title === HAPPY_ARTIFACT_TITLE && item?.status !== "deleted" && item?.id
      );
      if (found) return found;
      cursor = typeof res.json?.nextPageCursor === "string" ? res.json.nextPageCursor : null;
      if (!cursor) break;
    }
    return null;
  }

  async probeOwnerUser() {
    if (!this.artifactId) return;
    try {
      const res = await this.request(
        "GET",
        `/v0/artifacts/${encodeURIComponent(this.artifactId)}/api/v1/me`,
        { timeoutMs: 2500 }
      );
      if (res.status === 200 && typeof res.json?.user?.id === "string" && res.json.user.id) {
        this.ownerUserId = res.json.user.id;
      }
    } catch {
      // Optional identity probe; standalone mode may omit user IDs.
    }
  }

  async createArtifact(html) {
    const res = await this.request("POST", "/v0/artifacts", {
      body: {
        mutationId: randomUUID(),
        type: "html",
        title: HAPPY_ARTIFACT_TITLE,
        summary: HAPPY_ARTIFACT_SUMMARY,
        files: [{ path: "index.html", text: html }],
      },
    });
    if ((res.status === 200 || res.status === 201) && res.json?.artifact) {
      return res.json.artifact;
    }
    throw new Error(`happy-agent artifact create HTTP ${res.status}`);
  }

  async patchArtifact(artifact, html) {
    const patch = async (current) => {
      const res = await this.request(
        "PATCH",
        `/v0/artifacts/${encodeURIComponent(current.id)}`,
        {
          headers: { "If-Match": current.version },
          body: {
            mutationId: randomUUID(),
            summary: HAPPY_ARTIFACT_SUMMARY,
            files: [{ path: "index.html", text: html }],
          },
        }
      );
      return res;
    };

    let res = await patch(artifact);
    if (res.status === 409) {
      const latest = await this.getArtifact(artifact.id);
      if (latest) res = await patch(latest);
    }
    if (res.status !== 200 || !res.json?.artifact) {
      throw new Error(`happy-agent artifact patch HTTP ${res.status}`);
    }
    return res.json.artifact;
  }

  async ensureArtifact(html) {
    const currentHash = createHash("sha256").update(html).digest("hex");
    const storedHash = this.htmlHash;
    let artifact = null;
    if (this.artifactId) {
      const current = await this.getArtifact(this.artifactId);
      if (current && current.status !== "deleted") artifact = current;
    }
    if (!artifact) artifact = await this.findArtifactByTitle();

    if (!artifact) {
      const created = await this.createArtifact(html);
      this.htmlHash = currentHash;
      return created;
    }

    const remoteHash =
      typeof artifact.entry?.sha256 === "string" ? artifact.entry.sha256 : null;
    if (storedHash === currentHash || remoteHash === currentHash) {
      this.htmlHash = currentHash;
      return artifact;
    }

    const updated = await this.patchArtifact(artifact, html);
    this.htmlHash = currentHash;
    return updated;
  }

  async ensureArtifactImage(artifact) {
    if (!artifact?.id || !artifact?.version || !this.artifactIconPath) return artifact;
    let iconBytes;
    try {
      iconBytes = fs.readFileSync(this.artifactIconPath);
    } catch {
      return artifact;
    }
    if (!iconBytes || iconBytes.length === 0) return artifact;
    const data = iconBytes.toString("base64");
    const put = async (target) =>
      this.request("PUT", `/v0/artifacts/${encodeURIComponent(target.id)}/image`, {
        headers: { "If-Match": String(target.version) },
        body: { data, mutationId: randomUUID() },
      });
    try {
      let res = await put(artifact);
      if (res.status === 409) {
        const latest = await this.getArtifact(artifact.id);
        if (latest?.version) res = await put(latest);
      }
      if (res.status === 200 && res.json?.artifact) {
        return res.json.artifact;
      }
    } catch {
      // Best-effort cover icon upload; older happy-agent versions may omit /image.
    }
    return artifact;
  }

  async setKv(key, value) {
    if (!this.artifactId) throw new Error("happy-agent artifact 尚未就绪");
    const res = await this.request(
      "PUT",
      `/v0/artifacts/${encodeURIComponent(this.artifactId)}/api/v1/kv/entry?key=${encodeURIComponent(key)}`,
      { body: { value } }
    );
    if (res.status !== 200) {
      throw new Error(`happy-agent KV write HTTP ${res.status}`);
    }
    return res.json?.entry || null;
  }

  async deleteKv(key) {
    if (!this.artifactId) return;
    const res = await this.request(
      "DELETE",
      `/v0/artifacts/${encodeURIComponent(this.artifactId)}/api/v1/kv/entry?key=${encodeURIComponent(key)}`
    );
    if (res.status !== 200 && res.status !== 404) {
      throw new Error(`happy-agent KV delete HTTP ${res.status}`);
    }
  }

  async listKv(prefix) {
    if (!this.artifactId) return [];
    const all = [];
    let cursor = null;
    for (let page = 0; page < MAX_KV_PAGES; page += 1) {
      const qs = cursor
        ? `/v0/artifacts/${encodeURIComponent(this.artifactId)}/api/v1/kv?prefix=${encodeURIComponent(prefix)}&limit=1000&pageCursor=${encodeURIComponent(cursor)}`
        : `/v0/artifacts/${encodeURIComponent(this.artifactId)}/api/v1/kv?prefix=${encodeURIComponent(prefix)}&limit=1000`;
      const res = await this.request("GET", qs);
      if (res.status !== 200) {
        throw new Error(`happy-agent KV list HTTP ${res.status}`);
      }
      if (Array.isArray(res.json?.entries)) all.push(...res.json.entries);
      cursor = typeof res.json?.nextPageCursor === "string" ? res.json.nextPageCursor : null;
      if (!cursor) break;
    }
    return all;
  }

  agentsPayload() {
    const snapshot = this.eventHub?.snapshot?.() || {};
    return {
      commander: snapshot.commander || "agy",
      activeAgents: Array.isArray(snapshot.activeAgents) ? snapshot.activeAgents : [],
      timestamp: snapshot.timestamp || nowIso(),
    };
  }

  roomsIndexPayload() {
    const rooms =
      typeof this.roomStore?.list === "function" ? this.roomStore.list() : [];
    return {
      rooms: rooms.map((room) => ({
        id: room.id,
        name: room.name,
        cwd: room.cwd,
        members: Array.isArray(room.members) ? room.members : [],
        messageCount: Number.isInteger(room.messageCount) ? room.messageCount : 0,
        lastMessageAt: room.lastMessageAt ?? null,
        updatedAt: room.updatedAt ?? null,
      })),
      updatedAt: nowIso(),
    };
  }

  roomMessagesPayload(roomId) {
    const room = this.roomStore?.get?.(roomId);
    if (!room) return null;
    const messages = Array.isArray(room.messages) ? room.messages : [];
    return buildRoomMessagesPayload(room, messages);
  }

  /**
   * Approval center / inbox / automation snapshot for the mobile artifact.
   * Falls back to an empty skeleton when no approval center is wired in.
   */
  approvalsPayload() {
    if (this.approvalCenter && typeof this.approvalCenter.getMobileSnapshot === "function") {
      try {
        const snapshot = this.approvalCenter.getMobileSnapshot();
        if (snapshot && typeof snapshot === "object") return snapshot;
      } catch {
        // Fall through to the empty skeleton.
      }
    }
    return {
      pendingCount: 0,
      approvals: [],
      inboxPending: [],
      alerts: [],
      automations: [],
      updatedAt: nowIso(),
    };
  }

  async syncAllNow() {
    if (!this.artifactId || (!this.connected && this.status !== "syncing")) return false;
    for (const timer of this.debounceTimers.values()) clearTimeout(timer);
    this.debounceTimers.clear();

    const rooms =
      typeof this.roomStore?.list === "function" ? this.roomStore.list() : [];
    let existing = [];
    try {
      existing = await this.listKv("rooms/");
    } catch {
      existing = [];
    }

    await this.setKv("state/agents", this.agentsPayload());
    await this.setKv("state/approvals", this.approvalsPayload());
    await this.setKv("rooms/index", this.roomsIndexPayload());
    for (const room of rooms) {
      const payload = this.roomMessagesPayload(room.id);
      if (payload) await this.setKv(`rooms/${room.id}/messages`, payload);
    }

    const liveKeys = new Set(rooms.map((room) => `rooms/${room.id}/messages`));
    for (const entry of existing) {
      if (!entry || entry.deleted || typeof entry.key !== "string") continue;
      if (entry.key === "rooms/index") continue;
      if (!entry.key.startsWith("rooms/") || !entry.key.endsWith("/messages")) continue;
      if (!liveKeys.has(entry.key)) await this.deleteKv(entry.key);
    }

    this.lastSyncAt = nowIso();
    this.lastError = null;
    return true;
  }

  async syncKey(key) {
    if (!this.artifactId || !this.connected) return;
    if (key === "state/agents") {
      await this.setKv(key, this.agentsPayload());
      return;
    }
    if (key === "rooms/index") {
      await this.setKv(key, this.roomsIndexPayload());
      return;
    }
    if (key === "state/approvals") {
      await this.setKv(key, this.approvalsPayload());
      return;
    }
    if (key.startsWith("rooms/") && key.endsWith("/messages")) {
      const roomId = key.slice("rooms/".length, -"/messages".length);
      const payload = this.roomMessagesPayload(roomId);
      if (payload) await this.setKv(key, payload);
      else await this.deleteKv(key);
    }
  }

  markDirty(key) {
    if (!this.running || !this.connected || !this.artifactId) return;
    if (this.debounceTimers.has(key)) return;
    const timer = setTimeout(() => {
      this.debounceTimers.delete(key);
      this.writeQueue = this.writeQueue
        .then(async () => {
          await this.syncKey(key);
          this.lastSyncAt = nowIso();
          this.lastError = null;
        })
        .catch((err) => {
          this.lastError = describeError(err);
          if (isConnectionError(err)) this.handleDisconnect(err);
        });
    }, DEBOUNCE_MS);
    timer.unref?.();
    this.debounceTimers.set(key, timer);
  }

  onHubEvent(event, payload) {
    if (!this.running || this.disabled) return;
    if (event === "agent_state") {
      this.markDirty("state/agents");
      return;
    }
    if (event === "approval_center") {
      this.markDirty("state/approvals");
      return;
    }
    if (event === "room_list") {
      this.markDirty("rooms/index");
      if (payload?.roomId) this.markDirty(`rooms/${payload.roomId}/messages`);
      return;
    }
    if (event === "room_message" && payload?.roomId) {
      this.markDirty(`rooms/${payload.roomId}/messages`);
      this.markDirty("rooms/index");
    }
  }

  handleDisconnect(err) {
    if (!this.running) return;
    this.connected = false;
    this.status = "offline";
    this.lastError = describeError(err);
    this.closeStream();
    this.scheduleRetry();
  }

  async openCommandStream() {
    const gen = ++this.streamGen;
    await new Promise((resolve, reject) => {
      let settled = false;
      const req = http.request(
        {
          socketPath: this.socketPath,
          method: "GET",
          path: `/v0/artifacts/${encodeURIComponent(this.artifactId)}/api/v1/kv/events?prefix=${encodeURIComponent("cmd/")}`,
          headers: {
            Authorization: `Bearer ${this.token}`,
            Accept: "text/event-stream",
            "Cache-Control": "no-cache",
          },
        },
        (res) => {
          if (res.statusCode !== 200) {
            res.resume();
            if (!settled) {
              settled = true;
              reject(new Error(`happy-agent KV events HTTP ${res.statusCode}`));
            }
            return;
          }

          this.sseReq = req;
          this.sseRes = res;
          res.setEncoding("utf8");
          let buffer = "";
          res.on("data", (chunk) => {
            buffer += chunk;
            let boundary = /\r?\n\r?\n/.exec(buffer);
            while (boundary) {
              const frame = buffer.slice(0, boundary.index);
              buffer = buffer.slice(boundary.index + boundary[0].length);
              this.handleSseFrame(frame, gen);
              boundary = /\r?\n\r?\n/.exec(buffer);
            }
          });
          res.on("end", () => this.onStreamClosed(gen, new Error("happy-agent 命令流结束")));
          res.on("error", (err) => this.onStreamClosed(gen, err));
          if (!settled) {
            settled = true;
            resolve();
          }
        }
      );
      req.setTimeout(60_000, () => {
        const err = new Error("happy-agent 命令流超时");
        err.code = "ETIMEDOUT";
        req.destroy(err);
      });
      req.on("error", (err) => {
        if (!settled) {
          settled = true;
          reject(err);
        } else {
          this.onStreamClosed(gen, err);
        }
      });
      this.sseReq = req;
      req.end();
    });
    return gen;
  }

  onStreamClosed(gen, err) {
    if (gen !== this.streamGen) return;
    this.streamEnded = true;
    this.sseReq = null;
    this.sseRes = null;
    if (this.connected) this.handleDisconnect(err);
  }

  handleSseFrame(frame, gen = this.streamGen) {
    let event = "message";
    let id = null;
    const dataLines = [];
    for (const rawLine of String(frame || "").split(/\r?\n/)) {
      if (!rawLine || rawLine.startsWith(":")) continue;
      const colon = rawLine.indexOf(":");
      const field = colon === -1 ? rawLine : rawLine.slice(0, colon);
      let value = colon === -1 ? "" : rawLine.slice(colon + 1);
      if (value.startsWith(" ")) value = value.slice(1);
      if (field === "event") event = value;
      else if (field === "data") dataLines.push(value);
      else if (field === "id") id = value;
    }
    if (dataLines.length === 0) return;

    let data = null;
    try {
      data = JSON.parse(dataLines.join("\n"));
    } catch {
      return;
    }

    if (event === "change") {
      this.enqueueCommand(data);
    } else if (event === "ready") {
      void this.fetchQueuedCommands().catch(() => {});
    } else if (event === "reset") {
      void this.fetchQueuedCommands().catch(() => {});
    } else if (event === "closed") {
      this.onStreamClosed(gen, new Error(`happy-agent 命令流关闭: ${data?.reason || "closed"}`));
    }
  }

  async fetchQueuedCommands() {
    if (!this.artifactId) return;
    const entries = await this.listKv("cmd/");
    for (const entry of entries) {
      this.enqueueCommand(entry);
    }
  }

  enqueueCommand(entry) {
    if (!entry || entry.deleted || typeof entry.key !== "string") return;
    if (!entry.key.startsWith("cmd/")) return;
    void this.handleCommandEntry(entry).catch((err) => {
      this.lastError = describeError(err);
    });
  }

  rememberCommand(cmdId) {
    this.handledCommands.add(cmdId);
    while (this.handledCommands.size > MAX_HANDLED_COMMANDS) {
      const oldest = this.handledCommands.values().next().value;
      this.handledCommands.delete(oldest);
    }
  }

  async handleCommandEntry(entry) {
    const key = entry.key;
    const cmdId = key.slice("cmd/".length);
    if (!cmdId || this.handledCommands.has(cmdId)) return;

    const value = entry.value;
    if (!value || typeof value !== "object" || value.status !== "queued") return;

    const actorUserId =
      typeof entry.updatedBy === "string"
        ? entry.updatedBy
        : typeof entry.updatedBy?.userId === "string"
          ? entry.updatedBy.userId
          : null;
    if (this.ownerUserId && actorUserId && actorUserId !== this.ownerUserId) {
      this.rememberCommand(cmdId);
      try {
        await this.setKv(key, {
          ...value,
          status: "error",
          error: "仅限本机所属账号下发指令",
          completedAt: nowIso(),
        });
      } catch {
        // Ignore refusal write failures.
      }
      return;
    }

    const now = Date.now();
    this.commandTimestamps = this.commandTimestamps.filter((ts) => now - ts < 60_000);
    if (this.commandTimestamps.length >= MAX_COMMANDS_PER_MINUTE) {
      this.rememberCommand(cmdId);
      try {
        await this.setKv(key, {
          ...value,
          status: "error",
          error: "指令过于频繁，请稍后再试",
          completedAt: nowIso(),
        });
      } catch {
        // Ignore rate-limit write failures.
      }
      return;
    }
    this.commandTimestamps.push(now);

    this.rememberCommand(cmdId);
    try {
      await this.setKv(key, { ...value, status: "processing", processingAt: nowIso() });
    } catch (err) {
      this.handledCommands.delete(cmdId);
      throw err;
    }
    if (!this.running) return;

    try {
      let result = {};
      if (value.action === "send") {
        if (typeof value.roomId !== "string" || !value.roomId) {
          throw new Error("send 指令缺少 roomId");
        }
        if (typeof value.content !== "string" || !value.content.trim()) {
          throw new Error("send 指令缺少 content");
        }
        const attachments = Array.isArray(value.attachments)
          ? value.attachments
              .slice(0, 3)
              .filter(
                (item) =>
                  item &&
                  typeof item.dataUrl === "string" &&
                  /^data:image\/(?:jpeg|jpg|png|webp);base64,/i.test(item.dataUrl)
              )
              .map((item) => ({
                name: typeof item.name === "string" ? item.name.slice(0, 80) : "photo.jpg",
                mime: typeof item.mime === "string" ? item.mime : "image/jpeg",
                dataUrl: item.dataUrl,
              }))
          : [];
        const sendArgs = {
          roomId: value.roomId,
          content: value.content,
          replyToId:
            typeof value.replyToId === "string" && value.replyToId
              ? value.replyToId
              : null,
        };
        if (attachments.length > 0) sendArgs.attachments = attachments;
        result = await this.onSendCommand(sendArgs);
      } else if (value.action === "create_room") {
        if (typeof value.name !== "string" || !value.name.trim()) {
          throw new Error("create_room 指令缺少 name");
        }
        const args = { name: value.name };
        if (typeof value.cwd === "string" && value.cwd) args.cwd = value.cwd;
        if (Array.isArray(value.members)) args.members = value.members;
        result = await this.onCreateRoomCommand(args);
      } else if (value.action === "delete_room") {
        if (typeof value.roomId !== "string" || !value.roomId.trim()) {
          throw new Error("delete_room 指令缺少 roomId");
        }
        result = await this.onDeleteRoomCommand({ roomId: value.roomId.trim() });
      } else if (value.action === "set_commander") {
        if (typeof value.commander !== "string" || !value.commander.trim()) {
          throw new Error("set_commander 指令缺少 commander");
        }
        result = await this.onSetCommanderCommand({ commander: value.commander.trim() });
      } else if (value.action === "approval_decide") {
        const approvalId =
          typeof value.approvalId === "string" ? value.approvalId.trim() : "";
        if (!approvalId) throw new Error("approval_decide 指令缺少 approvalId");
        const decision = typeof value.decision === "string" ? value.decision.trim() : "";
        if (!["approved", "skipped", "rejected"].includes(decision)) {
          throw new Error("approval_decide 指令缺少有效 decision");
        }
        if (typeof this.onApprovalDecideCommand !== "function") {
          throw new Error("approval_decide 暂不可用");
        }
        const note = typeof value.note === "string" ? value.note : undefined;
        result = await this.onApprovalDecideCommand({
          approvalId,
          decision,
          ...(note !== undefined ? { note } : {}),
        });
      } else if (value.action === "inbox_action") {
        const taskId = typeof value.taskId === "string" ? value.taskId.trim() : "";
        if (!taskId) throw new Error("inbox_action 指令缺少 taskId");
        const inboxAction =
          typeof value.inboxAction === "string" ? value.inboxAction.trim() : "";
        if (!["complete", "skip", "retry"].includes(inboxAction)) {
          throw new Error("inbox_action 指令缺少有效 inboxAction");
        }
        if (typeof this.onInboxActionCommand !== "function") {
          throw new Error("inbox_action 暂不可用");
        }
        const note = typeof value.note === "string" ? value.note : undefined;
        result = await this.onInboxActionCommand({
          taskId,
          action: inboxAction,
          ...(note !== undefined ? { note } : {}),
        });
      } else if (value.action === "run_automation") {
        const automationId =
          typeof value.automationId === "string" ? value.automationId.trim() : "";
        if (!automationId) throw new Error("run_automation 指令缺少 automationId");
        if (typeof this.onRunAutomationCommand !== "function") {
          throw new Error("run_automation 暂不可用");
        }
        result = await this.onRunAutomationCommand({ automationId });
      } else {
        throw new Error(`不支持的指令: ${String(value.action)}`);
      }

      const done = {
        ...value,
        attachments: undefined,
        status: "done",
        completedAt: nowIso(),
      };
      if (value.action === "send") {
        done.roomId = value.roomId;
        if (result?.userMessage?.id) done.messageId = result.userMessage.id;
      } else if (value.action === "delete_room") {
        done.roomId = value.roomId;
      } else if (value.action === "set_commander") {
        done.commander = result?.commander || value.commander;
      } else if (value.action === "approval_decide") {
        done.approvalId = value.approvalId;
        done.decision = result?.decision || value.decision;
      } else if (value.action === "inbox_action") {
        done.taskId = value.taskId;
        done.inboxAction = value.inboxAction;
      } else if (value.action === "run_automation") {
        done.automationId = value.automationId;
      } else {
        const roomId = result?.roomId || result?.id || null;
        if (roomId) done.roomId = roomId;
        if (result?.name) done.roomName = result.name;
      }
      await this.setKv(key, done);
    } catch (err) {
      try {
        await this.setKv(key, {
          ...value,
          status: "error",
          error: safeError(err),
          completedAt: nowIso(),
        });
      } catch {
        // The command stays "processing"; a later replay must not run it twice.
      }
    }
  }

  async cleanupCommands() {
    try {
      const entries = await this.listKv("cmd/");
      const now = Date.now();
      let removed = 0;
      for (const entry of entries) {
        if (!entry || entry.deleted || typeof entry.key !== "string") continue;
        const value = entry.value;
        if (!value || (value.status !== "done" && value.status !== "error")) continue;
        const at = value.completedAt ? Date.parse(value.completedAt) : entry.updatedAt;
        if (!Number.isFinite(at) || now - at <= COMMAND_TTL_MS) continue;
        await this.deleteKv(entry.key);
        removed += 1;
        if (removed >= 20) break;
      }
    } catch {
      // Cleanup is best effort.
    }
  }
}
