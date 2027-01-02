/**
 * Desktop Inbox — 牛马工作室收件箱队列模块（纯 Node ESM，无外部依赖）。
 *
 * 为 Meta Muse / Gemini 桌面端提供"异步任务收件箱"：Hub 派单时先入队，
 * 客户端（Meta Muse 定时任务 / 手动 `office_pull_inbox`）领取并回传，
 * 回传时顺便把合法 JSON 回执原子写到 `receiptPath`，让正在轮询的
 * `dispatchToDesktopAgent` 立刻拿到结果。
 *
 * 存储：`~/.agenthub-mesh/desktop-inbox.json`（临时文件 + rename 原子写）。
 */

import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

export const DEFAULT_INBOX_FILE = path.join(
  os.homedir(),
  ".agenthub-mesh",
  "desktop-inbox.json"
);

const VALID_TARGETS = new Set(["muse", "gemini"]);
const VALID_FINAL_STATUSES = new Set(["done", "error"]);
const DEFAULT_MAX_ITEMS = 200;
const DEFAULT_CLAIM_TTL_MS = 15 * 60 * 1000;
const MAX_LIST_LIMIT = 100;
const MAX_PULL_LIMIT = 20;

function normalizeTarget(target) {
  const t = String(target ?? "").trim().toLowerCase();
  if (!VALID_TARGETS.has(t)) {
    throw new Error(`target 必须是 "muse" 或 "gemini"，收到: ${String(target)}`);
  }
  return t;
}

function normalizeStringArray(value) {
  if (!Array.isArray(value)) return [];
  return value.map((item) => String(item)).filter((item) => item.trim().length > 0);
}

function nowIso() {
  return new Date().toISOString();
}

function clampTtl(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function makeEmptyStore() {
  return { version: 1, items: [] };
}

function readStoreSync(filePath) {
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && Array.isArray(parsed.items)) {
      return { version: Number(parsed.version) || 1, items: parsed.items };
    }
  } catch {
    // 不存在 / 损坏 / 读到半截 JSON：退回空队列，下次写回时自愈。
  }
  return makeEmptyStore();
}

async function writeStoreAtomic(filePath, store) {
  const dir = path.dirname(filePath);
  await fsp.mkdir(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}-${crypto
    .randomBytes(2)
    .toString("hex")}`;
  await fsp.writeFile(tmpPath, JSON.stringify(store, null, 2), "utf8");
  await fsp.rename(tmpPath, filePath);
}

async function writeJsonAtomic(filePath, payload) {
  const dir = path.dirname(filePath);
  await fsp.mkdir(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}-${crypto
    .randomBytes(2)
    .toString("hex")}`;
  await fsp.writeFile(tmpPath, JSON.stringify(payload, null, 2), "utf8");
  await fsp.rename(tmpPath, filePath);
}

export function createDesktopInbox({
  filePath = DEFAULT_INBOX_FILE,
  maxItems = DEFAULT_MAX_ITEMS,
  claimTtlMs = DEFAULT_CLAIM_TTL_MS,
  now = Date.now,
} = {}) {
  const storeFile = path.resolve(filePath);
  const cap =
    Number.isFinite(Number(maxItems)) && Number(maxItems) > 0
      ? Math.trunc(Number(maxItems))
      : DEFAULT_MAX_ITEMS;
  const ttl = clampTtl(claimTtlMs, DEFAULT_CLAIM_TTL_MS);
  const clock = typeof now === "function" ? now : Date.now;
  const currentIso = () => new Date(clock()).toISOString();

  // 内存队列 + 懒加载：首次访问时同步读盘，保证进程内多次调用共享状态。
  let store = null;
  function ensure() {
    if (!store) store = readStoreSync(storeFile);
    return store;
  }

  function trim(items) {
    if (items.length <= cap) return items;
    const kept = [...items];
    // 优先裁剪最早的 done / error 记录，再考虑其它（pending/claimed 尽量保住）。
    const removable = kept
      .filter((it) => it && (it.status === "done" || it.status === "error"))
      .sort((a, b) => String(a.updatedAt || a.createdAt || "").localeCompare(String(b.updatedAt || b.createdAt || "")));
    for (const victim of removable) {
      if (kept.length <= cap) break;
      const idx = kept.indexOf(victim);
      if (idx >= 0) kept.splice(idx, 1);
    }
    // 仍然超出：按 updatedAt/createdAt 最早优先裁剪。
    while (kept.length > cap) {
      let oldest = 0;
      for (let i = 1; i < kept.length; i += 1) {
        const a = String(kept[i]?.updatedAt || kept[i]?.createdAt || "");
        const b = String(kept[oldest]?.updatedAt || kept[oldest]?.createdAt || "");
        if (a < b) oldest = i;
      }
      kept.splice(oldest, 1);
    }
    return kept;
  }

  function persist() {
    return writeStoreAtomic(storeFile, ensure());
  }

  /** 将过期未完成的 claimed 任务释放回 pending（同步改内存，返回是否有变化）。 */
  function releaseExpiredClaims() {
    const s = ensure();
    const nowMs = clock();
    let changed = false;
    for (const item of s.items) {
      if (!item || item.status !== "claimed") continue;
      const claimedAtMs =
        typeof item.claimedAt === "number"
          ? item.claimedAt
          : Date.parse(item.claimedAt || "") || 0;
      if (claimedAtMs && nowMs - claimedAtMs > ttl) {
        item.status = "pending";
        item.claimedAt = null;
        item.updatedAt = currentIso();
        changed = true;
      }
    }
    return changed;
  }

  async function enqueue({
    taskId,
    target,
    roomId = null,
    roomName = null,
    prompt,
    workspace = "",
    traceId = null,
    hopCount = 0,
    receiptPath = null,
  } = {}) {
    const t = normalizeTarget(target);
    const promptText = typeof prompt === "string" ? prompt : String(prompt ?? "");
    if (!promptText.trim()) {
      throw new Error("prompt 不能为空");
    }
    const s = ensure();
    const id =
      typeof taskId === "string" && taskId.trim()
        ? taskId.trim()
        : `ib_${t}_${clock()}_${crypto.randomBytes(3).toString("hex")}`;
    // 同 taskId 已存在：覆盖旧记录，避免队列里出现两份同 id。
    const existingIdx = s.items.findIndex((it) => it && it.taskId === id);
    if (existingIdx >= 0) s.items.splice(existingIdx, 1);

    const stamp = currentIso();
    const item = {
      taskId: id,
      target: t,
      roomId: roomId || null,
      roomName: roomName || null,
      prompt: promptText,
      workspace: typeof workspace === "string" ? workspace : String(workspace ?? ""),
      traceId: traceId ?? null,
      hopCount: Number.isFinite(Number(hopCount)) ? Math.max(0, Math.trunc(Number(hopCount))) : 0,
      receiptPath: typeof receiptPath === "string" && receiptPath.trim() ? receiptPath : null,
      status: "pending",
      createdAt: stamp,
      updatedAt: stamp,
      claimedAt: null,
      completedAt: null,
      result: null,
    };
    s.items.push(item);
    s.items = trim(s.items);
    await persist();
    return { ...item };
  }

  async function pull({ target, limit = 5, claim = true } = {}) {
    const t = normalizeTarget(target);
    const s = ensure();
    const released = releaseExpiredClaims();
    const rawLimit = Number(limit);
    const take = Number.isFinite(rawLimit) ? Math.min(MAX_PULL_LIMIT, Math.max(1, Math.trunc(rawLimit))) : 5;

    const pending = s.items
      .filter((it) => it && it.target === t && it.status === "pending")
      .sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")))
      .slice(0, take);

    if (pending.length === 0) {
      if (released) await persist();
      return [];
    }

    if (claim === true) {
      const stamp = currentIso();
      for (const it of pending) {
        it.status = "claimed";
        it.claimedAt = stamp;
        it.updatedAt = stamp;
      }
      await persist();
    } else if (released) {
      await persist();
    }
    return pending.map((it) => ({ ...it }));
  }

  /**
   * 对齐队列项的回执路径（dispatchToDesktopAgent 返回真实 receiptPath 后调用）。
   * 只改 receiptPath，不触碰状态/内容。
   */
  async function setReceiptPath(taskId, receiptPath) {
    const s = ensure();
    const id = typeof taskId === "string" ? taskId.trim() : "";
    const item = id ? s.items.find((it) => it && it.taskId === id) : null;
    if (!item) return null;
    item.receiptPath =
      typeof receiptPath === "string" && receiptPath.trim() ? receiptPath : null;
    item.updatedAt = currentIso();
    await persist();
    return { ...item };
  }

  async function complete({
    taskId,
    status = "done",
    summary = "",
    filesChanged = [],
    nextSteps = [],
  } = {}) {
    const s = ensure();
    const id = typeof taskId === "string" ? taskId.trim() : "";
    const idx = id ? s.items.findIndex((it) => it && it.taskId === id) : -1;
    if (idx < 0) {
      return { ok: false, error: "task not found" };
    }
    const finalStatus = VALID_FINAL_STATUSES.has(status) ? status : "done";
    const item = s.items[idx];
    const stamp = currentIso();
    item.status = finalStatus;
    item.completedAt = stamp;
    item.updatedAt = stamp;
    item.result = {
      status: finalStatus,
      summary: typeof summary === "string" ? summary : String(summary ?? ""),
      filesChanged: normalizeStringArray(filesChanged),
      nextSteps: normalizeStringArray(nextSteps),
      completedAt: stamp,
    };
    await persist();

    let receiptWritten = false;
    let receiptError = null;
    if (typeof item.receiptPath === "string" && item.receiptPath.trim()) {
      try {
        const payload = {
          taskId: item.taskId,
          status: finalStatus,
          summary: item.result.summary,
          filesChanged: item.result.filesChanged,
          nextSteps: item.result.nextSteps,
        };
        await writeJsonAtomic(item.receiptPath, payload);
        receiptWritten = true;
      } catch (err) {
        receiptError = err?.message || String(err);
      }
    }

    return {
      ok: true,
      item: { ...item },
      receiptWritten,
      ...(receiptError ? { receiptError } : {}),
    };
  }

  function list({ target = null, status = null, limit = 20 } = {}) {
    const s = ensure();
    const t = typeof target === "string" && target.trim() ? target.trim().toLowerCase() : null;
    const st = typeof status === "string" && status.trim() ? status.trim().toLowerCase() : null;
    const rawLimit = Number(limit);
    const take = Number.isFinite(rawLimit)
      ? Math.min(MAX_LIST_LIMIT, Math.max(1, Math.trunc(rawLimit)))
      : 20;

    return s.items
      .filter((it) => {
        if (!it) return false;
        if (t && it.target !== t) return false;
        if (st && it.status !== st) return false;
        return true;
      })
      .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))
      .slice(0, take)
      .map((it) => ({ ...it }));
  }

  return { enqueue, pull, complete, list, setReceiptPath };
}

export default { DEFAULT_INBOX_FILE, createDesktopInbox };
