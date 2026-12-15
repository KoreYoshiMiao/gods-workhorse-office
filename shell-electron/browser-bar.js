"use strict";

(() => {
  const api = window.agenthubBrowserBar;
  const addressForm = document.getElementById("address-form");
  const addressInput = document.getElementById("address");
  const securityDot = document.getElementById("security-dot");
  const actionButtons = [...document.querySelectorAll("[data-action]")];
  let currentState = {
    lang: "zh",
    theme: "light",
    url: "",
    canGoBack: false,
    canGoForward: false,
    isLoading: false
  };

  const labels = {
    zh: {
      back: "后退",
      forward: "前进",
      reload: "刷新",
      external: "用系统浏览器打开",
      popout: "弹出为独立窗口",
      address: "地址",
      placeholder: "输入网址"
    },
    en: {
      back: "Back",
      forward: "Forward",
      reload: "Reload",
      external: "Open in system browser",
      popout: "Pop out into a separate window",
      address: "Address",
      placeholder: "Enter a URL"
    }
  };

  function labelText(key) {
    const language = currentState.lang === "en" ? "en" : "zh";
    return labels[language][key];
  }

  function applyLabels() {
    const map = {
      back: "back",
      forward: "forward",
      reload: "reload",
      openExternal: "external",
      popout: "popout"
    };
    for (const button of actionButtons) {
      const text = labelText(map[button.dataset.action]);
      if (!text) continue;
      button.title = text;
      button.setAttribute("aria-label", text);
    }
    addressInput.setAttribute("aria-label", labelText("address"));
    addressInput.placeholder = labelText("placeholder");
    document.documentElement.lang = currentState.lang === "en" ? "en" : "zh-CN";
  }

  function setDisabled(action, disabled) {
    const button = document.querySelector(`[data-action="${action}"]`);
    if (button) button.disabled = Boolean(disabled);
  }

  function applyState(next) {
    if (!next || typeof next !== "object") return;
    currentState = { ...currentState, ...next };
    document.body.dataset.theme = currentState.theme === "dark" ? "dark" : "light";
    document.body.classList.toggle("is-loading", Boolean(currentState.isLoading));
    setDisabled("back", !currentState.canGoBack);
    setDisabled("forward", !currentState.canGoForward);
    setDisabled("reload", false);
    setDisabled("openExternal", !currentState.url);
    setDisabled("popout", Boolean(currentState.detached));
    securityDot.dataset.secure = String(
      typeof currentState.url === "string" && currentState.url.startsWith("https://")
    );

    if (document.activeElement !== addressInput) {
      addressInput.value = currentState.url || "";
    }
    document.title = currentState.title || currentState.url || "Browser";
    applyLabels();
  }

  function send(action, extra) {
    api?.action?.(action, extra);
  }

  for (const button of actionButtons) {
    button.addEventListener("click", () => {
      send(button.dataset.action);
    });
  }

  addressForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const value = addressInput.value.trim();
    if (!value) return;
    send("navigate", { url: value });
  });

  addressInput.addEventListener("focus", () => {
    addressInput.select();
  });

  document.addEventListener("keydown", (event) => {
    const isMac = /mac/i.test(navigator.platform || navigator.userAgent || "");
    const commandKey = isMac ? event.metaKey : event.ctrlKey;
    if (event.altKey && event.key === "ArrowLeft") {
      event.preventDefault();
      send("back");
    } else if (event.altKey && event.key === "ArrowRight") {
      event.preventDefault();
      send("forward");
    } else if (commandKey && event.key.toLowerCase() === "r") {
      event.preventDefault();
      send("reload");
    }
  });

  api?.onState?.(applyState);
  applyLabels();
})();
