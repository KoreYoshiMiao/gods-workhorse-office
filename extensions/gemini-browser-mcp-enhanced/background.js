/**
 * MIT License
 *
 * Derived from Walkoud/gemini-browser-mcp:
 * https://github.com/Walkoud/gemini-browser-mcp
 * Copyright (c) Walkoud and gemini-browser-mcp contributors.
 *
 * AgentHub Mesh v1.2.1 enhancements:
 * - Loopback-only WebSocket endpoint (127.0.0.1:8085).
 * - Authenticated-image capture and generated-image relay.
 * - Bilingual Gemini UI compatibility.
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

let ws = null;
let reconnectTimer = null;
let pendingResponseObj = null;
let keepaliveTimer = null;

const MAX_IMAGES_PER_RESPONSE = 4;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024; // 20 MB per image

// Tab tracking — which Gemini tabs are open and which one is "focused"
let geminiTabIds = new Set();
let focusedTabId = null;
let currentMode = null;  // { model, extendedThinking } from last response

// ── Image fetch & Base64 helpers ────────────────────────────────

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  const chunks = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    chunks.push(String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize)));
  }
  return btoa(chunks.join(''));
}

function detectMimeType(headerContentType, buffer) {
  const cleaned = String(headerContentType || '').split(';')[0].trim().toLowerCase();
  if (cleaned.startsWith('image/')) {
    return cleaned;
  }

  const bytes = new Uint8Array(buffer);
  if (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return 'image/png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  if (bytes.length >= 4 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    return 'image/gif';
  }
  return 'image/png';
}

async function resolveResponseImages(rawImages) {
  if (!Array.isArray(rawImages) || rawImages.length === 0) return [];
  const capped = rawImages.slice(0, MAX_IMAGES_PER_RESPONSE);
  const resolved = [];

  for (const item of capped) {
    if (!item || typeof item !== 'object') continue;
    const width = Number(item.width) || 0;
    const height = Number(item.height) || 0;
    const alt = typeof item.alt === 'string' ? item.alt : '';

    if (typeof item.base64 === 'string' && item.base64.length > 0) {
      resolved.push({
        mimeType: typeof item.mimeType === 'string' && item.mimeType ? item.mimeType : 'image/png',
        base64: item.base64,
        width,
        height,
        alt
      });
      continue;
    }

    if (typeof item.url === 'string' && (item.url.startsWith('https://') || item.url.startsWith('http://'))) {
      try {
        const res = await fetch(item.url, { credentials: 'include' });
        if (!res.ok) {
          console.warn(`[Bridge BG] Image fetch failed (${res.status}) for ${item.url}`);
          continue;
        }
        const buffer = await res.arrayBuffer();
        if (buffer.byteLength === 0 || buffer.byteLength > MAX_IMAGE_BYTES) {
          console.warn(`[Bridge BG] Skipping image due to size (${buffer.byteLength} bytes)`);
          continue;
        }
        const mimeType = detectMimeType(res.headers.get('content-type'), buffer);
        const base64 = arrayBufferToBase64(buffer);
        resolved.push({ mimeType, base64, width, height, alt });
      } catch (err) {
        console.warn('[Bridge BG] Error fetching generated image:', err);
      }
    }
  }

  return resolved;
}

async function handleContentResponse(message) {
  if (message.mode) {
    currentMode = message.mode;
    console.log(`[Bridge BG] Response from ${message.mode.model}${message.mode.extendedThinking ? ' + Extended' : ''}, req ${message.requestId}`);
  }

  const images = await resolveResponseImages(message.images);
  const respMsg = {
    requestId: message.requestId,
    text: typeof message.text === 'string' ? message.text : '',
    images
  };

  if (ws?.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(respMsg));
  } else {
    console.log('[Bridge BG] WebSocket not open, queueing response for req', message.requestId);
    pendingResponseObj = respMsg;
    connect();
  }
}

// ── Tab management ──────────────────────────────────────────────

async function refreshGeminiTabs() {
  try {
    const tabs = await chrome.tabs.query({ url: 'https://gemini.google.com/*' });
    geminiTabIds = new Set(tabs.map((t) => t.id));
    if (!focusedTabId || !geminiTabIds.has(focusedTabId)) {
      const preferred = tabs.find((t) => t.active) || tabs[0];
      focusedTabId = preferred?.id ?? null;
    }
    return tabs;
  } catch {
    return [];
  }
}

function sendExtensionStatus(action = 'status') {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  const version = chrome.runtime.getManifest?.().version || 'unknown';
  try {
    ws.send(JSON.stringify({
      action,
      role: 'extension',
      version,
      hasGeminiTab: geminiTabIds.size > 0,
      tabCount: geminiTabIds.size,
    }));
  } catch {}
}

async function waitForTabReady(tabId, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const tab = await chrome.tabs.get(tabId);
      if (tab?.status === 'complete' && tab.url?.startsWith('https://gemini.google.com')) {
        await new Promise((r) => setTimeout(r, 1500));
        return true;
      }
    } catch {
      return false;
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
}

async function ensureGeminiTab() {
  const tabs = await refreshGeminiTabs();
  if (focusedTabId !== null && geminiTabIds.has(focusedTabId)) {
    return focusedTabId;
  }
  if (tabs.length > 0) {
    focusedTabId = tabs[0].id;
    return focusedTabId;
  }
  // Auto-open a Gemini tab instead of failing with "No Gemini tab open".
  try {
    const created = await chrome.tabs.create({ url: 'https://gemini.google.com/app', active: false });
    if (!created?.id) return null;
    geminiTabIds.add(created.id);
    focusedTabId = created.id;
    chrome.tabs.update(created.id, { autoDiscardable: false }).catch(() => {});
    sendExtensionStatus('status');
    await waitForTabReady(created.id, 15000);
    return created.id;
  } catch (err) {
    console.warn('[Bridge BG] Auto-open Gemini tab failed:', err);
    return null;
  }
}

function trackTab(tabId, url) {
  const isGemini = url && url.startsWith('https://gemini.google.com');
  const had = geminiTabIds.has(tabId);

  if (isGemini && !had) {
    geminiTabIds.add(tabId);
    // Prevent Chrome Memory Saver / background throttling from freezing Gemini
    chrome.tabs.update(tabId, { autoDiscardable: false }).catch(() => {});
    // Auto-focus the first available tab
    if (focusedTabId === null) {
      focusedTabId = tabId;
    }
    sendExtensionStatus('status');
  } else if (!isGemini && had) {
    geminiTabIds.delete(tabId);
    if (focusedTabId === tabId) {
      focusedTabId = geminiTabIds.values().next().value || null;
    }
    sendExtensionStatus('status');
  }
}

// Listen for tab changes
chrome.tabs.onCreated.addListener((tab) => {
  if (tab.url) trackTab(tab.id, tab.url);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  const url = changeInfo.url || tab.url;
  if (url) trackTab(tabId, url);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  const had = geminiTabIds.delete(tabId);
  if (focusedTabId === tabId) {
    focusedTabId = geminiTabIds.values().next().value || null;
  }
  if (had) sendExtensionStatus('status');
});

// Initial scan of already-open Gemini tabs
void refreshGeminiTabs();

// ── WebSocket connection to local server ────────────────────────

function connect() {
  if (ws?.readyState === WebSocket.OPEN) return;

  ws = new WebSocket('ws://127.0.0.1:8085');

  ws.onopen = async () => {
    console.log('[Bridge BG] WebSocket connected');
    await refreshGeminiTabs();
    sendExtensionStatus('identify');
    if (pendingResponseObj) {
      console.log('[Bridge BG] Sending pending response for req', pendingResponseObj.requestId);
      ws.send(JSON.stringify(pendingResponseObj));
      pendingResponseObj = null;
    }
    startKeepalive();
  };

  ws.onmessage = async (event) => {
    const data = JSON.parse(event.data);
    if (data.action === 'setTheme') {
      const theme = data.theme === 'dark' ? 'dark' : 'light';
      chrome.tabs.query({ url: 'https://gemini.google.com/*' }).then((tabs) => {
        for (const tab of tabs) {
          chrome.tabs.sendMessage(tab.id, { action: 'setTheme', theme }).catch(() => {});
        }
      }).catch(() => {});
      return;
    }
    if (data.action === 'ask') {
      pendingResponseObj = null;
      try {
        // Immediate ACK so bridge-daemon knows this extension socket is alive.
        try {
          ws.send(JSON.stringify({ action: 'ack', requestId: data.requestId }));
        } catch {}

        // Always re-query live tabs (MV3 service worker may have just woken up)
        // and auto-open Gemini if no tab exists.
        const tabId = await ensureGeminiTab();

        if (!tabId) {
          ws.send(JSON.stringify({
            text: 'Error: No Gemini tab open. Open https://gemini.google.com first.',
            images: [],
            requestId: data.requestId
          }));
          return;
        }

        // Ensure the Gemini tab stays un-discarded and active inside its window
        await chrome.tabs.update(tabId, { autoDiscardable: false, active: true }).catch(() => {});

        const payload = { action: 'inject', prompt: data.prompt, requestId: data.requestId };
        const sendToTab = async () => {
          try {
            await chrome.tabs.sendMessage(tabId, payload);
          } catch (err) {
            const msg = String(err?.message || err || '');
            if (msg.includes('Receiving end does not exist') && chrome.scripting?.executeScript) {
              console.warn('[Bridge BG] Content script missing, auto-injecting content.js into tab', tabId);
              await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
              await new Promise((r) => setTimeout(r, 300));
              await chrome.tabs.sendMessage(tabId, payload);
              return;
            }
            throw err;
          }
        };

        sendToTab().catch((err) => {
          console.error('[Bridge BG] Message send error:', err);
          ws.send(JSON.stringify({
            text: `Error sending to content script: ${err.message}. Please refresh the Gemini tab.`,
            images: [],
            requestId: data.requestId
          }));
        });
      } catch (e) {
        console.error('[Bridge BG] Error:', e);
        ws.send(JSON.stringify({
          text: `Error: ${e.message}`,
          images: [],
          requestId: data.requestId
        }));
      }
    }
  };

  ws.onclose = () => {
    console.log('[Bridge BG] WebSocket disconnected, reconnecting in 3s...');
    stopKeepalive();
    ws = null;
    reconnectTimer = setTimeout(connect, 3000);
  };

  ws.onerror = () => ws?.close();
}

function startKeepalive() {
  stopKeepalive();
  keepaliveTimer = setInterval(() => {
    if (ws?.readyState === WebSocket.OPEN) {
      try { ws.send(JSON.stringify({ action: 'ping' })); } catch {}
    }
  }, 10_000);
}

function stopKeepalive() {
  if (keepaliveTimer) {
    clearInterval(keepaliveTimer);
    keepaliveTimer = null;
  }
}

// ── Message handlers ────────────────────────────────────────────

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Unthrottled timer for content scripts running inside occluded/hidden Chrome windows
  if (message.action === 'bgSleep') {
    const ms = Math.max(0, Math.min(Number(message.ms) || 0, 30000));
    setTimeout(() => {
      try { sendResponse({ ok: true }); } catch {}
    }, ms);
    return true;
  }

  // Keepalive ping from content script
  if (message.action === 'ping') {
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      connect();
    }
    return;
  }

  // Response from content script (Gemini result)
  if (message.action === 'response') {
    void handleContentResponse(message);
    return;
  }

  // Status request from popup
  if (message.action === 'getStatus') {
    const tabIds = [...geminiTabIds];
    const tabs = [];
    let completed = 0;

    const sendFinalResponse = () => {
      // Query the focused tab for its current Gemini mode
      const maybeQueryMode = focusedTabId
        ? chrome.tabs.sendMessage(focusedTabId, { action: 'getMode' })
            .then((mode) => { if (mode) currentMode = mode; })
            .catch(() => {})
        : Promise.resolve();

      maybeQueryMode.then(() => {
        sendResponse({ connected: !!(ws && ws.readyState === WebSocket.OPEN), tabs, focusedTabId, mode: currentMode });
      });
    };

    if (tabIds.length === 0) {
      sendFinalResponse();
      return true;
    }

    for (const tabId of tabIds) {
      chrome.tabs.get(tabId).then((tab) => {
        tabs.push({ tabId, title: tab.title, focused: tabId === focusedTabId });
        completed++;
        if (completed === tabIds.length) sendFinalResponse();
      }).catch(() => {
        geminiTabIds.delete(tabId);
        if (focusedTabId === tabId) focusedTabId = [...geminiTabIds][0] || null;
        completed++;
        if (completed === tabIds.length) sendFinalResponse();
      });
    }
    return true; // Keep channel open for async sendResponse
  }

  // Focus a specific tab from popup
  if (message.action === 'focusTab') {
    const tabId = message.tabId;
    if (geminiTabIds.has(tabId)) {
      focusedTabId = tabId;
      // Also bring the tab to the foreground
      chrome.tabs.update(tabId, { active: true }).catch(() => {});
    }
    sendResponse({ success: true });
    return;
  }
});

function ensureKeepaliveAlarm() {
  if (!chrome.alarms) return;
  try {
    chrome.alarms.create('bridge-keepalive', { periodInMinutes: 0.4 });
  } catch (err) {
    console.warn('[Bridge BG] Failed to register keepalive alarm:', err);
  }
}

if (chrome.alarms?.onAlarm) {
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name !== 'bridge-keepalive') return;
    void refreshGeminiTabs().then(() => {
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        connect();
      } else {
        sendExtensionStatus('status');
        try { ws.send(JSON.stringify({ action: 'ping' })); } catch {}
      }
    });
  });
}

chrome.runtime.onStartup?.addListener(() => {
  ensureKeepaliveAlarm();
  connect();
});

chrome.runtime.onInstalled?.addListener(() => {
  ensureKeepaliveAlarm();
  connect();
});

// ── Startup ──────────────────────────────────────────────────────

ensureKeepaliveAlarm();
connect();
