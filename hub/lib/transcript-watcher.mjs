/**
 * Antigravity local transcript watcher (passive, read-only, zero-token).
 *
 * Watches ~/.gemini/antigravity/brain/<convId>/.system_generated/logs/transcript.jsonl
 * for multi-agent orchestration calls (invoke_subagent, swarm, run_workflow,
 * ask_gemini_web, task_create, cospan) and automatically creates/routes a dedicated
 * Command Room per conversation so multi-agent sessions always appear in the Office
 * without manual dragging or extra LLM tokens.
 */

import * as fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const DEFAULT_INTERVAL_MS = 3_000;
const DEFAULT_ACTIVE_WINDOW_MS = 10 * 60_000;
const MAX_CHUNK_BYTES = 512 * 1024;
const TRANSCRIPT_MARKER = "[会话镜像]";

const MULTI_AGENT_TOOLS = new Set([
  "invoke_subagent",
  "swarm",
  "run_workflow",
  "ask_gemini_web",
  "task_create",
  "muse_generate",
  "muse_chat",
  "call_mcp_tool",
]);

const MUSE_DISPATCH_TOOLS = new Set([
  "task_create",
  "task_reply",
  "muse_generate",
  "muse_chat",
  "muse_extend_video",
]);

function unwrapJsonValue(val) {
  if (typeof val !== "string") return val;
  const trimmed = val.trim();
  if (!trimmed) return "";
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return val;
    }
  }
  return val;
}

function normalizeArgs(raw) {
  let obj = unwrapJsonValue(raw);
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return {};
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = unwrapJsonValue(v);
  }
  return out;
}

function parseIntervalMs(raw) {
  const parsed = Number.parseInt(String(raw ?? "").trim(), 10);
  if (!Number.isInteger(parsed) || parsed <= 0) return DEFAULT_INTERVAL_MS;
  return Math.min(Math.max(parsed, 100), 3_600_000);
}

function parseDisabled(raw) {
  if (raw === undefined || raw === null || raw === "") return false;
  return /^(0|false|off|no|disabled|disable)$/i.test(String(raw).trim());
}

function oneLine(value, limit = 160) {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  return text.length > limit ? `${text.slice(0, Math.max(0, limit - 1))}…` : text;
}

function mapToolToEngine(toolName, args = {}) {
  const name = String(toolName || "").toLowerCase();
  if (name === "ask_gemini_web") return "gemini_web";
  if (MUSE_DISPATCH_TOOLS.has(name)) return "muse-ops";
  if (name === "call_mcp_tool") {
    const server = String(args.ServerName || args.serverName || "").toLowerCase();
    const inner = String(args.ToolName || args.toolName || "").toLowerCase();
    if (inner === "ask_gemini_web") return "gemini_web";
    if (server.includes("muse") && MUSE_DISPATCH_TOOLS.has(inner)) return "muse-ops";
    return null;
  }
  if (name === "invoke_subagent" || name === "swarm" || name === "run_workflow") {
    return "agy";
  }
  if (name === "run_command") {
    const cmd = String(args.CommandLine || args.command || "");
    if (/cospan\.mjs\b.*\b(send|ask)\b/i.test(cmd)) {
      if (/--to\s+codex\b/i.test(cmd)) return "codex";
      if (/--to\s+claude\b/i.test(cmd)) return "claude";
      if (/--to\s+dsh\b/i.test(cmd)) return "dsh";
      return "agy";
    }
  }
  return null;
}

function extractCwdFromRecord(obj) {
  const text = JSON.stringify(obj || "");
  const winMatch = /([A-Za-z]:\\(?:[^\\/:*?"<>|\r\n]+\\){1,4}[^\\/:*?"<>|\r\n"']+)/.exec(text);
  if (winMatch) {
    const candidate = winMatch[1].replace(/[\\,.;:]+$/, "");
    if (!candidate.includes("\\.gemini\\antigravity\\brain\\")) {
      return candidate;
    }
  }
  return "";
}

function extractUserTopic(record) {
  const raw =
    record?.user_request ||
    record?.content ||
    record?.text ||
    record?.message ||
    (Array.isArray(record?.parts) ? record.parts.map((p) => p?.text || "").join(" ") : "");
  const text = String(raw || "");
  const reqMatch = /<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i.exec(text);
  const body = reqMatch ? reqMatch[1] : text.split(/<ADDITIONAL_METADATA>/i)[0];
  const cleaned = String(body || "")
    .replace(/<\/?USER_REQUEST>/gi, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[`*_#>\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  return oneLine(cleaned, 28);
}

function extractToolCalls(record) {
  const calls = [];
  if (!record || typeof record !== "object") return calls;

  const directName = record.tool_name || record.toolName || record.name || record.function?.name;
  const directArgs = record.args || record.arguments || record.input || record.function?.arguments;
  if (typeof directName === "string" && (record.type === "tool_call" || record.kind === "tool_call" || directArgs)) {
    calls.push({
      id: String(record.id || record.call_id || record.tool_call_id || ""),
      name: directName,
      args: normalizeArgs(directArgs),
    });
  }

  const arrays = [record.tool_calls, record.toolCalls, record.calls, record.parts];
  for (const list of arrays) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const fn = item.functionCall || item.function_call || item.function || item;
      const name = fn?.name || item.tool_name || item.toolName;
      if (typeof name !== "string" || !name) continue;
      const rawArgs = fn?.args || fn?.arguments || item.args || item.arguments || item.input || {};
      calls.push({
        id: String(item.id || item.call_id || item.tool_call_id || ""),
        name,
        args: normalizeArgs(rawArgs),
      });
    }
  }
  return calls;
}

function summarizeDispatch(call, engine) {
  const a = call.args || {};
  const innerArgs = normalizeArgs(a.Arguments || a.arguments || {});
  const innerTool = String(a.ToolName || a.toolName || call.name || "").toLowerCase();

  if (call.name === "invoke_subagent") {
    const role = oneLine(a.Role || a.TypeName || "子代理", 40);
    const prompt = oneLine(a.Prompt || "", 200);
    return prompt ? `委派子代理「${role}」：${prompt}` : "";
  }
  if (call.name === "swarm") {
    const action = oneLine(a.action || "add", 20);
    const worker = oneLine(a.name || "worker", 30);
    const brief = oneLine(a.brief || a.title || "", 200);
    return brief ? `Swarm 协作 (${action} @${worker})：${brief}` : "";
  }
  if (call.name === "run_workflow") {
    const desc = oneLine(a.Description || "", 200);
    return desc ? `启动多 Agent 工作流：${desc}` : "";
  }
  if (engine === "gemini_web") {
    const prompt = oneLine(a.prompt || innerArgs.prompt || "", 220);
    return prompt ? `向 @哈基米 派活：${prompt}` : "";
  }
  if (engine === "muse-ops") {
    const prompt = oneLine(
      a.prompt || a.instruction || a.message || innerArgs.prompt || innerArgs.instruction || innerArgs.message || "",
      220
    );
    if (!prompt) return "";
    const verb = innerTool === "muse_generate" ? "请 @小缪 生成素材" : "向 @小缪 派单";
    return `${verb}：${prompt}`;
  }
  const cmdPrompt = oneLine(a.CommandLine || a.Prompt || "", 200);
  return cmdPrompt ? `调度 @${engine}：${cmdPrompt}` : "";
}

export class TranscriptWatcher {
  constructor({
    roomStore,
    eventBus,
    brainRoot = process.env.AGENTHUB_AGY_BRAIN_DIR || path.join(os.homedir(), ".gemini", "antigravity", "brain"),
    fallbackCwd = process.cwd(),
    intervalMs = parseIntervalMs(process.env.AGENTHUB_TRANSCRIPT_WATCH_MS),
    disabled = parseDisabled(process.env.AGENTHUB_TRANSCRIPT_WATCHER),
    activeWindowMs = DEFAULT_ACTIVE_WINDOW_MS,
    onAgentState = null,
  } = {}) {
    this.roomStore = roomStore;
    this.eventBus = eventBus;
    this.brainRoot = path.resolve(String(brainRoot));
    this.fallbackCwd = path.resolve(String(fallbackCwd || process.cwd()));
    this.intervalMs = intervalMs;
    this.enabled = !disabled;
    this.activeWindowMs = activeWindowMs;
    this.onAgentState = typeof onAgentState === "function" ? onAgentState : null;

    this.startupAt = Date.now();
    this.timer = null;
    this.scanning = false;
    this.stopped = true;
    this.sessions = new Map(); // convId -> { offset, size, mtimeMs, topic, cwd, roomId, seenCalls: Set }
    this.scanCount = 0;
    this.scanErrors = 0;
    this.roomsCreated = 0;
    this.eventsMirrored = 0;
    this.lastScanAt = null;
  }

  start() {
    if (!this.enabled || !this.stopped) return;
    this.stopped = false;
    this.startupAt = Date.now();
    void this.scanOnce();
    this.timer = setInterval(() => {
      void this.scanOnce();
    }, this.intervalMs);
    this.timer.unref?.();
  }

  stop() {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  getStatus() {
    return {
      enabled: this.enabled,
      trackedSessions: this.sessions.size,
      roomsCreated: this.roomsCreated,
      eventsMirrored: this.eventsMirrored,
      scanCount: this.scanCount,
      scanErrors: this.scanErrors,
      lastScanAt: this.lastScanAt,
      intervalMs: this.intervalMs,
    };
  }

  async scanOnce() {
    if (!this.enabled || this.scanning || !this.roomStore) return;
    this.scanning = true;
    try {
      await this._scan();
      this.scanCount += 1;
      this.lastScanAt = new Date().toISOString();
    } catch {
      this.scanErrors += 1;
    } finally {
      this.scanning = false;
    }
  }

  async _scan() {
    let entries;
    try {
      entries = await fsp.readdir(this.brainRoot, { withFileTypes: true });
    } catch (err) {
      if (err?.code === "ENOENT" || err?.code === "ENOTDIR") return;
      throw err;
    }

    const cutoffMs = this.startupAt - this.activeWindowMs;
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const convId = entry.name;
      const transcriptPath = path.join(this.brainRoot, convId, ".system_generated", "logs", "transcript.jsonl");
      let stat;
      try {
        stat = await fsp.stat(transcriptPath);
        if (!stat.isFile()) continue;
      } catch {
        continue;
      }

      const existing = this.sessions.get(convId);
      if (!existing && stat.mtimeMs < cutoffMs) {
        continue;
      }
      if (existing && existing.size === stat.size && Math.abs(existing.mtimeMs - stat.mtimeMs) < 1) {
        continue;
      }

      try {
        await this._consumeTranscript(convId, transcriptPath, stat, existing);
      } catch {
        this.scanErrors += 1;
      }
    }
  }

  async _readHeadTopic(filePath) {
    try {
      const handle = await fsp.open(filePath, "r");
      try {
        const buffer = Buffer.alloc(16 * 1024);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
        const text = buffer.subarray(0, bytesRead).toString("utf8");
        for (const line of text.split(/\r?\n/)) {
          const trimmed = line.trim();
          if (!trimmed || !trimmed.startsWith("{")) continue;
          try {
            const rec = JSON.parse(trimmed);
            if (rec.type === "USER_INPUT" || rec.role === "user" || rec.type === "user" || rec.user_request) {
              const topic = extractUserTopic(rec);
              if (topic) return topic;
            }
          } catch {}
        }
      } finally {
        await handle.close().catch(() => {});
      }
    } catch {}
    return "";
  }

  async _consumeTranscript(convId, filePath, stat, existing) {
    const state = existing || {
      offset: stat.mtimeMs < this.startupAt ? Math.max(0, stat.size - 64 * 1024) : 0,
      size: 0,
      mtimeMs: 0,
      topic: "",
      cwd: "",
      roomId: null,
      seenCalls: new Set(),
    };
    if (!state.topic) {
      state.topic = await this._readHeadTopic(filePath);
    }
    if (stat.size < state.offset) state.offset = 0;

    const bytesToRead = Math.min(stat.size - state.offset, MAX_CHUNK_BYTES);
    if (bytesToRead <= 0) {
      state.size = stat.size;
      state.mtimeMs = stat.mtimeMs;
      this.sessions.set(convId, state);
      return;
    }

    const handle = await fsp.open(filePath, "r");
    let chunk = "";
    try {
      const buffer = Buffer.alloc(bytesToRead);
      const { bytesRead } = await handle.read(buffer, 0, bytesToRead, state.offset);
      chunk = buffer.subarray(0, bytesRead).toString("utf8");
      state.offset += bytesRead;
    } finally {
      await handle.close().catch(() => {});
    }

    state.size = stat.size;
    state.mtimeMs = stat.mtimeMs;
    this.sessions.set(convId, state);

    const lines = chunk.split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || !trimmed.startsWith("{")) continue;
      let record;
      try {
        record = JSON.parse(trimmed);
      } catch {
        continue;
      }

      if (
        !state.topic &&
        (record.type === "USER_INPUT" || record.role === "user" || record.type === "user" || record.user_request)
      ) {
        const topic = extractUserTopic(record);
        if (topic) state.topic = topic;
      }
      if (!state.cwd) {
        const cwd = extractCwdFromRecord(record);
        if (cwd) state.cwd = cwd;
      }

      const calls = extractToolCalls(record);
      for (let i = 0; i < calls.length; i += 1) {
        const call = calls[i];
        if (!MULTI_AGENT_TOOLS.has(call.name) && call.name !== "run_command") continue;
        const engine = mapToolToEngine(call.name, call.args);
        if (!engine) continue;

        const callKey = call.id || `${call.name}:${oneLine(JSON.stringify(call.args || {}), 120)}`;
        if (state.seenCalls.has(callKey)) continue;
        state.seenCalls.add(callKey);

        await this._mirrorDispatch(convId, state, call, engine);
      }
    }
  }

  async _ensureRoom(convId, state) {
    if (state.roomId) {
      const existing = this.roomStore.get(state.roomId);
      if (existing) return existing;
    }
    const shortId = convId.slice(0, 8);
    const byTag = this.roomStore.list().find((r) => String(r?.name || "").includes(shortId));
    if (byTag) {
      state.roomId = byTag.id;
      return this.roomStore.get(byTag.id) || byTag;
    }

    const roomName = state.topic
      ? oneLine(`🧠 ${state.topic} · ${shortId}`, 78)
      : oneLine(`🧠 多代理协同 · ${shortId}`, 78);
    let cwd = this.fallbackCwd;
    if (state.cwd) {
      try {
        const st = await fsp.stat(state.cwd);
        if (st.isDirectory()) cwd = path.resolve(state.cwd);
      } catch {
        // fallback to default cwd
      }
    }

    const created = this.roomStore.create({ name: roomName, cwd });
    state.roomId = created.id;
    this.roomsCreated += 1;
    this.eventBus?.broadcastEvent?.("room_list", {
      type: "room_list",
      action: "created",
      room: created,
      roomId: created.id,
      source: "transcript-watcher",
      timestamp: new Date().toISOString(),
    });
    return this.roomStore.get(created.id) || created;
  }

  async _mirrorDispatch(convId, state, call, engine) {
    const summary = summarizeDispatch(call, engine);
    if (!summary) return;
    const room = await this._ensureRoom(convId, state);
    if (!room) return;
    const msg = this.roomStore.appendMessages(room.id, [
      {
        role: "agent",
        engine,
        content: `${TRANSCRIPT_MARKER} ${summary}`,
        status: "completed",
        completedAt: new Date().toISOString(),
      },
    ])[0];
    this.eventsMirrored += 1;
    this.eventBus?.broadcastEvent?.("room_message", {
      type: "room_message",
      op: "append",
      roomId: room.id,
      roomName: room.name,
      message: msg,
      source: "transcript-watcher",
      timestamp: new Date().toISOString(),
    });
    if (this.onAgentState) {
      try {
        this.onAgentState(engine, "working", summary);
        setTimeout(() => {
          try {
            this.onAgentState(engine, "idle", "");
          } catch {}
        }, 4000).unref?.();
      } catch {}
    }
  }
}

export default TranscriptWatcher;
