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
import path from "node:path";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { EventHub } from "./lib/events.mjs";
import { RoomStore, cleanContent } from "./lib/rooms.mjs";
import { inspectRoomGitStatus, getRoomFileDiff, commitRoomChanges } from "./lib/git-diff.mjs";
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
  createRoomWorktree,
  inspectRoomWorktree,
  mergeRoomWorktree,
  removeRoomWorktree,
} from "./lib/worktree.mjs";
import { createApprovalCenter } from "./lib/approval-center.mjs";
import { createRearviewLedger } from "./lib/rearview.mjs";
import { createBoardStore, buildBoardDispatchPrompt, SQUAD_PRESETS } from "./lib/boards.mjs";
import {
  readToolEngineRoots,
  ensureAllowedRoot,
  removeAllowedRoot,
  isPathCoveredByRoots,
} from "./lib/tool-engine-roots.mjs";
import {
  getDesktopBridgeStatus,
  ensureDesktopAppReady,
  dispatchToDesktopAgent,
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
const DESKTOP_TIMEOUT_MS = parsePositiveInt(process.env.AGENTHUB_DESKTOP_TIMEOUT_MS, 600_000);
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

// v0.2 P2B 统一审批中心 + 定时自动化调度（持久化到 hub/data/approvals.json）。
const approvalCenter = createApprovalCenter({
  filePath: process.env.AGENTHUB_APPROVALS_FILE || path.join(DATA_DIR, "approvals.json"),
});

// 自动记账 · 零隐私足迹倒后镜账本（只落闭集 waypoint / 分钟级 UTC 时间 / ✓?!/ 随机链 id，
// 绝不含 prompt、路径或错误原文）+ 4 列自动化看板存储。
const rearview = createRearviewLedger({
  filePath: process.env.AGENTHUB_REARVIEW_FILE || path.join(DATA_DIR, "rearview.jsonl"),
});
const boardStore = createBoardStore({
  filePath: process.env.AGENTHUB_BOARDS_FILE || path.join(DATA_DIR, "boards.json"),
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
const busyRoomCounts = new Map();
const healthCache = { at: 0, value: null, pending: null };

function getBusyRoomIds() {
  return [...busyRoomCounts.entries()]
    .filter(([, count]) => count > 0)
    .map(([id]) => id);
}

function broadcastBusyRooms() {
  eventHub.broadcastEvent("room_busy", {
    type: "room_busy",
    busyRoomIds: getBusyRoomIds(),
    timestamp: new Date().toISOString(),
  });
}

function runRoomMaintenanceAndBroadcast(options = {}) {
  const result = roomStore.runMaintenance({
    ...options,
    activeRoomIds: options.activeRoomIds || getBusyRoomIds(),
  });
  if (!result.dryRun && (result.archived.length > 0 || result.purged.length > 0)) {
    eventHub.broadcastEvent("room_list", {
      type: "room_list",
      action: "maintenance",
      archivedCount: result.archivedCount,
      activeCount: result.activeCount,
      archivedIds: result.archived.map((r) => r.id),
      purgedIds: result.purged.map((r) => r.id),
      timestamp: new Date().toISOString(),
    });
  }
  return result;
}

// 广播统一审批中心快照（SSE `approval_center`）。
function broadcastApprovals() {
  eventHub.broadcastEvent("approval_center", {
    type: "approval_center",
    ...approvalCenter.getSnapshot({ desktopInbox, health: healthCache.value }),
    timestamp: new Date().toISOString(),
  });
}

function broadcastRoomList(action, room) {
  eventHub.broadcastEvent("room_list", {
    type: "room_list",
    action,
    room,
    roomId: room.id,
    timestamp: new Date().toISOString(),
  });
}

// ── 看板广播 + 倒后镜零隐私记账辅助（只写闭集 waypoint，绝不写 prompt / 路径 / 错误原文） ──

/** 广播看板变更（SSE `board_update`）。 */
function broadcastBoardUpdate(action, boardId = null, card = null) {
  eventHub.broadcastEvent("board_update", {
    type: "board_update",
    action,
    boardId,
    card,
    timestamp: new Date().toISOString(),
  });
}

/** 看板卡片 → 房间派单结算钩子，并推送更新后的卡片（如命中）。 */
function recordBoardDispatchSettled(roomId, { ok = false, needsApproval = false, error = null } = {}) {
  let updatedCard = null;
  try {
    updatedCard = boardStore.onRoomDispatchSettled(roomId, {
      ok,
      needsApproval,
      error: error == null ? null : String(error).slice(0, 2000),
    });
  } catch (err) {
    console.warn("[hub] board settle hook failed:", err?.message || err);
  }
  if (updatedCard) broadcastBoardUpdate("card_settled", null, updatedCard);
}

function recordBoardDispatchStarted(roomId) {
  let updatedCard = null;
  try {
    updatedCard = boardStore.onRoomDispatchStarted(roomId);
  } catch (err) {
    console.warn("[hub] board start hook failed:", err?.message || err);
  }
  if (updatedCard) broadcastBoardUpdate("card_started", null, updatedCard);
}

/** 看板目标引擎 → 唯一 @mention 前缀（与 hub 路由表一致）。 */
function boardEngineMentionPrefix(engine) {
  switch (String(engine || "").trim().toLowerCase()) {
    case "codex":
      return "@codex";
    case "claude":
      return "@claude";
    case "dsh":
      return "@dsh";
    case "gemini_web":
      return "@哈基米";
    case "agy":
      return "@反重力";
    case "muse-ops":
      return "@小缪";
    default:
      return "";
  }
}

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
  // Wave 2I-C 契约：手机端远程审批 / 收件箱动作 / 自动化执行。
  approvalCenter,
  onApprovalDecideCommand: async ({ approvalId, id, decision, note = "", actor = "mobile" }) => {
    const approval = approvalCenter.decideApproval(approvalId || id, { decision, note, actor });
    broadcastApprovals();
    return { ok: true, approval };
  },
  onInboxActionCommand: async ({ taskId, action = "complete", note = "" } = {}) => {
    const id = String(taskId || "").trim();
    if (!id) throw new Error("缺少 taskId");
    const normalized = String(action || "").trim().toLowerCase();
    if (normalized === "complete" || normalized === "skip") {
      const result = await desktopInbox.complete({
        taskId: id,
        status: normalized === "complete" ? "done" : "error",
        summary: note || (normalized === "complete" ? "手机端已标记完成" : "手机端跳过"),
      });
      broadcastApprovals();
      return result;
    }
    if (normalized === "retry" || normalized === "redispatch") {
      const rows = desktopInbox.list({ limit: 100 }) || [];
      const task = rows.find((item) => item && item.taskId === id);
      if (!task) throw new Error(`收件箱任务不存在: ${id}`);
      const target = pickPickupTarget(task.prompt);
      const room = findRoomForAutomation(task.roomId) || roomStore.list()[0] || null;
      if (!target || !room || room.archived) {
        throw new Error(!target ? "无法识别目标任务引擎" : "找不到可用房间");
      }
      dispatchRoomMessage({ room, content: task.prompt || "", targetEngine: target, sender: "inbox-retry" }).catch(
        (err) => console.warn("[hub] mobile inbox retry failed:", err?.message || err)
      );
      broadcastApprovals();
      return { ok: true, dispatched: true, taskId: id, roomId: room.id, target };
    }
    throw new Error(`未知收件箱动作: ${String(action)}`);
  },
  onRunAutomationCommand: async ({ automationId, id } = {}) => {
    return runAutomationById(automationId || id);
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
      "请直接在当前能力范围内独立完成本单；仅在任务书明确授权跨引擎接力时才允许调用 office_dispatch（带上同一 traceId 且勿回派已访问引擎，避免死循环）。]";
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
    rearview.recordQuick(["dispatch", "quota_guard"], "!");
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
    rearview.recordQuick(["dispatch", "quota_guard"], "!");
    const msg = `周额度已达 95% 熔断保护：${reason} 已阻止本次 @小缪（${channelLabel}）派单。`;
    try {
      approvalCenter.createApproval({
        kind: "quota_alert",
        title: "Muse 95% 周免费额度熔断保护",
        summary: msg,
        engine: "muse-ops",
        severity: "critical",
        source: "muse-quota-guard",
        dedupeKey: "muse-quota-fuse",
      });
      broadcastApprovals();
    } catch (approvalErr) {
      console.warn("[hub] muse quota approval failed:", approvalErr?.message || approvalErr);
    }
    return {
      text: msg,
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
  if (!res.error && res.status === "error" && res.summary) parts.push(String(res.summary).slice(0, 300));
  if (parts.length === 0) parts.push(String(res.status || "未知错误"));
  return [...new Set(parts)].join("；");
}

let lastToolEngineRootAddedAt = 0;

function syncToolEngineWorkspaceRoot(cwd, { allowAdd = true } = {}) {
  const raw = String(cwd || "").trim();
  if (!raw || !allowAdd) return { ok: false, skipped: true };
  try {
    const res = ensureAllowedRoot(raw);
    if (res?.ok && res.added) {
      lastToolEngineRootAddedAt = Date.now();
    }
    return res;
  } catch (err) {
    console.warn("[hub] syncToolEngineWorkspaceRoot failed:", err?.message || err);
    return { ok: false, error: err?.message || String(err) };
  }
}

async function waitToolEngineConfigHotReloadIfNeeded() {
  if (!lastToolEngineRootAddedAt) return;
  const elapsed = Date.now() - lastToolEngineRootAddedAt;
  if (elapsed >= 0 && elapsed < 2200) {
    await new Promise((resolve) => setTimeout(resolve, 2200 - elapsed));
  }
}

// Gemini Desktop (UIA bridge). Only degrades to gemini_web (8086) when the
// desktop app is unreachable / failed before injection — never on post-inject timeout.
async function runGeminiDesktop(prompt, cwd, trace) {
  await waitToolEngineConfigHotReloadIfNeeded();
  let res;
  try {
    res = await dispatchToDesktopAgent({
      target: "gemini",
      prompt,
      workspace: cwd,
      timeoutMs: DESKTOP_TIMEOUT_MS,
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
  if (res?.timedOut || res?.injected) {
    return {
      text: `GEMINI 桌面端等待回执超时（任务已注入桌面端，未自动降级网页端；请检查桌面端进度或回执文件：${res.receiptPath || ""}）`,
      images: [],
      isError: true,
      blocked: false,
    };
  }
  if (res && !res.timedOut && !res.injected && (res.running === false || res.fallbackSuggested)) {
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

  await waitToolEngineConfigHotReloadIfNeeded();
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
      timeoutMs: DESKTOP_TIMEOUT_MS,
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

/** 开一条房间派单倒后镜链（只记闭集 waypoint，绝不落 prompt / cwd / 错误原文）。 */
function openDispatchChainForRoom(roomId) {
  return rearview.startChain("dispatch", { roomId: roomId || null });
}

/** 按引擎与「实际通道」映射闭集站点（cospan / desktop_bridge / inbox）。 */
function dispatchChannelWaypoint(engine, channel) {
  if (engine === "gemini_web") {
    return channel === "web" ? "inbox" : "desktop_bridge";
  }
  if (engine === "muse-ops") {
    return channel === "multi-employee" ? "cospan" : "desktop_bridge";
  }
  return "cospan";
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
  sendJson(res, 200, { ...eventHub.snapshot(), busyRoomIds: getBusyRoomIds() });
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

router.get("/api/rooms", async ({ res, url }) => {
  const includeArchived =
    url.searchParams.get("includeArchived") === "1" ||
    url.searchParams.get("status") === "all";
  const onlyArchived =
    url.searchParams.get("onlyArchived") === "1" ||
    url.searchParams.get("status") === "archived";
  sendJson(res, 200, roomStore.list({ includeArchived, onlyArchived }));
});

router.post("/api/rooms", async ({ req, res }) => {
  const body = await readJsonBody(req);
  let room;
  if (body?.useWorktree === true) {
    const wt = await createRoomWorktree({
      sourceCwd: body.cwd || REPO_ROOT,
      roomName: body.name,
      branchName: body.branchName || null,
      baseBranch: body.baseBranch || null,
    });
    if (!wt?.ok || !wt.worktree) {
      rearview.recordQuick(["worktree"], "!");
      sendJson(res, 400, {
        ok: false,
        code: wt?.code || "WORKTREE_CREATE_FAILED",
        error: wt?.error || "创建 worktree 失败",
      });
      return;
    }
    try {
      room = roomStore.create({
        name: body.name,
        cwd: wt.worktree.worktreePath,
        members: body.members,
        pinned: Boolean(body.pinned),
        worktree: wt.worktree,
      });
      rearview.recordQuick(["worktree"], "✓", { roomId: room.id });
    } catch (err) {
      // 房间创建失败：立刻回滚刚建的 worktree 与分支，避免留下孤儿目录。
      rearview.recordQuick(["worktree"], "!");
      try {
        await removeRoomWorktree(wt.worktree, { deleteBranch: true, force: true });
      } catch (cleanupErr) {
        console.warn("[hub] worktree rollback failed:", cleanupErr?.message || cleanupErr);
      }
      throw err;
    }
  } else {
    room = roomStore.create({
      name: body.name,
      cwd: body.cwd,
      members: body.members,
      pinned: Boolean(body.pinned),
    });
  }
  syncToolEngineWorkspaceRoot(room.cwd);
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

// Static /api/rooms/* routes MUST stay before parameterized /api/rooms/:id routes.
router.get("/api/rooms/policy", async ({ res }) => {
  sendJson(res, 200, {
    ok: true,
    policy: roomStore.getPolicy(),
    stats: roomStore.getStats(),
  });
});

router.patch("/api/rooms/policy", async ({ req, res }) => {
  const body = await readJsonBody(req);
  const policy = roomStore.updatePolicy(body);
  let maintenance = null;
  if (body?.runNow === true) {
    maintenance = runRoomMaintenanceAndBroadcast({ dryRun: false });
  }
  sendJson(res, 200, {
    ok: true,
    policy,
    maintenance,
    stats: roomStore.getStats(),
  });
});

router.post("/api/rooms/maintenance", async ({ req, res }) => {
  const body = await readJsonBody(req);
  const result = runRoomMaintenanceAndBroadcast({
    dryRun: Boolean(body?.dryRun),
    olderThanDays: body?.olderThanDays ?? null,
    olderThanHours: body?.olderThanHours ?? null,
    maxActive: body?.maxActive ?? null,
    purgeArchivedDays: body?.purgeArchivedDays ?? null,
  });
  sendJson(res, 200, { ok: true, ...result });
});

router.post("/api/rooms/bulk-archive", async ({ req, res }) => {
  const body = await readJsonBody(req);
  const result = roomStore.bulkArchive(body?.ids, {
    reason: typeof body?.reason === "string" ? body.reason : "bulk-cleanup",
    exportSnapshot:
      typeof body?.exportSnapshot === "boolean"
        ? body.exportSnapshot
        : roomStore.getPolicy().autoExportOnArchive,
  });
  if (result.archived.length > 0) {
    eventHub.broadcastEvent("room_list", {
      type: "room_list",
      action: "archived",
      archivedIds: result.archived.map((r) => r.id),
      activeCount: result.activeCount,
      archivedCount: result.archivedCount,
      timestamp: new Date().toISOString(),
    });
  }
  sendJson(res, 200, { ok: true, ...result });
});

router.post("/api/rooms/purge-archived", async ({ req, res }) => {
  const body = await readJsonBody(req);
  const result = roomStore.purgeArchived({
    ids: Array.isArray(body?.ids) ? body.ids : null,
    exportBeforeDelete:
      typeof body?.exportBeforeDelete === "boolean"
        ? body.exportBeforeDelete
        : roomStore.getPolicy().autoExportOnArchive,
  });
  if (result.deleted.length > 0) {
    eventHub.broadcastEvent("room_list", {
      type: "room_list",
      action: "removed",
      purgedIds: result.deleted.map((r) => r.id),
      activeCount: result.activeCount,
      archivedCount: result.archivedCount,
      timestamp: new Date().toISOString(),
    });
  }
  sendJson(res, 200, { ok: true, ...result });
});

router.post("/api/rooms/:id/archive", async ({ req, res, params }) => {
  const body = await readJsonBody(req).catch(() => ({}));
  const room = roomStore.archive(params.id, {
    reason: typeof body?.reason === "string" ? body.reason : "manual",
    exportSnapshot:
      typeof body?.exportSnapshot === "boolean"
        ? body.exportSnapshot
        : roomStore.getPolicy().autoExportOnArchive,
  });
  eventHub.broadcastEvent("room_list", {
    type: "room_list",
    action: "archived",
    room,
    roomId: room.id,
    timestamp: new Date().toISOString(),
  });
  sendJson(res, 200, { ok: true, room });
});

router.post("/api/rooms/:id/unarchive", async ({ res, params }) => {
  const room = roomStore.unarchive(params.id);
  eventHub.broadcastEvent("room_list", {
    type: "room_list",
    action: "unarchived",
    room,
    roomId: room.id,
    timestamp: new Date().toISOString(),
  });
  sendJson(res, 200, { ok: true, room });
});

router.post("/api/rooms/:id/export", async ({ res, params }) => {
  const exported = roomStore.exportRoomMarkdown(params.id, { writeFile: true });
  sendJson(res, 200, { ok: true, ...exported });
});

router.patch("/api/rooms/:id", async ({ req, res, params }) => {
  const body = await readJsonBody(req);
  const room = roomStore.update(params.id, body);
  if (body && typeof body.cwd === "string" && body.cwd.trim()) {
    syncToolEngineWorkspaceRoot(room.cwd);
  }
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

router.post("/api/rooms/:id/fork", async ({ req, res, params }) => {
  const body = await readJsonBody(req).catch(() => ({}));
  const room = roomStore.fork(params.id, body || {});
  eventHub.broadcastEvent("room_list", {
    type: "room_list",
    action: "created",
    room,
    roomId: room.id,
    source: "fork",
    timestamp: new Date().toISOString(),
  });
  sendJson(res, 201, room);
});

router.get("/api/rooms/:id/git/status", async ({ res, params }) => {
  const room = roomStore.require(params.id);
  const result = await inspectRoomGitStatus(room.cwd);
  sendJson(res, 200, result);
});

router.get("/api/rooms/:id/git/diff", async ({ res, params, url }) => {
  const room = roomStore.require(params.id);
  const filePath = url.searchParams.get("path") || "";
  const staged = url.searchParams.get("staged") === "1";
  const result = await getRoomFileDiff(room.cwd, filePath, { staged });
  sendJson(res, result?.ok ? 200 : 400, result);
});

router.post("/api/rooms/:id/git/commit", async ({ req, res, params }) => {
  const room = roomStore.require(params.id);
  const body = await readJsonBody(req).catch(() => ({}));
  const result = await commitRoomChanges(room.cwd, {
    message: body?.message,
    files: body?.files,
  });
  sendJson(res, result?.ok ? 200 : 400, result);
});

// ── 单房间 Worktree 路由（v0.2 P2A） ────────────────────────────────────────

router.get("/api/rooms/:id/worktree", async ({ res, params }) => {
  const room = roomStore.require(params.id);
  const worktree = room.worktree || null;
  if (!worktree) {
    sendJson(res, 200, {
      ok: true,
      hasWorktree: false,
      worktree: null,
      status: { exists: false, status: "none" },
    });
    return;
  }
  let status;
  try {
    status = await inspectRoomWorktree(worktree);
  } catch (err) {
    status = {
      ok: false,
      exists: false,
      status: "unknown",
      error: err?.message || String(err),
    };
  }
  sendJson(res, 200, { ok: true, hasWorktree: true, worktree, status });
});

router.post("/api/rooms/:id/worktree/merge-archive", async ({ req, res, params }) => {
  const room = roomStore.require(params.id);
  const body = await readJsonBody(req).catch(() => ({}));
  if (!room.worktree) {
    sendJson(res, 400, { ok: false, code: "NO_WORKTREE", error: "该房间没有关联的 worktree" });
    return;
  }
  let mergeRes;
  try {
    mergeRes = await mergeRoomWorktree(room.worktree, body || {});
  } catch (err) {
    rearview.recordQuick(["worktree"], "!", { roomId: room.id });
    sendJson(res, 400, {
      ok: false,
      code: err?.code || "MERGE_FAILED",
      error: err?.message || String(err),
    });
    return;
  }
  if (!mergeRes?.ok) {
    rearview.recordQuick(["worktree"], "!", { roomId: room.id });
    sendJson(res, 400, {
      ok: false,
      code: mergeRes?.code || "MERGE_FAILED",
      error: mergeRes?.error || "合并失败",
      ...(mergeRes?.dirtyCount !== undefined ? { dirtyCount: mergeRes.dirtyCount } : {}),
      ...(mergeRes?.conflictOutput ? { conflictOutput: mergeRes.conflictOutput } : {}),
    });
    return;
  }
  const mergedAt = new Date().toISOString();
  const mergedWorktree = {
    ...room.worktree,
    status: "merged",
    mergedAt,
    mergeCommit: mergeRes.mergeCommit || null,
  };
  // 主调度室不可归档：直接以「更新 + 合并元数据」一次性落盘，避免 update → archive 之间
  // 产生中间态（archive 抛错时元数据已被写成 archived=false 的过渡值）。
  const isProtectedDefault = roomStore.isDefaultRoom(room);
  let updated = roomStore.update(room.id, {
    cwd: room.worktree.repoRoot,
    worktree: mergedWorktree,
    ...(isProtectedDefault ? {} : { archived: true }),
  });
  let archived = false;
  if (isProtectedDefault) {
    archived = false;
  } else if (updated.archived === true) {
    // update({ archived: true }) 已走 archive({ reason: "manual" })；补写 worktree-merged 归档原因。
    try {
      roomStore.archive(room.id, { reason: "worktree-merged" });
      updated = roomStore.require(room.id);
    } catch (err) {
      console.warn("[hub] merge-archive: set archive reason failed:", err?.message || err);
    }
    archived = true;
  } else {
    try {
      roomStore.archive(room.id, { reason: "worktree-merged" });
      updated = roomStore.require(room.id);
      archived = true;
    } catch (err) {
      console.warn("[hub] merge-archive: room archive failed:", err?.message || err);
    }
  }
  broadcastRoomList("updated", updated);
  rearview.recordQuick(["worktree"], "✓", { roomId: room.id });
  sendJson(res, 200, { ok: true, room: updated, archived, result: mergeRes });
});

router.post("/api/rooms/:id/worktree/cleanup", async ({ req, res, params }) => {
  const room = roomStore.require(params.id);
  const body = await readJsonBody(req).catch(() => ({}));
  if (!room.worktree) {
    sendJson(res, 400, { ok: false, code: "NO_WORKTREE", error: "该房间没有关联的 worktree" });
    return;
  }
  let cleanupRes;
  try {
    cleanupRes = await removeRoomWorktree(room.worktree, {
      deleteBranch: Boolean(body?.deleteBranch),
      force: Boolean(body?.force),
    });
  } catch (err) {
    rearview.recordQuick(["worktree"], "!", { roomId: room.id });
    sendJson(res, 400, {
      ok: false,
      code: err?.code || "CLEANUP_FAILED",
      error: err?.message || String(err),
    });
    return;
  }
  if (!cleanupRes?.ok) {
    rearview.recordQuick(["worktree"], "!", { roomId: room.id });
    sendJson(res, 400, {
      ok: false,
      code: cleanupRes?.code || "CLEANUP_FAILED",
      error: cleanupRes?.error || "清理 worktree 失败",
    });
    return;
  }
  const updated = roomStore.update(room.id, {
    cwd: room.worktree.repoRoot,
    worktree: { ...room.worktree, status: "removed" },
  });
  broadcastRoomList("updated", updated);
  rearview.recordQuick(["worktree"], "✓", { roomId: room.id });
  sendJson(res, 200, { ok: true, room: updated, result: cleanupRes });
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

  // 派单链路：dispatch -> route（实际目标）-> <实际通道> -> finish(✓/?/!)，全程只写闭集 waypoint。
  const dispatchChain = openDispatchChainForRoom(room.id);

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

  // ── Rearview: route waypoint after resolving targets ────────────────────
  rearview.addWaypoint(dispatchChain, "route");

  for (const target of targets) {
    if (!room.members.includes(target)) {
      rearview.finishChain(dispatchChain, "!");
      throw new HttpError(400, `@${target} 不在房间成员中，请先把它加入房间`);
    }
  }

  const replyToId =
    typeof rawReplyToId === "string" && rawReplyToId.trim() ? rawReplyToId.trim() : null;
  let quotedMessage = null;
  if (replyToId) {
    quotedMessage = roomStore.findMessage(room.id, replyToId);
    if (!quotedMessage) {
      rearview.finishChain(dispatchChain, "!");
      throw new HttpError(400, "replyToId 对应的消息不存在");
    }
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
    rearview.recordQuick(["dispatch", "loop_guard"], "!", { roomId: room.id });
    rearview.finishChain(dispatchChain, "!");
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
    // 没有任何 @ 目标：本次派单未路由到引擎，链以「?」（未知）收口，不伪装成功。
    rearview.finishChain(dispatchChain, "?");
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
  // 看板状态机：房间派单开始 → 卡片 status=working（若有绑定看板卡片）。
  recordBoardDispatchStarted(room.id);
  busyRoomCounts.set(room.id, (busyRoomCounts.get(room.id) || 0) + 1);
  broadcastBusyRooms();
  let boardSettled = false;
  let dispatchFinalStatus = "?"; // ? = unknown (default), ! = fail, ✓ = ok (only if all succeeded)
  try {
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
        // 按实际通道记站点（cospan / desktop_bridge / inbox），只写闭集 waypoint。
        rearview.addWaypoint(dispatchChain, dispatchChannelWaypoint(target, entry.channel));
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

    // 看板状态机结算：成功 → 自动滑到 review / 待审批 → needsYou / 失败 → error。
    const blocked = replies.some((reply) => reply?.status === "blocked");
    const failed = replies.some((reply) => reply?.status === "error");
    boardSettled = true;
    recordBoardDispatchSettled(room.id, {
      ok: !failed && !blocked,
      needsApproval: false,
      error: failed ? "派发失败" : null,
    });
    dispatchFinalStatus = failed || blocked ? "!" : "✓";

    return { userMessage, replies, traceId, hopCount: nextTrace.hopCount };
  } finally {
    if (!boardSettled) {
      // 异常中断（例如房间写消息失败）：如实记 !，不伪装成成功。
      recordBoardDispatchSettled(room.id, { ok: false, error: "派发异常中断" });
      dispatchFinalStatus = "!";
    }
    // Finish the dispatch chain with appropriate status based on outcome.
    rearview.finishChain(dispatchChain, dispatchFinalStatus);
    const nextBusy = (busyRoomCounts.get(room.id) || 1) - 1;
    if (nextBusy <= 0) busyRoomCounts.delete(room.id);
    else busyRoomCounts.set(room.id, nextBusy);
    broadcastBusyRooms();
  }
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

// ── v0.2 P2B 统一审批 / 自动化调度辅助 ─────────────────────────────────────

function findRoomForAutomation(roomId) {
  const key = typeof roomId === "string" ? roomId.trim() : "";
  if (!key) return null;
  try {
    return roomStore.require(key);
  } catch {
    return null;
  }
}

function pickPickupTarget(prompt) {
  const text = String(prompt || "");
  if (/(?:@小缪|@muse|muse|小缪|Muse)/i.test(text)) return "muse";
  if (/(?:@哈基米|@gemini|gemini|哈基米)/i.test(text)) return "gemini";
  return null;
}

// 统一自动化执行器：定时轮询触发的所有 kind 都从这里走，保证单一执行路径。
//   - room_maintenance : 房间归档/存档巡检（复用 runRoomMaintenanceAndBroadcast）
//   - muse_radar       : MuseWatcher 单次扫描
//   - inbox_reaper     : 桌面收件箱 pending / claimed 超过 15 分钟 -> 生成 dedupeKey=inbox-stale 审批
//   - room_prompt      : 目标房间存在、未归档且不忙时，后台向房间派发自定义 prompt
async function runAutomationById(id) {
  const automation = approvalCenter.getAutomation(id);
  if (!automation) {
    return { ok: false, error: `自动化任务不存在: ${String(id)}` };
  }
  let ok = false;
  let summary = "";
  try {
    switch (automation.kind) {
      case "room_maintenance": {
        const result = runRoomMaintenanceAndBroadcast({ dryRun: false });
        ok = true;
        summary = `归档 ${result.archivedCount} 个 / 活跃 ${result.activeCount} 个`;
        break;
      }
      case "muse_radar": {
        let scan = null;
        try {
          if (typeof museWatcher.scanOnce === "function") scan = await museWatcher.scanOnce();
        } catch (err) {
          scan = { ok: false, error: err?.message || String(err) };
        }
        ok = !scan || scan.ok !== false;
        summary = ok ? "Muse 热点雷达扫描完成" : `Muse 热点雷达扫描失败: ${scan?.error || "unknown"}`;
        break;
      }
      case "inbox_reaper": {
        const now = Date.now();
        const STALE_MS = 15 * 60 * 1000;
        const stale = (desktopInbox.list({ limit: 100 }) || []).filter((item) => {
          if (!item || (item.status !== "pending" && item.status !== "claimed")) return false;
          const stamp = Date.parse(item.createdAt || "");
          return Number.isFinite(stamp) && now - stamp > STALE_MS;
        });
        if (stale.length > 0) {
          try {
            approvalCenter.createApproval({
              kind: "reminder",
              title: `桌面收件箱有 ${stale.length} 条任务超时未完成`,
              summary: stale
                .map((item) => `${item.taskId}（${item.target}，${item.status}）`)
                .join("；")
                .slice(0, 2000),
              severity: "high",
              source: "automation",
              dedupeKey: "inbox-stale",
              payload: { taskIds: stale.map((item) => item.taskId) },
            });
          } catch (err) {
            console.warn("[hub] inbox_reaper approval failed:", err?.message || err);
          }
        }
        ok = true;
        summary =
          stale.length > 0
            ? `发现 ${stale.length} 条超时未完成任务，已生成提醒审批`
            : "收件箱无超时任务";
        break;
      }
      case "room_prompt": {
        const room = findRoomForAutomation(automation.roomId);
        if (!room || room.archived) {
          ok = false;
          summary = `目标房间不存在或已归档: ${String(automation.roomId || "")}`;
          break;
        }
        if ((busyRoomCounts.get(room.id) || 0) > 0) {
          ok = false;
          summary = `房间 ${room.name} 忙碌中，跳过本次派发`;
          break;
        }
        const prompt = String(automation.prompt || "").trim();
        if (!prompt) {
          ok = false;
          summary = "room_prompt 缺少 prompt";
          break;
        }
        ok = true;
        summary = `已向房间「${room.name}」派发定时 prompt`;
        dispatchRoomMessage({
          room,
          content: prompt,
          sender: automation.name || "automation",
        }).catch((err) => {
          console.warn("[hub] room_prompt automation dispatch failed:", err?.message || err);
        });
        break;
      }
      default: {
        ok = false;
        summary = `未知自动化类型: ${String(automation.kind || "")}`;
        break;
      }
    }
  } catch (err) {
    ok = false;
    summary = `执行失败: ${err?.message || String(err)}`;
  }
  try {
    approvalCenter.recordAutomationRun(id, { ok, summary });
  } catch (err) {
    console.warn("[hub] recordAutomationRun failed:", err?.message || err);
  }
  broadcastApprovals();
  return { ok, summary, id, kind: automation.kind };
}

const HUB_MCP_TOOLS = [
  {
    name: "office_list_rooms",
    description:
      "List rooms in God's Workhorse Office (AgentHub Mesh) Command Room sorted by latest activity so an agent can pick or inspect an active workspace room.",
    inputSchema: {
      type: "object",
      properties: {
        includeArchived: {
          type: "boolean",
          description: "If true, include archived rooms in addition to active rooms",
        },
      },
      additionalProperties: false,
    },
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
  {
    name: "office_request_approval",
    description:
      "Create a pending approval / reminder entry in the unified Approval Center (v0.2 P2B) and broadcast it to desktop and mobile via SSE. Supports dedupeKey so repeated requests with the same key update the existing pending entry instead of duplicating it.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Approval title shown in the Approval Center" },
        summary: { type: "string", description: "Optional detail / context for the operator" },
        roomId: { type: "string", description: "Optional related room ID" },
        severity: {
          type: "string",
          enum: ["low", "medium", "high", "critical"],
          description: "Optional severity (default medium)",
        },
        dedupeKey: { type: "string", description: "Optional dedupe key for pending entries" },
      },
      required: ["title"],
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
    const rooms = roomStore.list({ includeArchived: Boolean(toolArgs.includeArchived) });
    return { content: [{ type: "text", text: JSON.stringify(rooms, null, 2) }] };
  }

  if (toolName === "office_create_room") {
    const isRemoteGatewayCall = sourceTag === "remote-gateway" || clientId !== "loopback";
    const room = roomStore.create({
      name: toolArgs.name,
      cwd: toolArgs.cwd,
      members: toolArgs.members,
    });
    if (!isRemoteGatewayCall) {
      syncToolEngineWorkspaceRoot(room.cwd);
    }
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

  if (toolName === "office_request_approval") {
    const title = typeof toolArgs.title === "string" ? toolArgs.title.trim() : "";
    if (!title) throw new HttpError(400, "office_request_approval 缺少 title");
    const approval = approvalCenter.createApproval({
      kind: "approval",
      title,
      summary: typeof toolArgs.summary === "string" ? toolArgs.summary : "",
      roomId: toolArgs.roomId || null,
      severity: toolArgs.severity || "medium",
      source: sourceTag,
      dedupeKey: toolArgs.dedupeKey || null,
    });
    broadcastApprovals();
    const payload = { ok: true, approval };
    return {
      content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
      structuredContent: payload,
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
    if (!isRemoteGatewayCall) {
      syncToolEngineWorkspaceRoot(room.cwd);
    }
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
    const existing = roomStore.findByName(roomName, { includeArchived: true });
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

// ── 倒后镜（零隐私足迹账本）+ 4 列自动化看板路由 ───────────────────────────────
// 静态路径（/api/boards）先于参数化路径（/api/boards/:boardId/...）。

router.get("/api/rearview", async ({ res, url }) => {
  const rawLimit = url.searchParams.get("limit");
  const limit = rawLimit === null ? 50 : Number(rawLimit) || 50;
  const status = url.searchParams.get("status") || null;
  sendJson(res, 200, {
    ok: true,
    stats: rearview.stats(),
    entries: rearview.list({ limit, status }),
  });
});

router.post("/api/rearview/freeze", async ({ res }) => {
  sendJson(res, 200, { ok: true, ...rearview.freezeSnapshot() });
});

router.get("/api/boards", async ({ res }) => {
  sendJson(res, 200, {
    ok: true,
    boards: boardStore.listBoards(),
    squadPresets: SQUAD_PRESETS,
  });
});

router.post("/api/boards", async ({ req, res }) => {
  const body = await readJsonBody(req).catch(() => ({}));
  let board;
  try {
    board = boardStore.createBoard(body || {});
  } catch (err) {
    sendJson(res, 400, { ok: false, error: err?.message || String(err) });
    return;
  }
  broadcastBoardUpdate("board_created", board.id, null);
  sendJson(res, 201, { ok: true, board });
});

router.get("/api/boards/:boardId/cards", async ({ res, params }) => {
  const board = boardStore.getBoard(params.boardId);
  if (!board) {
    sendJson(res, 404, { ok: false, error: "看板不存在" });
    return;
  }
  sendJson(res, 200, { ok: true, cards: board.cards });
});

router.post("/api/boards/:boardId/cards", async ({ req, res, params }) => {
  const body = await readJsonBody(req).catch(() => ({}));
  let card;
  try {
    card = boardStore.createCard(params.boardId, body || {});
  } catch (err) {
    sendJson(res, Number(err?.statusCode) || 400, { ok: false, error: err?.message || String(err) });
    return;
  }
  broadcastBoardUpdate("card_created", params.boardId, card);
  sendJson(res, 201, { ok: true, card });
});

router.patch("/api/boards/:boardId/cards/:cardId", async ({ req, res, params }) => {
  const body = await readJsonBody(req).catch(() => ({}));
  let card;
  try {
    card = boardStore.updateCard(params.boardId, params.cardId, body || {});
  } catch (err) {
    sendJson(res, Number(err?.statusCode) || 400, { ok: false, error: err?.message || String(err) });
    return;
  }
  if (!card) {
    sendJson(res, 404, { ok: false, error: "卡片不存在" });
    return;
  }
  broadcastBoardUpdate("card_updated", params.boardId, card);
  sendJson(res, 200, { ok: true, card });
});

router.delete("/api/boards/:boardId/cards/:cardId", async ({ res, params }) => {
  let removed = false;
  try {
    removed = boardStore.deleteCard(params.boardId, params.cardId);
  } catch (err) {
    sendJson(res, Number(err?.statusCode) || 400, { ok: false, error: err?.message || String(err) });
    return;
  }
  if (!removed) {
    sendJson(res, 404, { ok: false, error: "卡片不存在" });
    return;
  }
  broadcastBoardUpdate("card_deleted", params.boardId, null);
  sendJson(res, 200, { ok: true });
});

router.post("/api/boards/:boardId/cards/:cardId/move", async ({ req, res, params }) => {
  const body = await readJsonBody(req).catch(() => ({}));
  const targetColumn = String(body?.column ?? "").trim().toLowerCase();
  let board;
  let card;
  try {
    board = boardStore.getBoard(params.boardId);
    card = boardStore.getCard(params.boardId, params.cardId);
  } catch (err) {
    sendJson(res, Number(err?.statusCode) || 400, { ok: false, error: err?.message || String(err) });
    return;
  }
  if (!board || !card) {
    sendJson(res, 404, { ok: false, error: "看板或卡片不存在" });
    return;
  }

  // 目标列不是 doing，或卡片已绑定 roomId（防重）：普通移动，不重复建房/派单。
  if (targetColumn !== "doing" || card.roomId) {
    let moved;
    try {
      moved = boardStore.moveCard(params.boardId, params.cardId, targetColumn);
    } catch (err) {
      sendJson(res, Number(err?.statusCode) || 400, { ok: false, error: err?.message || String(err) });
      return;
    }
    if (!moved) {
      sendJson(res, 404, { ok: false, error: "卡片不存在" });
      return;
    }
    broadcastBoardUpdate("card_moved", params.boardId, moved);
    sendJson(res, 200, { ok: true, card: moved });
    return;
  }

  // ── 「开始执行」状态机：原子建房（可选隔离 Worktree）+ 绑定 card.roomId + 自动派单 ──
  const engine = String(card.engine || "").trim().toLowerCase();
  const mentionPrefix = boardEngineMentionPrefix(engine);
  if (!mentionPrefix) {
    sendJson(res, 400, { ok: false, error: `卡片未设置有效目标引擎: ${String(card.engine || "")}` });
    return;
  }
  const cwd = String(card.cwd || "").trim() || String(board.cwd || "").trim() || REPO_ROOT;
  const roomName = `📋 ${String(card.title || "").trim() || "任务卡片"}`;

  let room;
  try {
    if (card.useWorktree === true) {
      const wt = await createRoomWorktree({
        sourceCwd: cwd,
        roomName,
        branchName: null,
        baseBranch: null,
      });
      if (!wt?.ok || !wt.worktree) {
        const errMsg = wt?.error || "创建 worktree 失败";
        rearview.recordQuick(["worktree"], "!");
        const reverted = boardStore.moveCard(params.boardId, params.cardId, "todo", { error: errMsg });
        broadcastBoardUpdate("card_moved", params.boardId, reverted);
        sendJson(res, 400, { ok: false, code: wt?.code || "WORKTREE_CREATE_FAILED", error: errMsg, card: reverted });
        return;
      }
      rearview.recordQuick(["worktree"], "✓");
      try {
        room = roomStore.create({ name: roomName, cwd: wt.worktree.worktreePath, worktree: wt.worktree });
      } catch (err) {
        try {
          await removeRoomWorktree(wt.worktree, { deleteBranch: true, force: true });
        } catch (cleanupErr) {
          console.warn("[hub] board worktree rollback failed:", cleanupErr?.message || cleanupErr);
        }
        throw err;
      }
    } else {
      room = roomStore.create({ name: roomName, cwd });
    }
  } catch (err) {
    const errMsg = err?.message || String(err);
    const reverted = boardStore.moveCard(params.boardId, params.cardId, "todo", { error: errMsg });
    broadcastBoardUpdate("card_moved", params.boardId, reverted);
    sendJson(res, 400, { ok: false, error: errMsg, card: reverted });
    return;
  }

  const updatedCard = boardStore.moveCard(params.boardId, params.cardId, "doing", {
    roomId: room.id,
    worktreeBranch: room.worktree?.branch || null,
    status: "working",
    error: "",
  });
  syncToolEngineWorkspaceRoot(room.cwd);

  eventHub.broadcastEvent("room_list", {
    type: "room_list",
    action: "created",
    room,
    roomId: room.id,
    source: "board",
    timestamp: new Date().toISOString(),
  });
  broadcastBoardUpdate("card_moved", params.boardId, updatedCard);
  rearview.recordQuick(["board", "dispatch"], "✓", { roomId: room.id });

  // 复用房间消息派发管线：异步执行，带 [Board context] 的首条消息。
  const promptText = buildBoardDispatchPrompt(board, { ...card, ...updatedCard }, { mentionPrefix });
  void dispatchRoomMessage({
    room,
    content: promptText,
    targetEngine: engine,
    sender: "board",
  }).catch((err) => {
    console.warn("[hub] board dispatch failed:", err?.message || err);
  });

  sendJson(res, 200, { ok: true, card: updatedCard, roomId: room.id });
});


// 静态路径（/api/approvals/snapshot、/api/approvals/inbox/:taskId/action、/api/automations）
// 必须排在参数化 /api/approvals/:id/decide、/api/automations/:id 之前。

function approvalErrorStatus(err, fallback = 400) {
  const status = Number(err?.statusCode) || fallback;
  return status >= 400 && status < 600 ? status : fallback;
}

router.get("/api/approvals/snapshot", async ({ res }) => {
  sendJson(res, 200, approvalCenter.getSnapshot({ desktopInbox, health: healthCache.value }));
});

router.get("/api/approvals", async ({ res, url }) => {
  const limit = url.searchParams.get("limit");
  if (limit !== null || url.searchParams.get("status")) {
    sendJson(res, 200, {
      ok: true,
      approvals: approvalCenter.listApprovals({
        status: url.searchParams.get("status") || null,
        limit: limit === null ? 50 : Number(limit) || 50,
      }),
    });
    return;
  }
  sendJson(res, 200, approvalCenter.getSnapshot({ desktopInbox, health: healthCache.value }));
});

router.post("/api/approvals", async ({ req, res }) => {
  const body = await readJsonBody(req).catch(() => ({}));
  let approval;
  try {
    approval = approvalCenter.createApproval(body || {});
  } catch (err) {
    sendJson(res, approvalErrorStatus(err, 400), { ok: false, error: err?.message || String(err) });
    return;
  }
  broadcastApprovals();
  sendJson(res, 201, { ok: true, approval });
});

router.post("/api/approvals/inbox/:taskId/action", async ({ req, res, params }) => {
  const body = await readJsonBody(req).catch(() => ({}));
  const taskId = String(params.taskId || "").trim();
  const action = String(body?.action || "").trim().toLowerCase();
  if (!taskId) {
    sendJson(res, 400, { ok: false, error: "缺少 taskId" });
    return;
  }
  if (action === "complete" || action === "skip") {
    const result = await desktopInbox.complete({
      taskId,
      status: action === "complete" ? "done" : "error",
      summary:
        (typeof body?.note === "string" && body.note.trim()) ||
        (action === "complete" ? "操作员已标记完成" : "操作员跳过"),
    });
    broadcastApprovals();
    if (!result?.ok) {
      sendJson(res, 404, { ok: false, error: result?.error || "task not found" });
      return;
    }
    sendJson(res, 200, { ok: true, action, ...result });
    return;
  }
  if (action === "retry" || action === "redispatch") {
    const rows = desktopInbox.list({ limit: 100 }) || [];
    const task = rows.find((item) => item && item.taskId === taskId);
    if (!task) {
      sendJson(res, 404, { ok: false, error: `收件箱任务不存在: ${taskId}` });
      return;
    }
    const target = pickPickupTarget(task.prompt);
    const room = findRoomForAutomation(task.roomId) || roomStore.list()[0] || null;
    let dispatched = false;
    let error = null;
    if (target && room && !room.archived) {
      dispatchRoomMessage({
        room,
        content: task.prompt || "",
        targetEngine: target,
        sender: "inbox-retry",
      }).catch((err) => {
        console.warn("[hub] inbox retry dispatch failed:", err?.message || err);
      });
      dispatched = true;
    } else {
      error = !target
        ? "无法从任务 prompt 识别目标引擎（@小缪/@哈基米）"
        : !room
          ? "找不到可用的房间"
          : "目标房间已归档";
    }
    broadcastApprovals();
    sendJson(res, dispatched ? 200 : 400, {
      ok: dispatched,
      action: "retry",
      dispatched,
      taskId,
      target,
      roomId: room?.id || null,
      ...(error ? { error } : {}),
    });
    return;
  }
  sendJson(res, 400, { ok: false, error: `未知 action: ${String(body?.action)}（支持 complete / skip / retry）` });
});

router.post("/api/approvals/:id/decide", async ({ req, res, params }) => {
  const body = await readJsonBody(req).catch(() => ({}));
  let approval;
  try {
    approval = approvalCenter.decideApproval(params.id, body || {});
  } catch (err) {
    sendJson(res, approvalErrorStatus(err, 400), { ok: false, error: err?.message || String(err) });
    return;
  }
  rearview.recordQuick(["approval"], "✓", { roomId: approval?.roomId || null });
  broadcastApprovals();
  sendJson(res, 200, { ok: true, approval });
});

router.get("/api/automations", async ({ res }) => {
  sendJson(res, 200, { ok: true, automations: approvalCenter.listAutomations() });
});

router.post("/api/automations", async ({ req, res }) => {
  const body = await readJsonBody(req).catch(() => ({}));
  let automation;
  try {
    automation = approvalCenter.createAutomation(body || {});
  } catch (err) {
    sendJson(res, approvalErrorStatus(err, 400), { ok: false, error: err?.message || String(err) });
    return;
  }
  broadcastApprovals();
  sendJson(res, 201, { ok: true, automation });
});

router.patch("/api/automations/:id", async ({ req, res, params }) => {
  const body = await readJsonBody(req).catch(() => ({}));
  let automation;
  try {
    automation = approvalCenter.updateAutomation(params.id, body || {});
  } catch (err) {
    sendJson(res, approvalErrorStatus(err, 400), { ok: false, error: err?.message || String(err) });
    return;
  }
  broadcastApprovals();
  sendJson(res, 200, { ok: true, automation });
});

router.delete("/api/automations/:id", async ({ res, params }) => {
  let result;
  try {
    result = approvalCenter.deleteAutomation(params.id);
  } catch (err) {
    sendJson(res, approvalErrorStatus(err, 400), { ok: false, error: err?.message || String(err) });
    return;
  }
  broadcastApprovals();
  sendJson(res, 200, { ok: true, ...result });
});

router.post("/api/automations/:id/run", async ({ res, params }) => {
  const result = await runAutomationById(params.id);
  sendJson(res, 200, result);
});

router.get("/mcp", async ({ res }) => {
  sendJson(res, 200, {
    name: "gods-workhorse-office-hub",
    version: "0.1.7",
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
      serverInfo: { name: "gods-workhorse-office-hub", version: "0.1.7" },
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
  const rawToolEngine = managedToolEngine?.getStatus?.() || null;
  const rootsSnap = readToolEngineRoots();
  const toolEngine = rawToolEngine
    ? {
        ...rawToolEngine,
        allowedRoots: rootsSnap.allowedRoots || [],
        allowAllPaths: Boolean(rootsSnap.allowAllPaths),
        secretShield: Boolean(rootsSnap.secretShield),
        sensitivePathGuard: Boolean(rootsSnap.sensitivePathGuard),
      }
    : null;
  sendJson(res, 200, {
    ok: true,
    gateway: remoteGateway?.getStatus?.() || null,
    toolEngine,
    desktop,
    tailscaleFunnel,
    timestamp: new Date().toISOString(),
  });
});

// ── Managed Tool Engine allowedRoots API (loopback-only, no secrets) ───────
router.get("/api/tool-engine/roots", async ({ res }) => {
  const snap = readToolEngineRoots();
  sendJson(res, snap.ok ? 200 : 500, snap);
});

router.post("/api/tool-engine/roots", async ({ req, res }) => {
  const body = await readJsonBody(req, 16 * 1024);
  const targetPath = typeof body?.path === "string" ? body.path : "";
  const result = ensureAllowedRoot(targetPath);
  if (result?.ok && result.added) {
    lastToolEngineRootAddedAt = Date.now();
  }
  sendJson(res, result?.ok ? 200 : 400, result);
});

router.delete("/api/tool-engine/roots", async ({ req, res, url }) => {
  const queryPath = url.searchParams.get("path") || "";
  let bodyPath = "";
  try {
    const body = await readJsonBody(req, 16 * 1024);
    if (typeof body?.path === "string") bodyPath = body.path;
  } catch {
    // Allow DELETE with ?path= and empty body
  }
  const result = removeAllowedRoot(bodyPath || queryPath);
  sendJson(res, result?.ok ? 200 : 400, result);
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
      officeToolHandler: (name, args, ctx) =>
        handleOfficeMcpToolCall(name, args, { ...(ctx || {}), source: "remote-gateway" }),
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

// 统一自动化调度器（60s 轮询）：按 approvalCenter.getDueAutomations() 串行执行，
// 内置 room_maintenance / muse_radar / inbox_reaper 与自定义 room_prompt 共用
// runAutomationById。
let automationTickRunning = false;
async function automationTick() {
  if (automationTickRunning) return;
  automationTickRunning = true;
  try {
    // 顺手收口：把超过 staleMs 仍未 finishChain 的开放链如实落成 "?"。
    try {
      rearview.sweepStale();
    } catch (sweepErr) {
      console.warn("[hub] rearview sweepStale failed:", sweepErr?.message || sweepErr);
    }
    const due = approvalCenter.getDueAutomations();
    for (const automation of due) {
      try {
        await runAutomationById(automation.id);
      } catch (err) {
        console.warn("[hub] automation run failed:", automation?.id, err?.message || err);
      }
    }
  } catch (err) {
    console.warn("[hub] automation tick failed:", err?.message || err);
  } finally {
    automationTickRunning = false;
  }
}

const automationTimer = setInterval(() => {
  void automationTick();
}, 60_000);
automationTimer.unref?.();

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[hub] Received ${signal}, shutting down...`);
  clearInterval(monitorTimer);
  clearInterval(automationTimer);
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
