"use strict";

const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { pathToFileURL } = require("node:url");

const LOOPBACK = "127.0.0.1";
const LOOPBACK_NO_PROXY = ["127.0.0.1", "localhost", "::1"];

function parsePort(raw, fallback) {
  if (raw === undefined || raw === "") return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) return fallback;
  return parsed;
}

const HUB_PORT = parsePort(process.env.AGENTHUB_PORT, 47880);
const GEMINI_WS_PORT = parsePort(process.env.GEMINI_WS_PORT, 8085);
const GEMINI_HTTP_PORT = parsePort(process.env.GEMINI_HTTP_PORT, 8086);
const MUSE_GUARD_PORT = parsePort(process.env.MUSE_GUARD_PORT, 47822);

const SERVICE_DEFINITIONS = [
  {
    id: "hub",
    label: "AgentHub Hub",
    port: HUB_PORT,
    script: "hub/server.mjs",
    clearProxy: false,
    healthUrl: `http://${LOOPBACK}:${HUB_PORT}/api/health`
  },
  {
    id: "gemini-bridge",
    label: "Gemini Web bridge",
    port: GEMINI_WS_PORT,
    script: "services/gemini-web-bridge/bridge-daemon.mjs",
    clearProxy: true,
    useWsLoader: true,
    env: {
      GEMINI_WS_PORT: String(GEMINI_WS_PORT),
      GEMINI_HTTP_PORT: String(GEMINI_HTTP_PORT)
    }
  },
  {
    id: "muse-guard",
    label: "Muse quota guard",
    port: MUSE_GUARD_PORT,
    script: "services/muse-quota-guard/guard-proxy.mjs",
    clearProxy: true,
    env: {
      MUSE_GUARD_PORT: String(MUSE_GUARD_PORT)
    }
  }
];

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isPortListening(port, host = LOOPBACK, timeoutMs = 900) {
  return new Promise((resolve) => {
    let settled = false;
    const socket = net.createConnection({ host, port });

    const finish = (value) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(value);
    };

    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
  });
}

function mergeNoProxy(...values) {
  const seen = new Set();
  for (const value of values) {
    for (const entry of String(value || "").split(",")) {
      const host = entry.trim();
      if (host) seen.add(host);
    }
  }
  for (const host of LOOPBACK_NO_PROXY) seen.add(host);
  return [...seen].join(",");
}

function cleanLoopbackEnvironment(baseEnv, { clearProxy = true } = {}) {
  const env = { ...baseEnv };
  if (clearProxy) {
    for (const key of Object.keys(env)) {
      if (/^(?:http|https|all)_proxy$/i.test(key)) {
        delete env[key];
      }
    }
    env.NODE_USE_ENV_PROXY = "0";
  }
  const noProxy = mergeNoProxy(env.NO_PROXY, env.no_proxy);
  env.NO_PROXY = noProxy;
  env.no_proxy = noProxy;
  return env;
}

function waitForHttpOk(url, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;

  return new Promise((resolve) => {
    const attempt = () => {
      if (Date.now() >= deadline) {
        resolve(false);
        return;
      }

      const request = http.get(url, { timeout: 1500 }, (response) => {
        response.resume();
        if (response.statusCode && response.statusCode >= 200 && response.statusCode < 300) {
          resolve(true);
          return;
        }
        setTimeout(attempt, 250);
      });

      request.once("timeout", () => request.destroy());
      request.once("error", () => setTimeout(attempt, 250));
    };

    attempt();
  });
}

class ServicesManager {
  constructor({
    resourceRoot,
    appPath,
    userDataPath,
    logger = console,
    isPackaged = false
  }) {
    this.resourceRoot = resourceRoot;
    this.appPath = appPath || resourceRoot;
    this.userDataPath = userDataPath;
    this.logger = logger;
    this.isPackaged = Boolean(isPackaged);
    this.owned = new Map();
    this.states = new Map();
    this.ensurePromise = null;
    this.nodePath = this.buildNodePath();
  }

  log(level, message) {
    try {
      if (typeof this.logger === "function") {
        this.logger(level, message);
        return;
      }
      const method = this.logger?.[level];
      if (typeof method === "function") method.call(this.logger, message);
      else this.logger?.log?.(message);
    } catch {
      // Logging must never take down the shell.
    }
  }

  buildNodePath() {
    const entries = [
      path.join(this.resourceRoot, "app.asar.unpacked", "node_modules"),
      path.join(this.resourceRoot, "app.asar", "node_modules"),
      path.join(this.resourceRoot, "app", "node_modules"),
      path.join(this.appPath, "node_modules"),
      process.env.NODE_PATH || ""
    ].filter(Boolean);
    return [...new Set(entries)].join(path.delimiter);
  }

  buildServiceEnvironment(definition, useSystemNode) {
    const env = cleanLoopbackEnvironment(process.env, {
      clearProxy: definition.clearProxy !== false
    });
    env.NODE_PATH = this.nodePath;
    env.AGENTHUB_SHELL = "1";
    if (this.userDataPath && this.isPackaged) {
      env.GEMINI_IMAGES_DIR =
        process.env.GEMINI_IMAGES_DIR || path.join(this.userDataPath, "pictures", "gemini");
    }
    Object.assign(env, definition.env || {});

    if (useSystemNode) {
      delete env.ELECTRON_RUN_AS_NODE;
    } else {
      env.ELECTRON_RUN_AS_NODE = "1";
    }
    return env;
  }

  async ensureServices({ waitForHub = true } = {}) {
    if (process.env.AGENTHUB_SKIP_SERVICES === "1") {
      this.log("info", "AGENTHUB_SKIP_SERVICES=1; skipping local service bootstrap.");
      return { skipped: true, hubReady: await this.probeHub() };
    }

    if (this.ensurePromise) return this.ensurePromise;
    this.ensurePromise = this.ensureServicesInternal(waitForHub);
    try {
      return await this.ensurePromise;
    } finally {
      this.ensurePromise = null;
    }
  }

  async ensureServicesInternal(waitForHub) {
    await Promise.all(SERVICE_DEFINITIONS.map((definition) => this.ensureService(definition)));
    const hubReady = waitForHub
      ? await waitForHttpOk(SERVICE_DEFINITIONS[0].healthUrl, 10_000)
      : await this.probeHub();
    if (!hubReady) {
      this.log("warn", "Hub health check did not become ready within 10 seconds.");
    }
    return { skipped: false, hubReady };
  }

  async probeHub() {
    return isPortListening(HUB_PORT, LOOPBACK, 700);
  }

  async ensureService(definition) {
    const existingState = this.states.get(definition.id);
    if (existingState?.starting) return existingState.starting;

    const starting = this.startOrAdoptService(definition);
    this.states.set(definition.id, { starting });
    try {
      await starting;
    } finally {
      const current = this.states.get(definition.id);
      if (current) delete current.starting;
    }
  }

  async startOrAdoptService(definition) {
    const owned = this.owned.get(definition.id);
    if (owned && owned.child.exitCode === null && !owned.stopping) {
      this.log("info", `${definition.label} is already starting (pid ${owned.pid}).`);
      return;
    }

    if (await isPortListening(definition.port)) {
      this.states.set(definition.id, {
        id: definition.id,
        status: "external",
        port: definition.port,
        pid: null
      });
      this.log("info", `${definition.label} already listening on ${LOOPBACK}:${definition.port}.`);
      return;
    }

    const scriptPath = path.join(this.resourceRoot, definition.script);
    if (!fs.existsSync(scriptPath)) {
      this.states.set(definition.id, {
        id: definition.id,
        status: "missing",
        port: definition.port,
        pid: null,
        scriptPath
      });
      this.log("warn", `${definition.label} script not found: ${scriptPath}`);
      return;
    }

    const useSystemNode = process.env.AGENTHUB_FORCE_SYSTEM_NODE === "1";
    this.spawnService(definition, scriptPath, useSystemNode);
  }

  spawnService(definition, scriptPath, useSystemNode, isRetry = false) {
    const command = useSystemNode ? "node" : process.execPath;
    const env = this.buildServiceEnvironment(definition, useSystemNode);
    const args = this.buildServiceArguments(definition, scriptPath);
    const child = spawn(command, args, {
      cwd: path.dirname(scriptPath),
      env,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"]
    });

    const entry = {
      id: definition.id,
      label: definition.label,
      port: definition.port,
      scriptPath,
      child,
      pid: child.pid || null,
      command,
      startedAt: Date.now(),
      stopping: false
    };

    if (child.pid) {
      this.owned.set(definition.id, entry);
      this.states.set(definition.id, {
        id: definition.id,
        status: "owned",
        port: definition.port,
        pid: child.pid
      });
      this.log("info", `Started ${definition.label} (pid ${child.pid}) on ${LOOPBACK}:${definition.port}.`);
    }

    this.pipeServiceOutput(entry, child.stdout, "info");
    this.pipeServiceOutput(entry, child.stderr, "warn");

    child.once("error", (error) => {
      if (!useSystemNode && !this.isPackaged && !isRetry && error?.code === "ENOENT") {
        this.log("warn", `${definition.label}: Electron Node launch failed; retrying with system node.`);
        this.spawnService(definition, scriptPath, true, true);
        return;
      }
      this.log("error", `${definition.label} spawn failed: ${error?.message || error}`);
      if (this.owned.get(definition.id) === entry) this.owned.delete(definition.id);
      this.states.set(definition.id, {
        id: definition.id,
        status: "failed",
        port: definition.port,
        pid: null,
        error: String(error?.message || error)
      });
    });

    child.once("exit", (code, signal) => {
      if (this.owned.get(definition.id) === entry) this.owned.delete(definition.id);
      const current = this.states.get(definition.id);
      if (!current || current.pid === entry.pid) {
        this.states.set(definition.id, {
          id: definition.id,
          status: entry.stopping ? "stopped" : "exited",
          port: definition.port,
          pid: null,
          code,
          signal
        });
      }
      this.log(
        entry.stopping ? "info" : "warn",
        `${definition.label} exited (code=${code ?? "null"}, signal=${signal || "none"}).`
      );
    });

    return entry;
  }

  buildServiceArguments(definition, scriptPath) {
    if (!definition.useWsLoader) return [scriptPath];
    const registerPath = this.isPackaged
      ? path.join(this.resourceRoot, "services", "_shell", "ws-loader-register.mjs")
      : path.join(__dirname, "ws-loader-register.mjs");
    if (!fs.existsSync(registerPath)) {
      this.log("warn", `ws loader entry not found: ${registerPath}`);
      return [scriptPath];
    }
    return ["--import", pathToFileURL(registerPath).href, scriptPath];
  }

  pipeServiceOutput(entry, stream, level) {
    if (!stream) return;
    let pending = "";
    stream.setEncoding("utf8");
    stream.on("data", (chunk) => {
      pending += chunk;
      const lines = pending.split(/\r?\n/);
      pending = lines.pop() || "";
      for (const line of lines) {
        if (line.trim()) this.log(level, `[${entry.id}] ${line}`);
      }
      if (pending.length > 16_384) {
        this.log(level, `[${entry.id}] ${pending.slice(0, 16_384)}`);
        pending = "";
      }
    });
    stream.on("end", () => {
      if (pending.trim()) this.log(level, `[${entry.id}] ${pending}`);
      pending = "";
    });
  }

  hasOwnedChildren() {
    for (const entry of this.owned.values()) {
      if (entry.child.exitCode === null) return true;
    }
    return false;
  }

  async stopAll({ graceMs = 3000 } = {}) {
    const entries = [...this.owned.values()];
    await Promise.all(entries.map((entry) => this.stopEntry(entry, graceMs)));
    this.owned.clear();
  }

  async stopEntry(entry, graceMs) {
    const child = entry.child;
    if (!child || child.exitCode !== null) return;
    entry.stopping = true;
    this.log("info", `Stopping ${entry.label} (pid ${entry.pid})...`);

    const exited = new Promise((resolve) => {
      child.once("exit", resolve);
    });

    try {
      child.kill("SIGTERM");
    } catch (error) {
      this.log("warn", `SIGTERM failed for ${entry.label}: ${error?.message || error}`);
    }

    const graceful = await Promise.race([
      exited.then(() => true),
      delay(graceMs).then(() => false)
    ]);
    if (graceful || child.exitCode !== null) return;

    this.log("warn", `${entry.label} did not stop within ${graceMs}ms; sending SIGKILL.`);
    try {
      child.kill("SIGKILL");
    } catch (error) {
      this.log("warn", `SIGKILL failed for ${entry.label}: ${error?.message || error}`);
    }
    await Promise.race([exited, delay(1500)]);
  }

  getStates() {
    return [...this.states.entries()].map(([id, state]) => ({
      id,
      ...state
    }));
  }
}

module.exports = {
  ServicesManager,
  SERVICE_DEFINITIONS,
  HUB_PORT,
  GEMINI_WS_PORT,
  GEMINI_HTTP_PORT,
  MUSE_GUARD_PORT,
  isPortListening,
  waitForHttpOk
};
