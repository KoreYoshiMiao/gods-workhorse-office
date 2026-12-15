/**
 * AgentHub Mesh - embedded Happy Desktop local bridge server.
 *
 * This entry is bundled by `shell-electron/scripts/build-happy-embed.mjs` after
 * being copied next to the upstream main-process sources, so every import below
 * resolves against the real Happy Desktop workspace instead of a reimplementation.
 * It is a pure Node process: no `electron`, no `koffi`, no `usb`.
 *
 * What it serves on 127.0.0.1:
 *   - the built renderer (`renderer/`, SPA fallback to index.html);
 *   - `/__happy_local_happy_agent` - the exact HTTP bridge the browser-local
 *     renderer expects (`runtimeGet`, desktop config, `/v0/**` daemon proxy,
 *     terminal WebSocket upgrades);
 *   - `/__happy_agenthub_boot.js` - a same-origin boot script that skips the
 *     English welcome deck when `/v0/onboarding` already says `completed: true`;
 *   - `/__happy_agenthub_health` - AgentHub's own readiness probe.
 *
 * The daemon connection is the user's normal local happy-agent daemon, found
 * the same way the packaged desktop finds it (`HAPPY_HOME_DIR` / default home).
 * Nothing here starts or updates that daemon.
 *
 * It can also install the daemon, for a machine that has never run Happy:
 * `AGENTHUB_HAPPY_INSTALL_DAEMON=1` skips the HTTP server and runs the official
 * upstream installer (release lookup, resumable download, SHA-256 check, version
 * config), reporting one JSON line per step on stdout:
 *
 *   HAPPY_DAEMON_PROGRESS {"phase":"lookup|downloading|installing",...}
 *   HAPPY_DAEMON_INSTALLED {"version":"…","binaryPath":"…"}   (exit 0)
 *   HAPPY_DAEMON_INSTALL_ERROR {"code":"…","message":"…"}     (exit 1)
 */

import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join, normalize, resolve, sep } from "node:path";
import type { Duplex } from "node:stream";

import { DesktopConfigStore, desktopConfigPath } from "./desktopConfig";
import { happyAgentBinarySelect } from "./happyAgentBinaryConfig";
import { happyAgentBinaryPath, happyDaemonPaths } from "./happyAgentBinaryPaths";
import {
    HappyAgentDownloadError,
    happyAgentReleaseInstall,
    happyAgentReleaseLatest,
} from "./happyAgentRelease";
import {
    happyAgentDaemonConnectionUnavailable,
    type HappyAgentDaemonClient,
} from "./happyAgentDaemonClient";
import { happyAgentProxyHandle } from "./happyAgentProxyHandle";
import { happyAgentTerminalBridgeCreate, type HappyAgentTerminalBridge } from "./happyAgentTerminalBridge";
import { deviceBridgeHostCreate } from "./deviceBridgeHost";
import { localHappyAgentConnectorCreate } from "./localHappyAgent";

// Under CJS bundling Node supplies __dirname; the declaration keeps the module
// readable to a type checker that only knows ESM globals.
declare const __dirname: string;

/** The endpoint the renderer's browser-local bridge addresses. */
const ENDPOINT = "/__happy_local_happy_agent";
const HEALTH_ENDPOINT = "/__happy_agenthub_health";
const DEFAULT_PORT = 47882;
const HOST = "127.0.0.1";
/** Same ceiling as the development bridge the renderer is written against. */
const MAXIMUM_BRIDGE_BODY_BYTES = 3 * 1024 * 1024;
const META_MARKER = "happy-browser-local";
const ZH_SCRIPT = "/happy-zh-cn.js";
/**
 * Served from the renderer's own origin so the page CSP (`script-src 'self'`)
 * accepts it: a classic, parser-blocking script that runs before the app bundle
 * and can therefore settle `localStorage` before React reads the welcome state.
 */
const BOOT_SCRIPT = "/__happy_agenthub_boot.js";
/** The onboarding probe must never hold the first paint for longer than this. */
const ONBOARDING_PROBE_TIMEOUT_MS = 1500;
const MAXIMUM_ONBOARDING_BYTES = 64 * 1024;
const ONBOARDING_PATH = "/v0/onboarding";
/**
 * Where a Happy Desktop window remembers that its owner has been welcomed. The
 * plain key is the window this app opens (`desktopWelcomePersistence()`); the
 * suffixed ones are the per-connection variants of the same document.
 */
const WELCOME_KEYS = [
    "happy.welcome.v1",
    "happy.welcome.v1:local",
    "happy.welcome.v1:browser-local",
] as const;
/** Boot body for a machine that has not finished onboarding: a no-op comment. */
const BOOT_PENDING_JAVASCRIPT = "/* onboarding pending */\n";

/**
 * Boot body for a machine whose own happy-agent already answered
 * `onboarding.completed === true`: acknowledging the welcome deck is the one
 * piece of state a fresh renderer partition is missing, so it is written here
 * instead of asking the owner to click through an English first-run deck.
 */
function bootWelcomeJavaScript(): string {
    return `/* AgentHub Mesh: this machine already finished Happy onboarding. */
(function () {
    "use strict";
    try {
        var storage = window.localStorage;
        if (storage.getItem("happy.welcome.v1")) return;
        var record = JSON.stringify({ welcomeAcknowledged: true });
        var keys = ${JSON.stringify(WELCOME_KEYS)};
        for (var index = 0; index < keys.length; index += 1) {
            if (!storage.getItem(keys[index])) storage.setItem(keys[index], record);
        }
    } catch (error) {
        /* A storage-denied renderer simply keeps the welcome deck. */
    }
})();
`;
}

interface LocalRuntime {
    readonly connection: LocalHappyAgentConnectionLike;
}

/** Structural shape of the upstream connection, kept local to avoid a type cycle. */
interface LocalHappyAgentConnectionLike {
    readonly client: HappyAgentDaemonClient;
    readonly version: string;
    close(): void;
}

interface UsbStub {
    get(): { readonly available: false; readonly reason: string };
    subscribe(listener: () => void): () => void;
    open(busId: string): Promise<never>;
}

interface DesktopConfigRequest {
    readonly action?: string;
    readonly input?: unknown;
}

function log(message: string): void {
    try {
        process.stderr.write(`[happy-local] ${message}\n`);
    } catch {
        // stderr may already be gone during teardown.
    }
}

function debugEnabled(): boolean {
    return process.env.AGENTHUB_HAPPY_DEBUG === "1";
}

function debug(message: string): void {
    if (debugEnabled()) log(message);
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function rendererDirectory(): string {
    const configured = process.env.AGENTHUB_HAPPY_RENDERER_DIR?.trim();
    return configured && configured.length > 0 ? resolve(configured) : join(__dirname, "renderer");
}

/**
 * The built `index.html` must tell the renderer it is browser-local (a meta tag,
 * because the page CSP forbids inline scripts) and must load the Simplified
 * Chinese dictionary. The build injects both; this is the second, runtime
 * guarantee for a hand-assembled or older renderer directory.
 *
 * The welcome boot script is injected here, and only here: it must sit in the
 * document head *before* the application's module script so it runs while the
 * parser still owns the page (a module script is deferred, a classic one is not).
 */
function indexHtmlPatch(source: string): { readonly html: string; readonly injected: boolean } {
    let html = source;
    let injected = false;
    if (!html.includes(`name="${META_MARKER}"`) && !html.includes(`name=${META_MARKER}`)) {
        const meta = `<meta name="${META_MARKER}" content="1" />`;
        html = /<\/head>/iu.test(html) ? html.replace(/<\/head>/iu, `    ${meta}\n    </head>`) : `${meta}\n${html}`;
        injected = true;
    }
    if (!html.includes(`src="${ZH_SCRIPT}"`) && !html.includes(`src=${ZH_SCRIPT}`)) {
        const script = `<script defer src="${ZH_SCRIPT}"></script>`;
        html = /<\/head>/iu.test(html) ? html.replace(/<\/head>/iu, `    ${script}\n    </head>`) : `${html}\n${script}`;
        injected = true;
    }
    if (!html.includes(BOOT_SCRIPT)) {
        const script = `<script src="${BOOT_SCRIPT}"></script>`;
        const bundle = /<script[^>]*\btype=["']module["'][^>]*>/iu.exec(html);
        if (bundle && bundle.index >= 0) {
            html = `${html.slice(0, bundle.index)}${script}\n    ${html.slice(bundle.index)}`;
        } else if (/<\/head>/iu.test(html)) {
            html = html.replace(/<\/head>/iu, `    ${script}\n    </head>`);
        } else {
            html = `${script}\n${html}`;
        }
        injected = true;
    }
    return { html, injected };
}

const MIME_TYPES: Readonly<Record<string, string>> = {
    ".css": "text/css; charset=utf-8",
    ".html": "text/html; charset=utf-8",
    ".ico": "image/x-icon",
    ".jpeg": "image/jpeg",
    ".jpg": "image/jpeg",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".map": "application/json; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".otf": "font/otf",
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".ttf": "font/ttf",
    ".txt": "text/plain; charset=utf-8",
    ".wasm": "application/wasm",
    ".webp": "image/webp",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
};

function contentType(filePath: string): string {
    return MIME_TYPES[extname(filePath).toLowerCase()] ?? "application/octet-stream";
}

function writeJson(response: ServerResponse, status: number, body: unknown): void {
    const payload = JSON.stringify(body);
    response.writeHead(status, {
        "cache-control": "no-store",
        "content-type": "application/json; charset=utf-8",
        "content-length": Buffer.byteLength(payload),
        "x-content-type-options": "nosniff",
    });
    response.end(payload);
}

function writeText(response: ServerResponse, status: number, text: string): void {
    response.writeHead(status, {
        "cache-control": "no-store",
        "content-type": "text/plain; charset=utf-8",
        "x-content-type-options": "nosniff",
    });
    response.end(text);
}

function writeJavaScript(response: ServerResponse, body: string, method: string): void {
    response.writeHead(200, {
        "cache-control": "no-store",
        "content-type": "text/javascript; charset=utf-8",
        "content-length": Buffer.byteLength(body),
        "x-content-type-options": "nosniff",
    });
    response.end(method === "HEAD" ? undefined : body);
}

async function bodyRead(request: IncomingMessage): Promise<string> {
    let body = "";
    for await (const chunk of request) {
        body += chunk;
        if (body.length > MAXIMUM_BRIDGE_BODY_BYTES) {
            throw new Error("The request body is too large.");
        }
    }
    return body;
}

async function desktopConfigActionHandle(
    action: string,
    input: unknown,
    store: () => Promise<DesktopConfigStore>,
): Promise<{ readonly handled: boolean; readonly value?: unknown }> {
    switch (action) {
        case "desktopConfigGet":
            return { handled: true, value: (await store()).get() };
        case "desktopConfigWrite":
            await (await store()).write(input as never);
            return { handled: true, value: undefined };
        case "desktopConfigUpdate":
            if (
                typeof input !== "object" ||
                input === null ||
                !("previous" in input) ||
                !("next" in input)
            ) {
                throw new Error("Desktop config update requires previous and next snapshots.");
            }
            await (await store()).update((input as { previous: never }).previous, (input as { next: never }).next);
            return { handled: true, value: undefined };
        default:
            return { handled: false };
    }
}

/** The desktop-config file the renderer edits; overridable for an isolated host. */
function desktopConfigFile(): string {
    const configured = process.env.AGENTHUB_HAPPY_DESKTOP_CONFIG?.trim();
    return configured && configured.length > 0 ? resolve(configured) : desktopConfigPath();
}

function usbStub(): UsbStub {
    return {
        get: () => ({
            available: false as const,
            reason: "USB passthrough is not available in the embedded Happy build.",
        }),
        subscribe: () => () => undefined,
        open: async (busId: string): Promise<never> => {
            throw new Error(`USB passthrough is not available for device ${busId}.`);
        },
    };
}

function hostAllowed(hostHeader: string | undefined, port: number): boolean {
    if (!hostHeader) return true;
    const value = hostHeader.trim().toLowerCase();
    return (
        value === `${HOST}:${port}` ||
        value === `localhost:${port}` ||
        value === `[::1]:${port}`
    );
}

function originAllowed(originHeader: string | undefined, port: number): boolean {
    if (!originHeader) return true;
    const value = originHeader.trim().toLowerCase();
    return value === `http://${HOST}:${port}` || value === `http://localhost:${port}`;
}

async function readRendererIndex(
    directory: string,
): Promise<{ readonly html: string; readonly file: string; readonly injected: boolean } | undefined> {
    const file = join(directory, "index.html");
    try {
        const source = await readFile(file, "utf8");
        const patched = indexHtmlPatch(source);
        return { file, html: patched.html, injected: patched.injected };
    } catch (error) {
        log(`renderer index unavailable at ${file}: ${errorMessage(error)}`);
        return undefined;
    }
}

/** Streams one file, guarding against escaping the renderer directory. */
async function serveFile(
    response: ServerResponse,
    directory: string,
    relativePath: string,
    method: string,
): Promise<boolean> {
    const base = resolve(directory);
    const target = resolve(base, `.${sep}${relativePath}`);
    if (target !== base && !target.startsWith(base.endsWith(sep) ? base : `${base}${sep}`)) {
        return false;
    }
    let info: Awaited<ReturnType<typeof stat>>;
    try {
        info = await stat(target);
    } catch {
        return false;
    }
    if (!info.isFile()) return false;

    const immutable = relativePath.replace(/\\/gu, "/").startsWith("assets/");
    response.writeHead(200, {
        "cache-control": immutable ? "public, max-age=31536000, immutable" : "no-store",
        "content-length": info.size,
        "content-type": contentType(target),
        "x-content-type-options": "nosniff",
    });
    if (method === "HEAD") {
        response.end();
        return true;
    }
    await new Promise<void>((settle) => {
        let done = false;
        const finish = (): void => {
            if (done) return;
            done = true;
            settle();
        };
        const stream = createReadStream(target);
        stream.on("error", () => {
            if (!response.headersSent) response.writeHead(500);
            response.end();
            finish();
        });
        stream.on("close", finish);
        response.on("close", finish);
        stream.pipe(response);
    });
    return true;
}

const INSTALL_PROGRESS_MARKER = "HAPPY_DAEMON_PROGRESS";
const INSTALLED_MARKER = "HAPPY_DAEMON_INSTALLED";
const INSTALL_ERROR_MARKER = "HAPPY_DAEMON_INSTALL_ERROR";

type InstallPhase = "lookup" | "downloading" | "installing";

interface InstallEventExtra {
    readonly percent?: number;
    readonly receivedBytes?: number;
    readonly totalBytes?: number;
}

/**
 * One line of machine-readable progress on stdout. The shell parses these
 * lines; nothing here is written into the HTTP server's own output.
 */
function installEventWrite(marker: string, payload: Record<string, unknown>): void {
    try {
        process.stdout.write(`${marker} ${JSON.stringify(payload)}\n`);
    } catch {
        // The installing shell may already be gone; the failure is reported by
        // the exit code instead.
    }
}

function installPercent(receivedBytes: number, totalBytes: number): number {
    if (!Number.isFinite(totalBytes) || totalBytes <= 0) return 0;
    const ratio = (receivedBytes / totalBytes) * 100;
    return Math.max(0, Math.min(100, Math.round(ratio)));
}

/**
 * The first-run installer. Pure Node, cross-platform, and the same code path
 * the upstream packaged desktop uses: it resolves the latest stable release for
 * this OS/architecture, downloads the archive with resume and a SHA-256 check,
 * unpacks `happy-agent(.exe)` into `<happy home>/dist/version/<version>/`, and
 * records that version in `dist/config.json`.
 *
 * The archive is roughly 100 MB, so progress is emitted on a coarse cadence
 * rather than for every chunk; the shell only redraws a progress bar.
 */
async function happyDaemonInstallRun(): Promise<number> {
    const paths = happyDaemonPaths();
    let version = "";
    let totalBytes = 0;
    let receivedBytes = 0;
    let installing = false;
    let lastPercent = -1;
    let lastEmittedAt = 0;

    const emit = (phase: InstallPhase, message: string, extra: InstallEventExtra = {}): void => {
        installEventWrite(INSTALL_PROGRESS_MARKER, {
            phase,
            version,
            message,
            receivedBytes: extra.receivedBytes ?? receivedBytes,
            totalBytes: extra.totalBytes ?? totalBytes,
            percent: extra.percent ?? installPercent(receivedBytes, totalBytes),
        });
    };

    try {
        emit("lookup", "正在查询官方 Happy Agent 最新稳定版…");
        const release = await happyAgentReleaseLatest({ catalog: "latest" });
        version = release.version;
        totalBytes = release.asset.size;
        receivedBytes = 0;
        lastEmittedAt = Date.now();
        emit("downloading", `开始下载 Happy Agent ${version}（官方 GitHub 发布源）…`, { percent: 0 });

        const binary = await happyAgentReleaseInstall(release, paths, {
            onStatus: (message: string) => {
                if (installing) return;
                // The upstream status sentence is only worth surfacing when it
                // means waiting on another installer; ordinary progress already
                // arrives through onProgress below.
                if (/waiting/iu.test(message)) {
                    emit("downloading", "另一个进程正在写入 Happy Agent，等待其完成…");
                }
            },
            onProgress: (progress) => {
                receivedBytes = progress.receivedBytes;
                if (progress.totalBytes > 0) totalBytes = progress.totalBytes;
                if (!installing && totalBytes > 0 && receivedBytes >= totalBytes) {
                    installing = true;
                    lastPercent = 100;
                    emit("installing", "下载完成，正在校验 SHA-256 并解压安装…", {
                        percent: 100,
                    });
                    return;
                }
                if (installing) return;
                const percent = installPercent(receivedBytes, totalBytes);
                const now = Date.now();
                if (percent === lastPercent && now - lastEmittedAt < 250) return;
                lastPercent = percent;
                lastEmittedAt = now;
                emit("downloading", `正在下载 Happy Agent ${version}…`, { percent });
            },
        });

        if (!installing) {
            emit(
                "installing",
                receivedBytes > 0
                    ? "正在写入版本配置并确认安装…"
                    : "本机已安装该版本，正在写入版本配置…",
                { percent: 100 },
            );
        }
        const binaryPath = binary?.path ?? happyAgentBinaryPath(paths, version);
        installEventWrite(INSTALLED_MARKER, {
            version: binary?.version ?? version,
            binaryPath,
        });
        return 0;
    } catch (error) {
        const code = error instanceof HappyAgentDownloadError ? error.code : "install_failed";
        installEventWrite(INSTALL_ERROR_MARKER, { code, message: errorMessage(error) });
        return 1;
    }
}

async function main(): Promise<void> {
    // First-run installer mode: no HTTP listener, no renderer, one exit code.
    if (process.env.AGENTHUB_HAPPY_INSTALL_DAEMON === "1") {
        const code = await happyDaemonInstallRun();
        // Let the last stdout line reach the parent before the process leaves.
        await new Promise<void>((settle) => process.stdout.write("", () => settle()));
        process.exit(code);
    }

    // Load-time self test used by the build script: reaching this point proves
    // every upstream module evaluated in plain Node, without electron/koffi/usb.
    if (process.env.AGENTHUB_HAPPY_SELFTEST === "1") {
        const probe = deviceBridgeHostCreate({ usb: usbStub() });
        await probe.close();
        const terminalsProbe = happyAgentTerminalBridgeCreate({
            client: async () => ({}) as never,
        });
        terminalsProbe.close();
        // Prove the official installer modules are in this bundle and expose
        // their real API — still with no electron, koffi or usb loaded.
        const installPaths = happyDaemonPaths();
        const installProbe = happyAgentBinaryPath(installPaths, "9.9.9");
        const installerReady =
            typeof happyAgentReleaseLatest === "function" &&
            typeof happyAgentReleaseInstall === "function" &&
            typeof happyAgentBinarySelect === "function" &&
            typeof HappyAgentDownloadError === "function" &&
            /happy-agent(?:\.exe)?$/u.test(installProbe);
        if (!installerReady) {
            throw new Error("The official Happy Agent installer modules are missing from this bundle.");
        }
        process.stdout.write(
            `HAPPY_LOCAL_SELFTEST install ${JSON.stringify({
                binary: installProbe.split(/[\\/]/u).pop(),
            })}\n`,
        );
        process.stdout.write("HAPPY_LOCAL_SELFTEST ok\n");
        process.exit(0);
    }

    const directory = rendererDirectory();
    const index = await readRendererIndex(directory);
    if (index) debug(`renderer index: ${index.file} (injected=${String(index.injected)})`);

    // Created lazily: the desktop config is only touched by a config action, and
    // a shutdown of a bridge that never served one must not create the file.
    let desktopConfigPending: Promise<DesktopConfigStore> | undefined;
    const desktopConfigTask = (): Promise<DesktopConfigStore> => {
        desktopConfigPending ??= DesktopConfigStore.create(desktopConfigFile());
        return desktopConfigPending;
    };

    // One daemon connection, memoized exactly like the upstream development
    // bridge: dropped as soon as a route reports it is unreachable, so a daemon
    // restart heals on the next health probe rather than serving 503 forever.
    let runtimeTask: Promise<LocalRuntime> | undefined;
    const runtime = (): Promise<LocalRuntime> => {
        if (runtimeTask) return runtimeTask;
        const task: Promise<LocalRuntime> = localHappyAgentConnectorCreate({
            debug: (message) => debug(message),
        })
            .connect()
            .then((connection) => ({ connection: connection as LocalHappyAgentConnectionLike }));
        void task.catch(() => {
            if (runtimeTask === task) runtimeTask = undefined;
        });
        runtimeTask = task;
        return task;
    };
    const runtimeInvalidate = (error: unknown, expected?: Promise<LocalRuntime>): void => {
        if (!happyAgentDaemonConnectionUnavailable(error)) return;
        if (expected !== undefined && runtimeTask !== expected) return;
        const stale = runtimeTask;
        runtimeTask = undefined;
        void stale?.then(
            ({ connection }) => connection.close(),
            () => undefined,
        );
    };

    // Onboarding completion is monotonic for a machine, so the one positive
    // answer is remembered and the boot script never probes again. Everything
    // else stays uncached: a daemon that starts a moment later still turns the
    // welcome deck back on for a machine that has not been set up.
    let onboardingComplete = false;
    const onboardingProbe = async (): Promise<boolean> => {
        if (onboardingComplete) return true;
        let stream: (NodeJS.ReadableStream & { destroy?: () => void }) | undefined;
        let drained = false;
        let timedOut = false;
        let pending: Promise<LocalRuntime> | undefined;
        const timeout = new Promise<never>((_resolve, reject) => {
            const timer = setTimeout(() => {
                timedOut = true;
                reject(new Error("the onboarding probe timed out"));
            }, ONBOARDING_PROBE_TIMEOUT_MS);
            if (typeof timer.unref === "function") timer.unref();
        });
        try {
            pending = runtime();
            const active = await Promise.race([pending, timeout]);
            const request = active.connection.client.rawRequest({
                method: "GET",
                path: ONBOARDING_PATH,
            });
            // An answer that arrives after the timeout already lost the race
            // would otherwise leave a daemon socket open with nobody reading it.
            void request.then(
                (late) => {
                    if (!timedOut) return;
                    try {
                        late.body.destroy();
                    } catch {
                        // Already closed.
                    }
                },
                () => undefined,
            );
            const answer = await Promise.race([request, timeout]);
            stream = answer.body as unknown as NodeJS.ReadableStream & { destroy?: () => void };
            if (answer.statusCode < 200 || answer.statusCode >= 300) return false;
            let text = "";
            for await (const chunk of answer.body) {
                text += Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
                if (text.length > MAXIMUM_ONBOARDING_BYTES) break;
            }
            drained = true;
            const parsed: unknown = JSON.parse(text);
            const completed =
                typeof parsed === "object" &&
                parsed !== null &&
                (parsed as { completed?: unknown }).completed === true;
            if (completed) onboardingComplete = true;
            return completed;
        } catch (error) {
            runtimeInvalidate(error, pending);
            debug(`onboarding probe failed: ${errorMessage(error)}`);
            return false;
        } finally {
            if (!drained) {
                try {
                    stream?.destroy?.();
                } catch {
                    // The daemon connection may already be gone.
                }
            }
        }
    };

    let port = 0;
    let origin = "";
    // Built only once the loopback origin is known: the terminal bridge pins
    // that exact origin and host into every upgrade it accepts.
    let terminals: HappyAgentTerminalBridge | undefined;
    const deviceBridges = deviceBridgeHostCreate({ usb: usbStub() });

    const server = createServer((request, response) => {
        void handleHttp(request, response).catch((error: unknown) => {
            log(`request failed: ${errorMessage(error)}`);
            if (!response.headersSent) writeText(response, 500, "Internal error.");
            else response.end();
        });
    });

    async function handleHttp(request: IncomingMessage, response: ServerResponse): Promise<void> {
        const method = (request.method ?? "GET").toUpperCase();
        const url = new URL(request.url ?? "/", origin || `http://${HOST}`);
        if (!hostAllowed(request.headers.host, port)) {
            writeText(response, 403, "Forbidden");
            return;
        }
        // Loopback CSRF guard: a page on another origin may not drive this
        // bridge even though the browser can technically reach 127.0.0.1.
        if (!originAllowed(request.headers.origin, port)) {
            writeText(response, 403, "Forbidden");
            return;
        }

        const path = url.pathname;

        if (path === HEALTH_ENDPOINT) {
            await handleHealth(response);
            return;
        }

        // The renderer's same-origin boot script: acknowledges the welcome deck
        // only when this machine's own happy-agent reports a finished onboarding.
        if (path === BOOT_SCRIPT) {
            if (method !== "GET" && method !== "HEAD") {
                writeText(response, 405, "Method not allowed.");
                return;
            }
            const completed = await onboardingProbe();
            writeJavaScript(
                response,
                completed ? bootWelcomeJavaScript() : BOOT_PENDING_JAVASCRIPT,
                method,
            );
            return;
        }

        // The exact endpoint is the renderer's capability bridge; everything
        // under it is a Happy Agent or desktop-local route.
        if (path === ENDPOINT && method === "POST") {
            await handleBridgeAction(request, response);
            return;
        }
        if (path === ENDPOINT || path.startsWith(`${ENDPOINT}/`)) {
            let pending: Promise<LocalRuntime> | undefined;
            try {
                pending = runtime();
                const active = await pending;
                deviceBridges.clientSet(active.connection.client as never);
                const bridgePath = path.slice(ENDPOINT.length) || "/";
                const handled = await happyAgentProxyHandle({
                    client: active.connection.client,
                    deviceBridges,
                    method,
                    path: bridgePath,
                    query: url.searchParams,
                    request,
                    response,
                    onConnectionError: (error) => runtimeInvalidate(error, pending),
                });
                if (!handled && !response.headersSent) writeText(response, 404, "Not found.");
            } catch (error) {
                runtimeInvalidate(error, pending);
                if (!response.headersSent) writeJson(response, 503, { error: errorMessage(error) });
            }
            return;
        }

        if (method !== "GET" && method !== "HEAD") {
            writeText(response, 405, "Method not allowed.");
            return;
        }

        const requested = (() => {
            try {
                return decodeURIComponent(path);
            } catch {
                return path;
            }
        })();
        const normalized = normalize(requested).replace(/^([/\\])+/, "");
        const isIndex = requested === "/" || requested === "" || normalized === "index.html";

        if (!isIndex && normalized.length > 0) {
            if (await serveFile(response, directory, normalized, method)) return;
        }

        // SPA fallback: a route (no file extension) renders the app, not a 404.
        const extension = extname(normalized);
        if ((extension === "" || extension === ".html") && index) {
            const payload = Buffer.from(index.html, "utf8");
            response.writeHead(200, {
                "cache-control": "no-store",
                "content-length": payload.byteLength,
                "content-type": "text/html; charset=utf-8",
                "x-content-type-options": "nosniff",
            });
            response.end(method === "HEAD" ? undefined : payload);
            return;
        }
        writeText(response, 404, "Not found.");
    }

    async function handleHealth(response: ServerResponse): Promise<void> {
        let daemon: Record<string, unknown> = { reachable: false, message: "not probed" };
        try {
            const active = await Promise.race([
                runtime(),
                new Promise<never>((_resolve, reject) =>
                    setTimeout(() => reject(new Error("daemon probe timed out")), 2500).unref(),
                ),
            ]);
            daemon = {
                reachable: true,
                version: active.connection.version,
            };
        } catch (error) {
            daemon = { reachable: false, message: errorMessage(error) };
        }
        writeJson(response, 200, {
            service: "agenthub-happy-local",
            status: "ok",
            host: HOST,
            port,
            url: origin + "/",
            pid: process.pid,
            uptimeMs: Math.round(process.uptime() * 1000),
            node: process.version,
            bridgeEndpoint: ENDPOINT,
            endpoints: {
                health: HEALTH_ENDPOINT,
                api: ENDPOINT,
                boot: BOOT_SCRIPT,
                terminal: `${ENDPOINT}/terminal`,
            },
            renderer: {
                directory,
                indexReady: Boolean(index),
                injectedAtRuntime: Boolean(index?.injected),
            },
            daemon,
        });
    }

    async function handleBridgeAction(
        request: IncomingMessage,
        response: ServerResponse,
    ): Promise<void> {
        try {
            const body = JSON.parse(await bodyRead(request)) as DesktopConfigRequest;
            // Desktop config is machine-local, so it is answered before the
            // daemon connection is required.
            const config = await desktopConfigActionHandle(
                body.action ?? "",
                body.input,
                desktopConfigTask,
            );
            if (config.handled) {
                writeJson(response, 200, { value: config.value });
                return;
            }
            const active = await runtime();
            if (body.action !== "runtimeGet") {
                throw new Error("The browser development bridge action is unsupported.");
            }
            writeJson(response, 200, {
                value: {
                    activeTarget: {
                        authentication: "happyAgent",
                        detail: "Normal local Happy Agent daemon",
                        id: "browser-local",
                        kind: "local",
                        label: "Local browser",
                        mode: "local",
                        happyAgentVersion: active.connection.version,
                        happyAgentHttpUrl: ENDPOINT,
                    },
                    activeTargetId: "browser-local",
                    connectionId: 1,
                    mode: "local",
                    phase: "ready",
                    targets: [],
                    update: { status: "idle" },
                },
            });
        } catch (error) {
            writeJson(response, 400, { error: errorMessage(error) });
        }
    }

    server.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
        try {
            if (terminals?.upgrade(request, socket, head)) return;
        } catch (error) {
            log(`terminal upgrade failed: ${errorMessage(error)}`);
            socket.destroy();
            return;
        }
        socket.end("HTTP/1.1 404 Not Found\r\nconnection: close\r\n\r\n");
    });

    const preferred = Number.parseInt(process.env.AGENTHUB_HAPPY_LOCAL_PORT ?? "", 10);
    const preferredPort =
        Number.isInteger(preferred) && preferred >= 0 && preferred <= 65535
            ? preferred
            : DEFAULT_PORT;

    let listening = false;
    try {
        await new Promise<void>((settle, reject) => {
            const onError = (error: NodeJS.ErrnoException): void => {
                server.off("listening", onListening);
                reject(error);
            };
            const onListening = (): void => {
                server.off("error", onError);
                settle();
            };
            server.once("listening", onListening);
            server.once("error", onError);
            server.listen(preferredPort, HOST);
        });
        listening = true;
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (preferredPort !== 0 && code === "EADDRINUSE") {
            log(`port ${String(preferredPort)} is in use, falling back to a random free port`);
            await new Promise<void>((settle, reject) => {
                const onError = (failure: unknown): void => reject(failure);
                server.once("error", onError);
                server.listen(0, HOST, () => {
                    server.off("error", onError);
                    settle();
                });
            });
            listening = true;
        } else {
            throw error;
        }
    }
    if (!listening) throw new Error("The local Happy server did not start.");
    port = (server.address() as AddressInfo).port;
    origin = `http://${HOST}:${port}`;
    terminals = happyAgentTerminalBridgeCreate({
        allowedOrigin: origin,
        client: () => runtime().then(({ connection }) => connection.client),
        expectedHost: () => `${HOST}:${port}`,
        prefix: ENDPOINT,
    });

    // The renderer's runtime bridge probes health; announce the address the
    // shell should load, in one parseable line on stdout.
    process.stdout.write(`HAPPY_LOCAL_READY ${JSON.stringify({ port, url: `${origin}/` })}\n`);
    log(`serving ${directory} at ${origin}/ (daemon bridge ${ENDPOINT})`);

    let shuttingDown = false;
    const shutdown = async (reason: string): Promise<void> => {
        if (shuttingDown) return;
        shuttingDown = true;
        log(`shutting down (${reason})`);
        try {
            await new Promise<void>((settle) => {
                const timer = setTimeout(() => {
                    try {
                        server.closeAllConnections();
                    } catch {
                        // Older runtimes lack it; close() alone is enough.
                    }
                    settle();
                }, 1500);
                timer.unref();
                server.close(() => {
                    clearTimeout(timer);
                    settle();
                });
                try {
                    server.closeAllConnections();
                } catch {
                    // Ignore: connections are force-closed only when available.
                }
            });
        } catch {
            // Ignore teardown errors.
        }
        try {
            terminals?.close();
        } catch {
            // Ignore.
        }
        try {
            await deviceBridges.close();
        } catch {
            // Ignore.
        }
        try {
            if (desktopConfigPending) await desktopConfigPending.then((store) => store.close());
        } catch {
            // The store may never have opened.
        }
        try {
            const active = runtimeTask;
            runtimeTask = undefined;
            await active?.then(({ connection }) => connection.close());
        } catch {
            // Ignore.
        }
        process.exit(0);
    };

    process.on("SIGINT", () => void shutdown("SIGINT"));
    process.on("SIGTERM", () => void shutdown("SIGTERM"));
    process.on("disconnect", () => void shutdown("parent disconnected"));
    process.on("message", (message: unknown) => {
        if (
            typeof message === "object" &&
            message !== null &&
            (message as { type?: unknown }).type === "agenthub-happy-shutdown"
        ) {
            void shutdown("host request");
        }
    });
    process.on("uncaughtException", (error) => log(`uncaught exception: ${errorMessage(error)}`));
    process.on("unhandledRejection", (error) => log(`unhandled rejection: ${errorMessage(error)}`));
}

void main().catch((error: unknown) => {
    log(`fatal: ${errorMessage(error)}`);
    process.exit(1);
});
