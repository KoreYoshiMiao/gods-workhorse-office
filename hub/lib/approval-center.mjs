/**
 * Approval Center — v0.2 P2B 统一待办/审批与定时自动化后端模块。
 *
 * 纯 Node ESM，零外部依赖（只用 node:fs / node:path / node:crypto）。同步 API 语义
 * 与 hub/lib/desktop-inbox.mjs 保持一致（list() 同步、写盘原子），方便 server.mjs
 * 直接在路由处理函数里调用；每次变更都走「临时文件 + rename」原子写，崩溃最多
 * 丢本次未落盘的变动，不会留下半截 JSON。
 *
 * 存储布局（默认 `~/.agenthub-mesh/approval-center.json`）：
 *   {
 *     version: 1,
 *     approvals: [ ... ],        // 审批/待办条目（pending 为未处理，其余进 history）
 *     automations: [ ... ]       // 定时自动化任务（builtin 3 条 + 用户自定义 room_prompt）
 *   }
 *
 * 关键语义：
 *  - 首次访问自动把 DEFAULT_BUILTIN_AUTOMATIONS 合并进来，但绝不覆盖用户改过的
 *    enabled / intervalMinutes（以及用户自建的 custom 条目）。
 *  - createApproval 带 dedupeKey 且已有 pending 条目命中时原地更新，不重复创建。
 *  - getSnapshot 聚合：pending 审批 + desktopInbox 待领取/已领取 + Muse 额度守卫告警。
 *  - getMobileSnapshot 产出精简快照，保证 JSON UTF-8 字节数 <= 80 KiB，供手机端 KV 同步。
 *
 * @module approval-center
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

/** 默认持久化文件路径。 */
export const DEFAULT_APPROVAL_CENTER_FILE = path.join(
  os.homedir(),
  ".agenthub-mesh",
  "approval-center.json"
);

/** 存储结构版本。 */
export const STORE_VERSION = 1;

/** 手机端 KV 同步快照的最大 JSON UTF-8 字节数上限（80 KiB）。 */
export const MOBILE_SNAPSHOT_MAX_BYTES = 80 * 1024;

/** 3 条内置定时自动化任务。 */
export const DEFAULT_BUILTIN_AUTOMATIONS = Object.freeze([
  Object.freeze({
    id: "room-auto-maintenance",
    name: "房间自动归档与存档巡检",
    kind: "room_maintenance",
    enabled: true,
    intervalMinutes: 30,
    builtin: true,
  }),
  Object.freeze({
    id: "muse-radar-scan",
    name: "Muse 热点雷达与任务扫描",
    kind: "muse_radar",
    enabled: true,
    intervalMinutes: 10,
    builtin: true,
  }),
  Object.freeze({
    id: "inbox-stale-reaper",
    name: "桌面收件箱超时回收与提醒",
    kind: "inbox_reaper",
    enabled: true,
    intervalMinutes: 15,
    builtin: true,
  }),
]);

const APPROVAL_KINDS = new Set(["decision", "approval", "reminder", "alert", "automation"]);
const SEVERITIES = new Set(["low", "medium", "high", "critical"]);
const DECISIONS = new Set(["approved", "skipped", "rejected"]);
const HISTORY_LIMIT = 30;
const SNAPSHOT_APPROVAL_LIMIT = 100;
const SNAPSHOT_INBOX_LIMIT = 30;
const MAX_APPROVAL_LIMIT = 500;

const AUTOMATION_MIN_INTERVAL = 5;
const AUTOMATION_MAX_INTERVAL = 10080;
const CUSTOM_AUTOMATION_KIND = "room_prompt";
const BUILTIN_EDITABLE_FIELDS = new Set(["enabled", "intervalMinutes"]);
const CUSTOM_EDITABLE_FIELDS = new Set(["name", "roomId", "prompt", "enabled", "intervalMinutes"]);

const MOBILE_APPROVAL_CAP = 40;
const MOBILE_HISTORY_CAP = 30;
const MOBILE_INBOX_CAP = 30;
const MOBILE_AUTOMATION_CAP = 40;
const MOBILE_BYTE_BUDGET = 76 * 1024;

const MOBILE_TEXT_LIMIT = 160;
const MOBILE_SUMMARY_LIMIT = 120;
const MOBILE_TITLE_LIMIT = 120;
const MOBILE_NOTE_LIMIT = 120;
const MOBILE_PROMPT_LIMIT = 120;
const MOBILE_LAST_SUMMARY_LIMIT = 120;
const MOBILE_ID_LIMIT = 96;
const MOBILE_ROOM_TEXT_LIMIT = 60;

const TRUNCATION_SUFFIX = "…";

// ---------------------------------------------------------------------------
// 基础工具
// ---------------------------------------------------------------------------

let lastTimestampMs = 0;

function nowIso() {
  const now = Date.now();
  lastTimestampMs = now > lastTimestampMs ? now : lastTimestampMs + 1;
  return new Date(lastTimestampMs).toISOString();
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function hasOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

/** 把任意输入转成单行字符串并截断到 maxLen 个字符（含省略号）。 */
function truncateText(value, maxLen) {
  const text = typeof value === "string" ? value : value == null ? "" : String(value);
  if (maxLen <= 0) return "";
  if (text.length <= maxLen) return text;
  return `${text.slice(0, Math.max(0, maxLen - 1))}${TRUNCATION_SUFFIX}`;
}

function cleanText(value, maxLen = null) {
  const raw = typeof value === "string" ? value : value == null ? "" : String(value);
  const text = raw.replace(/\s+/g, " ").trim();
  return maxLen ? truncateText(text, maxLen) : text;
}

function cleanNullable(value, maxLen = null) {
  if (value == null) return null;
  const text = cleanText(value, maxLen);
  return text.length > 0 ? text : null;
}

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  const rounded = Math.round(n);
  if (rounded < min) return min;
  if (rounded > max) return max;
  return rounded;
}

function randomId(prefix) {
  return `${prefix}_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
}

function cloneJson(value) {
  if (value === undefined) return null;
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return null;
  }
}

function byteLength(value) {
  return Buffer.byteLength(JSON.stringify(value), "utf8");
}

function normalizeBool(value, fallback) {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    const text = value.trim().toLowerCase();
    if (["true", "1", "yes", "on", "enabled"].includes(text)) return true;
    if (["false", "0", "no", "off", "disabled", ""].includes(text)) return false;
  }
  return fallback;
}

function normalizeInterval(value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(AUTOMATION_MAX_INTERVAL, Math.max(AUTOMATION_MIN_INTERVAL, Math.round(n)));
}

function timeMs(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

/** 由新到旧排序（按时间戳降序；时间相同则按给定顺序稳定）。 */
function sortDescByTime(items, field) {
  return [...items].sort((a, b) => {
    const ta = timeMs(a?.[field]) ?? 0;
    const tb = timeMs(b?.[field]) ?? 0;
    if (tb !== ta) return tb - ta;
    return 0;
  });
}

// ---------------------------------------------------------------------------
// 持久化（原子写：tmp + rename；读盘损坏时退回空存储自愈）
// ---------------------------------------------------------------------------

function makeEmptyStore() {
  return { version: STORE_VERSION, approvals: [], automations: [] };
}

function normalizeStore(raw) {
  const store = makeEmptyStore();
  if (!isPlainObject(raw)) return store;
  store.version = Number.isFinite(Number(raw.version)) ? Math.max(1, Math.trunc(Number(raw.version))) : STORE_VERSION;
  if (Array.isArray(raw.approvals)) store.approvals = raw.approvals.filter(isPlainObject);
  if (Array.isArray(raw.automations)) store.automations = raw.automations.filter(isPlainObject);
  return store;
}

function readStoreSync(filePath) {
  try {
    const text = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(text);
    return normalizeStore(parsed);
  } catch {
    // 不存在 / 损坏 / 读到半截 JSON：退回空存储，下次写回时自愈。
    return makeEmptyStore();
  }
}

function writeStoreAtomic(filePath, store) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}-${crypto
    .randomBytes(2)
    .toString("hex")}`;
  const payload = `${JSON.stringify(store, null, 2)}\n`;
  try {
    fs.writeFileSync(tmpPath, payload, "utf8");
    try {
      fs.renameSync(tmpPath, filePath);
    } catch {
      // Windows 上 rename 覆盖偶尔被占用进程短暂拒绝：退化为 copy 后清理 tmp。
      try {
        fs.copyFileSync(tmpPath, filePath);
      } finally {
        try {
          fs.rmSync(tmpPath, { force: true });
        } catch {
          // ignore cleanup failure
        }
      }
    }
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // ignore cleanup failure
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// 记录规范化
// ---------------------------------------------------------------------------

function normalizeBuiltinRecord(record) {
  const builtin =
    DEFAULT_BUILTIN_AUTOMATIONS.find((item) => item.id === record.id) || null;
  return {
    id: record.id,
    name: builtin ? builtin.name : cleanText(record.name || record.id, 200),
    kind: builtin ? builtin.kind : CUSTOM_AUTOMATION_KIND,
    enabled: normalizeBool(record.enabled, true),
    intervalMinutes: normalizeInterval(record.intervalMinutes, builtin ? builtin.intervalMinutes : 60),
    builtin: true,
    roomId: null,
    prompt: null,
    createdAt: typeof record.createdAt === "string" && record.createdAt ? record.createdAt : null,
    updatedAt: typeof record.updatedAt === "string" && record.updatedAt ? record.updatedAt : null,
    lastRunAt: typeof record.lastRunAt === "string" && record.lastRunAt ? record.lastRunAt : null,
    lastStatus: typeof record.lastStatus === "string" && record.lastStatus ? record.lastStatus : null,
    lastSummary: typeof record.lastSummary === "string" ? record.lastSummary : "",
    runCount: Number.isFinite(Number(record.runCount)) ? Math.max(0, Math.trunc(Number(record.runCount))) : 0,
  };
}

function normalizeCustomRecord(record) {
  const createdAt = typeof record.createdAt === "string" && record.createdAt ? record.createdAt : nowIso();
  return {
    id: typeof record.id === "string" && record.id.trim() ? record.id.trim() : randomId("auto"),
    name: cleanText(record.name, 200),
    kind: CUSTOM_AUTOMATION_KIND,
    enabled: normalizeBool(record.enabled, true),
    intervalMinutes: normalizeInterval(record.intervalMinutes, 60),
    builtin: false,
    roomId: cleanNullable(record.roomId, 120),
    prompt: typeof record.prompt === "string" ? record.prompt : record.prompt == null ? "" : String(record.prompt),
    createdAt,
    updatedAt: typeof record.updatedAt === "string" && record.updatedAt ? record.updatedAt : createdAt,
    lastRunAt: typeof record.lastRunAt === "string" && record.lastRunAt ? record.lastRunAt : null,
    lastStatus: typeof record.lastStatus === "string" && record.lastStatus ? record.lastStatus : null,
    lastSummary: typeof record.lastSummary === "string" ? record.lastSummary : "",
    runCount: Number.isFinite(Number(record.runCount)) ? Math.max(0, Math.trunc(Number(record.runCount))) : 0,
  };
}

function normalizeAutomationRecord(record) {
  if (record && record.builtin === true) return normalizeBuiltinRecord(record);
  if (!isPlainObject(record)) return null;
  const isBuiltinId = DEFAULT_BUILTIN_AUTOMATIONS.some((item) => item.id === record.id);
  if (isBuiltinId) return normalizeBuiltinRecord(record);
  if (typeof record.id !== "string" || !record.id.trim()) return null;
  return normalizeCustomRecord(record);
}

// ---------------------------------------------------------------------------
// 工厂
// ---------------------------------------------------------------------------

/**
 * 创建审批中心实例。
 *
 * @param {object} [options]
 * @param {string} [options.filePath] 持久化 JSON 文件路径，默认 ~/.agenthub-mesh/approval-center.json
 * @param {number} [options.maxApprovals] 审批记录总量上限（超出时优先裁剪最早的已处理条目）
 */
export function createApprovalCenter({
  filePath = DEFAULT_APPROVAL_CENTER_FILE,
  maxApprovals = 200,
} = {}) {
  const storeFile = path.resolve(String(filePath || DEFAULT_APPROVAL_CENTER_FILE));
  const cap =
    Number.isFinite(Number(maxApprovals)) && Number(maxApprovals) > 0
      ? Math.min(10_000, Math.max(1, Math.trunc(Number(maxApprovals))))
      : 200;

  // 懒加载：首次访问同步读盘，后续调用共享内存状态。
  let store = null;
  let builtinMerged = false;
  let automationsDirty = false;

  function ensure() {
    if (!store) {
      store = readStoreSync(storeFile);
      store.automations = store.automations
        .map(normalizeAutomationRecord)
        .filter((item) => item && item.id);
    }
    if (!builtinMerged) {
      builtinMerged = true;
      mergeBuiltinAutomations();
    }
    return store;
  }

  function persist() {
    writeStoreAtomic(storeFile, ensure());
  }

  /**
   * 把内置 3 条任务合并进 store.automations：
   *  - 已有同 id 的记录：保留用户改过的 enabled / intervalMinutes，补全其余内置字段；
   *  - 缺失：按默认值补入；
   *  - 自定义条目保持原样。
   * 不发生实质性变化时返回 false（按需写盘，避免每次只读访问都落盘）。
   */
  function mergeBuiltinAutomations() {
    const s = store;
    const existingById = new Map();
    for (const item of s.automations) {
      if (item && typeof item.id === "string") existingById.set(item.id, item);
    }
    let changed = false;
    const next = [];
    const seenBuiltin = new Set();

    for (const builtin of DEFAULT_BUILTIN_AUTOMATIONS) {
      const existing = existingById.get(builtin.id);
      if (existing) {
        seenBuiltin.add(builtin.id);
        const normalized = normalizeBuiltinRecord(existing);
        if (
          existing.name !== normalized.name ||
          existing.kind !== normalized.kind ||
          existing.builtin !== true ||
          existing.enabled !== normalized.enabled ||
          existing.intervalMinutes !== normalized.intervalMinutes
        ) {
          changed = true;
        }
        next.push(normalized);
      } else {
        changed = true;
        next.push(normalizeBuiltinRecord(builtin));
      }
    }

    for (const item of s.automations) {
      if (!item || seenBuiltin.has(item.id)) continue;
      if (DEFAULT_BUILTIN_AUTOMATIONS.some((b) => b.id === item.id)) continue;
      next.push(normalizeAutomationRecord(item) || item);
    }
    if (changed) {
      s.automations = next;
      automationsDirty = true;
    }
    return changed;
  }

  /** 把 approvals 裁剪到 cap 条：优先删最早的已处理记录，再删最早的 pending。 */
  function trimApprovals(list) {
    if (list.length <= cap) return list;
    const kept = [...list];
    const removable = kept
      .map((item, idx) => ({ item, idx }))
      .filter(({ item }) => item && item.status !== "pending")
      .sort((a, b) => {
        const ta = timeMs(a.item.decidedAt) ?? timeMs(a.item.updatedAt) ?? timeMs(a.item.createdAt) ?? 0;
        const tb = timeMs(b.item.decidedAt) ?? timeMs(b.item.updatedAt) ?? timeMs(b.item.createdAt) ?? 0;
        return ta - tb;
      });
    const removed = new Set();
    for (const { idx } of removable) {
      if (kept.length - removed.size <= cap) break;
      removed.add(idx);
    }
    if (removed.size > 0) {
      return kept.filter((_, idx) => !removed.has(idx));
    }
    // 全部是 pending：按创建时间从早到晚裁剪。
    const byAge = kept
      .map((item, idx) => ({ item, idx }))
      .sort((a, b) => {
        const ta = timeMs(a.item.createdAt) ?? 0;
        const tb = timeMs(b.item.createdAt) ?? 0;
        return ta - tb;
      });
    const drop = new Set(byAge.slice(0, kept.length - cap).map(({ idx }) => idx));
    return kept.filter((_, idx) => !drop.has(idx));
  }

  function findApproval(id) {
    const key = typeof id === "string" ? id.trim() : "";
    if (!key) return null;
    return ensure().approvals.find((item) => item && item.id === key) || null;
  }

  function findAutomation(id) {
    const key = typeof id === "string" ? id.trim() : "";
    if (!key) return null;
    return ensure().automations.find((item) => item && item.id === key) || null;
  }

  // ------------------------------------------------------------------ approvals

  /**
   * 创建一条审批/待办。
   * 若 dedupeKey 非空且已有 pending 条目命中，则原地更新该条目（不重复创建）。
   *
   * @returns {object} 创建或更新后的审批记录（返回副本；`updated: true` 表示命中去重）
   */
  function createApproval({
    kind,
    title,
    summary,
    roomId,
    roomName,
    engine,
    severity,
    source,
    payload,
    dedupeKey = null,
  } = {}) {
    const s = ensure();
    const cleanTitle = cleanText(title, 300);
    if (!cleanTitle) {
      throw new Error("title 不能为空");
    }
    const pick = (value, fallback) => (value === undefined ? fallback : value);
    const normalizedKind = APPROVAL_KINDS.has(String(pick(kind, "decision") || "").trim().toLowerCase())
      ? String(pick(kind, "decision")).trim().toLowerCase()
      : "decision";
    const normalizedSeverity = SEVERITIES.has(String(pick(severity, "medium") || "").trim().toLowerCase())
      ? String(pick(severity, "medium")).trim().toLowerCase()
      : "medium";
    const normalizedSource = cleanText(pick(source, "hub") || "hub", 60) || "hub";
    const dedupe = cleanNullable(dedupeKey, 200);
    const stamp = nowIso();

    if (dedupe) {
      const existing = s.approvals.find(
        (item) => item && item.status === "pending" && item.dedupeKey === dedupe
      );
      if (existing) {
        // 原地更新：保留 id / createdAt；只覆盖调用方显式传入的字段。
        existing.kind = normalizedKind;
        existing.title = cleanTitle;
        if (summary !== undefined) existing.summary = cleanText(summary, 2000);
        if (roomId !== undefined) existing.roomId = cleanNullable(roomId, 120);
        if (roomName !== undefined) existing.roomName = cleanNullable(roomName, 200);
        if (engine !== undefined) existing.engine = cleanNullable(engine, 60);
        existing.severity = normalizedSeverity;
        existing.source = normalizedSource;
        if (payload !== undefined) existing.payload = payload === null ? null : cloneJson(payload);
        existing.updatedAt = stamp;
        persist();
        return { ...cloneJson(existing), updated: true };
      }
    }

    const record = {
      id: randomId("ap"),
      kind: normalizedKind,
      title: cleanTitle,
      summary: cleanText(pick(summary, ""), 2000),
      roomId: cleanNullable(pick(roomId, null), 120),
      roomName: cleanNullable(pick(roomName, null), 200),
      engine: cleanNullable(pick(engine, null), 60),
      severity: normalizedSeverity,
      source: normalizedSource,
      payload: pick(payload, null) === null ? null : cloneJson(payload),
      dedupeKey: dedupe,
      status: "pending",
      createdAt: stamp,
      updatedAt: stamp,
      decidedAt: null,
      decidedBy: null,
      decisionNote: "",
    };
    s.approvals.push(record);
    s.approvals = trimApprovals(s.approvals);
    persist();
    return { ...cloneJson(record), updated: false };
  }

  /**
   * 列出审批记录（默认全部状态，含 pending 与已处理），按 createdAt 倒序。
   */
  function listApprovals({ status = null, limit = 50 } = {}) {
    const s = ensure();
    const wantStatus = typeof status === "string" && status.trim() ? status.trim().toLowerCase() : null;
    const take = clampInt(limit, 1, MAX_APPROVAL_LIMIT, 50);
    return sortDescByTime(
      s.approvals.filter((item) => {
        if (!item) return false;
        if (!wantStatus) return true;
        return String(item.status || "").toLowerCase() === wantStatus;
      }),
      "createdAt"
    )
      .slice(0, take)
      .map((item) => cloneJson(item));
  }

  function getApproval(id) {
    const found = findApproval(id);
    return found ? cloneJson(found) : null;
  }

  /**
   * 处置一条 pending 审批：approved | skipped | rejected。
   */
  function decideApproval(id, { decision, note = "", actor = "user" } = {}) {
    const s = ensure();
    const normalizedDecision = String(decision || "").trim().toLowerCase();
    if (!DECISIONS.has(normalizedDecision)) {
      throw new Error(`decision 必须是 approved / skipped / rejected，收到: ${String(decision)}`);
    }
    const record = findApproval(id);
    if (!record) {
      throw new Error(`审批不存在: ${String(id)}`);
    }
    if (record.status !== "pending") {
      throw new Error(`审批已处理（${record.status}），不能重复处置`);
    }
    const stamp = nowIso();
    record.status = normalizedDecision;
    record.decidedAt = stamp;
    record.decisionNote = cleanText(note, 2000);
    record.decidedBy = cleanText(actor || "user", 120) || "user";
    record.updatedAt = stamp;
    s.approvals = trimApprovals(s.approvals);
    persist();
    return cloneJson(record);
  }

  // ---------------------------------------------------------------- automations

  function listAutomations() {
    return ensure().automations.map((item) => cloneJson(item));
  }

  function getAutomation(id) {
    const found = findAutomation(id);
    return found ? cloneJson(found) : null;
  }

  /**
   * 新建自定义定时自动化（kind: room_prompt）。name/roomId/prompt 均须非空。
   */
  function createAutomation({ name, roomId, prompt, intervalMinutes = 60, enabled = true } = {}) {
    const s = ensure();
    const cleanName = cleanText(name, 200);
    const cleanRoomId = cleanText(roomId, 120);
    const cleanPrompt = typeof prompt === "string" ? prompt.trim() : prompt == null ? "" : String(prompt).trim();
    if (!cleanName) throw new Error("自动化任务 name 不能为空");
    if (!cleanRoomId) throw new Error("自动化任务 roomId 不能为空");
    if (!cleanPrompt) throw new Error("自动化任务 prompt 不能为空");

    const stamp = nowIso();
    const record = {
      id: randomId("auto"),
      name: cleanName,
      kind: CUSTOM_AUTOMATION_KIND,
      enabled: normalizeBool(enabled, true),
      intervalMinutes: normalizeInterval(intervalMinutes, 60),
      builtin: false,
      roomId: cleanRoomId,
      prompt: cleanPrompt,
      createdAt: stamp,
      updatedAt: stamp,
      lastRunAt: null,
      lastStatus: null,
      lastSummary: "",
      runCount: 0,
    };
    s.automations.push(record);
    persist();
    return cloneJson(record);
  }

  /**
   * 更新自动化任务。
   *  - builtin: 只允许改 enabled / intervalMinutes。
   *  - custom:  允许改 name / roomId / prompt / enabled / intervalMinutes。
   */
  function updateAutomation(id, patch = {}) {
    const s = ensure();
    const record = findAutomation(id);
    if (!record) {
      throw new Error(`自动化任务不存在: ${String(id)}`);
    }
    if (!isPlainObject(patch)) {
      throw new Error("patch 必须是对象");
    }
    const allowed = record.builtin ? BUILTIN_EDITABLE_FIELDS : CUSTOM_EDITABLE_FIELDS;
    const keys = Object.keys(patch);
    const forbidden = keys.filter((key) => !allowed.has(key));
    if (forbidden.length > 0) {
      throw new Error(
        record.builtin
          ? `内置自动化只允许修改 enabled / intervalMinutes，拒绝字段: ${forbidden.join(", ")}`
          : `不支持的自动化字段: ${forbidden.join(", ")}`
      );
    }
    // 先全部校验、后整体应用，避免半更新。
    const next = {};
    if (hasOwn(patch, "enabled")) {
      next.enabled = normalizeBool(patch.enabled, record.enabled);
    }
    if (hasOwn(patch, "intervalMinutes")) {
      next.intervalMinutes = normalizeInterval(patch.intervalMinutes, record.intervalMinutes);
    }
    if (!record.builtin) {
      if (hasOwn(patch, "name")) {
        const name = cleanText(patch.name, 200);
        if (!name) throw new Error("自动化任务 name 不能为空");
        next.name = name;
      }
      if (hasOwn(patch, "roomId")) {
        const roomId = cleanText(patch.roomId, 120);
        if (!roomId) throw new Error("自动化任务 roomId 不能为空");
        next.roomId = roomId;
      }
      if (hasOwn(patch, "prompt")) {
        const prompt = typeof patch.prompt === "string" ? patch.prompt.trim() : String(patch.prompt ?? "").trim();
        if (!prompt) throw new Error("自动化任务 prompt 不能为空");
        next.prompt = prompt;
      }
    }
    Object.assign(record, next);
    record.updatedAt = nowIso();
    persist();
    return cloneJson(record);
  }

  /** 删除自定义自动化；内置任务拒绝删除。 */
  function deleteAutomation(id) {
    const s = ensure();
    const record = findAutomation(id);
    if (!record) {
      throw new Error(`自动化任务不存在: ${String(id)}`);
    }
    if (record.builtin) {
      throw new Error("内置自动化任务不可删除，只能禁用或调整间隔");
    }
    s.automations = s.automations.filter((item) => item.id !== record.id);
    persist();
    return { deleted: true, id: record.id };
  }

  /** 记录一次自动化执行结果：更新 lastRunAt / lastStatus / lastSummary 并累加 runCount。 */
  function recordAutomationRun(id, { ok, summary = "", ranAt = new Date().toISOString() } = {}) {
    const s = ensure();
    const record = findAutomation(id);
    if (!record) {
      throw new Error(`自动化任务不存在: ${String(id)}`);
    }
    const stamp = typeof ranAt === "string" && ranAt.trim() ? ranAt.trim() : new Date().toISOString();
    record.lastRunAt = stamp;
    record.lastStatus = ok === true ? "ok" : "error";
    record.lastSummary = cleanText(summary, 2000);
    record.runCount = (Number.isFinite(Number(record.runCount)) ? Math.trunc(Number(record.runCount)) : 0) + 1;
    record.updatedAt = stamp;
    persist();
    return cloneJson(record);
  }

  /**
   * 返回到期的自动化任务：enabled 且（从未运行 或 now - lastRunAt >= intervalMinutes*60000）。
   */
  function getDueAutomations(nowMs = Date.now()) {
    const s = ensure();
    const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
    return s.automations
      .filter((item) => {
        if (!item || item.enabled !== true) return false;
        const last = timeMs(item.lastRunAt);
        if (last === null) return true;
        const intervalMs = Math.max(1, Number(item.intervalMinutes) || 0) * 60_000;
        return now - last >= intervalMs;
      })
      .map((item) => cloneJson(item));
  }

  // ------------------------------------------------------------------ snapshots

  /**
   * 聚合快照：pending 审批 + 已处理历史 + 桌面收件箱待办 + Muse 额度守卫告警。
   *
   * @param {object} [opts]
   * @param {{ list?: (q: object) => any[] } | null} [opts.desktopInbox] desktop-inbox 实例或其 list 代理
   * @param {{ museGuard?: object } | null} [opts.health] hub/buildHealth() 输出
   */
  function getSnapshot({ desktopInbox = null, health = null } = {}) {
    const s = ensure();
    const pending = sortDescByTime(
      s.approvals.filter((item) => item && item.status === "pending"),
      "createdAt"
    ).slice(0, SNAPSHOT_APPROVAL_LIMIT);
    const history = sortDescByTime(
      s.approvals.filter((item) => item && item.status !== "pending"),
      "decidedAt"
    ).slice(0, HISTORY_LIMIT);

    // 桌面收件箱：pending 或 claimed 的条目（list 已按 createdAt 倒序）。
    const inboxPending = [];
    if (desktopInbox && typeof desktopInbox.list === "function") {
      try {
        const rows = desktopInbox.list({ limit: SNAPSHOT_INBOX_LIMIT });
        if (Array.isArray(rows)) {
          for (const row of rows) {
            if (!row || typeof row !== "object") continue;
            const status = String(row.status || "").toLowerCase();
            if (status === "pending" || status === "claimed") inboxPending.push(row);
          }
        }
      } catch {
        // 收件箱读失败不影响审批快照。
      }
    }

    // Muse 额度守卫告警：blocked -> critical；usedPercent >= 90 -> warning。
    const alerts = [];
    const guard = isPlainObject(health?.museGuard) ? health.museGuard : null;
    if (guard) {
      if (guard.blocked === true) {
        alerts.push({
          id: "alert:muse-guard:blocked",
          level: "critical",
          title: "Muse 额度守卫已熔断（blocked）",
          summary:
            cleanText(
              guard.blockReason ||
                guard.error ||
                `Muse 免费额度已触及硬阈值，已阻断付费工具调用${
                  Number.isFinite(guard.usedPercent) ? `（usedPercent=${guard.usedPercent}%）` : ""
                }`,
              500
            ) || "Muse 额度守卫已阻断扣费工具调用",
          source: "museGuard",
          usedPercent: Number.isFinite(guard.usedPercent) ? guard.usedPercent : null,
          resetsOn: guard.resetsOn ?? null,
          blockReason: guard.blockReason ?? null,
        });
      } else if (Number.isFinite(guard.usedPercent) && guard.usedPercent >= 90) {
        alerts.push({
          id: "alert:muse-guard:used",
          level: "warning",
          title: "Muse 免费额度接近上限",
          summary: cleanText(
            `Muse 免费额度已用 ${guard.usedPercent}%${
              guard.resetsOn ? `，${guard.resetsOn} 重置` : ""
            }`,
            500
          ),
          source: "museGuard",
          usedPercent: guard.usedPercent,
          resetsOn: guard.resetsOn ?? null,
          blockReason: null,
        });
      }
    }

    const criticalAlertCount = alerts.filter((a) => a.level === "critical").length;

    return {
      pendingCount: pending.length + inboxPending.length + criticalAlertCount,
      approvals: pending.map((item) => cloneJson(item)),
      history: history.map((item) => cloneJson(item)),
      inboxPending: inboxPending.map((item) => cloneJson(item)),
      alerts,
      automations: s.automations.map((item) => cloneJson(item)),
      updatedAt: nowIso(),
    };
  }

  // ------------------------------------------------------------ mobile snapshot

  function compactApproval(item) {
    let changed = false;
    const pick = (value, maxLen, fallback = "") => {
      const full = value == null ? fallback : String(value);
      const cut = truncateText(full, maxLen);
      if (cut !== full) changed = true;
      return cut;
    };
    const out = {
      id: pick(item.id, MOBILE_ID_LIMIT),
      kind: item.kind,
      title: pick(item.title || "", MOBILE_TITLE_LIMIT),
      severity: item.severity,
      status: item.status,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
      roomId: item.roomId ? pick(item.roomId, MOBILE_ID_LIMIT) : null,
      roomName: item.roomName ? pick(item.roomName, MOBILE_ROOM_TEXT_LIMIT) : null,
      engine: item.engine ? pick(item.engine, 40) : null,
      source: item.source ? pick(item.source, 40) : "hub",
      dedupeKey: item.dedupeKey ? pick(item.dedupeKey, MOBILE_ID_LIMIT) : null,
      summary: pick(item.summary || "", MOBILE_SUMMARY_LIMIT),
      decidedAt: item.decidedAt || null,
      decidedBy: item.decidedBy ? pick(item.decidedBy, 60) : null,
      decisionNote: item.decisionNote ? pick(item.decisionNote, MOBILE_NOTE_LIMIT) : "",
    };
    return { out, changed };
  }

  function compactInboxItem(item) {
    let changed = false;
    const pick = (value, maxLen) => {
      const full = String(value ?? "");
      const cut = truncateText(full, maxLen);
      if (cut !== full) changed = true;
      return cut;
    };
    const out = {
      taskId: pick(item.taskId || "", MOBILE_ID_LIMIT),
      target: item.target || null,
      roomId: item.roomId ? pick(item.roomId, MOBILE_ID_LIMIT) : null,
      roomName: item.roomName ? pick(item.roomName, MOBILE_ROOM_TEXT_LIMIT) : null,
      prompt: pick(item.prompt || "", MOBILE_SUMMARY_LIMIT),
      status: item.status || null,
      createdAt: item.createdAt || null,
      claimedAt: item.claimedAt || null,
      updatedAt: item.updatedAt || null,
    };
    return { out, changed };
  }

  function compactAlert(alert) {
    let changed = false;
    const pick = (value, maxLen) => {
      const full = String(value ?? "");
      const cut = truncateText(full, maxLen);
      if (cut !== full) changed = true;
      return cut;
    };
    const out = {
      id: alert.id,
      level: alert.level,
      title: pick(alert.title || "", MOBILE_TITLE_LIMIT),
      summary: pick(alert.summary || "", MOBILE_SUMMARY_LIMIT),
      source: alert.source || "museGuard",
      usedPercent: Number.isFinite(alert.usedPercent) ? alert.usedPercent : null,
      resetsOn: alert.resetsOn ?? null,
    };
    return { out, changed };
  }

  function compactAutomation(item) {
    let changed = false;
    const pick = (value, maxLen, fallback = "") => {
      const full = value == null ? fallback : String(value);
      const cut = truncateText(full, maxLen);
      if (cut !== full) changed = true;
      return cut;
    };
    const out = {
      id: pick(item.id, MOBILE_ID_LIMIT),
      name: pick(item.name || "", MOBILE_TITLE_LIMIT),
      kind: item.kind,
      enabled: item.enabled === true,
      intervalMinutes: item.intervalMinutes,
      builtin: item.builtin === true,
      roomId: item.roomId ? pick(item.roomId, MOBILE_ID_LIMIT) : null,
      prompt: item.prompt ? pick(item.prompt, MOBILE_PROMPT_LIMIT) : null,
      lastRunAt: item.lastRunAt || null,
      lastStatus: item.lastStatus || null,
      lastSummary: pick(item.lastSummary || "", MOBILE_LAST_SUMMARY_LIMIT),
      runCount: Number(item.runCount) || 0,
    };
    return { out, changed };
  }

  /**
   * 精简快照，供手机端 KV 同步使用。
   * 硬保证：JSON.stringify(result) 的 UTF-8 字节数 <= 80 KiB（MOBILE_SNAPSHOT_MAX_BYTES）。
   *
   * @param {object} [opts] 与 getSnapshot 相同，可叠加 limit 覆盖各列表上限
   */
  function getMobileSnapshot(opts = {}) {
    const snapshot = getSnapshot(opts || {});
    const limits = isPlainObject(opts) && isPlainObject(opts.limits) ? opts.limits : {};
    const approvalCap = clampInt(limits.approvals, 1, SNAPSHOT_APPROVAL_LIMIT, MOBILE_APPROVAL_CAP);
    const historyCap = clampInt(limits.history, 1, HISTORY_LIMIT, MOBILE_HISTORY_CAP);
    const inboxCap = clampInt(limits.inbox, 1, SNAPSHOT_INBOX_LIMIT, MOBILE_INBOX_CAP);
    const automationCap = clampInt(limits.automations, 1, 200, MOBILE_AUTOMATION_CAP);

    const fullPendingCount = snapshot.pendingCount;

    const collected = {
      approvals: snapshot.approvals.map(compactApproval),
      history: snapshot.history.map(compactApproval),
      inboxPending: snapshot.inboxPending.map(compactInboxItem),
      automations: snapshot.automations.map(compactAutomation),
      alerts: snapshot.alerts.map(compactAlert),
    };
    const raw = {
      approvals: collected.approvals.map((entry) => entry.out),
      history: collected.history.map((entry) => entry.out),
      inboxPending: collected.inboxPending.map((entry) => entry.out),
      automations: collected.automations.map((entry) => entry.out),
      alerts: collected.alerts.map((entry) => entry.out),
    };
    const totalCounts = {
      approvals: raw.approvals.length,
      history: raw.history.length,
      inboxPending: raw.inboxPending.length,
      automations: raw.automations.length,
    };
    const fieldWasTruncated = Object.values(collected).some((entries) =>
      entries.some((entry) => entry.changed)
    );
    const listWasTrimmed =
      raw.approvals.length > approvalCap ||
      raw.history.length > historyCap ||
      raw.inboxPending.length > inboxCap ||
      raw.automations.length > automationCap;

    let payload = {
      version: 1,
      generatedAt: snapshot.updatedAt,
      pendingCount: fullPendingCount,
      totalCounts,
      approvals: raw.approvals.slice(0, approvalCap),
      history: raw.history.slice(0, historyCap),
      inboxPending: raw.inboxPending.slice(0, inboxCap),
      alerts: raw.alerts,
      automations: raw.automations.slice(0, automationCap),
      truncated: listWasTrimmed || fieldWasTruncated,
    };

    const fits = () => byteLength(payload) <= MOBILE_BYTE_BUDGET;
    const listKeys = ["approvals", "history", "inboxPending", "automations"];

    // 逐轮削减大列表，直到落在预算内；任何一次削减都标记 truncated。
    while (!fits()) {
      let shrunk = false;
      for (const key of listKeys) {
        if (!fits() && payload[key].length > 0) {
          payload[key] = payload[key].slice(0, -1);
          payload.truncated = true;
          shrunk = true;
        }
      }
      if (!shrunk) break;
    }

    // 仍超预算（极端：单条字段本身就极大或告警本身很大）：
    // 先清空列表级内容，再清空告警，最后退化成只含计数的骨架。
    if (!fits()) {
      payload = {
        version: 1,
        generatedAt: snapshot.updatedAt,
        pendingCount: fullPendingCount,
        totalCounts,
        approvals: [],
        history: [],
        inboxPending: [],
        alerts: payload.alerts,
        automations: [],
        truncated: true,
      };
    }
    if (!fits()) {
      payload = {
        version: 1,
        generatedAt: snapshot.updatedAt,
        pendingCount: fullPendingCount,
        totalCounts,
        approvals: [],
        history: [],
        inboxPending: [],
        alerts: [],
        automations: [],
        truncated: true,
      };
    }

    return payload;
  }

  return {
    filePath: storeFile,
    maxApprovals: cap,
    createApproval,
    listApprovals,
    getApproval,
    decideApproval,
    listAutomations,
    getAutomation,
    createAutomation,
    updateAutomation,
    deleteAutomation,
    recordAutomationRun,
    getDueAutomations,
    getSnapshot,
    getMobileSnapshot,
    /** 测试/运维用：丢弃内存缓存，下次访问重新读盘。 */
    reload() {
      store = null;
      builtinMerged = false;
      automationsDirty = false;
    },
    /** 仅当读盘合并内置任务产生变化时用于同步落盘（测试/首次启动可选调用）。 */
    flush() {
      ensure();
      if (automationsDirty) {
        automationsDirty = false;
        persist();
      }
      return true;
    },
  };
}

export default {
  DEFAULT_APPROVAL_CENTER_FILE,
  DEFAULT_BUILTIN_AUTOMATIONS,
  MOBILE_SNAPSHOT_MAX_BYTES,
  STORE_VERSION,
  createApprovalCenter,
};
