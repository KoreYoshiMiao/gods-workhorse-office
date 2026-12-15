import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isIP } from "node:net";
import { Readable } from "node:stream";
import { EventEmitter } from "node:events";
import {
  app,
  clipboard,
  ClipboardItem,
  dialog,
  ipcMain,
  nativeImage,
  net,
  protocol,
  safeStorage,
  session,
  shell,
  type BrowserWindow,
  type Session,
  type WebContentsView,
} from "electron";
import { AccountManager } from "./accounts";
import { ApiController } from "./api/controller";
import { Coordinator, type Notice, type ProxyCreds } from "./coordinator";
import { openDatabase, type SqliteModule } from "./db";
import { BlobStore } from "./employee/blobs";
import { MuseFiles } from "./employee/museFiles";
import { EmployeeService } from "./employee/service";
import { EmployeeStore } from "./employee/store";
import { TaskService } from "./employee/tasks";
import { staffHooks, taskHost, type Staff } from "./employee/wire";
import { ElectronHttpChannel, type HttpChannel } from "./adapter/muse/httpChannel";
import type { MuseAdapter, ProxyTestResult } from "./adapter/types";
import { IpcDispatcher, type ShellOps } from "./ipcHandlers";
import { Logger } from "./logger";
import { MediaStore } from "./media";
import { isInside, makePaths, type AppPaths } from "./paths";
import { ProbeWindow } from "./probe";
import { registerSchemes } from "./protocols";
import { defaultSettings, Repo } from "./repo";
import { Services } from "./services";
import { Vault } from "./vault";
import { BRAND } from "../shared/brand";
import { EVENT_BATCH_MS, HEARTBEAT_MS } from "../shared/constants";
import { UI_MAX_RANGE } from "../shared/execution";
import { isLocale, setLocale } from "../shared/i18n";
import { secretBackend, secretsEncrypted } from "../shared/platform";
import type { Proxy, Settings } from "../shared/types";

type ProtocolTarget = typeof protocol;
type MediaResolver = {
  asset(id: string): Promise<string | null>;
  thumb(id: string): Promise<string | null>;
  ref(id: string): string | null;
  allowLocal(file: string): boolean;
};

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".json": "application/json",
  ".ico": "image/x-icon",
};

const CSP =
  "default-src 'self' app:; script-src 'self' app:; style-src 'self' 'unsafe-inline' app:; img-src 'self' app: data: blob: muse-media:; media-src 'self' app: muse-media: blob:; font-src 'self' app: data:; connect-src 'self' app: muse-media:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";

let schemesRegistered = false;

type ExitProbe = { ip: string; country: string | null };
type ExitProbeSource = { url: string; parse(body: string): ExitProbe | null };

class ExitProbeError extends Error {
  constructor(
    message: string,
    readonly proxyFailure: boolean,
  ) {
    super(message);
    this.name = "ExitProbeError";
  }
}

const EXIT_PROBE_TIMEOUT_MS = 8_000;

function proxyRulesFor(proxy: Proxy): string {
  if (proxy.scheme === "socks5") return `socks5://${proxy.host}:${proxy.port}`;
  if (proxy.scheme === "https") return `https://${proxy.host}:${proxy.port}`;
  return `${proxy.host}:${proxy.port}`;
}

/** A proxy refusal or tunnel failure must never be hidden by trying the next source. */
function isProxyConnectionFailure(error: unknown): boolean {
  if (error instanceof ExitProbeError && error.proxyFailure) return true;
  const message = error instanceof Error ? error.message : String(error);
  return /HTTP\s*407|ERR_PROXY_CONNECTION_FAILED|ERR_TUNNEL_CONNECTION_FAILED|ERR_SOCKS_CONNECTION_FAILED|\bPROXY\b|\bTUNNEL\b/i.test(
    message,
  );
}

function jsonObject(body: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(body) as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function textValue(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

const EXIT_PROBE_SOURCES: ExitProbeSource[] = [
  {
    url: "https://ipinfo.io/json",
    parse: (body) => {
      const json = jsonObject(body);
      const ip = textValue(json?.ip);
      return ip ? { ip, country: textValue(json?.country) } : null;
    },
  },
  {
    url: "https://www.cloudflare.com/cdn-cgi/trace",
    parse: (body) => {
      const ip = /^ip=(\S+)\s*$/m.exec(body)?.[1]?.trim();
      if (!ip) return null;
      const loc = /^loc=(\S+)\s*$/m.exec(body)?.[1]?.trim();
      return { ip, country: loc ? loc.toUpperCase() : null };
    },
  },
  {
    url: "https://api.ipify.org?format=json",
    parse: (body) => {
      const ip = textValue(jsonObject(body)?.ip);
      return ip ? { ip, country: null } : null;
    },
  },
  {
    url: "https://ipwho.is/",
    parse: (body) => {
      const json = jsonObject(body);
      if (!json || json.success === false) return null;
      const ip = textValue(json.ip);
      if (!ip) return null;
      const code = textValue(json.country_code);
      return { ip, country: code ? code.toUpperCase() : textValue(json.country) };
    },
  },
];

/** Every request goes through the given proxy-bound session; there is deliberately no direct fallback (R1). */
function requestTextThroughProxy(
  target: Session,
  url: string,
  creds: ProxyCreds,
  timeoutMs: number,
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = net.request({ url, session: target, useSessionCookies: false });
    let settled = false;
    const finish = (next: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      next();
    };
    const timer = setTimeout(() => {
      req.abort();
      finish(() => reject(new ExitProbeError(`timeout after ${timeoutMs}ms`, false)));
    }, timeoutMs);
    req.on("login", (authInfo, callback) => {
      if (authInfo.isProxy && creds.username && creds.password) callback(creds.username, creds.password);
      else callback();
    });
    req.on("response", (res) => {
      if (res.statusCode === 407) {
        finish(() => reject(new ExitProbeError("HTTP 407 (proxy authentication required)", true)));
        req.abort();
        return;
      }
      const chunks: Buffer[] = [];
      res.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      res.on("end", () => finish(() => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString("utf8") })));
      res.on("error", (error) => finish(() => reject(error)));
    });
    req.on("error", (error) => finish(() => reject(error)));
    req.end();
  });
}

async function probeExitIp(target: Session, creds: ProxyCreds): Promise<ExitProbe> {
  const failures: string[] = [];
  for (const source of EXIT_PROBE_SOURCES) {
    const host = new URL(source.url).host;
    try {
      const response = await requestTextThroughProxy(target, source.url, creds, EXIT_PROBE_TIMEOUT_MS);
      if (response.status === 407) throw new ExitProbeError("HTTP 407 (proxy authentication required)", true);
      if (response.status !== 200) {
        failures.push(`${host}: HTTP ${response.status}`);
        continue;
      }
      const parsed = source.parse(response.body);
      if (parsed && isIP(parsed.ip)) return parsed;
      failures.push(`${host}: no usable ip`);
    } catch (error) {
      if (isProxyConnectionFailure(error)) throw error;
      failures.push(`${host}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  throw new Error(`Cannot read exit IP (${failures.join("; ")})`);
}

async function probeProxy(proxy: Proxy, creds: ProxyCreds): Promise<ProxyTestResult> {
  const target = session.fromPartition(`proxytest-fallback-${proxy.id}-${Date.now()}`);
  try {
    await target.setProxy({
      mode: "fixed_servers",
      proxyRules: proxyRulesFor(proxy),
      proxyBypassRules: "<-loopback>",
    });
    await target.closeAllConnections().catch(() => undefined);
    const startedAt = Date.now();
    const result = await probeExitIp(target, creds);
    return { ok: true, ip: result.ip, country: result.country, latencyMs: Date.now() - startedAt };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  } finally {
    await target.closeAllConnections().catch(() => undefined);
    await target.clearStorageData().catch(() => undefined);
  }
}

/** Must run before app.whenReady(). Safe to call more than once. */
export function registerMuseSchemes(): boolean {
  if (schemesRegistered) return true;
  if (app.isReady()) {
    schemesRegistered = true;
    return false;
  }
  try {
    registerSchemes();
    schemesRegistered = true;
    return true;
  } catch (error) {
    if (/already registered|registered already/i.test(String(error))) {
      schemesRegistered = true;
      return true;
    }
    throw error;
  }
}

function fileResponse(file: string, request: Request, extraHeaders: Record<string, string> = {}): Response {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(file);
    if (!stat.isFile()) throw new Error("not a file");
  } catch {
    return new Response("Not found", { status: 404 });
  }
  const type = MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream";
  const range = request.headers.get("range");
  const headers = {
    "Content-Type": type,
    "Accept-Ranges": "bytes",
    "Access-Control-Allow-Origin": "*",
    "Cache-Control": "no-cache",
    ...extraHeaders,
  };
  if (range) {
    const match = /bytes=(\d*)-(\d*)/.exec(range);
    if (match) {
      const start = match[1] ? Number(match[1]) : 0;
      const end = match[2] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1;
      if (start <= end && start < stat.size) {
        const body = Readable.toWeb(fs.createReadStream(file, { start, end })) as unknown as ReadableStream;
        return new Response(body, {
          status: 206,
          headers: {
            ...headers,
            "Content-Length": String(end - start + 1),
            "Content-Range": `bytes ${start}-${end}/${stat.size}`,
          },
        });
      }
    }
  }
  const body = Readable.toWeb(fs.createReadStream(file)) as unknown as ReadableStream;
  return new Response(body, { status: 200, headers: { ...headers, "Content-Length": String(stat.size) } });
}

function installProtocols(target: ProtocolTarget, rendererDir: string, media: MediaResolver): void {
  const handleSafely = (scheme: string, handler: (request: Request) => Response | Promise<Response>) => {
    try {
      target.unhandle(scheme);
    } catch {
      // No existing handler, or this Electron build does not expose unhandle for the scheme.
    }
    try {
      target.handle(scheme, handler);
    } catch (error) {
      if (!/already handled|already registered/i.test(String(error))) throw error;
    }
  };

  handleSafely("app", (request) => {
    const url = new URL(request.url);
    if (url.host !== "bundle") return new Response("Not found", { status: 404 });
    let relative = decodeURIComponent(url.pathname);
    if (!relative || relative === "/") relative = "/index.html";
    const file = path.join(rendererDir, relative);
    if (!isInside(file, [rendererDir])) return new Response("Forbidden", { status: 403 });
    return fileResponse(file, request, relative.endsWith(".html") ? { "Content-Security-Policy": CSP } : {});
  });

  handleSafely("muse-media", async (request) => {
    const url = new URL(request.url);
    const id = decodeURIComponent(url.pathname.replace(/^\//, ""));
    let file: string | null = null;
    if (url.host === "asset") file = await media.asset(id);
    else if (url.host === "thumb") file = await media.thumb(id);
    else if (url.host === "ref") file = media.ref(id);
    else if (url.host === "local") {
      try {
        file = Buffer.from(id, "base64url").toString("utf8");
      } catch {
        file = null;
      }
      if (file && !media.allowLocal(file)) return new Response("Forbidden", { status: 403 });
    }
    if (!file) return new Response("Not found", { status: 404 });
    return fileResponse(file, request);
  });
}

function copyFileToClipboard(filePath: string, mime: string): void {
  const items: Record<string, Blob> = {};
  if (process.platform === "win32") {
    items['electron application/osclipboard;format="FileNameW"'] = new Blob([Buffer.from(`${filePath}\0`, "ucs2")]);
  }
  if (mime === "image/png" || mime === "image/jpeg") {
    const image = nativeImage.createFromPath(filePath);
    if (!image.isEmpty()) items["image/png"] = new Blob([new Uint8Array(image.toPNG())], { type: "image/png" });
  }
  const done =
    Object.keys(items).length > 0
      ? clipboard.write([new ClipboardItem(items)])
      : clipboard.writeText(filePath);
  done.catch(() => clipboard.writeText(filePath).catch(() => undefined));
}

async function diskFree(dir: string): Promise<number | null> {
  let probe = dir;
  for (let i = 0; i < 6 && !fs.existsSync(probe); i++) probe = path.dirname(probe);
  try {
    const stat = await fs.promises.statfs(probe);
    return Number(stat.bavail) * Number(stat.bsize);
  } catch {
    return null;
  }
}

function musePaths(): AppPaths {
  const roaming = path.join(app.getPath("appData"), BRAND.dataDir);
  const local =
    process.platform === "win32" && process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, BRAND.dataDir)
      : path.join(roaming, "local");
  return makePaths(roaming, local, app.getPath("pictures"));
}

export interface MountMuse4AiOptions {
  view: WebContentsView;
  hostWindow?: BrowserWindow | null;
  rendererDir: string;
  logger?: {
    info?: (message: string) => void;
    warn?: (message: string) => void;
    error?: (message: string) => void;
    log?: (message: string) => void;
  };
}

export interface MountedMuse4Ai {
  dispose(): Promise<void>;
  getStatus(): {
    ready: boolean;
    disposing: boolean;
    dataDir: string;
    rendererDir: string;
    api: { enabled: boolean; listening: boolean; port: number; error: string | null } | null;
  };
}

export async function mountMuse4Ai({
  view,
  hostWindow,
  rendererDir,
  logger,
}: MountMuse4AiOptions): Promise<MountedMuse4Ai> {
  const owner = view.webContents;
  if (!owner) throw new Error("Muse4AI mount requires a WebContentsView with webContents.");
  if (!fs.existsSync(path.join(rendererDir, "index.html"))) {
    throw new Error(`Muse4AI renderer is missing index.html under ${rendererDir}`);
  }

  const paths = musePaths();
  fs.mkdirSync(paths.roaming, { recursive: true });
  fs.mkdirSync(paths.local, { recursive: true });
  if (process.platform !== "win32") {
    for (const directory of [paths.roaming, paths.local]) {
      try {
        fs.chmodSync(directory, 0o700);
      } catch {
        // The store reports its own permission problems.
      }
    }
  }

  const fileLogger = new Logger(paths.logs);
  const log = (
    level: "info" | "warn" | "error",
    scope: string,
    message: string,
    data?: Record<string, unknown>,
  ): void => {
    fileLogger.log(level, scope, message, data);
    if (level === "info") return;
    const sink = logger?.[level] ?? logger?.log;
    if (typeof sink === "function") {
      try {
        sink.call(logger, `[muse4ai:${scope}] ${message}`);
      } catch {
        // Host logging must never break the embedded app.
      }
    }
  };

  const localeFile = path.join(paths.roaming, "ui-locale");
  try {
    const saved = fs.readFileSync(localeFile, "utf8").trim();
    if (isLocale(saved)) setLocale(saved);
  } catch {
    // First run.
  }
  const applyLocale = (value: unknown): void => {
    if (!isLocale(value)) return;
    setLocale(value);
    try {
      fs.writeFileSync(localeFile, value);
    } catch (error) {
      log("warn", "app", "locale file not written", { error: String(error) });
    }
  };

  let disposed = false;
  let coreReady = false;
  let handlerInstalled = false;
  let flushTimer: NodeJS.Timeout | null = null;
  let noticeSeq = 0;
  let repo: Repo | null = null;
  let coord: Coordinator | null = null;
  let api: ApiController | null = null;
  let accounts: AccountManager | null = null;
  let employees: EmployeeService | null = null;
  let tasks: TaskService | null = null;
  let services: Services | null = null;
  let probe: ProbeWindow | null = null;
  let staff: Staff | null = null;
  const timers: NodeJS.Timeout[] = [];

  const pending = new Map<string, { type: string; payload: unknown }>();
  const jobBus = new EventEmitter();
  jobBus.setMaxListeners(0);

  const flush = (): void => {
    flushTimer = null;
    if (disposed || owner.isDestroyed() || pending.size === 0 || !repo) return;
    const rev = repo.currentRev();
    const batch = [...pending.values()].map((item) => ({ ...item, rev }));
    pending.clear();
    owner.send("muse:events", batch);
  };

  const emit = (type: string, payload: unknown): void => {
    if (disposed) return;
    if (type === "job" && payload) jobBus.emit("job", payload);
    if (type === "settings" && payload) applyLocale((payload as { language?: unknown }).language);
    const entity = payload as { id?: string; accountId?: string } | null;
    const key = type === "notice" ? `notice:${++noticeSeq}` : `${type}:${entity?.id ?? entity?.accountId ?? ""}`;
    pending.delete(key);
    pending.set(key, { type, payload });
    if (!flushTimer) flushTimer = setTimeout(flush, EVENT_BATCH_MS);
  };

  const notify = (notice: Notice): void => {
    emit("notice", { ...notice, vi: { title: notice.title, body: notice.body } });
    log("info", "notice", notice.kind, { title: notice.title });
  };

  let sharedMedia: MediaStore | null = null;
  const mediaResolver: MediaResolver = {
    asset: async (id) => (coreReady && services ? services.assetFile(id) : null),
    thumb: async (id) => (coreReady && services ? services.thumbFor(id) : null),
    ref: (id) => (coreReady && repo ? repo.getRef(id)?.path ?? null : null),
    allowLocal: (file) => {
      if (!coreReady || !repo || !coord || !services || !sharedMedia) return false;
      const roots = [coord.settings().libraryDir, paths.refs, paths.thumbs, sharedMedia.stagingRoot()];
      if (isInside(file, roots)) return true;
      return Boolean(repo.db.prepare("SELECT 1 FROM assets WHERE path=?").get(file));
    },
  };

  installProtocols(protocol, rendererDir, mediaResolver);
  installProtocols(owner.session.protocol, rendererDir, mediaResolver);

  const disposers: Array<() => void | Promise<void>> = [];

  async function dispose(): Promise<void> {
    if (disposed) return;
    disposed = true;
    coreReady = false;
    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = null;
    for (const timer of timers) clearInterval(timer);
    timers.length = 0;
    if (handlerInstalled) {
      ipcMain.removeHandler("muse:cmd");
      handlerInstalled = false;
    }
    for (const disposeOne of disposers.reverse()) {
      try {
        await disposeOne();
      } catch (error) {
        log("warn", "app", "dispose step failed", { error: String(error) });
      }
    }
    try {
      tasks?.stop();
    } catch {
      // already stopped
    }
    try {
      employees?.stop();
    } catch {
      // already stopped
    }
    try {
      api?.killNow();
      await api?.shutdown();
    } catch (error) {
      log("warn", "api", "shutdown failed", { error: String(error) });
    }
    try {
      await coord?.stop();
    } catch (error) {
      log("warn", "queue", "stop failed", { error: String(error) });
    }
    try {
      accounts?.closeAll();
    } catch {
      // already closed
    }
    try {
      probe?.destroy();
    } catch {
      // already closed
    }
    try {
      repo?.db.exec("PRAGMA wal_checkpoint(PASSIVE)");
      repo?.db.close();
    } catch {
      // already closed
    }
  }

  try {
    const sqlite = require("node:sqlite") as SqliteModule;
    const opened = openDatabase(sqlite, paths.db, paths.backups);
    repo = new Repo(opened.db);
    if (opened.migratedFrom !== null) {
      log("info", "db", "migrated", { from: opened.migratedFrom, backup: opened.backupPath });
    }

    const linuxBackend = process.platform === "linux" ? safeStorage.getSelectedStorageBackend() : null;
    const vault = new Vault(
      paths.vault,
      {
        available: () => secretsEncrypted(process.platform, safeStorage.isEncryptionAvailable(), linuxBackend),
        encrypt: (value) => safeStorage.encryptString(value),
        decrypt: (value) => safeStorage.decryptString(value),
      },
      secretBackend(process.platform, linuxBackend),
    );
    try {
      vault.protectPlain();
    } catch (error) {
      log("warn", "vault", "saved secrets not encrypted", { error: String(error) });
    }

    probe = new ProbeWindow("app://bundle/probe.html");
    let coordRef: Coordinator | null = null;
    const media = new MediaStore({
      libraryDir: () => coordRef?.settings().libraryDir ?? paths.defaultLibrary,
      thumbsDir: paths.thumbs,
      refsDir: paths.refs,
      probe: probe.probe,
    });
    sharedMedia = media;

    accounts = new AccountManager({
      proxyFor: (accountId) => {
        const account = repo?.getAccount(accountId);
        return account?.proxyId ? repo?.getProxy(account.proxyId) ?? null : null;
      },
      creds: (proxyId) => coordRef!.proxyCreds(proxyId),
      getProxy: (proxyId) => repo?.getProxy(proxyId) ?? null,
      alias: (accountId) => repo?.getAccount(accountId)?.alias ?? "",
      onPreviewFrame: (accountId, dataUrl) => emit("preview", { accountId, dataUrl }),
      busy: (accountId) => repo?.getAccount(accountId)?.state === "busy",
      beforeSend: (accountId, signal) => coordRef?.exec.paced(accountId, signal) ?? Promise.resolve(),
      vibesEnabled: () => false,
      activeSite: (accountId) => coordRef?.activeSite(accountId) ?? null,
      log: (level, message, data) => log(level, "account", message, data),
    });

    const channels = new Map<string, HttpChannel>();
    let gatewayScript: string | null = null;
    const channelFor = (accountId: string): HttpChannel => {
      let channel = channels.get(accountId);
      if (channel) return channel;
      channel = new ElectronHttpChannel({
        openPage: () => accounts!.channelPage(accountId),
        script: () => (gatewayScript ??= fs.readFileSync(path.join(__dirname, "gateway-page.js"), "utf8")),
      });
      channels.set(accountId, channel);
      return channel;
    };

    /**
     * Upstream only reads https://ipinfo.io/json. Shared proxies routinely get HTTP 429 there, which upstream
     * reports as "cannot read exit IP" and turns into proxy_error. Keep the account session and its proxy, but
     * retry the same check through fallback sources. Non-proxy failures still surface if every source fails.
     */
    const probeAccountExitIp = async (accountId: string, cause: unknown): Promise<ExitProbe> => {
      const account = repo!.getAccount(accountId);
      const proxy = account?.proxyId ? repo!.getProxy(account.proxyId) : null;
      if (!proxy) throw cause instanceof Error ? cause : new Error("Account has no proxy");
      const target = accounts!.sessionFor(accountId);
      return probeExitIp(target, coordRef!.proxyCreds(proxy.id));
    };

    const exitIpFallbackAdapters = new WeakSet<MuseAdapter>();
    const withExitIpFallback = (accountId: string, adapter: MuseAdapter): MuseAdapter => {
      if (exitIpFallbackAdapters.has(adapter)) return adapter;
      exitIpFallbackAdapters.add(adapter);
      const originalExitIp = adapter.exitIp.bind(adapter);
      adapter.exitIp = async () => {
        let cause: unknown = null;
        try {
          const result = await originalExitIp();
          if (result?.ip) return result;
          cause = new Error("exit IP was empty");
        } catch (error) {
          if (isProxyConnectionFailure(error)) throw error;
          cause = error;
        }
        return probeAccountExitIp(accountId, cause);
      };
      return adapter;
    };

    const adapterFor = (accountId: string): MuseAdapter =>
      withExitIpFallback(accountId, accounts!.adapter(accountId));
    const defaults: Settings = defaultSettings(paths.defaultLibrary);
    const coordinator = new Coordinator({
      repo,
      secretStore: () => vault.status(),
      media,
      adapterFor,
      workAdapterFor: (accountId, jobId) =>
        withExitIpFallback(accountId, accounts!.workAdapter(accountId, jobId)),
      releaseUiWork: (accountId, jobId) => accounts!.releaseWork(accountId, jobId),
      ui: accounts,
      vault,
      testProxy: async (proxyId) => {
        const proxy = repo!.getProxy(proxyId);
        if (!proxy) return { ok: false, error: "Proxy not found" };
        return probeProxy(proxy, coordRef!.proxyCreds(proxy.id));
      },
      emit,
      notify,
      log,
      diskFree,
      defaults,
      version: app.getVersion(),
      channelFor,
      dropChannel: (accountId) => {
        channels.get(accountId)?.close({ unloadPage: true });
        channels.delete(accountId);
      },
      uiPagesPerAccount: UI_MAX_RANGE.max,
      freeMemBytes: () => os.freemem(),
      ...staffHooks(() => staff),
    });
    coord = coordinator;
    coordRef = coordinator;

    const employeeStore = new EmployeeStore(repo);
    const employeeService = new EmployeeService(employeeStore, new BlobStore(paths.employees), {
      now: () => Date.now(),
      accounts: () => coordinator.accounts(),
      account: (accountId) => coordinator.account(accountId),
      files: (accountId, options) =>
        new MuseFiles(channelFor(accountId), {
          connect: async (signal) => void (await coordinator.exec.ensureConnected(accountId, signal)),
          wake: options?.wake,
        }),
      channelOpen: (accountId) => channels.get(accountId)?.isOpen() ?? false,
      useChannel: (accountId) => coordinator.exec.hold(accountId),
      hold: (accountId) => coordinator.holdForEmployee(accountId),
      emit,
      notify,
      log,
    });
    const taskService = new TaskService(
      employeeStore,
      employeeService,
      taskHost(coordinator, repo, {
        now: () => Date.now(),
        emit,
        notify,
        log,
      }),
    );
    employees = employeeService;
    tasks = taskService;
    staff = { employees: employeeService, tasks: taskService };

    media.cleanupOrphans(new Set(repo.jobsInStates(["downloading", "download_retry"]).map((job) => job.id)));

    const serviceBundle = new Services({
      repo,
      coord: coordinator,
      media,
      os: {
        trashItem: (file) => shell.trashItem(file),
        showItemInFolder: (file) => shell.showItemInFolder(file),
        openPath: (file) => shell.openPath(file),
        copyFileToClipboard,
      },
      emit,
      logFiles: () => fileLogger.files(),
      appInfo: () => ({
        version: app.getVersion(),
        electron: process.versions.electron,
        chrome: process.versions.chrome,
        os: `${process.platform} ${process.getSystemVersion()}`,
        arch: process.arch,
        secureVault: vault.secure,
        secretStore: vault.status(),
      }),
      apiInfo: () => api?.diagnostics() ?? {},
    });
    services = serviceBundle;

    const controller = new ApiController({
      repo,
      coord: coordinator,
      services: serviceBundle,
      staff,
      vault,
      emit,
      notify,
      log,
      subscribeJobs: (listener) => {
        jobBus.on("job", listener);
        return () => jobBus.off("job", listener);
      },
      version: app.getVersion(),
      binDir: path.join(paths.local, "bin"),
      tunnel: { fetch: (input, init) => net.fetch(input as string, init as RequestInit) },
    });
    api = controller;

    const shellOps: ShellOps = {
      minimize: () => hostWindow?.minimize(),
      toggleMaximize: () =>
        hostWindow?.isMaximized() ? hostWindow.unmaximize() : hostWindow?.maximize(),
      closeWindow: () => hostWindow?.close(),
      quit: (force) => {
        const running = coordinator.inFlightCount();
        if (running > 0 && !force) return { needsConfirm: true, running };
        log("warn", "app", "embedded quit ignored; close the Muse4AI tab instead");
        return { needsConfirm: false, running };
      },
      quitInfo: () => ({ running: coordinator.inFlightCount() }),
      openFileDialog: async (kind) => {
        const filters =
          kind === "batch"
            ? [{ name: "Prompt list", extensions: ["txt", "csv"] }]
            : kind === "image"
              ? [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp"] }]
              : kind === "chat"
                ? [{ name: "Attachments", extensions: ["csv", "txt", "md", "json", "pdf", "png", "jpg", "jpeg", "webp", "mp4"] }]
                : kind === "employee"
                  ? [{ name: "Employee package", extensions: ["zip"] }]
                  : [{ name: "Proxy list", extensions: ["txt", "csv"] }];
        const options: Electron.OpenDialogOptions = { properties: ["openFile"], filters };
        const result = hostWindow ? await dialog.showOpenDialog(hostWindow, options) : await dialog.showOpenDialog(options);
        return result.canceled ? null : result.filePaths[0] ?? null;
      },
      saveFileDialog: async (defaultName, extension) => {
        const safe = defaultName.replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ").trim() || `muse.${extension}`;
        const options: Electron.SaveDialogOptions = {
          defaultPath: path.join(app.getPath("documents"), safe),
          filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
        };
        const result = hostWindow ? await dialog.showSaveDialog(hostWindow, options) : await dialog.showSaveDialog(options);
        return result.canceled ? null : result.filePath ?? null;
      },
      pickDirectory: async () => {
        const options: Electron.OpenDialogOptions = {
          properties: ["openDirectory", "createDirectory"],
          defaultPath: coordinator.settings().libraryDir,
        };
        const result = hostWindow ? await dialog.showOpenDialog(hostWindow, options) : await dialog.showOpenDialog(options);
        return result.canceled ? null : result.filePaths[0] ?? null;
      },
      openPath: (file) => shell.openPath(file),
      showItemInFolder: (file) => shell.showItemInFolder(file),
      copyFile: copyFileToClipboard,
      setLoginItem: () => log("info", "app", "login item left to the host shell"),
      dataDir: () => paths.roaming,
      previewStart: (accountId) => accounts!.startPreview(accountId),
      previewStop: (accountId) => accounts!.stopPreview(accountId),
      showAccountWindow: (accountId, site) => accounts!.showTakeover(accountId, site ?? "muse"),
      flushEvents: () => {
        if (flushTimer) clearTimeout(flushTimer);
        flush();
      },
      metrics: () =>
        app.getAppMetrics().map((metric) => ({
          type: metric.type,
          name: metric.name ?? null,
          serviceName: metric.serviceName ?? null,
          pid: metric.pid,
          workingSetKb: metric.memory.workingSetSize,
          privateKb: metric.memory.privateBytes ?? null,
          cpu: metric.cpu.percentCPUUsage,
        })),
      showRoute: (route) => emit("navigate", { route }),
      openUrl: async (url) => {
        if (!/^https?:\/\//.test(url)) return;
        await shell.openExternal(url);
      },
      homeDir: () => app.getPath("home"),
    };

    const dispatcher = new IpcDispatcher(coordinator, serviceBundle, shellOps, {
      testMode: false,
      log,
      api: controller,
      startupPhases: () => ({ mounted: Math.round(process.uptime() * 1000) }),
      staff,
    });

    ipcMain.removeHandler("muse:cmd");
    ipcMain.handle("muse:cmd", async (event, command: unknown, input: unknown) => {
      const frameUrl = event.senderFrame?.url ?? "";
      if (event.sender !== owner || (frameUrl && !frameUrl.startsWith("app://bundle"))) {
        return { ok: false, error: "Forbidden", code: "forbidden" };
      }
      if (typeof command !== "string") {
        return { ok: false, error: "Unknown command", code: "unknown_command" };
      }
      return dispatcher.dispatch(command, input ?? {});
    });
    handlerInstalled = true;

    await coordinator.init({ deferSessionChecks: true });
    employeeService.recover();
    taskService.recover();
    try {
      applyLocale(coordinator.settings().language);
    } catch (error) {
      log("warn", "app", "locale setting unavailable", { error: String(error) });
    }
    try {
      await controller.init();
      const status = controller.status();
      if (status.error) log("warn", "api", "embedded API is degraded", { error: status.error });
    } catch (error) {
      log("warn", "api", "embedded API could not start", { error: String(error) });
    }

    timers.push(setInterval(() => emit("heartbeat", { t: Date.now() }), HEARTBEAT_MS));
    timers.push(
      setInterval(() => {
        employeeService.tick();
        taskService.tick();
      }, 5_000),
    );
    timers.push(
      setTimeout(() => {
        try {
          coordinator.revalidateSessions();
        } catch (error) {
          log("warn", "account", "session revalidation failed", { error: String(error) });
        }
      }, 5_000),
    );
    timers.push(setInterval(() => fileLogger.prune(), 6 * 3600_000));

    coreReady = true;
    log("info", "app", "embedded Muse4AI ready", {
      electron: process.versions.electron,
      dataDir: paths.roaming,
      rendererDir,
    });

    return {
      dispose,
      getStatus: () => {
        let apiStatus: { enabled: boolean; listening: boolean; port: number; error: string | null } | null = null;
        try {
          if (api) {
            const status = api.status();
            apiStatus = {
              enabled: status.enabled,
              listening: status.listening,
              port: status.port,
              error: status.error,
            };
          }
        } catch {
          apiStatus = null;
        }
        return {
          ready: coreReady,
          disposing: disposed,
          dataDir: paths.roaming,
          rendererDir,
          api: apiStatus,
        };
      },
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}
