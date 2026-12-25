(() => {
  "use strict";

  if (window.__agenthubGeminiDispatch) return;

  const listeners = [];
  const chromeObject = window.chrome && typeof window.chrome === "object" ? window.chrome : {};
  const runtime = chromeObject.runtime && typeof chromeObject.runtime === "object"
    ? chromeObject.runtime
    : {};

  runtime.onMessage = runtime.onMessage || {
    addListener(listener) {
      if (typeof listener === "function" && !listeners.includes(listener)) {
        listeners.push(listener);
      }
    },
    removeListener(listener) {
      const index = listeners.indexOf(listener);
      if (index >= 0) listeners.splice(index, 1);
    },
    hasListener(listener) {
      return listeners.includes(listener);
    }
  };

  if (!runtime.onMessage.addListener) {
    runtime.onMessage.addListener = (listener) => {
      if (typeof listener === "function" && !listeners.includes(listener)) {
        listeners.push(listener);
      }
    };
  }

  runtime.sendMessage = (message, callback) => {
    if (message && message.action === "bgSleep") {
      const clamped = Math.max(0, Math.min(Number(message.ms) || 0, 30000));
      const done = () => {
        if (typeof callback === "function") {
          try {
            callback({ ok: true });
          } catch {
            // ignore
          }
        }
      };
      if (typeof window.__agenthubGeminiHost?.sleep === "function") {
        Promise.resolve(window.__agenthubGeminiHost.sleep(clamped)).then(done, done);
      } else {
        setTimeout(done, clamped);
      }
      return;
    }
    try {
      window.__agenthubGeminiHost?.postMessage?.(message);
    } catch (error) {
      console.warn("[AgentHub Gemini] Failed to relay response:", error);
    }
    if (typeof callback === "function") {
      try {
        callback({ ok: true });
      } catch {
        // The page's callback is not allowed to break the relay.
      }
    }
  };

  runtime.getManifest = runtime.getManifest || (() => ({
    name: "AgentHub Gemini Web Bridge",
    version: "1.2.1-electron"
  }));

  try {
    chromeObject.runtime = runtime;
    window.chrome = chromeObject;
  } catch (error) {
    console.warn("[AgentHub Gemini] Unable to install chrome.runtime shim:", error);
  }

  window.__agenthubGeminiDispatch = (message) => {
    let handled = false;
    for (const listener of [...listeners]) {
      try {
        const result = listener(message, { id: "agenthub-electron-shell" }, () => {});
        if (result) handled = true;
      } catch (error) {
        console.warn("[AgentHub Gemini] Page listener failed:", error);
      }
    }
    return handled;
  };

  window.__agenthubGeminiShimInstalled = true;
})();
