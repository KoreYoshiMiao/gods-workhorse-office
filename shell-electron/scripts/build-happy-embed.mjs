#!/usr/bin/env node
/**
 * Builds the embedded, source-level Happy Desktop integration for AgentHub Mesh.
 *
 *  1. Resolve the upstream checkout: HAPPY_SRC_DIR, else shell-electron/.cache/happy-desktop,
 *     cloned shallowly from https://github.com/slopus/happy-desktop.git when absent.
 *  2. `pnpm install --ignore-scripts` when the workspace has no node_modules
 *     (no native builds, no Electron binary download).
 *  3. Build the browser-local renderer with `VITE_HAPPY_BROWSER_LOCAL=1 vite build`
 *     into shell-electron/embedded/happy/renderer, then inject the
 *     `happy-browser-local` meta tag and the Simplified Chinese dictionary.
 *  4. Bundle modules/happy-embed/local-server-entry.ts (temporarily placed beside
 *     the upstream main-process sources so its imports resolve) into one
 *     self-contained CJS file with esbuild, then smoke-load it in plain Node.
 *  5. Write shell-electron/embedded/happy/meta.json.
 *
 * No machine-specific path is ever written into this repository: the upstream
 * location always comes from HAPPY_SRC_DIR or the ignored .cache directory.
 */

import { spawn } from "node:child_process";
import { copyFile, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const shellRoot = resolve(scriptDirectory, "..");
const repoRoot = resolve(shellRoot, "..");
const embedRoot = join(shellRoot, "embedded", "happy");
const rendererOut = join(embedRoot, "renderer");
const serverOut = join(embedRoot, "happy-local-server.cjs");
const metaFile = join(embedRoot, "meta.json");
const cacheRoot = join(shellRoot, ".cache");
const defaultSourceDirectory = join(cacheRoot, "happy-desktop");
const upstreamUrl = "https://github.com/slopus/happy-desktop.git";
const workspaceName = "happy-desktop-workspace";
const entrySource = join(shellRoot, "modules", "happy-embed", "local-server-entry.ts");
const zhCnSource = join(repoRoot, "patches", "happy-zh-cn", "happy-zh-cn.js");
const ESBUILD_VERSION = "0.25.12";
const META_MARKER = "happy-browser-local";
const ZH_SCRIPT = "/happy-zh-cn.js";

const flags = new Set(process.argv.slice(2));
const optionValue = (name) => {
    const prefix = `${name}=`;
    const inline = process.argv.slice(2).find((argument) => argument.startsWith(prefix));
    if (inline) return inline.slice(prefix.length);
    const index = process.argv.indexOf(name);
    if (index >= 0 && process.argv[index + 1] && !process.argv[index + 1].startsWith("-")) {
        return process.argv[index + 1];
    }
    return undefined;
};

if (flags.has("--help") || flags.has("-h")) {
    process.stdout.write(
        [
            "Usage: node shell-electron/scripts/build-happy-embed.mjs [options]",
            "",
            "  --src <dir>        Upstream happy-desktop checkout (default: $HAPPY_SRC_DIR",
            "                     or shell-electron/.cache/happy-desktop)",
            "  --skip-install     Never run pnpm install",
            "  --skip-renderer    Reuse an existing renderer build",
            "  --force            Rebuild even when outputs look current",
            "",
        ].join("\n"),
    );
    process.exit(0);
}

function log(message) {
    process.stdout.write(`[build:happy] ${message}\n`);
}

function warn(message) {
    process.stderr.write(`[build:happy] WARN ${message}\n`);
}

class BuildError extends Error {}

function fail(message) {
    throw new BuildError(message);
}

function displayPath(target) {
    const rel = relative(repoRoot, target);
    return rel.startsWith("..") || rel === "" ? target : rel.split("\\").join("/");
}

async function exists(target) {
    try {
        await stat(target);
        return true;
    } catch {
        return false;
    }
}

function spawnRun(command, args, options = {}) {
    return new Promise((resolvePromise, rejectPromise) => {
        const child = spawn(command, args, {
            cwd: options.cwd,
            env: { ...process.env, ...options.env },
            shell: options.shell ?? false,
            stdio: options.stdio ?? "inherit",
            windowsHide: true,
        });
        let stdout = "";
        let stderr = "";
        if (child.stdout) child.stdout.on("data", (chunk) => (stdout += chunk));
        if (child.stderr) child.stderr.on("data", (chunk) => (stderr += chunk));
        child.on("error", rejectPromise);
        child.on("close", (code, signal) => {
            resolvePromise({ code: code ?? (signal ? 1 : 0), signal, stdout, stderr });
        });
    });
}

function tail(text, lines = 25) {
    return String(text || "")
        .trim()
        .split(/\r?\n/u)
        .slice(-lines)
        .join("\n");
}

async function runChecked(label, command, args, options = {}) {
    log(`${label}: ${command} ${args.join(" ")}`);
    const result = await spawnRun(command, args, { ...options, stdio: options.capture ? ["ignore", "pipe", "pipe"] : "inherit" });
    if (result.code !== 0) {
        const detail = options.capture ? tail(`${result.stdout}\n${result.stderr}`) : "";
        fail(`${label} failed (exit ${result.code})${detail ? `:\n${detail}` : ""}`);
    }
    return result;
}

async function sourceResolve() {
    const requested = optionValue("--src") ?? process.env.HAPPY_SRC_DIR?.trim();
    const directory = resolve(requested && requested.length > 0 ? requested : defaultSourceDirectory);

    if (!(await exists(directory))) {
        if (flags.has("--skip-clone")) fail(`Upstream source not found at ${displayPath(directory)}.`);
        log(`upstream source missing, cloning into ${displayPath(directory)}`);
        await mkdir(dirname(directory), { recursive: true });
        await runChecked("git clone", "git", ["clone", "--depth", "1", upstreamUrl, directory]);
    }

    const manifestPath = join(directory, "package.json");
    const electronPackage = join(directory, "packages", "happy-desktop-electron");
    if (!(await exists(manifestPath)) || !(await exists(electronPackage))) {
        fail(
            `${displayPath(directory)} is not a happy-desktop checkout. ` +
                "Point HAPPY_SRC_DIR at slopus/happy-desktop (with packages/happy-desktop-electron).",
        );
    }
    let manifest;
    try {
        manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    } catch (error) {
        fail(`Cannot read ${displayPath(manifestPath)}: ${error?.message ?? error}`);
    }
    if (manifest?.name !== workspaceName) {
        warn(`unexpected workspace name "${manifest?.name ?? ""}", expected "${workspaceName}"`);
    }
    return { directory, manifest, electronPackage };
}

async function dependenciesEnsure(source) {
    const modules = join(source.directory, "node_modules");
    const viteEntry = join(modules, "vite", "bin", "vite.js");
    if (await exists(viteEntry)) return { installed: false, viteEntry };
    if (flags.has("--skip-install")) fail("Upstream dependencies are missing and --skip-install was given.");

    log("installing upstream workspace dependencies (pnpm install --ignore-scripts)");
    const pnpm = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
    await runChecked(
        "pnpm install",
        pnpm,
        ["install", "--ignore-scripts", "--reporter=append-only"],
        {
            cwd: source.directory,
            shell: process.platform === "win32",
            env: {
                // Never build native modules or fetch the Electron binary here.
                ELECTRON_SKIP_BINARY_DOWNLOAD: "1",
                npm_config_ignore_scripts: "true",
                PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: "1",
                HUSKY: "0",
            },
        },
    );
    if (!(await exists(viteEntry))) {
        const packageVite = join(source.electronPackage, "node_modules", "vite", "bin", "vite.js");
        if (!(await exists(packageVite))) fail("pnpm install finished but vite is still missing.");
        return { installed: true, viteEntry: packageVite };
    }
    return { installed: true, viteEntry };
}

async function rendererBuild(source, viteEntry) {
    if (flags.has("--skip-renderer")) {
        if (!(await exists(join(rendererOut, "index.html")))) fail("--skip-renderer given but no renderer build exists.");
        log("reusing existing renderer build");
        return { built: false };
    }

    await rm(rendererOut, { recursive: true, force: true });
    await mkdir(rendererOut, { recursive: true });

    // The optional artifact-code bundle the desktop serves to artifact previews.
    // Best effort: a preview-only asset must never block the embedded shell.
    if (process.env.HAPPY_SKIP_ARTIFACT_CODE !== "1") {
        const uiDirectory = join(source.directory, "packages", "happy-desktop-ui");
        const artifactConfig = join(uiDirectory, "vite.artifact-code.config.ts");
        if (await exists(artifactConfig)) {
            try {
                await runChecked(
                    "artifact-code build",
                    process.execPath,
                    [
                        viteEntry,
                        "build",
                        "--config",
                        artifactConfig,
                        "--outDir",
                        join(embedRoot, "artifact-code"),
                        "--emptyOutDir",
                    ],
                    {
                        cwd: uiDirectory,
                        capture: true,
                        env: { VITE_HAPPY_BROWSER_LOCAL: "1", NODE_ENV: "production" },
                    },
                );
            } catch (error) {
                warn(`artifact-code build skipped: ${error?.message ?? error}`);
            }
        }
    }

    await runChecked(
        "renderer build",
        process.execPath,
        [viteEntry, "build", "--base=/", "--outDir", rendererOut, "--emptyOutDir"],
        {
            cwd: source.electronPackage,
            env: {
                VITE_HAPPY_BROWSER_LOCAL: "1",
                NODE_ENV: "production",
            },
        },
    );

    const indexPath = join(rendererOut, "index.html");
    if (!(await exists(indexPath))) fail("vite build produced no renderer/index.html.");
    let html = await readFile(indexPath, "utf8");
    if (!new RegExp(`name=["']?${META_MARKER}`, "u").test(html)) {
        const tag = `<meta name="${META_MARKER}" content="1" />`;
        html = /<\/head>/iu.test(html)
            ? html.replace(/<\/head>/iu, `    ${tag}\n    </head>`)
            : `${tag}\n${html}`;
    }
    if (!html.includes(`src="${ZH_SCRIPT}"`) && !html.includes(`src=${ZH_SCRIPT}`)) {
        const tag = `<script defer src="${ZH_SCRIPT}"></script>`;
        html = /<\/head>/iu.test(html)
            ? html.replace(/<\/head>/iu, `    ${tag}\n    </head>`)
            : `${html}\n${tag}`;
    }
    if (!new RegExp(`name=["']?${META_MARKER}`, "u").test(html) || !html.includes(ZH_SCRIPT)) {
        fail("failed to inject the browser-local meta tag / Chinese script into renderer/index.html.");
    }
    await writeFile(indexPath, html, "utf8");
    log(`injected ${META_MARKER} meta tag and ${ZH_SCRIPT} into renderer/index.html`);

    if (!(await exists(zhCnSource))) fail(`Simplified Chinese dictionary missing at ${displayPath(zhCnSource)}.`);
    const zhTarget = join(rendererOut, "happy-zh-cn.js");
    await copyFile(zhCnSource, zhTarget);
    const zhCheck = await spawnRun(process.execPath, ["--check", zhTarget], {
        stdio: ["ignore", "pipe", "pipe"],
    });
    if (zhCheck.code !== 0) fail(`copied Chinese dictionary is not valid JavaScript:\n${tail(zhCheck.stderr)}`);
    log(`copied Simplified Chinese dictionary (${(await stat(zhTarget)).size} bytes)`);
    return { built: true };
}

/**
 * The native USB backend (`node-usb`/libusb) is deliberately not bundled: the
 * embedded bridge runs in plain Node with no native modules. `deviceBridgeHost`
 * itself is used unchanged; only its USB backend import is replaced with an
 * explicit "unavailable" implementation that reports the same shape.
 */
const USB_STUB_MODULE = `
export class LocalUsbError extends Error {
    constructor(message, permanent = true) {
        super(message);
        this.name = "LocalUsbError";
        this.permanent = permanent;
    }
}
export function localUsbDevicesCreate() {
    return {
        get() {
            return {
                available: false,
                reason: "USB passthrough is not available in the embedded Happy build.",
            };
        },
        subscribe() {
            return () => undefined;
        },
        async open(busId) {
            throw new LocalUsbError(
                "USB passthrough is not available for device " + String(busId) + ".",
                true,
            );
        },
    };
}
`;

function esbuildPackageResolve(directory) {
    const main = join(directory, "node_modules", "esbuild", "lib", "main.js");
    return existsSync(main) ? main : undefined;
}

function npmCliCandidates() {
    const nodeDirectory = dirname(process.execPath);
    return [
        join(nodeDirectory, "node_modules", "npm", "bin", "npm-cli.js"),
        join(nodeDirectory, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"),
        join(nodeDirectory, "..", "node_modules", "npm", "bin", "npm-cli.js"),
    ];
}

/**
 * esbuild's JS API is used (not its CLI) because the upstream USB backend must
 * be swapped for the stub above. A pinned copy in .cache/esbuild keeps builds
 * independent of whatever the upstream workspace happens to depend on.
 */
async function esbuildApiResolve(sourceDirectory) {
    for (const directory of [sourceDirectory, shellRoot, repoRoot]) {
        const main = esbuildPackageResolve(directory);
        if (main) return { main, label: "local esbuild" };
    }

    const toolDirectory = join(cacheRoot, "esbuild", ESBUILD_VERSION);
    const cached = esbuildPackageResolve(toolDirectory);
    if (cached) return { main: cached, label: `cached esbuild ${ESBUILD_VERSION}` };

    const npmCli = npmCliCandidates().find((candidate) => existsSync(candidate));
    if (!npmCli) fail("esbuild is not installed locally and npm was not found to fetch it.");
    await mkdir(toolDirectory, { recursive: true });
    log(`installing esbuild@${ESBUILD_VERSION} into ${displayPath(toolDirectory)}`);
    await runChecked(
        "esbuild install",
        process.execPath,
        [
            npmCli,
            "install",
            "--prefix",
            toolDirectory,
            "--no-save",
            "--ignore-scripts",
            "--no-audit",
            "--no-fund",
            `esbuild@${ESBUILD_VERSION}`,
        ],
        { cwd: toolDirectory, capture: true },
    );
    const fresh = esbuildPackageResolve(toolDirectory);
    if (!fresh) fail("esbuild installed but its JS API entry was not found.");
    return { main: fresh, label: `cached esbuild ${ESBUILD_VERSION}` };
}

function usbStubPlugin() {
    return {
        name: "agenthub-usb-stub",
        setup(build) {
            build.onResolve({ filter: /deviceBridgeUsbDevice$/ }, (args) => {
                // Only the device bridge's backend is replaced; every other
                // importer keeps the real module.
                if (!args.importer.replace(/\\/gu, "/").endsWith("/deviceBridgeHost.ts")) return null;
                return { path: "agenthub-usb-stub", namespace: "agenthub-usb-stub" };
            });
            build.onLoad({ filter: /.*/, namespace: "agenthub-usb-stub" }, () => ({
                contents: USB_STUB_MODULE,
                loader: "js",
            }));
        },
    };
}

async function serverBundle(source) {
    if (!(await exists(entrySource))) fail(`server entry missing at ${displayPath(entrySource)}.`);

    // Placed beside the upstream main-process sources so every relative import
    // in the entry resolves against the real workspace; removed in `finally`.
    const stagedEntry = join(source.electronPackage, "sources", "main", "_agenthubLocalServer.ts");
    if (await exists(stagedEntry)) {
        const existing = await readFile(stagedEntry, "utf8").catch(() => "");
        if (!existing.includes("AgentHub Mesh - embedded Happy Desktop local bridge server")) {
            fail(`${displayPath(stagedEntry)} already exists and is not ours; refusing to overwrite.`);
        }
        warn(`replacing stale staged entry ${displayPath(stagedEntry)}`);
    }

    try {
        await writeFile(stagedEntry, await readFile(entrySource, "utf8"), "utf8");
        const esbuildApi = await esbuildApiResolve(source.directory);
        log(`bundling local server with ${esbuildApi.label}`);
        const esbuild = await import(pathToFileURL(esbuildApi.main).href);
        const result = await esbuild.build({
            entryPoints: [stagedEntry],
            bundle: true,
            platform: "node",
            format: "cjs",
            target: "node22",
            outfile: serverOut,
            logLevel: "warning",
            legalComments: "none",
            sourcemap: false,
            absWorkingDir: source.electronPackage,
            plugins: [usbStubPlugin()],
        });
        if (result.warnings.length > 0) {
            const warnings = result.warnings.map((item) => item.text).slice(0, 8).join("\n");
            warn(`esbuild reported:\n${warnings}`);
        }
    } finally {
        await rm(stagedEntry, { force: true });
    }

    if (!(await exists(serverOut))) fail("esbuild produced no happy-local-server.cjs.");
    const size = (await stat(serverOut)).size;
    if (size < 10_000) fail(`bundled server looks truncated (${size} bytes).`);

    const syntax = await spawnRun(process.execPath, ["--check", serverOut], {
        stdio: ["ignore", "pipe", "pipe"],
    });
    if (syntax.code !== 0) fail(`node --check rejected the bundle:\n${tail(syntax.stderr)}`);

    // Load the bundle in plain Node: proves every upstream module evaluated
    // without electron/koffi/usb, before any shell ever spawns it.
    const smoke = await spawnRun(process.execPath, [serverOut], {
        env: { AGENTHUB_HAPPY_SELFTEST: "1" },
        stdio: ["ignore", "pipe", "pipe"],
    });
    if (smoke.code !== 0 || !smoke.stdout.includes("HAPPY_LOCAL_SELFTEST ok")) {
        fail(`bundled server failed its plain-Node smoke test:\n${tail(`${smoke.stdout}\n${smoke.stderr}`)}`);
    }
    log(`bundled happy-local-server.cjs (${size} bytes, syntax + smoke test passed)`);
    return { size };
}

function gitState(directory) {
    return new Promise((resolvePromise) => {
        const child = spawn("git", ["rev-parse", "HEAD"], {
            cwd: directory,
            stdio: ["ignore", "pipe", "ignore"],
            windowsHide: true,
        });
        let output = "";
        child.stdout?.on("data", (chunk) => (output += chunk));
        child.on("error", () => resolvePromise(undefined));
        child.on("close", (code) => resolvePromise(code === 0 ? output.trim() : undefined));
    });
}

async function main() {
    log(`workspace: ${displayPath(repoRoot)}`);
    if (!(await exists(entrySource))) fail(`missing ${displayPath(entrySource)}`);
    if (!(await exists(zhCnSource))) fail(`missing ${displayPath(zhCnSource)}`);

    const source = await sourceResolve();
    log(`upstream: ${displayPath(source.directory)} (happy-desktop ${source.manifest?.version ?? "unknown"})`);

    const dependencies = await dependenciesEnsure(source);
    if (!dependencies.installed) log("upstream dependencies already present");

    await mkdir(embedRoot, { recursive: true });
    const renderer = await rendererBuild(source, dependencies.viteEntry);
    const bundle = await serverBundle(source);

    const zhTarget = join(rendererOut, "happy-zh-cn.js");
    const rendererIndex = join(rendererOut, "index.html");
    if (!(await exists(zhTarget))) fail("renderer/happy-zh-cn.js is missing.");
    if (!(await exists(rendererIndex))) fail("renderer/index.html is missing.");

    const meta = {
        schema: 1,
        name: "agenthub-happy-local-embed",
        generatedAt: new Date().toISOString(),
        source: {
            repository: upstreamUrl,
            version: source.manifest?.version ?? null,
            commit: (await gitState(source.directory)) ?? null,
        },
        toolchain: {
            node: process.version,
            platform: process.platform,
            arch: process.arch,
            esbuild: ESBUILD_VERSION,
        },
        entry: "happy-local-server.cjs",
        entryBytes: bundle.size,
        renderer: "renderer/index.html",
        rendererBuilt: renderer.built,
        chineseDictionary: "renderer/happy-zh-cn.js",
        bridge: {
            endpoint: "/__happy_local_happy_agent",
            health: "/__happy_agenthub_health",
            terminalProtocol: "happy2-terminal.v1",
        },
        runtime: {
            host: "127.0.0.1",
            defaultPort: 47882,
            portEnvironment: "AGENTHUB_HAPPY_LOCAL_PORT",
            readyMarker: "HAPPY_LOCAL_READY",
        },
    };
    await writeFile(metaFile, `${JSON.stringify(meta, null, 2)}\n`, "utf8");

    log("");
    log("embedded Happy Desktop is ready:");
    for (const file of ["happy-local-server.cjs", "renderer/index.html", "renderer/happy-zh-cn.js", "meta.json"]) {
        log(`  - ${displayPath(join(embedRoot, file))}`);
    }
    log("restart the AgentHub shell to load the local Happy tab.");
}

await main().catch((error) => {
    const text = error instanceof BuildError ? error.message : error?.stack ?? String(error);
    process.stderr.write(`[build:happy] ERROR ${text}\n`);
    process.exit(1);
});
