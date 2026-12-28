/**
 * MuseStudio traffic mirror (passive, read-only).
 *
 * Watches the local MuseStudio SQLite database (%APPDATA%/MuseStudio/data/muse.sqlite)
 * without ever writing to it, and mirrors two kinds of changes into the Hub's
 * Command Room protocol:
 *
 *   1. employee_tasks  : new external tasks (tracked by `seq`)
 *   2. employee_files  : sha256 changes for `memory/YYYY-MM-DD.md` and
 *                        `workspace/hotspot-radar/daily-brief/*.md`
 *
 * Design constraints (mirrors hub/lib/cospan-watcher.mjs):
 *   - zero external dependencies, Node 20+ ESM, Windows/macOS/Linux;
 *   - the database is opened with `node:sqlite` DatabaseSync(dbPath, { readOnly: true });
 *   - silent no-op when the database file is missing or `node:sqlite` is unavailable;
 *   - never throws out of any public method or scan;
 *   - the first scan with no state file only builds a baseline (counted in
 *     `skippedHistory`); a restart resumes from the persisted state file and never
 *     replays history;
 *   - one mirror bubble pair per task `seq` / per distinct radar-file sha256.
 *
 * Layout observed in MuseStudio:
 *   employee_tasks(seq, employee_id, employee_name, employee_handle, title, prompt,
 *                  state, owner_id, owner_label, client_request_id, fingerprint,
 *                  turn_count, account_id, conversation_id, job_id, error, note,
 *                  created_at, updated_at, started_at, ended_at, rev, ...)
 *   employee_files(employee_id, path, sha256, size, mtime)
 *   employees(id, name, handle, ...)
 */

import * as fs from "node:fs";
import os from "node:os";
import path from "node:path";

const MIRROR_MARKER = "[muse 镜像]";
const DEFAULT_INTERVAL_MS = 5_000;
const DEFAULT_ROOM_NAME = "📡 Muse 雷达与任务";
const MAX_TEXT_PREVIEW = 220;
const MAX_CONTENT_CHARS = 8_000;
const MAX_BLOB_BYTES = 65_536;

const TASK_COLUMNS = [
  "seq",
  "employee_id",
  "employee_name",
  "employee_handle",
  "title",
  "state",
  "owner_id",
  "owner_label",
  "client_request_id",
  "error",
  "note",
  "created_at",
  "updated_at",
  "started_at",
  "ended_at",
];

const FILE_PATH_RE = /^(?:memory\/\d{4}-\d{2}-\d{2}\.md|workspace\/hotspot-radar\/daily-brief\/[^/]+\.md)$/;

const TERMINAL_TASK_STATES = new Set([
  "done",
  "complete",
  "completed",
  "success",
  "succeeded",
  "ok",
  "failed",
  "error",
  "cancelled",
  "canceled",
  "aborted",
  "timeout",
  "timed_out",
]);

function parseIntervalMs(raw) {
  const parsed = Number.parseInt(String(raw ?? "").trim(), 10);
  if (!Number.isInteger(parsed) || parsed <= 0) return DEFAULT_INTERVAL_MS;
  return Math.min(Math.max(parsed, 50), 3_600_000);
}

function parseDisabled(raw) {
  if (raw === undefined || raw === null || raw === "") return false;
  return /^(0|false|off|no|disabled|disable)$/i.test(String(raw).trim());
}

function asString(value) {
  return typeof value === "string" ? value.trim() : "";
}

function firstString(...values) {
  for (const value of values) {
    const text = asString(value);
    if (text) return text;
  }
  return "";
}

function oneLine(value, limit = MAX_TEXT_PREVIEW) {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  return text.length > limit ? `${text.slice(0, Math.max(0, limit - 1))}…` : text;
}

function truncateText(value, limit = MAX_CONTENT_CHARS) {
  const text = String(value ?? "").replace(/\r\n?/g, "\n").trim();
  if (text.length <= limit) return text;
  return `${text.slice(0, Math.max(0, limit - 12)).trimEnd()}\n\n…（已截断）`;
}

function formatTime(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  try {
    return new Date(ms).toISOString();
  } catch {
    return "";
  }
}

function normalizeTaskState(raw) {
  return asString(raw).toLowerCase().replace(/\s+/g, "_") || "unknown";
}

function isTerminalState(state) {
  return TERMINAL_TASK_STATES.has(state);
}

function formatTaskCode(seq) {
  const num = Number(seq);
  if (!Number.isFinite(num) || num <= 0) return `seq-${String(seq ?? "")}`;
  return `V-${String(Math.trunc(num)).padStart(4, "0")}`;
}

function normalizeTaskCode(raw) {
  const value = asString(raw).toUpperCase();
  if (!value) return "";
  const match = /^V-?(\d+)$/.exec(value);
  if (match) return `V-${match[1].padStart(4, "0")}`;
  return value;
}

function defaultDbPath() {
  const appData = process.env.APPDATA || process.env.LOCALAPPDATA;
  if (appData) return path.join(appData, "MuseStudio", "data", "muse.sqlite");
  return path.join(os.homedir(), ".musestudio", "data", "muse.sqlite");
}

function loadDatabaseSync() {
  try {
    // node:sqlite is built in from Node 22.5+ (and exists behind flags on 22.x).
    // A dynamic require of the built-in module keeps the watcher a silent no-op
    // on older runtimes where the module cannot be loaded.
    const mod = process.getBuiltinModule
      ? process.getBuiltinModule("node:sqlite")
      : null;
    if (mod?.DatabaseSync) return mod.DatabaseSync;
  } catch {
    // fall through
  }
  return null;
}

export class MuseWatcher {
  constructor({
    dbPath,
    employeesDir,
    stateFile,
    roomStore = null,
    eventBus = null,
    eventHub = null,
    fallbackCwd = process.cwd(),
    roomName = DEFAULT_ROOM_NAME,
    intervalMs,
    enabled,
    state = null,
    onTask = null,
  } = {}) {
    const envPath = asString(process.env.MUSE_DB_PATH);
    this.dbPath = path.resolve(String(dbPath || envPath || defaultDbPath()));
    this.employeesDir = path.resolve(
      String(employeesDir || path.resolve(path.dirname(this.dbPath), "..", "employees"))
    );
    this.stateFile = path.resolve(
      String(stateFile || path.join(fallbackCwd || process.cwd(), "data", "muse-watcher-state.json"))
    );
    this.roomStore = roomStore;
    this.eventBus = eventBus || eventHub || null;
    this.fallbackCwd = path.resolve(String(fallbackCwd || process.cwd()));
    this.roomName = oneLine(roomName || DEFAULT_ROOM_NAME, 78) || DEFAULT_ROOM_NAME;
    this.intervalMs = parseIntervalMs(intervalMs ?? process.env.AGENTHUB_MUSE_WATCH_MS);
    this.enabled = enabled === undefined ? !parseDisabled(process.env.AGENTHUB_MUSE_WATCH) : Boolean(enabled);
    this.onTask = typeof onTask === "function" ? onTask : null;

    this.dbAvailable = false;
    this.baselineReady = false;
    this.seenTaskSeq = 0;
    this.ownedTaskCodes = new Set();
    // Map<path, { sha256, size, mirroredSha256, employeeId }>
    this.seenFileHashes = new Map();
    // Map<"task:<seq>", { roomId, triggerId, agentId, signature }>
    this.mirrors = new Map();
    this.roomId = null;
    this.timer = null;
    this.scanPromise = null;

    this.mirroredTasks = 0;
    this.mirroredFiles = 0;
    this.skippedHistory = 0;
    this.skippedOwned = 0;
    this.roomsCreated = 0;
    this.scanCount = 0;
    this.scanErrors = 0;
    this.lastScanAt = null;

    if (state && typeof state === "object") this._adoptState(state);
    else this._loadState();
  }

  // ---------------------------------------------------------------- lifecycle

  start() {
    if (!this.enabled) return false;
    if (this.timer) return true;
    void this.scanOnce().catch(() => {});
    this.timer = setInterval(() => {
      void this.scanOnce().catch(() => {});
    }, this.intervalMs);
    this.timer.unref?.();
    return true;
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  markOwnedTask(taskCode) {
    const raw = taskCode && typeof taskCode === "object" ? taskCode.taskCode ?? taskCode.code ?? taskCode.seq : taskCode;
    const normalized = normalizeTaskCode(raw);
    if (!normalized) return false;
    const already = this.ownedTaskCodes.has(normalized);
    this.ownedTaskCodes.add(normalized);
    this._persistState();
    return !already;
  }

  getStats() {
    return {
      enabled: this.enabled,
      dbAvailable: this.dbAvailable,
      mirroredTasks: this.mirroredTasks,
      mirroredFiles: this.mirroredFiles,
      skippedHistory: this.skippedHistory,
      skippedOwned: this.skippedOwned,
      roomsCreated: this.roomsCreated,
      scanCount: this.scanCount,
      scanErrors: this.scanErrors,
      lastScanAt: this.lastScanAt,
      intervalMs: this.intervalMs,
    };
  }

  async scanOnce() {
    if (!this.enabled) return this.getStats();
    if (this.scanPromise) return this.scanPromise;
    this.scanPromise = this._scan()
      .catch(() => {
        // Never let the watcher crash the Hub.
        this.scanErrors += 1;
      })
      .finally(() => {
        this.scanCount += 1;
        this.lastScanAt = new Date().toISOString();
        this.scanPromise = null;
      });
    return this.scanPromise.then(() => this.getStats());
  }

  // ------------------------------------------------------------------ scanning

  async _scan() {
    if (!this.roomStore) return;
    const db = this._openDb();
    if (!db) {
      this.dbAvailable = false;
      return;
    }
    this.dbAvailable = true;
    try {
      const tasks = this._readTasks(db);
      const files = this._readFiles(db);

      if (!this.baselineReady && !this._stateExisted) {
        // First run without a state file: only build a baseline, skip history.
        this._applyBaseline(tasks, files);
        this._persistState();
        return;
      }
      this.baselineReady = true;

      this._processTasks(tasks);
      this._processFiles(files);
      this._persistState();
    } finally {
      try {
        db.close();
      } catch {
        // ignore
      }
    }
  }

  _openDb() {
    if (!this.dbPath) return null;
    try {
      if (!fs.statSync(this.dbPath).isFile()) return null;
    } catch {
      return null;
    }
    const DatabaseSync = loadDatabaseSync();
    if (!DatabaseSync) return null;
    try {
      return new DatabaseSync(this.dbPath, { readOnly: true });
    } catch {
      return null;
    }
  }

  _readTasks(db) {
    try {
      const columns = TASK_COLUMNS.join(", ");
      const rows = db.prepare(`SELECT ${columns} FROM employee_tasks ORDER BY seq ASC`).all();
      return Array.isArray(rows) ? rows.map((row) => ({ ...row })) : [];
    } catch {
      // Table may not exist yet on an older Muse install.
      return [];
    }
  }

  _readFiles(db) {
    try {
      const rows = db
        .prepare("SELECT employee_id, path, sha256, size, mtime FROM employee_files")
        .all();
      if (!Array.isArray(rows)) return [];
      return rows
        .map((row) => ({ ...row }))
        .filter((row) => typeof row.path === "string" && FILE_PATH_RE.test(row.path));
    } catch {
      return [];
    }
  }

  _applyBaseline(tasks, files) {
    let maxSeq = 0;
    for (const task of tasks) {
      const seq = Number(task.seq);
      if (Number.isFinite(seq) && seq > maxSeq) maxSeq = seq;
    }
    this.seenTaskSeq = Math.max(this.seenTaskSeq, maxSeq);
    this.skippedHistory += tasks.filter((task) => Number(task.seq) <= maxSeq).length;

    for (const file of files) {
      const key = this._fileKey(file);
      if (!key) continue;
      const sha = asString(file.sha256);
      this.seenFileHashes.set(key, {
        sha256: sha,
        size: Number.isFinite(Number(file.size)) ? Number(file.size) : 0,
        mirroredSha256: sha,
        employeeId: asString(file.employee_id),
      });
      this.skippedHistory += 1;
    }
    this.baselineReady = true;
  }

  _processTasks(tasks) {
    for (const task of tasks) {
      const seq = Number(task.seq);
      if (!Number.isFinite(seq) || seq <= this.seenTaskSeq) continue;
      const code = formatTaskCode(seq);
      this.seenTaskSeq = Math.max(this.seenTaskSeq, seq);

      if (this.ownedTaskCodes.has(code)) {
        this.skippedOwned += 1;
        continue;
      }

      this._mirrorTask({ ...task, seq, code });
      this.mirroredTasks += 1;
    }
  }

  _processFiles(files) {
    for (const file of files) {
      const key = this._fileKey(file);
      if (!key) continue;
      const sha = asString(file.sha256);
      if (!sha) continue;
      const previous = this.seenFileHashes.get(key);
      if (previous && previous.sha256 === sha) continue;

      this.seenFileHashes.set(key, {
        sha256: sha,
        size: Number.isFinite(Number(file.size)) ? Number(file.size) : 0,
        mirroredSha256: previous?.mirroredSha256 ?? null,
        employeeId: asString(file.employee_id),
      });

      if (previous?.mirroredSha256 === sha) continue;

      this._mirrorFile({ ...file, path: key, sha256: sha });
      this.mirroredFiles += 1;
    }
    // Update mirrored markers after successful writes.
    for (const [key, entry] of this.seenFileHashes.entries()) {
      if (entry.mirroredSha256 === null && entry.sha256) entry.mirroredSha256 = entry.sha256;
      this.seenFileHashes.set(key, entry);
    }
  }

  _fileKey(file) {
    const p = asString(file?.path).replace(/\\/g, "/");
    if (!p || !FILE_PATH_RE.test(p)) return "";
    return p;
  }

  // ------------------------------------------------------------------ mirroring

  _mirrorTask(task) {
    if (!this.roomStore) return;
    const key = `task:${task.seq}`;
    const signature = this._taskSignature(task);
    const state = normalizeTaskState(task.state);
    const terminal = isTerminalState(state);
    const content = this._buildTaskContent(task, state);
    const agentId = `muse-task-${task.seq}`;
    const trigger = {
      id: `muse-task-${task.seq}-trigger`,
      role: "user",
      sender: "muse-watcher",
      content: this._buildTaskTrigger(task),
      status: "completed",
    };

    let mirror = this.mirrors.get(key);
    if (!mirror) {
      const room = this._ensureRoom();
      if (!room) return;
      this.roomStore.appendMessages(room.id, [trigger]);
      this._broadcastMessage("append", room.id, trigger);
      const agent = {
        id: agentId,
        role: "agent",
        engine: "muse-ops",
        content,
        replyToId: trigger.id,
        status: terminal ? this._taskStatus(state) : "pending",
        completedAt: terminal ? formatTime(Number(task.updated_at)) || new Date().toISOString() : null,
      };
      this.roomStore.appendMessages(room.id, [agent]);
      this._broadcastMessage("append", room.id, agent);
      mirror = { roomId: room.id, triggerId: trigger.id, agentId, signature };
      this.mirrors.set(key, mirror);
    } else {
      if (mirror.signature === signature) return;
      try {
        const updated = this.roomStore.updateMessage(mirror.roomId, mirror.agentId, {
          content,
          status: terminal ? this._taskStatus(state) : "pending",
          completedAt: terminal ? formatTime(Number(task.updated_at)) || new Date().toISOString() : null,
        });
        this._broadcastMessage("update", mirror.roomId, updated);
        mirror.signature = signature;
      } catch {
        // The room/message may have been removed by the operator.
      }
    }

    if (this.onTask) {
      try {
        this.onTask(task);
      } catch {
        // best effort
      }
    }
  }

  _mirrorFile(file) {
    if (!this.roomStore) return;
    const sha = asString(file.sha256);
    const key = `file:${file.path}:${sha}`;
    if (this.mirrors.has(key)) return;
    const room = this._ensureRoom();
    if (!room) return;
    const trigger = {
      id: `muse-file-${sha.slice(0, 12)}-trigger`,
      role: "user",
      sender: "muse-watcher",
      content: this._buildFileTrigger(file),
      status: "completed",
    };
    this.roomStore.appendMessages(room.id, [trigger]);
    this._broadcastMessage("append", room.id, trigger);
    const agent = {
      id: `muse-file-${sha.slice(0, 12)}`,
      role: "agent",
      engine: "muse-ops",
      content: this._buildFileContent(file),
      replyToId: trigger.id,
      status: "completed",
      completedAt: formatTime(Number(file.mtime)) || new Date().toISOString(),
    };
    this.roomStore.appendMessages(room.id, [agent]);
    this._broadcastMessage("append", room.id, agent);
    this.mirrors.set(key, { roomId: room.id, triggerId: trigger.id, agentId: agent.id, signature: sha });
  }

  _taskSignature(task) {
    return [task.seq, normalizeTaskState(task.state), task.title, task.error, task.updated_at].join("|");
  }

  _taskStatus(state) {
    if (state === "done" || state === "complete" || state === "completed" || state === "success" || state === "succeeded" || state === "ok") {
      return "completed";
    }
    return "error";
  }

  _buildTaskTrigger(task) {
    const lines = [
      `${MIRROR_MARKER} 发现新的 MuseStudio 任务`,
      "",
      `- 任务码：\`${task.code}\`（seq ${task.seq}）`,
      `- 员工：\`${firstString(task.employee_handle, task.employee_name, "未知")}\``,
      `- 标题：${oneLine(task.title || "（无标题）", 160)}`,
      `- 状态：\`${normalizeTaskState(task.state)}\``,
      `- 更新时间：${formatTime(Number(task.updated_at)) || "未知"}`,
    ];
    return lines.join("\n");
  }

  _buildTaskContent(task, state) {
    const phase = isTerminalState(state) ? "已结束" : "进行中";
    const header = `**📡 ${MIRROR_MARKER} Muse 镜像 · 任务 ${task.code} · ${phase}**`;
    const lines = [header, "", `- 标题：${oneLine(task.title || "（无标题）", 300)}`];
    const error = oneLine(task.error || "", 300);
    if (error) lines.push(`- 错误：${error}`);
    const note = oneLine(task.note || "", 300);
    if (note) lines.push(`- 备注：${note}`);
    lines.push(`- 员工：\`${firstString(task.employee_handle, task.employee_name, "未知")}\``);
    lines.push(`- 状态：\`${state}\``);
    lines.push(`- 创建：${formatTime(Number(task.created_at)) || "未知"}`);
    lines.push(`- 更新：${formatTime(Number(task.updated_at)) || "未知"}`);
    return truncateText(lines.join("\n"));
  }

  _readFileBlob(file) {
    const employeeId = asString(file?.employee_id);
    const sha = asString(file?.sha256);
    if (
      !employeeId ||
      employeeId === "." ||
      employeeId === ".." ||
      !/^[A-Za-z0-9._-]+$/.test(employeeId) ||
      !/^[0-9a-f]{32,128}$/i.test(sha)
    ) {
      return "";
    }
    const candidates = [
      path.join(this.employeesDir, employeeId, "blobs", sha),
      path.join(this.employeesDir, employeeId, "blobs", sha.slice(0, 2), sha),
    ];
    for (const candidate of candidates) {
      let fd = null;
      try {
        fd = fs.openSync(candidate, "r");
        const buf = Buffer.alloc(MAX_BLOB_BYTES);
        const bytesRead = fs.readSync(fd, buf, 0, MAX_BLOB_BYTES, 0);
        const slice = buf.subarray(0, bytesRead);
        if (slice.includes(0)) return "";
        return slice.toString("utf8").trim();
      } catch {
        // try next candidate
      } finally {
        if (fd !== null) {
          try {
            fs.closeSync(fd);
          } catch {
            // ignore
          }
        }
      }
    }
    return "";
  }

  _buildFileTrigger(file) {
    return `${MIRROR_MARKER} 📡 文件更新：\`${file.path}\`（${Number(file.size) || 0} 字节）`;
  }

  _buildFileContent(file) {
    const meta = [
      `**📡 ${MIRROR_MARKER} Muse 镜像 · 文件更新**`,
      "",
      `- 文件：\`${file.path}\``,
      `- sha256：\`${file.sha256}\``,
      `- 大小：${Number(file.size) || 0} 字节`,
      `- 修改时间：${formatTime(Number(file.mtime)) || "未知"}`,
    ].join("\n");
    const body = this._readFileBlob(file);
    if (!body) return meta;
    return truncateText(`${meta}\n\n---\n\n${body}`, MAX_CONTENT_CHARS);
  }

  // ----------------------------------------------------------------------- room

  _ensureRoom() {
    if (!this.roomStore) return null;
    try {
      const list = this.roomStore.list({ includeArchived: true });
      const existing = list.find((room) => room?.name === this.roomName);
      if (existing) {
        this.roomId = existing.id;
        return this.roomStore.get(existing.id) || existing;
      }
      const created = this.roomStore.create({ name: this.roomName, cwd: this.fallbackCwd });
      this.roomsCreated += 1;
      this.roomId = created.id;
      this._broadcast("room_list", {
        type: "room_list",
        action: "created",
        room: created,
        roomId: created.id,
        source: "muse-watcher",
        timestamp: new Date().toISOString(),
      });
      return this.roomStore.get(created.id) || created;
    } catch {
      return null;
    }
  }

  _broadcastMessage(op, roomId, message) {
    let roomName = "";
    try {
      roomName = this.roomStore?.get?.(roomId)?.name || "";
    } catch {
      roomName = "";
    }
    this._broadcast("room_message", {
      type: "room_message",
      op,
      roomId,
      roomName,
      message,
      source: "muse-watcher",
      timestamp: new Date().toISOString(),
    });
  }

  _broadcast(event, payload) {
    try {
      this.eventBus?.broadcastEvent?.(event, payload);
    } catch {
      // SSE fan-out is best-effort; stored room state remains authoritative.
    }
  }

  // ---------------------------------------------------------------- persistence

  _stateExisted = false;

  _loadState() {
    try {
      if (!fs.existsSync(this.stateFile)) return false;
      const parsed = JSON.parse(fs.readFileSync(this.stateFile, "utf8"));
      if (!parsed || typeof parsed !== "object") return false;
      this._adoptState(parsed);
      this._stateExisted = true;
      return true;
    } catch {
      return false;
    }
  }

  _adoptState(state) {
    this._stateExisted = true;
    this.baselineReady = true;
    const seq = Number(state.seenTaskSeq);
    this.seenTaskSeq = Number.isFinite(seq) && seq > 0 ? seq : 0;
    this.ownedTaskCodes = new Set(
      Array.isArray(state.ownedTaskCodes)
        ? state.ownedTaskCodes.map((code) => normalizeTaskCode(code)).filter(Boolean)
        : []
    );
    this.seenFileHashes = new Map();
    const files = state.seenFileHashes;
    if (files && typeof files === "object") {
      const entries = Array.isArray(files) ? files.map((item) => [item?.path, item]) : Object.entries(files);
      for (const [key, value] of entries) {
        const normalizedKey = asString(key).replace(/\\/g, "/");
        if (!normalizedKey) continue;
        const sha = asString(value?.sha256 ?? value);
        if (!sha) continue;
        this.seenFileHashes.set(normalizedKey, {
          sha256: sha,
          size: Number(value?.size) || 0,
          mirroredSha256: asString(value?.mirroredSha256) || sha,
          employeeId: asString(value?.employeeId),
        });
      }
    }
  }

  _persistState() {
    try {
      const payload = {
        version: 1,
        updatedAt: new Date().toISOString(),
        seenTaskSeq: this.seenTaskSeq,
        ownedTaskCodes: [...this.ownedTaskCodes].sort(),
        seenFileHashes: Object.fromEntries(
          [...this.seenFileHashes.entries()]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([key, value]) => [key, { sha256: value.sha256, size: value.size }])
        ),
        baselinesBuilt: this.baselineReady,
      };
      fs.mkdirSync(path.dirname(this.stateFile), { recursive: true });
      const tmp = `${this.stateFile}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
      fs.writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
      try {
        fs.renameSync(tmp, this.stateFile);
      } catch {
        fs.copyFileSync(tmp, this.stateFile);
        fs.rmSync(tmp, { force: true });
      }
      return true;
    } catch {
      return false;
    }
  }
}

export { MIRROR_MARKER, DEFAULT_ROOM_NAME, formatTaskCode };
export default MuseWatcher;
