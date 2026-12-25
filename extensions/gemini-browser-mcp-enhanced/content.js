/**
 * MIT License
 *
 * Derived from Walkoud/gemini-browser-mcp:
 * https://github.com/Walkoud/gemini-browser-mcp
 * Copyright (c) Walkoud and gemini-browser-mcp contributors.
 *
 * AgentHub Mesh v1.2.1 enhancements:
 * - Bilingual Send-button detection (Chinese "发送"/"发送消息" and English
 *   "Send"/"Send message") with reliable input events before submission.
 * - Generated-image capture, stabilization detection, and Blob/HTTPS relay.
 * - Model selection and extended-thinking mode detection.
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === "inject") {
    executeGeminiPrompt(message.prompt, message.requestId);
  }
  if (message.action === "setTheme") {
    applyGeminiTheme(message.theme === "dark" ? "dark" : "light");
    sendResponse({ ok: true });
    return true;
  }
  if (message.action === "getMode") {
    sendResponse(detectGeminiMode());
    return true;
  }
});

function applyGeminiTheme(theme) {
  const dark = theme === "dark";
  try {
    localStorage.setItem("Bard-Color-Theme", dark ? "Bard-Dark-Theme" : "Bard-Light-Theme");
  } catch {}
  try {
    document.documentElement.style.colorScheme = dark ? "dark" : "light";
    if (document.body) {
      document.body.classList.toggle("dark-theme", dark);
      document.body.classList.toggle("light-theme", !dark);
    }
  } catch {}
}

const MAX_CAPTURED_IMAGES = 4;
const MIN_GENERATED_IMAGE_PX = 128;
const LARGE_IMAGE_PX = 200;

function sleep(ms) {
  const clamped = Math.max(0, Number(ms) || 0);
  if (clamped === 0) return Promise.resolve();
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };
    const fallback = setTimeout(finish, clamped + 1500);
    try {
      chrome.runtime.sendMessage({ action: "bgSleep", ms: Math.min(clamped, 30000) }, () => {
        void chrome.runtime.lastError;
        clearTimeout(fallback);
        finish();
      });
    } catch {
      clearTimeout(fallback);
      setTimeout(finish, clamped);
    }
  });
}

const PREFERRED_MODEL = ""; // Leave empty by default to respect user's currently selected Gemini model

function findModelPickerButton(inputEl) {
  const explicitSelectors = [
    '[data-test-id="logo-pill-label-container"]',
    '[data-test-id*="bard-mode"] button',
    '[data-test-id*="model-picker"]',
    'bard-mode-switcher button',
    'button[aria-label*="模型"]',
    'button[aria-label*="Model"]',
    'button[aria-label*="model"]',
  ];
  for (const sel of explicitSelectors) {
    const el = document.querySelector(sel);
    if (el && el.offsetParent !== null) return el;
  }

  // Fallback: inspect visible buttons near the input composer whose text looks like a model name
  const modelLabelRe = /^(flash|pro|thinking|fast|ultra|gemini\s*\d)/i;
  let scope = inputEl ? inputEl.parentElement : document.body;
  for (let depth = 0; depth < 6 && scope; depth++) {
    const btns = [...scope.querySelectorAll("button")].filter((b) => b.offsetParent !== null);
    for (const btn of btns) {
      const label = (btn.innerText || btn.textContent || "").trim();
      if (label && label.length <= 32 && modelLabelRe.test(label)) {
        return btn;
      }
    }
    scope = scope.parentElement;
  }
  return null;
}

async function ensureModelSelected(targetModel, inputEl) {
  if (!targetModel) return false;
  const targetLower = targetModel.toLowerCase();
  try {
    const trigger = findModelPickerButton(inputEl);
    if (!trigger) return false;

    const currentText = (trigger.innerText || trigger.textContent || "").trim().toLowerCase();
    if (currentText.includes(targetLower)) {
      return true;
    }

    console.log(`[Gemini Bridge] Switching model from "${currentText}" to "${targetModel}"...`);
    trigger.click();
    await sleep(450);

    const menuItemSelectors = [
      '[role="menuitem"]',
      '[role="menuitemradio"]',
      '[role="option"]',
      '.mat-mdc-menu-item',
      '.cdk-overlay-container button',
      '.cdk-overlay-container [tabindex="0"]',
    ];
    const candidates = [...document.querySelectorAll(menuItemSelectors.join(", "))]
      .filter((el) => el.offsetParent !== null);

    const match = candidates.find((el) => {
      const txt = (el.innerText || el.textContent || "").trim().toLowerCase();
      return txt.includes(targetLower);
    });

    if (match) {
      match.click();
      await sleep(450);
      console.log(`[Gemini Bridge] Switched model to "${targetModel}"`);
      return true;
    }

    // Close menu cleanly if target option wasn't found
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true }));
    await sleep(200);
    return false;
  } catch (err) {
    console.warn("[Gemini Bridge] Model switch skipped:", err);
    return false;
  }
}

function detectGeminiMode() {
  try {
    const pill = document.querySelector('[data-test-id="logo-pill-label-container"]');
    if (pill) {
      const primary = pill.querySelector('.picker-primary-text');
      const secondary = pill.querySelector('.picker-secondary-text');

      const model = primary?.textContent?.trim() || 'unknown';
      const thinking = secondary?.textContent?.trim() || '';

      return {
        model,
        extendedThinking: thinking.toLowerCase().includes('extended')
      };
    }

    const picker = findModelPickerButton(findInput());
    if (picker) {
      const label = (picker.innerText || picker.textContent || '').trim();
      return {
        model: label || 'unknown',
        extendedThinking: /extended|thinking|推理|思考/i.test(label)
      };
    }

    return { model: 'unknown', extendedThinking: false };
  } catch {
    return { model: 'unknown', extendedThinking: false };
  }
}

async function executeGeminiPrompt(prompt, requestId) {
  try {
    await doInject(prompt, requestId);
  } catch (e) {
    console.error("[Gemini Bridge] Error:", e);
    chrome.runtime.sendMessage({
      action: "response",
      text: `Error: ${e.message}`,
      images: [],
      requestId
    });
  }
}

async function doInject(prompt, requestId) {
  // 1. Find input field
  const inputEl = findInput();
  if (!inputEl) throw new Error("Input field not found");

  // 1.5 Optional preferred model selection (disabled when PREFERRED_MODEL is empty)
  if (PREFERRED_MODEL) await ensureModelSelected(PREFERRED_MODEL, inputEl);

  const mode = detectGeminiMode();
  const timeoutMs = mode.extendedThinking ? 600_000 : 140_000;
  console.log(`[Gemini Bridge] Mode: ${mode.model}${mode.extendedThinking ? ' + Extended' : ''}, timeout: ${timeoutMs / 1000}s`);

  // 2. Count existing response containers & last text before sending
  const initialContainers = getAllResponseContainers();
  const initialCount = initialContainers.length;
  const initialLastText = initialCount > 0 ? extractTextFromContainer(initialContainers[initialCount - 1]) : "";

  // 3. Paste prompt and fire the full event sequence expected by Gemini's editor.
  await setPromptText(inputEl, prompt);
  await sleep(500);

  const hasStopButton = () => {
    const btns = document.querySelectorAll(
      'button[aria-label*="Stop"], button[aria-label*="停止"], button[aria-label*="Arrêter"], [data-test-id="stop-button"]'
    );
    return [...btns].some((b) => isVisibleElement(b));
  };

  const isSubmitted = () => {
    if (!inputEl || !inputEl.isConnected) return true;
    if (getAllResponseContainers().length > initialCount) return true;
    if (hasStopButton()) return true;
    const liveInput = findInput() || inputEl;
    const cur = (liveInput.innerText || liveInput.value || "").trim();
    return cur.length === 0 || cur.length < Math.min(prompt.trim().length, 10);
  };

  const waitForSubmission = async (waitMs) => {
    const deadline = Date.now() + waitMs;
    while (Date.now() < deadline) {
      if (isSubmitted()) return true;
      await sleep(200);
    }
    return isSubmitted();
  };

  // 4. Wait until the bilingual Send button is enabled, then click it.
  const sendBtn = await waitForSendButton(inputEl, 5000);
  if (sendBtn) {
    console.log(`[Gemini Bridge] Clicking send button: aria="${sendBtn.getAttribute("aria-label") || ""}"`);
    triggerRealClick(sendBtn);
    await waitForSubmission(3000);
  }

  if (!isSubmitted()) {
    console.log("[Gemini Bridge] Input still filled after click, trying Enter key fallback");
    const liveInput = findInput() || inputEl;
    liveInput.focus();
    const enterInit = {
      key: "Enter",
      code: "Enter",
      keyCode: 13,
      which: 13,
      bubbles: true,
      cancelable: true,
    };
    liveInput.dispatchEvent(new KeyboardEvent("keydown", enterInit));
    liveInput.dispatchEvent(new KeyboardEvent("keypress", enterInit));
    liveInput.dispatchEvent(new KeyboardEvent("keyup", enterInit));
    await waitForSubmission(2000);

    if (!isSubmitted()) {
      const retryBtn = findSendButton(liveInput);
      if (retryBtn) {
        triggerRealClick(retryBtn);
        await waitForSubmission(2000);
      }
    }

    if (!isSubmitted() && typeof window.__agenthubGeminiHost?.nativeSubmit === "function") {
      console.log("[Gemini Bridge] Trying Electron native trusted input submit fallback");
      const targetBtn = findSendButton(liveInput);
      const rect = targetBtn?.getBoundingClientRect?.();
      const coords =
        rect && rect.width > 0 && rect.height > 0
          ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
          : {};
      try {
        await window.__agenthubGeminiHost.nativeSubmit(coords);
      } catch {}
      await waitForSubmission(3000);
    }
  }

  if (!isSubmitted()) {
    throw new Error(`Prompt was not submitted. Buttons in composer: ${describeComposerButtons(inputEl)}`);
  }

  // 5. Wait for new response container to appear and stabilize
  const result = await waitForNewResponse(initialCount, timeoutMs, initialLastText);
  const text = result?.text || "";
  const images = Array.isArray(result?.images) ? result.images : [];
  if (!text && images.length === 0) {
    throw new Error("No response text extracted");
  }

  chrome.runtime.sendMessage({
    action: "response",
    text,
    images,
    requestId,
    mode
  });
}

function findInput() {
  const selectors = [
    "rich-textarea [contenteditable]",
    "[contenteditable='true']",
    "textarea",
  ];
  for (const sel of selectors) {
    const el = document.querySelector(sel);
    if (el && el.offsetParent !== null) return el;
  }
  return null;
}

function normalizeUiLabel(value) {
  return String(value || "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function readButtonLabel(el) {
  if (!el) return "";
  return normalizeUiLabel(
    [
      el.getAttribute("aria-label"),
      el.getAttribute("title"),
      el.getAttribute("data-tooltip"),
      el.getAttribute("mattooltip"),
      el.innerText,
      el.textContent,
    ]
      .filter(Boolean)
      .join(" ")
  );
}

const SEND_LABEL_ALIASES = [
  "send",
  "send message",
  "发送",
  "发送消息",
  "提交",
  "submit",
  "运行",
  "开始",
  "envoyer",
];

function sendLabelRank(label) {
  const normalized = normalizeUiLabel(label);
  if (!normalized) return 0;
  if (SEND_LABEL_ALIASES.some((alias) => normalized === alias)) return 100;
  if (/发送|提交|\bsend\b|\bsubmit\b/.test(normalized)) return 70;
  return 0;
}

function isVisibleElement(el) {
  if (!el || typeof el.getBoundingClientRect !== "function") return false;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  const style = window.getComputedStyle(el);
  return style.display !== "none" && style.visibility !== "hidden" && style.opacity !== "0";
}

function isButtonEnabled(el) {
  if (!el) return false;
  if (el.disabled || el.getAttribute("aria-disabled") === "true") return false;
  return isVisibleElement(el);
}

function triggerRealClick(el) {
  if (!el) return;
  const rect = el.getBoundingClientRect();
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const opts = { bubbles: true, cancelable: true, view: window, clientX: cx, clientY: cy };
  try { el.dispatchEvent(new PointerEvent("pointerdown", { ...opts, pointerId: 1, pointerType: "mouse", isPrimary: true })); } catch {}
  try { el.dispatchEvent(new MouseEvent("mousedown", opts)); } catch {}
  try { el.dispatchEvent(new PointerEvent("pointerup", { ...opts, pointerId: 1, pointerType: "mouse", isPrimary: true })); } catch {}
  try { el.dispatchEvent(new MouseEvent("mouseup", opts)); } catch {}
  try { el.click(); } catch {}
}

function findComposerRoot(inputEl) {
  let root = inputEl?.parentElement || null;
  let best = root;
  for (let depth = 0; depth < 8 && root && root !== document.body; depth++) {
    const r = root.getBoundingClientRect();
    if (r.height > 0 && r.height <= 420 && r.width >= 260) {
      best = root;
    }
    root = root.parentElement;
  }
  return best || document.body;
}

function findSendButton(inputEl) {
  // Preserve known Gemini/extension selectors as a fast first pass.
  const explicitSelectors = [
    "button[data-test-id*='send']",
    "button.send-button",
    ".send-button-container button",
  ];
  for (const selector of explicitSelectors) {
    for (const el of document.querySelectorAll(selector)) {
      if (isButtonEnabled(el)) return el;
    }
  }

  // Case-sensitive CSS attribute selectors miss one language or the other, so
  // collect candidates in JS and compare normalized labels. This reliably
  // matches both `aria-label="发送"` and `aria-label="Send"` / "Send message".
  const scopes = [];
  const composer = findComposerRoot(inputEl || findInput());
  if (composer) scopes.push(composer);
  scopes.push(document);

  const seen = new Set();
  const scored = [];
  for (const scope of scopes) {
    for (const el of scope.querySelectorAll("button, [role='button']")) {
      if (seen.has(el) || !isButtonEnabled(el)) continue;
      seen.add(el);
      const label = readButtonLabel(el);
      const rank = sendLabelRank(label);
      if (rank > 0) {
        scored.push({ el, rank, right: el.getBoundingClientRect().right });
      }
    }
  }

  if (scored.length > 0) {
    scored.sort((a, b) => b.rank - a.rank || b.right - a.right);
    return scored[0].el;
  }

  // Fallback: inspect the composer bar and pick the rightmost enabled action.
  const excludeRe = /stop|停止|arrêter|mic|voice|语音|麦克风|upload|add|attach|添加|上传|expand|展开|全屏|最大化|flash|pro|thinking|fast|ultra|model|模型|对话|任务|chat|task|菜单|menu|关闭|close/i;
  const inputRect = (inputEl || findInput())?.getBoundingClientRect();
  const btns = [...(composer || document).querySelectorAll("button, [role='button']")].filter((btn) => {
    if (!isButtonEnabled(btn)) return false;
    const meta = readButtonLabel(btn);
    if (excludeRe.test(meta)) return false;
    if (inputRect) {
      const r = btn.getBoundingClientRect();
      if (r.right < inputRect.left + inputRect.width * 0.5) return false;
    }
    return true;
  });
  if (btns.length > 0) {
    btns.sort((a, b) => b.getBoundingClientRect().right - a.getBoundingClientRect().right);
    return btns[0];
  }
  return null;
}

async function waitForSendButton(inputEl, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const button = findSendButton(inputEl);
    if (button) return button;
    await sleep(150);
  }
  return findSendButton(inputEl);
}

async function setPromptText(inputEl, prompt) {
  inputEl.focus();

  try {
    if (inputEl.isContentEditable) {
      const sel = window.getSelection();
      if (sel) {
        const range = document.createRange();
        range.selectNodeContents(inputEl);
        sel.removeAllRanges();
        sel.addRange(range);
      }
    } else if (typeof inputEl.select === "function") {
      inputEl.select();
    }
  } catch {}

  const beforeInput = {
    bubbles: true,
    cancelable: true,
    inputType: "insertText",
    data: prompt,
  };
  try {
    inputEl.dispatchEvent(new InputEvent("beforeinput", beforeInput));
  } catch {
    inputEl.dispatchEvent(new Event("beforeinput", { bubbles: true, cancelable: true }));
  }

  let inserted = false;
  try {
    inserted = document.execCommand("insertText", false, prompt);
  } catch {
    inserted = false;
  }

  const readText = () => String(inputEl.innerText || inputEl.value || "").trim();
  const probe = prompt.trim().slice(0, 20);

  if (!inserted || (probe && !readText().includes(probe))) {
    try {
      const dt = new DataTransfer();
      dt.setData("text/plain", prompt);
      const pasteEvt = new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: dt,
      });
      inputEl.dispatchEvent(pasteEvt);
      await sleep(120);
    } catch {}
  }

  if (probe && !readText().includes(probe)) {
    if (inputEl.isContentEditable) {
      inputEl.textContent = prompt;
    } else {
      inputEl.value = prompt;
    }
  }

  try {
    inputEl.dispatchEvent(
      new InputEvent("input", { bubbles: true, inputType: "insertText", data: prompt })
    );
  } catch {
    inputEl.dispatchEvent(new Event("input", { bubbles: true }));
  }
  inputEl.dispatchEvent(new Event("change", { bubbles: true }));
  inputEl.dispatchEvent(new KeyboardEvent("keyup", { key: "a", bubbles: true }));
  await sleep(250);
  return readText();
}

function describeComposerButtons(inputEl) {
  const composer = findComposerRoot(inputEl || findInput());
  return [...composer.querySelectorAll("button, [role='button']")]
    .filter((b) => b.getBoundingClientRect().width > 0)
    .map((b) => {
      const r = b.getBoundingClientRect();
      return `<${b.tagName.toLowerCase()} aria="${b.getAttribute("aria-label") || ""}" txt="${(b.innerText || "").trim().slice(0, 12)}" dis="${Boolean(b.disabled)}" x=${Math.round(r.right)}>`;
    })
    .join(" | ");
}

function findStopButton() {
  const selectors = [
    "button[aria-label*='Stop']",
    "button[aria-label*='stop']",
    "button[aria-label*='Arrêter']",
    "button[aria-label*='arrêter']",
    "button[aria-label*='停止']",
  ];
  for (const sel of selectors) {
    const el = document.querySelector(sel);
    if (el && el.offsetParent !== null) return el;
  }
  return null;
}

function isAvatarOrUiIcon(img) {
  if (!img) return true;
  if (img.closest("bard-avatar, [data-test-id*='avatar'], .avatar, .user-avatar, .tool-icon")) {
    return true;
  }
  const alt = (img.alt || "").toLowerCase();
  if (alt.includes("avatar") || alt.includes("profile")) {
    return true;
  }
  return false;
}

function getCandidateImageElements(container) {
  if (!container) return [];
  const imgs = [...container.querySelectorAll("img")];
  const seenSrc = new Set();
  const candidates = [];

  for (const img of imgs) {
    const src = img.currentSrc || img.src || "";
    if (!src || seenSrc.has(src)) continue;
    if (isAvatarOrUiIcon(img)) continue;

    const w = img.naturalWidth || 0;
    const h = img.naturalHeight || 0;
    // Exclude tiny avatars/icons (< 128px)
    if (w < MIN_GENERATED_IMAGE_PX || h < MIN_GENERATED_IMAGE_PX) continue;

    const isLarge = w >= LARGE_IMAGE_PX && h >= LARGE_IMAGE_PX;
    const isGeneratedUrlOrWrapper =
      src.includes("googleusercontent.com") ||
      src.startsWith("blob:") ||
      src.startsWith("data:image/") ||
      Boolean(img.closest("generated-image, .generated-image, [data-test-id*='generated-image'], single-image"));

    if (!isLarge && !isGeneratedUrlOrWrapper) continue;

    seenSrc.add(src);
    candidates.push(img);
    if (candidates.length >= MAX_CAPTURED_IMAGES) break;
  }

  return candidates;
}

function getLoadingImageElements(container) {
  if (!container) return [];
  return [...container.querySelectorAll("img")].filter((img) => {
    const src = img.currentSrc || img.src || "";
    if (!src || isAvatarOrUiIcon(img)) return false;
    const isContentSrc =
      src.startsWith("https://") ||
      src.startsWith("http://") ||
      src.startsWith("blob:") ||
      src.startsWith("data:image/");
    return isContentSrc && !img.complete;
  });
}

function getAllResponseContainers() {
  const selectors = [
    "model-response",
    ".response-container",
    "[data-test-id='model-response']",
    "message-content",
  ];
  for (const sel of selectors) {
    const found = document.querySelectorAll(sel);
    if (found.length > 0) return [...found];
  }
  return [];
}

function cleanExtractedText(raw) {
  const t = String(raw || "").trim();
  if (!t) return "";
  if (/^Gemini\s*(?:说|said)[:：]?$/i.test(t)) return "";
  const stripped = t.replace(/^Gemini\s*(?:说|said)[:：]?\s*\n+/i, "").trim();
  if (/^(?:显示思路|隐藏思路|思考中|正在思考|思考过程|Show thinking|Hide thinking|Thinking)[\s.…·]*$/i.test(stripped)) {
    return "";
  }
  return stripped;
}

function extractTextFromContainer(container) {
  if (!container) return "";
  const innerSelectors = [
    "message-content .markdown",
    ".model-response-text .markdown",
    ".markdown",
    "message-content",
    ".model-response-text",
    ".response-container-content",
  ];
  for (const sel of innerSelectors) {
    const el = container.querySelector(sel);
    if (el) {
      const text = cleanExtractedText(el.innerText || el.textContent);
      if (text) return text;
    }
  }
  try {
    const clone = container.cloneNode(true);
    clone
      .querySelectorAll(
        "button, mat-icon, message-actions, .response-actions, model-thoughts, .thoughts-container, [data-test-id*='thought'], script, style"
      )
      .forEach((n) => n.remove());
    const fallback = cleanExtractedText(clone.innerText || clone.textContent);
    if (fallback) return fallback;
  } catch {
    // Ignore clone fallback errors
  }
  return "";
}

function parseDataUrl(dataUrl) {
  const match = /^data:([^;,]+)?(?:;base64)?,(.*)$/i.exec(dataUrl || "");
  if (!match) return null;
  const mimeType = (match[1] || "image/png").toLowerCase();
  const base64 = match[2] || "";
  if (!base64) return null;
  return { mimeType, base64 };
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error("FileReader returned non-string"));
    };
    reader.onerror = () => reject(reader.error || new Error("FileReader error"));
    reader.readAsDataURL(blob);
  });
}

function tryCanvasToDataUrl(img) {
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  if (!w || !h) return null;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0, w, h);
  return canvas.toDataURL("image/png");
}

async function serializeCandidateImages(container) {
  const imgs = getCandidateImageElements(container);
  const results = [];

  for (const img of imgs) {
    const src = img.currentSrc || img.src || "";
    const width = img.naturalWidth || 0;
    const height = img.naturalHeight || 0;
    const alt = (img.alt || "").trim();

    try {
      if (src.startsWith("data:")) {
        const parsed = parseDataUrl(src);
        if (parsed) {
          results.push({ ...parsed, width, height, alt });
        }
        continue;
      }

      if (src.startsWith("blob:")) {
        let dataUrl = null;
        try {
          const resp = await fetch(src);
          if (resp.ok) {
            const blob = await resp.blob();
            dataUrl = await blobToDataUrl(blob);
          }
        } catch {
          // Fall back to canvas below
        }
        if (!dataUrl) {
          try {
            dataUrl = tryCanvasToDataUrl(img);
          } catch {
            dataUrl = null;
          }
        }
        const parsed = dataUrl ? parseDataUrl(dataUrl) : null;
        if (parsed) {
          results.push({ ...parsed, width, height, alt });
        }
        continue;
      }

      // For https:// URLs (e.g., lh3.googleusercontent.com), delegate authenticated
      // fetch to background.js via extension host_permissions to preserve exact
      // bytes/MIME type and avoid cross-origin canvas tainting. Include a canvas
      // fallback only if same-origin/CORS-clean succeeds.
      let fallbackDataUrl = null;
      try {
        if (new URL(src, location.href).origin === location.origin) {
          fallbackDataUrl = tryCanvasToDataUrl(img);
        }
      } catch {
        // Ignore URL/canvas errors
      }
      const parsedFallback = fallbackDataUrl ? parseDataUrl(fallbackDataUrl) : null;
      if (parsedFallback) {
        results.push({ ...parsedFallback, width, height, alt });
      } else {
        results.push({ url: src, width, height, alt });
      }
    } catch (err) {
      console.warn("[Gemini Bridge] Failed to serialize image:", err);
    }
  }

  return results;
}

async function waitForNewResponse(initialCount, timeoutMs, initialLastText = "") {
  return new Promise((resolve) => {
    let settled = false;
    let lastSignature = "";
    let lastChangeAt = 0;
    const startedAt = Date.now();
    const boundImgs = new WeakSet();

    const finish = async (latest) => {
      if (settled) return;
      settled = true;
      obs.disconnect();

      const target = latest || getLatestContainer();
      const text = extractTextFromContainer(target) || extractLatestResponseTextFallback();
      const images = await serializeCandidateImages(target);
      resolve({ text, images });
    };

    const getLatestContainer = () => {
      const containers = getAllResponseContainers();
      if (containers.length > initialCount) {
        return containers[containers.length - 1];
      }
      if (containers.length > 0 && initialLastText) {
        const tail = containers[containers.length - 1];
        const tailText = extractTextFromContainer(tail);
        if (tailText && tailText !== initialLastText) return tail;
      }
      if (containers.length > 0 && !initialLastText) {
        const tail = containers[containers.length - 1];
        if (extractTextFromContainer(tail)) return tail;
      }
      return null;
    };

    const isStillGenerating = (latest) => {
      const loadingImgs = getLoadingImageElements(latest);
      const hasPendingGenImg =
        Boolean(latest?.querySelector("generated-image, single-image, [data-test-id*='generated-image']")) &&
        getCandidateImageElements(latest).length === 0;
      const hasLoader = [
        ...(latest?.querySelectorAll(
          "[aria-busy='true'], mat-progress-spinner, .loading-indicator, processing-state"
        ) || []),
      ].some((el) => isVisibleElement(el));
      return Boolean(findStopButton()) || loadingImgs.length > 0 || hasPendingGenImg || hasLoader;
    };

    const checkMutations = () => {
      if (settled) return;
      const latest = getLatestContainer();
      if (!latest) return;

      for (const img of getLoadingImageElements(latest)) {
        if (!boundImgs.has(img)) {
          boundImgs.add(img);
          img.addEventListener("load", checkMutations, { once: true });
          img.addEventListener("error", checkMutations, { once: true });
        }
      }

      const text = extractTextFromContainer(latest);
      const candidateImgs = getCandidateImageElements(latest);
      const loadingImgs = getLoadingImageElements(latest);
      const imgSig = candidateImgs
        .map((img) => `${img.currentSrc || img.src}|${img.naturalWidth}x${img.naturalHeight}`)
        .join(";");

      if (!text && candidateImgs.length === 0) {
        return;
      }

      const signature = `${text}\u0000${imgSig}\u0000loading=${loadingImgs.length}`;
      if (signature !== lastSignature) {
        lastSignature = signature;
        lastChangeAt = Date.now();
      }
    };

    const obs = new MutationObserver(checkMutations);
    obs.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["src", "srcset"]
    });

    // Unthrottled Service Worker-backed poll loop so hidden/occluded Chrome
    // windows finish in ~3s instead of waiting for Chrome's 60s timer throttle.
    void (async () => {
      while (!settled) {
        checkMutations();
        const latest = getLatestContainer();
        const now = Date.now();
        const hasPayload =
          Boolean(latest && extractTextFromContainer(latest)) ||
          Boolean(latest && getCandidateImageElements(latest).length > 0);
        if (
          latest &&
          hasPayload &&
          lastChangeAt > 0 &&
          now - lastChangeAt >= 2600 &&
          !isStillGenerating(latest)
        ) {
          await finish(latest);
          return;
        }
        if (now - startedAt >= timeoutMs) {
          await finish(latest);
          return;
        }
        await sleep(800);
      }
    })();
  });
}

function extractLatestResponseTextFallback() {
  const containers = getAllResponseContainers();
  if (containers.length > 0) {
    const text = extractTextFromContainer(containers[containers.length - 1]);
    if (text) return text;
  }
  return "";
}
