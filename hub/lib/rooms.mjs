/**
 * Persistent command-room store.
 *
 * Rooms are intentionally plain JSON (hub/data/rooms.json) in v0.1. Every
 * mutation is serialized through a small write queue so concurrent API calls
 * cannot lose messages.
 */

import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { ENGINE_IDS } from "./events.mjs";

const NAME_LIMIT = 80;
const CONTENT_LIMIT = 64_000;
const ENGINE_SET = new Set(ENGINE_IDS);

export class RoomError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.name = "RoomError";
    this.statusCode = statusCode;
  }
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

function cleanContent(value) {
  const content = typeof value === "string" ? value : "";
  if (!content.trim()) throw new RoomError(400, "消息内容不能为空");
  if (content.length > CONTENT_LIMIT) {
    throw new RoomError(413, `消息内容不能超过 ${CONTENT_LIMIT} 个字符`);
  }
  return content;
}

export class RoomStore {
  constructor({
    filePath,
    defaultCwd,
    defaultRoomName = "🧭 主调度室",
  }) {
    this.filePath = filePath;
    this.defaultCwd = path.resolve(defaultCwd);
    this.defaultRoomName = defaultRoomName;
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
    return {
      id: room.id,
      name: typeof room.name === "string" && room.name ? room.name : "未命名房间",
      cwd: typeof room.cwd === "string" && room.cwd ? room.cwd : this.defaultCwd,
      members,
      createdAt: typeof room.createdAt === "string" ? room.createdAt : new Date().toISOString(),
      updatedAt: typeof room.updatedAt === "string" ? room.updatedAt : new Date().toISOString(),
      messages,
    };
  }

  buildRoom({ name, cwd, members }) {
    const now = new Date().toISOString();
    return {
      id: randomUUID(),
      name: cleanName(name ?? this.defaultRoomName),
      cwd: cleanCwd(cwd, this.defaultCwd),
      members: cleanMembers(members),
      createdAt: now,
      updatedAt: now,
      messages: [],
    };
  }

  saveNow() {
    const payload = `${JSON.stringify({ version: 1, rooms: this.rooms }, null, 2)}\n`;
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

  list() {
    return this.rooms.map(({ messages, ...room }) => ({
      ...room,
      messageCount: messages.length,
      lastMessageAt: messages.at(-1)?.createdAt ?? null,
    }));
  }

  get(id) {
    return this.rooms.find((room) => room.id === id) ?? null;
  }

  findByName(name) {
    const target = typeof name === "string" ? name.trim().toLowerCase() : "";
    if (!target) return null;
    return (
      this.rooms.find((room) => room.name.trim().toLowerCase() === target) ||
      this.rooms.find((room) => room.name.trim().toLowerCase().includes(target)) ||
      null
    );
  }

  require(id) {
    const room = this.get(id);
    if (!room) throw new RoomError(404, "房间不存在");
    return room;
  }

  create({ name, cwd, members }) {
    const room = this.buildRoom({ name, cwd, members });
    this.rooms.push(room);
    void this.persist();
    const { messages, ...summary } = room;
    return { ...summary, messageCount: 0, lastMessageAt: null };
  }

  update(id, patch = {}) {
    const room = this.require(id);
    if (Object.prototype.hasOwnProperty.call(patch, "name")) {
      room.name = cleanName(patch.name);
    }
    if (Object.prototype.hasOwnProperty.call(patch, "cwd")) {
      room.cwd = cleanCwd(patch.cwd, room.cwd);
    }
    if (Object.prototype.hasOwnProperty.call(patch, "members")) {
      room.members = cleanMembers(patch.members);
    }
    room.updatedAt = new Date().toISOString();
    void this.persist();
    const { messages, ...summary } = room;
    return {
      ...summary,
      messageCount: messages.length,
      lastMessageAt: messages.at(-1)?.createdAt ?? null,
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
    room.updatedAt = new Date().toISOString();
    void this.persist();
    return { ...message };
  }
}

export { cleanContent };
