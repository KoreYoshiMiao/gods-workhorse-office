"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("agenthubBrowserBar", {
  action(action, extra = {}) {
    if (typeof action !== "string" || !action) return false;
    try {
      ipcRenderer.send("agenthub:browser-bar-action", {
        action,
        ...(extra && typeof extra === "object" ? extra : {})
      });
      return true;
    } catch {
      return false;
    }
  },

  onState(callback) {
    if (typeof callback !== "function") return () => {};
    const listener = (_event, state) => callback(state);
    ipcRenderer.on("agenthub:browser-bar-state", listener);
    return () => ipcRenderer.removeListener("agenthub:browser-bar-state", listener);
  }
});

window.addEventListener(
  "DOMContentLoaded",
  () => ipcRenderer.send("agenthub:browser-bar-ready"),
  { once: true }
);
