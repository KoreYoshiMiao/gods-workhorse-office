(function () {
  "use strict";
  if (window.__agenthubMuseThemeSync) return;
  window.__agenthubMuseThemeSync = true;

  var styleEl = document.createElement("style");
  styleEl.id = "agenthub-muse-dark-style";
  styleEl.textContent = [
    "html.agenthub-dark { filter: invert(0.91) hue-rotate(180deg) !important; background: #0f121c !important; color-scheme: dark; }",
    "html.agenthub-dark img, html.agenthub-dark video, html.agenthub-dark canvas, html.agenthub-dark picture, html.agenthub-dark [style*='background-image'] { filter: invert(1) hue-rotate(180deg) !important; }"
  ].join("\n");

  function ensureStyle() {
    if (!document.getElementById("agenthub-muse-dark-style")) {
      (document.head || document.documentElement).appendChild(styleEl);
    }
  }

  function applyTheme(theme) {
    ensureStyle();
    var dark = theme === "dark";
    document.documentElement.classList.toggle("agenthub-dark", dark);
  }

  function boot() {
    ensureStyle();
    fetch("http://127.0.0.1:47880/api/theme")
      .then(function (r) { return r.json(); })
      .then(function (d) { if (d && d.theme) applyTheme(d.theme); })
      .catch(function () {});

    if (typeof EventSource !== "undefined") {
      try {
        var es = new EventSource("http://127.0.0.1:47880/api/events");
        es.addEventListener("theme", function (ev) {
          try {
            var d = JSON.parse(ev.data);
            if (d && d.theme) applyTheme(d.theme);
          } catch (e) {}
        });
        es.addEventListener("agent_state", function (ev) {
          try {
            var d = JSON.parse(ev.data);
            if (d && d.theme) applyTheme(d.theme);
          } catch (e) {}
        });
      } catch (e) {}
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot, { once: true });
  } else {
    boot();
  }
})();
