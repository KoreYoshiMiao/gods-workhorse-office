#!/usr/bin/env node
/**
 * AgentHub Mesh Hub Server.
 *
 * Binds strictly to 127.0.0.1:47880 (override with AGENTHUB_PORT). Serves the
 * static UI, the real-time SSE agent stream, the strict @mention command room,
 * live health, plugin actions, and Happy quick config using only Node 20+
 * built-in modules.
 */

import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { EventHub } from "./lib/events.mjs";
import { RoomStore, cleanContent } from "./lib/rooms.mjs";
import {
  Router,
  HttpError,
  sendJson,
  sendError,
  readJsonBody,
  serveStatic,
  serveFile,
  realPathInside,
} from "./lib/router.mjs";
import { PluginService } from "./lib/plugins.mjs";
import { readHappyConfig, updateHappyConfig } from "./lib/happy-config.mjs";
import { CospanWatcher } from "./lib/cospan-watcher.mjs";
import { MuseWatcher } from "./lib/muse-watcher.mjs";
import { TranscriptWatcher } from "./lib/transcript-watcher.mjs";
import { HappySyncBridge } from "./lib/happy-sync.mjs";
import { createManagedToolEngine } from "./lib/managed-tool-engine.mjs";
import { createRemoteGateway } from "./lib/remote-gateway.mjs";
import { createDesktopInbox, DEFAULT_INBOX_FILE } from "./lib/desktop-inbox.mjs";
import {
  getDesktopBridgeStatus,
  ensureDesktopAppReady,
  dispatchToDesktopAgent,
  DEFAULT_RECEIPTS_DIR,
  relaunchGeminiWithAccessibility,
} from "../services/desktop-agent-bridge/bridge.mjs";

// Ensure Node fetch to 127.0.0.1 services is never hijacked by Clash/system HTTP_PROXY,
// while preserving proxy variables for child git/cospan processes that access the internet.
for (const key of ["NO_PROXY", "no_proxy"]) {
  const entries = String(process.env[key] || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  for (const host of ["127.0.0.1", "localhost", "::1"]) {
    if (!entries.includes(host)) entries.push(host);
  }
  process.env[key] = entries.join(",");
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const HUB_HOST = "127.0.0.1";
const HUB_PORT = parsePort(process.env.AGENTHUB_PORT, 47880);
const UI_DIR = path.join(REPO_ROOT, "ui");
const ASSETS_DIR = path.join(REPO_ROOT, "assets");
const PICTURES_DIR = path.join(REPO_ROOT, "pictures");
const ROOMS_FILE = path.join(__dirname, "data", "rooms.json");
const COSPAN_TIMEOUT_MS = parsePositiveInt(process.env.AGENTHUB_COSPAN_TIMEOUT_MS, 1_200_000);
const GEMINI_TIMEOUT_MS = parsePositiveInt(process.env.AGENTHUB_GEMINI_TIMEOUT_MS, 620_000);
const MEDIA_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".mp4"]);

// Embedded remote gateway (replaces the old scripts/office-public-proxy.mjs).
// On by default; set OFFICE_REMOTE_GATEWAY=0 to disable.
const REMOTE_GATEWAY_ENABLED = process.env.OFFICE_REMOTE_GATEWAY !== "0";
const GATEWAY_PORT = parsePort(process.env.OFFICE_GATEWAY_PORT, 47881);
const DATA_DIR = path.join(__dirname, "data");

// Loop guard: a dispatch may chain at most this many hops (A -> B -> C -> D),
// and must never bounce back to an engine already visited on the same trace.
const MAX_DISPATCH_HOPS = 3;

// Desktop engines share the 6-mascot roster with their Web/ops counterparts;
// only the mascot state light is mapped, stored messages keep the real engine.
const MASCOT_ENGINE = Object.freeze({
  gemini_desktop: "gemini_web",
  muse_desktop: "muse-ops",
});

function parsePositiveInt(raw, fallback) {
  if (raw === undefined || raw === "") return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function parsePort(raw, fallback) {
  if (raw === undefined || raw === "") return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new Error(`Invalid AGENTHUB_PORT value: ${raw}`);
  }
  return parsed;
}

function envDirs(name) {
  const raw = process.env[name];
  if (!raw) return [];
  return raw
    .split(path.delimiter)
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => path.resolve(item));
}

const MEDIA_DIRS = [...new Set([
  ...envDirs("AGENTHUB_MEDIA_DIR"),
  ...envDirs("GEMINI_IMAGES_DIR"),
])];

const eventHub = new EventHub({ commander: "agy" });
const roomStore = new RoomStore({
  filePath: ROOMS_FILE,
  defaultCwd: REPO_ROOT,
});
roomStore.init();

// 牛马工作室收件箱队列（Meta Muse / Gemini 桌面端的异步任务收件箱）。
// 默认持久化到 ~/.agenthub-mesh/desktop-inbox.json（可用 AGENTHUB_DESKTOP_INBOX_FILE 覆盖）。
const desktopInbox = createDesktopInbox({
  filePath: process.env.AGENTHUB_DESKTOP_INBOX_FILE || DEFAULT_INBOX_FILE,
});

const pluginService = new PluginService({
  repoRoot: REPO_ROOT,
  servicesRoot: path.join(REPO_ROOT, "services"),
  extensionsRoot: path.join(REPO_ROOT, "extensions"),
  hubPort: HUB_PORT,
  // After the managed local tool engine package is upgraded, hot-restart it.
  onLocalToolEngineUpgraded: async () => {
    if (!managedToolEngine) return { ok: false, error: "managed tool engine not initialized" };
    try {
      await managedToolEngine.restart();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  },
});

const activeCounts = new Map();
const healthCache = { at: 0, value: null, pending: null };

function applyMirrorAgentState(engine, state, summary) {
  if (!engine) return;
  // A live Hub dispatch owns the mascot state while it runs. The watcher
  // resumes the mirror summary when finishEngine() sees no active Hub count.
  if ((activeCounts.get(engine) || 0) > 0) return;
  if (state === "working") {
    eventHub.setAgentState(engine, "working", summary || "cospan 镜像任务运行中");
    return;
  }
  if (!cospanWatcher.hasRunningMirror(engine)) {
    eventHub.setAgentState(engine, "idle", "");
  }
}

// Layer 2 anti-bypass: passively mirror cospan jobs launched outside 47880 into
// the existing room/SSE protocol. This watcher never executes or mutates jobs.
const cospanWatcher = new CospanWatcher({
  roomStore,
  eventBus: eventHub,
  fallbackCwd: REPO_ROOT,
  onAgentState: applyMirrorAgentState,
});

// Passive read-only mirror for MuseStudio employee_tasks & hotspot-radar/memory briefs.
const museWatcher = new MuseWatcher({
  roomStore,
  eventBus: eventHub,
  fallbackCwd: REPO_ROOT,
  stateFile: path.join(__dirname, "data", "muse-watcher-state.json"),
});

// Layer 3 auto-room: watch Antigravity local transcripts for multi-agent work
// and auto-create/route rooms with zero manual dragging or extra LLM tokens.
const transcriptWatcher = new TranscriptWatcher({
  roomStore,
  eventBus: eventHub,
  fallbackCwd: REPO_ROOT,
  onAgentState: applyMirrorAgentState,
});

const ingestMirrors = new Map(); // jobId -> { roomId, userMessageId, agentMessageId, engine }

const happySync = new HappySyncBridge({
  roomStore,
  eventHub,
  onSendCommand: async ({ roomId, content, replyToId, attachments = [] }) => {
    const room = roomStore.require(roomId);
    const savedImages = [];
    if (Array.isArray(attachments) && attachments.length > 0) {
      const uploadDir = path.join(DATA_DIR, "mobile-uploads");
      fs.mkdirSync(uploadDir, { recursive: true });
      for (const att of attachments.slice(0, 3)) {
        const match = /^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/i.exec(
          String(att?.dataUrl || "")
        );
        if (!match) continue;
        const ext = match[1].toLowerCase() === "jpeg" ? "jpg" : match[1].toLowerCase();
        const fileName = `mobile-${Date.now()}-${randomUUID().slice(0, 8)}.${ext}`;
        const filePath = path.join(uploadDir, fileName);
        fs.writeFileSync(filePath, Buffer.from(match[2], "base64"));
        savedImages.push(filePath);
      }
    }
    const enrichedContent =
      savedImages.length > 0
        ? `${content}\n\n[手机端上传图片]\n${savedImages.map((p) => `- ${p}`).join("\n")}`
        : content;
    return dispatchRoomMessage({
      room,
      content: enrichedContent,
      replyToId,
      sender: "mobile",
      images: savedImages,
    });
  },
  onCreateRoomCommand: async ({ name, cwd, members }) => {
    const room = roomStore.create({ name, cwd, members });
    eventHub.broadcastEvent("room_list", {
      type: "room_list",
      action: "created",
      room,
      roomId: room.id,
      source: "mobile",
      timestamp: new Date().toISOString(),
    });
    return room;
  },
  onDeleteRoomCommand: async ({ roomId }) => {
    roomStore.remove(roomId);
    eventHub.broadcastEvent("room_list", {
      type: "room_list",
      action: "removed",
      roomId,
      source: "mobile",
      timestamp: new Date().toISOString(),
    });
    return { ok: true, roomId };
  },
  onSetCommanderCommand: async ({ commander }) => {
    const normalized = normalizeEngine(commander);
    if (!normalized) throw new Error("commander 必须是 6 个引擎之一");
    eventHub.setCommander(normalized);
    return { commander: normalized };
  },
});

eventHub.addListener((event, payload) => happySync.onHubEvent(event, payload));

// ── Engine routing ──────────────────────────────────────────────────────────

const ENGINE_ALIASES = {
  codex: ["codex"],
  claude: ["claude", "cc", "claude-code", "克劳德"],
  dsh: ["dsh", "deepseek", "大肥鱼"],
  agy: ["agy", "antigravity", "anti-gravity", "反重力"],
  gemini_web: ["gemini_web", "网页gemini", "gemini", "哈基米", "gemini_desktop", "gemini-desktop", "哈基米桌面", "gemini桌面"],
  "muse-ops": ["muse-ops", "小缪员工", "多员工", "muse", "小缪", "muse_desktop", "muse-desktop", "meta-muse", "小缪桌面", "muse桌面"],
};

const MENTION_PATTERNS = [
  { id: "codex", channel: null, re: /[@＠]codex(?![A-Za-z0-9_-])/gi },
  { id: "claude", channel: null, re: /[@＠](?:claude-code|claude|cc|克劳德)(?![A-Za-z0-9_-])/gi },
  { id: "dsh", channel: null, re: /[@＠](?:dsh|deepseek|大肥鱼)(?![A-Za-z0-9_-])/gi },
  { id: "agy", channel: null, re: /[@＠](?:agy|antigravity|anti-gravity|反重力)(?![A-Za-z0-9_-])/gi },
  // 哈基米槽位 (gemini_web): 默认走桌面端，@gemini_web / @网页gemini 显式直连 8086 网页备选
  {
    id: "gemini_web",
    channel: "web",
    re: /[@＠](?:gemini_web|网页gemini)(?![A-Za-z0-9_\u4e00-\u9fa5-])/gi,
  },
  {
    id: "gemini_web",
    channel: "desktop",
    re: /[@＠](?:gemini_desktop|gemini-desktop|gemini桌面|哈基米桌面|哈基米|gemini)(?![A-Za-z0-9_\u4e00-\u9fa5-])/gi,
  },
  // 小缪槽位 (muse-ops): 默认走 Meta Muse 桌面端；@小缪:<handle> / @muse:<handle> 路由到指定多员工岗位；@muse-ops / @小缪员工 / @多员工 直连 47822 多员工池
  {
    id: "muse-ops",
    channel: "multi-employee",
    captureEmployee: true,
    re: /[@＠](?:小缪|muse):([A-Za-z0-9][A-Za-z0-9_-]*)(?![A-Za-z0-9_\u4e00-\u9fa5-])/gi,
  },
  {
    id: "muse-ops",
    channel: "multi-employee",
    re: /[@＠](?:muse-ops|小缪员工|多员工)(?![A-Za-z0-9_\u4e00-\u9fa5-])/gi,
  },
  {
    id: "muse-ops",
    channel: "desktop",
    re: /[@＠](?:muse_desktop|muse-desktop|meta-muse|小缪桌面|muse桌面|小缪|muse)(?![A-Za-z0-9_\u4e00-\u9fa5-:])/gi,
  },
];

const NO_MENTION_HINT =
  "请用 6 个经典牛马之一指定引擎：@codex / @claude / @dsh / @反重力 / @哈基米（默认桌面端，@网页gemini 走网页备选）/ @小缪（默认桌面端，@小缪员工 或 @muse-ops 走 47822 多员工池）；" +
  "系统严格按 @ 路由，绝不会向全部引擎广播。";

function parseMentionsWithChannels(content) {
  const found = [];
  for (const pattern of MENTION_PATTERNS) {
    pattern.re.lastIndex = 0;
    let match;
    while ((match = pattern.re.exec(content)) !== null) {
      found.push({
        id: pattern.id,
        channel: pattern.channel,
        employeeHandle: pattern.captureEmployee && match[1] ? String(match[1]).trim() : null,
        index: match.index,
      });
    }
  }
  found.sort((a, b) => a.index - b.index);
  const seen = new Set();
  const ordered = [];
  for (const item of found) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    ordered.push({
      id: item.id,
      channel: item.channel,
      ...(item.employeeHandle ? { employeeHandle: item.employeeHandle } : {}),
    });
  }
  return ordered;
}

function parseMentions(content) {
  return parseMentionsWithChannels(content).map((item) => item.id);
}

function inferChannelFromRawTarget(raw, normalizedId) {
  const value = typeof raw === "string" ? raw.trim().replace(/^[@＠]/, "").toLowerCase() : "";
  if (normalizedId === "gemini_web") {
    return value === "gemini_web" || value === "网页gemini" ? "web" : "desktop";
  }
  if (normalizedId === "muse-ops") {
    return value === "muse-ops" || value === "小缪员工" || value === "多员工" ? "multi-employee" : "desktop";
  }
  return null;
}

function normalizeEngine(raw) {
  const value =
    typeof raw === "string" ? raw.trim().replace(/^[@＠]/, "").toLowerCase() : "";
  if (!value) return null;
  for (const [id, aliases] of Object.entries(ENGINE_ALIASES)) {
    if (id === value || aliases.includes(value)) return id;
  }
  return null;
}

function summarizePrompt(content) {
  const text = String(content || "").replace(/\s+/g, " ").trim();
  return text.length > 64 ? `${text.slice(0, 63)}…` : text;
}

function normalizeDispatchMode(raw) {
  const value = String(raw || "").trim().toLowerCase();
  if (value === "plan" || value === "规划") return "plan";
  if (value === "chat" || value === "对话") return "chat";
  return "act";
}

/** Strip a leading @<alias> for the given engine id from a prompt body. */
function stripLeadingSelfMention(content, engine) {
  const aliases = ENGINE_ALIASES[engine];
  if (!Array.isArray(aliases) || aliases.length === 0) return content;
  const escaped = [...aliases]
    .sort((a, b) => b.length - a.length)
    .map((alias) => alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const re = new RegExp(`^(?:[@＠](?:${escaped.join("|")})\\s*)+`, "i");
  return content.replace(re, "").trim() || content;
}

function buildTargetPrompt(
  content,
  quotedMessage,
  mode = "act",
  engine = null,
  room = null,
  trace = null
) {
  let prompt = content.trim();
  if (engine === "gemini_web" || engine === "muse-ops") {
    prompt = stripLeadingSelfMention(prompt, engine);
  }
  if (quotedMessage) {
    prompt += `\n\n[引用的上一条消息]\n${String(quotedMessage.content || "").trim()}`;
  } else if (engine === "gemini_web" && room && Array.isArray(room.messages) && prompt.length < 5000) {
    const recentCompleted = room.messages
      .filter((m) => m && m.status === "completed" && m.role === "agent" && typeof m.content === "string" && m.content.trim() && !m.content.startsWith("Error:"))
      .slice(-2);
    if (recentCompleted.length > 0) {
      const ctx = recentCompleted
        .map((m) => `[${m.engine || "agent"}]\n${m.content.trim().slice(0, 1200)}`)
        .join("\n\n---\n\n");
      prompt = `[当前协作房间「${room.name || "主调度室"}」最近上下文]\n${ctx}\n\n[本次任务]\n${prompt}`;
    }
  }
  const normalizedMode = normalizeDispatchMode(mode);
  const isCodeEngine = engine === "codex" || engine === "claude" || engine === "dsh" || engine === "agy";
  if (normalizedMode === "act" && isCodeEngine) {
    prompt +=
      "\n\n[执行模式 · Act：请直接在当前工作目录查看/修改代码并运行验证，给出可落地的改动结果，不要退化为只动嘴不动手的纯对话模式。]";
  } else if (normalizedMode === "plan") {
    prompt +=
      "\n\n[规划模式 · Plan：仅做只读分析并给出清晰分步方案、改动清单与风险点，不要直接修改本地文件。]";
  }
  if (trace && (trace.hopCount > 0 || trace.traceId)) {
    const visited = Array.isArray(trace.visitedEngines) && trace.visitedEngines.length
      ? trace.visitedEngines.join(" → ")
      : "(none)";
    prompt +=
      `\n\n[派单链路 · traceId=${trace.traceId || "n/a"} · hop=${Number(trace.hopCount) || 0}/${MAX_DISPATCH_HOPS} · visited=${visited}：` +
      "如需继续派单请用 office_dispatch 带上同一 traceId；请勿回派给已访问过的引擎，避免死循环。]";
  }
  return prompt;
}

// ── Runners ─────────────────────────────────────────────────────────────────

function isQuotaErrorText(text) {
  return /quota|额度|95%|429|rate[\s_-]?limit|usage[\s_-]?limit|熔断|limit reached|too many requests/i.test(
    String(text || "")
  );
}

function cleanCospanSuccessOutput(stdout, stderr) {
  let body = String(stdout || "").replace(/\r\n/g, "\n").trim();
  if (!body) body = String(stderr || "").replace(/\r\n/g, "\n").trim();
  // Strip cospan's standard job envelope so Command Room bubbles stay clean.
  body = body
    .replace(/^# Job\s+\S+[^\n]*\n+/i, "")
    .replace(/^<!--\s*interactive_resume:[\s\S]*?-->\s*/i, "")
    .replace(/^Status:\s*DONE\s*\n+/i, "")
    .replace(/\n*\[cospan\]\s+job\s+\S+\s+started[^\n]*$/i, "")
    .trim();
  return body;
}

async function runCospanEngine(engine, prompt, cwd) {
  const status = await pluginService.getCospanStatus();
  if (!status.available) {
    return {
      text: "cospan 不可用：未在 PATH 或 ~/.cospan/repo/bin/cospan.mjs 找到。",
      images: [],
      isError: true,
      blocked: false,
    };
  }

  let result;
  let text = "";
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const dispatchToken = cospanWatcher.beginOwnedDispatch({ engine, cwd });
    try {
      result = await pluginService.runCospan(
        ["send", "--to", engine, "--wait", "--prompt", prompt],
        { cwd, timeoutMs: COSPAN_TIMEOUT_MS }
      );
    } finally {
      cospanWatcher.endOwnedDispatch(dispatchToken);
    }
    text = `${result.stdout || ""}${result.stderr || ""}`.trim();
    const ownedMatch = /\[cospan\]\s+job\s+(\S+)\s+started/i.exec(text);
    if (ownedMatch) {
      cospanWatcher.markOwnedJob(ownedMatch[1]);
    }
    const transientUpstream =
      !result.ok &&
      !result.timedOut &&
      /HTTP 502|502:|upstream_error|stream disconnected before completion|EOF/i.test(text);
    if (result.ok || !transientUpstream || attempt === 1) break;
    await new Promise((r) => setTimeout(r, 1500));
  }

  if (!result.ok) {
    const detail = text || result.error || `cospan 退出码 ${result.code}`;
    const startedMatch = /\[cospan\]\s+job\s+(\S+)\s+started/i.exec(detail);
    if (startedMatch && (result.timedOut || /timed?\s*out/i.test(String(result.error || "")))) {
      const mins = Math.max(1, Math.round(COSPAN_TIMEOUT_MS / 60_000));
      return {
        text: `cospan 任务 @${engine} 已启动并仍在后台运行（${startedMatch[1]}），已超过当前单次等待上限（${mins} 分钟）；请用 \`cospan observe ${startedMatch[1]}\` 或 \`cospan wait ${startedMatch[1]}\` 继续跟进，切勿误判为失败。`,
        images: [],
        isError: false,
        blocked: false,
      };
    }
    return {
      text: `cospan 调度 @${engine} 失败：${detail}`,
      images: [],
      isError: true,
      blocked: isQuotaErrorText(detail),
    };
  }

  return {
    text: cleanCospanSuccessOutput(result.stdout, result.stderr) || "（cospan 未返回文本）",
    images: [],
    isError: false,
    blocked: false,
  };
}

function parseRpcText(contentType, rawText) {
  const text = String(rawText || "").trim();
  if (!text) return null;
  if (String(contentType || "").toLowerCase().includes("text/event-stream")) {
    let first = null;
    for (const block of text.split(/\r?\n\r?\n/)) {
      const data = block
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => (line.startsWith("data: ") ? line.slice(6) : line.slice(5)))
        .join("\n")
        .trim();
      if (!data || data === "[DONE]") continue;
      try {
        const parsed = JSON.parse(data);
        if (!first) first = parsed;
        if (parsed?.jsonrpc === "2.0" || parsed?.result || parsed?.error) return parsed;
      } catch {
        // Ignore malformed SSE frames.
      }
    }
    return first;
  }
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function mcpRpc(url, payload, { headers = {}, timeoutMs = 30_000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...headers,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const rawText = await response.text();
    return {
      ok: response.ok,
      status: response.status,
      data: parseRpcText(response.headers.get("content-type"), rawText),
      text: rawText,
      sessionId: response.headers.get("mcp-session-id"),
    };
  } catch (err) {
    if (err?.name === "AbortError") {
      throw new Error(`MCP 请求超时（${Math.round(timeoutMs / 1000)}s）`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function rpcErrorText(data) {
  if (!data?.error) return "";
  return data.error.message || JSON.stringify(data.error);
}

async function initializeMcp(url, headers, timeoutMs) {
  const response = await mcpRpc(
    url,
    {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "agenthub-mesh-hub", version: "0.1.0" },
      },
    },
    { headers, timeoutMs }
  );
  const error = rpcErrorText(response.data);
  if (error) throw new Error(error);
  if (!response.data?.result) {
    throw new Error(`MCP initialize 失败（HTTP ${response.status}）`);
  }
  return response.sessionId || null;
}

async function callMcpTool(url, name, args, { headers, sessionId, timeoutMs }) {
  const response = await mcpRpc(
    url,
    {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name, arguments: args },
    },
    {
      headers: {
        ...headers,
        ...(sessionId ? { "Mcp-Session-Id": sessionId } : {}),
      },
      timeoutMs,
    }
  );
  const error = rpcErrorText(response.data);
  if (error) throw new Error(error);
  if (!response.data?.result) {
    throw new Error(`MCP tools/call 失败（HTTP ${response.status}）`);
  }
  return response.data.result;
}

function extractMcpText(result) {
  if (!result || typeof result !== "object") return "";
  const parts = [];
  if (Array.isArray(result.content)) {
    for (const item of result.content) {
      if (item && item.type === "text" && typeof item.text === "string") {
        parts.push(item.text);
      }
    }
  }
  if (parts.length === 0 && result.structuredContent) {
    parts.push(JSON.stringify(result.structuredContent, null, 2));
  }
  return parts.join("\n").trim();
}

function extractImagePaths(text) {
  const matches =
    String(text || "").match(
      /(?:[A-Za-z]:\\[^\r\n]*?\.(?:png|jpe?g|webp|gif)|\/[^\s:]+\.(?:png|jpe?g|webp|gif))/gi
    ) || [];
  return [...new Set(matches.map((item) => item.trim().replace(/^-+\s*/, "")))].filter(
    (item) => {
      try {
        return fs.statSync(item).isFile();
      } catch {
        return false;
      }
    }
  );
}

async function runGeminiWeb(prompt) {
  const url = "http://127.0.0.1:8086/mcp";
  const headers = { "X-AgentHub-Owned": "1", "X-AgentHub-Source": "hub" };
  const sessionId = await initializeMcp(url, headers, 30_000);
  const result = await callMcpTool(
    url,
    "ask_gemini_web",
    { prompt },
    { headers, sessionId, timeoutMs: GEMINI_TIMEOUT_MS }
  );
  const text = extractMcpText(result);
  const isError = Boolean(result?.isError);
  return {
    text: text || (isError ? "Gemini Web 返回错误但无文本。" : "（Gemini 未返回文本）"),
    images: extractImagePaths(text),
    isError,
    blocked: isError && isQuotaErrorText(text),
  };
}

async function readMuseQuota() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const response = await fetch("http://127.0.0.1:47822/quota", {
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    const text = await response.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
    return { reachable: true, status: response.status, data };
  } catch (err) {
    return {
      reachable: false,
      status: 0,
      data: null,
      error: err?.name === "AbortError" ? "timeout" : err?.message || String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

function resolveMuseKey() {
  const fromProcess = process.env.MUSE4AI_KEY;
  if (typeof fromProcess === "string" && fromProcess.trim()) return fromProcess.trim();

  if (process.platform === "win32") {
    try {
      const out = execFileSync("reg.exe", ["query", "HKCU\\Environment", "/v", "MUSE4AI_KEY"], {
        encoding: "utf8",
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 4000,
      });
      const re = /^\s*MUSE4AI_KEY\s+REG_(?:SZ|EXPAND_SZ)\s+(.+)$/im;
      const match = out.match(re);
      return match?.[1]?.trim() || null;
    } catch {
      return null;
    }
  }

  if (process.platform === "darwin") {
    try {
      const out = execFileSync(
        "security",
        ["find-generic-password", "-s", "muse4ai", "-a", "MUSE4AI_KEY", "-w"],
        {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
          timeout: 4000,
        }
      );
      return out.trim() || null;
    } catch {
      // Keychain item absent, locked, or `security` unavailable: fall through to null.
      return null;
    }
  }

  return null;
}

function parseJsonLoose(text) {
  const raw = String(text || "").trim();
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(raw.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function findTaskCode(text, parsed) {
  const direct = String(text || "").match(/\b[A-Z]{1,5}-\d{2,}\b/);
  if (direct) return direct[0];
  const wanted = new Set(["task", "task_code", "taskcode", "task_id", "taskid"]);
  const visit = (value, depth = 0) => {
    if (!value || typeof value !== "object" || depth > 5) return null;
    for (const [key, item] of Object.entries(value)) {
      if (wanted.has(key.toLowerCase()) && typeof item === "string" && item.trim()) {
        return item.trim();
      }
      const nested = visit(item, depth + 1);
      if (nested) return nested;
    }
    return null;
  };
  return visit(parsed) || null;
}

function looksRunning(text, parsed) {
  let status = "";
  const visit = (value, depth = 0) => {
    if (!value || typeof value !== "object" || depth > 4) return;
    for (const [key, item] of Object.entries(value)) {
      if (/^(status|state)$/i.test(key) && typeof item === "string") status += ` ${item}`;
      visit(item, depth + 1);
    }
  };
  visit(parsed);
  return /\b(running|queued|pending|in[_-]?progress|processing|waiting)\b|进行中|排队|运行中|生成中/i.test(
    `${status} ${text}`
  );
}

async function checkMuseQuotaGuard(channelLabel = "小缪") {
  const quota = await readMuseQuota();
  if (!quota.reachable) {
    return {
      text:
        `Muse 配额守卫未运行（127.0.0.1:47822），已阻止本次 @小缪（${channelLabel}）派单以保护永不过期额度。` +
        "请先启动 muse-quota-guard。",
      images: [],
      isError: true,
      blocked: true,
      blockedSummary: "Muse 配额守卫不可达",
    };
  }
  if (quota.data?.blocked !== false) {
    const reason = quota.data?.blockReason || "周额度已达 95% 熔断保护";
    return {
      text: `周额度已达 95% 熔断保护：${reason} 已阻止本次 @小缪（${channelLabel}）派单。`,
      images: [],
      isError: true,
      blocked: true,
      blockedSummary: "周额度已达 95% 熔断保护",
    };
  }
  return null;
}

async function runMuseOps(prompt, { employee = null } = {}) {
  const quotaBlock = await checkMuseQuotaGuard("多员工池");
  if (quotaBlock) return quotaBlock;

  const key = resolveMuseKey();
  if (!key) {
    return {
      text:
        process.platform === "darwin"
          ? "未找到 MUSE4AI_KEY（进程环境与 macOS 钥匙串均为空），已阻止 @小缪 派单。"
          : "未找到 MUSE4AI_KEY（进程环境与 HKCU\\Environment 均为空），已阻止 @小缪 派单。",
      images: [],
      isError: true,
      blocked: false,
    };
  }

  const targetEmployee =
    typeof employee === "string" && employee.trim()
      ? employee.trim()
      : process.env.MUSE_EMPLOYEE || "muse-ops";
  const url = "http://127.0.0.1:47822/mcp";
  const headers = { Authorization: `Bearer ${key}` };
  const sessionId = await initializeMcp(url, headers, 30_000);
  const createResult = await callMcpTool(
    url,
    "task_create",
    {
      employee: targetEmployee,
      prompt,
      request_id: `agenthub-${randomUUID()}`,
      wait_seconds: 60,
    },
    { headers, sessionId, timeoutMs: 160_000 }
  );

  let text = extractMcpText(createResult);
  let parsed = parseJsonLoose(text);
  const taskCode = findTaskCode(text, parsed);
  if (taskCode) museWatcher.markOwnedTask(taskCode);
  let waited = false;

  const museStatus = String(parsed?.task?.status || "").toLowerCase();
  const clearlyTerminal = museStatus
    ? ["done", "failed", "cancelled", "canceled", "succeeded", "completed"].includes(museStatus)
    : /\b(succeeded|success|completed|complete|failed|cancelled|canceled|done)\b|已完成|成功|失败|已取消/i.test(
        text
      ) && !/\b(running|queued|waiting_account|Working)\b/i.test(text);
  if (!createResult?.isError && taskCode && !clearlyTerminal) {
    try {
      const waitResult = await callMcpTool(
        url,
        "task_wait",
        { task: taskCode, timeout_seconds: 120 },
        { headers, sessionId, timeoutMs: 140_000 }
      );
      const waitText = extractMcpText(waitResult);
      if (waitText) text = waitText;
      parsed = parseJsonLoose(text);
      waited = true;
      if (looksRunning(text, parsed)) {
        text += `\n\n任务 ${taskCode} 仍在运行，可稍后用 task_wait 查询。`;
      }
    } catch (err) {
      text += `\n\n任务 ${taskCode} 已创建，但 task_wait 失败：${err?.message || err}`;
    }
  }

  const isError = Boolean(createResult?.isError);
  const museAnswer =
    typeof parsed?.task?.result?.text === "string" && parsed.task.result.text.trim()
      ? parsed.task.result.text.trim()
      : Array.isArray(parsed?.task?.turns) &&
          typeof parsed.task.turns.at(-1)?.answer?.text === "string" &&
          parsed.task.turns.at(-1).answer.text.trim()
        ? parsed.task.turns.at(-1).answer.text.trim()
        : "";
  const finalText =
    (!isError && museAnswer) ||
    text ||
    (isError
      ? "Muse4AI 返回错误但无文本。"
      : `任务已创建${taskCode ? `：${taskCode}` : ""}${waited ? "（已等待）" : ""}`);
  return {
    text: finalText,
    images: extractImagePaths(text),
    isError,
    blocked: isError && isQuotaErrorText(text),
  };
}

function desktopFailureReason(res) {
  if (!res || typeof res !== "object") return "桌面端未返回结果";
  const parts = [];
  if (res.running === false) parts.push("桌面应用未运行");
  if (res.timedOut) parts.push("等待回执超时");
  if (res.error) parts.push(String(res.error).slice(0, 200));
  if (parts.length === 0) parts.push(String(res.status || "未知错误"));
  return [...new Set(parts)].join("；");
}

// Gemini Desktop (UIA bridge). On unreachable / not-running / timeout it
// degrades to the existing gemini_web (8086) path with a light prefix.
async function runGeminiDesktop(prompt, cwd, trace) {
  let res;
  try {
    res = await dispatchToDesktopAgent({
      target: "gemini",
      prompt,
      workspace: cwd,
      timeoutMs: 300_000,
      traceId: trace?.traceId,
      hopCount: trace?.hopCount || 0,
    });
  } catch (err) {
    res = { ok: false, running: false, fallbackSuggested: true, error: err?.message || String(err) };
  }
  if (res?.ok) {
    const text = String(res.summary || "").trim() || "（Gemini 桌面端未返回文本摘要）";
    return { text, images: extractImagePaths(text), isError: false, blocked: false };
  }
  if (res && (res.fallbackSuggested || res.running === false || res.timedOut)) {
    const reason = desktopFailureReason(res);
    try {
      const fallback = await runGeminiWeb(prompt);
      return {
        ...fallback,
        text: `[已自动降级到 gemini_web：${reason}]\n${fallback.text}`,
        degradedFrom: "gemini_desktop",
      };
    } catch (err) {
      return {
        text: `GEMINI 桌面端不可用（${reason}），且降级 gemini_web 也失败：${err?.message || String(err)}`,
        images: [],
        isError: true,
        blocked: false,
      };
    }
  }
  return {
    text: `GEMINI 桌面端派单失败：${desktopFailureReason(res)}`,
    images: [],
    isError: true,
    blocked: false,
  };
}

// Meta Muse Desktop (UIA bridge). Shares the same 127.0.0.1:47822 95% weekly
// free-quota fuse (fail-closed) with `muse-ops` multi-employee pool.
// 降级/兜底：每次调用先过 95% 配额守卫再入 desktopInbox 队列；前台防误粘护栏或超时未完成时，
// 提示用户「已自动存入 office_inbox」，由 Meta Muse 定时任务或手动
// office_pull_inbox(target="muse") 接单并 office_complete_inbox 回传。
async function runMuseDesktop(prompt, cwd, trace, room = null) {
  const quotaBlock = await checkMuseQuotaGuard("桌面端");
  if (quotaBlock) return quotaBlock;

  const traceId = trace?.traceId || null;
  const hopCount = trace?.hopCount || 0;
  let inboxItem = null;
  try {
    inboxItem = await desktopInbox.enqueue({
      target: "muse",
      roomId: room?.id || null,
      roomName: room?.name || null,
      prompt,
      workspace: cwd || "",
      traceId,
      hopCount,
    });
  } catch (err) {
    inboxItem = null;
    console.warn("[hub] desktopInbox.enqueue(muse) failed:", err?.message || err);
  }

  let res;
  try {
    res = await dispatchToDesktopAgent({
      target: "muse",
      prompt,
      workspace: cwd,
      traceId,
      hopCount,
      maxInlineChars: 3500,
      timeoutMs: 300_000,
      inboxTaskId: inboxItem?.taskId || "",
      onTaskCreated: async ({ receiptPath }) => {
        if (inboxItem && receiptPath) {
          await desktopInbox.setReceiptPath(inboxItem.taskId, receiptPath);
          inboxItem.receiptPath = receiptPath;
        }
      },
    });
  } catch (err) {
    res = { ok: false, running: false, fallbackSuggested: true, error: err?.message || String(err) };
  }

  // 把队列项的 receiptPath 对齐到 dispatchToDesktopAgent 生成的真实回执路径，
  // 这样 office_complete_inbox 回传时原子写回执，轮询中的 dispatch 立刻收到。
  if (inboxItem && res?.receiptPath) {
    try {
      await desktopInbox.setReceiptPath(inboxItem.taskId, res.receiptPath);
      inboxItem.receiptPath = res.receiptPath;
    } catch {
      // 对齐失败不影响主流程。
    }
  }

  if (res?.ok) {
    const text = String(res.summary || "").trim() || "（Muse 桌面端未返回文本摘要）";
    if (inboxItem) {
      try {
        await desktopInbox.complete({
          taskId: inboxItem.taskId,
          status: "done",
          summary: text,
        });
      } catch {
        // 归档失败不影响返回。
      }
    }
    return { text, images: extractImagePaths(text), isError: false, blocked: false };
  }

  const reason = desktopFailureReason(res);
  const guardHit = /foreground/i.test(String(res?.error || ""));
  const queuedTaskId = inboxItem?.taskId || null;
  const inboxHint = queuedTaskId
    ? guardHit
      ? `已自动存入 office_inbox（taskId=${queuedTaskId}），未打扰你当前窗口；Meta Muse 定时任务或手动调用 office_pull_inbox(target="muse") 即可接单并调用 office_complete_inbox 回传，或改用 @muse-ops 走 47822 多员工通道。`
      : `任务已保留在 office_inbox（taskId=${queuedTaskId}）；Meta Muse 定时任务或手动调用 office_pull_inbox(target="muse") 即可接单并调用 office_complete_inbox 回传，或改用 @muse-ops 走 47822 多员工通道。`
    : "未自动走 @muse-ops（47822 配额守卫）——如需复用 47822 多员工通道，请改用 @muse-ops / @小缪员工。";
  return {
    text: `MUSE 桌面端派单失败：${reason}。${inboxHint}`,
    images: [],
    isError: true,
    blocked: false,
  };
}

async function dispatchEngine(engine, prompt, cwd, trace = null, channel = null, room = null, employeeHandle = null) {
  if (engine === "gemini_web") {
    return channel === "web" ? runGeminiWeb(prompt) : runGeminiDesktop(prompt, cwd, trace);
  }
  if (engine === "muse-ops") {
    return channel === "multi-employee"
      ? runMuseOps(prompt, { employee: employeeHandle })
      : runMuseDesktop(prompt, cwd, trace, room);
  }
  return runCospanEngine(engine, prompt, cwd);
}

// ── Live agent state transitions ────────────────────────────────────────────

/** Map a real engine id to the 6-mascot state-light id. */
function mascotEngine(engine) {
  return MASCOT_ENGINE[engine] || engine;
}

function beginEngine(engine, prompt) {
  const mascot = mascotEngine(engine);
  const count = (activeCounts.get(mascot) || 0) + 1;
  activeCounts.set(mascot, count);
  const summary = summarizePrompt(prompt);
  eventHub.setAgentState(mascot, "thinking", summary);

  const timer = setTimeout(() => {
    if ((activeCounts.get(mascot) || 0) > 0 && eventHub.getAgent(mascot)?.state === "thinking") {
      eventHub.setAgentState(mascot, "working", summary);
    }
  }, 650);
  timer.unref?.();
  return timer;
}

function finishEngine(engine, timer, outcome) {
  const mascot = mascotEngine(engine);
  clearTimeout(timer);
  const next = Math.max(0, (activeCounts.get(mascot) || 1) - 1);
  if (next === 0) activeCounts.delete(mascot);
  else activeCounts.set(mascot, next);

  if (outcome?.blocked) {
    eventHub.setAgentState(
      mascot,
      "blocked",
      outcome.blockedSummary || "引擎触发额度限制 / 429 熔断保护"
    );
    return;
  }
  if (next === 0) {
    if (cospanWatcher.hasRunningMirror(mascot)) {
      eventHub.setAgentState(
        mascot,
        "working",
        cospanWatcher.runningSummary(mascot) || "cospan 镜像任务运行中"
      );
    } else {
      eventHub.setAgentState(mascot, "idle", "");
    }
  }
}

async function executeEngineReply({ engine, prompt, room, pendingMessage, userMessage, trace = null, channel = null, employeeHandle = null }) {
  const timer = beginEngine(engine, prompt);
  let outcome;
  try {
    outcome = await dispatchEngine(engine, prompt, room.cwd, trace, channel, room, employeeHandle);
  } catch (err) {
    outcome = {
      text: `@${engine} 执行失败：${err?.message || String(err)}`,
      images: [],
      isError: true,
      blocked: isQuotaErrorText(err?.message),
    };
  }

  finishEngine(engine, timer, outcome);

  const updated = roomStore.updateMessage(room.id, pendingMessage.id, {
    content: outcome.text,
    images: outcome.images || [],
    status: outcome.blocked ? "blocked" : outcome.isError ? "error" : "completed",
    completedAt: new Date().toISOString(),
  });
  eventHub.broadcastEvent("room_message", {
    type: "room_message",
    op: "update",
    roomId: room.id,
    roomName: room.name,
    message: updated,
    timestamp: new Date().toISOString(),
  });
  return updated;
}

// ── Health ──────────────────────────────────────────────────────────────────

async function getJson(url, timeoutMs = 1200) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    const text = await response.text();
    return {
      ok: response.ok,
      status: response.status,
      data: text.trim() ? JSON.parse(text) : null,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      data: null,
      error: err?.name === "AbortError" ? "timeout" : err?.message || String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

async function buildHealthUncached() {
  const [bridgeOnline, guardOnline, gemBridgeProbe, processes, cospan] = await Promise.all([
    pluginService.cachedPort(8086),
    pluginService.cachedPort(47822),
    getJson("http://127.0.0.1:8787/health", 1000),
    pluginService.getProcesses(),
    pluginService.getCospanStatus(),
  ]);
  const gemBridgeOnline = Boolean(gemBridgeProbe?.ok);

  const [bridgeProbe, guardProbe] = await Promise.all([
    bridgeOnline ? getJson("http://127.0.0.1:8086/health", 1200) : null,
    guardOnline ? getJson("http://127.0.0.1:47822/health", 1800) : null,
  ]);

  const bridge = bridgeProbe?.data || {};
  const guard = guardProbe?.data || {};
  const extensionConnected = Boolean(bridge.extensionConnected);
  const guardAccount =
    (Array.isArray(guard.accounts)
      ? guard.accounts.find((account) => account?.state === "ready") || guard.accounts[0]
      : null) || null;
  const guardUsed = Number.isFinite(guard.usedPercent)
    ? guard.usedPercent
    : Number.isFinite(guardAccount?.usedPercent)
      ? guardAccount.usedPercent
      : null;
  const guardRemaining = Number.isFinite(guard.remainingPercent)
    ? guard.remainingPercent
    : Number.isFinite(guardAccount?.remainingPercent)
      ? guardAccount.remainingPercent
      : null;

  return {
    ok: true,
    hubPort: HUB_PORT,
    geminiBridge: {
      online: Boolean(bridgeOnline),
      ok: Boolean(bridge.ok),
      extensionConnected,
      extensionCount: Number.isInteger(bridge.extensionCount) ? bridge.extensionCount : extensionConnected ? 1 : 0,
      readyExtensionCount: Number.isInteger(bridge.readyExtensionCount) ? bridge.readyExtensionCount : 0,
      hasGeminiTab: Boolean(bridge.hasGeminiTab),
      extensionVersion: typeof bridge.extensionVersion === "string" ? bridge.extensionVersion : null,
      busy: Boolean(bridge.busy),
      queueLength: Number.isInteger(bridge.queueLength) ? bridge.queueLength : 0,
      cooldownRemainingMs: Number.isFinite(bridge.cooldownRemainingMs)
        ? bridge.cooldownRemainingMs
        : 0,
      wsPort: Number.isInteger(bridge.wsPort) ? bridge.wsPort : 8085,
      httpPort: Number.isInteger(bridge.httpPort) ? bridge.httpPort : 8086,
      ...(bridgeOnline ? {} : { error: "Gemini 桥未运行" }),
    },
    museGuard: {
      online: Boolean(guardOnline),
      ok: Boolean(guard.ok),
      blocked: typeof guard.blocked === "boolean" ? guard.blocked : null,
      usedPercent: guardUsed,
      remainingPercent: guardRemaining,
      resetsOn: guard.resetsOn ?? guardAccount?.resetsOn ?? null,
      blockReason: guard.blockReason ?? null,
      ...(guardOnline ? {} : { error: "Muse 额度守卫未运行" }),
    },
    gemBridge: {
      online: Boolean(gemBridgeOnline),
      installed: pluginService.isGemBridgeInstalled(),
      port: 8787,
    },
    cospan: {
      available: Boolean(cospan.available),
      engines: {
        codex: Boolean(cospan.engines?.codex),
        claude: Boolean(cospan.engines?.claude),
        dsh: Boolean(cospan.engines?.dsh),
        agy: Boolean(cospan.engines?.agy),
      },
    },
    cospanWatcher: cospanWatcher.getStats(),
    museWatcher: museWatcher.getStats(),
    transcriptWatcher: transcriptWatcher.getStatus(),
    happySync: happySync.getStatus(),
    processes: {
      happy: Boolean(processes.happy),
      happyAgent: Boolean(processes.happyAgent),
      museDesktop: Boolean(processes.museDesktop),
      muse4ai: Boolean(processes.muse4ai),
      geminiDesktop: Boolean(processes.geminiDesktop),
      chromeGemini: extensionConnected,
    },
    timestamp: new Date().toISOString(),
  };
}

function startHealthRefresh() {
  if (healthCache.pending) return healthCache.pending;

  healthCache.pending = buildHealthUncached()
    .then((value) => {
      healthCache.value = value;
      healthCache.at = Date.now();
      return value;
    })
    .finally(() => {
      healthCache.pending = null;
    });
  healthCache.pending.catch(() => {
    // Keep background refreshes from becoming unhandled rejections.
  });
  return healthCache.pending;
}

function buildHealth({ force = false } = {}) {
  if (!force && healthCache.value) {
    if (Date.now() - healthCache.at >= 6000) {
      void startHealthRefresh();
    }
    // Serve the last snapshot immediately; polling stays fast even while a
    // background probe is in flight.
    return Promise.resolve(healthCache.value);
  }
  return startHealthRefresh();
}

async function monitorLiveState() {
  try {
    const health = await buildHealth({ force: true });
    const guard = health.museGuard;
    const museCurrent = eventHub.getAgent("muse-ops");
    if (guard.online) {
      if (guard.blocked === true) {
        eventHub.setAgentState("muse-ops", "blocked", "周额度已达 95% 熔断保护");
      } else if (
        museCurrent?.state === "blocked" &&
        museCurrent.taskSummary === "周额度已达 95% 熔断保护"
      ) {
        eventHub.setAgentState("muse-ops", "idle", "");
      }
    }

    if ((activeCounts.get("gemini_web") || 0) === 0) {
      const bridge = health.geminiBridge;
      const current = eventHub.getAgent("gemini_web");
      if (bridge.online && bridge.busy) {
        eventHub.setAgentState("gemini_web", "working", "Gemini Web 正在生成");
      } else if (bridge.online && bridge.cooldownRemainingMs > 0) {
        eventHub.setAgentState("gemini_web", "thinking", "Gemini Web 冷却中");
      } else if (
        current &&
        (current.state === "working" || current.state === "thinking") &&
        current.taskSummary.startsWith("Gemini Web")
      ) {
        eventHub.setAgentState("gemini_web", "idle", "");
      }
    }
  } catch {
    // Health monitoring must never crash the hub.
  }
}

// ── HTTP routes ─────────────────────────────────────────────────────────────

const router = new Router();

router.get("/api/state", async ({ res }) => {
  sendJson(res, 200, eventHub.snapshot());
});

router.post("/api/state/commander", async ({ req, res }) => {
  const body = await readJsonBody(req, 64 * 1024);
  const commander = normalizeEngine(body.commander);
  if (!commander) throw new HttpError(400, "commander 必须是 6 个引擎之一");
  eventHub.setCommander(commander);
  sendJson(res, 200, eventHub.snapshot());
});

router.get("/api/health", async ({ res }) => {
  sendJson(res, 200, await buildHealth());
});

router.post("/api/health/repair", async ({ res }) => {
  const repair = await pluginService.repairAll();
  const health = await buildHealth({ force: true });
  sendJson(res, 200, { ...repair, health });
});

router.get("/api/update/check", async ({ res, url }) => {
  const force = url.searchParams.get("force") === "1";
  sendJson(res, 200, await pluginService.checkUpdate({ force }));
});

router.post("/api/update/apply", async ({ res }) => {
  sendJson(res, 200, await pluginService.applyUpdate());
});

router.get("/api/rooms", async ({ res }) => {
  sendJson(res, 200, roomStore.list());
});

router.post("/api/rooms", async ({ req, res }) => {
  const body = await readJsonBody(req);
  const room = roomStore.create({
    name: body.name,
    cwd: body.cwd,
    members: body.members,
  });
  eventHub.broadcastEvent("room_list", {
    type: "room_list",
    action: "created",
    room,
    roomId: room.id,
    source: typeof body.source === "string" ? body.source : "ui",
    timestamp: new Date().toISOString(),
  });
  sendJson(res, 201, room);
});

router.patch("/api/rooms/:id", async ({ req, res, params }) => {
  const body = await readJsonBody(req);
  const room = roomStore.update(params.id, body);
  eventHub.broadcastEvent("room_list", {
    type: "room_list",
    action: "updated",
    room,
    roomId: room.id,
    timestamp: new Date().toISOString(),
  });
  sendJson(res, 200, room);
});

router.delete("/api/rooms/:id", async ({ res, params }) => {
  roomStore.remove(params.id);
  eventHub.broadcastEvent("room_list", {
    type: "room_list",
    action: "removed",
    roomId: params.id,
    timestamp: new Date().toISOString(),
  });
  sendJson(res, 200, { ok: true, id: params.id });
});

router.get("/api/rooms/:id/messages", async ({ res, params }) => {
  sendJson(res, 200, roomStore.messages(params.id));
});

async function dispatchRoomMessage({
  room,
  content: rawContent,
  targetEngine = null,
  replyToId: rawReplyToId = null,
  sender = null,
  images = [],
  mode = "act",
  traceId: rawTraceId = null,
  hopCount: rawHopCount = 0,
  visitedEngines: rawVisited = [],
}) {
  const content = cleanContent(rawContent);
  const mentionEntries = parseMentionsWithChannels(content);
  const requestedTarget = targetEngine ? normalizeEngine(targetEngine) : null;
  if (targetEngine && !requestedTarget) {
    throw new HttpError(400, `未知 targetEngine: ${String(targetEngine)}`);
  }

  // ── Loop Guard (bidirectional anti-loop) ──────────────────────────────
  // Every dispatch carries { traceId, hopCount, visitedEngines }. A dispatch
  // that exceeds MAX_DISPATCH_HOPS, or bounces back to an engine already
  // visited on the same trace (when hopCount > 0), is NEVER executed: a
  // friendly system notice is appended and returned instead.
  const traceId =
    typeof rawTraceId === "string" && rawTraceId.trim() ? rawTraceId.trim().slice(0, 128) : randomUUID();
  const hopCount = Math.max(0, Number.isFinite(Number(rawHopCount)) ? Math.trunc(Number(rawHopCount)) : 0);
  const visitedEngines = Array.isArray(rawVisited)
    ? [...new Set(rawVisited.map((v) => String(v || "").trim()).filter(Boolean))]
    : [];

  let targetEntries;
  if (requestedTarget) {
    targetEntries = [{ id: requestedTarget, channel: inferChannelFromRawTarget(targetEngine, requestedTarget) }];
  } else if (mentionEntries.length > 0) {
    targetEntries = mentionEntries;
  } else {
    targetEntries = [];
  }
  const targets = targetEntries.map((entry) => entry.id);

  for (const target of targets) {
    if (!room.members.includes(target)) {
      throw new HttpError(400, `@${target} 不在房间成员中，请先把它加入房间`);
    }
  }

  const replyToId =
    typeof rawReplyToId === "string" && rawReplyToId.trim() ? rawReplyToId.trim() : null;
  let quotedMessage = null;
  if (replyToId) {
    quotedMessage = roomStore.findMessage(room.id, replyToId);
    if (!quotedMessage) throw new HttpError(400, "replyToId 对应的消息不存在");
  }

  const normalizedSender =
    typeof sender === "string" && sender.trim()
      ? normalizeEngine(sender.trim()) || sender.trim().slice(0, 32)
      : "user";

  const hopGuard =
    targets.length > 0 &&
    (hopCount >= MAX_DISPATCH_HOPS ||
      (hopCount > 0 && targets.some((target) => visitedEngines.includes(target))));
  if (hopGuard) {
    const guardReason =
      hopCount >= MAX_DISPATCH_HOPS
        ? `已达最大派单跳数（${MAX_DISPATCH_HOPS} 跳）`
        : `目标引擎 ${targets.filter((t) => visitedEngines.includes(t)).join(" / ")} 已在本次派单链路中访问过`;
    const guardText =
      `[环路保护 · Loop Guard] 本次派单已被拦截（${guardReason}），` +
      "为避免引擎之间互相递归派单造成死循环，Hub 未递归执行。\n" +
      `traceId: ${traceId} · hopCount: ${hopCount}/${MAX_DISPATCH_HOPS} · visited: ${visitedEngines.join(" → ") || "(none)"}\n` +
      "请由用户直接指定一个引擎继续，或基于已有结果手工汇总。";
    const guardMessage = roomStore.appendMessages(room.id, [
      {
        role: "system",
        engine: "system",
        content: guardText,
        replyToId: null,
        status: "completed",
      },
    ])[0];
    eventHub.broadcastEvent("room_message", {
      type: "room_message",
      op: "append",
      roomId: room.id,
      roomName: room.name,
      message: guardMessage,
      timestamp: new Date().toISOString(),
    });
    return {
      userMessage: null,
      replies: [guardMessage],
      hint: guardText,
      blocked: true,
      loopGuard: true,
      traceId,
      hopCount,
    };
  }

  const userMessage = roomStore.appendMessages(room.id, [
    {
      role: "user",
      sender: normalizedSender,
      content,
      images: Array.isArray(images) ? images : [],
      replyToId,
      status: "completed",
    },
  ])[0];

  eventHub.broadcastEvent("room_message", {
    type: "room_message",
    op: "append",
    roomId: room.id,
    roomName: room.name,
    message: userMessage,
    timestamp: new Date().toISOString(),
  });

  if (targets.length === 0) {
    const systemMessage = roomStore.appendMessages(room.id, [
      {
        role: "system",
        engine: "system",
        content: NO_MENTION_HINT,
        replyToId: userMessage.id,
        status: "completed",
      },
    ])[0];
    eventHub.broadcastEvent("room_message", {
      type: "room_message",
      op: "append",
      roomId: room.id,
      roomName: room.name,
      message: systemMessage,
      timestamp: new Date().toISOString(),
    });
    return {
      userMessage,
      replies: [systemMessage],
      hint: NO_MENTION_HINT,
    };
  }

  const dispatchMode = normalizeDispatchMode(mode);
  const nextTrace = {
    traceId,
    hopCount: Math.min(hopCount + 1, MAX_DISPATCH_HOPS),
    visitedEngines: [...new Set([...visitedEngines, ...targets])],
  };
  const pendingMessages = targets.map((engine) => {
    const pending = roomStore.appendMessages(room.id, [
      {
        role: "agent",
        engine,
        content: "",
        replyToId: userMessage.id,
        status: "pending",
      },
    ])[0];
    eventHub.broadcastEvent("room_message", {
      type: "room_message",
      op: "append",
      roomId: room.id,
      roomName: room.name,
      message: pending,
      timestamp: new Date().toISOString(),
    });
    return pending;
  });

  const replies = await Promise.all(
    pendingMessages.map((pendingMessage, index) => {
      const entry = targetEntries[index];
      const target = entry.id;
      const basePrompt = buildTargetPrompt(content, quotedMessage, dispatchMode, target, room, {
        traceId,
        hopCount: nextTrace.hopCount,
        visitedEngines: nextTrace.visitedEngines,
      });
      const enginePrompt =
        targets.length > 1
          ? `${basePrompt}\n\n[总指挥室路由约束：Hub 已并行通知所有被 @ 的引擎。你只代表 @${target} 自己作答，严禁替其他引擎发言，也禁止调用 cospan 或 office_dispatch 再次派发给其他引擎。]`
          : basePrompt;
      return executeEngineReply({
        engine: target,
        channel: entry.channel,
        employeeHandle: entry.employeeHandle || null,
        prompt: enginePrompt,
        room,
        pendingMessage,
        userMessage,
        trace: nextTrace,
      });
    })
  );

  return { userMessage, replies, traceId, hopCount: nextTrace.hopCount };
}

router.post("/api/mirror/ingest", async ({ req, res }) => {
  const body = await readJsonBody(req, 2 * 1024 * 1024);
  const jobId = typeof body.jobId === "string" && body.jobId.trim() ? body.jobId.trim() : "";
  const engine = normalizeEngine(body.engine || "gemini_web") || "gemini_web";
  const phase = typeof body.phase === "string" ? body.phase.trim().toLowerCase() : "running";
  const source = typeof body.source === "string" && body.source.trim() ? body.source.trim() : "external";
  const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
  const text = typeof body.text === "string" ? body.text : "";
  const images = Array.isArray(body.images) ? body.images : [];
  const rawCwd = typeof body.cwd === "string" && body.cwd.trim() ? body.cwd.trim() : "";

  if (!jobId) throw new HttpError(400, "缺少 jobId");

  let mirror = ingestMirrors.get(jobId) || null;
  if (!mirror) {
    const allRooms = roomStore.list();
    let targetRoom = null;
    if (rawCwd && fs.existsSync(rawCwd)) {
      const targetKey = path.resolve(rawCwd).toLowerCase();
      const matched = allRooms
        .filter((r) => r?.cwd && path.resolve(r.cwd).toLowerCase() === targetKey)
        .sort((a, b) => (Date.parse(b.updatedAt || b.createdAt || "") || 0) - (Date.parse(a.updatedAt || a.createdAt || "") || 0));
      targetRoom = matched[0] ? roomStore.get(matched[0].id) : null;
      if (!targetRoom) {
        const base = path.basename(path.resolve(rawCwd)) || "工作区";
        const created = roomStore.create({ name: `📁 ${base} · 自动协同`, cwd: path.resolve(rawCwd) });
        eventHub.broadcastEvent("room_list", {
          type: "room_list",
          action: "created",
          room: created,
          roomId: created.id,
          source: "mirror-ingest",
          timestamp: new Date().toISOString(),
        });
        targetRoom = roomStore.get(created.id) || created;
      }
    }
    if (!targetRoom) {
      const sorted = [...allRooms].sort(
        (a, b) => (Date.parse(b.updatedAt || b.createdAt || "") || 0) - (Date.parse(a.updatedAt || a.createdAt || "") || 0)
      );
      targetRoom = sorted[0] ? roomStore.get(sorted[0].id) : roomStore.create({ name: "主调度室", cwd: REPO_ROOT });
    }

    const trigger = roomStore.appendMessages(targetRoom.id, [
      {
        role: "user",
        sender: source,
        content: `[旁路镜像 · ${source}] @${engine} ${prompt ? (prompt.length > 500 ? `${prompt.slice(0, 499)}…` : prompt) : "外部派单"}`,
        status: "completed",
      },
    ])[0];
    eventHub.broadcastEvent("room_message", {
      type: "room_message",
      op: "append",
      roomId: targetRoom.id,
      roomName: targetRoom.name,
      message: trigger,
      source: "mirror-ingest",
      timestamp: new Date().toISOString(),
    });

    const isDone = phase === "completed" || phase === "error";
    const agent = roomStore.appendMessages(targetRoom.id, [
      {
        role: "agent",
        engine,
        content: isDone ? text || "（无文本返回）" : "",
        images,
        replyToId: trigger.id,
        status: isDone ? (phase === "error" ? "error" : "completed") : "pending",
        completedAt: isDone ? new Date().toISOString() : null,
      },
    ])[0];
    eventHub.broadcastEvent("room_message", {
      type: "room_message",
      op: "append",
      roomId: targetRoom.id,
      roomName: targetRoom.name,
      message: agent,
      source: "mirror-ingest",
      timestamp: new Date().toISOString(),
    });

    mirror = { roomId: targetRoom.id, userMessageId: trigger.id, agentMessageId: agent.id, engine };
    ingestMirrors.set(jobId, mirror);
    if (ingestMirrors.size > 200) {
      const oldestKey = ingestMirrors.keys().next().value;
      if (oldestKey) ingestMirrors.delete(oldestKey);
    }

    applyMirrorAgentState(engine, isDone ? "idle" : "working", isDone ? "" : summarizePrompt(prompt));
    sendJson(res, 200, { ok: true, roomId: targetRoom.id, messageId: agent.id });
    return;
  }

  const isDone = phase === "completed" || phase === "error";
  const updated = roomStore.updateMessage(mirror.roomId, mirror.agentMessageId, {
    content: text || (phase === "error" ? "外部调度失败" : "（无文本返回）"),
    images,
    status: isDone ? (phase === "error" ? "error" : "completed") : "pending",
    completedAt: isDone ? new Date().toISOString() : null,
  });
  const room = roomStore.get(mirror.roomId);
  eventHub.broadcastEvent("room_message", {
    type: "room_message",
    op: "update",
    roomId: mirror.roomId,
    roomName: room?.name || "",
    message: updated,
    source: "mirror-ingest",
    timestamp: new Date().toISOString(),
  });
  if (isDone) {
    ingestMirrors.delete(jobId);
    applyMirrorAgentState(mirror.engine, "idle", "");
  } else {
    applyMirrorAgentState(mirror.engine, "working", summarizePrompt(prompt));
  }
  sendJson(res, 200, { ok: true, roomId: mirror.roomId, messageId: mirror.agentMessageId });
});

router.post("/api/rooms/:id/send", async ({ req, res, params }) => {
  const body = await readJsonBody(req);
  const room = roomStore.require(params.id);
  const result = await dispatchRoomMessage({
    room,
    content: body.content,
    targetEngine: body.targetEngine || null,
    replyToId: body.replyToId || null,
    sender: body.sender || "user",
    mode: body.mode || "act",
    traceId: body.traceId || null,
    hopCount: body.hopCount ?? 0,
    visitedEngines: body.visitedEngines || [],
  });
  sendJson(res, 200, result);
});

// ── Reverse Hub MCP Endpoint (/mcp) for External Agents ─────────────────────
// Allows Antigravity, Codex, DSH, Claude Code, Happy, or OpenClaw to route all
// cross-agent dispatches visibly through the Command Room UI in real time.

const HUB_MCP_TOOLS = [
  {
    name: "office_list_rooms",
    description:
      "List all rooms in God's Workhorse Office (AgentHub Mesh) Command Room so an agent can pick or inspect an active workspace room.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "office_create_room",
    description:
      "Create a new visible task room in the Command Room UI (immediately broadcast to the desktop window via SSE).",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Room display name (e.g. 'v0.1.2 联调任务')" },
        cwd: { type: "string", description: "Optional workspace directory path" },
        members: {
          type: "array",
          items: { type: "string" },
          description: "Optional engine IDs (defaults to all 6 engines)",
        },
      },
      required: ["name"],
    },
  },
  {
    name: "office_dispatch",
    description:
      "Dispatch a strict @mention task visibly through the Command Room UI. Every prompt bubble, live mascot state, and agent reply streams to the desktop window in real time.",
    inputSchema: {
      type: "object",
      properties: {
        content: {
          type: "string",
          description:
            "Message containing @dsh/@大肥鱼, @codex, @claude/@cc/@克劳德, @agy/@反重力, @哈基米/@gemini, or @小缪/@muse",
        },
        from: {
          type: "string",
          description: "Sender identity shown in UI (e.g. 'agy', 'codex', 'dsh', 'claude', 'user')",
        },
        roomId: { type: "string", description: "Optional target room ID" },
        roomName: {
          type: "string",
          description: "Optional target room name (defaults to the first room if omitted)",
        },
        createRoom: {
          type: "boolean",
          description: "If true and roomName does not exist, create a new visible task room automatically",
        },
        cwd: { type: "string", description: "Optional cwd when auto-creating a room" },
        targetEngine: {
          type: "string",
          description: "Optional explicit engine ID if content does not contain @mention",
        },
        mode: {
          type: "string",
          enum: ["act", "plan", "chat"],
          description: "Dispatch execution mode: 'act' (default, execute/edit), 'plan' (read-only plan), or 'chat' (lightweight Q&A)",
        },
        waitSeconds: {
          type: "number",
          description: "Optional max seconds to wait inline before returning status='running' (defaults to 15s for remote gateway callers so cloud MCP timeouts never hang; background dispatch continues and can be polled via office_read_room).",
        },
      },
      required: ["content"],
    },
  },
  {
    name: "office_read_room",
    description: "Read recent messages from a Command Room by roomId or roomName.",
    inputSchema: {
      type: "object",
      properties: {
        roomId: { type: "string" },
        roomName: { type: "string" },
        limit: { type: "number", description: "Max recent messages (default 20)" },
      },
    },
  },
  {
    name: "office_desktop_status",
    description:
      "Read-only: report whether the Gemini / Muse desktop apps are reachable for UIA dispatch, plus the masked remote-gateway status (no secrets or tokens are ever returned).",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "office_pull_inbox",
    description:
      "Pull pending tasks from the Workhorse Office desktop inbox for a target desktop app (muse or gemini). By default tasks are claimed so a second pull will not return them again.",
    inputSchema: {
      type: "object",
      properties: {
        target: { type: "string", enum: ["muse", "gemini"], description: "Target desktop mailbox" },
        limit: { type: "number", description: "Max tasks to pull (default 5, clamped 1..20)" },
        claim: {
          type: "boolean",
          description: "If true (default), mark pulled tasks as claimed so they are not returned twice",
        },
      },
      required: ["target"],
      additionalProperties: false,
    },
  },
  {
    name: "office_complete_inbox",
    description:
      "Complete a claimed desktop-inbox task and write its JSON receipt (when the task carries a receiptPath) so the waiting desktop dispatch receives the result immediately.",
    inputSchema: {
      type: "object",
      properties: {
        taskId: { type: "string", description: "Inbox task id returned by office_pull_inbox" },
        status: { type: "string", enum: ["done", "error"], description: "Final status (default done)" },
        summary: { type: "string", description: "Result summary text" },
        filesChanged: {
          type: "array",
          items: { type: "string" },
          description: "Optional list of changed files",
        },
        nextSteps: {
          type: "array",
          items: { type: "string" },
          description: "Optional list of recommended next steps",
        },
      },
      required: ["taskId", "summary"],
      additionalProperties: false,
    },
  },
];

// 脱敏版网关状态：只保留布尔/计数/掩码字段，绝不回传明文 secret/token/PIN。
function sanitizeGatewayStatusForTool(status) {
  if (!status || typeof status !== "object") return null;
  return {
    running: Boolean(status.running),
    host: status.host || null,
    port: status.port ?? null,
    hubPort: status.hubPort ?? null,
    mcpEndpoint: status.mcpEndpoint || null,
    officeToolsCount: Number(status.officeToolsCount) || 0,
    adminTokenMasked: status.adminTokenMasked || null,
    adminTokenLength: Number(status.adminTokenLength) || 0,
    clients: Array.isArray(status.clients)
      ? status.clients.map((c) => ({
          id: c.id,
          label: c.label,
          secretMasked: c.secretMasked || null,
          bearerTokenMasked: c.bearerTokenMasked || null,
          allowedRoots: Array.isArray(c.allowedRoots) ? c.allowedRoots : [],
          enabledToolGroups: Array.isArray(c.enabledToolGroups) ? c.enabledToolGroups : ["*"],
          allowOfficeTools: c.allowOfficeTools !== false,
        }))
      : [],
    oauth: status.oauth
      ? {
          issuer: status.oauth.issuer || null,
          pin: status.oauth.pin || null,
          counts: status.oauth.counts || null,
          clientsCount: Array.isArray(status.oauth.clients) ? status.oauth.clients.length : 0,
        }
      : null,
  };
}

/**
 * Shared Office MCP tool handler used by BOTH `POST /mcp` (loopback Hub) and
 * the embedded remote gateway (47881). `ctx` carries:
 *   { clientId, source, traceId, hopCount, visitedEngines }
 * Returns a normalized MCP tool result: { content: [{ type: "text", text }], isError? }
 */
async function handleOfficeMcpToolCall(toolName, args = {}, ctx = {}) {
  const toolArgs = args && typeof args === "object" ? args : {};
  const safeCtx = ctx && typeof ctx === "object" ? ctx : {};
  const clientId = typeof safeCtx.clientId === "string" && safeCtx.clientId ? safeCtx.clientId : "loopback";
  const sourceTag = typeof safeCtx.source === "string" && safeCtx.source ? safeCtx.source : "mcp";

  if (toolName === "office_list_rooms") {
    const rooms = roomStore.list();
    return { content: [{ type: "text", text: JSON.stringify(rooms, null, 2) }] };
  }

  if (toolName === "office_create_room") {
    const room = roomStore.create({
      name: toolArgs.name,
      cwd: toolArgs.cwd,
      members: toolArgs.members,
    });
    eventHub.broadcastEvent("room_list", {
      type: "room_list",
      action: "created",
      room,
      roomId: room.id,
      source: sourceTag,
      timestamp: new Date().toISOString(),
    });
    return { content: [{ type: "text", text: JSON.stringify(room, null, 2) }] };
  }

  if (toolName === "office_read_room") {
    const room = resolveRoomForMcp(toolArgs);
    const limit = Math.max(1, Math.min(100, Number(toolArgs.limit) || 20));
    const messages = roomStore.messages(room.id).slice(-limit);
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({ roomId: room.id, roomName: room.name, messages }, null, 2),
        },
      ],
    };
  }

  if (toolName === "office_desktop_status") {
    const desktop = await getDesktopBridgeStatus().catch((err) => ({
      ok: false,
      error: err?.message || String(err),
    }));
    const gateway = sanitizeGatewayStatusForTool(remoteGateway?.getStatus?.() || null);
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(
            { ok: true, desktop, gateway, generatedAt: new Date().toISOString() },
            null,
            2
          ),
        },
      ],
    };
  }

  if (toolName === "office_pull_inbox") {
    const target = String(toolArgs.target || "").trim().toLowerCase();
    if (target !== "muse" && target !== "gemini") {
      throw new HttpError(400, 'office_pull_inbox 的 target 必须是 "muse" 或 "gemini"');
    }
    const items = await desktopInbox.pull({
      target,
      limit: toolArgs.limit,
      claim: toolArgs.claim !== false,
    });
    const payload = { ok: true, target, count: items.length, items };
    return {
      content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
      structuredContent: payload,
    };
  }

  if (toolName === "office_complete_inbox") {
    const taskId = typeof toolArgs.taskId === "string" ? toolArgs.taskId.trim() : "";
    if (!taskId) throw new HttpError(400, "office_complete_inbox 缺少 taskId");
    const summary =
      typeof toolArgs.summary === "string" ? toolArgs.summary : String(toolArgs.summary ?? "");
    const status = toolArgs.status === "error" ? "error" : "done";
    const result = await desktopInbox.complete({
      taskId,
      status,
      summary,
      filesChanged: Array.isArray(toolArgs.filesChanged) ? toolArgs.filesChanged : [],
      nextSteps: Array.isArray(toolArgs.nextSteps) ? toolArgs.nextSteps : [],
    });
    return {
      content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      structuredContent: result,
    };
  }

  if (toolName === "office_dispatch") {
    const room = resolveRoomForMcp(toolArgs);
    const from = typeof toolArgs.from === "string" && toolArgs.from.trim()
      ? toolArgs.from.trim()
      : `mcp:${clientId}`;
    const visited = Array.isArray(safeCtx.visitedEngines) && safeCtx.visitedEngines.length
      ? safeCtx.visitedEngines
      : clientId !== "loopback"
        ? [clientId]
        : [];
    const hasExplicitWait = Number.isFinite(Number(toolArgs.waitSeconds)) && Number(toolArgs.waitSeconds) >= 0;
    const isRemoteGatewayCall = sourceTag === "remote-gateway" || clientId !== "loopback";
    const waitMs = hasExplicitWait
      ? Math.min(180_000, Math.round(Number(toolArgs.waitSeconds) * 1000))
      : isRemoteGatewayCall
        ? 15_000
        : 0;

    const dispatchPromise = dispatchRoomMessage({
      room,
      content: toolArgs.content,
      targetEngine: toolArgs.targetEngine || null,
      sender: from,
      mode: toolArgs.mode || "act",
      traceId: toolArgs.traceId || safeCtx.traceId || null,
      hopCount: toolArgs.hopCount ?? safeCtx.hopCount ?? 0,
      visitedEngines: Array.isArray(toolArgs.visitedEngines) ? toolArgs.visitedEngines : visited,
    });

    // Attach safety catch so background execution never causes unhandledRejection if we return early.
    dispatchPromise.catch((err) => {
      console.warn("[hub] async office_dispatch error:", err?.message || err);
    });

    let result;
    if (waitMs > 0) {
      const RACE_TIMEOUT = Symbol("dispatch-timeout");
      let waitTimer;
      const timeoutPromise = new Promise((resolve) => {
        waitTimer = setTimeout(() => resolve(RACE_TIMEOUT), waitMs);
        waitTimer.unref?.();
      });
      const raced = await Promise.race([dispatchPromise, timeoutPromise]);
      clearTimeout(waitTimer);
      if (raced === RACE_TIMEOUT) {
        const payload = {
          status: "running",
          roomId: room.id,
          roomName: room.name,
          message: "任务已在牛马办公室后台执行中，请等待 20-30 秒后调用 office_read_room 查看引擎真实回复。",
        };
        return {
          content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
          structuredContent: payload,
        };
      }
      result = raced;
    } else {
      result = await dispatchPromise;
    }
    const formatted = (result.replies || [])
      .map((r) => `[${r.engine || r.role}] (${r.status})\n${r.content || ""}${r.images?.length ? `\nImages: ${r.images.join(", ")}` : ""}`)
      .join("\n\n---\n\n");
    return {
      content: [
        {
          type: "text",
          text: formatted || JSON.stringify(result, null, 2),
        },
      ],
      structuredContent: {
        roomId: room.id,
        roomName: room.name,
        userMessageId: result.userMessage?.id,
        replies: result.replies,
        traceId: result.traceId,
        hopCount: result.hopCount,
        loopGuard: Boolean(result.loopGuard),
      },
    };
  }

  const err = new Error(`Unknown MCP tool: ${String(toolName)}`);
  err.code = -32601;
  throw err;
}

function resolveRoomForMcp({ roomId, roomName, createRoom = false, cwd, from }) {
  if (roomId) return roomStore.require(roomId);
  if (roomName) {
    const existing = roomStore.findByName(roomName);
    if (existing) return existing;
    if (createRoom) {
      const created = roomStore.create({ name: roomName, cwd });
      eventHub.broadcastEvent("room_list", {
        type: "room_list",
        action: "created",
        room: created,
        roomId: created.id,
        source: from || "mcp",
        timestamp: new Date().toISOString(),
      });
      return roomStore.require(created.id);
    }
    throw new HttpError(404, `找不到房间: ${roomName}`);
  }
  const list = roomStore.list();
  if (list.length > 0) return roomStore.require(list[0].id);
  const created = roomStore.create({ name: "主调度室", cwd });
  eventHub.broadcastEvent("room_list", {
    type: "room_list",
    action: "created",
    room: created,
    roomId: created.id,
    source: from || "mcp",
    timestamp: new Date().toISOString(),
  });
  return roomStore.require(created.id);
}

router.get("/mcp", async ({ res }) => {
  sendJson(res, 200, {
    name: "gods-workhorse-office-hub",
    version: "0.1.6",
    endpoint: `http://${HUB_HOST}:${HUB_PORT}/mcp`,
    tools: HUB_MCP_TOOLS.map((t) => t.name),
  });
});

router.post("/mcp", async ({ req, res }) => {
  const rpc = await readJsonBody(req, 4 * 1024 * 1024);
  const id = rpc?.id ?? null;
  const method = rpc?.method || "";
  const params = rpc?.params || {};

  const replyOk = (result) =>
    sendJson(res, 200, { jsonrpc: "2.0", id, result });
  const replyErr = (code, message) =>
    sendJson(res, 200, { jsonrpc: "2.0", id, error: { code, message } });

  if (method === "initialize") {
    replyOk({
      protocolVersion: "2025-03-26",
      capabilities: { tools: {} },
      serverInfo: { name: "gods-workhorse-office-hub", version: "0.1.6" },
    });
    return;
  }
  if (method === "notifications/initialized") {
    res.writeHead(202);
    res.end();
    return;
  }
  if (method === "ping") {
    replyOk({});
    return;
  }
  if (method === "tools/list") {
    replyOk({ tools: HUB_MCP_TOOLS });
    return;
  }
  if (method === "tools/call") {
    const toolName = params?.name;
    const args = params?.arguments || {};
    try {
      const traceId =
        (params?._meta && typeof params._meta === "object" && params._meta.traceId) ||
        params?.traceId ||
        args?.traceId ||
        randomUUID();
      const rawHop = params?._meta?.hopCount ?? params?.hopCount ?? args?.hopCount ?? 0;
      const hopCount = Number.isFinite(Number(rawHop)) ? Math.max(0, Math.trunc(Number(rawHop))) : 0;
      const visitedEngines = Array.isArray(args?.visitedEngines)
        ? args.visitedEngines.map(String)
        : [];
      const result = await handleOfficeMcpToolCall(toolName, args, {
        clientId: "loopback",
        source: "mcp",
        traceId,
        hopCount,
        visitedEngines,
      });
      replyOk(result);
    } catch (err) {
      if (err?.code === -32601) {
        replyErr(-32601, err.message);
        return;
      }
      replyOk({
        isError: true,
        content: [{ type: "text", text: err?.message || String(err) }],
      });
    }
    return;
  }

  replyErr(-32601, `Method not found: ${String(method)}`);
});

router.get("/api/theme", async ({ res }) => {
  sendJson(res, 200, { theme: eventHub.theme }, { "Access-Control-Allow-Origin": "*" });
});

router.post("/api/theme", async ({ req, res }) => {
  const body = await readJsonBody(req, 8 * 1024);
  const theme = body?.theme === "dark" ? "dark" : "light";
  eventHub.setTheme(theme);
  fetch("http://127.0.0.1:8086/theme", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ theme }),
  }).catch(() => {});
  sendJson(res, 200, { ok: true, theme }, { "Access-Control-Allow-Origin": "*" });
});

router.get("/api/plugins", async ({ res }) => {
  sendJson(res, 200, await pluginService.getCards());
});

router.get("/api/plugins/updates", async ({ res, url }) => {
  const force = url.searchParams.get("force") === "1";
  sendJson(res, 200, await pluginService.checkUpstreamPluginUpdates({ force }));
});

router.post("/api/plugins/:id/action", async ({ req, res, params }) => {
  const body = await readJsonBody(req, 64 * 1024);
  const action = typeof body.action === "string" ? body.action.trim() : "";
  if (!action) throw new HttpError(400, "缺少 action");
  const result = await pluginService.runAction(params.id, action);
  sendJson(res, 200, {
    ok: Boolean(result.ok),
    output: result.output || "",
    error: result.error || null,
  });
});

// ── Embedded Remote Gateway management API (loopback-only) ─────────────────

router.get("/api/gateway/status", async ({ res }) => {
  const desktop = await getDesktopBridgeStatus().catch(() => null);
  let tailscaleFunnel = { available: false, configured: false };
  try {
    tailscaleFunnel = {
      available: Boolean(process.env.TAILSCALE_FUNNEL_URL || process.env.OFFICE_FUNNEL_URL),
      configured: Boolean(process.env.TAILSCALE_FUNNEL_URL || process.env.OFFICE_FUNNEL_URL),
      url: process.env.TAILSCALE_FUNNEL_URL || process.env.OFFICE_FUNNEL_URL || null,
      note: "Tailscale Funnel is managed outside the Hub; this Hub never exposes plaintext secrets.",
    };
  } catch {
    tailscaleFunnel = { available: false, configured: false };
  }
  sendJson(res, 200, {
    ok: true,
    gateway: remoteGateway?.getStatus?.() || null,
    toolEngine: managedToolEngine?.getStatus?.() || null,
    desktop,
    tailscaleFunnel,
    timestamp: new Date().toISOString(),
  });
});

router.post("/api/gateway/pin", async ({ res }) => {
  if (!remoteGateway || typeof remoteGateway.issueOAuthPin !== "function") {
    throw new HttpError(503, "远程网关未启用");
  }
  const pin = remoteGateway.issueOAuthPin();
  sendJson(res, 200, { ok: true, pin, note: "一次性 PIN，仅在本机回环（127.0.0.1:47880）可获取。" });
});

router.post("/api/gateway/config", async ({ req, res }) => {
  if (!remoteGateway || typeof remoteGateway.updateConfig !== "function") {
    throw new HttpError(503, "远程网关未启用");
  }
  const body = await readJsonBody(req, 64 * 1024);
  const patch = body && typeof body === "object" ? body : {};
  const clients = patch.clients && typeof patch.clients === "object" ? patch.clients : {};
  const safePatch = { clients: {} };
  for (const [clientId, updates] of Object.entries(clients)) {
    if (!updates || typeof updates !== "object") continue;
    const item = {};
    if (Array.isArray(updates.enabledToolGroups)) {
      item.enabledToolGroups = updates.enabledToolGroups.map((g) => String(g)).filter(Boolean);
    }
    if (Array.isArray(updates.allowedRoots)) {
      item.allowedRoots = updates.allowedRoots.map((p) => String(p)).filter(Boolean);
    }
    if (typeof updates.allowOfficeTools === "boolean") {
      item.allowOfficeTools = updates.allowOfficeTools;
    }
    if (Object.keys(item).length > 0) safePatch.clients[clientId] = item;
  }
  const result = remoteGateway.updateConfig(safePatch);
  sendJson(res, 200, result);
});

router.post("/api/desktop/relaunch-gemini-uia", async ({ res }) => {
  const result = await relaunchGeminiWithAccessibility();
  sendJson(res, result?.ok ? 200 : 409, { ok: Boolean(result?.ok), result });
});

router.post("/api/desktop/wake", async ({ req, res }) => {
  const body = await readJsonBody(req, 16 * 1024);
  const rawTarget = String(body?.target || "all").trim().toLowerCase();
  const autoLaunch = body?.autoLaunch !== false;
  const targets =
    rawTarget === "all"
      ? ["gemini", "muse"]
      : rawTarget === "gemini" || rawTarget === "muse"
        ? [rawTarget]
        : null;
  if (!targets) throw new HttpError(400, "target 必须是 gemini、muse 或 all");
  const results = {};
  for (const t of targets) {
    results[t] = await ensureDesktopAppReady({ target: t, autoLaunch });
  }
  const ok = targets.every((t) => results[t]?.ok);
  sendJson(res, ok ? 200 : 207, { ok, results });
});

// 只读：牛马工作室桌面端收件箱队列（?target=muse&status=pending&limit=20）。
router.get("/api/desktop/inbox", async ({ res, url }) => {
  const rawTarget = (url.searchParams.get("target") || "").trim().toLowerCase();
  const rawStatus = (url.searchParams.get("status") || "").trim().toLowerCase();
  if (rawTarget && rawTarget !== "muse" && rawTarget !== "gemini") {
    throw new HttpError(400, 'target 必须是 "muse" 或 "gemini"');
  }
  const rawLimit = Number.parseInt(url.searchParams.get("limit") || "", 10);
  const limit = Number.isFinite(rawLimit)
    ? Math.min(100, Math.max(1, rawLimit))
    : 20;
  const items = desktopInbox.list({
    target: rawTarget || null,
    status: rawStatus || null,
    limit,
  });
  sendJson(res, 200, { ok: true, target: rawTarget || null, status: rawStatus || null, count: items.length, items });
});

router.get("/api/happy/config", async ({ res }) => {
  sendJson(res, 200, readHappyConfig());
});

router.post("/api/happy/config", async ({ req, res }) => {
  const body = await readJsonBody(req);
  sendJson(res, 200, updateHappyConfig(body));
});

router.get("/api/media", async ({ req, res, url }) => {
  const requested = url.searchParams.get("path");
  if (!requested) throw new HttpError(400, "缺少 path 参数");
  const ext = path.extname(requested).toLowerCase();
  if (!MEDIA_EXTENSIONS.has(ext)) {
    throw new HttpError(400, "仅允许预览 png/jpg/jpeg/webp/gif/mp4 媒体文件");
  }

  const roots = [PICTURES_DIR, ...MEDIA_DIRS];
  const candidates = path.isAbsolute(requested)
    ? [path.resolve(requested)]
    : [
        path.resolve(PICTURES_DIR, requested),
        path.resolve(REPO_ROOT, requested),
        ...MEDIA_DIRS.map((dir) => path.resolve(dir, requested)),
      ];

  let target = null;
  for (const candidate of candidates) {
    try {
      if (!fs.statSync(candidate).isFile()) continue;
    } catch {
      continue;
    }
    if (realPathInside(candidate, roots)) {
      target = candidate;
      break;
    }
  }

  if (!target) {
    throw new HttpError(404, "媒体文件不存在，或不在允许的 pictures/媒体目录内");
  }

  serveFile(req, res, target, {
    "Cache-Control": "private, max-age=60",
    "Content-Disposition": "inline",
    "Cross-Origin-Resource-Policy": "same-origin",
  });
});

// ── Server ──────────────────────────────────────────────────────────────────

// ── Embedded Remote Gateway + Managed Local Tool Engine ─────────────────────
// Replaces the old `scripts/office-public-proxy.mjs` child process. Both run
// in-process and are started asynchronously (never block Hub startup).
let managedToolEngine = null;
let remoteGateway = null;
try {
  if (REMOTE_GATEWAY_ENABLED) {
    managedToolEngine = createManagedToolEngine({ repoRoot: REPO_ROOT });
    remoteGateway = createRemoteGateway({
      port: GATEWAY_PORT,
      host: "127.0.0.1",
      hubPort: HUB_PORT,
      officeTools: HUB_MCP_TOOLS,
      officeToolHandler: (name, args, ctx) => handleOfficeMcpToolCall(name, args, ctx || {}),
      toolEngine: managedToolEngine,
    });
  }
} catch (err) {
  console.warn("[hub] remote gateway init failed:", err?.message || err);
  managedToolEngine = null;
  remoteGateway = null;
}

function isLoopbackHost(hostHeader) {
  if (!hostHeader) return true;
  const normalized = String(hostHeader).trim().toLowerCase();
  return (
    /^127\.0\.0\.1(:\d+)?$/.test(normalized) ||
    /^localhost(:\d+)?$/.test(normalized) ||
    /^\[::1\](:\d+)?$/.test(normalized)
  );
}

function serveUiOrAssets(req, res, pathname) {
  if (pathname === "/favicon.ico") {
    const icon = path.join(ASSETS_DIR, "icon.ico");
    if (fs.existsSync(icon)) {
      serveFile(req, res, icon);
      return;
    }
  }

  if (pathname === "/assets" || pathname.startsWith("/assets/")) {
    const assetPath = pathname.replace(/^\/assets\/?/, "");
    if (!assetPath) {
      sendError(res, 404, "未指定资源");
      return;
    }
    serveStatic(req, res, { root: ASSETS_DIR, urlPath: assetPath });
    return;
  }

  if (!fs.existsSync(path.join(UI_DIR, "index.html"))) {
    sendError(res, 503, "UI 尚未构建：缺少 ui/index.html");
    return;
  }
  serveStatic(req, res, { root: UI_DIR, urlPath: pathname });
}

const server = http.createServer(async (req, res) => {
  try {
    if (!isLoopbackHost(req.headers.host)) {
      sendError(res, 403, "Forbidden: non-loopback Host header");
      return;
    }

    const url = new URL(req.url || "/", `http://${HUB_HOST}:${HUB_PORT}`);
    const pathname = url.pathname;

    if (pathname === "/api/events") {
      if (req.method !== "GET") {
        sendJson(res, 405, { ok: false, error: "Method not allowed" }, { Allow: "GET" });
        return;
      }
      eventHub.attach(req, res);
      return;
    }

    const match = router.match(req.method, pathname);
    if (match?.handler) {
      await match.handler({ req, res, params: match.params, url });
      return;
    }
    if (match?.methodNotAllowed) {
      sendJson(res, 405, { ok: false, error: "Method not allowed" });
      return;
    }

    if (pathname.startsWith("/api/")) {
      sendJson(res, 404, { ok: false, error: "API not found" });
      return;
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
      sendJson(res, 405, { ok: false, error: "Method not allowed" });
      return;
    }
    serveUiOrAssets(req, res, pathname);
  } catch (err) {
    const status = Number.isInteger(err?.statusCode) ? err.statusCode : 500;
    if (status >= 500) {
      console.error("[hub] request failed:", err?.stack || err);
    }
    if (!res.writableEnded) {
      sendError(res, status, err?.message || "服务器内部错误");
    }
  }
});

server.requestTimeout = 0;
server.headersTimeout = 60_000;

server.on("error", (err) => {
  console.error(`[hub] HTTP server error on ${HUB_HOST}:${HUB_PORT}:`, err?.stack || err);
  if (err?.code === "EADDRINUSE") process.exit(1);
});

server.listen(HUB_PORT, HUB_HOST, () => {
  console.log(`[hub] AgentHub Mesh hub listening on http://${HUB_HOST}:${HUB_PORT}`);
  console.log(`[hub] UI: ${UI_DIR}`);
  console.log(`[hub] SSE: http://${HUB_HOST}:${HUB_PORT}/api/events`);
  void pluginService.getCospanStatus();
  void monitorLiveState();
  cospanWatcher.start();
  museWatcher.start();
  transcriptWatcher.start();
  happySync.start().catch(() => {});
  // Non-blocking startup of the embedded remote gateway + managed tool engine.
  managedToolEngine?.start?.().catch((err) => {
    console.warn("[hub] managed tool engine start failed:", err?.message || err);
  });
  remoteGateway?.start?.().catch((err) => {
    console.warn("[hub] remote gateway start failed:", err?.message || err);
  });
});

const monitorTimer = setInterval(() => {
  void monitorLiveState();
}, 5000);
monitorTimer.unref?.();

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[hub] Received ${signal}, shutting down...`);
  clearInterval(monitorTimer);
  cospanWatcher.stop();
  museWatcher.stop();
  transcriptWatcher.stop();
  happySync.stop();
  try { void remoteGateway?.stop?.(); } catch {}
  try { void managedToolEngine?.stop?.(); } catch {}
  eventHub.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
