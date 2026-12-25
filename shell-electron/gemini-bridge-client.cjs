"use strict";

const { EventEmitter } = require("node:events");
const http = require("node:http");
const WebSocket = require("ws");

const IDENTIFY_VERSION = "electron-1.2.1";
const PING_INTERVAL_MS = 10_000;
const STANDBY_POLL_MS = 15_000;

function probeExternalExtension(healthUrl) {
  return new Promise((resolve) => {
    const req = http.get(healthUrl, { timeout: 1200 }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        try {
          const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          resolve(Boolean(data?.extensionConnected));
        } catch {
          resolve(false);
        }
      });
    });
    req.once("timeout", () => {
      req.destroy();
      resolve(false);
    });
    req.once("error", () => resolve(false));
  });
}

class GeminiBridgeClient extends EventEmitter {
  constructor({
    url = "ws://127.0.0.1:8085",
    healthUrl = "http://127.0.0.1:8086/health",
    logger = console,
    reconnectMinMs = 2000,
    reconnectMaxMs = 15_000
  } = {}) {
    super();
    this.url = url;
    this.healthUrl = healthUrl;
    this.logger = logger;
    this.reconnectMinMs = reconnectMinMs;
    this.reconnectMaxMs = reconnectMaxMs;
    this.ws = null;
    this.reconnectTimer = null;
    this.pingTimer = null;
    this.reconnectDelay = reconnectMinMs;
    this.stopped = true;
    this.standbyLogged = false;
    this.lastConnectedAt = 0;
    this.pendingResponses = [];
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
      // Ignore logger failures.
    }
  }

  get connected() {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.connect();
  }

  async connect({ force = false } = {}) {
    if (this.stopped) return;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    if (!force && this.healthUrl && (await probeExternalExtension(this.healthUrl))) {
      if (!this.standbyLogged) {
        this.standbyLogged = true;
        this.log("info", "External Chrome extension already serves Gemini bridge on 8085; standing by.");
      }
      this.scheduleReconnect(STANDBY_POLL_MS);
      return;
    }
    this.standbyLogged = false;

    this.log("info", `Connecting Gemini bridge client to ${this.url}...`);
    const ws = new WebSocket(this.url, {
      handshakeTimeout: 5000,
      perMessageDeflate: false
    });
    this.ws = ws;

    ws.on("open", () => {
      if (this.stopped || this.ws !== ws) return;
      this.lastConnectedAt = Date.now();
      this.reconnectDelay = this.reconnectMinMs;
      this.send({
        action: "identify",
        role: "extension",
        version: IDENTIFY_VERSION
      });
      this.flushPendingResponses();
      this.startHeartbeat();
      this.log("info", "Gemini bridge WebSocket connected.");
    });

    ws.on("message", (raw) => {
      if (this.ws !== ws) return;
      let message;
      try {
        message = JSON.parse(raw.toString());
      } catch {
        this.log("warn", "Ignoring malformed Gemini bridge message.");
        return;
      }
      if (!message || typeof message !== "object") return;

      if (message.action === "ask") {
        const prompt = typeof message.prompt === "string" ? message.prompt : String(message.prompt ?? "");
        if (!prompt.trim() || message.requestId === undefined) return;
        this.send({ action: "ack", requestId: message.requestId });
        this.emit("ask", { prompt, requestId: message.requestId });
        return;
      }

      if (message.action === "setTheme") {
        const theme = message.theme === "dark" ? "dark" : "light";
        this.emit("theme", theme);
      }
    });

    ws.on("close", (code) => {
      if (this.ws === ws) this.ws = null;
      this.stopHeartbeat();
      if (!this.stopped) {
        const shortLived = this.lastConnectedAt > 0 && Date.now() - this.lastConnectedAt < 5000;
        this.log("warn", `Gemini bridge disconnected (code=${code}); reconnecting.`);
        this.scheduleReconnect(shortLived ? STANDBY_POLL_MS : undefined);
      }
    });

    ws.on("error", (error) => {
      this.log("warn", `Gemini bridge socket error: ${error?.message || error}`);
    });
  }

  scheduleReconnect(overrideDelayMs) {
    if (this.stopped || this.reconnectTimer) return;
    const delayMs = Number.isFinite(overrideDelayMs) ? overrideDelayMs : this.reconnectDelay;
    if (!Number.isFinite(overrideDelayMs)) {
      this.reconnectDelay = Math.min(this.reconnectMaxMs, Math.max(this.reconnectMinMs, delayMs * 2));
    }
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, delayMs);
    this.reconnectTimer.unref?.();
  }

  startHeartbeat() {
    this.stopHeartbeat();
    this.pingTimer = setInterval(() => {
      if (!this.connected) return;
      this.send({ action: "ping" });
      try {
        this.ws?.ping?.();
      } catch {
        // close/error handlers will manage reconnect
      }
    }, PING_INTERVAL_MS);
    this.pingTimer.unref?.();
  }

  stopHeartbeat() {
    if (!this.pingTimer) return;
    clearInterval(this.pingTimer);
    this.pingTimer = null;
  }

  send(payload) {
    if (!this.connected) return false;
    try {
      this.ws.send(JSON.stringify(payload));
      return true;
    } catch (error) {
      this.log("warn", `Gemini bridge send failed: ${error?.message || error}`);
      return false;
    }
  }

  sendResponse({ requestId, text, images }) {
    if (requestId === undefined) return false;
    const response = {
      requestId,
      text: typeof text === "string" ? text : String(text ?? ""),
      images: Array.isArray(images) ? images : []
    };

    if (this.connected) {
      return this.send(response);
    }

    this.pendingResponses.push(response);
    if (this.pendingResponses.length > 8) this.pendingResponses.shift();
    this.log("warn", `Gemini bridge offline; queued response for request ${requestId}.`);
    return false;
  }

  flushPendingResponses() {
    if (!this.connected) return;
    const pending = this.pendingResponses.splice(0);
    for (const response of pending) {
      this.send(response);
    }
  }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    this.stopHeartbeat();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const ws = this.ws;
    this.ws = null;
    if (!ws) return;
    try {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close(1000, "shell shutdown");
      } else {
        ws.terminate();
      }
    } catch {
      try {
        ws.terminate();
      } catch {
        // ignore
      }
    }
  }
}

module.exports = {
  GeminiBridgeClient,
  IDENTIFY_VERSION
};
