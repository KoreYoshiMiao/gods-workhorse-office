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
  }
});
