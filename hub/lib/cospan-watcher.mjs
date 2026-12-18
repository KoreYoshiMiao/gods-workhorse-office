/**
 * Cospan traffic mirror (passive, read-only).
 *
 * Layer 2 of the 47880 anti-bypass design: watch cospan's own on-disk job
 * transcripts and reflect tasks that were launched without going through the
 * Hub. The watcher never starts, stops, answers, or mutates a cospan job. It
 * only mirrors job state into the existing Command Room protocol:
 *
 *   - room_list   : a room was auto-created for a task cwd
 *   - room_message: one trigger bubble + one live agent-state bubble
 *
 * Design constraints:
 *   - zero external dependencies, Node 20+ ESM, Windows/macOS/Linux;
 *   - stat-only incremental scans (unchanged files are not parsed again);
 *   - quiet when ~/.cospan/trajectories is absent;
 *   - never mirror a job launched by this Hub through runCospanEngine;
 *   - exactly one mirror bubble pair per cospan job id.
 *
 * Layout observed in cospan:
 *   <cospanHome>/trajectories/<trajectory>/jobs/
 *     <jobId>.spec.json
 *     <jobId>.progress.json
 *     <jobId>.result.md
 *     <jobId>.result.md.status.json
 */

import * as fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const SPEC_SUFFIX = ".spec.json";
const PROGRESS_SUFFIX = ".progress.json";
const RESULT_SUFFIX = ".result.md";
const STATUS_SUFFIX = ".result.md.status.json";
const FALLBACK_STATUS_SUFFIX = ".status.json";
const MIRROR_MARKER = "[cospan 镜像]";
const DEFAULT_INTERVAL_MS = 3_000;
const DEFAULT_HISTORY_GRACE_MS = 30_000;
const DEFAULT_RESULT_MAX_CHARS = 4_000;
const MAX_SPEC_BYTES = 4 * 1024 * 1024;
const MAX_RESULT_BYTES = 64 * 1024;
const MAX_TEXT_PREVIEW = 220;
const DISPATCH_LOOKBACK_MS = 2_500;

const DONE_STATUSES = new Set([
  "done",
  "complete",
  "completed",
  "success",
  "succeeded",
  "ok",
  "passed",
]);
const RUNNING_STATUSES = new Set([
  "running",
  "queued",
  "pending",
  "started",
  "starting",
  "in_progress",
  "in-progress",
  "processing",
  "waiting",
  "working",
]);
const ERROR_STATUSES = new Set([
  "error",
  "failed",
  "failure",
  "crashed",
  "crash",
  "canceled",
  "cancelled",
  "timeout",
  "timed_out",
  "timed-out",
  "killed",
  "aborted",
  "interrupted",
]);

function parseIntervalMs(raw) {
  const parsed = Number.parseInt(String(raw ?? "").trim(), 10);
  if (!Number.isInteger(parsed) || parsed <= 0) return DEFAULT_INTERVAL_MS;
  return Math.min(Math.max(parsed, 50), 3_600_000);
}

function parseDisabled(raw) {
  if (raw === undefined || raw === null || raw === "") return false;
  return /^(0|false|off|no|disabled|disable)$/i.test(String(raw).trim());
}

function asString(value) {
  return typeof value === "string" ? value.trim() : "";
}

function firstString(...values) {
  for (const value of values) {
    const text = asString(value);
    if (text) return text;
  }
  return "";
}

function parseTimeMs(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value > 10_000_000_000 ? value : value * 1000;
  }
  const text = asString(value);
  if (!text) return 0;
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : 0;
}

function normalizeEngine(raw) {
  const value = asString(raw).replace(/^[@＠]/, "").toLowerCase();
  if (!value) return null;
  if (value === "codex" || value === "openai-codex") return "codex";
  if (value === "claude" || value === "cc" || value === "claude-code" || value === "克劳德") return "claude";
  if (value === "dsh" || value === "deepseek" || value === "deepseek-harness") return "dsh";
  if (value === "agy" || value === "antigravity" || value === "anti-gravity" || value === "反重力") {
    return "agy";
  }
  if (value === "gemini" || value === "gemini-web" || value === "gemini_web") {
    return "gemini_web";
  }
  return null;
}

function normalizeJobStatus(raw) {
  const value = asString(raw).toLowerCase().replace(/\s+/g, "_");
  if (!value) return null;
  if (DONE_STATUSES.has(value)) return "done";
  if (RUNNING_STATUSES.has(value)) return "running";
  if (ERROR_STATUSES.has(value)) return "error";
  return value;
}

function normalizeStatusText(raw) {
  const value = asString(raw).toLowerCase();
  if (!value) return null;
  if (/\b(done|completed?|success(?:ful)?|succeeded|passed)\b/.test(value)) return "done";
  if (/\b(running|queued|pending|started|starting|in[_-]?progress|processing|waiting)\b/.test(value)) {
    return "running";
  }
  if (/\b(error|failed?|crashed?|cancel+ed|timeout|timed[_-]?out|killed|aborted|interrupted)\b/.test(value)) {
    return "error";
  }
  return normalizeJobStatus(value);
}

function truncateText(value, limit) {
  const text = String(value ?? "").replace(/\r\n?/g, "\n").trim();
  if (text.length <= limit) return text;
  return `${text.slice(0, Math.max(0, limit - 12)).trimEnd()}\n\n…（已截断）`;
}

function oneLine(value, limit = MAX_TEXT_PREVIEW) {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  return text.length > limit ? `${text.slice(0, Math.max(0, limit - 1))}…` : text;
}

function contentHasJobId(content, jobId) {
  if (!content || !jobId) return false;
  const escaped = String(jobId).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^A-Za-z0-9_-])${escaped}([^A-Za-z0-9_-]|$)`).test(content);
}

function hashText(value) {
  let hash = 0x811c9dc5;
  const text = String(value ?? "");
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function formatTime(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  try {
    return new Date(ms).toISOString();
  } catch {
    return "";
  }
}

function formatDuration(startMs, endMs) {
  if (!Number.isFinite(startMs) || startMs <= 0) return "";
  const totalSeconds = Math.max(0, Math.floor(((Number.isFinite(endMs) ? endMs : Date.now()) - startMs) / 1000));
  if (totalSeconds < 60) return `${totalSeconds} 秒`;
  const minutes = Math.floor(totalSeconds / 60);
  if (minutes < 60) return `${minutes} 分 ${totalSeconds % 60} 秒`;
  const hours = Math.floor(minutes / 60);
  return `${hours} 小时 ${minutes % 60} 分`;
}

async function statFile(filePath) {
  try {
    const stat = await fsp.stat(filePath);
    if (!stat.isFile()) return null;
    return {
      path: filePath,
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      birthtimeMs: stat.birthtimeMs,
    };
  } catch {
    return null;
  }
}

function sameStat(a, b) {
  return Boolean(
    a &&
      b &&
      Math.abs(a.mtimeMs - b.mtimeMs) < 0.001 &&
      a.size === b.size
  );
}

function readJsonFile(filePath, maxBytes = MAX_SPEC_BYTES) {
  return fsp
    .stat(filePath)
    .then((stat) => {
      if (!stat.isFile() || stat.size > maxBytes) return null;
      return fsp.readFile(filePath, "utf8");
    })
    .then((text) => {
      if (!text) return null;
      try {
        return JSON.parse(text);
      } catch {
        return null;
      }
    })
    .catch(() => null);
}

function readTextHead(filePath, maxBytes = MAX_RESULT_BYTES) {
  return fsp
    .open(filePath, "r")
    .then(async (handle) => {
      try {
        const buffer = Buffer.alloc(maxBytes);
        const { bytesRead } = await handle.read(buffer, 0, maxBytes, 0);
        return buffer.subarray(0, bytesRead).toString("utf8");
      } finally {
        await handle.close().catch(() => {});
      }
    })
    .catch(() => "");
}

function activityPreview(activity) {
  if (!activity || typeof activity !== "object") return [];
  const tool = oneLine(activity.tool || activity.name || "tool", 80);
  const status = oneLine(activity.status || "", 40);
  const at = firstString(activity.updated_at, activity.updatedAt, activity.started_at, activity.startedAt);
  const head = `- \`${tool}\`${status ? ` · ${status}` : ""}${at ? ` · ${at}` : ""}`;
  const lines = [head];
  const input = oneLine(activity.input_preview || activity.inputPreview || "", 180);
  const output = oneLine(activity.output_preview || activity.outputPreview || "", 240);
  if (input) lines.push(`  - 输入：${input}`);
  if (output) lines.push(`  - 输出：${output}`);
  return lines;
}

function summarizeProgress(progress) {
  const data = progress && typeof progress === "object" ? progress : null;
  const phase = oneLine(data?.phase || "", 80);
  const lastEventAt = firstString(data?.last_event_at, data?.lastEventAt);
  const recent = Array.isArray(data?.recent_activities) ? data.recent_activities.slice(-3).reverse() : [];
  const activityLines = [];
  for (const item of recent) activityLines.push(...activityPreview(item));
  if (activityLines.length === 0) {
    const latestText = firstString(data?.latest_text?.text, data?.latestText?.text);
    if (latestText) activityLines.push(`- 最近输出：${oneLine(latestText, 300)}`);
  }
  return {
    phase,
    lastEventAt,
    activityLines,
    signature: hashText(JSON.stringify({ phase, lastEventAt, recent })),
  };
}

function resultStatusFromText(text) {
  if (!text) return null;
  const match = /^\s*Status:\s*([A-Za-z_-]+)\b/im.exec(text.slice(0, 2_000));
  return match ? normalizeStatusText(match[1]) : null;
}

function cwdKey(value) {
  const resolved = path.resolve(String(value || ""));
  return process.platform === "win32" || process.platform === "darwin"
    ? resolved.toLowerCase()
    : resolved;
}

function safeDirName(cwd) {
  const parsed = path.parse(cwd);
  const base = parsed.base || parsed.name || "workspace";
  return oneLine(base, 56).replace(/[\\/:*?"<>|]/g, "_") || "workspace";
}

async function isDirectory(target) {
  try {
    return (await fsp.stat(target)).isDirectory();
  } catch {
    return false;
  }
}

function isPidAlive(pid) {
  const num = Number(pid);
  if (!Number.isInteger(num) || num <= 0) return null;
  try {
    process.kill(num, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

function isHistoricalRunningStale({ spec, progress, progressStat, specStat, now = Date.now() }) {
  const pid = spec?.pid || spec?.worker_identity?.pid || spec?.target_pid;
  const alive = isPidAlive(pid);
  if (alive === false) return true;
  if (alive === true) return false;
  const freshestMs = Math.max(
    parseTimeMs(progress?.last_event_at ?? progress?.lastEventAt),
    progressStat?.mtimeMs || 0,
    specStat?.mtimeMs || 0
  );
  return !freshestMs || now - freshestMs > 5 * 60_000;
}

export class CospanWatcher {
  constructor({
    cospanHome,
    roomStore = null,
    eventBus = null,
    eventHub = null,
    fallbackCwd = process.cwd(),
    intervalMs,
    enabled,
    startupAt,
    startedAt,
    historyGraceMs = DEFAULT_HISTORY_GRACE_MS,
    resultGraceMs = 4_000,
    resultMaxChars = DEFAULT_RESULT_MAX_CHARS,
    onAgentState = null,
  } = {}) {
    const home = cospanHome || process.env.COSPAN_HOME || path.join(os.homedir(), ".cospan");
    this.cospanHome = path.resolve(String(home));
    this.roomStore = roomStore;
    this.eventBus = eventBus || eventHub || null;
    this.onAgentState = typeof onAgentState === "function" ? onAgentState : null;
    this.fallbackCwd = path.resolve(String(fallbackCwd || process.cwd()));
    this.intervalMs = parseIntervalMs(intervalMs ?? process.env.AGENTHUB_COSPAN_WATCH_MS);
    this.enabled =
      enabled === undefined
        ? !parseDisabled(process.env.AGENTHUB_COSPAN_WATCH)
        : Boolean(enabled);
    this.startupAt = Number.isFinite(startupAt)
      ? Number(startupAt)
      : Number.isFinite(startedAt)
        ? Number(startedAt)
        : Date.now();
    this.historyGraceMs = Math.max(0, Number(historyGraceMs) || 0);
    this.resultGraceMs = Math.max(0, Number(resultGraceMs) || 0);
    this.resultMaxChars = Math.min(
      20_000,
      Math.max(200, Number(resultMaxChars) || DEFAULT_RESULT_MAX_CHARS)
    );

    this.mirrors = new Map();
    this.ownedJobs = new Set();
    this.dispatchWindows = [];
    this._windowSeq = 0;
    this.jobCache = new Map();
    this.fileStates = new Map();
    this.scanPromise = null;
    this.timer = null;
    this.lastScanAt = null;
    this.scanCount = 0;
    this.scanErrors = 0;
    this.roomsCreated = 0;
    this.skippedHistory = 0;
    this.skippedOwned = 0;
    this.updates = 0;
    this.creations = 0;
    this.recovered = 0;
  }

  get trajectoriesRoot() {
    return path.join(this.cospanHome, "trajectories");
  }

  start() {
    if (!this.enabled) return false;
    if (this.timer) return true;
    void this.scanOnce().catch(() => {});
    this.timer = setInterval(() => {
      void this.scanOnce().catch(() => {});
    }, this.intervalMs);
    this.timer.unref?.();
    return true;
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async scanOnce() {
    if (!this.enabled) return this.getStats();
    if (this.scanPromise) return this.scanPromise;
    this.scanPromise = this._scan()
      .catch((err) => {
        if (err?.code !== "ENOENT") this.scanErrors += 1;
      })
      .finally(() => {
        this.scanCount += 1;
        this.lastScanAt = new Date().toISOString();
        this.scanPromise = null;
      });
    return this.scanPromise.then(() => this.getStats());
  }

  markOwnedJob(jobId) {
    const id = asString(jobId);
    if (!id) return false;
    const already = this.ownedJobs.has(id);
    this.ownedJobs.add(id);

    // A dispatch window should make this impossible, but if a task was mirrored
    // before its `[cospan] job ... started` line reached the Hub, retire the
    // mirror bubble instead of leaving a duplicate live mirror behind.
    const mirror = this.mirrors.get(id);
    if (mirror) {
      this.mirrors.delete(id);
      try {
        if (this.roomStore) {
          const updated = this.roomStore.updateMessage(mirror.roomId, mirror.agentMessageId, {
            content: `${MIRROR_MARKER} 该任务已确认为 Hub 自身派单，镜像已停用。`,
            status: "completed",
            completedAt: new Date().toISOString(),
          });
          this._broadcastMessage("update", mirror.roomId, updated);
        }
      } catch {
        // The room or message may have been removed by the operator.
      }
      this._notifyTerminal(mirror.engine);
    }
    return !already;
  }

  beginOwnedDispatch({ engine, cwd, now = Date.now() } = {}) {
    if (!this.enabled) return null;
    const token = `dispatch-${++this._windowSeq}`;
    this.dispatchWindows.push({
      id: token,
      engine: normalizeEngine(engine),
      cwd: cwdKey(cwd || this.fallbackCwd),
      since: Number(now) - DISPATCH_LOOKBACK_MS,
      createdJobId: null,
    });
    this._pruneDispatchWindows(Number(now));
    return token;
  }

  endOwnedDispatch(token) {
    if (!token) return;
    const index = this.dispatchWindows.findIndex((item) => item.id === token);
    if (index !== -1) this.dispatchWindows.splice(index, 1);
  }

  hasRunningMirror(engine) {
    const target = normalizeEngine(engine) || asString(engine);
    for (const mirror of this.mirrors.values()) {
      if (mirror.state === "running" && mirror.engine === target) return true;
    }
    return false;
  }

  runningSummary(engine) {
    const target = normalizeEngine(engine) || asString(engine);
    let latest = null;
    for (const mirror of this.mirrors.values()) {
      if (mirror.state !== "running" || mirror.engine !== target) continue;
      if (!latest || (mirror.updatedAt || 0) >= (latest.updatedAt || 0)) latest = mirror;
    }
    return latest?.summary || "";
  }

  getStats() {
    let running = 0;
    for (const mirror of this.mirrors.values()) {
      if (mirror.state === "running") running += 1;
    }
    return {
      enabled: this.enabled,
      running,
      mirroredCount: this.mirrors.size,
      roomsCreated: this.roomsCreated,
      creations: this.creations,
      updates: this.updates,
      recovered: this.recovered,
      skippedHistory: this.skippedHistory,
      skippedOwned: this.skippedOwned,
      scanCount: this.scanCount,
      scanErrors: this.scanErrors,
      lastScanAt: this.lastScanAt,
      intervalMs: this.intervalMs,
    };
  }

  async _scan() {
    if (!this.roomStore) return;
    let trajectories;
    try {
      trajectories = await fsp.readdir(this.trajectoriesRoot, { withFileTypes: true });
    } catch (err) {
      if (err?.code === "ENOENT" || err?.code === "ENOTDIR") return;
      throw err;
    }

    const seen = new Set();
    for (const entry of trajectories.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory()) continue;
      const jobsDir = path.join(this.trajectoriesRoot, entry.name, "jobs");
      let files;
      try {
        files = await fsp.readdir(jobsDir, { withFileTypes: true });
      } catch (err) {
        if (err?.code === "ENOENT" || err?.code === "ENOTDIR") continue;
        this.scanErrors += 1;
        continue;
      }

      for (const file of files.sort((a, b) => a.name.localeCompare(b.name))) {
        if (!file.isFile() || !file.name.endsWith(SPEC_SUFFIX)) continue;
        const stem = file.name.slice(0, -SPEC_SUFFIX.length);
        if (!stem || seen.has(stem)) continue;
        seen.add(stem);
        try {
          await this._considerJob({ stem, jobsDir, trajectory: entry.name });
        } catch {
          this.scanErrors += 1;
        }
      }
    }
  }

  async _considerJob({ stem, jobsDir, trajectory }) {
    const specStat = await statFile(path.join(jobsDir, `${stem}${SPEC_SUFFIX}`));
    if (!specStat) return;
    const progressStat = await statFile(path.join(jobsDir, `${stem}${PROGRESS_SUFFIX}`));
    const resultStat = await statFile(path.join(jobsDir, `${stem}${RESULT_SUFFIX}`));
    const primaryStatusStat = await statFile(path.join(jobsDir, `${stem}${STATUS_SUFFIX}`));
    const fallbackStatusStat = primaryStatusStat
      ? null
      : await statFile(path.join(jobsDir, `${stem}${FALLBACK_STATUS_SUFFIX}`));
    const statusStat = primaryStatusStat || fallbackStatusStat;

    this._rememberFile(specStat);
    this._rememberFile(progressStat);
    this._rememberFile(resultStat);
    this._rememberFile(statusStat);

    const stateKey = [
      this._statKey(specStat),
      this._statKey(progressStat),
      this._statKey(resultStat),
      this._statKey(statusStat),
    ].join("|");
    const cached = this.jobCache.get(stem);
    if (cached?.stateKey === stateKey) return;

    let spec = cached?.spec || null;
    if (!cached || !sameStat(cached.specStat, specStat)) {
      spec = await readJsonFile(specStat.path);
    }
    if (!spec || typeof spec !== "object") {
      this.jobCache.set(stem, {
        stateKey,
        specStat,
        ignored: true,
        reason: "invalid-spec",
      });
      return;
    }

    let status = cached?.statusData || null;
    if (!statusStat) {
      status = null;
    } else if (!cached || !sameStat(cached.statusStat, statusStat)) {
      status = await readJsonFile(statusStat.path, 512 * 1024);
    }

    let progress = cached?.progressData || null;
    if (!progressStat) {
      progress = null;
    } else if (!cached || !sameStat(cached.progressStat, progressStat)) {
      progress = await readJsonFile(progressStat.path, 2 * 1024 * 1024);
    }

    let resultText = cached?.resultText || "";
    if (!resultStat) {
      resultText = "";
    } else if (!cached || !sameStat(cached.resultStat, resultStat) || resultText === "") {
      resultText = await readTextHead(resultStat.path);
    }

    const id = firstString(spec.id, spec.job_id, spec.jobId, stem) || stem;
    const target = firstString(spec.target, spec.engine, spec.provider);
    const engine = normalizeEngine(target) || (target ? target.toLowerCase() : "dsh");
    const cwdValue = firstString(spec.cwd, spec.workspace, spec.root);
    const startedMs =
      parseTimeMs(spec.started_at ?? spec.startedAt ?? spec.created_at ?? spec.createdAt) ||
      parseTimeMs(progress?.started_at ?? progress?.startedAt) ||
      parseTimeMs(specStat.birthtimeMs) ||
      parseTimeMs(specStat.mtimeMs);
    const startedIso = formatTime(startedMs);

    const rawStatus = firstString(status?.status, status?.state, spec.status);
    let jobStatus = normalizeStatusText(rawStatus);
    const textStatus = resultStatusFromText(resultText);
    if (!jobStatus && textStatus) jobStatus = textStatus;
    if (!jobStatus && resultText.trim() && resultStat) {
      // cospan only creates result.md when the job reaches a terminal state.
      // The sidecar status file is preferred when present, but older jobs and
      // tests may only leave result.md behind.
      jobStatus = "done";
    }
    const running = !jobStatus || jobStatus === "running";
    const outcome = running ? "running" : jobStatus === "done" ? "completed" : "error";
    const finishedMs = parseTimeMs(status?.finished_at ?? status?.finishedAt) || 0;

    const cacheEntry = {
      stateKey,
      spec,
      specStat,
      statusStat,
      progressStat,
      resultStat,
      statusData: status,
      progressData: progress,
      resultText,
      id,
      engine,
      outcome,
      running,
      startedMs,
    };

    if (
      startedMs < this.startupAt - this.historyGraceMs &&
      (!running ||
        (!this.mirrors.has(id) &&
          isHistoricalRunningStale({ spec, progress, progressStat, specStat })))
    ) {
      this.skippedHistory += 1;
      cacheEntry.ignored = true;
      cacheEntry.reason = "history";
      this.jobCache.set(stem, cacheEntry);
      return;
    }

    if (this.ownedJobs.has(id)) {
      this.skippedOwned += 1;
      cacheEntry.ignored = true;
      cacheEntry.reason = "owned";
      this.jobCache.set(stem, cacheEntry);
      return;
    }

    const cwd = cwdValue ? path.resolve(cwdValue) : this.fallbackCwd;
    const task = {
      id,
      stem,
      engine,
      target: target || "unknown",
      cwd,
      cwdKey: cwdKey(cwd),
      startedMs,
      startedIso,
      finishedMs,
      prompt: oneLine(spec.prompt, 1_600),
      trajectory,
      spec,
    };

    if (!this.mirrors.has(id) && this._claimDispatchWindow(task)) {
      this.skippedOwned += 1;
      cacheEntry.ignored = true;
      cacheEntry.reason = "dispatch-window";
      this.jobCache.set(stem, cacheEntry);
      return;
    }

    let mirror = this.mirrors.get(id) || null;
    if (!mirror) {
      mirror = this._findMirrorInRooms(id);
      if (mirror) {
        this.mirrors.set(id, mirror);
        this.recovered += 1;
      }
    }

    if (!mirror && this._findOtherReference(id)) {
      this.ownedJobs.add(id);
      this.skippedOwned += 1;
      cacheEntry.ignored = true;
      cacheEntry.reason = "referenced-owned";
      this.jobCache.set(stem, cacheEntry);
      return;
    }

    const progressSummary = summarizeProgress(progress);
    const resultSummary = truncateText(resultText, this.resultMaxChars);
    const signature = hashText(
      JSON.stringify({
        outcome,
        jobStatus,
        phase: progressSummary.phase,
        lastEventAt: progressSummary.lastEventAt,
        progress: progressSummary.signature,
        result: resultSummary,
        reason: status?.reason ?? null,
        finishedMs,
      })
    );

    this.jobCache.set(stem, {
      ...cacheEntry,
      signature,
      task,
      progressSummary,
      resultSummary,
      mirror,
    });

    if (mirror?.lastSignature === signature) {
      this._refreshMirrorState(mirror, task, outcome, progressSummary);
      return;
    }

    try {
      await this._applyMirror({
        task,
        mirror,
        signature,
        outcome,
        jobStatus,
        progressSummary,
        resultSummary,
        status,
        finishedMs,
      });
    } catch {
      if (mirror) this.mirrors.delete(id);
      this.jobCache.delete(stem);
      throw new Error("mirror write failed");
    }
  }

  _claimDispatchWindow(task) {
    for (const window of this.dispatchWindows) {
      if (window.createdJobId) continue;
      if (window.engine && task.engine !== window.engine) continue;
      if (window.cwd && task.cwdKey !== window.cwd) continue;
      if (task.startedMs && task.startedMs < window.since) continue;
      window.createdJobId = task.id;
      this.ownedJobs.add(task.id);
      return true;
    }
    return false;
  }

  _pruneDispatchWindows(now) {
    const cutoff = now - 30 * 60_000;
    this.dispatchWindows = this.dispatchWindows.filter((item) => item.since >= cutoff);
  }

  _rememberFile(stat) {
    if (!stat) return;
    this.fileStates.set(stat.path, {
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      status: "seen",
    });
  }

  _statKey(stat) {
    return stat ? `${stat.mtimeMs}:${stat.size}` : "-";
  }

  _findMirrorInRooms(jobId) {
    const rooms = Array.isArray(this.roomStore?.rooms) ? this.roomStore.rooms : [];
    for (const room of rooms) {
      const messages = Array.isArray(room.messages) ? room.messages : [];
      for (const message of messages) {
        if (message?.role !== "user") continue;
        const content = String(message.content || "");
        if (!content.includes(MIRROR_MARKER) || !contentHasJobId(content, jobId)) continue;
        const agent = messages.find(
          (item) => item?.role === "agent" && item.replyToId === message.id
        );
        return {
          roomId: room.id,
          userMessageId: message.id,
          agentMessageId: agent?.id || null,
          engine: normalizeEngine(agent?.engine) || agent?.engine || "dsh",
          lastSignature: "",
          state: "running",
          summary: "",
          updatedAt: 0,
        };
      }
    }
    return null;
  }

  _findOtherReference(jobId) {
    const rooms = Array.isArray(this.roomStore?.rooms) ? this.roomStore.rooms : [];
    for (const room of rooms) {
      const messages = Array.isArray(room.messages) ? room.messages : [];
      for (const message of messages) {
        const content = String(message?.content || "");
        if (!content || content.includes(MIRROR_MARKER)) continue;
        if (contentHasJobId(content, jobId)) return true;
      }
    }
    return false;
  }

  async _applyMirror({
    task,
    mirror,
    signature,
    outcome,
    jobStatus,
    progressSummary,
    resultSummary,
    status,
    finishedMs,
  }) {
    const statusValue = outcome === "running" ? "pending" : outcome === "completed" ? "completed" : "error";
    const completedAt = outcome === "running" ? null : new Date(finishedMs || Date.now()).toISOString();
    const agentContent = this._buildAgentContent({
      task,
      outcome,
      jobStatus,
      progressSummary,
      resultSummary,
      status,
      finishedMs,
    });
    const summary = this._agentSummary(task, progressSummary, outcome);

    if (!mirror) {
      const room = await this._ensureRoom(task);
      if (!room) throw new Error("no room");
      const trigger = this.roomStore.appendMessages(room.id, [
        {
          role: "user",
          sender: "cospan-watcher",
          content: this._buildTriggerContent(task),
          status: "completed",
        },
      ])[0];
      this._broadcastMessage("append", room.id, trigger);
      const agent = this.roomStore.appendMessages(room.id, [
        {
          role: "agent",
          engine: task.engine,
          content: agentContent,
          replyToId: trigger.id,
          status: statusValue,
          completedAt,
        },
      ])[0];
      this._broadcastMessage("append", room.id, agent);
      this.mirrors.set(task.id, {
        roomId: room.id,
        userMessageId: trigger.id,
        agentMessageId: agent.id,
        lastSignature: signature,
        engine: task.engine,
        state: outcome,
        summary,
        updatedAt: Date.now(),
      });
      this.creations += 1;
      if (outcome === "running") this._notifyWorking(task.engine, summary);
      else this._notifyTerminal(task.engine);
      return;
    }

    let existing;
    try {
      existing = this.roomStore.findMessage(mirror.roomId, mirror.agentMessageId);
    } catch {
      existing = null;
    }
    if (!existing && !mirror.agentMessageId) {
      // Recovery after a restart where the trigger survived but the agent
      // bubble did not. Reuse the trigger instead of appending a second pair.
      const agent = this.roomStore.appendMessages(mirror.roomId, [
        {
          role: "agent",
          engine: task.engine,
          content: agentContent,
          replyToId: mirror.userMessageId || null,
          status: statusValue,
          completedAt,
        },
      ])[0];
      this._broadcastMessage("append", mirror.roomId, agent);
      mirror.agentMessageId = agent.id;
      mirror.lastSignature = signature;
      mirror.engine = task.engine;
      mirror.state = outcome;
      mirror.summary = summary;
      mirror.updatedAt = Date.now();
      this.mirrors.set(task.id, mirror);
      this.updates += 1;
      if (outcome === "running") this._notifyWorking(task.engine, summary);
      else this._notifyTerminal(task.engine);
      return;
    }
    if (!existing) {
      this.mirrors.delete(task.id);
      throw new Error("mirror message missing");
    }

    const updated = this.roomStore.updateMessage(mirror.roomId, mirror.agentMessageId, {
      content: agentContent,
      status: statusValue,
      completedAt,
    });
    this._broadcastMessage("update", mirror.roomId, updated);
    mirror.lastSignature = signature;
    mirror.engine = task.engine;
    mirror.state = outcome;
    mirror.summary = summary;
    mirror.updatedAt = Date.now();
    this.mirrors.set(task.id, mirror);
    this.updates += 1;
    if (outcome === "running") this._notifyWorking(task.engine, summary);
    else this._notifyTerminal(task.engine);
  }

  _refreshMirrorState(mirror, task, outcome, progressSummary) {
    mirror.engine = task.engine;
    mirror.state = outcome;
    mirror.updatedAt = Date.now();
    if (outcome === "running") {
      mirror.summary = this._agentSummary(task, progressSummary, outcome);
      this._notifyWorking(task.engine, mirror.summary);
    } else {
      this._notifyTerminal(task.engine);
    }
  }

  _notifyWorking(engine, summary) {
    if (!this.onAgentState) return;
    try {
      this.onAgentState(engine, "working", summary);
    } catch {
      // Agent HUD state is best-effort; a failure must never stop mirroring.
    }
  }

  _notifyTerminal(engine) {
    if (!this.onAgentState) return;
    if (this.hasRunningMirror(engine)) return;
    try {
      this.onAgentState(engine, "idle", "");
    } catch {
      // Best-effort only.
    }
  }

  _agentSummary(task, progressSummary, outcome) {
    if (outcome === "running") {
      return oneLine(
        `cospan 镜像 · ${task.engine} · ${progressSummary.phase || "运行中"} · ${task.id}`,
        180
      );
    }
    return oneLine(`cospan 镜像 · ${task.engine} · ${outcome} · ${task.id}`, 180);
  }

  _buildTriggerContent(task) {
    const lines = [
      `${MIRROR_MARKER} 发现未经过 47880 总指挥室的 cospan 任务`,
      "",
      `- 任务 ID：\`${task.id}\``,
      `- 目标引擎：\`${task.target}\`${task.engine ? ` → \`${task.engine}\`` : ""}`,
      `- 工作目录：\`${task.cwd}\``,
      `- 开始时间：${task.startedIso || "未知"}`,
      `- 轨迹：\`${task.trajectory}\``,
      "",
      "> 该任务绕过了 Hub 的可视化派单入口。watcher 只做只读镜像与审计，不会重放、修改或终止该任务。",
    ];
    if (task.prompt) {
      lines.push("", "**原始提示（截断）**", "", `> ${task.prompt.replace(/\n/g, "\n> ")}`);
    }
    return lines.join("\n");
  }

  _buildAgentContent({ task, outcome, jobStatus, progressSummary, resultSummary, status, finishedMs }) {
    const header =
      outcome === "running"
        ? `**🛰 cospan 镜像 · 运行中**`
        : outcome === "completed"
          ? `**✅ cospan 镜像 · 已完成**`
          : `**❌ cospan 镜像 · 失败**`;
    const lines = [
      header,
      "",
      `- 任务：\`${task.id}\``,
      `- 引擎：\`${task.engine}\``,
      `- 工作目录：\`${task.cwd}\``,
      `- 开始：${task.startedIso || "未知"}`,
    ];
    if (outcome === "running") {
      lines.push(`- 阶段：\`${progressSummary.phase || "未知"}\``);
      lines.push(`- 最近活跃：${progressSummary.lastEventAt || "暂无"}`);
      lines.push(`- 已运行：${formatDuration(task.startedMs, Date.now()) || "未知"}`);
      lines.push("", "**最近工具活动**");
      if (progressSummary.activityLines.length > 0) {
        lines.push(...progressSummary.activityLines);
      } else {
        lines.push("- 尚未产生 progress.json 活动记录");
      }
    } else {
      const resultLabel =
        outcome === "completed" ? "completed" : jobStatus && jobStatus !== "error" ? jobStatus : "error";
      lines.push(`- 结果：\`${resultLabel}\``);
      if (finishedMs) lines.push(`- 完成：${formatTime(finishedMs)}`);
      lines.push(`- 耗时：${formatDuration(task.startedMs, finishedMs || Date.now()) || "未知"}`);
      const reason = oneLine(status?.reason || status?.error || "", 500);
      if (reason) lines.push(`- 原因：${reason}`);
      lines.push("", "**结果摘要（result.md）**", "", resultSummary || "（result.md 为空）");
    }
    return lines.join("\n");
  }

  async _ensureRoom(task) {
    if (!this.roomStore) return null;
    const rawCwd = asString(task.cwd);
    const cwdExists = rawCwd ? await isDirectory(rawCwd) : false;
    if (!cwdExists) {
      // Never dump a task whose directory is missing into another project's room.
      const orphanName = "📁 未匹配目录 · cospan 镜像";
      const existingOrphan = this.roomStore
        .list()
        .find((room) => room?.name === orphanName);
      if (existingOrphan) return this.roomStore.get(existingOrphan.id) || existingOrphan;
      if (!(await isDirectory(this.fallbackCwd))) return null;
      const created = this.roomStore.create({ name: orphanName, cwd: this.fallbackCwd });
      this.roomsCreated += 1;
      this._broadcastRoom(created);
      return this.roomStore.get(created.id) || created;
    }

    const cwd = path.resolve(rawCwd);
    const key = cwdKey(cwd);
    const matches = this.roomStore
      .list()
      .filter((room) => room?.cwd && cwdKey(room.cwd) === key);
    if (matches.length > 0) {
      // When multiple rooms share the same project cwd (e.g. default room +
      // an active topic room), route to the most recently active room for that
      // exact cwd instead of always falling back to the oldest room.
      matches.sort((a, b) => {
        const ta = Date.parse(a?.updatedAt || a?.createdAt || "") || 0;
        const tb = Date.parse(b?.updatedAt || b?.createdAt || "") || 0;
        return tb - ta;
      });
      const chosen = matches[0];
      return this.roomStore.get(chosen.id) || chosen;
    }

    const name = oneLine(`📁 ${safeDirName(cwd)} · cospan 镜像`, 78);
    const created = this.roomStore.create({ name, cwd });
    this.roomsCreated += 1;
    this._broadcastRoom(created);
    return this.roomStore.get(created.id) || created;
  }

  _broadcastRoom(room) {
    this._broadcast("room_list", {
      type: "room_list",
      action: "created",
      room,
      roomId: room.id,
      source: "cospan-watcher",
      timestamp: new Date().toISOString(),
    });
  }

  _broadcastMessage(op, roomId, message) {
    let roomName = "";
    try {
      roomName = this.roomStore?.get?.(roomId)?.name || "";
    } catch {
      roomName = "";
    }
    this._broadcast("room_message", {
      type: "room_message",
      op,
      roomId,
      roomName,
      message,
      source: "cospan-watcher",
      timestamp: new Date().toISOString(),
    });
  }

  _broadcast(event, payload) {
    try {
      this.eventBus?.broadcastEvent?.(event, payload);
    } catch {
      // SSE fan-out is best-effort; stored room state remains authoritative.
    }
  }
}

export { MIRROR_MARKER };
export default CospanWatcher;
