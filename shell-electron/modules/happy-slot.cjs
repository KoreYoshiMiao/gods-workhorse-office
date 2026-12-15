"use strict";

/**
 * AgentHub Mesh - Happy tab slot (local embedded Happy Desktop).
 *
 * Runs the real Happy Desktop renderer built from source (see
 * scripts/build-happy-embed.mjs) inside a WebContentsView and talks to the
 * machine's own happy-agent daemon through the bundled loopback bridge
 * (`happy-local-server.cjs`). No remote app.happy.engineering page and no QR
 * sign-in are involved.
 *
 * Lifecycle mirrors modules/muse4ai-slot.cjs:
 *   ensureView, load, setTheme, setViewport, setVisible, dispose, getState
 *
 * First run on a fresh machine: when no `happy-agent` binary exists under the
 * Happy home directory, the slot renders a Simplified Chinese progress page in
 * its own view and runs the official installer inside the bundled server
 * (`AGENTHUB_HAPPY_INSTALL_DAEMON=1`), which resolves the latest stable GitHub
 * release for this OS/arch, downloads it (resumable + SHA-256 checked), and
 * records it in `dist/config.json`. System proxy settings are resolved through
 * Electron when no proxy environment variable is present; failures are shown
 * with a Chinese reason, proxy hints, and a retry button, and are never cached.
 *
 * When the embedded build is missing, the slot shows a Chinese guidance page
 * that names the one command needed to enable it.
 */

const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { execFile, spawn } = require("node:child_process");

const HAPPY_PARTITION = "persist:happy";
const HAPPY_DEFAULT_PORT = 47882;
const SERVER_READY_TIMEOUT_MS = 20_000;
const SERVER_SHUTDOWN_TIMEOUT_MS = 4_000;
const SERVER_FILE = "happy-local-server.cjs";
const RENDERER_INDEX = path.join("renderer", "index.html");
const READY_MARKER = "HAPPY_LOCAL_READY";

const INSTALL_FLAG = "AGENTHUB_HAPPY_INSTALL_DAEMON";
const SKIP_INSTALL_FLAG = "AGENTHUB_HAPPY_SKIP_AUTO_INSTALL";
const INSTALL_PROGRESS_MARKER = "HAPPY_DAEMON_PROGRESS";
const INSTALLED_MARKER = "HAPPY_DAEMON_INSTALLED";
const INSTALL_ERROR_MARKER = "HAPPY_DAEMON_INSTALL_ERROR";
/** Backstop only; the installer has its own per-request and stall timeouts. */
const INSTALL_TIMEOUT_MS = 30 * 60_000;
const INSTALL_SHUTDOWN_TIMEOUT_MS = 3_000;
const INSTALL_UI_THROTTLE_MS = 150;
const PROXY_LOOKUP_TIMEOUT_MS = 2_500;
const PROXY_ENVIRONMENT_KEYS = [
  "HTTPS_PROXY",
  "https_proxy",
  "HTTP_PROXY",
  "http_proxy",
  "ALL_PROXY",
  "all_proxy"
];

function mergeLoopbackNoProxy(raw) {
  const items = String(raw || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  for (const host of ["127.0.0.1", "localhost", "::1", "happy-agent"]) {
    if (!items.includes(host)) items.push(host);
  }
  return items.join(",");
}

/** Mirrors the upstream `happyDaemonPaths()` home resolution. */
function happyHomeDirectory(environment = process.env) {
  const configured = typeof environment.HAPPY_HOME_DIR === "string" ? environment.HAPPY_HOME_DIR.trim() : "";
  const home = os.homedir();
  if (!configured) return path.join(home, ".happy");
  const expanded = configured.startsWith("~") ? path.join(home, configured.slice(1)) : configured;
  return path.isAbsolute(expanded) ? expanded : path.join(home, expanded);
}

function findHappyAgentBinary() {
  const binName = process.platform === "win32" ? "happy-agent.exe" : "happy-agent";
  const distRoot = path.join(happyHomeDirectory(), "dist");
  const versionRoot = path.join(distRoot, "version");
  const candidates = [];

  try {
    const dirs = fs
      .readdirSync(versionRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    for (const ver of dirs) {
      candidates.push(path.join(versionRoot, ver, binName));
    }
  } catch {
    // Version directory may not exist yet.
  }

  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(distRoot, "config.json"), "utf8"));
    if (typeof cfg?.selectedVersion === "string" && cfg.selectedVersion.trim()) {
      candidates.push(path.join(versionRoot, cfg.selectedVersion.trim(), binName));
    }
  } catch {
    // Optional metadata.
  }

  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // Keep probing.
    }
  }
  return null;
}

function runHappyAgentCommand(exe, args, { env, timeoutMs }) {
  return new Promise((resolve) => {
    execFile(exe, args, { env, timeout: timeoutMs, windowsHide: true }, (error, stdout, stderr) => {
      resolve({
        ok: !error,
        stdout: String(stdout || ""),
        stderr: String(stderr || ""),
        error: error ? error.message : ""
      });
    });
  });
}

/** A proxy URL from a bare `host:port` or an already-schemed value. */
function normalizeProxyValue(raw) {
  const value = String(raw || "").trim();
  if (!value) return "";
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return value;
  return `http://${value.replace(/^\/+/, "")}`;
}

/**
 * Parses Chromium/Electron proxy rules (`PROXY 127.0.0.1:7890; DIRECT`) into a
 * URL the installer child can put in `HTTPS_PROXY`. Returns "" for DIRECT.
 */
function proxyUrlFromRule(rule) {
  const tokens = String(rule || "")
    .split(";")
    .map((token) => token.trim())
    .filter(Boolean);
  for (const token of tokens) {
    const match = /^(PROXY|HTTPS?|SOCKS5?|SOCKS4)\s+(.+)$/i.exec(token);
    if (!match) continue;
    let endpoint = match[2].trim();
    if (!endpoint) continue;
    const scheme = /^SOCKS/i.test(match[1]) ? "socks5" : "http";
    if (endpoint.startsWith("[")) {
      // Bracketed IPv6, possibly with a port.
      if (!/]:\d+$/.test(endpoint)) endpoint = `${endpoint}:${scheme === "socks5" ? 1080 : 80}`;
    } else if ((endpoint.match(/:/g) || []).length === 1) {
      // host:port
    } else if (endpoint.includes(":")) {
      endpoint = `[${endpoint}]`;
    } else {
      endpoint = `${endpoint}:${scheme === "socks5" ? 1080 : 80}`;
    }
    return `${scheme}://${endpoint}`;
  }
  return "";
}

/**
 * The outbound proxy for the installer. Environment variables win (the owner
 * set them on purpose); otherwise Electron's own system-proxy resolution is
 * asked, so a Clash/V2Ray system proxy also reaches the child process.
 */
async function resolveOutboundProxy(log) {
  for (const key of PROXY_ENVIRONMENT_KEYS) {
    const value = process.env[key];
    if (typeof value === "string" && value.trim()) {
      return { url: normalizeProxyValue(value), source: `environment:${key}` };
    }
  }

  let session;
  try {
    ({ session } = require("electron"));
  } catch {
    return { url: "", source: "none" };
  }
  if (!session?.defaultSession?.resolveProxy) return { url: "", source: "none" };

  try {
    const rule = await Promise.race([
      session.defaultSession.resolveProxy("https://api.github.com"),
      new Promise((resolve) => {
        const timer = setTimeout(() => resolve(""), PROXY_LOOKUP_TIMEOUT_MS);
        if (typeof timer.unref === "function") timer.unref();
      })
    ]);
    const url = proxyUrlFromRule(rule);
    return { url, source: url ? "system" : "direct" };
  } catch (error) {
    log("warn", `Happy Agent proxy resolution failed: ${error?.message || error}`);
    return { url: "", source: "none" };
  }
}

function installErrorMessage(code) {
  switch (code) {
    case "network_unreachable":
      return "无法连接 GitHub 官方发布源，通常是网络不通或没有配置代理。";
    case "transfer_timeout":
      return "下载连接超时：官方安装包较大或网络不稳定，重试会从断点继续。";
    case "transfer_interrupted":
      return "下载中途连接中断，重试会从已下载的部分继续。";
    case "transfer_http_error":
      return "GitHub 返回了异常状态，可能被限流或网络设备拦截。";
    case "release_lookup_rate_limited":
      return "GitHub API 请求被限流，请稍后重试或先配置代理。";
    case "release_lookup_failed":
      return "查询官方最新版本失败，请检查网络与代理设置。";
    case "release_unavailable":
      return "当前系统或架构没有对应的官方发布版本。";
    case "integrity_mismatch":
      return "下载文件校验失败（SHA-256 不匹配），可能被网络设备改写。";
    case "extract_failed":
      return "安装包解压失败，请检查磁盘空间后重试。";
    case "disk_full":
      return "磁盘空间不足，无法写入 Happy Agent。";
    case "filesystem_locked":
      return "目标文件被占用（可能正在被安全软件扫描），请稍后重试。";
    case "install_lock_timeout":
      return "等待另一个安装进程超时，请结束其它安装进程后重试。";
    case "install_timeout":
      return "自动下载超时，已停止本次安装。";
    case "spawn_failed":
      return "无法启动安装进程。";
    case "binary_missing_after_install":
      return "安装已经结束，但没有找到 happy-agent 可执行文件。";
    default:
      return "自动下载安装失败。";
  }
}

class HappyInstallError extends Error {
  constructor(message, code) {
    super(message);
    this.name = "HappyInstallError";
    this.code = code || "install_failed";
    this.installFailure = true;
  }
}

function normalizeTheme(theme) {
  return theme === "dark" ? "dark" : "light";
}

function startingHtml(theme) {
  const dark = normalizeTheme(theme) === "dark";
  const bg = dark ? "#111422" : "#f7f8fc";
  const card = dark ? "#181d30" : "#ffffff";
  const border = dark ? "rgba(148,163,184,0.18)" : "rgba(15,23,42,0.10)";
  const fg = dark ? "#e2e8f0" : "#0f172a";
  const muted = dark ? "#94a3b8" : "#475569";
  const accent = dark ? "#7c8cff" : "#4f46e5";
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>Happy 正在启动</title>
<style>
  html, body { margin: 0; height: 100%; background: ${bg}; color: ${fg}; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; display: flex; align-items: center; justify-content: center; }
  .box { width: min(440px, calc(100vw - 48px)); padding: 28px 30px; border-radius: 16px; background: ${card}; border: 1px solid ${border}; box-shadow: 0 12px 32px rgba(15,23,42,0.08); text-align: center; }
  .spin { width: 32px; height: 32px; margin: 0 auto 16px; border-radius: 50%; border: 3px solid ${border}; border-top-color: ${accent}; animation: r 0.9s linear infinite; }
  @keyframes r { to { transform: rotate(360deg); } }
  h2 { margin: 0 0 8px; font-size: 16px; font-weight: 600; }
  p { margin: 0; font-size: 13px; line-height: 1.6; color: ${muted}; }
</style>
</head>
<body>
  <div class="box">
    <div class="spin"></div>
    <h2>正在启动本机 Happy 引擎…</h2>
    <p>首次打开会自动拉起本机 happy-agent 守护进程（约 5～15 秒），就绪后立即进入简体中文工作台。</p>
  </div>
</body>
</html>`;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function displayPath(target, repoRoot) {
  if (!target) return "";
  if (repoRoot) {
    const rel = path.relative(repoRoot, target);
    if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) return rel.split("\\").join("/");
  }
  return target;
}

/**
 * Finds the embedded build. The slot's own module directory is authoritative
 * (shell-electron/modules -> ../embedded/happy) so a packaged asar and an
 * unpackaged checkout resolve the same files; repoRoot/resourceRoot candidates
 * keep it working when the module tree is relocated.
 */
function resolveHappyEmbed({ repoRoot, resourceRoot, moduleDir = __dirname } = {}) {
  const candidates = [];
  const push = (directory) => {
    if (!directory) return;
    const resolved = path.resolve(directory);
    if (!candidates.includes(resolved)) candidates.push(resolved);
  };
  push(path.join(moduleDir, "..", "embedded", "happy"));
  if (repoRoot) {
    push(path.join(repoRoot, "shell-electron", "embedded", "happy"));
    push(path.join(repoRoot, "embedded", "happy"));
  }
  if (resourceRoot) {
    push(path.join(resourceRoot, "shell-electron", "embedded", "happy"));
    push(path.join(resourceRoot, "embedded", "happy"));
  }
  for (const embedRoot of candidates) {
    const serverEntry = path.join(embedRoot, SERVER_FILE);
    const rendererDir = path.join(embedRoot, "renderer");
    const built = fs.existsSync(serverEntry) && fs.existsSync(path.join(embedRoot, RENDERER_INDEX));
    if (built) return { embedRoot, serverEntry, rendererDir, built: true };
  }
  const fallbackRoot = candidates[0] || path.join(moduleDir, "..", "embedded", "happy");
  return {
    embedRoot: fallbackRoot,
    serverEntry: path.join(fallbackRoot, SERVER_FILE),
    rendererDir: path.join(fallbackRoot, "renderer"),
    built: false
  };
}

function fallbackHtml({ detail, repoRoot, embed }) {
  const serverPath = displayPath(embed.serverEntry, repoRoot);
  const rendererPath = displayPath(path.join(embed.rendererDir, "index.html"), repoRoot);
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Happy 本地内置版尚未构建</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
    background: radial-gradient(circle at 20% 10%, #1d2a3a 0%, #0f1319 55%, #0a0d12 100%);
    color: #e7edf5; font-family: "Segoe UI", "Microsoft YaHei", system-ui, -apple-system, sans-serif;
    padding: 32px;
  }
  main { width: 100%; max-width: 720px; }
  .badge {
    display: inline-block; padding: 4px 10px; border-radius: 999px; font-size: 12px;
    letter-spacing: .08em; background: rgba(250, 204, 21, .14); color: #facc15;
    border: 1px solid rgba(250, 204, 21, .35); margin-bottom: 16px;
  }
  h1 { margin: 0 0 12px; font-size: 26px; font-weight: 650; }
  p { margin: 0 0 14px; line-height: 1.7; color: #b9c4d3; font-size: 14.5px; }
  .card {
    margin: 20px 0; padding: 18px 20px; border-radius: 14px;
    background: rgba(255, 255, 255, .045); border: 1px solid rgba(255, 255, 255, .1);
  }
  .label { font-size: 12px; letter-spacing: .06em; color: #8b98aa; margin-bottom: 8px; }
  pre {
    margin: 0 0 8px; padding: 12px 14px; border-radius: 10px; overflow-x: auto;
    background: rgba(0, 0, 0, .38); border: 1px solid rgba(255, 255, 255, .08);
    color: #7dd3fc; font-family: Consolas, "Cascadia Mono", monospace; font-size: 14px;
  }
  code { font-family: Consolas, "Cascadia Mono", monospace; color: #a5b4fc; }
  ol { margin: 0 0 18px; padding-left: 22px; color: #b9c4d3; line-height: 1.85; font-size: 14px; }
  .meta { font-size: 12.5px; color: #7f8b9c; margin-bottom: 4px; }
  .err {
    margin-top: 16px; padding: 12px 14px; border-radius: 10px; font-size: 12.5px;
    background: rgba(248, 113, 113, .1); border: 1px solid rgba(248, 113, 113, .3);
    color: #fca5a5; white-space: pre-wrap; word-break: break-word;
  }
</style>
</head>
<body>
<main>
  <div class="badge">本机内置 Happy</div>
  <h1>Happy 本地内置版尚未构建</h1>
  <p>当前标签页需要直接运行本机的 Happy Desktop 界面（直连本机 happy-agent 守护进程 + 简体中文），但还没有找到构建产物。</p>
  <div class="card">
    <div class="label">在仓库根目录运行这一条命令即可启用</div>
    <pre>npm run build:embedded:happy</pre>
    <p style="margin:0">等价命令：<code>node shell-electron/scripts/build-happy-embed.mjs</code></p>
  </div>
  <ol>
    <li>确保本机已安装 pnpm 与 git。构建会自动浅克隆 slopus/happy-desktop 到 shell-electron/.cache/happy-desktop；如果本机已有上游源码，用环境变量 <code>HAPPY_SRC_DIR</code> 指向它即可复用。</li>
    <li>构建会安装依赖（跳过原生模块与 Electron 二进制下载）、编译本地渲染层、打包本地桥接服务器。</li>
    <li>构建完成后重启 AgentHub 外壳，再切回 Happy 标签页。</li>
  </ol>
  <p class="meta">期望产物：${escapeHtml(serverPath)} 与 ${escapeHtml(rendererPath)}</p>
  ${detail ? `<div class="err">${escapeHtml(detail)}</div>` : ""}
</main>
</body>
</html>`;
}

/**
 * First-run download page. It is served from the slot's own loopback origin and
 * polls `/state`, so progress survives a page reload without any script bridge.
 * Colours follow the shell theme (`data-theme` is set while serving, and
 * `setTheme` toggles the `agenthub-*` classes afterwards).
 */
function installPageHtml({ theme, platform, arch }) {
  const dark = theme === "dark";
  const binaryName = platform === "win32" ? "happy-agent.exe" : "happy-agent";
  return `<!doctype html>
<html lang="zh-CN" data-theme="${dark ? "dark" : "light"}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>正在安装官方 Happy Agent 引擎</title>
<style>
  :root {
    color-scheme: light;
    --bg0: #f4f7fc; --bg1: #ffffff; --glow-a: rgba(37, 99, 235, .13); --glow-b: rgba(124, 58, 237, .10);
    --card: rgba(255, 255, 255, .88); --text: #17203a; --muted: #5b6879; --faint: #7c8899;
    --line: rgba(15, 23, 42, .10); --track: rgba(15, 23, 42, .07);
    --accent: #2563eb; --accent-2: #7c3aed; --ok: #15803d;
    --err: #dc2626; --err-bg: rgba(220, 38, 38, .06); --err-line: rgba(220, 38, 38, .26);
    --chip: rgba(37, 99, 235, .08); --code-bg: rgba(15, 23, 42, .05);
  }
  html[data-theme="dark"], html.agenthub-dark {
    color-scheme: dark;
    --bg0: #0a0f1e; --bg1: #111a2e; --glow-a: rgba(59, 130, 246, .20); --glow-b: rgba(139, 92, 246, .16);
    --card: rgba(17, 26, 46, .84); --text: #e9eefc; --muted: #9daac0; --faint: #7f8ca3;
    --line: rgba(148, 163, 184, .18); --track: rgba(148, 163, 184, .16);
    --accent: #60a5fa; --accent-2: #a78bfa; --ok: #34d399;
    --err: #f87171; --err-bg: rgba(248, 113, 113, .08); --err-line: rgba(248, 113, 113, .30);
    --chip: rgba(96, 165, 250, .12); --code-bg: rgba(148, 163, 184, .12);
  }
  * { box-sizing: border-box; }
  [hidden] { display: none !important; }
  body {
    margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
    padding: 40px 24px; color: var(--text);
    font-family: "Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, -apple-system, sans-serif;
    background:
      radial-gradient(900px 480px at 10% -10%, var(--glow-a) 0%, transparent 62%),
      radial-gradient(820px 440px at 100% 110%, var(--glow-b) 0%, transparent 60%),
      linear-gradient(160deg, var(--bg0), var(--bg1));
    transition: background .25s ease, color .25s ease;
  }
  main {
    width: 100%; max-width: 720px; padding: 34px 36px 24px; border-radius: 20px;
    background: var(--card); border: 1px solid var(--line);
    box-shadow: 0 24px 60px rgba(8, 15, 35, .18), 0 2px 8px rgba(8, 15, 35, .06);
    backdrop-filter: blur(14px);
  }
  .brand { display: flex; align-items: center; gap: 9px; font-size: 12.5px; letter-spacing: .08em; color: var(--muted); text-transform: uppercase; }
  .dot { width: 9px; height: 9px; border-radius: 50%; background: linear-gradient(135deg, var(--accent), var(--accent-2)); box-shadow: 0 0 0 4px var(--chip); }
  h1 { margin: 16px 0 10px; font-size: 25px; line-height: 1.35; font-weight: 660; letter-spacing: -.01em; }
  .lede { margin: 0 0 26px; font-size: 13.5px; line-height: 1.7; color: var(--muted); }
  .row { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 12px; }
  .phase { font-size: 14px; font-weight: 600; }
  .version { font-size: 12px; font-weight: 600; color: var(--accent); background: var(--chip); border: 1px solid var(--line); padding: 3px 9px; border-radius: 999px; }
  .version:empty { display: none; }
  .bar { position: relative; height: 10px; border-radius: 999px; background: var(--track); overflow: hidden; }
  .fill { display: block; height: 100%; width: 0%; border-radius: inherit; background: linear-gradient(90deg, var(--accent), var(--accent-2)); transition: width .28s ease; }
  .bar.indeterminate .fill { width: 38% !important; animation: slide 1.25s ease-in-out infinite; }
  @keyframes slide { 0% { transform: translateX(-105%); } 100% { transform: translateX(285%); } }
  .stats { display: flex; justify-content: space-between; margin-top: 9px; font-size: 12px; color: var(--faint); font-variant-numeric: tabular-nums; }
  .status { margin: 16px 0 0; font-size: 13.5px; line-height: 1.65; color: var(--text); min-height: 22px; }
  .proxy { margin: 6px 0 0; font-size: 12px; color: var(--faint); word-break: break-all; }
  .proxy:empty { display: none; }
  .failure { margin-top: 6px; }
  .failure-head { display: flex; gap: 12px; align-items: flex-start; padding: 14px 16px; border-radius: 14px; background: var(--err-bg); border: 1px solid var(--err-line); }
  .warn { flex: none; width: 22px; height: 22px; border-radius: 50%; display: grid; place-items: center; font-size: 13px; font-weight: 800; color: #fff; background: var(--err); }
  .failure-head h2 { margin: 0 0 4px; font-size: 15px; color: var(--err); }
  .failure-head p { margin: 0; font-size: 13px; line-height: 1.6; color: var(--text); }
  .code { margin: 10px 0 0; font-family: Consolas, "Cascadia Mono", monospace; font-size: 11.5px; line-height: 1.6; color: var(--faint); word-break: break-word; }
  .actions { display: flex; align-items: center; gap: 14px; margin: 16px 0 4px; flex-wrap: wrap; }
  button {
    appearance: none; border: 0; cursor: pointer; padding: 10px 22px; border-radius: 10px;
    font-family: inherit; font-size: 13.5px; font-weight: 600; color: #fff;
    background: linear-gradient(135deg, var(--accent), var(--accent-2));
    box-shadow: 0 6px 18px rgba(37, 99, 235, .28); transition: transform .15s ease, opacity .15s ease;
  }
  button:hover { transform: translateY(-1px); }
  button:disabled { opacity: .6; cursor: default; transform: none; }
  .hint { font-size: 12px; color: var(--faint); line-height: 1.6; }
  .guide { margin-top: 18px; padding: 16px 18px; border-radius: 14px; background: var(--code-bg); border: 1px solid var(--line); }
  .guide h3 { margin: 0 0 8px; font-size: 12.5px; letter-spacing: .04em; color: var(--muted); }
  .guide ol { margin: 0; padding-left: 20px; font-size: 12.5px; line-height: 1.85; color: var(--muted); }
  .guide code { font-family: Consolas, "Cascadia Mono", monospace; font-size: 12px; color: var(--accent); background: var(--chip); padding: 1px 5px; border-radius: 5px; word-break: break-all; }
  footer { display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-top: 24px; padding-top: 16px; border-top: 1px solid var(--line); font-size: 11.5px; color: var(--faint); }
</style>
</head>
<body>
<main id="card" data-phase="lookup">
  <div class="brand"><span class="dot"></span>AgentHub · Happy 本地内置版</div>
  <h1 id="headline">首次运行正在自动下载官方 Happy Agent 引擎</h1>
  <p class="lede">macOS / Windows 通用 · 自动匹配当前系统与架构 · 安装包来自 GitHub 官方发布（slopus/happy-agent），带断点续传与 SHA-256 校验。</p>

  <section id="progress">
    <div class="row"><span class="phase" id="phase">准备中…</span><span class="version" id="version"></span></div>
    <div class="bar" id="bar"><span class="fill" id="fill"></span></div>
    <div class="stats"><span id="bytes">0.0 MB / 0.0 MB</span><span id="percent">0%</span></div>
    <p class="status" id="status">正在准备安装…</p>
    <p class="proxy" id="proxy"></p>
  </section>

  <section class="failure" id="failure" hidden>
    <div class="failure-head"><span class="warn">!</span><div><h2 id="failure-title">自动下载失败</h2><p id="failure-message"></p></div></div>
    <p class="code" id="failure-code"></p>
    <div class="actions">
      <button type="button" id="retry">重试下载</button>
      <span class="hint">点「重试下载」或按 F5 刷新都会重新开始；已下载的部分会断点续传。</span>
    </div>
    <div class="guide">
      <h3>手动排查指引</h3>
      <ol>
        <li>确认本机能访问 <code>https://api.github.com</code> 与 <code>https://github.com</code>；国内网络通常需要代理。</li>
        <li>若使用 Clash / V2Ray 等代理，请开启系统代理，或设置环境变量 <code>HTTPS_PROXY=http://127.0.0.1:7890</code> 后重启 AgentHub。</li>
        <li>也可从官方发布页手动下载：<code>https://github.com/slopus/happy-agent/releases</code>，解压到 <code>~/.happy/dist/version/&lt;版本&gt;/</code> 并保留 <code>${escapeHtml(binaryName)}</code>。</li>
        <li>企业网络需放行 <code>api.github.com</code>、<code>objects.githubusercontent.com</code> 与 <code>github.com</code>。</li>
      </ol>
    </div>
  </section>

  <footer><span>当前系统：${escapeHtml(platform)}-${escapeHtml(arch)}</span><span>安装目录：~/.happy/dist（可用 HAPPY_HOME_DIR 覆盖）</span></footer>
</main>
<script>
(function () {
  "use strict";
  var card = document.getElementById("card");
  var progress = document.getElementById("progress");
  var failure = document.getElementById("failure");
  var bar = document.getElementById("bar");
  var fill = document.getElementById("fill");
  var phaseLabel = document.getElementById("phase");
  var versionLabel = document.getElementById("version");
  var bytesLabel = document.getElementById("bytes");
  var percentLabel = document.getElementById("percent");
  var statusLabel = document.getElementById("status");
  var proxyLabel = document.getElementById("proxy");
  var failureMessage = document.getElementById("failure-message");
  var failureCode = document.getElementById("failure-code");
  var retryButton = document.getElementById("retry");
  var headline = document.getElementById("headline");
  var phaseNames = { lookup: "查询官方版本", downloading: "下载中", installing: "校验并安装", starting: "启动守护进程", done: "安装完成", error: "安装失败" };
  var headlines = {
    lookup: "首次运行正在自动下载官方 Happy Agent 引擎",
    downloading: "首次运行正在自动下载官方 Happy Agent 引擎",
    installing: "正在校验并安装官方 Happy Agent 引擎",
    starting: "官方 Happy Agent 引擎已安装，正在启动",
    done: "官方 Happy Agent 引擎已安装完成",
    error: "首次运行自动下载未完成"
  };

  function megabytes(bytes) {
    return (Math.max(0, Number(bytes) || 0) / 1048576).toFixed(1);
  }

  function render(state) {
    if (!state || typeof state !== "object") return;
    var phase = typeof state.phase === "string" ? state.phase : "lookup";
    card.setAttribute("data-phase", phase);
    headline.textContent = headlines[phase] || headlines.lookup;
    if (phase === "error") {
      progress.hidden = true;
      failure.hidden = false;
      failureMessage.textContent = state.message || "自动下载安装失败。";
      var parts = [];
      if (state.code) parts.push("错误码：" + state.code);
      if (state.detail) parts.push(state.detail);
      failureCode.textContent = parts.join(" · ");
      return;
    }
    progress.hidden = false;
    failure.hidden = true;
    phaseLabel.textContent = "状态：" + (phaseNames[phase] || "准备中");
    versionLabel.textContent = typeof state.version === "string" && state.version ? "v" + state.version : "";
    statusLabel.textContent = state.message || "正在准备安装…";
    var total = Number(state.totalBytes) || 0;
    var received = Number(state.receivedBytes) || 0;
    var percent = Math.max(0, Math.min(100, Number(state.percent) || 0));
    var indeterminate = phase === "lookup" || (phase === "downloading" && total <= 0);
    if (indeterminate) {
      bar.classList.add("indeterminate");
      fill.style.width = "";
      percentLabel.textContent = "—";
    } else {
      bar.classList.remove("indeterminate");
      fill.style.width = percent + "%";
      percentLabel.textContent = percent + "%";
    }
    bytesLabel.textContent = megabytes(received) + " MB / " + (total > 0 ? megabytes(total) + " MB" : "未知大小");
    proxyLabel.textContent = state.proxy ? "使用代理：" + state.proxy : "";
  }

  function poll() {
    fetch("/state", { cache: "no-store" })
      .then(function (response) { return response.ok ? response.json() : null; })
      .then(function (state) { if (state) render(state); })
      .catch(function () { /* the slot may already be navigating away */ })
      .then(function () { setTimeout(poll, 400); });
  }

  retryButton.addEventListener("click", function () {
    retryButton.disabled = true;
    retryButton.textContent = "正在重新开始…";
    fetch("/retry", { method: "POST" })
      .catch(function () { return null; })
      .then(function () {
        setTimeout(function () {
          retryButton.disabled = false;
          retryButton.textContent = "重试下载";
        }, 1500);
      });
  });

  poll();
})();
</script>
</body>
</html>`;
}

function readReadyInfo(text) {
  const index = text.indexOf(READY_MARKER);
  if (index < 0) return null;
  const tailText = text.slice(index + READY_MARKER.length).trim();
  for (let end = tailText.length; end > 0; end -= 1) {
    if (tailText[end - 1] !== "}") continue;
    const candidate = tailText.slice(0, end);
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && Number.isInteger(parsed.port) && parsed.port > 0) {
        return {
          port: parsed.port,
          url: typeof parsed.url === "string" && parsed.url.startsWith("http://")
            ? parsed.url
            : `http://127.0.0.1:${parsed.port}/`
        };
      }
    } catch {
      // Try an earlier closing brace.
    }
  }
  const loose = /\{port:(\d+),url:http:\/\/127\.0\.0\.1:(\d+)\/\}/.exec(tailText);
  if (loose) {
    return { port: Number(loose[1]), url: `http://127.0.0.1:${loose[1]}/` };
  }
  return null;
}

function clampPercent(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.max(0, Math.min(100, Math.round(number)));
}

function finiteBytes(value, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return fallback;
  return Math.round(number);
}

function createHappySlot({
  repoRoot,
  resourceRoot,
  getViewport = () => ({ x: 0, y: 0, w: 0, h: 0 }),
  logger = console,
  partition = HAPPY_PARTITION,
  plugin = null
} = {}) {
  if (!repoRoot) throw new Error("createHappySlot requires repoRoot.");

  const embed = resolveHappyEmbed({ repoRoot, resourceRoot });
  const config = {
    repoRoot,
    resourceRoot,
    partition,
    embedRoot: embed.embedRoot,
    serverEntry: embed.serverEntry,
    rendererDir: embed.rendererDir,
    built: embed.built,
    defaultPort: HAPPY_DEFAULT_PORT
  };

  let view = null;
  let loadPromise = null;
  let currentTheme = "light";
  let disposed = false;
  let fallbackShown = false;
  let lastError = "";
  let serverProcess = null;
  let serverStartPromise = null;
  let serverInfo = null;

  // A failed install is never remembered: the state goes back to `lookup` when
  // another attempt starts, and `installPromise` is dropped on rejection.
  let installPromise = null;
  let installProcess = null;
  let installLastUiAt = 0;
  let retryTimer = null;
  let installState = {
    phase: "idle",
    version: "",
    message: "",
    detail: "",
    code: "",
    receivedBytes: 0,
    totalBytes: 0,
    percent: 0,
    proxy: "",
    updatedAt: 0
  };

  let pageKind = "missing";
  let fallbackDetail = "";
  let fallbackServer = null;
  let fallbackUrl = "";
  let fallbackOpening = null;
  // Lets dispose() settle a `listen()` that is still queued: closing a server
  // before its listening callback never fires that callback.
  let fallbackOpenSettle = null;

  function log(level, message) {
    try {
      const method = logger?.[level];
      if (typeof method === "function") method.call(logger, message);
      else logger?.log?.(message);
    } catch {
      // Ignore logger errors.
    }
  }

  function ensureView() {
    if (disposed) throw new Error("Happy slot has been disposed.");
    if (view) return view;

    if (typeof plugin?.createView === "function") {
      view = plugin.createView({ partition, config, getViewport });
      if (!view?.webContents) {
        throw new Error("Happy plugin createView() must return a WebContentsView.");
      }
    } else {
      let WebContentsView;
      try {
        ({ WebContentsView } = require("electron"));
      } catch (error) {
        throw new Error(`Electron WebContentsView unavailable: ${error?.message || error}`);
      }
      view = new WebContentsView({
        webPreferences: {
          partition,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          webSecurity: true,
          allowRunningInsecureContent: false
        }
      });
    }

    // The embedded Happy UI is self-contained: only its own loopback origin is
    // ever navigated, and new windows never escape the slot.
    const wc = view.webContents;
    wc.setWindowOpenHandler(() => ({ action: "deny" }));

    if (typeof plugin?.afterCreate === "function") {
      try {
        plugin.afterCreate({ view, config, getViewport });
      } catch (error) {
        log("warn", `Happy afterCreate failed: ${error?.message || error}`);
      }
    }
    return view;
  }

  function installStatePayload() {
    return {
      phase: installState.phase,
      version: installState.version,
      message: installState.message,
      detail: installState.detail,
      code: installState.code,
      receivedBytes: installState.receivedBytes,
      totalBytes: installState.totalBytes,
      percent: installState.percent,
      proxy: installState.proxy,
      platform: process.platform,
      arch: process.arch,
      updatedAt: installState.updatedAt
    };
  }

  function writeJsonResponse(response, status, body) {
    const payload = JSON.stringify(body);
    response.writeHead(status, {
      "cache-control": "no-store",
      "content-type": "application/json; charset=utf-8",
      "content-length": Buffer.byteLength(payload),
      "x-content-type-options": "nosniff"
    });
    response.end(payload);
  }

  function writeHtmlResponse(response, html) {
    const payload = Buffer.from(html, "utf8");
    response.writeHead(200, {
      "cache-control": "no-store",
      "content-type": "text/html; charset=utf-8",
      "content-length": payload.byteLength,
      "x-content-type-options": "nosniff"
    });
    response.end(payload);
  }

  function retryInstall() {
    if (disposed || retryTimer) return false;
    // Never run two installers at once; a live one already owns the download.
    if (installPromise) return false;
    // A failure must not be sticky: drop the stale promise and let load() drive
    // a fresh install attempt.
    installPromise = null;
    loadPromise = null;
    serverStartPromise = null;
    installState = {
      ...installState,
      phase: "lookup",
      message: "正在重新查询官方最新版本…",
      detail: "",
      code: "",
      receivedBytes: 0,
      totalBytes: 0,
      percent: 0,
      updatedAt: Date.now()
    };
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void load();
    }, 60);
    if (typeof retryTimer.unref === "function") retryTimer.unref();
    return true;
  }

  async function handleFallbackRequest(request, response) {
    const method = String(request.method || "GET").toUpperCase();
    const url = new URL(request.url || "/", "http://127.0.0.1");
    const route = url.pathname;

    if (route === "/state") {
      writeJsonResponse(response, 200, installStatePayload());
      return;
    }
    if (route === "/retry") {
      if (method !== "POST") {
        writeJsonResponse(response, 405, { error: "Method not allowed." });
        return;
      }
      const accepted = retryInstall();
      writeJsonResponse(response, accepted ? 202 : 409, { accepted, phase: installState.phase });
      return;
    }
    if (route === "/favicon.ico") {
      response.writeHead(204, { "cache-control": "no-store" });
      response.end();
      return;
    }
    if (route !== "/" && route !== "/index.html") {
      response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      response.end("Not found.");
      return;
    }
    if (method !== "GET" && method !== "HEAD") {
      response.writeHead(405, { "content-type": "text/plain; charset=utf-8" });
      response.end("Method not allowed.");
      return;
    }

    // Reloading the failure page (F5) is the second retry route the page
    // promises, so a document request while failed starts a new attempt.
    if (pageKind === "install" && installState.phase === "error" && !installPromise) {
      retryInstall();
    }
    writeHtmlResponse(
      response,
      pageKind === "install"
        ? installPageHtml({ theme: currentTheme, platform: process.platform, arch: process.arch })
        : fallbackHtml({ detail: fallbackDetail, repoRoot, embed })
    );
  }

  function fallbackOpen() {
    if (fallbackUrl) return Promise.resolve(fallbackUrl);
    if (fallbackOpening) return fallbackOpening;
    const server = http.createServer((request, response) => {
      void handleFallbackRequest(request, response).catch((error) => {
        log("warn", `Happy fallback page failed: ${error?.message || error}`);
        try {
          if (!response.headersSent) {
            response.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
          }
          response.end("Internal error.");
        } catch {
          // The page went away mid-request.
        }
      });
    });
    fallbackServer = server;
    fallbackOpening = new Promise((resolve, reject) => {
      fallbackOpenSettle = () => resolve(null);
      server.once("error", (error) => {
        fallbackServer = null;
        reject(error);
      });
      server.listen(0, "127.0.0.1", () => resolve(server.address()));
    })
      .then((address) => {
        if (!address) return "";
        fallbackUrl = `http://127.0.0.1:${address.port}/`;
        return fallbackUrl;
      })
      .finally(() => {
        fallbackOpening = null;
        fallbackOpenSettle = null;
      });
    return fallbackOpening;
  }

  async function showFallback(detail, { reload = true } = {}) {
    if (disposed) return false;
    lastError = detail || "";
    fallbackShown = true;
    pageKind = "missing";
    fallbackDetail = detail || "";
    const url = await fallbackOpen();
    if (!url) return false;
    if (reload && view && !view.webContents.isDestroyed()) {
      try {
        await view.webContents.loadURL(url);
      } catch (error) {
        log("warn", `Happy fallback page failed: ${error?.message || error}`);
      }
    }
    return false;
  }

  async function showInstallPage() {
    if (disposed) return;
    fallbackShown = true;
    pageKind = "install";
    const url = await fallbackOpen();
    if (!url || disposed) return;
    const contents = view && view.webContents;
    if (!contents || contents.isDestroyed()) return;
    let current = "";
    try {
      current = contents.getURL();
    } catch {
      current = "";
    }
    if (current && current.startsWith(url)) return;
    try {
      await contents.loadURL(url);
    } catch (error) {
      log("warn", `Happy install page failed: ${error?.message || error}`);
    }
  }

  function stopServerProcess() {
    const child = serverProcess;
    if (!child || child.exitCode !== null || child.killed) return Promise.resolve();
    return new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          // Already gone.
        }
        finish();
      }, SERVER_SHUTDOWN_TIMEOUT_MS);
      if (typeof timer.unref === "function") timer.unref();
      child.once("exit", finish);
      try {
        if (child.connected) {
          // Cooperative teardown first: lets the bridge close sockets and the
          // daemon attachment before the process leaves.
          child.send({ type: "agenthub-happy-shutdown" });
        } else {
          child.kill();
        }
      } catch {
        try {
          child.kill();
        } catch {
          finish();
        }
      }
    }).then(() => {
      if (serverProcess === child) serverProcess = null;
      if (serverInfo && serverInfo.pid === child.pid) serverInfo = null;
    });
  }

  function stopInstallProcess() {
    const child = installProcess;
    installProcess = null;
    if (!child || child.exitCode !== null || child.killed) return Promise.resolve();
    return new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          // Already gone.
        }
        finish();
      }, INSTALL_SHUTDOWN_TIMEOUT_MS);
      if (typeof timer.unref === "function") timer.unref();
      child.once("exit", finish);
      try {
        child.kill();
      } catch {
        finish();
      }
    });
  }

  function applyInstallProgress(payload) {
    if (!payload || typeof payload !== "object") return;
    const phase =
      payload.phase === "lookup" || payload.phase === "downloading" || payload.phase === "installing"
        ? payload.phase
        : installState.phase;
    const percent = clampPercent(payload.percent);
    const now = Date.now();
    // The installer writes a line per progress slice; a redraw per line would
    // just churn the page. Polling already caps the UI at ~2.5 Hz.
    if (
      phase === "downloading" &&
      percent === installState.percent &&
      now - installLastUiAt < INSTALL_UI_THROTTLE_MS
    ) {
      return;
    }
    installLastUiAt = now;
    installState = {
      ...installState,
      phase,
      version:
        typeof payload.version === "string" && payload.version ? payload.version : installState.version,
      message:
        typeof payload.message === "string" && payload.message ? payload.message : installState.message,
      receivedBytes: finiteBytes(payload.receivedBytes, installState.receivedBytes),
      totalBytes: finiteBytes(payload.totalBytes, installState.totalBytes),
      percent,
      detail: "",
      code: "",
      updatedAt: now
    };
  }

  function installChildEnvironment(proxy) {
    const env = { ...process.env };
    // Run Electron's own executable as plain Node, with environment proxy
    // support enabled so the injected proxy is actually used by fetch().
    env.ELECTRON_RUN_AS_NODE = "1";
    env.NODE_USE_ENV_PROXY = "1";
    env[INSTALL_FLAG] = "1";
    delete env.AGENTHUB_HAPPY_SELFTEST;
    delete env.AGENTHUB_HAPPY_LOCAL_PORT;
    const noProxy = mergeLoopbackNoProxy(env.NO_PROXY || env.no_proxy);
    env.NO_PROXY = noProxy;
    env.no_proxy = noProxy;
    if (proxy && proxy.url) {
      for (const key of PROXY_ENVIRONMENT_KEYS) env[key] = proxy.url;
    }
    return env;
  }

  function spawnInstaller(env) {
    return new Promise((resolve, reject) => {
      let child;
      try {
        child = spawn(process.execPath, [embed.serverEntry], {
          cwd: embed.embedRoot,
          env,
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true
        });
      } catch (error) {
        reject(new HappyInstallError(`无法启动安装进程：${error?.message || error}`, "spawn_failed"));
        return;
      }
      installProcess = child;

      let buffer = "";
      let stderrTail = "";
      let settled = false;
      let timer = null;

      const cleanup = () => {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
      };
      const succeed = (value) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(value);
      };
      const fail = (error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      };

      const handleLine = (raw) => {
        const line = String(raw || "").trim();
        if (!line) return;
        const space = line.indexOf(" ");
        const marker = space < 0 ? line : line.slice(0, space);
        let payload = null;
        if (space > 0) {
          try {
            payload = JSON.parse(line.slice(space + 1));
          } catch {
            payload = null;
          }
        }
        if (marker === INSTALL_PROGRESS_MARKER && payload) {
          applyInstallProgress(payload);
          return;
        }
        if (marker === INSTALLED_MARKER && payload) {
          const version = typeof payload.version === "string" ? payload.version : installState.version;
          const binaryPath = typeof payload.binaryPath === "string" ? payload.binaryPath : "";
          installState = {
            ...installState,
            phase: "done",
            version,
            message: "安装完成，正在打开 Happy 界面…",
            percent: 100,
            detail: "",
            code: "",
            updatedAt: Date.now()
          };
          succeed({ binaryPath, version });
          return;
        }
        if (marker === INSTALL_ERROR_MARKER && payload) {
          const code = typeof payload.code === "string" && payload.code ? payload.code : "install_failed";
          const detail = typeof payload.message === "string" ? payload.message : "";
          const message = installErrorMessage(code);
          installState = {
            ...installState,
            phase: "error",
            code,
            message,
            detail,
            updatedAt: Date.now()
          };
          lastError = detail ? `${message}（${detail}）` : message;
          fail(new HappyInstallError(lastError, code));
          return;
        }
        if (process.env.AGENTHUB_HAPPY_DEBUG === "1") log("info", `[happy-install] ${line}`);
      };

      timer = setTimeout(() => {
        fail(
          new HappyInstallError(
            `自动下载超过 ${Math.round(INSTALL_TIMEOUT_MS / 60000)} 分钟仍未完成，已停止本次安装。`,
            "install_timeout"
          )
        );
        try {
          child.kill();
        } catch {
          // Already gone.
        }
      }, INSTALL_TIMEOUT_MS);
      if (typeof timer.unref === "function") timer.unref();

      child.stdout.on("data", (chunk) => {
        buffer += chunk.toString("utf8");
        let index;
        while ((index = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, index);
          buffer = buffer.slice(index + 1);
          handleLine(line);
        }
        // A runaway child must not grow the buffer without bound.
        if (buffer.length > 256 * 1024) buffer = buffer.slice(-8192);
      });
      child.stderr.on("data", (chunk) => {
        stderrTail = (stderrTail + chunk.toString("utf8")).slice(-4000);
        if (process.env.AGENTHUB_HAPPY_DEBUG === "1") {
          log("info", `[happy-install] ${chunk.toString("utf8").trim()}`);
        }
      });

      child.once("error", (error) => {
        if (installProcess === child) installProcess = null;
        fail(new HappyInstallError(`无法启动安装进程：${error?.message || error}`, "spawn_failed"));
      });
      child.once("exit", (code, signal) => {
        if (installProcess === child) installProcess = null;
        if (buffer.trim()) {
          const tail = buffer.trim();
          buffer = "";
          handleLine(tail);
        }
        if (settled) return;
        const detail = stderrTail.trim()
          ? `：${stderrTail.trim().split(/\r?\n/u).slice(-4).join(" / ")}`
          : "";
        fail(
          new HappyInstallError(
            `安装进程提前退出（code=${code ?? "null"}, signal=${signal ?? "null"}）${detail}`,
            "install_exited"
          )
        );
      });
    });
  }

  /**
   * Downloads and installs happy-agent exactly once per slot. Concurrent
   * callers share the same promise; a rejection clears the lock so the retry
   * button can start again.
   */
  function installHappyAgent() {
    if (installPromise) return installPromise;
    const task = (async () => {
      if (disposed) throw new HappyInstallError("Happy slot has been disposed.", "install_cancelled");
      lastError = "";
      fallbackShown = true;
      pageKind = "install";
      installState = {
        phase: "lookup",
        version: "",
        message: "正在查询官方 Happy Agent 最新稳定版…",
        detail: "",
        code: "",
        receivedBytes: 0,
        totalBytes: 0,
        percent: 0,
        proxy: "",
        updatedAt: Date.now()
      };
      await showInstallPage();

      const proxy = await resolveOutboundProxy(log);
      if (disposed) {
        // The window may close while the proxy is being resolved; never start
        // an installer whose slot has already been torn down.
        throw new HappyInstallError("Happy slot has been disposed.", "install_cancelled");
      }
      installState = { ...installState, proxy: proxy.url, updatedAt: Date.now() };
      if (proxy.url) {
        log("info", `Happy Agent installer proxy: ${proxy.url} (${proxy.source})`);
      } else {
        log("info", "Happy Agent installer proxy: direct (no proxy configured)");
      }

      // Another process may have installed one while the proxy was resolved.
      const installed = findHappyAgentBinary();
      if (installed) {
        installState = {
          ...installState,
          phase: "done",
          message: "已检测到本机 happy-agent，正在启动…",
          percent: 100,
          updatedAt: Date.now()
        };
        return { binaryPath: installed, version: "" };
      }

      return spawnInstaller(installChildEnvironment(proxy));
    })();

    installPromise = task;
    const releaseLock = () => {
      if (installPromise === task) installPromise = null;
    };
    void task.then(releaseLock, releaseLock);
    return task;
  }

  /** Starts the local daemon, installing it first when this machine lacks it. */
  async function ensureDaemonReady() {
    let exe = findHappyAgentBinary();
    if (!exe) {
      if (String(process.env[SKIP_INSTALL_FLAG] || "") === "1") {
        log("warn", `happy-agent not found; ${SKIP_INSTALL_FLAG}=1 skips the automatic install.`);
        return { ok: false, reason: "binary_missing" };
      }
      if (!embed.built) return { ok: false, reason: "binary_missing" };
      log("info", "No happy-agent found on this machine; installing the official build once…");
      const installed = await installHappyAgent();
      exe = (installed && installed.binaryPath) || findHappyAgentBinary();
      if (!exe) {
        throw new HappyInstallError(
          "安装完成后仍未找到 happy-agent 可执行文件。",
          "binary_missing_after_install"
        );
      }
      installState = {
        ...installState,
        phase: "starting",
        message: "安装完成，正在启动本地 Happy Agent 守护进程…",
        percent: 100,
        updatedAt: Date.now()
      };
    }

    const daemonEnv = { ...process.env };
    const noProxy = mergeLoopbackNoProxy(daemonEnv.NO_PROXY || daemonEnv.no_proxy);
    daemonEnv.NO_PROXY = noProxy;
    daemonEnv.no_proxy = noProxy;

    const status = await runHappyAgentCommand(exe, ["status"], { env: daemonEnv, timeoutMs: 4000 });
    if (status.ok && !/not running/i.test(`${status.stdout} ${status.stderr}`)) {
      return { ok: true, alreadyRunning: true, exe };
    }

    log("info", `Starting local happy-agent daemon (${path.basename(path.dirname(exe))})...`);
    const started = await runHappyAgentCommand(exe, ["start"], { env: daemonEnv, timeoutMs: 25_000 });
    if (!started.ok) {
      log("warn", `happy-agent start returned non-zero: ${started.stderr || started.error}`.trim());
    }
    return { ok: started.ok, alreadyRunning: false, exe };
  }

  function startServer() {
    if (serverProcess && serverProcess.exitCode === null && serverInfo) {
      return Promise.resolve(serverInfo);
    }
    if (serverStartPromise) return serverStartPromise;

    serverStartPromise = (async () => {
      try {
        await ensureDaemonReady();
      } catch (error) {
        // An install failure has its own page and must not fall through to a
        // bridge that cannot reach a daemon.
        if (error && error.installFailure) throw error;
        log("warn", `happy-agent auto-start check failed: ${error?.message || error}`);
      }

      // dispose() may have run while the daemon was starting; spawning the
      // bridge now would leave a child nobody owns.
      if (disposed) throw new Error("Happy slot has been disposed.");

      return new Promise((resolve, reject) => {
      if (!embed.built) {
        reject(new Error("embedded Happy build is missing"));
        return;
      }
      const preferredPort = process.env.AGENTHUB_HAPPY_LOCAL_PORT || String(HAPPY_DEFAULT_PORT);
      const noProxy = mergeLoopbackNoProxy(process.env.NO_PROXY || process.env.no_proxy);
      const env = {
        ...process.env,
        // Run Electron's own executable as plain Node; no Chromium window.
        ELECTRON_RUN_AS_NODE: "1",
        NODE_USE_ENV_PROXY: "0",
        NO_PROXY: noProxy,
        no_proxy: noProxy,
        AGENTHUB_HAPPY_LOCAL_PORT: String(preferredPort),
        AGENTHUB_HAPPY_RENDERER_DIR: embed.rendererDir
      };
      for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "ALL_PROXY", "all_proxy"]) {
        delete env[key];
      }
      let child;
      try {
        child = spawn(process.execPath, [embed.serverEntry], {
          cwd: embed.embedRoot,
          env,
          stdio: ["ignore", "pipe", "pipe", "ipc"],
          windowsHide: true
        });
      } catch (error) {
        reject(error);
        return;
      }
      serverProcess = child;
      serverInfo = null;

      let stdoutBuffer = "";
      let stderrTail = "";
      let settled = false;
      const stderrListen = (chunk) => {
        stderrTail = (stderrTail + chunk.toString("utf8")).slice(-4000);
        if (process.env.AGENTHUB_HAPPY_DEBUG === "1") log("info", `[happy-local] ${chunk.toString("utf8").trim()}`);
      };
      const settle = (error, info) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) reject(error);
        else resolve(info);
      };
      const timer = setTimeout(() => {
        const detail = stderrTail.trim() ? `：${stderrTail.trim().split(/\r?\n/).slice(-6).join(" / ")}` : "";
        settle(new Error(`本地 Happy 服务在 ${SERVER_READY_TIMEOUT_MS / 1000} 秒内未就绪${detail}`));
      }, SERVER_READY_TIMEOUT_MS);
      if (typeof timer.unref === "function") timer.unref();

      child.stdout.on("data", (chunk) => {
        stdoutBuffer += chunk.toString("utf8");
        const info = readReadyInfo(stdoutBuffer);
        if (info) {
          const readyInfo = { ...info, pid: child.pid };
          serverInfo = readyInfo;
          settle(null, readyInfo);
        }
      });
      child.stderr.on("data", stderrListen);

      child.once("error", (error) => {
        settle(new Error(`无法启动本地 Happy 服务：${error?.message || error}`));
      });
      child.once("exit", (code, signal) => {
        const wasCurrent = serverProcess === child;
        if (wasCurrent) serverProcess = null;
        if (serverInfo && serverInfo.pid === child.pid) serverInfo = null;
        if (!settled) {
          const detail = stderrTail.trim() ? `\n${stderrTail.trim().split(/\r?\n/).slice(-8).join("\n")}` : "";
          settle(new Error(`本地 Happy 服务启动即退出（code=${code ?? "null"}, signal=${signal ?? "null"}）${detail}`));
          return;
        }
        if (disposed || !wasCurrent) return;
        log("warn", `Happy local server exited (code=${code ?? "null"}, signal=${signal ?? "null"})`);
        serverStartPromise = null;
        // Let a later load() (tab re-selected or page reload) start a fresh server.
        loadPromise = null;
        void showFallback(
          `本地 Happy 服务已退出（code=${code ?? "null"}, signal=${signal ?? "null"}）。重新加载标签页或重启外壳即可重新拉起。`
        );
      });
      });
    })().finally(() => {
      // A failed start must not stay memoized (mirrors the bridge's own rule).
      if (!serverInfo) serverStartPromise = null;
    });

    return serverStartPromise;
  }

  async function load() {
    if (disposed) return false;
    const target = ensureView();
    if (loadPromise) return loadPromise;

    loadPromise = (async () => {
      try {
        if (!embed.built) {
          log("warn", `Embedded Happy not built yet (expected ${displayPath(embed.serverEntry, repoRoot)}).`);
          const shown = await showFallback(
            "尚未找到 shell-electron/embedded/happy/happy-local-server.cjs 或 renderer/index.html。"
          );
          // A later build + retry (load() again) must not replay this cached
          // failure, so the guidance page is not memoized as the final answer.
          loadPromise = null;
          return shown;
        }
        if (!serverInfo && !target.webContents.isDestroyed()) {
          try {
            const current = String(target.webContents.getURL() || "");
            if (!current || current === "about:blank") {
              void target.webContents
                .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(startingHtml(currentTheme))}`)
                .catch(() => undefined);
            }
          } catch {
            // Ignore transient navigation errors while bootstrapping.
          }
        }
        const info = await startServer();
        if (disposed) return false;
        await target.webContents.loadURL(info.url);
        fallbackShown = false;
        lastError = "";
        if (installState.phase === "starting") {
          // The progress page has done its job: the real Happy UI is replacing
          // it. Keep the phase for getState(), but stop calling it "running".
          installState = {
            ...installState,
            phase: "done",
            message: "安装完成，已启动本地 Happy 界面。",
            updatedAt: Date.now()
          };
        }
        log("info", `Embedded Happy loaded from ${info.url}`);
        return true;
      } catch (error) {
        // A teardown cancels whatever was loading; that is not a failure.
        if (disposed) {
          loadPromise = null;
          return false;
        }
        lastError = error?.message || String(error);
        log("warn", `Happy local mode failed: ${lastError}`);
        if (error && error.installFailure) {
          // Install failures already show their own page with the retry
          // button; replacing it with the build-guidance page would hide the
          // real cause. Re-show it in case the first navigation never landed.
          try {
            await showInstallPage();
          } catch {
            // The view may already be gone during teardown.
          }
        } else {
          await showFallback(lastError);
        }
        loadPromise = null;
        return false;
      }
    })();

    return loadPromise;
  }

  async function setTheme(theme) {
    currentTheme = normalizeTheme(theme);
    if (!view || view.webContents.isDestroyed()) return;
    try {
      await view.webContents.executeJavaScript(
        `(() => {
          const root = document.documentElement;
          if (!root) return;
          root.classList.toggle("agenthub-dark", ${currentTheme === "dark"});
          root.classList.toggle("agenthub-light", ${currentTheme === "light"});
          root.style.colorScheme = ${JSON.stringify(currentTheme)};
        })();`,
        true
      );
    } catch {
      // Navigation can replace the document between the check and the call.
    }
  }

  function setViewport(viewport) {
    if (!viewport) return;
    if (typeof plugin?.setViewport === "function" && view) {
      try {
        plugin.setViewport({ view, viewport, config });
      } catch (error) {
        log("warn", `Happy plugin setViewport failed: ${error?.message || error}`);
      }
      return;
    }
    if (view && !view.webContents.isDestroyed()) {
      view.setBounds({
        x: Math.max(0, Math.round(Number(viewport.x) || 0)),
        y: Math.max(0, Math.round(Number(viewport.y) || 0)),
        width: Math.max(0, Math.round(Number(viewport.w ?? viewport.width) || 0)),
        height: Math.max(0, Math.round(Number(viewport.h ?? viewport.height) || 0))
      });
    }
  }

  function setVisible(visible) {
    if (!view) return;
    if (typeof view.setVisible === "function") view.setVisible(Boolean(visible));
  }

  async function dispose() {
    if (disposed) return;
    disposed = true;
    loadPromise = null;
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    // Kill any in-flight download before the page origin disappears, so a
    // closing window never leaves an installer writing into ~/.happy.
    await stopInstallProcess();
    // A `listen()` still queued would otherwise never call back once the
    // server is closed, leaving a pending load() behind.
    if (fallbackOpenSettle) fallbackOpenSettle();
    if (fallbackOpening) {
      await fallbackOpening.catch(() => undefined);
    }
    if (fallbackServer) {
      try {
        fallbackServer.close();
      } catch {
        // Ignore.
      }
      fallbackServer = null;
      fallbackUrl = "";
    }
    if (serverProcess) {
      await stopServerProcess();
    }
    serverStartPromise = null;
    if (view && !view.webContents.isDestroyed()) {
      try {
        view.webContents.close({ waitForBeforeUnload: false });
      } catch {
        // Window teardown may already have closed the renderer.
      }
    }
    view = null;
  }

  function getState() {
    let mode = "idle";
    if (serverInfo) mode = "local";
    else if (installState.phase !== "idle" && installState.phase !== "done") mode = "installing";
    else if (fallbackShown) mode = "fallback";
    return {
      id: "happy",
      partition,
      mode,
      url: serverInfo?.url || fallbackUrl || null,
      loaded: Boolean(loadPromise),
      theme: currentTheme,
      embedded: {
        built: embed.built,
        serverEntry: displayPath(embed.serverEntry, repoRoot),
        rendererDir: displayPath(embed.rendererDir, repoRoot)
      },
      server: serverInfo
        ? {
            pid: serverInfo.pid,
            port: serverInfo.port,
            url: serverInfo.url,
            ready: true
          }
        : null,
      install: {
        phase: installState.phase,
        running: Boolean(installPromise),
        version: installState.version || null,
        percent: installState.percent,
        message: installState.message || null,
        updatedAt: installState.updatedAt,
        error: lastError || null
      },
      error: lastError || null
    };
  }

  // Belt and braces: if the host process exits without calling dispose(), take
  // the bridge and installer children down with it.
  const onProcessExit = () => {
    if (serverProcess && serverProcess.exitCode === null) {
      try {
        serverProcess.kill();
      } catch {
        // Ignore.
      }
    }
    if (installProcess && installProcess.exitCode === null) {
      try {
        installProcess.kill();
      } catch {
        // Ignore.
      }
    }
  };
  process.once("exit", onProcessExit);

  return {
    id: "happy",
    get view() {
      return view;
    },
    config,
    ensureView,
    load,
    setTheme,
    setViewport,
    setVisible,
    dispose,
    getState
  };
}

module.exports = {
  createHappySlot,
  resolveHappyEmbed,
  happyHomeDirectory,
  findHappyAgentBinary,
  proxyUrlFromRule,
  installPageHtml,
  HAPPY_PARTITION,
  HAPPY_DEFAULT_PORT
};
