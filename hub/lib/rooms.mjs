/**
 * Persistent command-room store.
 *
 * Rooms are stored as plain JSON (hub/data/rooms.json) with optional Markdown
 * snapshots saved under hub/data/archives/. Every mutation is serialized
 * through a small write queue so concurrent API calls cannot lose messages.
 */

import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { ENGINE_IDS } from "./events.mjs";

const NAME_LIMIT = 80;
const CONTENT_LIMIT = 64_000;
const ENGINE_SET = new Set(ENGINE_IDS);
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const FORK_SUFFIX = " · 分叉";

export const DEFAULT_LIFECYCLE_POLICY = Object.freeze({
  autoArchiveEnabled: true,
  autoArchiveDays: 3,
  maxActiveRooms: 15,
  autoExportOnArchive: true,
  autoDeleteArchivedDays: 0, // 0 = disabled by default for safety
  protectDefaultRoom: true,
  protectPinnedRooms: true,
  protectRadarRooms: true,
});

export class RoomError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.name = "RoomError";
    this.statusCode = statusCode;
  }
}

function parseTimeMs(iso) {
  if (typeof iso !== "string" || !iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

function stripRoomPrefix(name) {
  return String(name || "").replace(/^🧭\s*/, "").trim();
}

function clampInt(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(num)));
}

function cleanPolicy(patch, base = DEFAULT_LIFECYCLE_POLICY) {
  const source = patch && typeof patch === "object" ? patch : {};
  const next = { ...DEFAULT_LIFECYCLE_POLICY, ...base };
  for (const key of [
    "autoArchiveEnabled",
    "autoExportOnArchive",
    "protectDefaultRoom",
    "protectPinnedRooms",
    "protectRadarRooms",
  ]) {
    if (typeof source[key] === "boolean") next[key] = source[key];
  }
  if (Object.prototype.hasOwnProperty.call(source, "autoArchiveDays")) {
    next.autoArchiveDays = clampInt(source.autoArchiveDays, 0, 365, next.autoArchiveDays);
  }
  if (Object.prototype.hasOwnProperty.call(source, "maxActiveRooms")) {
    next.maxActiveRooms = clampInt(source.maxActiveRooms, 0, 500, next.maxActiveRooms);
  }
  if (Object.prototype.hasOwnProperty.call(source, "autoDeleteArchivedDays")) {
    next.autoDeleteArchivedDays = clampInt(
      source.autoDeleteArchivedDays,
      0,
      365,
      next.autoDeleteArchivedDays
    );
  }
  return next;
}

function sanitizeArchiveFileName(name, id) {
  const datePart = new Date().toISOString().slice(0, 10);
  const shortId = String(id || "room").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 8) || "room";
  const slug = stripRoomPrefix(name)
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 40);
  return `${datePart}_${slug || "room"}_${shortId}.md`;
}

function formatRoomMarkdown(room) {
  const lines = [
    `# ${room.name}`,
    "",
    `- **Room ID**: \`${room.id}\``,
    `- **Workspace (cwd)**: \`${room.cwd || ""}\``,
    `- **Members**: ${(Array.isArray(room.members) ? room.members : []).join(", ")}`,
    `- **Created At**: ${room.createdAt || ""}`,
    `- **Updated At**: ${room.updatedAt || ""}`,
    `- **Archived At**: ${room.archivedAt || new Date().toISOString()}`,
    ...(room.archiveReason ? [`- **Archive Reason**: ${room.archiveReason}`] : []),
    `- **Message Count**: ${Array.isArray(room.messages) ? room.messages.length : 0}`,
    ...(room.worktree
      ? [
          `- **Worktree Branch**: \`${room.worktree.branch || ""}\``,
          `- **Worktree Base**: \`${room.worktree.baseBranch || ""}\``,
          `- **Worktree Status**: ${room.worktree.status || "active"}`,
          ...(room.worktree.mergedAt ? [`- **Merged At**: ${room.worktree.mergedAt}`] : []),
          ...(room.worktree.mergeCommit
            ? [`- **Merge Commit**: \`${room.worktree.mergeCommit}\``]
            : []),
        ]
      : []),
    "",
    "---",
    "",
    "## Messages",
    "",
  ];

  const messages = Array.isArray(room.messages) ? room.messages : [];
  if (messages.length === 0) {
    lines.push("_No messages._", "");
  } else {
    for (const msg of messages) {
      const author =
        msg.role === "user"
          ? msg.sender && msg.sender !== "user"
            ? `${msg.sender} (user)`
            : "user"
          : msg.role === "system"
            ? "system"
            : msg.engine || "agent";
      const status = msg.status ? ` [${msg.status}]` : "";
      lines.push(`### ${msg.createdAt || ""} · ${author}${status}`);
      lines.push("");
      if (msg.content) {
        lines.push(msg.content);
        lines.push("");
      }
      if (Array.isArray(msg.images) && msg.images.length > 0) {
        lines.push("**Images:**");
        for (const img of msg.images) {
          lines.push(`- \`${img}\``);
        }
        lines.push("");
      }
    }
  }

  return `${lines.join("\n").trimEnd()}\n`;
}

function cleanName(value) {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name) throw new RoomError(400, "房间名称不能为空");
  if (name.length > NAME_LIMIT) throw new RoomError(400, `房间名称不能超过 ${NAME_LIMIT} 个字符`);
  return name;
}

function cleanMembers(value) {
  if (value === undefined) return [...ENGINE_IDS];
  if (!Array.isArray(value)) throw new RoomError(400, "members 必须是数组");
  const members = [];
  for (const raw of value) {
    const id = typeof raw === "string" ? raw.trim() : "";
    if (!ENGINE_SET.has(id)) throw new RoomError(400, `未知引擎: ${String(raw)}`);
    if (!members.includes(id)) members.push(id);
  }
  return members;
}

function cleanCwd(value, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value !== "string") throw new RoomError(400, "cwd 必须是字符串");
  const resolved = path.resolve(value.trim());
  let stat;
  try {
    stat = fs.statSync(resolved);
  } catch {
    throw new RoomError(400, `工作目录不存在: ${resolved}`);
  }
  if (!stat.isDirectory()) throw new RoomError(400, `工作目录不是文件夹: ${resolved}`);
  return resolved;
}

/** Normalize the forkedFrom metadata to a plain object or null. */
function cleanForkedFromMeta(value) {
  if (!value || typeof value !== "object") return null;
  const roomId = typeof value.roomId === "string" && value.roomId ? value.roomId : null;
  if (!roomId) return null;
  return {
    roomId,
    roomName: typeof value.roomName === "string" ? value.roomName : "",
    messageId: typeof value.messageId === "string" && value.messageId ? value.messageId : null,
    forkedAt: typeof value.forkedAt === "string" && value.forkedAt ? value.forkedAt : null,
  };
}

const STATUS_SET = new Set(["active", "merged", "removed"]);

/** Normalize worktree metadata to a stable shape, or null when absent. */
function cleanWorktreeMeta(value) {
  if (!value || typeof value !== "object") return null;
  const worktreePath = typeof value.worktreePath === "string" ? value.worktreePath.trim() : "";
  if (!worktreePath) return null;
  const repoRoot = typeof value.repoRoot === "string" ? value.repoRoot.trim() : "";
  const branch = typeof value.branch === "string" ? value.branch.trim() : "";
  return {
    repoRoot,
    worktreePath,
    branch,
    baseBranch: typeof value.baseBranch === "string" ? value.baseBranch.trim() : "",
    createdAt: typeof value.createdAt === "string" && value.createdAt ? value.createdAt : null,
    status: STATUS_SET.has(value.status) ? value.status : "active",
    mergedAt: typeof value.mergedAt === "string" && value.mergedAt ? value.mergedAt : null,
    mergeCommit: typeof value.mergeCommit === "string" && value.mergeCommit ? value.mergeCommit : null,
  };
}

/** Build the default name for a forked room, truncated to NAME_LIMIT. */
function buildForkName(sourceName) {
  const base = stripRoomPrefix(sourceName);
  let name = `${base}${FORK_SUFFIX}`;
  if (name.length > NAME_LIMIT) {
    name = `${name.slice(0, Math.max(0, NAME_LIMIT - 1)).trimEnd()}…`;
  }
  return name || "未命名房间";
}

function cleanContent(value) {
  const content = typeof value === "string" ? value : "";
  if (!content.trim()) throw new RoomError(400, "消息内容不能为空");
  if (content.length > CONTENT_LIMIT) {
    throw new RoomError(413, `消息内容不能超过 ${CONTENT_LIMIT} 个字符`);
  }
  return content;
}

function compareRoomSummaries(a, b) {
  if (Boolean(a.archived) !== Boolean(b.archived)) {
    return a.archived ? 1 : -1;
  }
  if (a.archived) {
    const archDiff =
      parseTimeMs(b.archivedAt || b.lastActivityAt) -
      parseTimeMs(a.archivedAt || a.lastActivityAt);
    if (archDiff !== 0) return archDiff;
    const actDiff = parseTimeMs(b.lastActivityAt) - parseTimeMs(a.lastActivityAt);
    if (actDiff !== 0) return actDiff;
    return a.id.localeCompare(b.id);
  }

  const rankOf = (room) => (room.isDefault ? 0 : room.pinned ? 1 : 2);
  const rankDiff = rankOf(a) - rankOf(b);
  if (rankDiff !== 0) return rankDiff;

  const actDiff = parseTimeMs(b.lastActivityAt) - parseTimeMs(a.lastActivityAt);
  if (actDiff !== 0) return actDiff;
  const createdDiff = parseTimeMs(b.createdAt) - parseTimeMs(a.createdAt);
  if (createdDiff !== 0) return createdDiff;
  return a.id.localeCompare(b.id);
}

export class RoomStore {
  constructor({
    filePath,
    defaultCwd,
    defaultRoomName = "🧭 主调度室",
    archiveDir = null,
  }) {
    this.filePath = filePath;
    this.defaultCwd = path.resolve(defaultCwd);
    this.defaultRoomName = defaultRoomName;
    this.archiveDir = archiveDir
      ? path.resolve(archiveDir)
      : path.join(path.dirname(filePath), "archives");
    this.policy = { ...DEFAULT_LIFECYCLE_POLICY };
    this.rooms = [];
    this.writeChain = Promise.resolve();
  }

  init() {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    if (!fs.existsSync(this.filePath)) {
      this.rooms = [this.buildRoom({ name: this.defaultRoomName, cwd: this.defaultCwd })];
      this.saveNow();
      return;
    }

    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, "utf8"));
      if (parsed && !Array.isArray(parsed) && parsed.policy && typeof parsed.policy === "object") {
        this.policy = cleanPolicy(parsed.policy, DEFAULT_LIFECYCLE_POLICY);
      }
      const source = Array.isArray(parsed) ? parsed : parsed?.rooms;
      if (Array.isArray(source)) {
        this.rooms = source
          .map((room) => this.normalizeLoadedRoom(room))
          .filter(Boolean);
      }
    } catch {
      this.rooms = [this.buildRoom({ name: this.defaultRoomName, cwd: this.defaultCwd })];
      this.saveNow();
    }
  }

  normalizeLoadedRoom(room) {
    if (!room || typeof room !== "object" || typeof room.id !== "string") return null;
    const messages = Array.isArray(room.messages) ? room.messages : [];
    let members = Array.isArray(room.members)
      ? [...new Set(room.members.filter((m) => ENGINE_SET.has(m)))]
      : [...ENGINE_IDS];
    // Smoothly upgrade legacy default full-roster rooms (all 5 v0.1.4 engines) to include claude.
    const LEGACY_FIVE = ["codex", "agy", "dsh", "gemini_web", "muse-ops"];
    if (!members.includes("claude") && LEGACY_FIVE.every((id) => members.includes(id))) {
      members = [...members, "claude"];
    }
    const archived = Boolean(room.archived);
    return {
      id: room.id,
      name: typeof room.name === "string" && room.name ? room.name : "未命名房间",
      cwd: typeof room.cwd === "string" && room.cwd ? room.cwd : this.defaultCwd,
      members,
      pinned: Boolean(room.pinned),
      archived,
      archivedAt: archived && typeof room.archivedAt === "string" ? room.archivedAt : null,
      archiveReason: archived && typeof room.archiveReason === "string" ? room.archiveReason : null,
      archiveFile: typeof room.archiveFile === "string" && room.archiveFile ? room.archiveFile : null,
      forkedFrom: cleanForkedFromMeta(room.forkedFrom),
      worktree: cleanWorktreeMeta(room.worktree),
      createdAt: typeof room.createdAt === "string" ? room.createdAt : new Date().toISOString(),
      updatedAt: typeof room.updatedAt === "string" ? room.updatedAt : new Date().toISOString(),
      messages,
    };
  }

  buildRoom({ name, cwd, members, pinned = false, forkedFrom = null, worktree = null }) {
    const now = new Date().toISOString();
    return {
      id: randomUUID(),
      name: cleanName(name ?? this.defaultRoomName),
      cwd: cleanCwd(cwd, this.defaultCwd),
      members: cleanMembers(members),
      pinned: Boolean(pinned),
      archived: false,
      archivedAt: null,
      archiveReason: null,
      archiveFile: null,
      forkedFrom: cleanForkedFromMeta(forkedFrom),
      worktree: cleanWorktreeMeta(worktree),
      createdAt: now,
      updatedAt: now,
      messages: [],
    };
  }

  isDefaultRoom(room) {
    if (!room) return false;
    return stripRoomPrefix(room.name) === stripRoomPrefix(this.defaultRoomName);
  }

  isRadarRoom(room) {
    const name = String(room?.name || "").trim();
    return name.startsWith("📡") || name.includes("雷达");
  }

  isProtectedRoom(room, policy = this.policy) {
    if (!room) return false;
    if (policy.protectDefaultRoom && this.isDefaultRoom(room)) return true;
    if (policy.protectPinnedRooms && room.pinned) return true;
    if (policy.protectRadarRooms && this.isRadarRoom(room)) return true;
    return false;
  }

  computeLastActivityAt(room) {
    const lastMsg = Array.isArray(room.messages) ? room.messages.at(-1) : null;
    const candidates = [
      room.updatedAt,
      lastMsg?.completedAt,
      lastMsg?.createdAt,
      room.createdAt,
    ].filter((v) => typeof v === "string" && v);
    let best = candidates[0] || new Date().toISOString();
    let bestMs = parseTimeMs(best);
    for (const c of candidates) {
      const ms = parseTimeMs(c);
      if (ms > bestMs) {
        best = c;
        bestMs = ms;
      }
    }
    return best;
  }

  summarizeRoom(room) {
    const { messages, ...meta } = room;
    const list = Array.isArray(messages) ? messages : [];
    const lastActivityAt = this.computeLastActivityAt(room);
    return {
      ...meta,
      forkedFrom: cleanForkedFromMeta(room.forkedFrom),
      worktree: cleanWorktreeMeta(room.worktree),
      isDefault: this.isDefaultRoom(room),
      isProtected: this.isProtectedRoom(room),
      messageCount: list.length,
      lastMessageAt: list.at(-1)?.createdAt ?? null,
      lastActivityAt,
    };
  }

  saveNow() {
    const payload = `${JSON.stringify({ version: 2, policy: this.policy, rooms: this.rooms }, null, 2)}\n`;
    const tmp = `${this.filePath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, payload, "utf8");
    try {
      fs.renameSync(tmp, this.filePath);
    } catch {
      fs.copyFileSync(tmp, this.filePath);
      fs.rmSync(tmp, { force: true });
    }
  }

  persist() {
    this.writeChain = this.writeChain
      .then(() => {
        this.saveNow();
      })
      .catch((err) => {
        console.error("[rooms] persist failed:", err?.message || err);
      });
    return this.writeChain;
  }

  getPolicy() {
    return { ...this.policy };
  }

  updatePolicy(patch = {}) {
    this.policy = cleanPolicy(patch, this.policy);
    void this.persist();
    return this.getPolicy();
  }

  getStats() {
    let activeCount = 0;
    let archivedCount = 0;
    for (const room of this.rooms) {
      if (room.archived) archivedCount += 1;
      else activeCount += 1;
    }
    return { activeCount, archivedCount, archiveDir: this.archiveDir };
  }

  list({ includeArchived = false, onlyArchived = false } = {}) {
    const summaries = this.rooms
      .filter((room) => {
        if (onlyArchived) return Boolean(room.archived);
        if (!includeArchived) return !room.archived;
        return true;
      })
      .map((room) => this.summarizeRoom(room));
    summaries.sort(compareRoomSummaries);
    return summaries;
  }

  get(id) {
    return this.rooms.find((room) => room.id === id) ?? null;
  }

  findByName(name, { includeArchived = false } = {}) {
    const target = typeof name === "string" ? name.trim().toLowerCase() : "";
    if (!target) return null;
    const active = this.rooms.filter((room) => !room.archived);
    const matchIn = (pool) =>
      pool.find((room) => room.name.trim().toLowerCase() === target) ||
      pool.find((room) => room.name.trim().toLowerCase().includes(target)) ||
      null;
    const foundActive = matchIn(active);
    if (foundActive) return foundActive;
    if (!includeArchived) return null;
    const archived = this.rooms.filter((room) => room.archived);
    return matchIn(archived);
  }

  require(id) {
    const room = this.get(id);
    if (!room) throw new RoomError(404, "房间不存在");
    return room;
  }

  create({ name, cwd, members, pinned = false, worktree = null }) {
    const room = this.buildRoom({ name, cwd, members, pinned, worktree });
    this.rooms.push(room);
    void this.persist();
    return this.summarizeRoom(room);
  }

  /**
   * Fork an existing room (archived or active) into a new active room.
   *
   * - `upToMessageId`: slice messages up to and including that message (inclusive).
   *   When omitted the entire message history is copied.
   * - Every copied message gets a fresh UUID; `replyToId` is remapped to the new
   *   UUID when the referenced message is inside the slice, otherwise nulled.
   * - The new room records `forkedFrom` metadata for provenance.
   */
  fork(
    sourceRoomId,
    {
      upToMessageId = null,
      name = null,
      cwd = null,
      members = null,
      pinned = false,
    } = {}
  ) {
    const source = this.require(sourceRoomId);
    const sourceMessages = Array.isArray(source.messages) ? source.messages : [];
    const entries =
      upToMessageId === null || upToMessageId === undefined
        ? sourceMessages
        : (() => {
            const index = sourceMessages.findIndex((item) => item.id === upToMessageId);
            if (index === -1) throw new RoomError(404, "消息不存在");
            return sourceMessages.slice(0, index + 1);
          })();

    const idMap = new Map();
    const copied = entries.map((msg) => {
      const newId = randomUUID();
      idMap.set(msg.id, newId);
      // Deep copy so neither nested arrays (images) nor objects are shared with the source.
      return structuredClone({ ...msg, id: newId });
    });
    for (const msg of copied) {
      const ref = typeof msg.replyToId === "string" ? msg.replyToId : null;
      msg.replyToId = ref && idMap.has(ref) ? idMap.get(ref) : null;
    }

    const now = new Date().toISOString();
    const explicitName = typeof name === "string" && name.trim() ? name.trim() : "";
    let forkName;
    if (explicitName) {
      // Truncate rather than throw when an explicit name overflows NAME_LIMIT.
      forkName = explicitName.length > NAME_LIMIT ? `${explicitName.slice(0, NAME_LIMIT - 1)}…` : explicitName;
    } else {
      forkName = buildForkName(source.name);
    }
    const room = this.buildRoom({
      name: forkName,
      cwd: cwd ?? source.cwd,
      members: members ?? source.members,
      pinned,
      forkedFrom: {
        roomId: source.id,
        roomName: source.name,
        messageId: upToMessageId || entries.at(-1)?.id || null,
        forkedAt: now,
      },
    });
    room.messages = copied;
    room.createdAt = now;
    room.updatedAt = now;
    this.rooms.push(room);
    void this.persist();
    return this.summarizeRoom(room);
  }

  update(id, patch = {}) {
    const room = this.require(id);
    let contentChanged = false;
    let pinChanged = false;
    if (Object.prototype.hasOwnProperty.call(patch, "name")) {
      room.name = cleanName(patch.name);
      contentChanged = true;
    }
    if (Object.prototype.hasOwnProperty.call(patch, "cwd")) {
      room.cwd = cleanCwd(patch.cwd, room.cwd);
      contentChanged = true;
    }
    if (Object.prototype.hasOwnProperty.call(patch, "members")) {
      room.members = cleanMembers(patch.members);
      contentChanged = true;
    }
    if (Object.prototype.hasOwnProperty.call(patch, "pinned")) {
      room.pinned = Boolean(patch.pinned);
      pinChanged = true;
    }
    if (Object.prototype.hasOwnProperty.call(patch, "worktree")) {
      room.worktree = cleanWorktreeMeta(patch.worktree);
      contentChanged = true;
    }
    if (Object.prototype.hasOwnProperty.call(patch, "archived")) {
      if (patch.archived === true) {
        if (contentChanged) room.updatedAt = new Date().toISOString();
        return this.archive(id, { reason: "manual", persist: true });
      }
      if (patch.archived === false) {
        return this.unarchive(id, { persist: true });
      }
    }
    if (contentChanged) {
      room.updatedAt = new Date().toISOString();
    }
    if (contentChanged || pinChanged) {
      void this.persist();
    }
    return this.summarizeRoom(room);
  }

  exportRoomMarkdown(id, { writeFile = true } = {}) {
    const room = this.require(id);
    const markdown = formatRoomMarkdown(room);
    const fileName = sanitizeArchiveFileName(room.name, room.id);
    let filePath = null;
    if (writeFile) {
      fs.mkdirSync(this.archiveDir, { recursive: true });
      filePath = path.join(this.archiveDir, fileName);
      fs.writeFileSync(filePath, markdown, "utf8");
      room.archiveFile = filePath;
      void this.persist();
    }
    return {
      roomId: room.id,
      roomName: room.name,
      filePath,
      fileName,
      bytes: Buffer.byteLength(markdown, "utf8"),
      markdown,
    };
  }

  archive(
    id,
    {
      reason = "manual",
      exportSnapshot = this.policy.autoExportOnArchive,
      persist = true,
    } = {}
  ) {
    const room = this.require(id);
    if (this.isDefaultRoom(room)) {
      throw new RoomError(400, "主调度室不可归档");
    }
    if (room.archived) {
      return this.summarizeRoom(room);
    }
    room.archived = true;
    room.archivedAt = new Date().toISOString();
    room.archiveReason = typeof reason === "string" && reason.trim() ? reason.trim() : "manual";
    if (exportSnapshot) {
      try {
        const markdown = formatRoomMarkdown(room);
        const fileName = sanitizeArchiveFileName(room.name, room.id);
        fs.mkdirSync(this.archiveDir, { recursive: true });
        const filePath = path.join(this.archiveDir, fileName);
        fs.writeFileSync(filePath, markdown, "utf8");
        room.archiveFile = filePath;
      } catch (err) {
        console.warn("[rooms] archive export failed:", err?.message || err);
      }
    }
    if (persist) void this.persist();
    return this.summarizeRoom(room);
  }

  unarchive(id, { persist = true } = {}) {
    const room = this.require(id);
    room.archived = false;
    room.archivedAt = null;
    room.archiveReason = null;
    room.updatedAt = new Date().toISOString();
    if (persist) void this.persist();
    return this.summarizeRoom(room);
  }

  bulkArchive(
    ids,
    {
      reason = "bulk-cleanup",
      exportSnapshot = this.policy.autoExportOnArchive,
    } = {}
  ) {
    if (!Array.isArray(ids)) throw new RoomError(400, "ids 必须是数组");
    const uniqueIds = [...new Set(ids.filter((id) => typeof id === "string" && id.trim()))];
    const archived = [];
    const skipped = [];
    for (const id of uniqueIds) {
      const room = this.get(id);
      if (!room) {
        skipped.push({ id, reason: "not_found" });
        continue;
      }
      if (this.isDefaultRoom(room)) {
        skipped.push({ id, name: room.name, reason: "default_protected" });
        continue;
      }
      if (room.archived) {
        skipped.push({ id, name: room.name, reason: "already_archived" });
        continue;
      }
      const summary = this.archive(id, { reason, exportSnapshot, persist: false });
      archived.push(summary);
    }
    if (archived.length > 0) void this.persist();
    const { activeCount, archivedCount } = this.getStats();
    return { archived, skipped, activeCount, archivedCount };
  }

  purgeArchived({
    ids = null,
    exportBeforeDelete = this.policy.autoExportOnArchive,
  } = {}) {
    const targetSet = Array.isArray(ids)
      ? new Set(ids.filter((id) => typeof id === "string" && id.trim()))
      : null;
    const deleted = [];
    const kept = [];
    for (const room of this.rooms) {
      const shouldDelete =
        Boolean(room.archived) && (targetSet === null || targetSet.has(room.id));
      if (!shouldDelete) {
        kept.push(room);
        continue;
      }
      if (exportBeforeDelete && !room.archiveFile) {
        try {
          const markdown = formatRoomMarkdown(room);
          const fileName = sanitizeArchiveFileName(room.name, room.id);
          fs.mkdirSync(this.archiveDir, { recursive: true });
          const filePath = path.join(this.archiveDir, fileName);
          fs.writeFileSync(filePath, markdown, "utf8");
          room.archiveFile = filePath;
        } catch (err) {
          console.warn("[rooms] purge export failed:", err?.message || err);
        }
      }
      deleted.push({ id: room.id, name: room.name, archiveFile: room.archiveFile || null });
    }
    if (deleted.length > 0) {
      this.rooms = kept;
      void this.persist();
    }
    const { activeCount, archivedCount } = this.getStats();
    return { deleted, activeCount, archivedCount };
  }

  runMaintenance({
    now = Date.now(),
    dryRun = false,
    olderThanDays = null,
    olderThanHours = null,
    maxActive = null,
    purgeArchivedDays = null,
    activeRoomIds = [],
  } = {}) {
    const policy = this.policy;
    const busySet = new Set(Array.isArray(activeRoomIds) ? activeRoomIds : []);
    const nowMs = Number.isFinite(Number(now)) ? Number(now) : Date.now();

    const idleMs =
      olderThanHours !== null && olderThanHours !== undefined && Number(olderThanHours) > 0
        ? Number(olderThanHours) * HOUR_MS
        : olderThanDays !== null && olderThanDays !== undefined
          ? Math.max(0, Number(olderThanDays) || 0) * DAY_MS
          : policy.autoArchiveEnabled && policy.autoArchiveDays > 0
            ? policy.autoArchiveDays * DAY_MS
            : 0;

    const cap =
      maxActive !== null && maxActive !== undefined
        ? Math.max(0, Math.trunc(Number(maxActive) || 0))
        : policy.autoArchiveEnabled && policy.maxActiveRooms > 0
          ? policy.maxActiveRooms
          : 0;

    const purgeDays =
      purgeArchivedDays !== null && purgeArchivedDays !== undefined
        ? Math.max(0, Number(purgeArchivedDays) || 0)
        : policy.autoDeleteArchivedDays;
    const purgeMs = purgeDays > 0 ? purgeDays * DAY_MS : 0;

    const candidates = this.rooms
      .filter((room) => !room.archived && !busySet.has(room.id) && !this.isProtectedRoom(room, policy))
      .map((room) => ({ room, activityMs: parseTimeMs(this.computeLastActivityAt(room)) }))
      .sort((a, b) => b.activityMs - a.activityMs);

    const toArchive = [];
    const markedIds = new Set();

    if (idleMs > 0) {
      for (const item of candidates) {
        if (nowMs - item.activityMs >= idleMs) {
          toArchive.push({ room: item.room, reason: "auto-idle" });
          markedIds.add(item.room.id);
        }
      }
    }

    if (cap > 0) {
      const remaining = candidates.filter((item) => !markedIds.has(item.room.id));
      for (let i = cap; i < remaining.length; i += 1) {
        toArchive.push({ room: remaining[i].room, reason: "auto-cap" });
        markedIds.add(remaining[i].room.id);
      }
    }

    const toPurge = [];
    if (purgeMs > 0) {
      for (const room of this.rooms) {
        if (!room.archived) continue;
        const refMs = parseTimeMs(room.archivedAt || this.computeLastActivityAt(room));
        if (nowMs - refMs >= purgeMs) {
          toPurge.push(room);
        }
      }
    }

    let archived = [];
    let purged = [];
    if (dryRun) {
      archived = toArchive.map(({ room, reason }) => ({
        ...this.summarizeRoom(room),
        plannedReason: reason,
      }));
      purged = toPurge.map((room) => this.summarizeRoom(room));
    } else {
      for (const { room, reason } of toArchive) {
        archived.push(
          this.archive(room.id, {
            reason,
            exportSnapshot: policy.autoExportOnArchive,
            persist: false,
          })
        );
      }
      if (toPurge.length > 0) {
        const res = this.purgeArchived({
          ids: toPurge.map((r) => r.id),
          exportBeforeDelete: policy.autoExportOnArchive,
        });
        purged = res.deleted;
      } else if (archived.length > 0) {
        void this.persist();
      }
    }

    const { activeCount, archivedCount } = this.getStats();
    return {
      dryRun: Boolean(dryRun),
      archived,
      purged,
      activeCount,
      archivedCount,
      policy: this.getPolicy(),
    };
  }

  remove(id) {
    const index = this.rooms.findIndex((room) => room.id === id);
    if (index === -1) throw new RoomError(404, "房间不存在");
    this.rooms.splice(index, 1);
    void this.persist();
  }

  messages(id) {
    return [...this.require(id).messages];
  }

  findMessage(roomId, messageId) {
    return this.require(roomId).messages.find((message) => message.id === messageId) ?? null;
  }

  appendMessages(roomId, entries) {
    const room = this.require(roomId);
    const now = new Date().toISOString();
    if (room.archived) {
      room.archived = false;
      room.archivedAt = null;
      room.archiveReason = null;
    }
    const appended = [];
    for (const entry of entries) {
      const message = {
        id: entry.id || randomUUID(),
        role: entry.role,
        sender: entry.sender ?? null,
        engine: entry.engine ?? null,
        content: typeof entry.content === "string" ? entry.content : "",
        images: Array.isArray(entry.images) ? entry.images : [],
        replyToId: entry.replyToId ?? null,
        status: entry.status ?? "completed",
        createdAt: entry.createdAt || now,
        completedAt: entry.completedAt ?? null,
      };
      room.messages.push(message);
      appended.push({ ...message });
    }
    room.updatedAt = now;
    void this.persist();
    return appended;
  }

  updateMessage(roomId, messageId, patch = {}) {
    const room = this.require(roomId);
    const message = room.messages.find((item) => item.id === messageId);
    if (!message) throw new RoomError(404, "消息不存在");
    if (typeof patch.content === "string") message.content = patch.content;
    if (Array.isArray(patch.images)) message.images = patch.images;
    if (typeof patch.status === "string") message.status = patch.status;
    if (patch.completedAt !== undefined) message.completedAt = patch.completedAt;
    if (patch.replyToId !== undefined) {
      message.replyToId =
        typeof patch.replyToId === "string" && patch.replyToId ? patch.replyToId : null;
    }
    room.updatedAt = new Date().toISOString();
    void this.persist();
    return { ...message };
  }
}

export { cleanContent, formatRoomMarkdown, sanitizeArchiveFileName };
