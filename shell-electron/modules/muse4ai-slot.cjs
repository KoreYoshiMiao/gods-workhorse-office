"use strict";

const fs = require("node:fs");
const path = require("node:path");

const DEFAULT_MUSE_URL = "https://muse.ai/";
const MUSE_PARTITION = "persist:muse";
let schemesRegistered = false;

function registerMuseSchemes() {
  if (schemesRegistered) return true;
  let electron;
  try {
    electron = require("electron");
  } catch {
    return false;
  }
  if (!electron?.protocol || typeof electron.protocol.registerSchemesAsPrivileged !== "function") {
    return false;
  }
  if (electron.app?.isReady?.()) {
    schemesRegistered = true;
    return false;
  }
  try {
    electron.protocol.registerSchemesAsPrivileged([
      {
        scheme: "app",
        privileges: {
          standard: true,
          secure: true,
          supportFetchAPI: true,
          corsEnabled: true,
          codeCache: true
        }
      },
      {
        scheme: "muse-media",
        privileges: {
          standard: true,
          secure: true,
          supportFetchAPI: true,
          corsEnabled: true,
          stream: true,
          bypassCSP: false
        }
      }
    ]);
    schemesRegistered = true;
    return true;
  } catch (error) {
    if (/already registered|registered already/i.test(String(error))) {
      schemesRegistered = true;
      return true;
    }
    return false;
  }
}

try {
  registerMuseSchemes();
} catch {
  // Electron is unavailable in plain Node checks; the export remains callable later.
}

function fileExists(file) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function uniquePaths(items) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    if (!item) continue;
    const resolved = path.resolve(item);
    const key = process.platform === "win32" ? resolved.toLowerCase() : resolved;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(resolved);
  }
  return out;
}

function resolveEmbeddedBuild({ repoRoot, resourceRoot }) {
  const roots = uniquePaths([
    resourceRoot,
    repoRoot,
    path.resolve(__dirname, ".."),
    process.resourcesPath,
    process.resourcesPath && path.join(process.resourcesPath, "app.asar"),
    process.resourcesPath && path.join(process.resourcesPath, "app.asar.unpacked")
  ]);
  const candidates = [];
  for (const root of roots) {
    candidates.push(path.join(root, "embedded", "muse4ai", "main"));
    candidates.push(path.join(root, "shell-electron", "embedded", "muse4ai", "main"));
    candidates.push(path.join(root, "app.asar", "embedded", "muse4ai", "main"));
    candidates.push(path.join(root, "app.asar.unpacked", "embedded", "muse4ai", "main"));
  }
  const seen = new Set();
  for (const mainDir of uniquePaths(candidates)) {
    const key = process.platform === "win32" ? mainDir.toLowerCase() : mainDir;
    if (seen.has(key)) continue;
    seen.add(key);
    const embedPath = path.join(mainDir, "embed.cjs");
    const preloadPath = path.join(mainDir, "preload.cjs");
    const gatewayPath = path.join(mainDir, "gateway-page.js");
    const rendererDir = path.join(mainDir, "..", "renderer");
    if (fileExists(embedPath) && fileExists(preloadPath) && fileExists(path.join(rendererDir, "index.html"))) {
      return {
        mainDir,
        embedPath,
        preloadPath,
        gatewayPath: fileExists(gatewayPath) ? gatewayPath : null,
        rendererDir
      };
    }
  }
  return null;
}

function createMuse4AiSlot({
  repoRoot,
  resourceRoot,
  getViewport = () => ({ x: 0, y: 0, w: 0, h: 0 }),
  hostWindow = null,
  logger = console,
  partition = MUSE_PARTITION
} = {}) {
  if (!repoRoot && !resourceRoot) {
    throw new Error("createMuse4AiSlot requires repoRoot or resourceRoot.");
  }

  const embedded = resolveEmbeddedBuild({ repoRoot, resourceRoot });
  const config = {
    repoRoot,
    resourceRoot,
    partition,
    url: embedded ? "app://bundle/index.html" : DEFAULT_MUSE_URL,
    embedded,
    getViewport
  };

  let view = null;
  let loadPromise = null;
  let mountPromise = null;
  let mounted = null;
  let mountError = null;
  let disposed = false;
  let currentTheme = "light";

  function log(level, message) {
    try {
      const method = typeof logger?.[level] === "function" ? logger[level] : logger?.log;
      if (typeof method === "function") method.call(logger, message);
    } catch {
      // Logging must never break the host shell.
    }
  }

  function ensureView() {
    if (disposed) throw new Error("Muse4AI slot has been disposed.");
    if (view) return view;

    const { WebContentsView } = require("electron");
    const webPreferences = embedded
      ? {
          partition,
          preload: embedded.preloadPath,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: false,
          webSecurity: true,
          allowRunningInsecureContent: false,
          spellcheck: false
        }
      : {
          partition,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          webSecurity: true,
          allowRunningInsecureContent: false
        };

    view = new WebContentsView({ webPreferences });
    const wc = view.webContents;
    wc.setWindowOpenHandler(() => ({ action: "deny" }));

    if (embedded) {
      mountPromise = Promise.resolve().then(async () => {
        const embedModule = require(embedded.embedPath);
        if (typeof embedModule.registerMuseSchemes === "function") {
          try {
            embedModule.registerMuseSchemes();
          } catch (error) {
            log("warn", `[muse4ai] scheme registration failed: ${error?.message || error}`);
          }
        }
        if (typeof embedModule.mountMuse4Ai !== "function") {
          throw new Error("Built Muse4AI embed does not export mountMuse4Ai().");
        }
        const result = await embedModule.mountMuse4Ai({
          view,
          hostWindow,
          rendererDir: embedded.rendererDir,
          logger
        });
        if (disposed) {
          await result?.dispose?.();
          return null;
        }
        mounted = result;
        return result;
      });
      mountPromise.catch((error) => {
        mountError = error;
        log("warn", `[muse4ai] embedded mount failed: ${error?.message || error}`);
      });
    }

    return view;
  }

  async function load() {
    if (disposed) return false;
    const target = ensureView();
    if (loadPromise) return loadPromise;

    loadPromise = (async () => {
      try {
        if (embedded) {
          try {
            await mountPromise;
          } catch (error) {
            mountError = error;
            log("warn", `[muse4ai] falling back to the public site: ${error?.message || error}`);
          }
        }
        if (disposed || target.webContents.isDestroyed()) return false;
        if (embedded && mounted) {
          await target.webContents.loadURL("app://bundle/index.html");
        } else {
          await target.webContents.loadURL(DEFAULT_MUSE_URL);
        }
        await applyThemeClass();
        return true;
      } catch (error) {
        log("warn", `[muse4ai] page load failed: ${error?.message || error}`);
        loadPromise = null;
        return false;
      }
    })();

    return loadPromise;
  }

  async function applyThemeClass() {
    if (!view || view.webContents.isDestroyed()) return;
    try {
      await view.webContents.executeJavaScript(
        `document.documentElement.classList.toggle("agenthub-dark", ${currentTheme === "dark"});`,
        true
      );
    } catch {
      // Navigation can invalidate the renderer between checks.
    }
  }

  async function setTheme(theme) {
    currentTheme = theme === "dark" ? "dark" : "light";
    await applyThemeClass();
  }

  function setViewport(viewport) {
    if (!viewport || !view || view.webContents.isDestroyed()) return;
    view.setBounds({
      x: Math.max(0, Math.round(Number(viewport.x) || 0)),
      y: Math.max(0, Math.round(Number(viewport.y) || 0)),
      width: Math.max(0, Math.round(Number(viewport.w ?? viewport.width) || 0)),
      height: Math.max(0, Math.round(Number(viewport.h ?? viewport.height) || 0))
    });
  }

  function setVisible(visible) {
    if (view && typeof view.setVisible === "function") view.setVisible(Boolean(visible));
  }

  function dispose() {
    if (disposed) return Promise.resolve();
    disposed = true;
    const current = view;
    const mount = mounted;
    const pendingMount = mounted ? null : mountPromise;
    view = null;
    mounted = null;
    loadPromise = null;

    return Promise.resolve()
      .then(async () => {
        let target = mount;
        if (!target && pendingMount) {
          try {
            target = await pendingMount;
          } catch {
            target = null;
          }
        }
        if (target && typeof target.dispose === "function") await target.dispose();
      })
      .catch((error) => {
        log("warn", `[muse4ai] embedded dispose failed: ${error?.message || error}`);
      })
      .finally(() => {
        if (current && !current.webContents.isDestroyed()) {
          try {
            current.webContents.close({ waitForBeforeUnload: false });
          } catch {
            // The host window may already have closed the renderer.
          }
        }
      });
  }

  return {
    id: "muse4ai",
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
    getState() {
      let embeddedStatus = null;
      try {
        embeddedStatus = mounted?.getStatus?.() ?? null;
      } catch {
        embeddedStatus = null;
      }
      return {
        id: "muse4ai",
        mode: embedded ? "embedded" : "web",
        partition,
        url: embedded && mounted ? "app://bundle/index.html" : DEFAULT_MUSE_URL,
        loaded: Boolean(loadPromise),
        theme: currentTheme,
        embedded: Boolean(embedded),
        mountError: mountError ? String(mountError.message || mountError) : null,
        embeddedStatus
      };
    }
  };
}

module.exports = {
  registerMuseSchemes,
  createMuse4AiSlot,
  resolveEmbeddedBuild,
  DEFAULT_MUSE_URL,
  MUSE_PARTITION
};
