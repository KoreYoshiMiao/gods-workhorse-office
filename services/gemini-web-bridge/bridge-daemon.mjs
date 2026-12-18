#!/usr/bin/env node
/**
 * Gemini Web bridge daemon.
 *
 * Exposes a loopback-only MCP HTTP endpoint (127.0.0.1:8086) and a WebSocket
 * endpoint (127.0.0.1:8085) used by the bundled Chrome extension. Prompts are
 * dispatched through one strict FIFO queue with concurrency 1 and a 5 second
 * anti-ban cooldown. Requests are never retried automatically.
 */

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const WebSocket = require("ws");
const WebSocketServer = WebSocket.WebSocketServer || WebSocket.Server;

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ── Configuration ────────────────────────────────────────────────────────────

const LOOPBACK_HOST = "127.0.0.1";
const WS_PORT = parsePort(process.env.GEMINI_WS_PORT, 8085);
const HTTP_PORT = parsePort(process.env.GEMINI_HTTP_PORT, 8086);
const COOLDOWN_MS = 5000;
const REQUEST_TIMEOUT_MS = parsePositiveInt(process.env.GEMINI_REQUEST_TIMEOUT_MS, 610_000);
const HANDSHAKE_TIMEOUT_MS = parsePositiveInt(process.env.GEMINI_HANDSHAKE_TIMEOUT_MS, 4_000);
const ACK_TIMEOUT_MS = parsePositiveInt(process.env.GEMINI_ACK_TIMEOUT_MS, 5_000);
const RECONNECT_GRACE_MS = parsePositiveInt(process.env.GEMINI_RECONNECT_GRACE_MS, 5_000);
const HUB_MIRROR_URL = process.env.AGENTHUB_MIRROR_URL || "http://127.0.0.1:47880/api/mirror/ingest";
const MAX_HTTP_BODY_BYTES = 4 * 1024 * 1024;
const MAX_WS_PAYLOAD_BYTES = 50 * 1024 * 1024;
const IMAGES_DIR =
  process.env.GEMINI_IMAGES_DIR || path.resolve(__dirname, "../../pictures/gemini");
const MAX_SAVED_IMAGES = 4;

const SUPPORTED_PROTOCOL_VERSIONS = [
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
];
const DEFAULT_PROTOCOL_VERSION = "2025-03-26";

const TOOLS = [
  {
    name: "ask_gemini_web",
    description:
      "Send a prompt to Gemini Pro via the local Chrome extension and return the response. " +
      "Automatically captures and saves generated images into the local Gemini images directory " +
      "and returns their absolute file paths.",
    inputSchema: {
      type: "object",
      properties: {
        prompt: {
          type: "string",
          description: "The prompt to send to Gemini",
        },
      },
      required: ["prompt"],
    },
  },
];

const EXTENSION_ERROR_PREFIXES = [
  "Error: No Gemini tab open.",
  "Error sending to content script:",
  "Error: Input field not found",
  "Error: Send button not found",
  "Error: Prompt was not submitted",
  "Error: No response text extracted",
];

function parsePort(raw, fallback) {
  if (raw === undefined || raw === "") return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new Error(`Invalid port value: ${raw}`);
  }
  return parsed;
}

function parsePositiveInt(raw, fallback) {
  if (raw === undefined || raw === "") return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`Invalid positive integer value: ${raw}`);
  }
  return parsed;
}

// ── Console Logger ──────────────────────────────────────────────────────────

function log(level, message) {
  const line = `[${new Date().toISOString()}] [${level}] ${message}`;
  try {
    if (level === "ERROR") {
      console.error(line);
    } else {
      console.log(line);
    }
  } catch {
    // Ignore stdout/stderr EPIPE when running detached/silently.
  }
}

process.on("uncaughtException", (err) => {
  if (err?.code === "EPIPE" || /EPIPE/i.test(err?.message || "")) {
    return;
  }
  log("ERROR", `Uncaught exception: ${err?.stack || err}`);
});

process.on("unhandledRejection", (err) => {
  log("ERROR", `Unhandled rejection: ${err?.stack || err}`);
});

// ── Chrome Extension WebSocket State ────────────────────────────────────────

const extensionClients = new Set();
const extensionMeta = new Map();
const extensionWaiters = new Set();
let chromeClient = null;
let chromeClientVersion = null;
let requestIdCounter = 0;
let rejectedHandshakeCount = 0;
let lastRejectedHandshakeLogAt = 0;

/**
 * Active in-flight request waiting for the Chrome extension response.
 * Strictly at most one active request at any time (concurrency = 1).
 */
let activeRequest = null;

function notifyExtensionWaiters() {
  if (!isExtensionConnected() || extensionWaiters.size === 0) return;
  for (const wake of [...extensionWaiters]) {
    extensionWaiters.delete(wake);
    try {
      wake(true);
    } catch {
      // ignore waiter errors
    }
  }
}

function waitForExtensionReconnect(timeoutMs = RECONNECT_GRACE_MS, signal = null) {
  if (isExtensionConnected()) return Promise.resolve(true);
  if (timeoutMs <= 0) return Promise.resolve(false);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      extensionWaiters.delete(finish);
      if (signal) signal.removeEventListener("abort", onAbort);
      resolve(ok);
    };
    const onAbort = () => finish(false);
    const timer = setTimeout(() => finish(isExtensionConnected()), timeoutMs);
    extensionWaiters.add(finish);
    if (signal) {
      if (signal.aborted) {
        finish(false);
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });
}

function getOpenExtensionClients() {
  const open = [];
  for (const client of extensionClients) {
    if (client && client.readyState === WebSocket.OPEN) {
      open.push(client);
    }
  }
  open.sort((a, b) => {
    const ma = extensionMeta.get(a) || {};
    const mb = extensionMeta.get(b) || {};
    const readyA = ma.hasGeminiTab ? 1 : 0;
    const readyB = mb.hasGeminiTab ? 1 : 0;
    if (readyA !== readyB) return readyB - readyA;
    if (a === chromeClient && b !== chromeClient) return -1;
    if (b === chromeClient && a !== chromeClient) return 1;
    return (mb.lastSeenAt || 0) - (ma.lastSeenAt || 0);
  });
  return open;
}

function getReadyExtensionCount() {
  return getOpenExtensionClients().filter((c) => Boolean(extensionMeta.get(c)?.hasGeminiTab)).length;
}

function isExtensionConnected() {
  return getOpenExtensionClients().length > 0;
}

function refreshPreferredExtension() {
  const open = getOpenExtensionClients();
  chromeClient = open[0] || null;
  chromeClientVersion = chromeClient ? extensionMeta.get(chromeClient)?.version || null : null;
}

function setActiveExtension(ws, reason, meta = {}) {
  const isNew = !extensionClients.has(ws);
  extensionClients.add(ws);
  const prev = extensionMeta.get(ws) || {};
  const next = {
    version: typeof meta.version === "string" && meta.version.trim() ? meta.version.trim() : prev.version || null,
    hasGeminiTab: typeof meta.hasGeminiTab === "boolean" ? meta.hasGeminiTab : Boolean(prev.hasGeminiTab),
    tabCount: Number.isInteger(meta.tabCount) ? meta.tabCount : prev.tabCount || 0,
    lastSeenAt: Date.now(),
  };
  extensionMeta.set(ws, next);
  refreshPreferredExtension();
  if (isNew || reason === "identify:extension") {
    log(
      "INFO",
      `Chrome extension ready (${reason}${next.version ? `, v${next.version}` : ""}, tabs=${next.tabCount}, pool=${getOpenExtensionClients().length})`
    );
  }
  notifyExtensionWaiters();
}

function dropExtensionClient(ws, reason) {
  extensionClients.delete(ws);
  extensionMeta.delete(ws);
  if (chromeClient === ws) {
    refreshPreferredExtension();
    log("INFO", `Preferred extension removed (${reason}, remaining pool=${getOpenExtensionClients().length})`);
  }
}

function settleActiveRequest(result) {
  if (!activeRequest || activeRequest.settled) return;
  const req = activeRequest;
  req.settled = true;
  clearTimeout(req.timeout);
  if (req.ackTimeout) clearTimeout(req.ackTimeout);
  activeRequest = null;
  req.resolve(result);
}

function emitHubMirror(payload) {
  if (!HUB_MIRROR_URL || /^0|false|off|disabled$/i.test(String(process.env.AGENTHUB_MIRROR_DISABLED || ""))) {
    return;
  }
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 1500);
  timer.unref?.();
  fetch(HUB_MIRROR_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: ac.signal,
  })
    .catch(() => {})
    .finally(() => clearTimeout(timer));
}

function isKnownExtensionErrorText(text) {
  if (typeof text !== "string") return false;
  return EXTENSION_ERROR_PREFIXES.some((prefix) => text.startsWith(prefix));
}

function formatTimestampForFilename(date = new Date()) {
  const pad2 = (n) => String(n).padStart(2, "0");
  return (
    `${date.getFullYear()}` +
    `${pad2(date.getMonth() + 1)}` +
    `${pad2(date.getDate())}-` +
    `${pad2(date.getHours())}` +
    `${pad2(date.getMinutes())}` +
    `${pad2(date.getSeconds())}`
  );
}

function extensionFromMimeOrBuffer(mimeType, buffer) {
  const normalized = String(mimeType || "").split(";")[0].trim().toLowerCase();
  if (normalized === "image/png") return "png";
  if (normalized === "image/jpeg" || normalized === "image/jpg") return "jpg";
  if (normalized === "image/webp") return "webp";
  if (normalized === "image/gif") return "gif";

  if (buffer && buffer.length >= 4) {
    if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
      return "png";
    }
    if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
      return "jpg";
    }
    if (
      buffer.length >= 12 &&
      buffer[0] === 0x52 &&
      buffer[1] === 0x49 &&
      buffer[2] === 0x46 &&
      buffer[3] === 0x46 &&
      buffer[8] === 0x57 &&
      buffer[9] === 0x45 &&
      buffer[10] === 0x42 &&
      buffer[11] === 0x50
    ) {
      return "webp";
    }
    if (buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x38) {
      return "gif";
    }
  }
  return "png";
}

function saveGeneratedImages(rawImages) {
  if (!Array.isArray(rawImages) || rawImages.length === 0) return [];

  try {
    fs.mkdirSync(IMAGES_DIR, { recursive: true });
  } catch (err) {
    log("ERROR", `Failed to create images directory ${IMAGES_DIR}: ${err?.message || err}`);
    return [];
  }

  const stamp = formatTimestampForFilename();
  const savedPaths = [];
  const items = rawImages.slice(0, MAX_SAVED_IMAGES);

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item || typeof item !== "object") continue;

    let rawBase64 = typeof item.base64 === "string" ? item.base64.trim() : "";
    if (!rawBase64) continue;

    const dataUrlMatch = /^data:([^;,]+)?(?:;base64)?,(.*)$/is.exec(rawBase64);
    let mimeType = item.mimeType;
    if (dataUrlMatch) {
      if (!mimeType && dataUrlMatch[1]) mimeType = dataUrlMatch[1];
      rawBase64 = dataUrlMatch[2];
    }

    const cleanBase64 = rawBase64.replace(/\s+/g, "");
    if (!cleanBase64) continue;

    try {
      const buffer = Buffer.from(cleanBase64, "base64");
      if (buffer.length === 0) continue;

      const ext = extensionFromMimeOrBuffer(mimeType, buffer);
      const idx = savedPaths.length + 1;
      let filename = `gemini-${stamp}-${idx}.${ext}`;
      let absPath = path.join(IMAGES_DIR, filename);
      if (fs.existsSync(absPath)) {
        filename = `gemini-${stamp}-${idx}-${Date.now()}.${ext}`;
        absPath = path.join(IMAGES_DIR, filename);
      }

      fs.writeFileSync(absPath, buffer);
      savedPaths.push(absPath);
      log("INFO", `Saved generated image (${buffer.length} bytes) to ${absPath}`);
    } catch (err) {
      log("WARN", `Failed to save generated image #${i + 1}: ${err?.message || err}`);
    }
  }

  return savedPaths;
}

// ── Serial FIFO Queue + 5000ms Anti-Ban Cooldown ────────────────────────────

const requestQueue = [];
let workerRunning = false;
let cooldownUntil = 0;
let cooldownTimer = null;

function cooldownRemainingMs() {
  return Math.max(0, cooldownUntil - Date.now());
}

function isBusy() {
  return Boolean(activeRequest !== null || workerRunning || cooldownRemainingMs() > 0);
}

function sleep(ms) {
  return new Promise((resolve) => {
    cooldownTimer = setTimeout(() => {
      cooldownTimer = null;
      resolve();
    }, ms);
  });
}

function enqueueGeminiAsk(prompt, signal, options = {}) {
  if (typeof prompt !== "string" || prompt.trim().length === 0) {
    return Promise.resolve({
      ok: false,
      text: "Error: 'prompt' must be a non-empty string.",
      isError: true,
    });
  }

  return new Promise((resolve) => {
    const item = {
      prompt,
      aborted: false,
      resolve,
      signal: signal || null,
      ownedByHub: Boolean(options?.ownedByHub),
      source: typeof options?.source === "string" && options.source ? options.source : "gemini-bridge",
      cwd: typeof options?.cwd === "string" && options.cwd ? options.cwd : "",
    };

    if (signal) {
      const onAbort = () => {
        if (item.aborted) return;
        const idx = requestQueue.indexOf(item);
        if (idx !== -1) {
          requestQueue.splice(idx, 1);
          item.aborted = true;
          log("INFO", "Removed queued request because HTTP client disconnected before dispatch");
          resolve({
            ok: false,
            text: "Error: Client disconnected before request was dispatched.",
            isError: true,
          });
        }
      };
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }

    requestQueue.push(item);
    void processQueue();
  });
}

async function processQueue() {
  if (workerRunning) return;
  workerRunning = true;

  try {
    while (requestQueue.length > 0) {
      const waitMs = cooldownRemainingMs();
      if (waitMs > 0) {
        log("INFO", `Anti-ban cooldown active: waiting ${waitMs}ms before next dispatch`);
        await sleep(waitMs);
      }

      const item = requestQueue.shift();
      if (!item || item.aborted) continue;

      if (!isExtensionConnected()) {
        log("INFO", `Chrome extension offline; waiting up to ${RECONNECT_GRACE_MS}ms for MV3 reconnect...`);
        await waitForExtensionReconnect(RECONNECT_GRACE_MS, item.signal);
      }

      if (item.aborted) continue;

      if (!isExtensionConnected()) {
        // Fail fast after reconnect grace window: never auto-retry blindly.
        log("WARN", "Rejecting request: no identified Chrome extension connected");
        item.resolve({
          ok: false,
          text: "Error: Chrome extension not connected (no identified extension on ws://127.0.0.1:8085). Open Chrome with https://gemini.google.com and make sure the Gemini Bridge extension is enabled.",
          isError: true,
        });
        continue;
      }

      const mirrorId = !item.ownedByHub ? `gemini_${Date.now()}_${++requestIdCounter}` : null;
      if (mirrorId) {
        emitHubMirror({
          jobId: mirrorId,
          engine: "gemini_web",
          source: item.source,
          cwd: item.cwd || undefined,
          phase: "running",
          prompt: item.prompt,
        });
      }

      const result = await dispatchSingleToExtension(item.prompt);

      if (mirrorId) {
        emitHubMirror({
          jobId: mirrorId,
          engine: "gemini_web",
          source: item.source,
          cwd: item.cwd || undefined,
          phase: result.isError ? "error" : "completed",
          prompt: item.prompt,
          text: result.text,
          images: result.images || [],
        });
      }

      // Enforce a strict cooldown after every dispatched request, whether it
      // succeeded, errored, or timed out, to prevent bursty traffic.
      cooldownUntil = Date.now() + COOLDOWN_MS;
      item.resolve(result);
    }
  } finally {
    workerRunning = false;
    if (requestQueue.length > 0) {
      void processQueue();
    }
  }
}

function dispatchSingleToExtension(prompt) {
  const candidates = getOpenExtensionClients();
  if (candidates.length === 0) {
    return Promise.resolve({
      ok: false,
      text: "Error: Chrome extension not connected. Open Chrome with https://gemini.google.com and the extension active.",
      isError: true,
    });
  }

  const requestId = `req_${Date.now()}_${++requestIdCounter}`;
  log("INFO", `Dispatching prompt (${prompt.length} chars) to extension (req: ${requestId}, pool=${candidates.length})`);

  return new Promise((resolve) => {
    const timeout = setTimeout(() => {
      log("ERROR", `Request ${requestId} timed out after ${REQUEST_TIMEOUT_MS}ms`);
      settleActiveRequest({
        ok: false,
        text: `Error: Request timed out after ${Math.round(REQUEST_TIMEOUT_MS / 1000)}s. Gemini may still be generating (req: ${requestId}).`,
        isError: true,
      });
    }, REQUEST_TIMEOUT_MS);

    activeRequest = {
      requestId,
      prompt,
      candidates,
      candidateIndex: 0,
      resolve,
      timeout,
      ackTimeout: null,
      acked: false,
      settled: false,
    };

    sendToCurrentCandidate();
  });
}

function failoverOrSettle(reasonText) {
  if (!activeRequest || activeRequest.settled) return;
  if (activeRequest.ackTimeout) {
    clearTimeout(activeRequest.ackTimeout);
    activeRequest.ackTimeout = null;
  }
  if (activeRequest.candidateIndex + 1 < activeRequest.candidates.length) {
    activeRequest.candidateIndex += 1;
    activeRequest.acked = false;
    sendToCurrentCandidate();
    return;
  }
  settleActiveRequest({
    ok: false,
    text: reasonText,
    isError: true,
  });
}

function sendToCurrentCandidate() {
  if (!activeRequest || activeRequest.settled) return;
  if (activeRequest.ackTimeout) {
    clearTimeout(activeRequest.ackTimeout);
    activeRequest.ackTimeout = null;
  }
  const { candidates, candidateIndex, prompt, requestId } = activeRequest;
  const target = candidates[candidateIndex];
  if (!target || target.readyState !== WebSocket.OPEN) {
    failoverOrSettle("Error: Chrome extension disconnected before prompt could be sent.");
    return;
  }
  activeRequest.acked = false;
  activeRequest.ackTimeout = setTimeout(() => {
    if (!activeRequest || activeRequest.settled || activeRequest.acked) return;
    log(
      "WARN",
      `Extension slot #${candidateIndex} did not ACK ${requestId} within ${ACK_TIMEOUT_MS}ms; dropping stale socket`
    );
    dropExtensionClient(target, "ack-timeout");
    try {
      target.terminate?.();
    } catch {
      // ignore
    }
    failoverOrSettle(
      `Error: Chrome extension did not acknowledge prompt within ${Math.round(ACK_TIMEOUT_MS / 1000)}s (stale/unresponsive socket). Please reload the Gemini Bridge extension.`
    );
  }, ACK_TIMEOUT_MS);

  try {
    target.send(JSON.stringify({ action: "ask", prompt, requestId }), (err) => {
      if (err) {
        log("ERROR", `WebSocket send error for ${requestId}: ${err.message}`);
        failoverOrSettle(`Error sending to extension: ${err.message}`);
      }
    });
  } catch (err) {
    log("ERROR", `WebSocket send threw for ${requestId}: ${err?.message || err}`);
    failoverOrSettle(`Error sending to extension: ${err?.message || String(err)}`);
  }
}

// ── WebSocket Server (127.0.0.1:WS_PORT) ────────────────────────────────────

const wss = new WebSocketServer({
  host: LOOPBACK_HOST,
  port: WS_PORT,
  maxPayload: MAX_WS_PAYLOAD_BYTES,
});

wss.on("listening", () => {
  log("INFO", `WebSocket server listening on ws://${LOOPBACK_HOST}:${WS_PORT}`);
});

wss.on("error", (err) => {
  log("ERROR", `WebSocket server error on ${LOOPBACK_HOST}:${WS_PORT}: ${err?.stack || err}`);
  if (err?.code === "EADDRINUSE") {
    process.exit(1);
  }
});

const keepaliveInterval = setInterval(() => {
  for (const client of getOpenExtensionClients()) {
    try {
      client.ping();
    } catch {
      // Ignore ping error; close/error handler cleans up.
    }
  }
}, 15_000);
keepaliveInterval.unref();

wss.on("connection", (ws, req) => {
  let identified = false;
  const handshakeTimer = setTimeout(() => {
    if (identified || ws.readyState !== WebSocket.OPEN) return;
    rejectedHandshakeCount += 1;
    const now = Date.now();
    if (now - lastRejectedHandshakeLogAt > 10_000) {
      const remote = req?.socket?.remoteAddress || "unknown";
      log(
        "WARN",
        `Closing unidentified WebSocket from ${remote} after ${HANDSHAKE_TIMEOUT_MS}ms (rejected=${rejectedHandshakeCount})`
      );
      lastRejectedHandshakeLogAt = now;
    }
    try {
      ws.close(4001, "Handshake timeout: identify required");
    } catch {
      try { ws.terminate?.(); } catch {}
    }
  }, HANDSHAKE_TIMEOUT_MS);
  handshakeTimer.unref?.();

  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch (err) {
      log("WARN", `Ignoring non-JSON WebSocket frame: ${err?.message}`);
      return;
    }

    if (!msg || typeof msg !== "object") return;

    if (msg.action === "identify") {
      if (msg.role === "extension") {
        identified = true;
        clearTimeout(handshakeTimer);
        setActiveExtension(ws, "identify:extension", {
          version: typeof msg.version === "string" ? msg.version : null,
          hasGeminiTab: typeof msg.hasGeminiTab === "boolean" ? msg.hasGeminiTab : undefined,
          tabCount: Number.isInteger(msg.tabCount) ? msg.tabCount : undefined,
        });
      }
      return;
    }

    if (msg.action === "status") {
      if (extensionClients.has(ws)) {
        setActiveExtension(ws, "status", {
          version: typeof msg.version === "string" ? msg.version : undefined,
          hasGeminiTab: typeof msg.hasGeminiTab === "boolean" ? msg.hasGeminiTab : undefined,
          tabCount: Number.isInteger(msg.tabCount) ? msg.tabCount : undefined,
        });
      }
      return;
    }

    if (msg.action === "ping") {
      if (extensionClients.has(ws)) {
        const meta = extensionMeta.get(ws);
        if (meta) meta.lastSeenAt = Date.now();
      }
      return;
    }

    if (msg.action === "ack") {
      if (activeRequest && (!msg.requestId || msg.requestId === activeRequest.requestId)) {
        activeRequest.acked = true;
        if (activeRequest.ackTimeout) {
          clearTimeout(activeRequest.ackTimeout);
          activeRequest.ackTimeout = null;
        }
        log("INFO", `Extension ACK received for ${activeRequest.requestId}`);
      }
      return;
    }

    if (msg.action === "ask") {
      identified = true;
      clearTimeout(handshakeTimer);
      if (extensionClients.has(ws)) {
        log("WARN", "Ignoring unexpected 'ask' message originating from extension socket");
        return;
      }
      const clientReqId = msg.requestId;
      const prompt = String(msg.prompt ?? "");
      void enqueueGeminiAsk(prompt, null, { source: "ws-client" }).then((result) => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ text: result.text, requestId: clientReqId }));
        }
      });
      return;
    }

    if (!extensionClients.has(ws)) {
      log("WARN", "Ignoring response frame from unidentified WebSocket");
      return;
    }

    if (!activeRequest) {
      log("WARN", `Received extension message with no active request (reqId: ${msg.requestId ?? "none"})`);
      return;
    }

    if (msg.requestId && msg.requestId !== activeRequest.requestId) {
      log("WARN", `Ignoring mismatched requestId ${msg.requestId} (expected ${activeRequest.requestId})`);
      return;
    }

    const text = typeof msg.text === "string" ? msg.text : String(msg.text ?? "");
    const shouldFailover =
      (text.startsWith("Error: No Gemini tab open") ||
        text.startsWith("Error sending to content script") ||
        text.startsWith("Error: Input field not found") ||
        text.startsWith("Error: Prompt was not submitted")) &&
      activeRequest.candidateIndex + 1 < activeRequest.candidates.length;
    if (shouldFailover) {
      log("INFO", `Extension slot #${activeRequest.candidateIndex} failed (${text.slice(0, 60)}); failing over to next profile`);
      activeRequest.candidateIndex += 1;
      activeRequest.acked = false;
      sendToCurrentCandidate();
      return;
    }
    const savedPaths = saveGeneratedImages(msg.images);
    const isErr = isKnownExtensionErrorText(text) && savedPaths.length === 0;
    if (!isErr) {
      const meta = extensionMeta.get(ws);
      if (meta) {
        meta.hasGeminiTab = true;
        meta.lastSeenAt = Date.now();
      }
      chromeClient = ws;
      chromeClientVersion = meta?.version || chromeClientVersion;
    }
    let finalText = text;
    if (savedPaths.length > 0) {
      const imageSection = `[已自动保存 Gemini 生成图片]\n${savedPaths.map((p) => `- ${p}`).join("\n")}`;
      finalText = text ? `${text}\n\n${imageSection}` : imageSection;
    }
    log(
      isErr ? "WARN" : "INFO",
      `Extension response (${text.length} chars, images=${savedPaths.length}, isError=${isErr}) for req ${activeRequest.requestId}`
    );
    settleActiveRequest({ ok: !isErr, text: finalText, images: savedPaths, isError: isErr });
  });

  ws.on("close", (code) => {
    clearTimeout(handshakeTimer);
    if (extensionClients.has(ws)) {
      dropExtensionClient(ws, `close:${code}`);
      if (activeRequest && !activeRequest.settled && activeRequest.candidates[activeRequest.candidateIndex] === ws) {
        failoverOrSettle("Error: Chrome extension disconnected while handling prompt.");
      }
    }
  });

  ws.on("error", (err) => {
    clearTimeout(handshakeTimer);
    if (extensionClients.has(ws)) {
      log("WARN", `Extension WebSocket error: ${err?.message || err}`);
      dropExtensionClient(ws, "error");
    }
  });
});

// ── MCP JSON-RPC 2.0 Stateless Handler ─────────────────────────────────────

function makeJsonRpcResult(id, result) {
  return { jsonrpc: "2.0", id, result };
}

function makeJsonRpcError(id, code, message, data) {
  const err = { code, message };
  if (data !== undefined) err.data = data;
  return { jsonrpc: "2.0", id: id ?? null, error: err };
}

function negotiateProtocolVersion(requested) {
  if (typeof requested === "string" && SUPPORTED_PROTOCOL_VERSIONS.includes(requested)) {
    return requested;
  }
  return DEFAULT_PROTOCOL_VERSION;
}

async function handleJsonRpcMessage(msg, abortSignal, requestMeta = {}) {
  if (!msg || typeof msg !== "object" || Array.isArray(msg) || msg.jsonrpc !== "2.0") {
    return makeJsonRpcError(null, -32600, "Invalid Request");
  }

  const hasId = Object.prototype.hasOwnProperty.call(msg, "id") && msg.id !== undefined;
  const method = msg.method;

  if (typeof method !== "string" || method.length === 0) {
    return hasId ? makeJsonRpcError(msg.id, -32600, "Invalid Request: missing method") : null;
  }

  if (!hasId) return null;

  const id = msg.id;
  const params = msg.params && typeof msg.params === "object" ? msg.params : {};

  switch (method) {
    case "initialize":
      return makeJsonRpcResult(id, {
        protocolVersion: negotiateProtocolVersion(params.protocolVersion),
        capabilities: { tools: {} },
        serverInfo: { name: "gemini-web-bridge", version: "2.0.0" },
      });

    case "ping":
      return makeJsonRpcResult(id, {});

    case "tools/list":
      return makeJsonRpcResult(id, { tools: TOOLS });

    case "tools/call": {
      const toolName = params.name;
      if (toolName !== "ask_gemini_web") {
        return makeJsonRpcError(id, -32602, `Unknown tool: ${String(toolName)}`);
      }
      const args = params.arguments && typeof params.arguments === "object" ? params.arguments : {};
      const prompt = args.prompt;
      if (typeof prompt !== "string" || prompt.trim().length === 0) {
        return makeJsonRpcError(id, -32602, "Invalid params: 'prompt' must be a non-empty string");
      }

      const outcome = await enqueueGeminiAsk(prompt, abortSignal, requestMeta);
      return makeJsonRpcResult(id, {
        content: [{ type: "text", text: outcome.text }],
        ...(outcome.isError ? { isError: true } : {}),
      });
    }

    default:
      return makeJsonRpcError(id, -32601, `Method not found: ${method}`);
  }
}

// ── HTTP Server (127.0.0.1:HTTP_PORT) ──────────────────────────────────────

function isAllowedLoopbackHost(hostHeader) {
  if (!hostHeader) return true;
  const normalized = String(hostHeader).trim().toLowerCase();
  return (
    /^127\.0\.0\.1(:\d+)?$/.test(normalized) ||
    /^localhost(:\d+)?$/.test(normalized) ||
    /^\[::1\](:\d+)?$/.test(normalized)
  );
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  if (res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;

    req.on("data", (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_HTTP_BODY_BYTES) {
        reject(Object.assign(new Error("Payload too large"), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve(JSON.parse(text));
      } catch {
        reject(Object.assign(new Error("Parse error: Invalid JSON"), { statusCode: 400 }));
      }
    });

    req.on("error", reject);
  });
}

const httpServer = http.createServer(async (req, res) => {
  if (!isAllowedLoopbackHost(req.headers.host)) {
    sendJson(res, 403, { error: "Forbidden: non-loopback Host header" });
    return;
  }

  const reqUrl = new URL(req.url || "/", `http://${LOOPBACK_HOST}:${HTTP_PORT}`);
  const pathname = reqUrl.pathname;

  if (pathname === "/health") {
    if (req.method !== "GET") {
      sendJson(res, 405, { error: "Method not allowed" }, { Allow: "GET" });
      return;
    }
    const readyExtensionCount = getReadyExtensionCount();
    sendJson(res, 200, {
      ok: true,
      extensionConnected: isExtensionConnected(),
      extensionCount: getOpenExtensionClients().length,
      readyExtensionCount,
      hasGeminiTab: readyExtensionCount > 0,
      extensionVersion: chromeClientVersion,
      busy: isBusy(),
      queueLength: requestQueue.length,
      cooldownRemainingMs: cooldownRemainingMs(),
      wsPort: WS_PORT,
      httpPort: HTTP_PORT,
    });
    return;
  }

  if (pathname === "/theme") {
    if (req.method !== "POST") {
      sendJson(res, 405, { error: "Method not allowed" }, { Allow: "POST" });
      return;
    }
    let body = {};
    try {
      body = await readJsonBody(req);
    } catch {
      sendJson(res, 400, { error: "Invalid JSON" });
      return;
    }
    const theme = body?.theme === "dark" ? "dark" : "light";
    if (isExtensionConnected()) {
      try {
        chromeClient.send(JSON.stringify({ action: "setTheme", theme }));
      } catch {
        // ignore send errors
      }
    }
    sendJson(res, 200, { ok: true, theme, pushed: isExtensionConnected() });
    return;
  }

  if (pathname === "/mcp") {
    if (req.method === "GET") {
      sendJson(res, 405, makeJsonRpcError(null, -32000, "Method not allowed: server uses stateless POST /mcp"), {
        Allow: "POST, DELETE",
      });
      return;
    }

    if (req.method === "DELETE") {
      res.writeHead(200, { "Cache-Control": "no-store" });
      res.end();
      return;
    }

    if (req.method !== "POST") {
      sendJson(res, 405, makeJsonRpcError(null, -32000, "Method not allowed"), {
        Allow: "POST, GET, DELETE",
      });
      return;
    }

    const contentType = String(req.headers["content-type"] || "").toLowerCase();
    if (!contentType.includes("application/json")) {
      sendJson(
        res,
        415,
        makeJsonRpcError(null, -32000, "Unsupported Media Type: Content-Type must be application/json")
      );
      return;
    }

    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      if (err?.statusCode === 413) {
        sendJson(res, 413, makeJsonRpcError(null, -32000, "Payload too large"));
      } else {
        sendJson(res, 400, makeJsonRpcError(null, -32700, "Parse error: Invalid JSON"));
      }
      return;
    }

    const ac = new AbortController();
    const onResClose = () => {
      if (!res.writableEnded) ac.abort();
    };
    res.on("close", onResClose);

    const requestMeta = {
      ownedByHub: String(req.headers["x-agenthub-owned"] || "") === "1",
      source: String(req.headers["x-agenthub-source"] || "mcp-client"),
      cwd: String(req.headers["x-agenthub-cwd"] || ""),
    };

    try {
      if (Array.isArray(body)) {
        if (body.length === 0) {
          sendJson(res, 400, makeJsonRpcError(null, -32600, "Invalid Request: empty batch"));
          return;
        }
        const responses = [];
        for (const entry of body) {
          const reply = await handleJsonRpcMessage(entry, ac.signal, requestMeta);
          if (reply !== null) responses.push(reply);
        }
        if (responses.length === 0) {
          if (!res.writableEnded) {
            res.writeHead(202, { "Cache-Control": "no-store" });
            res.end();
          }
          return;
        }
        sendJson(res, 200, responses);
        return;
      }

      const reply = await handleJsonRpcMessage(body, ac.signal, requestMeta);
      if (reply === null) {
        if (!res.writableEnded) {
          res.writeHead(202, { "Cache-Control": "no-store" });
          res.end();
        }
        return;
      }
      sendJson(res, 200, reply);
    } catch (err) {
      log("ERROR", `HTTP /mcp handler error: ${err?.stack || err}`);
      sendJson(res, 500, makeJsonRpcError(null, -32603, "Internal error"));
    } finally {
      res.off("close", onResClose);
    }
    return;
  }

  sendJson(res, 404, { error: "Not found" });
});

httpServer.requestTimeout = 0; // Allow long-running Gemini Extended Thinking calls.
httpServer.headersTimeout = 60_000;

httpServer.on("error", (err) => {
  log("ERROR", `HTTP server error on ${LOOPBACK_HOST}:${HTTP_PORT}: ${err?.stack || err}`);
  if (err?.code === "EADDRINUSE") {
    process.exit(1);
  }
});

httpServer.listen(HTTP_PORT, LOOPBACK_HOST, () => {
  log("INFO", `HTTP MCP server listening on http://${LOOPBACK_HOST}:${HTTP_PORT}/mcp`);
  log("INFO", `Generated images directory: ${IMAGES_DIR}`);
});

// ── Graceful Shutdown ───────────────────────────────────────────────────────

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  log("INFO", `Received ${signal}, shutting down...`);

  clearInterval(keepaliveInterval);
  if (cooldownTimer) {
    clearTimeout(cooldownTimer);
    cooldownTimer = null;
  }

  while (requestQueue.length > 0) {
    const queued = requestQueue.shift();
    queued?.resolve({
      ok: false,
      text: "Error: Bridge daemon shutting down.",
      isError: true,
    });
  }

  if (activeRequest) {
    settleActiveRequest({
      ok: false,
      text: "Error: Bridge daemon shutting down.",
      isError: true,
    });
  }

  let pendingCloses = 2;
  const done = () => {
    pendingCloses -= 1;
    if (pendingCloses <= 0) process.exit(0);
  };

  try {
    wss.close(done);
  } catch {
    done();
  }
  try {
    httpServer.close(done);
  } catch {
    done();
  }

  setTimeout(() => process.exit(0), 3000).unref();
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
