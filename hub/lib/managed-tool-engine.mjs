/**
 * Managed tool engine: silently hosts the local `gemini-local-master-hub`
 * MCP server (`server.mjs --stdio`) as a child process with a private data
 * directory, exposes JSON-RPC stdio (newline-delimited), and schedules
 * cross-client exclusive resource locks for `browser_*` / `desktop_*` tools.
 *
 * Exports:
 *   - createManagedToolEngine({ repoRoot, dataDir, entryPath, command, args, env })
 *   - filterToolsForClient(tools, enabledToolGroups)
 *   - findToolEngineEntry(repoRoot) / TOOL_GROUP_PREFIXES
 */
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DEFAULT_DATA_DIR = path.join(os.homedir(), ".agenthub-mesh", "tool-engine-data");
const RELATIVE_ENTRY = path.join(
  "services",
  "local-tool-engine",
  "node_modules",
  "gemini-local-master-hub",
  "server.mjs",
);

// ── Tool group mapping ──────────────────────────────────────────────────────
export const TOOL_GROUPS = Object.freeze({
  core: [
    "list_dir", "read_file", "write_file", "edit_file", "batch_read", "batch_edit",
    "find_files", "grep_search", "code_outline", "batch_outline", "batch_search",
    "fs_manage", "system_inspect", "run_pipeline",
  ],
  git: ["git_inspect", "git_action", "project_bootstrap"],
  exec: ["run_shell", "run_script", "run_checks", "project_diagnostics", "manage_process", "terminal_session"],
  agents: [
    "dispatch_agent", "dispatch_antigravity", "dispatch_gemini_cli",
    "list_tasks", "get_task_status", "wait_task", "cancel_task",
  ],
  memory: ["local_memory", "list_antigravity_conversations", "read_conversation_transcript"],
  mcp_hub: ["mcp_hub"],
  browser: ["browser_devtools", "browser_cua", "browser_ask_user"],
  desktop: [
    "desktop_list_windows", "desktop_get_window_state", "desktop_get_desktop_state",
    "desktop_bring_to_front", "desktop_click", "desktop_type_text", "desktop_hotkey",
    "desktop_scroll", "desktop_clipboard", "desktop_run_steps", "desktop_drag",
    "desktop_ocr_find", "desktop_find_image", "desktop_window_control", "vision_inspect",
  ],
  cocos: ["cocos_build"],
});

const NAME_TO_GROUP = new Map();
for (const [group, names] of Object.entries(TOOL_GROUPS)) {
  for (const n of names) NAME_TO_GROUP.set(n, group);
}

/** Resolve the tool group for a tool name (by exact name, then prefix). */
export function getToolGroup(toolName) {
  const name = String(toolName || "").trim();
  if (NAME_TO_GROUP.has(name)) return NAME_TO_GROUP.get(name);
  if (name.startsWith("mcp_ext_") || name === "mcp_hub") return "mcp_hub";
  if (name.startsWith("browser_")) return "browser";
  if (name.startsWith("desktop_")) return "desktop";
  if (name === "vision_inspect") return "desktop";
  if (name.startsWith("cocos_")) return "cocos";
  return null;
}

/**
 * Normalize enabledToolGroups. Returns null when no filtering should be applied
 * (missing / empty / includes "*").
 */
export function normalizeToolGroups(enabledToolGroups) {
  if (!Array.isArray(enabledToolGroups)) return null;
  const cleaned = enabledToolGroups
    .map((g) => String(g || "").trim().toLowerCase())
    .filter(Boolean);
  if (cleaned.length === 0) return null;
  if (cleaned.includes("*")) return null;
  return new Set(cleaned);
}

/**
 * Filter a tools list for a client according to enabledToolGroups.
 * Empty / missing / ["*"] -> returns every tool untouched.
 */
export function filterToolsForClient(tools, enabledToolGroups) {
  const list = Array.isArray(tools) ? tools : [];
  const allowed = normalizeToolGroups(enabledToolGroups);
  if (allowed === null) return list.slice();
  return list.filter((tool) => {
    const name = typeof tool === "string" ? tool : tool?.name;
    const group = getToolGroup(name);
    return Boolean(group && allowed.has(group));
  });
}

// ── Helpers ─────────────────────────────────────────────────────────────────
export function findToolEngineEntry(repoRoot) {
  return path.resolve(repoRoot, RELATIVE_ENTRY);
}

function readPackageVersion(entryPath) {
  try {
    const dir = path.dirname(entryPath);
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
    return typeof pkg?.version === "string" ? pkg.version : null;
  } catch {
    return null;
  }
}

function defaultEnv(dataDir) {
  return {
    ...process.env,
    GEMINI_HUB_DATA_DIR: dataDir,
  };
}

/** Resource lock slot name for a tool: browser_* -> "browser", desktop_* -> "desktop". */
export function lockSlotForTool(toolName) {
  const name = String(toolName || "");
  if (name.startsWith("browser_")) return "browser";
  if (name.startsWith("desktop_")) return "desktop";
  return null;
}

class LockTimeoutError extends Error {
  constructor(slot, timeoutMs) {
    super(`resource lock "${slot}" wait timed out after ${timeoutMs}ms`);
    this.name = "LockTimeoutError";
    this.code = "LOCK_TIMEOUT";
    this.slot = slot;
  }
}

/**
 * Simple per-slot FIFO async mutex with queue timeout. A slot is either
 * "free" or held by exactly one holder; waiters are queued in order.
 */
class ResourceLockManager {
  constructor() {
    this.slots = new Map(); // slot -> { holder, queue: [{resolve, reject, timer, enqueuedAt, clientId}] }
  }

  _slot(name) {
    let s = this.slots.get(name);
    if (!s) {
      s = { holder: null, queue: [] };
      this.slots.set(name, s);
    }
    return s;
  }

  acquire(slot, { timeoutMs = 120000, clientId = null, tool = null } = {}) {
    const s = this._slot(slot);
    const now = Date.now();
    if (!s.holder) {
      const holder = { clientId, tool, acquiredAt: now, enqueuedAt: now };
      s.holder = holder;
      return Promise.resolve({ release: () => this._release(slot, holder) });
    }
    return new Promise((resolve, reject) => {
      const waiter = {
        resolve, reject,
        clientId, tool,
        enqueuedAt: now,
        timer: null,
      };
      waiter.timer = setTimeout(() => {
        const idx = s.queue.indexOf(waiter);
        if (idx >= 0) s.queue.splice(idx, 1);
        reject(new LockTimeoutError(slot, timeoutMs));
      }, Math.max(1, timeoutMs));
      waiter.timer.unref?.();
      s.queue.push(waiter);
    });
  }

  _release(slot, holder) {
    const s = this.slots.get(slot);
    if (!s || s.holder !== holder) return;
    const next = s.queue.shift();
    if (next) {
      if (next.timer) clearTimeout(next.timer);
      s.holder = {
        clientId: next.clientId,
        tool: next.tool,
        acquiredAt: Date.now(),
        enqueuedAt: next.enqueuedAt,
      };
      const held = s.holder;
      next.resolve({ release: () => this._release(slot, held) });
    } else {
      s.holder = null;
      if (s.queue.length === 0) this.slots.delete(slot);
    }
  }

  snapshot() {
    const out = {};
    for (const [slot, s] of this.slots.entries()) {
      out[slot] = {
        held: Boolean(s.holder),
        holder: s.holder || null,
        queueLength: s.queue.length,
        waiting: s.queue.map((w) => ({
          clientId: w.clientId,
          tool: w.tool,
          enqueuedAt: w.enqueuedAt,
        })),
      };
    }
    return out;
  }

  /** True if any lock slot is currently held or has waiters. */
  activeLocks() {
    const snap = this.snapshot();
    return Object.keys(snap).length > 0 ? snap : {};
  }
}

// ── Engine ──────────────────────────────────────────────────────────────────
export function createManagedToolEngine({
  repoRoot = process.cwd(),
  dataDir,
  entryPath,
  command,
  args,
  env,
  startupTimeoutMs = 20000,
  defaultCallTimeoutMs = 120000,
  defaultLockTimeoutMs = 120000,
  onLog,
  respawn = false,
} = {}) {
  const root = path.resolve(repoRoot);
  const engineDataDir = dataDir || DEFAULT_DATA_DIR;
  const resolvedEntry = entryPath || findToolEngineEntry(root);
  const useCustomCommand = Boolean(command);
  const spawnCommand = useCustomCommand ? command : process.execPath;
  const spawnArgs = Array.isArray(args)
    ? args
    : useCustomCommand
      ? []
      : [resolvedEntry, "--stdio"];

  // Version always comes from the real package.json next to the entry; for a
  // custom mock command the file may not exist, in which case it stays null.
  const version = readPackageVersion(resolvedEntry);
  const locks = new ResourceLockManager();

  let child = null;
  let running = false;
  let starting = null;
  let lastError = null;
  let stderrTail = "";
  let nextId = 1;
  const pending = new Map(); // id -> { resolve, reject, timer, method }
  let buffer = "";
  let stopped = true;
  let pendingToolsList = null;
  let toolCount = 0;

  function log(level, msg, extra) {
    try {
      onLog?.(level, msg, extra);
    } catch {
      // ignore logger failures
    }
  }

  function failAllPending(err) {
    for (const [id, entry] of pending.entries()) {
      if (entry.timer) clearTimeout(entry.timer);
      try {
        entry.reject(err);
      } catch {
        // ignore
      }
      pending.delete(id);
    }
  }

  function handleStdoutChunk(chunk) {
    buffer += chunk;
    let idx;
    while ((idx = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        log("debug", "engine stdout non-json line", { line: line.slice(0, 200) });
        continue;
      }
      if (msg && msg.id !== undefined && pending.has(msg.id)) {
        const entry = pending.get(msg.id);
        pending.delete(msg.id);
        if (entry.timer) clearTimeout(entry.timer);
        if (msg.error) {
          const err = new Error(msg.error.message || "engine error");
          err.code = msg.error.code;
          err.rpc = msg.error;
          entry.reject(err);
        } else {
          entry.resolve(msg.result);
        }
      }
      // Server-initiated notifications (no id) are ignored.
    }
  }

  function attachChild(c) {
    c.stdout?.setEncoding?.("utf8");
    c.stderr?.setEncoding?.("utf8");
    c.stdout?.on("data", (chunk) => handleStdoutChunk(chunk));
    c.stderr?.on("data", (chunk) => {
      stderrTail = (stderrTail + chunk).slice(-4000);
      if (stderrTail.length > 0) log("debug", "engine stderr", { tail: chunk.slice(0, 300) });
    });
    c.on("error", (err) => {
      lastError = err?.message || String(err);
      running = false;
      log("error", "engine process error", { message: lastError });
      failAllPending(err instanceof Error ? err : new Error(lastError));
    });
    c.on("exit", (code, signal) => {
      running = false;
      if (child === c) child = null;
      if (!stopped) {
        const msg = `engine exited unexpectedly (code=${code}, signal=${signal || "none"})`;
        lastError = msg;
        log("warn", msg);
        failAllPending(new Error(msg));
      }
    });
  }

  async function request(method, params, timeoutMs = 20000) {
    if (!child || !running) {
      throw new Error("tool engine is not running");
    }
    const id = nextId++;
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (pending.has(id)) {
          pending.delete(id);
          reject(new Error(`engine request timed out: ${method}`));
        }
      }, Math.max(1, timeoutMs));
      timer.unref?.();
      pending.set(id, { resolve, reject, timer, method });
      const payload = JSON.stringify({ jsonrpc: "2.0", id, method, params: params || {} }) + "\n";
      try {
        child.stdin.write(payload, "utf8");
      } catch (err) {
        clearTimeout(timer);
        pending.delete(id);
        reject(err);
      }
    });
  }

  function notify(method, params) {
    if (!child || !running) return;
    const payload = JSON.stringify({ jsonrpc: "2.0", method, params: params || {} }) + "\n";
    try {
      child.stdin.write(payload, "utf8");
    } catch {
      // ignore notifications to a dead pipe
    }
  }

  async function start() {
    if (running && child) return getStatus();
    if (starting) return await starting;
    stopped = false;
    lastError = null;
    starting = (async () => {
      fs.mkdirSync(engineDataDir, { recursive: true });
      const childEnv = {
        ...(env || defaultEnv(engineDataDir)),
        GEMINI_HUB_DATA_DIR: engineDataDir,
      };
      buffer = "";
      const c = spawn(spawnCommand, spawnArgs, {
        cwd: root,
        env: childEnv,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
      child = c;
      running = true;
      attachChild(c);
      try {
        await request(
          "initialize",
          {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "agenthub-mesh-managed-engine", version: "0.1.0" },
          },
          startupTimeoutMs,
        );
        notify("notifications/initialized", {});
      } catch (err) {
        lastError = err?.message || String(err);
        running = false;
        try {
          c.kill();
        } catch {
          // ignore
        }
        child = null;
        throw err;
      }
      return getStatus();
    })();
    try {
      return await starting;
    } finally {
      starting = null;
    }
  }

  async function stop({ timeoutMs = 3000 } = {}) {
    stopped = true;
    if (starting) {
      try {
        await starting;
      } catch {
        // ignore startup failures on stop
      }
    }
    const c = child;
    child = null;
    running = false;
    failAllPending(new Error("tool engine stopped"));
    if (!c) return { stopped: true };
    await new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      c.once("exit", finish);
      try {
        c.stdin?.end?.();
      } catch {
        // ignore
      }
      try {
        c.kill();
      } catch {
        finish();
      }
      const timer = setTimeout(() => {
        try {
          c.kill("SIGKILL");
        } catch {
          // ignore
        }
        finish();
      }, timeoutMs);
      timer.unref?.();
    });
    return { stopped: true };
  }

  async function restart() {
    await stop();
    return await start();
  }

  async function listTools({ refresh = false } = {}) {
    if (!running || !child) {
      throw new Error("tool engine is not running");
    }
    if (!refresh && pendingToolsList) return await pendingToolsList;
    pendingToolsList = (async () => {
      try {
        const res = await request("tools/list", {}, startupTimeoutMs);
        const tools = Array.isArray(res?.tools) ? res.tools : [];
        toolCount = tools.length;
        return tools;
      } finally {
        pendingToolsList = null;
      }
    })();
    return await pendingToolsList;
  }

  async function callTool(name, args, { clientId, allowedRoots, timeoutMs = defaultCallTimeoutMs, lockTimeoutMs = defaultLockTimeoutMs } = {}) {
    const toolName = String(name || "");
    if (!toolName) throw new Error("tool name is required");
    if (!running || !child) {
      throw new Error("tool engine is not running");
    }
    if (Array.isArray(allowedRoots) && allowedRoots.length > 0) {
      if (!Array.isArray(args.allowedRoots)) {
        args = { ...(args || {}), allowedRoots };
      }
    }

    const slot = lockSlotForTool(toolName);
    if (!slot) {
      return await request("tools/call", { name: toolName, arguments: args || {} }, timeoutMs);
    }

    const lease = await locks.acquire(slot, {
      timeoutMs: lockTimeoutMs,
      clientId,
      tool: toolName,
    });
    try {
      return await request("tools/call", { name: toolName, arguments: args || {} }, timeoutMs);
    } finally {
      lease.release();
    }
  }

  function getStatus() {
    return {
      running: Boolean(running && child),
      version,
      toolCount,
      lastError,
      activeLocks: locks.snapshot(),
      dataDir: engineDataDir,
      entryPath: resolvedEntry,
      pid: child?.pid || null,
      stderrTail: stderrTail ? stderrTail.slice(-500) : "",
    };
  }

  return {
    start,
    stop,
    restart,
    listTools,
    callTool,
    getStatus,
    // test/ops helpers
    _locks: locks,
    _lockSlotForTool: lockSlotForTool,
    _spawnConfig: { command: spawnCommand, args: spawnArgs },
  };
}

export default createManagedToolEngine;
