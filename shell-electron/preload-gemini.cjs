"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("__agenthubGeminiHost", {
  version: "electron-1.2.1",

  postMessage(payload) {
    if (!payload || typeof payload !== "object") return false;
    try {
      ipcRenderer.send("agenthub:gemini-response", payload);
      return true;
    } catch {
      return false;
    }
  },

  sleep(ms) {
    const clamped = Math.max(0, Math.min(Number(ms) || 0, 30000));
    return ipcRenderer.invoke("agenthub:gemini-sleep", clamped).catch(() => ({ ok: true }));
  },

  nativeSubmit(coords) {
    return ipcRenderer.invoke("agenthub:gemini-native-submit", coords || {}).catch(() => ({ ok: false }));
  }
});
