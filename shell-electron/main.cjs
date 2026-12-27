"use strict";

const fs = require("node:fs");
const path = require("node:path");
const {
  app,
  BaseWindow,
  BrowserWindow,
  Menu,
  Tray,
  WebContentsView,
  ipcMain,
  nativeTheme,
  nativeImage,
  session,
  shell
} = require("electron");

const {
  ServicesManager,
  HUB_PORT,
  GEMINI_WS_PORT,
  MUSE_GUARD_PORT
} = require("./services-manager.cjs");
const { GeminiBridgeClient } = require("./gemini-bridge-client.cjs");
const { createMuse4AiSlot, registerMuseSchemes } = require("./modules/muse4ai-slot.cjs");
const { createHappySlot } = require("./modules/happy-slot.cjs");

registerMuseSchemes();

const PRODUCT_NAME = "Gods Workhorse Office";
const APP_ID = "io.agenthub.mesh.office";
const BAR_HEIGHT = 38;
const DOCK_TABS = new Set(["happy", "muse4ai", "gemini"]);
const TAB_LABELS = {
  command: { zh: "总指挥室", en: "Command Room" },
  happy: { zh: "Happy", en: "Happy" },
  muse4ai: { zh: "Muse4AI", en: "Muse4AI" },
  gemini: { zh: "Gemini 网页端", en: "Gemini Web" },
  plugins: { zh: "插件与部署库", en: "Plugins & Deploy" }
};
const HUB_BASE_URL = normalizeBaseUrl(
  process.env.AGENTHUB_HUB_URL || `http://127.0.0.1:${HUB_PORT}`
);
const TAB_URLS = {
  happy: normalizeHttpUrl(
    process.env.AGENTHUB_HAPPY_URL,
    "https://app.happy.engineering"
  ),
  muse4ai: normalizeHttpUrl(
    process.env.AGENTHUB_MUSE_URL || process.env.MUSE4AI_URL,
    "https://muse.ai/"
  ),
  gemini: normalizeHttpUrl(
    process.env.AGENTHUB_GEMINI_URL,
    "https://gemini.google.com/app"
  )
};

if (process.platform === "win32") app.setAppUserModelId(APP_ID);
app.setName(PRODUCT_NAME);

const isPrimaryInstance = app.requestSingleInstanceLock();
let mainWindow = null;
let museSlot = null;
let happySlot = null;
let servicesManager = null;
let geminiBridgeClient = null;
let chromeUserAgent = "";
let currentLogPath = "";
let shutdownStarted = false;
let shutdownComplete = false;
let appQuitting = false;
let ipcRegistered = false;
let tray = null;

const tabRecords = new Map();
const barOwners = new Map();
const textCache = new Map();
const appState = {
  activeTab: "command",
  modalVisible: false,
  lang: "zh",
  theme: nativeTheme.shouldUseDarkColors ? "dark" : "light",
  viewports: {},
  viewport: null
};

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeBaseUrl(raw) {
  try {
    const parsed = new URL(String(raw || "").trim());
    if ((parsed.protocol === "https:" || parsed.protocol === "http:") && parsed.hostname) {
      return parsed.toString().replace(/\/+$/, "");
    }
  } catch {
    // Use the default below.
  }
  return `http://127.0.0.1:${HUB_PORT}`;
}

function normalizeHttpUrl(raw, fallback) {
  try {
    const parsed = new URL(String(raw || "").trim() || fallback);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.toString();
    }
  } catch {
    // fall through
  }
  return fallback;
}

function normalizeNavigationUrl(raw) {
  let value = String(raw || "").trim();
  if (!value) return "";
  if (!/^[a-z][a-z0-9+.-]*:/i.test(value)) value = `https://${value}`;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return "";
    return parsed.toString();
  } catch {
    return "";
  }
}

function isSafeExternalUrl(raw) {
  try {
    const parsed = new URL(String(raw || ""));
    return parsed.protocol === "https:" || parsed.protocol === "http:" || parsed.protocol === "mailto:";
  } catch {
    return false;
  }
}

function isSameOrigin(left, right) {
  try {
    return new URL(left).origin === new URL(right).origin;
  } catch {
    return false;
  }
}

function isUrlOnOrigin(raw, originSource) {
  try {
    return new URL(raw).origin === new URL(originSource).origin;
  } catch {
    return false;
  }
}

function isAuthUrl(raw) {
  try {
    const parsed = new URL(raw);
    const host = parsed.hostname.toLowerCase();
    const pathName = parsed.pathname.toLowerCase();
    if (host === "accounts.google.com" || host.endsWith(".accounts.google.com")) return true;
    if (host === "appleid.apple.com") return true;
    if (host === "login.microsoftonline.com") return true;
    if ((host === "facebook.com" || host.endsWith(".facebook.com")) && /login|oauth|dialog|checkpoint/.test(pathName)) {
      return true;
    }
    if ((host === "meta.com" || host.endsWith(".meta.com")) && /login|oauth|auth|dialog/.test(pathName)) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function openExternalSafe(raw) {
  if (!isSafeExternalUrl(raw)) return false;
  void shell.openExternal(raw).catch((error) => {
    log("warn", `openExternal failed for ${raw}: ${error?.message || error}`);
  });
  return true;
}

function resolveResourceRoot() {
  return app.isPackaged ? process.resourcesPath : path.resolve(__dirname, "..");
}

function resolveAppPath() {
  try {
    return app.getAppPath();
  } catch {
    return __dirname;
  }
}

function ensureLogPath() {
  if (currentLogPath) return currentLogPath;
  try {
    const logDirectory = path.join(app.getPath("userData"), "logs");
    fs.mkdirSync(logDirectory, { recursive: true });
    currentLogPath = path.join(logDirectory, "shell-electron.log");
  } catch {
    currentLogPath = "";
  }
  return currentLogPath;
}

function log(level, message) {
  const line = `[${new Date().toISOString()}] [${String(level || "info").toUpperCase()}] ${message}`;
  try {
    if (level === "error" || level === "warn") console.error(line);
    else console.log(line);
  } catch {
    // Ignore stdout/stderr failures in GUI launches.
  }
  try {
    const logPath = ensureLogPath();
    if (logPath) fs.appendFileSync(logPath, `${line}\n`);
  } catch {
    // Logging must never take down the shell.
  }
}

function readAppText(relativePath) {
  const key = `app:${relativePath}`;
  if (textCache.has(key)) return textCache.get(key);
  const absolutePath = path.join(__dirname, relativePath);
  try {
    const source = fs.readFileSync(absolutePath, "utf8");
    textCache.set(key, source);
    return source;
  } catch (error) {
    log("warn", `Unable to read ${absolutePath}: ${error?.message || error}`);
    textCache.set(key, "");
    return "";
  }
}

function readResourceText(relativePath) {
  if (textCache.has(relativePath)) return textCache.get(relativePath);
  const absolutePath = path.join(resolveResourceRoot(), relativePath);
  try {
    const source = fs.readFileSync(absolutePath, "utf8");
    textCache.set(relativePath, source);
    return source;
  } catch (error) {
    log("warn", `Unable to read ${absolutePath}: ${error?.message || error}`);
    textCache.set(relativePath, "");
    return "";
  }
}

function buildCleanChromeUserAgent() {
  let userAgent = String(app.userAgentFallback || "");
  const tokens = [PRODUCT_NAME, app.getName(), "agenthub-mesh-shell"];
  for (const token of tokens) {
    if (!token) continue;
    const escaped = String(token).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    userAgent = userAgent.replace(new RegExp(`\\s${escaped}(?:\\/[^\\s]+)?`, "gi"), "");
  }
  userAgent = userAgent.replace(/\sElectron(?:\/[^\s]+)?/gi, "");
  userAgent = userAgent.replace(/\s+/g, " ").trim();

  if (!/Chrome\//i.test(userAgent)) {
    const platformToken =
      process.platform === "darwin"
        ? "Macintosh; Intel Mac OS X 10_15_7"
        : process.platform === "win32"
          ? "Windows NT 10.0; Win64; x64"
          : "X11; Linux x86_64";
    userAgent =
      `Mozilla/5.0 (${platformToken}) AppleWebKit/537.36 (KHTML, like Gecko) ` +
      `Chrome/${process.versions.chrome || "134.0.0.0"} Safari/537.36`;
  }
  return userAgent;
}

function sendToMain(payload) {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  const contents = mainWindow.webContents;
  if (!contents || contents.isDestroyed()) return false;
  try {
    contents.send("agenthub:shell-event", payload);
    return true;
  } catch (error) {
    log("warn", `Failed to send shell message: ${error?.message || error}`);
    return false;
  }
}

function sanitizeViewport(raw) {
  if (!raw || typeof raw !== "object") return null;
  const x = Math.max(0, Math.round(Number(raw.x) || 0));
  const y = Math.max(0, Math.round(Number(raw.y) || 0));
  const w = Math.max(0, Math.round(Number(raw.w ?? raw.width) || 0));
  const h = Math.max(0, Math.round(Number(raw.h ?? raw.height) || 0));
  if (w <= 0 || h <= 0) return null;
  return {
    x,
    y,
    w,
    h,
    dpr: Number(raw.dpr) > 0 ? Number(raw.dpr) : 1
  };
}

function setVisible(view, visible) {
  if (!view) return;
  try {
    if (typeof view.setVisible === "function") {
      view.setVisible(Boolean(visible));
      return;
    }
    if (!visible) view.setBounds({ x: 0, y: 0, width: 0, height: 0 });
  } catch {
    // View teardown can race child-window close.
  }
}

function closeWebContents(contents) {
  if (!contents || contents.isDestroyed()) return;
  try {
    contents.close({ waitForBeforeUnload: false });
  } catch {
    try {
      contents.destroy();
    } catch {
      // ignore
    }
  }
}

function canGoBack(contents) {
  try {
    if (contents.navigationHistory?.canGoBack) return contents.navigationHistory.canGoBack();
    return typeof contents.canGoBack === "function" ? contents.canGoBack() : false;
  } catch {
    return false;
  }
}

function canGoForward(contents) {
  try {
    if (contents.navigationHistory?.canGoForward) return contents.navigationHistory.canGoForward();
    return typeof contents.canGoForward === "function" ? contents.canGoForward() : false;
  } catch {
    return false;
  }
}

function goBack(contents) {
  try {
    if (contents.navigationHistory?.goBack) contents.navigationHistory.goBack();
    else contents.goBack();
  } catch {
    // no history
  }
}

function goForward(contents) {
  try {
    if (contents.navigationHistory?.goForward) contents.navigationHistory.goForward();
    else contents.goForward();
  } catch {
    // no history
  }
}

function updateWindowTitle() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const language = appState.lang === "en" ? "en" : "zh";
  const tabLabel = TAB_LABELS[appState.activeTab]?.[language] || TAB_LABELS.command[language];
  const product = language === "en" ? "God's Workhorse Office" : "上帝的牛马办公室";
  mainWindow.setTitle(`${tabLabel} — ${product} · AgentHub Mesh`);
}

function getBarState(tabId) {
  const runtime = tabRecords.get(tabId);
  const contents = runtime?.view?.webContents;
  let url = "";
  let title = "";
  let isLoading = false;
  if (contents && !contents.isDestroyed()) {
    try {
      url = contents.getURL();
      title = contents.getTitle();
      isLoading = contents.isLoading();
    } catch {
      // renderer can disappear during navigation teardown
    }
  }
  return {
    tab: tabId,
    url,
    title,
    canGoBack: contents ? canGoBack(contents) : false,
    canGoForward: contents ? canGoForward(contents) : false,
    isLoading,
    detached: Boolean(runtime?.detached),
    theme: appState.theme,
    lang: appState.lang
  };
}

function sendBarState(tabId) {
  const runtime = tabRecords.get(tabId);
  const contents = runtime?.bar?.webContents;
  if (!contents || contents.isDestroyed()) return;
  try {
    contents.send("agenthub:browser-bar-state", getBarState(tabId));
  } catch {
    // ignore
  }
}

function sendAllBarStates() {
  for (const tabId of tabRecords.keys()) sendBarState(tabId);
}

function sendDockStatus(tabId, { docked, attached, detached, message, hwndFound = true }) {
  sendToMain({
    type: "dockStatus",
    tab: tabId,
    activeTab: appState.activeTab,
    attached: Boolean(attached),
    docked: Boolean(docked),
    detached: Boolean(detached),
    hwndFound: Boolean(hwndFound),
    message: String(message || "")
  });
}

function sendShellStatus(tabId, message) {
  const runtime = tabRecords.get(tabId);
  sendDockStatus(tabId, {
    docked: Boolean(runtime?.attached && !runtime?.detached),
    attached: Boolean(runtime?.attached && !runtime?.detached),
    detached: Boolean(runtime?.detached),
    message
  });
}

/**
 * Whether a dock tab renders its own bundled app instead of a web page.
 *
 * A built-in app has no address to show and is expected to own the whole
 * content area, so it never gets the 38px browser bar. The check reads the
 * slot's own build state, so a tab that had to fall back to its remote page
 * keeps the bar it still needs.
 */
function tabRunsEmbedded(tabId) {
  if (tabId === "happy") return Boolean(happySlot?.config?.built);
  if (tabId === "muse4ai") return Boolean(museSlot?.config?.embedded);
  return false;
}

/** Only the Gemini web page, or a fallback web page, is given the browser bar. */
function tabShowsBrowserBar(tabId) {
  if (tabId === "gemini") return true;
  return !tabRunsEmbedded(tabId);
}

function buildBarView(tabId) {
  const barView = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, "preload-browser-bar.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  const contents = barView.webContents;
  barOwners.set(contents.id, tabId);
  contents.on("destroyed", () => barOwners.delete(contents.id));
  contents.on("did-finish-load", () => sendBarState(tabId));
  void contents
    .loadFile(path.join(__dirname, "browser-bar.html"))
    .catch((error) => log("warn", `Browser bar failed to load: ${error?.message || error}`));
  return barView;
}

function buildContentView(tabId) {
  if (tabId === "muse4ai") {
    if (!museSlot) {
      museSlot = createMuse4AiSlot({
        repoRoot: resolveResourceRoot(),
        resourceRoot: resolveResourceRoot(),
        hostWindow: mainWindow,
        getViewport: () => {
          const runtime = tabRecords.get("muse4ai");
          return runtime?.lastViewport || appState.viewport || { x: 0, y: 0, w: 0, h: 0 };
        },
        logger: { info: (message) => log("info", message), warn: (message) => log("warn", message) }
      });
    }
    return museSlot.ensureView();
  }

  if (tabId === "happy") {
    if (!happySlot) {
      happySlot = createHappySlot({
        repoRoot: resolveResourceRoot(),
        resourceRoot: resolveResourceRoot(),
        getViewport: () => {
          const runtime = tabRecords.get("happy");
          return runtime?.lastViewport || appState.viewport || { x: 0, y: 0, w: 0, h: 0 };
        },
        logger: { info: (message) => log("info", message), warn: (message) => log("warn", message) }
      });
    }
    return happySlot.ensureView();
  }

  const webPreferences = {
    partition: tabId === "happy" ? "persist:happy" : "persist:gemini",
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    webSecurity: true,
    allowRunningInsecureContent: false
  };
  if (tabId === "gemini") {
    webPreferences.preload = path.join(__dirname, "preload-gemini.cjs");
    webPreferences.backgroundThrottling = false;
  }

  const view = new WebContentsView({ webPreferences });
  if (tabId === "gemini") {
    try {
      view.webContents.setBackgroundThrottling(false);
    } catch {
      // ignore
    }
    if (chromeUserAgent) {
      try {
        view.webContents.setUserAgent(chromeUserAgent);
      } catch (error) {
        log("warn", `Unable to apply Gemini User-Agent: ${error?.message || error}`);
      }
    }
  }
  return view;
}

function wireContentView(tabId, runtime) {
  const contents = runtime.view.webContents;

  contents.setWindowOpenHandler((details) => handleWindowOpen(tabId, details));
  contents.on("did-create-window", (childWindow) => configurePopupWindow(childWindow, tabId));

  const update = () => sendBarState(tabId);
  contents.on("did-start-loading", update);
  contents.on("did-stop-loading", update);
  contents.on("did-navigate", update);
  contents.on("did-navigate-in-page", update);
  contents.on("page-title-updated", update);
  contents.on("did-fail-load", (_event, code, description, validatedUrl, isMainFrame) => {
    if (isMainFrame) {
      log("warn", `[${tabId}] load failed (${code}): ${description} — ${validatedUrl}`);
    }
    update();
  });
  contents.on("render-process-gone", (_event, details) => {
    log("error", `[${tabId}] renderer gone: ${details?.reason || "unknown"}`);
    update();
  });

  if (tabId === "happy") {
    contents.on("did-finish-load", () => {
      void injectHappyPatch(runtime);
    });
  }

  if (tabId === "gemini") {
    contents.on("did-start-navigation", (_event, _url, _isInPlace, isMainFrame) => {
      if (!isMainFrame || _isInPlace) return;
      runtime.geminiReady = false;
      runtime.geminiInjectionPromise = null;
      resolveGeminiWaiters(runtime, false);
    });
    contents.on("did-finish-load", () => {
      void installGeminiBridge(runtime);
    });
  }
}

function ensureTab(tabId) {
  if (!DOCK_TABS.has(tabId)) throw new Error(`Unknown dock tab: ${tabId}`);
  const existing = tabRecords.get(tabId);
  if (existing) return existing;

  const runtime = {
    id: tabId,
    partition:
      tabId === "happy" ? "persist:happy" : tabId === "gemini" ? "persist:gemini" : "persist:muse",
    view: null,
    bar: null,
    barVisible: true,
    hostWindow: null,
    detachedWindow: null,
    detached: false,
    attached: false,
    loadPromise: null,
    disposed: false,
    lastViewport: null,
    geminiReady: false,
    geminiInjectionPromise: null,
    geminiWaiters: []
  };

  try {
    runtime.view = buildContentView(tabId);
    runtime.bar = buildBarView(tabId);
    tabRecords.set(tabId, runtime);
    wireContentView(tabId, runtime);
    return runtime;
  } catch (error) {
    tabRecords.delete(tabId);
    log("error", `Unable to create ${tabId} view: ${error?.message || error}`);
    throw error;
  }
}

function ensureTabLoaded(tabId) {
  const runtime = ensureTab(tabId);
  if (runtime.loadPromise !== null) return runtime.loadPromise;

  runtime.loadPromise = (async () => {
    try {
      if (tabId === "muse4ai") return await museSlot.load();
      if (tabId === "happy") return await happySlot.load();
      const contents = runtime.view.webContents;
      if (contents.isDestroyed()) return false;
      await contents.loadURL(TAB_URLS[tabId]);
      return true;
    } catch (error) {
      log("warn", `[${tabId}] initial load failed: ${error?.message || error}`);
      return false;
    }
  })();
  return runtime.loadPromise;
}

function removeViewsFromHost(runtime) {
  const host = runtime.hostWindow;
  if (!host || host.isDestroyed()) {
    runtime.hostWindow = null;
    return;
  }
  for (const view of [runtime.bar, runtime.view]) {
    if (!view) continue;
    try {
      host.contentView.removeChildView(view);
    } catch {
      // The view may already have been detached by window teardown.
    }
  }
  runtime.hostWindow = null;
}

function parkGeminiViewOffscreen(runtime) {
  if (!runtime?.view) return;
  const width = Math.max(960, Math.round(runtime.lastViewport?.w || appState.viewport?.w || 1200));
  const height = Math.max(680, Math.round(runtime.lastViewport?.h || appState.viewport?.h || 800));
  try {
    if (mainWindow && !mainWindow.isDestroyed() && runtime.hostWindow !== mainWindow && !runtime.detached) {
      mainWindow.contentView.addChildView(runtime.view);
      runtime.hostWindow = mainWindow;
    }
    runtime.view.setBounds({ x: -12000, y: 0, width, height });
    setVisible(runtime.view, true);
    if (runtime.view.webContents && !runtime.view.webContents.isDestroyed()) {
      runtime.view.webContents.setBackgroundThrottling(false);
    }
  } catch {
    setVisible(runtime.view, false);
  }
}

function mountTabInMain(tabId, { visible }) {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  const runtime = ensureTab(tabId);
  const content = runtime.view;
  const bar = runtime.bar;
  if (!content || !bar) return false;

  if (runtime.hostWindow !== mainWindow) {
    removeViewsFromHost(runtime);
    try {
      if (tabShowsBrowserBar(tabId)) {
        mainWindow.contentView.addChildView(bar);
      }
      mainWindow.contentView.addChildView(content);
      runtime.hostWindow = mainWindow;
    } catch (error) {
      log("warn", `Unable to mount ${tabId} in the main window: ${error?.message || error}`);
      return false;
    }
  }

  if (!visible || appState.modalVisible) {
    setVisible(bar, false);
    if (tabId === "gemini") {
      parkGeminiViewOffscreen(runtime);
    } else {
      setVisible(content, false);
    }
    runtime.attached = false;
    return true;
  }

  const viewport = runtime.lastViewport || appState.viewport;
  return layoutTabInMain(tabId, viewport);
}

function layoutTabInMain(tabId, rawViewport) {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  const runtime = tabRecords.get(tabId);
  const viewport = sanitizeViewport(rawViewport);
  if (!runtime || !viewport) return false;
  runtime.lastViewport = viewport;
  appState.viewports[tabId] = viewport;
  appState.viewport = viewport;

  if (runtime.detached) return false;
  if (runtime.hostWindow !== mainWindow) {
    if (!mountTabInMain(tabId, { visible: true })) return false;
  }

  // A built-in Happy / Muse4AI app takes the whole area; only Gemini (and a
  // web-mode fallback) keeps the 38px address bar.
  const withBar = tabShowsBrowserBar(tabId);
  const barHeight = withBar ? BAR_HEIGHT : 0;
  runtime.barVisible = withBar;

  if (appState.modalVisible || viewport.h <= barHeight + 1 || viewport.w < 2) {
    setVisible(runtime.bar, false);
    if (tabId === "gemini") {
      parkGeminiViewOffscreen(runtime);
    } else {
      setVisible(runtime.view, false);
    }
    runtime.attached = false;
    return false;
  }

  try {
    if (withBar) {
      if (runtime.hostWindow === mainWindow) {
        try {
          mainWindow.contentView.addChildView(runtime.bar);
          mainWindow.contentView.addChildView(runtime.view);
        } catch {
          // ignore if already attached
        }
      }
      runtime.bar.setBounds({
        x: viewport.x,
        y: viewport.y,
        width: viewport.w,
        height: BAR_HEIGHT
      });
      setVisible(runtime.bar, true);
    } else {
      // A built-in app owns the whole content area. Remove the unused browser
      // bar from the contentView instead of leaving a 0x0 child view behind.
      if (runtime.hostWindow === mainWindow) {
        try {
          mainWindow.contentView.removeChildView(runtime.bar);
        } catch {
          // ignore if not attached
        }
      }
      try {
        runtime.bar.setBounds({ x: 0, y: 0, width: 0, height: 0 });
      } catch {
        // ignore: the view may already be gone
      }
      setVisible(runtime.bar, false);
    }
    runtime.view.setBounds({
      x: viewport.x,
      y: viewport.y + barHeight,
      width: viewport.w,
      height: viewport.h - barHeight
    });
    setVisible(runtime.view, true);
    runtime.attached = true;
    runtime.detached = false;
    sendBarState(tabId);
    return true;
  } catch (error) {
    log("warn", `Unable to lay out ${tabId}: ${error?.message || error}`);
    return false;
  }
}

function hideAllMainDockedViews() {
  for (const runtime of tabRecords.values()) {
    if (runtime.detached) continue;
    setVisible(runtime.bar, false);
    if (runtime.id === "gemini") {
      parkGeminiViewOffscreen(runtime);
    } else {
      setVisible(runtime.view, false);
    }
    runtime.attached = false;
  }
}

function layoutDetachedTab(runtime) {
  const win = runtime.detachedWindow;
  if (!win || win.isDestroyed() || !runtime.view || !runtime.bar) return;
  let width = 0;
  let height = 0;
  try {
    const bounds = win.getContentBounds();
    width = Math.max(1, bounds.width);
    height = Math.max(1, bounds.height);
  } catch {
    return;
  }

  // The popped-out window follows the same rule as the main one: a built-in app
  // fills it, and only a web page gets the browser bar.
  const withBar = tabShowsBrowserBar(runtime.id);
  const barHeight = withBar ? BAR_HEIGHT : 0;
  runtime.barVisible = withBar;

  try {
    if (withBar) {
      runtime.bar.setBounds({ x: 0, y: 0, width, height: BAR_HEIGHT });
      setVisible(runtime.bar, true);
    } else {
      try {
        runtime.bar.setBounds({ x: 0, y: 0, width: 0, height: 0 });
      } catch {
        // ignore
      }
      setVisible(runtime.bar, false);
    }
    runtime.view.setBounds({
      x: 0,
      y: barHeight,
      width,
      height: Math.max(1, height - barHeight)
    });
    setVisible(runtime.view, true);
  } catch (error) {
    log("warn", `Unable to lay out detached ${runtime.id}: ${error?.message || error}`);
  }
  sendBarState(runtime.id);
}

function attachTab(tabId, viewport, message) {
  const runtime = ensureTab(tabId);
  const normalized = sanitizeViewport(viewport);
  if (normalized) {
    runtime.lastViewport = normalized;
    appState.viewports[tabId] = normalized;
    appState.viewport = normalized;
  }
  void ensureTabLoaded(tabId);

  if (runtime.detached) {
    if (runtime.detachedWindow && !runtime.detachedWindow.isDestroyed()) {
      runtime.detachedWindow.show();
      runtime.detachedWindow.focus();
    }
    sendDockStatus(tabId, {
      docked: false,
      attached: false,
      detached: true,
      message: message || "Detached: the page is open in an independent Electron window."
    });
    return false;
  }

  if (appState.modalVisible) {
    const mounted = mountTabInMain(tabId, { visible: false });
    sendDockStatus(tabId, {
      docked: false,
      attached: false,
      detached: false,
      message: mounted
        ? "Attached: hidden because a modal dialog is open."
        : "Waiting: unable to attach the embedded view."
    });
    return false;
  }

  const mounted = mountTabInMain(tabId, { visible: true });
  if (!mounted) {
    sendDockStatus(tabId, {
      docked: false,
      attached: false,
      detached: false,
      message: "Waiting: the dock viewport is not available yet."
    });
    return false;
  }

  sendDockStatus(tabId, {
    docked: true,
    attached: true,
    detached: false,
    message: message || "Attached: embedded Chromium view docked in the main window."
  });
  return true;
}

function reattachTab(tabId, { focus = true } = {}) {
  const runtime = tabRecords.get(tabId);
  if (!runtime || !runtime.detached) return false;

  const win = runtime.detachedWindow;
  runtime.reattaching = true;
  removeViewsFromHost(runtime);
  runtime.detachedWindow = null;
  runtime.detached = false;

  if (win && !win.isDestroyed()) {
    win.__agenthubAllowClose = true;
    try {
      win.destroy();
    } catch {
      try {
        win.close();
      } catch {
        // ignore
      }
    }
  }

  runtime.reattaching = false;
  if (!mainWindow || mainWindow.isDestroyed()) {
    runtime.attached = false;
    return false;
  }

  const visible = appState.activeTab === tabId && !appState.modalVisible;
  mountTabInMain(tabId, { visible });
  if (!visible) {
    setVisible(runtime.bar, false);
    setVisible(runtime.view, false);
  } else if (focus) {
    mainWindow.focus();
  }

  sendDockStatus(tabId, {
    docked: visible,
    attached: visible,
    detached: false,
    message: visible
      ? "Attached: independent window reattached to the main workbench."
      : "Attached: view reattached and waiting for its tab."
  });
  return true;
}

function undockTab(tabId) {
  const runtime = tabRecords.get(tabId);
  if (!runtime) return false;
  if (runtime.detached) {
    runtime.detachedWindow?.show();
    runtime.detachedWindow?.focus();
    return true;
  }

  void ensureTabLoaded(tabId);
  const existingBounds = runtime.view?.getBounds?.() || {};
  const existingWidth = Number(existingBounds.width) || 0;
  const existingHeight = Number(existingBounds.height) || 0;
  const width = Math.max(900, Math.min(1800, existingWidth > 0 ? existingWidth + 40 : 1180));
  const height = Math.max(640, Math.min(1200, existingHeight > 0 ? existingHeight + BAR_HEIGHT + 40 : 820));
  const HostWindow = BaseWindow || BrowserWindow;
  const detachedWindow = new HostWindow({
    width,
    height,
    minWidth: 720,
    minHeight: 480,
    title: `${TAB_LABELS[tabId]?.[appState.lang] || tabId} — ${PRODUCT_NAME}`,
    backgroundColor: appState.theme === "dark" ? "#111422" : "#F7F8FC",
    show: false,
    parent: mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined,
    autoHideMenuBar: true
  });

  runtime.detachedWindow = detachedWindow;
  detachedWindow.on("resize", () => layoutDetachedTab(runtime));
  detachedWindow.on("close", (event) => {
    if (detachedWindow.__agenthubAllowClose || runtime.disposed || appQuitting) return;
    if (mainWindow && !mainWindow.isDestroyed()) {
      event.preventDefault();
      reattachTab(tabId);
    }
  });
  detachedWindow.on("closed", () => {
    if (runtime.detachedWindow !== detachedWindow) return;
    runtime.detachedWindow = null;
    runtime.detached = false;
    if (runtime.hostWindow === detachedWindow) runtime.hostWindow = null;
    if (!runtime.disposed && !appQuitting && mainWindow && !mainWindow.isDestroyed()) {
      const visible = appState.activeTab === tabId && !appState.modalVisible;
      mountTabInMain(tabId, { visible });
      sendDockStatus(tabId, {
        docked: visible,
        attached: visible,
        detached: false,
        message: "Attached: popped-out window closed; view returned to the main window."
      });
    }
  });

  removeViewsFromHost(runtime);
  try {
    detachedWindow.contentView.addChildView(runtime.bar);
    detachedWindow.contentView.addChildView(runtime.view);
    runtime.hostWindow = detachedWindow;
  } catch (error) {
    log("warn", `Unable to move ${tabId} into an independent window: ${error?.message || error}`);
    runtime.detachedWindow = null;
    if (mainWindow && !mainWindow.isDestroyed()) mountTabInMain(tabId, { visible: true });
    return false;
  }

  runtime.detached = true;
  runtime.attached = false;
  layoutDetachedTab(runtime);
  detachedWindow.show();
  detachedWindow.focus();
  sendDockStatus(tabId, {
    docked: false,
    attached: false,
    detached: true,
    message: "Detached: page popped out into an independent Electron window."
  });
  return true;
}

function handleWindowOpen(tabId, details) {
  const targetUrl = String(details?.url || "");
  const runtime = tabId ? tabRecords.get(tabId) : null;
  const ownerWindow = runtime?.detachedWindow || mainWindow;
  const currentUrl = runtime?.view?.webContents?.getURL?.() || HUB_BASE_URL;

  const allowPopup = (partition) => {
    const options = {
      width: 560,
      height: 760,
      minWidth: 420,
      minHeight: 520,
      autoHideMenuBar: true,
      backgroundColor: appState.theme === "dark" ? "#111422" : "#F7F8FC",
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true
      }
    };
    if (ownerWindow && !ownerWindow.isDestroyed()) options.parent = ownerWindow;
    if (partition) options.webPreferences.partition = partition;
    return { action: "allow", overrideBrowserWindowOptions: options };
  };

  if (targetUrl === "about:blank") {
    return allowPopup(runtime?.partition);
  }

  if (!/^https?:\/\//i.test(targetUrl)) {
    openExternalSafe(targetUrl);
    return { action: "deny" };
  }

  if (isSameOrigin(currentUrl, targetUrl) || isAuthUrl(targetUrl)) {
    return allowPopup(runtime?.partition);
  }

  openExternalSafe(targetUrl);
  return { action: "deny" };
}

function configurePopupWindow(childWindow, tabId) {
  if (!childWindow || childWindow.isDestroyed()) return;
  const runtime = tabRecords.get(tabId);
  try {
    childWindow.webContents.setWindowOpenHandler((details) => handleWindowOpen(tabId, details));
    childWindow.webContents.on("did-create-window", (nextWindow) => configurePopupWindow(nextWindow, tabId));
  } catch {
    // ignore popup configuration races
  }
  if (runtime && chromeUserAgent && runtime.id === "gemini") {
    try {
      childWindow.webContents.setUserAgent(chromeUserAgent);
    } catch {
      // ignore
    }
  }
}

async function injectHappyPatch(runtime) {
  if (!runtime || runtime.disposed) return;
  const contents = runtime.view?.webContents;
  if (!contents || contents.isDestroyed()) return;
  if (!isUrlOnOrigin(contents.getURL(), TAB_URLS.happy)) return;

  const source = readResourceText("patches/happy-zh-cn/happy-zh-cn.js");
  if (!source) return;
  try {
    await contents.executeJavaScript(source, true);
    log("info", "Happy zh-CN patch injected.");
  } catch (error) {
    log("warn", `Happy patch injection failed: ${error?.message || error}`);
  }
}

function resolveGeminiWaiters(runtime, ready) {
  if (!runtime?.geminiWaiters?.length) return;
  const waiters = runtime.geminiWaiters.splice(0);
  for (const waiter of waiters) {
    clearTimeout(waiter.timer);
    waiter.resolve(Boolean(ready));
  }
}

function waitForGeminiReady(runtime, timeoutMs = 20_000) {
  if (runtime.geminiReady) return Promise.resolve(true);
  return new Promise((resolve) => {
    const waiter = {
      resolve,
      timer: setTimeout(() => {
        const index = runtime.geminiWaiters.indexOf(waiter);
        if (index >= 0) runtime.geminiWaiters.splice(index, 1);
        resolve(false);
      }, timeoutMs)
    };
    runtime.geminiWaiters.push(waiter);
  });
}

async function installGeminiBridge(runtime) {
  if (!runtime || runtime.disposed) return false;
  const contents = runtime.view?.webContents;
  if (!contents || contents.isDestroyed()) return false;
  if (!isUrlOnOrigin(contents.getURL(), TAB_URLS.gemini)) {
    runtime.geminiReady = false;
    return false;
  }
  if (runtime.geminiInjectionPromise) return runtime.geminiInjectionPromise;

  runtime.geminiInjectionPromise = (async () => {
    const shim = readAppText("gemini-page-shim.js");
    const content = readResourceText(
      "extensions/gemini-browser-mcp-enhanced/content.js"
    );
    if (!shim || !content) {
      resolveGeminiWaiters(runtime, false);
      return false;
    }

    try {
      await contents.executeJavaScript(shim, true);
      await contents.executeJavaScript(content, true);
      runtime.geminiReady = true;
      resolveGeminiWaiters(runtime, true);
      log("info", "Gemini page bridge injected.");
      await dispatchGeminiCommand(runtime, {
        action: "setTheme",
        theme: appState.theme
      });
      return true;
    } catch (error) {
      runtime.geminiReady = false;
      runtime.geminiInjectionPromise = null;
      resolveGeminiWaiters(runtime, false);
      log("warn", `Gemini bridge injection failed: ${error?.message || error}`);
      return false;
    }
  })();

  return runtime.geminiInjectionPromise;
}

async function dispatchGeminiCommand(runtime, command) {
  if (!runtime?.geminiReady) return false;
  const contents = runtime.view?.webContents;
  if (!contents || contents.isDestroyed()) return false;
  try {
    await contents.executeJavaScript(
      `window.__agenthubGeminiDispatch(${JSON.stringify(command)}); true;`,
      true
    );
    return true;
  } catch (error) {
    log("warn", `Gemini command dispatch failed: ${error?.message || error}`);
    return false;
  }
}

async function fetchGeminiImage(sessionHandle, item) {
  const rawUrl = String(item.url || "");
  if (!/^https?:\/\//i.test(rawUrl)) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25_000);
  try {
    const response = await sessionHandle.fetch(rawUrl, {
      credentials: "include",
      redirect: "follow",
      signal: controller.signal
    });
    if (!response.ok) return null;
    const contentLength = Number(response.headers.get("content-length") || 0);
    if (contentLength > 20 * 1024 * 1024) return null;
    const buffer = Buffer.from(await response.arrayBuffer());
    if (!buffer.length || buffer.length > 20 * 1024 * 1024) return null;
    return {
      mimeType: String(response.headers.get("content-type") || "image/png").split(";")[0].trim(),
      base64: buffer.toString("base64"),
      width: Number(item.width) || 0,
      height: Number(item.height) || 0,
      alt: typeof item.alt === "string" ? item.alt : ""
    };
  } catch (error) {
    log("warn", `Gemini image fetch failed: ${error?.message || error}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function resolveGeminiImages(rawImages) {
  if (!Array.isArray(rawImages) || rawImages.length === 0) return [];
  const geminiSession = session.fromPartition("persist:gemini");
  const resolved = [];

  for (const item of rawImages.slice(0, 4)) {
    if (!item || typeof item !== "object") continue;
    if (typeof item.base64 === "string" && item.base64.trim()) {
      resolved.push({
        mimeType: typeof item.mimeType === "string" && item.mimeType ? item.mimeType : "image/png",
        base64: item.base64,
        width: Number(item.width) || 0,
        height: Number(item.height) || 0,
        alt: typeof item.alt === "string" ? item.alt : ""
      });
      continue;
    }
    if (typeof item.url === "string") {
      const fetched = await fetchGeminiImage(geminiSession, item);
      if (fetched) resolved.push(fetched);
    }
  }
  return resolved;
}

async function handleGeminiAsk({ prompt, requestId }) {
  if (!geminiBridgeClient) return;
  const runtime = ensureTab("gemini");
  if (!runtime.attached && !runtime.detached) {
    parkGeminiViewOffscreen(runtime);
  }
  void ensureTabLoaded("gemini");
  const ready = await waitForGeminiReady(runtime, 20_000);
  if (!ready) {
    geminiBridgeClient.sendResponse({
      requestId,
      text: "Error: Gemini page is not ready. Open the Gemini tab, complete sign-in, then retry.",
      images: []
    });
    return;
  }

  const dispatched = await dispatchGeminiCommand(runtime, {
    action: "inject",
    prompt,
    requestId
  });
  if (!dispatched) {
    geminiBridgeClient.sendResponse({
      requestId,
      text: "Error: Failed to dispatch the prompt into the embedded Gemini page.",
      images: []
    });
  }
}

async function handleGeminiResponse(payload) {
  if (!geminiBridgeClient || !payload || payload.action !== "response") return;
  const requestId = payload.requestId;
  if (requestId === undefined) return;
  const text = typeof payload.text === "string" ? payload.text : String(payload.text ?? "");

  try {
    const images = await resolveGeminiImages(payload.images);
    geminiBridgeClient.sendResponse({ requestId, text, images });
  } catch (error) {
    log("warn", `Gemini response relay failed: ${error?.message || error}`);
    geminiBridgeClient.sendResponse({
      requestId,
      text: `Error: ${error?.message || error}`,
      images: []
    });
  }
}

function applyTheme(theme) {
  appState.theme = theme === "dark" ? "dark" : "light";
  nativeTheme.themeSource = appState.theme;
  if (mainWindow && !mainWindow.isDestroyed()) {
    try {
      mainWindow.setBackgroundColor(appState.theme === "dark" ? "#111422" : "#F7F8FC");
    } catch {
      // ignore
    }
  }
  sendAllBarStates();
  if (museSlot) void museSlot.setTheme(appState.theme);
  if (happySlot) void happySlot.setTheme(appState.theme);
  const geminiRuntime = tabRecords.get("gemini");
  if (geminiRuntime?.geminiReady) {
    void dispatchGeminiCommand(geminiRuntime, {
      action: "setTheme",
      theme: appState.theme
    });
  }
}

function switchTab(tabId, viewport) {
  if (!TAB_LABELS[tabId]) return;
  hideAllMainDockedViews();
  appState.activeTab = tabId;
  updateWindowTitle();

  if (DOCK_TABS.has(tabId)) {
    const normalized = sanitizeViewport(viewport);
    if (normalized) {
      appState.viewports[tabId] = normalized;
      appState.viewport = normalized;
      const runtime = ensureTab(tabId);
      runtime.lastViewport = normalized;
    }
    attachTab(tabId, normalized || appState.viewports[tabId] || appState.viewport);
  } else {
    sendDockStatus(tabId, {
      docked: false,
      attached: false,
      detached: false,
      message: "Attached: embedded views are hidden while this panel is active."
    });
  }
}

function launchApp(target, viewport) {
  if (!DOCK_TABS.has(target)) return;
  appState.activeTab = target;
  updateWindowTitle();
  attachTab(target, viewport || appState.viewports[target] || appState.viewport);
}

async function launchAll() {
  if (servicesManager) {
    void servicesManager.ensureServices({ waitForHub: false }).catch((error) => {
      log("warn", `Service refresh failed: ${error?.message || error}`);
    });
  }
  await Promise.allSettled([...DOCK_TABS].map((tabId) => ensureTabLoaded(tabId)));
  if (DOCK_TABS.has(appState.activeTab)) {
    sendShellStatus(appState.activeTab, "Attached: all embedded apps warmed in the background.");
  }
}

/**
 * Reloads one tab's own view. Used by the bar's Reload and by the Electron
 * toolbar's "刷新页面", so a built-in Happy / Muse4AI page can be reloaded
 * without tearing its slot down (the loopback server and the daemon stay up).
 */
function reloadTab(tabId) {
  const runtime = tabRecords.get(tabId);
  const contents = runtime?.view?.webContents;
  if (!contents || contents.isDestroyed()) return false;
  try {
    contents.reload();
    return true;
  } catch (error) {
    log("warn", `[${tabId}] reload failed: ${error?.message || error}`);
    return false;
  }
}

async function performBrowserAction(tabId, action, payload = {}) {
  const runtime = tabRecords.get(tabId);
  if (!runtime) return false;
  const contents = runtime.view?.webContents;
  if (!contents || contents.isDestroyed()) return false;
  void ensureTabLoaded(tabId);

  switch (String(action || "")) {
    case "back":
      goBack(contents);
      return true;
    case "forward":
      goForward(contents);
      return true;
    case "reload":
      return reloadTab(tabId);
    case "stop":
      contents.stop();
      return true;
    case "navigate": {
      const normalized = normalizeNavigationUrl(payload.url);
      if (!normalized) return false;
      try {
        await contents.loadURL(normalized);
        return true;
      } catch (error) {
        log("warn", `Navigation failed: ${error?.message || error}`);
        return false;
      }
    }
    case "openExternal":
      return openExternalSafe(contents.getURL());
    case "popout":
    case "undock":
      return undockTab(tabId);
    default:
      return false;
  }
}

async function handleShellMessage(payload) {
  if (!payload || typeof payload !== "object" || typeof payload.type !== "string") return;

  switch (payload.type) {
    case "switchTab": {
      const tabId = String(payload.tab || "");
      if (TAB_LABELS[tabId]) switchTab(tabId, payload.viewport);
      break;
    }
    case "updateViewport": {
      const viewport = sanitizeViewport(payload.viewport);
      if (!viewport) break;
      appState.viewport = viewport;
      const tabId = appState.activeTab;
      if (DOCK_TABS.has(tabId)) {
        const runtime = ensureTab(tabId);
        runtime.lastViewport = viewport;
        appState.viewports[tabId] = viewport;
        if (!runtime.detached && !appState.modalVisible) {
          const wasAttached = runtime.attached;
          const attached = layoutTabInMain(tabId, viewport);
          if (attached && !wasAttached && appState.activeTab === tabId) {
            sendDockStatus(tabId, {
              docked: true,
              attached: true,
              detached: false,
              message: "Attached: embedded Chromium view docked in the main window."
            });
          }
        }
      }
      break;
    }
    case "setModalVisible": {
      appState.modalVisible = Boolean(payload.visible);
      if (appState.modalVisible) {
        hideAllMainDockedViews();
      } else if (DOCK_TABS.has(appState.activeTab)) {
        attachTab(appState.activeTab, appState.viewports[appState.activeTab] || appState.viewport);
      }
      break;
    }
    case "launchApp":
      launchApp(String(payload.target || ""), payload.viewport);
      break;
    case "launchAll":
      await launchAll();
      break;
    case "reattach": {
      const tabId = String(payload.tab || appState.activeTab);
      if (!DOCK_TABS.has(tabId)) break;
      const viewport = sanitizeViewport(payload.viewport);
      if (viewport) {
        appState.viewports[tabId] = viewport;
        appState.viewport = viewport;
        const runtime = ensureTab(tabId);
        runtime.lastViewport = viewport;
      }
      if (tabRecords.get(tabId)?.detached) {
        reattachTab(tabId);
        break;
      }
      if (appState.activeTab === tabId) {
        attachTab(tabId, viewport);
        // Still in the main window: the Electron toolbar's button reads
        // "刷新页面", so the same message may ask for a refresh in place.
        if (payload.reload) reloadTab(tabId);
      }
      break;
    }
    case "undockCurrent":
      if (DOCK_TABS.has(appState.activeTab)) undockTab(appState.activeTab);
      break;
    case "browserAction": {
      const tabId = DOCK_TABS.has(payload.tab) ? payload.tab : appState.activeTab;
      if (!DOCK_TABS.has(tabId)) break;
      await performBrowserAction(tabId, payload.action, payload);
      break;
    }
    case "openExternal":
      openExternalSafe(payload.url);
      break;
    case "setTheme":
      applyTheme(payload.theme);
      break;
    case "setLang":
      appState.lang = payload.lang === "en" ? "en" : "zh";
      updateWindowTitle();
      buildApplicationMenu();
      refreshTrayMenu();
      sendAllBarStates();
      break;
    default:
      break;
  }
}

function disposeRuntime(runtime) {
  if (!runtime || runtime.disposed) return;
  runtime.disposed = true;
  if (runtime.geminiWaiters?.length) resolveGeminiWaiters(runtime, false);

  if (runtime.detachedWindow && !runtime.detachedWindow.isDestroyed()) {
    runtime.detachedWindow.__agenthubAllowClose = true;
    try {
      runtime.detachedWindow.destroy();
    } catch {
      // ignore
    }
  }
  runtime.detachedWindow = null;
  runtime.detached = false;
  runtime.attached = false;

  removeViewsFromHost(runtime);

  if (runtime.id === "muse4ai" && museSlot && runtime.view === museSlot.view) {
    museSlot.dispose();
  } else if (runtime.id === "happy" && happySlot && runtime.view === happySlot.view) {
    happySlot.dispose();
  } else if (runtime.view?.webContents) {
    closeWebContents(runtime.view.webContents);
  }
  if (runtime.bar?.webContents) {
    barOwners.delete(runtime.bar.webContents.id);
    closeWebContents(runtime.bar.webContents);
  }
}

function disposeAllTabs() {
  for (const runtime of tabRecords.values()) disposeRuntime(runtime);
  tabRecords.clear();
  barOwners.clear();
  museSlot = null;
  happySlot = null;
}

async function createShellWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.show();
    mainWindow.focus();
    return mainWindow;
  }

  appState.activeTab = "command";
  appState.modalVisible = false;
  appState.viewports = {};
  appState.viewport = null;

  const iconPath = path.join(resolveResourceRoot(), "assets", "icon.png");
  const windowOptions = {
    width: 1440,
    height: 900,
    minWidth: 980,
    minHeight: 680,
    show: false,
    title: `${TAB_LABELS.command[appState.lang]} — ${PRODUCT_NAME} · AgentHub Mesh`,
    backgroundColor: appState.theme === "dark" ? "#111422" : "#F7F8FC",
    autoHideMenuBar: process.platform !== "darwin",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true
    }
  };
  if (fs.existsSync(iconPath)) windowOptions.icon = iconPath;

  const win = new BrowserWindow(windowOptions);
  mainWindow = win;
  win.on("page-title-updated", (event) => {
    event.preventDefault();
    updateWindowTitle();
  });
  win.on("close", (event) => {
    if (appQuitting) return;
    if (!tray || tray.isDestroyed()) return;
    event.preventDefault();
    win.hide();
  });
  win.webContents.setWindowOpenHandler((details) => handleWindowOpen(null, details));
  win.webContents.on("did-create-window", (childWindow) => configurePopupWindow(childWindow, null));
  win.webContents.on("will-navigate", (event, targetUrl) => {
    if (!isSameOrigin(targetUrl, HUB_BASE_URL)) {
      event.preventDefault();
      openExternalSafe(targetUrl);
    }
  });
  win.on("closed", () => {
    if (mainWindow === win) mainWindow = null;
    disposeAllTabs();
  });

  const targetUrl = `${HUB_BASE_URL}/?shell=1&host=electron`;
  let loaded = false;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await win.loadURL(targetUrl);
      loaded = true;
      break;
    } catch (error) {
      log("warn", `Hub UI load attempt ${attempt + 1} failed: ${error?.message || error}`);
      if (attempt < 2) await delay(700);
    }
  }
  if (!loaded) log("error", `Unable to load Hub UI at ${targetUrl}.`);
  if (!win.isDestroyed()) {
    win.show();
    win.focus();
  }
  return win;
}

function buildApplicationMenu() {
  if (process.platform !== "darwin") {
    Menu.setApplicationMenu(null);
    return;
  }

  const template = [
    {
      label: PRODUCT_NAME,
      submenu: [
        { role: "about" },
        { type: "separator" },
        { role: "services" },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit" }
      ]
    },
    { role: "fileMenu" },
    { role: "editMenu" },
    {
      label: appState.lang === "en" ? "View" : "视图",
      submenu: [
        { role: "reload" },
        { role: "forceReload" },
        { role: "toggleDevTools" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" }
      ]
    },
    { role: "windowMenu" },
    {
      label: appState.lang === "en" ? "Help" : "帮助",
      submenu: [
        {
          label: "AgentHub Mesh",
          click: () => openExternalSafe("https://github.com/KoreYoshiMiao/gods-workhorse-office")
        }
      ]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function buildTrayMenu() {
  const english = appState.lang === "en";
  return Menu.buildFromTemplate([
    {
      label: english ? "Show Main Window" : "显示主窗口",
      click: () => restoreMainWindowFromTray()
    },
    { type: "separator" },
    {
      label: english ? "Exit Office" : "退出办公室",
      click: () => {
        appQuitting = true;
        app.quit();
      }
    }
  ]);
}

function restoreMainWindowFromTray() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    void createShellWindow().catch((error) => {
      log("error", `Tray window creation failed: ${error?.stack || error}`);
    });
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function createTray() {
  if (tray && !tray.isDestroyed()) return tray;
  try {
    const iconPath = path.join(resolveResourceRoot(), "assets", "icon.png");
    if (!fs.existsSync(iconPath)) {
      log("warn", `Tray icon skipped: ${iconPath} does not exist.`);
      return null;
    }
    const image = nativeImage.createFromPath(iconPath);
    if (!image || image.isEmpty()) {
      log("warn", `Tray icon skipped: ${iconPath} could not be decoded.`);
      return null;
    }
    tray = new Tray(image);
    tray.setToolTip("上帝的牛马办公室 — AgentHub Mesh");
    tray.setContextMenu(buildTrayMenu());
    tray.on("click", () => restoreMainWindowFromTray());
    tray.on("double-click", () => restoreMainWindowFromTray());
    return tray;
  } catch (error) {
    log("warn", `Tray icon setup failed: ${error?.message || error}`);
    tray = null;
    return null;
  }
}

function destroyTray() {
  if (!tray) return;
  try {
    if (!tray.isDestroyed()) tray.destroy();
  } catch {
    // ignore teardown races
  }
  tray = null;
}

function refreshTrayMenu() {
  if (!tray || tray.isDestroyed()) return;
  try {
    tray.setContextMenu(buildTrayMenu());
    tray.setToolTip(
      appState.lang === "en"
        ? "God's Workhorse Office — AgentHub Mesh"
        : "上帝的牛马办公室 — AgentHub Mesh"
    );
  } catch {
    // ignore tray refresh races
  }
}

function registerIpcHandlers() {
  if (ipcRegistered) return;
  ipcRegistered = true;

  ipcMain.on("agenthub:shell-message", (event, payload) => {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) return;
    void handleShellMessage(payload).catch((error) => {
      log("error", `Shell message failed: ${error?.stack || error}`);
    });
  });

  ipcMain.on("agenthub:browser-bar-ready", (event) => {
    const tabId = barOwners.get(event.sender.id);
    if (tabId) sendBarState(tabId);
  });

  ipcMain.on("agenthub:browser-bar-action", (event, payload) => {
    const tabId = barOwners.get(event.sender.id);
    if (!tabId || !payload || typeof payload !== "object") return;
    void performBrowserAction(tabId, payload.action, payload).catch((error) => {
      log("warn", `Browser bar action failed: ${error?.message || error}`);
    });
  });

  ipcMain.on("agenthub:gemini-response", (event, payload) => {
    const runtime = tabRecords.get("gemini");
    if (!runtime?.view?.webContents || event.sender.id !== runtime.view.webContents.id) return;
    void handleGeminiResponse(payload);
  });

  ipcMain.handle("agenthub:gemini-sleep", async (_event, ms) => {
    const clamped = Math.max(0, Math.min(Number(ms) || 0, 30_000));
    if (clamped > 0) {
      await new Promise((resolve) => setTimeout(resolve, clamped));
    }
    return { ok: true };
  });

  ipcMain.handle("agenthub:gemini-native-submit", async (event, coords) => {
    const runtime = tabRecords.get("gemini");
    const contents = runtime?.view?.webContents;
    if (!contents || contents.isDestroyed() || event.sender.id !== contents.id) {
      return { ok: false };
    }
    try {
      contents.setBackgroundThrottling(false);
      const x = Math.round(Number(coords?.x));
      const y = Math.round(Number(coords?.y));
      if (Number.isFinite(x) && Number.isFinite(y) && x > 0 && y > 0) {
        contents.sendInputEvent({ type: "mouseMove", x, y });
        contents.sendInputEvent({ type: "mouseDown", x, y, button: "left", clickCount: 1 });
        await new Promise((r) => setTimeout(r, 40));
        contents.sendInputEvent({ type: "mouseUp", x, y, button: "left", clickCount: 1 });
        await new Promise((r) => setTimeout(r, 250));
      }
      contents.sendInputEvent({ type: "keyDown", keyCode: "Return" });
      contents.sendInputEvent({ type: "char", keyCode: "Return" });
      contents.sendInputEvent({ type: "keyUp", keyCode: "Return" });
      return { ok: true };
    } catch (error) {
      log("warn", `Gemini native submit failed: ${error?.message || error}`);
      return { ok: false };
    }
  });
}

async function bootstrap() {
  app.setAboutPanelOptions({
    applicationName: PRODUCT_NAME,
    applicationVersion: app.getVersion(),
    version: app.getVersion()
  });

  chromeUserAgent = buildCleanChromeUserAgent();
  app.userAgentFallback = chromeUserAgent;
  try {
    session.fromPartition("persist:gemini").setUserAgent(chromeUserAgent);
  } catch (error) {
    log("warn", `Unable to configure Gemini session User-Agent: ${error?.message || error}`);
  }

  registerIpcHandlers();
  buildApplicationMenu();

  servicesManager = new ServicesManager({
    resourceRoot: resolveResourceRoot(),
    appPath: resolveAppPath(),
    userDataPath: app.getPath("userData"),
    logger: log,
    isPackaged: app.isPackaged
  });

  const serviceState = await servicesManager
    .ensureServices({ waitForHub: true })
    .catch((error) => {
      log("error", `Service bootstrap failed: ${error?.stack || error}`);
      return { hubReady: false };
    });
  log(
    "info",
    `Local services ready: hub=${serviceState?.hubReady ? "yes" : "no"}, ` +
      `gemini=${GEMINI_WS_PORT}, muse=${MUSE_GUARD_PORT}.`
  );

  geminiBridgeClient = new GeminiBridgeClient({
    url: `ws://127.0.0.1:${GEMINI_WS_PORT}`,
    logger: log
  });
  geminiBridgeClient.on("ask", (message) => {
    void handleGeminiAsk(message).catch((error) => {
      log("warn", `Gemini ask handling failed: ${error?.message || error}`);
      geminiBridgeClient?.sendResponse({
        requestId: message?.requestId,
        text: `Error: ${error?.message || error}`,
        images: []
      });
    });
  });
  geminiBridgeClient.on("theme", (theme) => applyTheme(theme));
  geminiBridgeClient.start();

  await createShellWindow();
  createTray();
}

if (!isPrimaryInstance) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      void createShellWindow().catch((error) => {
        log("error", `Second-instance window creation failed: ${error?.stack || error}`);
      });
      return;
    }
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  app.on("activate", () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
      mainWindow.focus();
      return;
    }
    void (async () => {
      if (servicesManager) {
        await servicesManager.ensureServices({ waitForHub: true }).catch(() => {});
      }
      await createShellWindow();
    })().catch((error) => log("error", `Activate failed: ${error?.stack || error}`));
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });

  app.on("before-quit", (event) => {
    if (shutdownComplete) return;
    appQuitting = true;

    const hasOwnedChildren = Boolean(servicesManager?.hasOwnedChildren());
    if (!hasOwnedChildren) {
      try {
        geminiBridgeClient?.stop();
      } catch {
        // ignore
      }
      shutdownComplete = true;
      return;
    }

    event.preventDefault();
    if (shutdownStarted) return;
    shutdownStarted = true;

    void (async () => {
      try {
        geminiBridgeClient?.stop();
      } catch {
        // ignore
      }
      try {
        await servicesManager?.stopAll({ graceMs: 3000 });
      } catch (error) {
        log("warn", `Service shutdown failed: ${error?.message || error}`);
      } finally {
        shutdownComplete = true;
        app.quit();
      }
    })();
  });

  app.on("will-quit", () => {
    shutdownComplete = true;
    appQuitting = true;
    destroyTray();
  });

  process.on("SIGINT", () => app.quit());
  process.on("SIGTERM", () => app.quit());
  process.on("uncaughtException", (error) => {
    log("error", `Uncaught exception: ${error?.stack || error}`);
  });
  process.on("unhandledRejection", (error) => {
    log("error", `Unhandled rejection: ${error?.stack || error}`);
  });

  app
    .whenReady()
    .then(bootstrap)
    .catch((error) => {
      log("error", `Bootstrap failed: ${error?.stack || error}`);
      app.quit();
    });
}
