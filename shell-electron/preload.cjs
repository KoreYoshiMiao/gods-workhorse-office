"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("agenthubShell", {
  host: "electron",
  platform: process.platform,

  postMessage(payload) {
    if (!payload || typeof payload !== "object") return false;
    try {
      ipcRenderer.send("agenthub:shell-message", payload);
      return true;
    } catch {
      return false;
    }
  },

  onMessage(callback) {
    if (typeof callback !== "function") return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("agenthub:shell-event", listener);
    return () => ipcRenderer.removeListener("agenthub:shell-event", listener);
  }
});
