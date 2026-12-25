/**
 * Plugin & One-Click Deploy Hub.
 *
 * All actions are deliberately local and loopback-only. Nothing is published,
 * uploaded, or committed by this module.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const COSPAN_CACHE_MS = 30_000;
const PROBE_CACHE_MS = 2500;

const WINDOWS_USER_PATH_RE = /[A-Za-z]:\\Users\\[^\\\s"']+/g;
const MAC_USER_PATH_RE = /\/Users\/([A-Za-z0-9._-]+)(?=\/)/g;
// Placeholder account names used in docs/templates: never a real machine user.
const MAC_USER_PLACEHOLDERS = new Set([
  "shared",
  "user",
  "username",
  "yourname",
  "your_name",
  "example",
  "demo",
  "runner",
]);
// Files that legitimately contain the detection patterns themselves.
const PRIVACY_SCANNER_FILES = new Set([
  "scripts/scan-privacy.sh",
  "scripts/scan-privacy.ps1",
  "hub/lib/plugins.mjs",
]);
const LEGACY_PATH_RE = /D:\\AgentHub\b/gi;
const SECRET_ASSIGN_RE =
  /\b(api[_-]?key|access[_-]?token|refresh[_-]?token|secret|password)\b\s*[:=]\s*["'][^"']{12,}["']/gi;
const BEARER_RE = /Bearer\s+[A-Za-z0-9._~+/=-]{24,}/g;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readJsonFile(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

function packageVersion(dir) {
  return readJsonFile(path.join(dir, "package.json"))?.version ?? null;
}

function fileExists(filePath) {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function firstExisting(candidates) {
  for (const candidate of candidates) {
    if (candidate && fileExists(candidate)) return candidate;
  }
  return null;
}

function pathExists(target) {
  try {
    fs.statSync(target);
    return true;
  } catch {
    return false;
  }
}

/** Like firstExisting, but also accepts directories (e.g. macOS .app bundles). */
function firstExistingPath(candidates) {
  for (const candidate of candidates) {
    if (candidate && pathExists(candidate)) return candidate;
  }
  return null;
}

const IS_WIN32 = process.platform === "win32";
const IS_DARWIN = process.platform === "darwin";

/** PATH entries with surrounding quotes stripped, order preserved. */
function envPathDirs() {
  const dirs = [];
  for (const rawDir of String(process.env.PATH || "").split(path.delimiter)) {
    const dir = rawDir.replace(/^"|"$/g, "").trim();
    if (dir) dirs.push(dir);
  }
  return dirs;
}

/**
 * Extra CLI install locations that GUI-launched POSIX apps rarely inherit on
 * PATH: Homebrew (Apple Silicon + Intel) on macOS, and user-level bin dirs.
 */
function posixBinDirs() {
  const dirs = [];
  if (IS_DARWIN) {
    dirs.push(
      "/opt/homebrew/bin",
      "/usr/local/bin",
      path.join(os.homedir(), ".local", "bin"),
      path.join(os.homedir(), ".npm-global", "bin")
    );
  } else {
    dirs.push(
      path.join(os.homedir(), ".local", "bin"),
      path.join(os.homedir(), ".npm-global", "bin")
    );
  }
  return dirs;
}

function uniqueDirs(dirs) {
  const seen = new Set();
  const out = [];
  for (const dir of dirs) {
    if (!dir) continue;
    const key = IS_WIN32 ? dir.toLowerCase() : dir;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(dir);
  }
  return out;
}

function firstExecutableIn(dirs, names) {
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (fileExists(candidate)) return candidate;
    }
  }
  return null;
}

/**
 * Normalises `ps` output into lowercase name variants: the full command path,
 * its basename and, for macOS bundles, the `.app` name. That way a bundle
 * process such as `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`
 * is matched by "google chrome", "chrome.app" and the full path alike.
 */
function parsePosixProcesses(stdout) {
  const names = new Set();
  for (const raw of String(stdout || "").split(/\r?\n/)) {
    const line = raw.trim().toLowerCase();
    if (!line) continue;
    names.add(line);
    const base = line.split("/").pop();
    if (base) names.add(base);
    const bundle = /([^/]+)\.app(?:\/|$)/.exec(line);
    if (bundle?.[1]) {
      names.add(bundle[1]);
      names.add(`${bundle[1]}.app`);
    }
  }
  return names;
}

function detectProcessSet(names) {
  const list = [...names];
  return {
    happy: list.some(
      (name) =>
        name === "happy.exe" || name.startsWith("happy ") || name === "happy" || name === "happy.app"
    ),
    happyAgent: list.some(
      (name) =>
        name.includes("happy-agent") ||
        name.includes("happy_agent") ||
        name.includes("happy agent")
    ),
    muse4ai: list.some(
      (name) => name === "muse4ai.exe" || name.includes("muse4ai") || name === "muse4ai"
    ),
    museDesktop: list.some(
      (name) => name === "muse.root.exe" || name === "muse.root"
    ),
    geminiDesktop: list.some(
      (name) => name === "gemini.exe" || name === "gemini" || name === "gemini.app"
    ),
    chrome: list.some(
      (name) =>
        name === "chrome.exe" ||
        name === "chrome" ||
        name === "chrome.app" ||
        name === "chromium" ||
        name === "chromium.app" ||
        name === "google chrome" ||
        name === "google chrome.app"
    ),
  };
}

function macAppDisplaySuffix(base) {
  if (IS_WIN32) return `${base}.exe`;
  if (IS_DARWIN) return `${base}.app`;
  return base;
}

function readPlistVersion(plistPath) {
  try {
    const text = fs.readFileSync(plistPath, "utf8");
    const match =
      /<key>\s*CFBundleShortVersionString\s*<\/key>\s*<string>([^<]+)<\/string>/i.exec(text) ||
      /<key>\s*CFBundleVersion\s*<\/key>\s*<string>([^<]+)<\/string>/i.exec(text);
    return match ? match[1].trim() : null;
  } catch {
    return null;
  }
}

/**
 * Reads `package.json` out of an Electron `app.asar` archive.
 *
 * asar layout: [uint32 payload size][uint32 header length][header JSON][file data].
 * Only the small header is parsed; the package.json entry is then read by its
 * recorded offset from the data base (8 + header length). Every step is guarded
 * so a corrupt/absent archive simply yields null.
 */
function readAsarPackageVersion(asarPath) {
  let fd = null;
  try {
    const stat = fs.statSync(asarPath);
    if (!stat.isFile() || stat.size < 16) return null;
    fd = fs.openSync(asarPath, "r");
    const sizeBuf = Buffer.alloc(8);
    if (fs.readSync(fd, sizeBuf, 0, 8, 0) !== 8) return null;
    const headerSize = sizeBuf.readUInt32LE(4);
    if (!headerSize || headerSize > 32 * 1024 * 1024 || 8 + headerSize > stat.size) return null;
    const headerBuf = Buffer.alloc(headerSize);
    if (fs.readSync(fd, headerBuf, 0, headerSize, 8) !== headerSize) return null;
    const jsonLen = headerBuf.readUInt32LE(4);
    if (!jsonLen || jsonLen > headerSize) return null;
    const header = JSON.parse(headerBuf.subarray(8, 8 + jsonLen).toString("utf8"));
    const entry = header?.files?.["package.json"];
    if (!entry) return null;
    if (entry.unpacked) {
      const unpacked = readJsonFile(`${asarPath}.unpacked${path.sep}package.json`);
      return typeof unpacked?.version === "string" ? unpacked.version : null;
    }
    const offset = Number(entry.offset);
    const size = Number(entry.size);
    if (!Number.isFinite(offset) || !Number.isFinite(size) || size <= 0 || size > 1024 * 1024) {
      return null;
    }
    const start = 8 + headerSize + offset;
    if (start + size > stat.size) return null;
    const buf = Buffer.alloc(size);
    if (fs.readSync(fd, buf, 0, size, start) !== size) return null;
    const pkg = JSON.parse(buf.toString("utf8"));
    return typeof pkg?.version === "string" ? pkg.version : null;
  } catch {
    return null;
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

/** Best-effort version for a macOS `.app` bundle (plist → app.asar → package.json). */
function macBundleVersion(appPath) {
  if (!appPath) return null;
  const plist = readPlistVersion(path.join(appPath, "Contents", "Info.plist"));
  if (plist) return plist;
  const asar = readAsarPackageVersion(
    path.join(appPath, "Contents", "Resources", "app.asar")
  );
  if (asar) return asar;
  const inner = readJsonFile(
    path.join(appPath, "Contents", "Resources", "app", "package.json")
  );
  if (inner?.version) return inner.version;
  const topLevel = readJsonFile(path.join(appPath, "Contents", "Resources", "package.json"));
  return topLevel?.version ?? null;
}

export function locateCospan() {
  const envBin = process.env.COSPAN_BIN;
  if (envBin) {
    return {
      available: true,
      kind: envBin.endsWith(".mjs") ? "node" : "bin",
      command: envBin.endsWith(".mjs") ? process.execPath : envBin,
      args: envBin.endsWith(".mjs") ? [envBin] : [],
      display: envBin,
    };
  }

  const names =
    process.platform === "win32"
      ? ["cospan.cmd", "cospan.exe", "cospan"]
      : ["cospan"];
  let found = firstExecutableIn(envPathDirs(), names);
  if (!found && !IS_WIN32) {
    // GUI-launched macOS/Linux apps often miss Homebrew / user-level bin dirs.
    found = firstExecutableIn(uniqueDirs(posixBinDirs()), names);
  }
  if (found) {
    return {
      available: true,
      kind: "bin",
      command: found,
      args: [],
      display: found,
    };
  }

  const homeEntry = path.join(os.homedir(), ".cospan", "repo", "bin", "cospan.mjs");
  if (fileExists(homeEntry)) {
    return {
      available: true,
      kind: "node",
      command: process.execPath,
      args: [homeEntry],
      display: homeEntry,
    };
  }

  return { available: false, kind: null, command: null, args: [], display: null };
}

export function locateGemBridge() {
  const names =
    process.platform === "win32"
      ? ["gembridge.cmd", "gembridge.exe", "gembridge"]
      : ["gembridge"];
  const found = firstExecutableIn(envPathDirs(), names);
  if (found) {
    return { available: true, command: found };
  }
  if (process.platform === "win32") {
    const extra = [
      path.join(os.homedir(), ".local", "bin", "gembridge.exe"),
      process.env.APPDATA ? path.join(process.env.APPDATA, "npm", "gembridge.cmd") : null,
    ];
    for (const candidate of extra) {
      if (candidate && fileExists(candidate)) {
        return { available: true, command: candidate };
      }
    }
  } else {
    const fallback = firstExecutableIn(uniqueDirs(posixBinDirs()), ["gembridge"]);
    if (fallback) {
      return { available: true, command: fallback };
    }
  }
  return { available: false, command: null };
}

function loopbackSafeEnv() {
  const env = { ...process.env };
  for (const key of [
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "http_proxy",
    "https_proxy",
    "ALL_PROXY",
    "all_proxy",
  ]) {
    delete env[key];
  }
  env.NODE_USE_ENV_PROXY = "0";
  env.NO_PROXY = "127.0.0.1,localhost,::1";
  env.no_proxy = "127.0.0.1,localhost,::1";
  return env;
}

export async function probePort(port, host = "127.0.0.1", timeoutMs = 400) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(value);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

async function probeHttpJson(url, timeoutMs = 900, headers = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      headers: { Accept: "application/json", ...headers },
      signal: controller.signal,
    });
    const text = await response.text();
    const data = text.trim() ? JSON.parse(text) : null;
    return { ok: response.ok, status: response.status, data };
  } catch (err) {
    return { ok: false, status: 0, data: null, error: err?.message || String(err) };
  } finally {
    clearTimeout(timer);
  }
}

async function runFile(command, args, { cwd, timeoutMs = 20_000, env, shell = false } = {}) {
  try {
    const result = await execFileAsync(command, args, {
      cwd,
      timeout: timeoutMs,
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024,
      env: env ? { ...process.env, ...env } : process.env,
      shell,
    });
    return { ok: true, code: 0, stdout: result.stdout || "", stderr: result.stderr || "" };
  } catch (err) {
    return {
      ok: false,
      code: typeof err?.code === "number" ? err.code : 1,
      stdout: err?.stdout || "",
      stderr: err?.stderr || "",
      error: err?.message || String(err),
      timedOut: err?.killed === true,
    };
  }
}

function parseTasklist(stdout) {
  const names = new Set();
  for (const line of String(stdout || "").split(/\r?\n/)) {
    const match = /^"([^"]+)"/.exec(line.trim());
    if (match) names.add(match[1].toLowerCase());
  }
  return names;
}

function sanitizeMatch(kind, match) {
  if (kind === "Windows user path") return "<redacted Windows user path>";
  if (kind === "macOS user path") return "<redacted macOS user path>";
  if (kind === "Legacy AgentHub path") return "D:\\AgentHub";
  if (kind === "Bearer token") return "Bearer ***";
  return match.replace(/["'][^"']*["']/g, '"***"');
}

export class PluginService {
  constructor({ repoRoot, servicesRoot, extensionsRoot, hubPort, onLocalToolEngineUpgraded = null }) {
    this.repoRoot = repoRoot;
    this.servicesRoot = servicesRoot;
    this.extensionsRoot = extensionsRoot;
    this.hubPort = hubPort;
    // Optional callback invoked after `gemini-local-master-hub` is upgraded to
    // hot-restart the managed tool engine (provided by hub/server.mjs).
    this.onLocalToolEngineUpgraded =
      typeof onLocalToolEngineUpgraded === "function" ? onLocalToolEngineUpgraded : null;
    this.cospanInfo = locateCospan();
    this.cospanCache = null;
    this.portCache = new Map();
    this.processCache = null;
    this.updateCache = { value: null, at: 0 };
    this.upstreamCache = { value: null, at: 0 };
  }

  isGemBridgeInstalled() {
    return Boolean(locateGemBridge().available);
  }

  async cachedPort(port) {
    const cached = this.portCache.get(port);
    if (cached && Date.now() - cached.at < PROBE_CACHE_MS) return cached.value;
    const value = await probePort(port);
    this.portCache.set(port, { at: Date.now(), value });
    return value;
  }

  async runCospan(args, { cwd = this.repoRoot, timeoutMs = 25_000 } = {}) {
    if (!this.cospanInfo.available) {
      return { ok: false, error: "cospan not found", stdout: "", stderr: "" };
    }
    const shell =
      process.platform === "win32" && /\.(cmd|bat)$/i.test(this.cospanInfo.command);
    return runFile(
      this.cospanInfo.command,
      [...this.cospanInfo.args, ...args],
      { cwd, timeoutMs, shell }
    );
  }

  async getCospanStatus({ force = false } = {}) {
    if (!this.cospanInfo.available) {
      return {
        available: false,
        engines: { codex: false, claude: false, dsh: false, agy: false },
        version: null,
      };
    }
    if (!force && this.cospanCache && Date.now() - this.cospanCache.at < COSPAN_CACHE_MS) {
      return this.cospanCache.value;
    }
    if (this.cospanPending) return this.cospanPending;

    const task = (async () => {
      const result = await this.runCospan(["doctor", "--json"], { timeoutMs: 20_000 });
      let parsed = null;
      if (result.ok) {
        const text = String(result.stdout || "");
        const start = text.indexOf("{");
        const end = text.lastIndexOf("}");
        if (start !== -1 && end > start) {
          try {
            parsed = JSON.parse(text.slice(start, end + 1));
          } catch {
            parsed = null;
          }
        }
      }

      const engines = { codex: false, claude: false, dsh: false, agy: false };
      let version = null;
      if (parsed?.targets) {
        for (const id of Object.keys(engines)) {
          const target = parsed.targets[id];
          engines[id] = Boolean(target?.installed && target?.driverReady !== false);
        }
        version = parsed.targets.codex?.version || parsed.targets.claude?.version || parsed.targets.agy?.version || null;
      }

      const value = {
        available: true,
        engines,
        version,
        ...(result.ok ? {} : { error: result.error || result.stderr || "cospan doctor failed" }),
      };

      this.cospanCache = { at: Date.now(), value };
      return value;
    })();

    this.cospanPending = task;
    try {
      return await task;
    } finally {
      if (this.cospanPending === task) this.cospanPending = null;
    }
  }

  async getProcesses() {
    if (this.processCache && Date.now() - this.processCache.at < 10_000) {
      return this.processCache.value;
    }

    let names = new Set();
    if (process.platform === "win32") {
      const result = await runFile("tasklist.exe", ["/FO", "CSV", "/NH"], {
        timeoutMs: 8000,
      });
      names = parseTasklist(result.stdout);
    } else if (IS_DARWIN) {
      // macOS exposes full executable paths via `ps -ax -o comm=`, which lets us
      // match .app bundles (Happy.app, Google Chrome.app, …) as well as CLIs.
      let result = await runFile("ps", ["-ax", "-o", "comm="], { timeoutMs: 5000 });
      if (!result.ok || !String(result.stdout || "").trim()) {
        // Some hardened shells reject BSD-style flags; `-A` is the POSIX alias.
        result = await runFile("ps", ["-A", "-o", "comm="], { timeoutMs: 5000 });
      }
      names = parsePosixProcesses(result.stdout);
    } else {
      const result = await runFile("ps", ["-eo", "comm"], { timeoutMs: 5000 });
      for (const line of String(result.stdout || "").split(/\r?\n/)) {
        const name = line.trim().toLowerCase();
        if (name) names.add(name);
      }
    }

    const value = detectProcessSet(names);
    this.processCache = { at: Date.now(), value };
    return value;
  }

  installedAppPaths() {
    if (IS_DARWIN) {
      // App bundles are directories, so probe with pathExists rather than
      // requiring a file. System-wide installs win over per-user ones.
      const home = os.homedir();
      return {
        happy: firstExistingPath([
          path.join("/Applications", "Happy.app"),
          path.join(home, "Applications", "Happy.app"),
        ]),
        muse4ai: firstExistingPath([
          path.join("/Applications", "Muse4AI.app"),
          path.join(home, "Applications", "Muse4AI.app"),
        ]),
      };
    }
    const local = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    const programFiles = process.env.ProgramFiles || "C:\\Program Files";
    return {
      happy: firstExisting([
        path.join(local, "Programs", "happy-desktop", "Happy.exe"),
        path.join(local, "Programs", "Happy", "Happy.exe"),
        path.join(local, "Happy", "Happy.exe"),
        path.join(programFiles, "Happy", "Happy.exe"),
      ]),
      muse4ai: firstExisting([
        path.join(local, "Programs", "Muse4AI", "Muse4AI.exe"),
        path.join(local, "Muse4AI", "Muse4AI.exe"),
        path.join(programFiles, "Muse4AI", "Muse4AI.exe"),
      ]),
    };
  }

  pathsFor(id) {
    const service = (name) => path.join(this.servicesRoot, name);
    const patch = (name) => path.join(this.repoRoot, "patches", name);
    const apps = this.installedAppPaths();
    switch (id) {
      case "gemini-web-bridge":
        return { dir: service("gemini-web-bridge"), daemon: "bridge-daemon.mjs", port: 8086 };
      case "muse-quota-guard":
        return { dir: service("muse-quota-guard"), daemon: "guard-proxy.mjs", port: 47822 };
      case "mcp-stdio-proxy":
        return { dir: service("mcp-stdio-proxy") };
      case "gemini-extension":
        return { dir: path.join(this.extensionsRoot, "gemini-browser-mcp-enhanced") };
      case "cospan":
        return { dir: path.join(os.homedir(), ".cospan") };
      case "gembridge":
        return { dir: path.join(os.homedir(), ".gembridge") };
      case "happy-desktop":
        return { dir: apps.happy ? path.dirname(apps.happy) : null };
      case "muse4ai":
        return { dir: apps.muse4ai ? path.dirname(apps.muse4ai) : null };
      case "muse4ai-zh-cn":
        return { dir: patch("muse4ai-zh-cn") };
      case "happy-zh-cn":
        return { dir: patch("happy-zh-cn") };
      default:
        return { dir: null };
    }
  }

  async getCards() {
    const [
      bridgeUp,
      guardUp,
      gemBridgeUp,
      museUp,
      cospan,
      processList,
    ] = await Promise.all([
      this.cachedPort(8086),
      this.cachedPort(47822),
      probeHttpJson("http://127.0.0.1:8787/health", 900).then((r) => Boolean(r?.ok)),
      this.cachedPort(47821),
      this.getCospanStatus(),
      this.getProcesses(),
    ]);

    const bridgeHealth = bridgeUp
      ? await probeHttpJson("http://127.0.0.1:8086/health", 900)
      : null;
    const guardHealth = guardUp
      ? await probeHttpJson("http://127.0.0.1:47822/health", 1200)
      : null;
    const guardAccount =
      (Array.isArray(guardHealth?.data?.accounts)
        ? guardHealth.data.accounts.find((account) => account?.state === "ready") ||
          guardHealth.data.accounts[0]
        : null) || null;
    const guardUsed = Number.isFinite(guardHealth?.data?.usedPercent)
      ? guardHealth.data.usedPercent
      : Number.isFinite(guardAccount?.usedPercent)
        ? guardAccount.usedPercent
        : null;

    const bridgeDir = path.join(this.servicesRoot, "gemini-web-bridge");
    const guardDir = path.join(this.servicesRoot, "muse-quota-guard");
    const proxyDir = path.join(this.servicesRoot, "mcp-stdio-proxy");
    const extDir = path.join(this.extensionsRoot, "gemini-browser-mcp-enhanced");
    const apps = this.installedAppPaths();
    const musePatchScript = path.join(
      this.repoRoot,
      "patches",
      "muse4ai-zh-cn",
      "patch-zh-cn.py"
    );
    const happyPatchScript = path.join(
      this.repoRoot,
      "patches",
      "happy-zh-cn",
      "patch-happy-zh-cn.py"
    );
    const extManifest = readJsonFile(path.join(extDir, "manifest.json"));

    return [
      {
        id: "gemini-web-bridge",
        name: "Gemini Web 桥",
        category: "Core Bridge",
        description:
          "127.0.0.1:8085/8086 串行 FIFO 桥接 Gemini 网页端，5 秒冷却、零自动重试，并自动保存生成图片。",
        installed: fileExists(path.join(bridgeDir, "bridge-daemon.mjs")),
        running: Boolean(bridgeUp),
        statusText: bridgeUp
          ? bridgeHealth?.data?.extensionConnected
            ? "运行中 · Chrome 扩展已连接"
            : "运行中 · 等待 Chrome 扩展"
          : "未运行",
        version: packageVersion(bridgeDir),
        actions: [
          { id: "start", label: "启动" },
          { id: "stop", label: "停止" },
          { id: "restart", label: "重启" },
          { id: "autostart", label: "开机自启" },
          { id: "doctor", label: "体检" },
          { id: "install", label: "安装依赖" },
          { id: "open-folder", label: "打开目录" },
        ],
        docsUrl: "/api/plugins",
      },
      {
        id: "muse-quota-guard",
        name: "Muse 95% 额度守卫",
        category: "Safety Guard",
        description:
          "读取本地 muse.sqlite（只读），周额度达 95% 或 31B 永不过期额度被动用时立即硬熔断。",
        installed: fileExists(path.join(guardDir, "guard-proxy.mjs")),
        running: Boolean(guardUp),
        statusText: guardUp
          ? guardHealth?.data?.blocked
            ? "运行中 · 已触发熔断"
            : `运行中 · 周额度 ${guardUsed ?? "?"}%`
          : "未运行",
        version: packageVersion(guardDir) || "1.0.0",
        actions: [
          { id: "start", label: "启动" },
          { id: "stop", label: "停止" },
          { id: "restart", label: "重启" },
          { id: "autostart", label: "开机自启" },
          { id: "doctor", label: "体检" },
          { id: "open-folder", label: "打开目录" },
        ],
        docsUrl: "/api/plugins",
      },
      {
        id: "mcp-stdio-proxy",
        name: "MCP stdio 代理",
        category: "Core Bridge",
        description:
          "零依赖 stdio ↔ Streamable HTTP MCP 代理，支持动态密钥与工具白名单。",
        installed: fileExists(path.join(proxyDir, "proxy.mjs")),
        running: false,
        statusText: "按需启动 · 零外部依赖",
        version: "1.0.0",
        actions: [
          { id: "doctor", label: "体检" },
          { id: "privacy-scan", label: "隐私扫描" },
          { id: "open-folder", label: "打开目录" },
        ],
        docsUrl: "/api/plugins",
      },
      {
        id: "gemini-extension",
        name: "Gemini 增强扩展",
        category: "Browser",
        description:
          "兼容中文「发送」与英文「Send / Send message」按钮，抓取回复与生成图片。",
        installed: Boolean(extManifest),
        running: Boolean(bridgeHealth?.data?.extensionConnected),
        statusText: bridgeHealth?.data?.extensionConnected
          ? "扩展已连接"
          : "已安装 · 等待 Chrome 加载",
        version: extManifest?.version ?? null,
        actions: [
          { id: "install", label: "安装说明" },
          { id: "doctor", label: "体检" },
          { id: "open-folder", label: "打开目录" },
        ],
        docsUrl: "https://github.com/Walkoud/gemini-browser-mcp",
      },
      {
        id: "cospan",
        name: "cospan 跨引擎调度",
        category: "Orchestration",
        description:
          "点对点调度 codex / claude / dsh / agy，严格 @ 路由，不向无关引擎广播。",
        installed: cospan.available,
        running: cospan.available,
        statusText: cospan.available
          ? `就绪 · ${["agy", "claude", "codex", "dsh"].filter((id) => cospan.engines?.[id]).join(" / ") || "未检测到引擎"}`
          : "未安装",
        version: cospan.version,
        actions: [
          { id: "doctor", label: "体检" },
          { id: "install", label: "安装/升级" },
          { id: "open-folder", label: "打开目录" },
        ],
        docsUrl: "https://github.com/keli-wen/cospan",
      },
      {
        id: "gembridge",
        name: "GemBridge",
        category: "Cloud Bridge",
        description: "云端 AI 网页客户端到本地工作区的 127.0.0.1:8787 MCP 网关（可选组件）。",
        installed: Boolean(gemBridgeUp || locateGemBridge().available),
        running: Boolean(gemBridgeUp),
        statusText: gemBridgeUp
          ? "运行中 · 127.0.0.1:8787"
          : locateGemBridge().available
            ? "已安装 · 离线（可点启动）"
            : "未安装（可选组件）",
        version: null,
        actions: [
          { id: "doctor", label: "体检" },
          ...(locateGemBridge().available ? [{ id: "start", label: "启动" }] : []),
          { id: "open-folder", label: "打开目录" },
        ],
        docsUrl: "https://github.com/mingzi206-gh/GemBridge",
      },
      {
        id: "happy-desktop",
        name: "Happy 桌面端",
        category: "Desktop App",
        description: `原版 ${macAppDisplaySuffix("Happy")}，支持 happy.toml / mcp.toml 热配置与中文补丁。`,
        installed: Boolean(apps.happy || processList.happy),
        running: Boolean(processList.happy || processList.happyAgent),
        statusText: processList.happy || processList.happyAgent ? "运行中" : "未检测到运行实例",
        version: null,
        actions: [
          { id: "doctor", label: "体检" },
          ...(apps.happy ? [{ id: "start", label: "启动" }] : []),
          { id: "open-folder", label: "打开目录" },
        ],
        docsUrl: "https://github.com/slopus/happy",
      },
      {
        id: "muse4ai",
        name: "Muse4AI 桌面端",
        category: "Desktop App",
        description: `原版 ${macAppDisplaySuffix("Muse4AI")}，经 47822 额度守卫访问 47821 上游 MCP。`,
        installed: Boolean(apps.muse4ai || processList.muse4ai),
        running: Boolean(processList.muse4ai || museUp),
        statusText: processList.muse4ai || museUp ? "运行中" : "未检测到运行实例",
        version: null,
        actions: [
          { id: "doctor", label: "体检" },
          ...(apps.muse4ai ? [{ id: "start", label: "启动" }] : []),
          { id: "open-folder", label: "打开目录" },
        ],
        docsUrl: "https://github.com/andrew-babo/muse4ai",
      },
      {
        id: "muse4ai-zh-cn",
        name: "Muse4AI 简体中文补丁",
        category: "Localization",
        description: "可复现的 2,386 条简体中文词典补丁，支持一键重打与还原。",
        installed: fileExists(musePatchScript),
        running: false,
        statusText: fileExists(musePatchScript) ? "补丁可用" : "未找到补丁脚本",
        version: "1.0.0",
        actions: [
          { id: "apply-patch", label: "应用补丁" },
          { id: "restore-patch", label: "还原补丁" },
          { id: "open-folder", label: "打开目录" },
        ],
        docsUrl: "/api/plugins",
      },
      {
        id: "happy-zh-cn",
        name: "Happy 简体中文补丁",
        category: "Localization",
        description: "非侵入式 DOM 简体中文覆盖补丁，升级后仍可一键重打。",
        installed: fileExists(happyPatchScript),
        running: false,
        statusText: fileExists(happyPatchScript) ? "补丁可用" : "未找到补丁脚本",
        version: "1.0.0",
        actions: [
          { id: "apply-patch", label: "应用补丁" },
          { id: "restore-patch", label: "还原补丁" },
          { id: "open-folder", label: "打开目录" },
        ],
        docsUrl: "/api/plugins",
      },
      {
        id: "desktop-pet-bridge",
        name: "桌面宠物联动",
        category: "v0.2 Extension",
        description:
          "预留扩展槽：订阅 GET /api/events，按 commander / activeAgents 自动切换桌面宠物状态。",
        installed: false,
        running: false,
        statusText: "v0.2 预留 · SSE 已就绪",
        version: "0.2.0-preview",
        comingSoon: true,
        actions: [],
        docsUrl: "/api/events",
      },
      {
        id: "agent-hud-slot",
        name: "Agent HUD 嵌入式模块",
        category: "v0.2 Extension",
        description:
          "预留扩展槽：消费 /api/health 与 /api/events，在顶栏或抽屉展示额度、会话与限流遥测。",
        installed: false,
        running: false,
        statusText: "v0.2 预留 · 遥测接口已就绪",
        version: "0.2.0-preview",
        comingSoon: true,
        actions: [],
        docsUrl: "/api/events",
      },
    ];
  }

  async startService(id) {
    if (id === "gembridge") {
      const existing = await probeHttpJson("http://127.0.0.1:8787/health", 900);
      if (existing.ok) {
        return { ok: true, output: "GemBridge 已在 127.0.0.1:8787 运行", error: null };
      }
      const cli = locateGemBridge();
      if (!cli.available) {
        return { ok: false, output: "", error: "未检测到 gembridge 命令（可选组件）" };
      }
      try {
        const isWinCmd = process.platform === "win32" && /\.(cmd|bat)$/i.test(cli.command);
        const child = isWinCmd
          ? spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `"${cli.command}" restart`], {
              detached: true,
              windowsHide: true,
              stdio: "ignore",
              env: loopbackSafeEnv(),
            })
          : spawn(cli.command, ["restart"], {
              detached: true,
              windowsHide: true,
              stdio: "ignore",
              env: loopbackSafeEnv(),
            });
        child.unref();
      } catch (err) {
        return { ok: false, output: "", error: `无法启动 GemBridge: ${err?.message || err}` };
      }
      for (let i = 0; i < 24; i++) {
        await sleep(500);
        const probe = await probeHttpJson("http://127.0.0.1:8787/health", 900);
        if (probe.ok) {
          return { ok: true, output: "GemBridge 已启动并就绪（127.0.0.1:8787）", error: null };
        }
      }
      return {
        ok: false,
        output: "",
        error: "已触发 gembridge restart，但 127.0.0.1:8787 尚未就绪，请稍候重试",
      };
    }

    const paths = this.pathsFor(id);
    if (!paths.daemon || !paths.port) {
      return { ok: false, output: "", error: "该插件不支持直接启动" };
    }
    if (await probePort(paths.port)) {
      return { ok: true, output: `服务已在 127.0.0.1:${paths.port} 运行`, error: null };
    }
    const daemonPath = path.join(paths.dir, paths.daemon);
    if (!fileExists(daemonPath)) {
      return { ok: false, output: "", error: `找不到启动文件: ${daemonPath}` };
    }
    const child = spawn(process.execPath, [daemonPath], {
      cwd: paths.dir,
      detached: true,
      windowsHide: true,
      stdio: "ignore",
      env: loopbackSafeEnv(),
    });
    child.unref();
    await sleep(1300);
    const up = await probePort(paths.port);
    this.portCache.delete(paths.port);
    return {
      ok: up,
      output: `已启动 PID ${child.pid}，端口 127.0.0.1:${paths.port}`,
      error: up ? null : "进程已启动，但端口尚未就绪，请查看服务日志",
    };
  }

  async stopByPort(port) {
    if (process.platform !== "win32") {
      return this.stopByPortPosix(port);
    }
    const netstat = await runFile("netstat.exe", ["-ano", "-p", "tcp"], {
      timeoutMs: 10_000,
    });
    if (!netstat.ok) {
      return { ok: false, output: "", error: netstat.error || "netstat 执行失败" };
    }

    const pids = new Set();
    for (const line of String(netstat.stdout).split(/\r?\n/)) {
      const parts = line.trim().split(/\s+/);
      if (parts.length < 5) continue;
      if (parts[0].toUpperCase() !== "TCP") continue;
      if (!parts[1].endsWith(`:${port}`)) continue;
      if (parts[3].toUpperCase() !== "LISTENING") continue;
      if (/^\d+$/.test(parts[4])) pids.add(parts[4]);
    }

    if (pids.size === 0) {
      return { ok: true, output: `端口 ${port} 当前未监听`, error: null };
    }

    for (const pid of pids) {
      const task = await runFile(
        "tasklist.exe",
        ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"],
        { timeoutMs: 8000 }
      );
      const match = /^"([^"]+)"/.exec(String(task.stdout || "").trim());
      const image = match?.[1]?.toLowerCase() || "";
      if (!image.includes("node")) {
        return {
          ok: false,
          output: "",
          error: `端口 ${port} 由非 node 进程占用（${image || "unknown"}，PID ${pid}），已拒绝停止`,
        };
      }
      const killed = await runFile("taskkill.exe", ["/PID", pid, "/T", "/F"], {
        timeoutMs: 8000,
      });
      if (!killed.ok) {
        return { ok: false, output: killed.stdout, error: killed.error || "taskkill 失败" };
      }
    }
    await sleep(350);
    return { ok: true, output: `已停止端口 ${port} 上的 node 进程`, error: null };
  }

  /**
   * POSIX (macOS/Linux) counterpart of the netstat/taskkill flow: lsof finds the
   * listening PID, `ps -p … -o comm=` must confirm it is node before any signal
   * is sent, so unrelated services are never killed.
   */
  async stopByPortPosix(port) {
    const lsof = await runFile(
      "lsof",
      ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"],
      { timeoutMs: 10_000 }
    );
    const pids = new Set(
      String(lsof.stdout || "")
        .split(/\s+/)
        .map((token) => token.trim())
        .filter((token) => /^\d+$/.test(token))
    );
    if (pids.size === 0) {
      if (!lsof.ok && /ENOENT|not found|no such file/i.test(`${lsof.error || ""} ${lsof.stderr || ""}`)) {
        return { ok: false, output: "", error: "未找到 lsof 命令，无法定位监听进程" };
      }
      // lsof exits non-zero when nothing matches the filter.
      return { ok: true, output: `端口 ${port} 当前未监听`, error: null };
    }

    for (const pid of pids) {
      const probe = await runFile("ps", ["-p", pid, "-o", "comm="], { timeoutMs: 5000 });
      const command = String(probe.stdout || "").trim();
      const image = command.split("/").pop().toLowerCase();
      if (!/^node(?:js)?(?:\.exe)?$/.test(image)) {
        return {
          ok: false,
          output: "",
          error: `端口 ${port} 由非 node 进程占用（${image || "unknown"}，PID ${pid}），已拒绝停止`,
        };
      }
    }

    for (const pid of pids) {
      const term = await runFile("kill", ["-TERM", pid], { timeoutMs: 5000 });
      if (!term.ok) {
        return { ok: false, output: term.stdout || "", error: term.error || `kill -TERM ${pid} 失败` };
      }
    }
    await sleep(600);
    for (const pid of pids) {
      const alive = await runFile("ps", ["-p", pid, "-o", "pid="], { timeoutMs: 5000 });
      if (!alive.ok || !String(alive.stdout || "").trim()) continue;
      const force = await runFile("kill", ["-KILL", pid], { timeoutMs: 5000 });
      if (!force.ok) {
        return { ok: false, output: force.stdout || "", error: force.error || `kill -KILL ${pid} 失败` };
      }
    }
    await sleep(350);
    return { ok: true, output: `已停止端口 ${port} 上的 node 进程`, error: null };
  }

  async autostart(id) {
    const paths = this.pathsFor(id);
    const taskName =
      id === "gemini-web-bridge" ? "AgentHub-GeminiWeb-Bridge" : "AgentHub-Muse-Quota-Guard";
    if (IS_DARWIN) {
      // register-autostart.sh installs ~/Library/LaunchAgents/<label>.plist;
      // the LaunchAgent label is passed as the first positional argument.
      const shellScript = path.join(paths.dir, "register-autostart.sh");
      if (!fileExists(shellScript)) {
        return { ok: false, output: "", error: "找不到 register-autostart.sh" };
      }
      const result = await runFile("/bin/bash", [shellScript, taskName], {
        cwd: paths.dir,
        timeoutMs: 30_000,
      });
      return {
        ok: result.ok,
        output: `${result.stdout || ""}${result.stderr || ""}`.trim(),
        error: result.ok ? null : result.error || "注册 LaunchAgent 失败",
      };
    }
    if (!IS_WIN32) {
      return { ok: false, output: "", error: "开机自启注册目前仅支持 Windows 与 macOS" };
    }
    const script = path.join(paths.dir, "register-autostart.ps1");
    if (!fileExists(script)) {
      return { ok: false, output: "", error: "找不到 register-autostart.ps1" };
    }
    const result = await runFile(
      "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script, "-TaskName", taskName],
      { cwd: paths.dir, timeoutMs: 30_000 }
    );
    return {
      ok: result.ok,
      output: `${result.stdout || ""}${result.stderr || ""}`.trim(),
      error: result.ok ? null : result.error || "注册计划任务失败",
    };
  }

  async openFolder(id) {
    const paths = this.pathsFor(id);
    let target = paths.dir;
    if (!target) {
      if (id === "happy-desktop" || id === "muse4ai") target = os.homedir();
      else return { ok: false, output: "", error: "未找到该插件的目录" };
    }
    if (!fs.existsSync(target)) {
      return { ok: false, output: "", error: `目录不存在: ${target}` };
    }
    const command =
      process.platform === "win32" ? "explorer.exe" : process.platform === "darwin" ? "open" : "xdg-open";
    try {
      const child = spawn(command, [target], {
        detached: true,
        windowsHide: true,
        stdio: "ignore",
      });
      child.unref();
      return { ok: true, output: `已打开 ${target}`, error: null };
    } catch (err) {
      return { ok: false, output: "", error: err?.message || String(err) };
    }
  }

  async install(id) {
    if (id === "gemini-web-bridge") {
      const dir = path.join(this.servicesRoot, "gemini-web-bridge");
      const npm = process.platform === "win32" ? "npm.cmd" : "npm";
      const result = await runFile(npm, ["install", "--no-audit", "--no-fund"], {
        cwd: dir,
        timeoutMs: 180_000,
        shell: process.platform === "win32",
      });
      return {
        ok: result.ok,
        output: `${result.stdout || ""}${result.stderr || ""}`.trim(),
        error: result.ok ? null : result.error || "npm install 失败",
      };
    }
    if (id === "muse-quota-guard" || id === "mcp-stdio-proxy") {
      return {
        ok: true,
        output: "该服务零外部依赖，无需 npm install。",
        error: null,
      };
    }
    if (id === "gemini-extension") {
      return {
        ok: true,
        output:
          "打开 chrome://extensions → 开启开发者模式 → 加载已解压的扩展程序 → " +
          path.join(this.extensionsRoot, "gemini-browser-mcp-enhanced"),
        error: null,
      };
    }
    if (id === "cospan") {
      const result = await this.runCospan(["install", "--json"], { timeoutMs: 120_000 });
      return {
        ok: result.ok,
        output: `${result.stdout || ""}${result.stderr || ""}`.trim(),
        error: result.ok ? null : result.error || "cospan install 失败",
      };
    }
    return {
      ok: false,
      output: "",
      error: "该插件由上游发行版安装；请使用「打开目录」或查看文档链接",
    };
  }

  async doctor(id) {
    if (id === "gemini-web-bridge") {
      const health = await probeHttpJson("http://127.0.0.1:8086/health", 1200);
      return health.ok
        ? { ok: true, output: JSON.stringify(health.data, null, 2), error: null }
        : { ok: false, output: "", error: health.error || "Gemini 桥不可达" };
    }
    if (id === "muse-quota-guard") {
      const health = await probeHttpJson("http://127.0.0.1:47822/health", 2000);
      return health.ok
        ? { ok: true, output: JSON.stringify(health.data, null, 2), error: null }
        : { ok: false, output: "", error: health.error || "Muse 额度守卫不可达" };
    }
    if (id === "mcp-stdio-proxy") {
      const entry = path.join(this.servicesRoot, "mcp-stdio-proxy", "proxy.mjs");
      return fileExists(entry)
        ? { ok: true, output: `stdio 代理就绪: ${entry}`, error: null }
        : { ok: false, output: "", error: "proxy.mjs 不存在" };
    }
    if (id === "gemini-extension") {
      const dir = path.join(this.extensionsRoot, "gemini-browser-mcp-enhanced");
      const manifest = readJsonFile(path.join(dir, "manifest.json"));
      const missing = ["manifest.json", "background.js", "content.js", "popup.html", "popup.js"]
        .filter((name) => !fileExists(path.join(dir, name)));
      if (!manifest) return { ok: false, output: "", error: "manifest.json 无效或缺失" };
      return {
        ok: missing.length === 0,
        output: `扩展 v${manifest.version}；文件缺失: ${missing.join(", ") || "无"}`,
        error: missing.length === 0 ? null : "扩展文件不完整",
      };
    }
    if (id === "cospan") {
      const status = await this.getCospanStatus({ force: true });
      const result = await this.runCospan(["doctor"], { timeoutMs: 20_000 });
      return {
        ok: Boolean(status.available && result.ok),
        output: `${result.stdout || ""}${result.stderr || ""}`.trim(),
        error: result.ok ? null : result.error || "cospan doctor 失败",
      };
    }
    if (id === "gembridge") {
      const health = await probeHttpJson("http://127.0.0.1:8787/health", 1200);
      return health.ok
        ? { ok: true, output: "GemBridge 127.0.0.1:8787 在线", error: null }
        : { ok: false, output: "", error: "GemBridge 127.0.0.1:8787 不可达" };
    }
    if (id === "happy-desktop") {
      const processes = await this.getProcesses();
      const app = this.installedAppPaths().happy;
      return {
        ok: Boolean(processes.happy || processes.happyAgent || app),
        output: `进程: ${processes.happy ? "Happy" : "-"} / ${processes.happyAgent ? "Happy Agent" : "-"}\n应用: ${app || "未检测到"}`,
        error: processes.happy || processes.happyAgent || app ? null : "未检测到 Happy",
      };
    }
    if (id === "muse4ai") {
      const processes = await this.getProcesses();
      const app = this.installedAppPaths().muse4ai;
      return {
        ok: Boolean(processes.muse4ai || app),
        output: `进程: ${processes.muse4ai ? "Muse4AI" : "-"}\n应用: ${app || "未检测到"}\n上游 47821: ${(await probePort(47821)) ? "在线" : "离线"}`,
        error: processes.muse4ai || app ? null : "未检测到 Muse4AI",
      };
    }
    if (id === "muse4ai-zh-cn") {
      const script = path.join(this.repoRoot, "patches", "muse4ai-zh-cn", "patch-zh-cn.py");
      return fileExists(script)
        ? { ok: true, output: `补丁脚本就绪: ${script}`, error: null }
        : { ok: false, output: "", error: "未找到 patch-zh-cn.py" };
    }
    if (id === "happy-zh-cn") {
      const script = path.join(this.repoRoot, "patches", "happy-zh-cn", "patch-happy-zh-cn.py");
      return fileExists(script)
        ? { ok: true, output: `补丁脚本就绪: ${script}`, error: null }
        : { ok: false, output: "", error: "未找到 patch-happy-zh-cn.py" };
    }
    return { ok: false, output: "", error: "该插件暂不支持体检" };
  }

  async applyPatch(id, restore = false) {
    const mapping = {
      "muse4ai-zh-cn": {
        script: path.join(this.repoRoot, "patches", "muse4ai-zh-cn", "patch-zh-cn.py"),
      },
      "happy-zh-cn": {
        script: path.join(this.repoRoot, "patches", "happy-zh-cn", "patch-happy-zh-cn.py"),
      },
    };
    const entry = mapping[id];
    if (!entry) return { ok: false, output: "", error: "该插件没有补丁脚本" };
    if (!fileExists(entry.script)) {
      return { ok: false, output: "", error: `补丁脚本不存在: ${entry.script}` };
    }
    const python = process.platform === "win32" ? "python.exe" : "python3";
    const result = await runFile(
      python,
      [entry.script, ...(restore ? ["--restore"] : [])],
      { cwd: this.repoRoot, timeoutMs: 120_000 }
    );
    return {
      ok: result.ok,
      output: `${result.stdout || ""}${result.stderr || ""}`.trim(),
      error: result.ok ? null : result.error || "补丁执行失败",
    };
  }

  async privacyScan() {
    const skipDirs = new Set([
      ".git",
      "node_modules",
      "pictures",
      "profiles",
      "bin",
      "obj",
      "packages",
      "dist",
      "coverage",
      "data",
    ]);
    // Repo-relative build output (macOS/Electron shell) that is never source.
    const skipRelDirs = [
      "shell-electron/dist",
      "shell-electron/out",
      "shell-electron/release",
      "shell-electron/.cache",
      "shell-electron/embedded",
    ];
    const skipExt = new Set([
      ".png",
      ".ico",
      ".jpg",
      ".jpeg",
      ".webp",
      ".gif",
      ".exe",
      ".dll",
      ".zip",
      ".msi",
      ".dmg",
      ".asar",
      ".sqlite",
      ".woff",
      ".woff2",
      ".ttf",
      ".otf",
    ]);
    const rules = [
      { kind: "Windows user path", re: WINDOWS_USER_PATH_RE, accept: () => true },
      { kind: "Legacy AgentHub path", re: LEGACY_PATH_RE, accept: () => true },
      { kind: "Secret-like assignment", re: SECRET_ASSIGN_RE, accept: () => true },
      { kind: "Bearer token", re: BEARER_RE, accept: () => true },
      {
        kind: "macOS user path",
        re: MAC_USER_PATH_RE,
        accept: (match, relPath) => {
          // The scanners themselves and this module must carry the pattern.
          if (PRIVACY_SCANNER_FILES.has(relPath)) return false;
          const account = String(match[1] || "").toLowerCase();
          return Boolean(account) && !MAC_USER_PLACEHOLDERS.has(account);
        },
      },
    ];
    const findings = [];
    let scanned = 0;

    const walk = (dir) => {
      if (findings.length >= 100) return;
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (findings.length >= 100) return;
        if (entry.name === ".git" || entry.name === "node_modules") continue;
        const full = path.join(dir, entry.name);
        const relPath = path.relative(this.repoRoot, full).split(path.sep).join("/");
        const relKey = relPath.toLowerCase();
        if (entry.isDirectory()) {
          if (skipDirs.has(entry.name)) continue;
          if (skipRelDirs.some((prefix) => relKey === prefix || relKey.startsWith(`${prefix}/`))) {
            continue;
          }
          walk(full);
          continue;
        }
        if (!entry.isFile()) continue;
        const ext = path.extname(entry.name).toLowerCase();
        if (skipExt.has(ext)) continue;
        if (/\.(bak|bak-.*|log|orig)$/i.test(entry.name)) {
          findings.push({
            file: relPath,
            line: 0,
            kind: "Forbidden backup/log file",
            sample: entry.name,
          });
          continue;
        }
        let stat;
        try {
          stat = fs.statSync(full);
        } catch {
          continue;
        }
        if (stat.size > 1024 * 1024) continue;
        let text;
        try {
          text = fs.readFileSync(full, "utf8");
        } catch {
          continue;
        }
        scanned += 1;
        const lines = text.split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i];
          for (const rule of rules) {
            rule.re.lastIndex = 0;
            let match;
            // Keep scanning the same line so a placeholder match does not mask
            // a real path later on it.
            while ((match = rule.re.exec(line)) !== null) {
              if (rule.accept(match, relKey)) {
                findings.push({
                  file: relPath,
                  line: i + 1,
                  kind: rule.kind,
                  sample: sanitizeMatch(rule.kind, match[0]),
                });
                break;
              }
              if (match[0] === "") rule.re.lastIndex += 1;
            }
            if (findings.length >= 100) break;
          }
          if (findings.length >= 100) break;
        }
      }
    };

    walk(this.repoRoot);
    const output = findings.length
      ? `扫描 ${scanned} 个文本文件，发现 ${findings.length} 处需复核：\n` +
        findings
          .map((f) => `${f.file}${f.line ? `:${f.line}` : ""} [${f.kind}] ${f.sample}`)
          .join("\n")
      : `扫描 ${scanned} 个文本文件，未发现个人路径、密钥或 .bak/.log 文件。`;
    return { ok: findings.length === 0, output, error: null };
  }

  async repairAll() {
    const actions = [];
    let repairedCount = 0;

    // 1. Gemini Web Bridge (8085/8086)
    let bridgeOnline = await probePort(8086);
    if (!bridgeOnline) {
      const started = await this.startService("gemini-web-bridge");
      bridgeOnline = started.ok;
      if (started.ok) repairedCount += 1;
      actions.push({
        id: "gemini-web-bridge",
        name: "Gemini Web 桥",
        status: started.ok ? "repaired" : "error",
        detail: started.ok ? started.output : started.error || "启动失败",
      });
    }
    if (bridgeOnline) {
      const probe = await probeHttpJson("http://127.0.0.1:8086/health", 1200);
      if (probe.ok && probe.data?.extensionConnected) {
        actions.push({
          id: "gemini-extension",
          name: "Gemini 浏览器扩展",
          status: "ok",
          detail: "Chrome 扩展已正常握手在线",
        });
      } else {
        actions.push({
          id: "gemini-extension",
          name: "Gemini 浏览器扩展",
          status: "warn",
          detail:
            "本地桥已在线，等待 Chrome 扩展连接：请在 Chrome 打开 chrome://extensions 点击「重新加载」刷新 Gemini 增强扩展，并保持 gemini.google.com 打开",
        });
      }
    }

    // 2. Muse 95% Quota Guard (47822)
    let guardOnline = await probePort(47822);
    if (!guardOnline) {
      const started = await this.startService("muse-quota-guard");
      guardOnline = started.ok;
      if (started.ok) repairedCount += 1;
      actions.push({
        id: "muse-quota-guard",
        name: "Muse 95% 额度守卫",
        status: started.ok ? "repaired" : "error",
        detail: started.ok ? started.output : started.error || "启动失败",
      });
    } else {
      const probe = await probeHttpJson("http://127.0.0.1:47822/health", 1500);
      const acct = Array.isArray(probe.data?.accounts)
        ? probe.data.accounts.find((a) => a?.state === "ready") || probe.data.accounts[0]
        : null;
      const rem = probe.data?.remainingPercent ?? acct?.remainingPercent;
      actions.push({
        id: "muse-quota-guard",
        name: "Muse 95% 额度守卫",
        status: probe.data?.blocked ? "warn" : "ok",
        detail: probe.data?.blocked
          ? "已触发 95% 安全熔断，自动保护永不过期付费额度"
          : `运行正常（本周剩余免费额度 ${rem ?? "?"}%）`,
      });
    }

    // 3. GemBridge (8787, optional)
    const gbProbe = await probeHttpJson("http://127.0.0.1:8787/health", 900);
    if (gbProbe.ok) {
      actions.push({
        id: "gembridge",
        name: "GemBridge 网关",
        status: "ok",
        detail: "127.0.0.1:8787 已在线",
      });
    } else if (locateGemBridge().available) {
      const started = await this.startService("gembridge");
      if (started.ok) repairedCount += 1;
      actions.push({
        id: "gembridge",
        name: "GemBridge 网关",
        status: started.ok ? "repaired" : "warn",
        detail: started.ok ? started.output : started.error || "自动重启超时",
      });
    } else {
      actions.push({
        id: "gembridge",
        name: "GemBridge 网关",
        status: "info",
        detail: "未安装（可选组件，不影响总指挥室日常使用）",
      });
    }

    // 4. Refresh cospan status
    const cospan = await this.getCospanStatus({ force: true });
    const readyEngines = ["agy", "claude", "codex", "dsh"].filter((k) => cospan.engines?.[k]);
    actions.push({
      id: "cospan",
      name: "cospan 跨引擎调度",
      status: cospan.available && readyEngines.length > 0 ? "ok" : "warn",
      detail: cospan.available
        ? `可用引擎：${readyEngines.join(" / ") || "暂未检测到"}`
        : "未检测到 cospan，可在「插件与部署库」查看安装指引",
    });

    this.portCache.clear();
    const hasError = actions.some((a) => a.status === "error");
    const warningsCount = actions.filter((a) => a.status === "warn").length;
    const summary =
      repairedCount > 0
        ? `已自动修复 ${repairedCount} 项离线服务${warningsCount > 0 ? `，另有 ${warningsCount} 项需手动确认` : "，核心服务全部就绪"}`
        : warningsCount > 0
          ? `后台服务均已运行，有 ${warningsCount} 项需按提示操作`
          : "全部核心后台服务均健康在线";

    return { ok: !hasError, repairedCount, warningsCount, actions, summary };
  }

  async checkUpdate({ force = false } = {}) {
    if (!force && this.updateCache.value && Date.now() - this.updateCache.at < 300_000) {
      return this.updateCache.value;
    }

    const version = packageVersion(this.repoRoot) || "0.1.0";
    const repoUrl = "https://github.com/KoreYoshiMiao/gods-workhorse-office";
    const checkedAt = new Date().toISOString();

    if (!fs.existsSync(path.join(this.repoRoot, ".git"))) {
      const result = {
        ok: true,
        supported: false,
        version,
        hasUpdate: false,
        behindCount: 0,
        repoUrl,
        checkedAt,
        reason: "当前目录不是 Git 克隆仓库，无法自动拉取更新；请前往 GitHub 下载最新版。",
      };
      this.updateCache = { value: result, at: Date.now() };
      return result;
    }

    const [branchRes, localHashRes, statusRes] = await Promise.all([
      runFile("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: this.repoRoot, timeoutMs: 8000 }),
      runFile("git", ["rev-parse", "--short", "HEAD"], { cwd: this.repoRoot, timeoutMs: 8000 }),
      runFile("git", ["status", "--porcelain"], { cwd: this.repoRoot, timeoutMs: 8000 }),
    ]);
    const branch = branchRes.ok ? branchRes.stdout.trim() : "main";
    const localHash = localHashRes.ok ? localHashRes.stdout.trim() : "";
    const dirty = statusRes.ok ? statusRes.stdout.trim().length > 0 : false;

    const fetchRes = await runFile("git", ["fetch", "--quiet", "origin"], {
      cwd: this.repoRoot,
      timeoutMs: 15_000,
    });
    if (!fetchRes.ok) {
      const result = {
        ok: false,
        supported: true,
        version,
        branch,
        localHash,
        remoteHash: null,
        behindCount: 0,
        aheadCount: 0,
        dirty,
        hasUpdate: false,
        latestSubject: null,
        repoUrl,
        checkedAt,
        error: "暂无法连接 GitHub 检查更新（请确认网络或代理畅通）",
      };
      this.updateCache = { value: result, at: Date.now() };
      return result;
    }

    let upstream = `origin/${branch}`;
    const upCheck = await runFile("git", ["rev-parse", "--abbrev-ref", "@{u}"], {
      cwd: this.repoRoot,
      timeoutMs: 6000,
    });
    if (upCheck.ok && upCheck.stdout.trim()) {
      upstream = upCheck.stdout.trim();
    }

    const [remoteHashRes, countRes, subjectRes] = await Promise.all([
      runFile("git", ["rev-parse", "--short", upstream], { cwd: this.repoRoot, timeoutMs: 6000 }),
      runFile("git", ["rev-list", "--left-right", "--count", `HEAD...${upstream}`], {
        cwd: this.repoRoot,
        timeoutMs: 6000,
      }),
      runFile("git", ["log", "-1", "--pretty=%s", upstream], {
        cwd: this.repoRoot,
        timeoutMs: 6000,
      }),
    ]);

    const parts = (countRes.ok ? countRes.stdout.trim() : "0 0").split(/\s+/);
    const aheadCount = Number.parseInt(parts[0], 10) || 0;
    const behindCount = Number.parseInt(parts[1], 10) || 0;

    const result = {
      ok: true,
      supported: true,
      version,
      branch,
      upstream,
      localHash,
      remoteHash: remoteHashRes.ok ? remoteHashRes.stdout.trim() : null,
      behindCount,
      aheadCount,
      dirty,
      hasUpdate: behindCount > 0,
      latestSubject: subjectRes.ok ? subjectRes.stdout.trim() : null,
      repoUrl,
      checkedAt,
      error: null,
    };
    this.updateCache = { value: result, at: Date.now() };
    return result;
  }

  async applyUpdate() {
    if (!fs.existsSync(path.join(this.repoRoot, ".git"))) {
      return {
        ok: false,
        updated: false,
        error: "当前目录不是 Git 仓库，无法一键拉取更新。",
      };
    }

    const statusRes = await runFile("git", ["status", "--porcelain"], {
      cwd: this.repoRoot,
      timeoutMs: 8000,
    });
    if (statusRes.ok && statusRes.stdout.trim().length > 0) {
      return {
        ok: false,
        updated: false,
        dirty: true,
        error:
          "检测到本地存在未提交修改，为保护你的文件已阻止自动拉取。请先 git stash 或提交后再点更新。",
      };
    }

    const beforeRes = await runFile("git", ["rev-parse", "--short", "HEAD"], {
      cwd: this.repoRoot,
      timeoutMs: 6000,
    });
    const fromHash = beforeRes.ok ? beforeRes.stdout.trim() : "";

    const pullRes = await runFile("git", ["pull", "--ff-only"], {
      cwd: this.repoRoot,
      timeoutMs: 30_000,
    });
    this.updateCache = { value: null, at: 0 };

    if (!pullRes.ok) {
      return {
        ok: false,
        updated: false,
        fromHash,
        error: (pullRes.stderr || pullRes.error || "git pull --ff-only 失败").trim(),
      };
    }

    const afterRes = await runFile("git", ["rev-parse", "--short", "HEAD"], {
      cwd: this.repoRoot,
      timeoutMs: 6000,
    });
    const toHash = afterRes.ok ? afterRes.stdout.trim() : fromHash;
    const updated = Boolean(fromHash && toHash && fromHash !== toHash);

    let changedFiles = [];
    if (updated) {
      const diffRes = await runFile("git", ["diff", "--name-only", `${fromHash}..${toHash}`], {
        cwd: this.repoRoot,
        timeoutMs: 8000,
      });
      if (diffRes.ok) {
        changedFiles = diffRes.stdout
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean);
      }
    }

    const shellRebuildRecommended = changedFiles.some((f) => f.startsWith("shell-win/"));
    const restartRecommended = changedFiles.some(
      (f) => f.startsWith("hub/") || f.startsWith("services/") || f.startsWith("scripts/")
    );

    return {
      ok: true,
      updated,
      fromHash,
      toHash,
      changedFiles,
      shellRebuildRecommended,
      restartRecommended,
      output:
        (pullRes.stdout || "").trim() ||
        (updated ? `已更新 ${fromHash} → ${toHash}` : "已是最新版本"),
      error: null,
    };
  }

  async detectLocalPluginVersions() {
    const versions = {};
    // 1. GemBridge CLI version
    const gbCli = locateGemBridge();
    if (gbCli.available) {
      const res = await runFile(gbCli.command, ["--version"], {
        timeoutMs: 6000,
        shell: process.platform === "win32" && /\.(cmd|bat)$/i.test(gbCli.command),
      });
      const m = /(\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.]+)?)/.exec(`${res.stdout || ""} ${res.stderr || ""}`);
      if (m) versions.gembridge = m[1];
    }
    // 2. cospan version
    const cospan = await this.getCospanStatus();
    if (cospan?.version) {
      const m = /(\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.]+)?)/.exec(String(cospan.version));
      versions.cospan = m ? m[1] : String(cospan.version);
    }
    // 3. Muse4AI version from app-* folder name
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    try {
      const museRoot = path.join(localAppData, "Programs", "Muse4AI");
      const appDirs = fs
        .readdirSync(museRoot)
        .filter((d) => /^app-\d/.test(d))
        .sort()
        .reverse();
      if (appDirs[0]) versions.muse4ai = appDirs[0].replace(/^app-/, "");
    } catch {
      // ignore
    }
    // 4. Happy desktop version from package.json / app-* folder if present
    try {
      const happyRoot = path.join(localAppData, "Programs", "happy-desktop");
      const pkg = readJsonFile(path.join(happyRoot, "resources", "app", "package.json"));
      if (pkg?.version) versions["happy-desktop"] = pkg.version;
    } catch {
      // ignore
    }
    // 5. Gemini extension manifest version
    const extManifest = readJsonFile(
      path.join(this.extensionsRoot, "gemini-browser-mcp-enhanced", "manifest.json")
    );
    if (extManifest?.version) versions["gemini-extension"] = extManifest.version;
    // 6. Managed local tool engine (gemini-local-master-hub) version
    try {
      const enginePkg = readJsonFile(
        this.localToolEnginePackagePath()
      );
      if (enginePkg?.version) versions["gemini-local-master-hub"] = enginePkg.version;
    } catch {
      // ignore
    }
    return versions;
  }

  /** Path to the installed gemini-local-master-hub package.json. */
  localToolEnginePackagePath() {
    return path.join(
      this.repoRoot,
      "services",
      "local-tool-engine",
      "node_modules",
      "gemini-local-master-hub",
      "package.json"
    );
  }

  /** Path to the managed tool engine's MCP entry (server.mjs). */
  localToolEngineEntryPath() {
    return path.join(
      this.repoRoot,
      "services",
      "local-tool-engine",
      "node_modules",
      "gemini-local-master-hub",
      "server.mjs"
    );
  }

  /**
   * Lightweight stdio smoke check of the managed tool engine:
   * spawn `node <entry> --stdio`, send `initialize` + `tools/list`, verify a
   * valid JSON-RPC response with tools. Never throws; returns { ok, toolCount, error }.
   */
  async smokeCheckLocalToolEngine({ timeoutMs = 20_000 } = {}) {
    const entry = this.localToolEngineEntryPath();
    if (!fileExists(entry)) {
      return { ok: false, toolCount: 0, error: "entry not found: services/local-tool-engine/node_modules/gemini-local-master-hub/server.mjs" };
    }
    return await new Promise((resolve) => {
      let child;
      try {
        child = spawn(process.execPath, [entry, "--stdio"], {
          cwd: path.dirname(path.dirname(entry)),
          stdio: ["pipe", "pipe", "pipe"],
          windowsHide: true,
          env: { ...process.env, GEMINI_HUB_DATA_DIR: path.join(os.homedir(), ".agenthub-mesh", "tool-engine-data") },
        });
      } catch (err) {
        resolve({ ok: false, toolCount: 0, error: err?.message || String(err) });
        return;
      }
      let settled = false;
      let buffer = "";
      let toolCount = 0;
      let stderrTail = "";
      const finish = (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { child.stdin?.end?.(); } catch { /* ignore */ }
        try { child.kill(); } catch { /* ignore */ }
        resolve(value);
      };
      const timer = setTimeout(() => {
        finish({ ok: false, toolCount, error: `smoke check timed out after ${timeoutMs}ms` });
      }, Math.max(1000, timeoutMs));
      timer.unref?.();
      child.on("error", (err) => finish({ ok: false, toolCount, error: err?.message || String(err) }));
      child.stderr?.on("data", (chunk) => { stderrTail = (stderrTail + String(chunk)).slice(-600); });
      child.stdout?.setEncoding?.("utf8");
      child.stdout?.on("data", (chunk) => {
        buffer += chunk;
        let idx;
        while ((idx = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, idx).trim();
          buffer = buffer.slice(idx + 1);
          if (!line) continue;
          let msg;
          try { msg = JSON.parse(line); } catch { continue; }
          if (msg?.id === 1 && msg.result) {
            // got initialize result -> ask for tools/list
            try {
              child.stdin.write(
                JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }) + "\n"
              );
            } catch (err) {
              finish({ ok: false, toolCount, error: err?.message || String(err) });
            }
          } else if (msg?.id === 2) {
            if (msg.error) {
              finish({ ok: false, toolCount, error: `tools/list error: ${msg.error.message || JSON.stringify(msg.error)}` });
              return;
            }
            const tools = Array.isArray(msg?.result?.tools) ? msg.result.tools : [];
            toolCount = tools.length;
            finish({ ok: tools.length > 0, toolCount, error: tools.length > 0 ? null : "tools/list returned no tools" });
            return;
          } else if (msg?.id === 1 && msg.error) {
            finish({ ok: false, toolCount, error: `initialize error: ${msg.error.message || JSON.stringify(msg.error)}` });
            return;
          }
        }
      });
      try {
        child.stdin.write(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: {
              protocolVersion: "2025-06-18",
              capabilities: {},
              clientInfo: { name: "agenthub-mesh-plugin-service", version: "0.1.0" },
            },
          }) + "\n"
        );
      } catch (err) {
        finish({ ok: false, toolCount, error: err?.message || String(err) });
        return;
      }
      child.once("exit", (code) => {
        if (!settled) {
          finish({
            ok: false,
            toolCount,
            error: `engine exited early (code=${code})${stderrTail ? `: ${stderrTail.slice(-300)}` : ""}`,
          });
        }
      });
    });
  }

  async checkUpstreamPluginUpdates({ force = false } = {}) {
    if (!force && this.upstreamCache.value && Date.now() - this.upstreamCache.at < 600_000) {
      return this.upstreamCache.value;
    }

    const targets = [
      { id: "gembridge", repo: "mingzi206-gh/GemBridge", canAutoUpgrade: true },
      { id: "cospan", repo: "keli-wen/cospan", canAutoUpgrade: true },
      { id: "muse4ai", repo: "andrew-babo/muse4ai", canAutoUpgrade: false },
      { id: "happy-desktop", repo: "slopus/happy", canAutoUpgrade: false },
      { id: "gemini-extension", repo: "Walkoud/gemini-browser-mcp", canAutoUpgrade: false },
      {
        id: "gemini-local-master-hub",
        repo: "441777523/gemini-local-master-hub",
        npmPackage: "gemini-local-master-hub",
        canAutoUpgrade: true,
      },
    ];

    const localVersions = await this.detectLocalPluginVersions();
    const normVer = (v) => String(v || "").trim().replace(/^v/i, "");
    const compareSemver = (a, b) => {
      const pa = normVer(a).split(/[-+]/)[0].split(".").map((n) => Number.parseInt(n, 10) || 0);
      const pb = normVer(b).split(/[-+]/)[0].split(".").map((n) => Number.parseInt(n, 10) || 0);
      for (let i = 0; i < 3; i++) {
        if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
      }
      return 0;
    };

    const fetchLatest = async ({ id, repo, canAutoUpgrade, npmPackage }) => {
      const localVersion = localVersions[id] || null;
      const fallbackUrl = `https://github.com/${repo}/releases`;
      // 双源巡检：GitHub Releases 失败时，带 npmPackage 的目标回退到 npm registry。
      const fetchNpmLatest = async () => {
        if (!npmPackage) return null;
        try {
          const npmRes = await probeHttpJson(
            `https://registry.npmjs.org/${encodeURIComponent(npmPackage)}/latest`,
            7000,
            { "User-Agent": "gods-workhorse-office/0.1.2" }
          );
          if (npmRes.ok && npmRes.data?.version) {
            return {
              latestVersion: normVer(npmRes.data.version),
              source: "npm",
              releaseUrl: `https://www.npmjs.com/package/${npmPackage}`,
            };
          }
        } catch {
          // ignore and fall through to not-ok
        }
        return null;
      };
      try {
        const res = await probeHttpJson(
          `https://api.github.com/repos/${repo}/releases/latest`,
          7000,
          { "User-Agent": "gods-workhorse-office/0.1.2" }
        );
        if (res.ok && res.data?.tag_name) {
          const latestVersion = normVer(res.data.tag_name);
          const hasUpdate = Boolean(localVersion && latestVersion && compareSemver(latestVersion, localVersion) > 0);
          return [
            id,
            {
              ok: true,
              repo,
              localVersion,
              latestVersion,
              hasUpdate,
              releaseUrl: res.data.html_url || fallbackUrl,
              publishedAt: res.data.published_at || null,
              canAutoUpgrade,
              source: "github",
            },
          ];
        }
        // Fallback: check tags if repo has no GitHub Releases
        const tags = await probeHttpJson(
          `https://api.github.com/repos/${repo}/tags?per_page=1`,
          7000,
          { "User-Agent": "gods-workhorse-office/0.1.2" }
        );
        if (tags.ok && Array.isArray(tags.data) && tags.data[0]?.name) {
          const latestVersion = normVer(tags.data[0].name);
          const hasUpdate = Boolean(localVersion && latestVersion && compareSemver(latestVersion, localVersion) > 0);
          return [
            id,
            {
              ok: true,
              repo,
              localVersion,
              latestVersion,
              hasUpdate,
              releaseUrl: fallbackUrl,
              publishedAt: null,
              canAutoUpgrade,
              source: "github",
            },
          ];
        }
        // npm registry fallback (only for targets that declare npmPackage).
        const npmLatest = await fetchNpmLatest();
        if (npmLatest) {
          const hasUpdate = Boolean(localVersion && npmLatest.latestVersion && compareSemver(npmLatest.latestVersion, localVersion) > 0);
          return [
            id,
            {
              ok: true,
              repo,
              localVersion,
              latestVersion: npmLatest.latestVersion,
              hasUpdate,
              releaseUrl: npmLatest.releaseUrl,
              publishedAt: null,
              canAutoUpgrade,
              source: npmLatest.source,
            },
          ];
        }
        return [
          id,
          { ok: false, repo, localVersion, latestVersion: null, hasUpdate: false, releaseUrl: fallbackUrl, canAutoUpgrade },
        ];
      } catch {
        const npmLatest = await fetchNpmLatest();
        if (npmLatest) {
          const hasUpdate = Boolean(localVersion && npmLatest.latestVersion && compareSemver(npmLatest.latestVersion, localVersion) > 0);
          return [
            id,
            {
              ok: true,
              repo,
              localVersion,
              latestVersion: npmLatest.latestVersion,
              hasUpdate,
              releaseUrl: npmLatest.releaseUrl,
              publishedAt: null,
              canAutoUpgrade,
              source: npmLatest.source,
            },
          ];
        }
        return [
          id,
          { ok: false, repo, localVersion, latestVersion: null, hasUpdate: false, releaseUrl: fallbackUrl, canAutoUpgrade },
        ];
      }
    };

    const entries = await Promise.all(targets.map(fetchLatest));
    const items = Object.fromEntries(entries);
    const updatesCount = Object.values(items).filter((i) => i.hasUpdate).length;
    const result = {
      ok: true,
      updatesCount,
      items,
      checkedAt: new Date().toISOString(),
    };
    this.upstreamCache = { value: result, at: Date.now() };
    return result;
  }

  async upgradePlugin(id) {
    if (id === "cospan") {
      return this.install("cospan");
    }
    if (id === "gembridge") {
      // Try uv tool upgrade gembridge first, then pip install -U gembridge
      const uv = await runFile("uv", ["tool", "upgrade", "gembridge"], { timeoutMs: 120_000 });
      if (uv.ok) {
        this.upstreamCache = { value: null, at: 0 };
        const restart = await this.startService("gembridge");
        return {
          ok: true,
          output: `${uv.stdout || ""}${uv.stderr || ""}\n${restart.output || ""}`.trim(),
          error: null,
        };
      }
      const py = process.platform === "win32" ? "python.exe" : "python3";
      const pip = await runFile(py, ["-m", "pip", "install", "--upgrade", "gembridge"], {
        timeoutMs: 120_000,
      });
      this.upstreamCache = { value: null, at: 0 };
      if (pip.ok) {
        const restart = await this.startService("gembridge");
        return {
          ok: true,
          output: `${pip.stdout || ""}${pip.stderr || ""}\n${restart.output || ""}`.trim(),
          error: null,
        };
      }
      return {
        ok: false,
        output: `${uv.stderr || ""}\n${pip.stderr || ""}`.trim(),
        error: "自动升级 GemBridge 失败，请点击卡片「文档 ↗」前往 GitHub Release 手动升级。",
      };
    }
    if (id === "gemini-local-master-hub") {
      const engineDir = path.join(this.repoRoot, "services", "local-tool-engine");
      if (!fs.existsSync(path.join(engineDir, "package.json"))) {
        return {
          ok: false,
          output: "",
          error: "缺少 services/local-tool-engine/package.json，无法升级受管本地工具内核。",
        };
      }
      // Windows 必须走 npm.cmd（execFile 不能直接执行 npm 的 .cmd shim）。
      const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
      const installRes = await runFile(
        npmCmd,
        ["install", "--no-audit", "--no-fund", "gemini-local-master-hub@latest"],
        { cwd: engineDir, timeoutMs: 180_000, shell: npmCmd.endsWith(".cmd") }
      );
      if (!installRes.ok) {
        return {
          ok: false,
          output: `${installRes.stdout || ""}${installRes.stderr || ""}`.trim(),
          error:
            installRes.error ||
            "npm install gemini-local-master-hub@latest 失败，受管内核未更新。",
        };
      }
      // 刷新上游缓存，避免旧的版本号继续命中缓存。
      this.upstreamCache = { value: null, at: 0 };
      // 轻量冒烟校验：node <entry> --stdio -> initialize + tools/list
      const smoke = await this.smokeCheckLocalToolEngine({ timeoutMs: 25_000 });
      if (!smoke.ok) {
        return {
          ok: false,
          output: `${installRes.stdout || ""}${installRes.stderr || ""}`.trim(),
          error: `受管本地工具内核冒烟校验失败（已安装但未通过 initialize + tools/list）：${smoke.error || "unknown"}`,
        };
      }
      // 热重启受管内核（如果调用方提供了回调）。
      let restartNote = "";
      if (typeof this.onLocalToolEngineUpgraded === "function") {
        try {
          const restarted = await this.onLocalToolEngineUpgraded();
          restartNote = restarted?.ok === false
            ? `\n[热重启失败] ${restarted.error || restarted.message || "unknown"}`
            : "\n[已热重启受管本地工具内核]";
        } catch (err) {
          restartNote = `\n[热重启异常] ${err?.message || String(err)}`;
        }
      }
      return {
        ok: true,
        output: `${installRes.stdout || ""}${installRes.stderr || ""}\n[冒烟校验通过] tools/list 返回 ${smoke.toolCount} 个工具${restartNote}`.trim(),
        error: null,
      };
    }
    return { ok: false, output: "", error: "该插件请前往 GitHub Release 下载安装包升级" };
  }

  async runAction(id, action) {
    const known = new Set([
      "gemini-web-bridge",
      "muse-quota-guard",
      "mcp-stdio-proxy",
      "gemini-extension",
      "cospan",
      "gembridge",
      "happy-desktop",
      "muse4ai",
      "muse4ai-zh-cn",
      "happy-zh-cn",
      "desktop-pet-bridge",
      "agent-hud-slot",
      "gemini-local-master-hub",
    ]);
    if (!known.has(id)) {
      return { ok: false, output: "", error: `未知插件: ${id}` };
    }

    switch (action) {
      case "upgrade-local-tool-engine":
        return this.upgradePlugin("gemini-local-master-hub");
      case "start":
        if (id === "happy-desktop" || id === "muse4ai") {
          const app =
            id === "happy-desktop"
              ? this.installedAppPaths().happy
              : this.installedAppPaths().muse4ai;
          if (!app) return { ok: false, output: "", error: "未检测到应用安装路径" };
          // A macOS .app is a directory: hand it to LaunchServices via `open`.
          const child = IS_DARWIN
            ? spawn("open", [app], { detached: true, windowsHide: false, stdio: "ignore" })
            : spawn(app, [], { detached: true, windowsHide: false, stdio: "ignore" });
          child.on("error", () => {});
          child.unref();
          return { ok: true, output: `已启动 ${app}`, error: null };
        }
        return this.startService(id);
      case "stop":
        return this.stopByPort(this.pathsFor(id).port);
      case "restart": {
        const stop = await this.stopByPort(this.pathsFor(id).port);
        if (!stop.ok) return stop;
        await sleep(400);
        return this.startService(id);
      }
      case "autostart":
        return this.autostart(id);
      case "doctor":
        return this.doctor(id);
      case "install":
        return this.install(id);
      case "upgrade":
        return this.upgradePlugin(id);
      case "apply-patch":
        return this.applyPatch(id, false);
      case "restore-patch":
        return this.applyPatch(id, true);
      case "open-folder":
        return this.openFolder(id);
      case "privacy-scan":
        return this.privacyScan();
      default:
        return { ok: false, output: "", error: `不支持的操作: ${action}` };
    }
  }
}
