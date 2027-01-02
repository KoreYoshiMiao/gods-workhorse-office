// Desktop agent bridge — dispatches prompts to the Gemini / Muse desktop apps via
// uia-driver.ps1 and collects results through a file-receipt protocol.
// Zero external npm dependencies; pure Node ESM.

import { execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DRIVER_SCRIPT = path.join(__dirname, "uia-driver.ps1");

export const DEFAULT_RECEIPTS_DIR = path.join(os.homedir(), ".agenthub-mesh", "receipts");
export const DEFAULT_GEMINI_PICTURES_DIR = process.env.GEMINI_IMAGES_DIR || path.resolve(__dirname, "../../pictures/gemini");
export const GEMINI_LAUNCH_ARGS = Object.freeze([
  "--force-renderer-accessibility",
  "--disable-features=CalculateNativeWinOcclusion",
  "--disable-backgrounding-occluded-windows",
]);

const VALID_TARGETS = new Set(["gemini", "muse"]);
const RECEIPT_MAX_AGE_DAYS = 7;
const DEFAULT_DOWNLOAD_TIMEOUT_MS = 15000;
const ALLOWED_MEDIA_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".mp4"]);
const INCOMPLETE_DOWNLOAD_EXTS = new Set([".crdownload", ".tmp", ".part"]);
const GEMINI_MEDIA_HINT_RE =
  /(?:生图|生成图片|生成一张|生成海报|画一张|画一幅|绘制|出图|配图|插画|海报|壁纸|头像|生视频|生成视频|生成一段视频|制作视频|做个视频|短视频|动画视频|veo|imagen|nano\s*banana|generate\s+(?:an?\s+)?(?:image|picture|photo|illustration|poster|video|clip|animation)|create\s+(?:an?\s+)?(?:image|picture|photo|video|clip)|draw\s+(?:an?\s+)?(?:image|picture)|已生成(?:图片|视频|图像|海报|插画)|图片已生成|视频已生成)/i;

// ---------- per-target mutex + short global UIA focus/clipboard mutex ----------
const targetLocks = new Map();
let globalUiaTail = Promise.resolve();

async function acquireGlobalUiaLock() {
  const previous = globalUiaTail;
  let releaseNext;
  const next = new Promise((resolve) => {
    releaseNext = resolve;
  });
  globalUiaTail = previous.then(() => next);
  await previous;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    releaseNext();
  };
}

async function acquireTargetLock(target) {
  const previous = targetLocks.get(target) || Promise.resolve();
  let releaseNext;
  const next = new Promise((resolve) => {
    releaseNext = resolve;
  });
  const tail = previous.then(() => next);
  targetLocks.set(target, tail);
  // Wait until every earlier holder has released.
  await previous;
  return () => {
    releaseNext();
    if (targetLocks.get(target) === tail) {
      targetLocks.delete(target);
    }
  };
}

// ---------- default driver runner ----------
function defaultDriverRunner(action, target, promptFile, options = {}) {
  return new Promise((resolve, reject) => {
    const args = [
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      DRIVER_SCRIPT,
      "-Action",
      action,
      "-Target",
      target,
    ];
    if (promptFile) args.push("-PromptFile", promptFile);
    if (action === "inject" && options && typeof options === "object") {
      if (options.newChat === true) args.push("-NewChat");
      if (options.model) args.push("-Model", String(options.model));
      if (options.taskMode) args.push("-TaskMode", String(options.taskMode));
    }
    const driverTimeoutMs = action === "inject" ? 90000 : 45000;
    execFile(
      "powershell.exe",
      args,
      { windowsHide: true, timeout: driverTimeoutMs, encoding: "utf8" },
      (err, stdout, stderr) => {
        if (err) {
          const detail = String(stderr || err.message || "").trim();
          const timeoutPrefix =
            err.killed || err.signal === "SIGTERM" ? `timed out after ${driverTimeoutMs}ms; ` : "";
          return reject(
            new Error(`uia-driver ${action}(${target}) failed: ${timeoutPrefix}${detail || err.message}`)
          );
        }
        const lines = String(stdout || "")
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        const lastLine = lines.length ? lines[lines.length - 1] : "";
        try {
          return resolve(JSON.parse(lastLine));
        } catch (parseErr) {
          return reject(
            new Error(
              `uia-driver ${action}(${target}) returned invalid JSON: ${lastLine.slice(0, 200)} (${parseErr.message})`
            )
          );
        }
      }
    );
  });
}

function safeTaskId(target) {
  const t = String(target || "unknown").toLowerCase().replace(/[^a-z0-9]/g, "") || "unknown";
  return `dt_${t}_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---------- receipts pruning ----------
const PRUNABLE_PATTERNS = [".receipt.json", ".prompt.md", ".inject.txt"];

export function pruneOldReceipts(receiptsDir, maxAgeDays = RECEIPT_MAX_AGE_DAYS) {
  const dir = receiptsDir || DEFAULT_RECEIPTS_DIR;
  const result = { removed: [], scanned: 0 };
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return result;
  }
  const maxAgeMs = Number(maxAgeDays) * 24 * 60 * 60 * 1000;
  const cutoff = Date.now() - (Number.isFinite(maxAgeMs) && maxAgeMs > 0 ? maxAgeMs : 0);
  if (!Number.isFinite(maxAgeMs) || maxAgeMs <= 0) return result;
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const name = entry.name;
    if (!PRUNABLE_PATTERNS.some((suffix) => name.endsWith(suffix))) continue;
    result.scanned += 1;
    const full = path.join(dir, name);
    try {
      const stat = fs.statSync(full);
      if (stat.mtimeMs < cutoff) {
        fs.unlinkSync(full);
        result.removed.push(full);
      }
    } catch {
      // Ignore race/missing files.
    }
  }
  return result;
}

// ---------- status ----------
export async function getDesktopBridgeStatus({ targets = ["gemini", "muse"], driverRunner = defaultDriverRunner } = {}) {
  const runner = typeof driverRunner === "function" ? driverRunner : defaultDriverRunner;
  const entries = await Promise.all(
    targets.map(async (target) => {
      const t = String(target || "").toLowerCase();
      if (!VALID_TARGETS.has(t)) {
        return [t, { ok: false, target: t, running: false, error: `unknown target: ${t}` }];
      }
      try {
        const res = await runner("status", t);
        return [t, res && typeof res === "object" ? res : { ok: false, target: t, running: false, error: "empty status response" }];
      } catch (err) {
        return [t, { ok: false, target: t, running: false, error: err?.message || String(err) }];
      }
    })
  );
  return Object.fromEntries(entries);
}

// ---------- prompt wrapping ----------
function buildPromptPayload({ taskId, target, prompt, workspace, traceId, hopCount, receiptPath, promptFilePath, maxInlineChars, inboxTaskId = "" }) {
  const fullPrompt = String(prompt ?? "");
  const overflow = fullPrompt.length > maxInlineChars || (target === "gemini" && /\r?\n/.test(fullPrompt));
  const mcpHandle =
    target === "gemini"
      ? String(process.env.AGENTHUB_GEMINI_MCP_HANDLE || "@Agenthub Mesh Remote Gateway").trim()
      : "";
  const connectorLabel = target === "gemini" ? "Agenthub Mesh Remote Gateway" : "办公室远程 MCP 网关";
  const museCapabilityNote =
    target === "muse"
      ? "【本机实操说明】你已通过办公室远程 MCP 网关接入 61 个本机工程工具（read_file/edit_file/write_file/batch_edit/run_shell/run_checks/git_inspect 等），且当前 workspace 目录已授权在远程网关白名单中；请直接用远程 MCP 工具在 workspace 内读写本机代码并执行命令，不要用 Windows 节点 files.write，也不要以“云端无法改本机/无本机终端”为由拒单或要求转派其他引擎。"
      : "";
  const receiptRule =
    target === "muse" && inboxTaskId
      ? `【回执方式（仅针对回执本身：严禁调用 Windows 节点 files.write 写 .receipt.json）】完成后务必调用办公室远程 MCP 网关的 office_complete_inbox 工具（参数：taskId="${inboxTaskId}", status="done"|"error", summary=简短结果字符串, filesChanged=[], nextSteps=[]）回传结果；任务本身的代码修改与命令验证请正常调用远程 MCP 网关的 edit_file/write_file/run_shell。`
      : `【必须执行的回执协议】完成后务必调用 ${connectorLabel} 的 write_file 工具（参数：filePath="${receiptPath}", content=合法JSON字符串, append=false），` +
        `JSON 字段：{ "taskId": "${taskId}", "status": "done" | "error", "summary": string, "filesChanged": string[], "nextSteps": string[] }（taskId 必须一致，不要加 markdown 代码块）。`;

  if (overflow) {
    // Keep UIA SetValue strictly single-line (matches upstream ask-gemini-mcp.mjs) to avoid WebView2 truncation.
    const parts = [];
    if (mcpHandle) parts.push(mcpHandle);
    parts.push(`[agenthub-mesh desktop task] taskId=${taskId} target=${target}`);
    if (workspace) parts.push(`workspace=${workspace}`);
    parts.push(`traceId=${traceId ?? "(none)"} hopCount=${hopCount ?? 0}`);
    parts.push(`请立即调用 ${connectorLabel} 的 read_file 读取完整任务书：${promptFilePath}，严格按其中内容执行。`);
    if (museCapabilityNote) parts.push(museCapabilityNote);
    parts.push(receiptRule);
    return { text: parts.join(" "), overflow: true };
  }

  const parts = [];
  if (mcpHandle) parts.push(mcpHandle);
  parts.push(`[agenthub-mesh desktop task] taskId=${taskId} target=${target}`);
  if (workspace) parts.push(`workspace=${workspace}`);
  parts.push(`traceId=${traceId ?? "(none)"} hopCount=${hopCount ?? 0}`);
  parts.push(`任务：${fullPrompt.replace(/\s*\r?\n\s*/g, " ").trim()}`);
  if (museCapabilityNote) parts.push(museCapabilityNote);
  parts.push(receiptRule);
  return { text: parts.join(" "), overflow: false };
}

// ---------- dispatch ----------
export function isMuseTrayOffline() {
  try {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    const logPath = path.join(
      localAppData,
      "Packages",
      "Facebook.Muse_8xx8rvfyw5nnt",
      "LocalState",
      "logs",
      "debug.jsonl"
    );
    const stat = fs.statSync(logPath);
    const readSize = Math.min(stat.size, 32 * 1024);
    if (readSize <= 0) return false;
    const buf = Buffer.alloc(readSize);
    const fd = fs.openSync(logPath, "r");
    try {
      fs.readSync(fd, buf, 0, readSize, stat.size - readSize);
    } finally {
      fs.closeSync(fd);
    }
    const text = buf.toString("utf8");
    const re = /app\/tray_state_changed state=(offline|normal)/g;
    let lastState = null;
    let m;
    while ((m = re.exec(text)) !== null) {
      lastState = m[1];
    }
    return lastState === "offline";
  } catch {
    return false;
  }
}

export function launchDesktopApp(target) {
  const t = String(target || "").toLowerCase();
  if (process.platform !== "win32") {
    return { ok: false, launched: false, error: "launchDesktopApp is Windows-only" };
  }
  if (t === "gemini") {
    const exe = findGeminiExe();
    if (!exe || !fs.existsSync(exe)) {
      return { ok: false, launched: false, error: "Gemini.exe not found" };
    }
    const child = spawn(exe, [...GEMINI_LAUNCH_ARGS], {
      detached: true,
      stdio: "ignore",
      windowsHide: false,
    });
    child.on("error", () => {});
    child.unref?.();
    return { ok: true, launched: true, target: t, exePath: exe };
  }
  if (t === "muse") {
    const child = spawn(
      "explorer.exe",
      ["shell:AppsFolder\\Facebook.Muse_8xx8rvfyw5nnt!App"],
      { detached: true, stdio: "ignore", windowsHide: false }
    );
    child.on("error", () => {});
    child.unref?.();
    return { ok: true, launched: true, target: t, appId: "Facebook.Muse_8xx8rvfyw5nnt!App" };
  }
  return { ok: false, launched: false, error: `unknown target: ${t}` };
}

export async function ensureDesktopAppReady({
  target,
  autoLaunch = true,
  launchWaitMs = 25000,
  pollIntervalMs = 1000,
  driverRunner,
  launcher,
  relauncher,
  museOfflineChecker,
} = {}) {
  const t = String(target || "").toLowerCase();
  if (!VALID_TARGETS.has(t)) {
    return { ok: false, target: t, status: null, launched: false, woke: false, error: `unknown target: ${t}` };
  }
  const runner = typeof driverRunner === "function" ? driverRunner : defaultDriverRunner;
  const doLaunch = typeof launcher === "function" ? launcher : launchDesktopApp;
  // Guard against real taskkill during mocked unit tests when relauncher is omitted.
  const doRelaunch =
    typeof relauncher === "function"
      ? relauncher
      : driverRunner || launcher
        ? null
        : relaunchGeminiWithAccessibility;
  const checkMuseOffline =
    typeof museOfflineChecker === "function"
      ? museOfflineChecker
      : driverRunner || launcher
        ? () => false
        : isMuseTrayOffline;
  const isReady = (st, requireUia = false) =>
    Boolean(
      st &&
        st.ok !== false &&
        st.running === true &&
        st.hidden !== true &&
        (t === "gemini"
          ? !requireUia || (st.uiaActive === true && st.inputFound === true)
          : st.inputFound !== false)
    );

  let launched = false;
  let woke = false;
  let statusRes;
  try {
    statusRes = await runner("status", t);
  } catch (err) {
    return { ok: false, target: t, status: null, launched, woke, error: `status check failed: ${err?.message || String(err)}` };
  }

  if (!statusRes || statusRes.ok === false || statusRes.running === false) {
    if (statusRes && statusRes.ok === false) {
      return { ok: false, target: t, status: statusRes, launched, woke, error: statusRes.error || "status check returned ok:false" };
    }
    if (!autoLaunch) {
      return { ok: false, target: t, status: statusRes, launched, woke, error: statusRes?.error || "target app is not running on desktop" };
    }
    const launchRes = await Promise.resolve().then(() => doLaunch(t));
    if (launchRes && launchRes.ok === false) {
      return { ok: false, target: t, status: statusRes, launched, woke, error: launchRes.error || "failed to launch target app" };
    }
    launched = true;
    let geminiHiddenTicks = 0;
    const deadline = Date.now() + Math.max(50, launchWaitMs);
    while (Date.now() < deadline) {
      await sleep(pollIntervalMs);
      try {
        statusRes = await runner("status", t);
        if (isReady(statusRes, t === "gemini")) break;
        if (t === "gemini" && statusRes && statusRes.running === true && statusRes.uiaActive === false && !woke) {
          geminiHiddenTicks += 1;
          if (geminiHiddenTicks >= 3) {
            try {
              await runner("wake", t);
              woke = true;
            } catch {
              // non-fatal, continue polling
            }
          }
        }
      } catch {
        // retry until deadline
      }
    }
    if (!isReady(statusRes, t === "gemini")) {
      return { ok: false, target: t, status: statusRes, launched, woke, error: `target app did not become ready within ${launchWaitMs}ms` };
    }
  }

  const museOffline = t === "muse" && checkMuseOffline();
  const needsWake = Boolean(
    statusRes.minimized ||
      statusRes.hidden ||
      (t === "gemini" && !statusRes.uiaActive) ||
      (t === "muse" && (statusRes.inputFound === false || museOffline))
  );
  if (needsWake) {
    try {
      await runner("wake", t);
      woke = true;
    } catch {
      // non-fatal, continue polling
    }
    const wakeDeadline = Date.now() + Math.min(15000, Math.max(50, launchWaitMs));
    while (Date.now() < wakeDeadline) {
      await sleep(pollIntervalMs);
      try {
        statusRes = await runner("status", t);
        if (isReady(statusRes, t === "gemini") && !(t === "muse" && checkMuseOffline())) break;
      } catch {
        // retry
      }
    }
  }

  // Auto-heal Gemini desktop when an auto-update restarted it without --force-renderer-accessibility.
  if (
    t === "gemini" &&
    autoLaunch &&
    typeof doRelaunch === "function" &&
    statusRes &&
    statusRes.ok !== false &&
    statusRes.running === true &&
    statusRes.uiaActive === false &&
    statusRes.inputFound === false &&
    !statusRes.generating
  ) {
    try {
      const relRes = await Promise.resolve().then(() => doRelaunch());
      if (relRes && relRes.ok !== false) {
        launched = true;
        const relDeadline = Date.now() + Math.max(50, launchWaitMs);
        while (Date.now() < relDeadline) {
          await sleep(pollIntervalMs);
          try {
            statusRes = await runner("status", t);
            if (isReady(statusRes, true)) break;
          } catch {
            // retry until deadline
          }
        }
      }
    } catch {
      // non-fatal; fall back to whatever statusRes we have
    }
  }

  return { ok: Boolean(statusRes && statusRes.ok !== false && statusRes.running === true), target: t, status: statusRes, launched, woke };
}

export async function dispatchToDesktopAgent({
  target,
  prompt,
  workspace,
  timeoutMs = 150000,
  extendWhileGenerating = timeoutMs >= 30000,
  maxTimeoutMs = Math.max(timeoutMs * 2, timeoutMs + 300000),
  pollIntervalMs = 800,
  traceId,
  hopCount = 0,
  receiptsDir,
  driverRunner,
  launcher,
  relauncher,
  museOfflineChecker,
  autoLaunch = true,
  launchWaitMs = 25000,
  maxInlineChars = 900,
  newChat = target && String(target).toLowerCase() === "gemini" ? true : false,
  model = "",
  taskMode = target && String(target).toLowerCase() === "gemini" ? "task" : "",
  inboxTaskId = "",
  onTaskCreated = null,
  downloadMedia,
  downloadsDir = path.join(os.homedir(), "Downloads"),
  picturesDir = DEFAULT_GEMINI_PICTURES_DIR,
  downloadTimeoutMs = DEFAULT_DOWNLOAD_TIMEOUT_MS,
} = {}) {
  const t = String(target || "").toLowerCase();
  if (!VALID_TARGETS.has(t)) {
    return {
      ok: false,
      target: t,
      running: false,
      fallbackSuggested: true,
      error: `unknown target: ${t}`,
    };
  }
  const runner = typeof driverRunner === "function" ? driverRunner : defaultDriverRunner;
  const dir = receiptsDir || DEFAULT_RECEIPTS_DIR;
  const startedAt = Date.now();
  const taskId = safeTaskId(t);
  const receiptPath = path.join(dir, `${taskId}.receipt.json`);
  const promptFilePath = path.join(dir, `${taskId}.prompt.md`);
  const injectPath = path.join(dir, `${taskId}.inject.txt`);

  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (err) {
    return {
      ok: false,
      target: t,
      running: false,
      fallbackSuggested: true,
      taskId,
      mode: "unavailable",
      receiptPath,
      durationMs: Date.now() - startedAt,
      error: `receipts dir unavailable: ${err?.message || err}`,
    };
  }

  // Prune old artifacts at start (non-fatal).
  try {
    pruneOldReceipts(dir, RECEIPT_MAX_AGE_DAYS);
  } catch {
    // ignore
  }

  // Per-target mutex: only one dispatch per target at a time; different targets run in parallel.
  const release = await acquireTargetLock(t);
  try {
    let mode = "uia";
    let injectRes;
    // Serialize ONLY the short focus/clipboard window across targets so receipt polling remains fully parallel.
    const releaseUia = await acquireGlobalUiaLock();
    try {
      // 1) Pre-flight status check + auto-launch / auto-wake / Gemini UIA auto-heal.
      const readyRes = await ensureDesktopAppReady({
        target: t,
        autoLaunch,
        launchWaitMs,
        pollIntervalMs: Math.min(1000, Math.max(20, pollIntervalMs)),
        driverRunner: runner,
        launcher,
        relauncher,
        museOfflineChecker,
      });
      const statusRes = readyRes.status;
      if (!readyRes.ok || !statusRes || statusRes.ok === false || statusRes.running === false) {
        const errMsg = readyRes.error || statusRes?.error || "target app is not running on desktop";
        return {
          ok: false,
          target: t,
          running: Boolean(statusRes && statusRes.running === true),
          fallbackSuggested: true,
          launched: readyRes.launched,
          woke: readyRes.woke,
          taskId,
          mode: statusRes?.mode || mode,
          receiptPath,
          durationMs: Date.now() - startedAt,
          error: errMsg,
        };
      }
      mode = statusRes.mode || mode;

      // 2) Prepare prompt files.
      const { text: injectText, overflow } = buildPromptPayload({
        taskId,
        target: t,
        prompt,
        workspace,
        traceId,
        hopCount,
        receiptPath,
        promptFilePath,
        maxInlineChars,
        inboxTaskId,
      });
      if (overflow) {
        try {
          await fsp.writeFile(promptFilePath, String(prompt ?? ""), "utf8");
        } catch (err) {
          return {
            ok: false,
            target: t,
            running: true,
            fallbackSuggested: true,
            taskId,
            mode,
            receiptPath,
            durationMs: Date.now() - startedAt,
            error: `failed to write prompt file: ${err?.message || err}`,
          };
        }
      }
      try {
        await fsp.writeFile(injectPath, injectText, "utf8");
      } catch (err) {
        return {
          ok: false,
          target: t,
          running: true,
          fallbackSuggested: true,
          taskId,
          mode,
          receiptPath,
          durationMs: Date.now() - startedAt,
          error: `failed to write inject file: ${err?.message || err}`,
        };
      }

      // 3) Notify caller before inject so inbox receiptPath alignment has zero race.
      if (typeof onTaskCreated === "function") {
        try {
          await onTaskCreated({ taskId, receiptPath });
        } catch {
          // Non-fatal hook failure must not block dispatch.
        }
      }

      // 4) Inject via driver while holding the short global UIA focus/clipboard lock.
      try {
        injectRes = await runner("inject", t, injectPath, { newChat, model, taskMode });
      } catch (err) {
        return {
          ok: false,
          target: t,
          running: true,
          fallbackSuggested: true,
          taskId,
          mode,
          receiptPath,
          durationMs: Date.now() - startedAt,
          error: `inject failed: ${err?.message || String(err)}`,
        };
      }
    } finally {
      releaseUia();
    }
    if (!injectRes || injectRes.ok === false || injectRes.injected === false) {
      return {
        ok: false,
        target: t,
        running: true,
        fallbackSuggested: true,
        taskId,
        mode: injectRes?.mode || mode,
        receiptPath,
        durationMs: Date.now() - startedAt,
        error: injectRes?.error || "inject returned not ok",
      };
    }
    mode = injectRes.mode || mode;

    // 4) Poll for receipt.
    let deadline = startedAt + timeoutMs;
    const hardDeadline = startedAt + Math.max(timeoutMs, Number(maxTimeoutMs) || timeoutMs);
    const interval = Math.max(10, Number(pollIntervalMs) || 800);
    let lastRaw = "";
    let lastError = "";
    while (true) {
      let raw = null;
      try {
        raw = await fsp.readFile(receiptPath, "utf8");
      } catch {
        raw = null;
      }
      if (raw !== null && raw !== lastRaw) { /* changed */ lastRaw = raw; }
      if (raw) {
        let parsed = null;
        try {
          parsed = JSON.parse(raw);
        } catch (parseErr) {
          // Tolerate half-written JSON and retry on the next tick.
          lastError = `incomplete receipt JSON: ${parseErr.message}`;
          parsed = null;
        }
        const expectedIds = new Set([taskId]);
        if (inboxTaskId) expectedIds.add(String(inboxTaskId));
        if (parsed && typeof parsed === "object" && expectedIds.has(parsed.taskId)) {
          const status = parsed.status === "error" ? "error" : "done";
          const result = {
            ok: status !== "error",
            taskId,
            target: t,
            mode,
            status,
            summary: typeof parsed.summary === "string" ? parsed.summary : "",
            filesChanged: normalizeList(parsed.filesChanged),
            nextSteps: normalizeList(parsed.nextSteps),
            mediaPaths: [],
            receiptPath,
            durationMs: Date.now() - startedAt,
          };
          if (t === "gemini" && status === "done" && shouldAutoDownloadGeminiMedia(prompt, result.summary, downloadMedia)) {
            const archived = await collectGeminiDownloadedMedia({
              runner,
              downloadsDir,
              picturesDir,
              downloadTimeoutMs,
              pollIntervalMs,
            });
            if (archived.length > 0) {
              result.mediaPaths = archived;
              const mediaNote = `[已自动落盘 Gemini 媒体] ${archived.join(", ")}`;
              result.summary = result.summary ? `${result.summary}\n${mediaNote}` : mediaNote;
            }
          }
          result.durationMs = Date.now() - startedAt;
          finishPrune(dir);
          return result;
        }
        if (parsed && typeof parsed === "object" && parsed.taskId && parsed.taskId !== taskId) {
          lastError = `receipt taskId mismatch (expected ${taskId}, got ${parsed.taskId})`;
        }
      }
      const now = Date.now();
      let remaining = deadline - now;
      if (remaining <= 0) {
        if (extendWhileGenerating && now < hardDeadline) {
          let active = false;
          try {
            const st = await runner("status", t);
            active = Boolean(st && st.generating === true);
          } catch {
            active = false;
          }
          if (active) {
            deadline = Math.min(hardDeadline, Date.now() + Math.min(60000, Math.max(timeoutMs, 1000)));
            remaining = deadline - Date.now();
          }
        }
        if (remaining <= 0) break;
      }
      await sleep(Math.min(interval, remaining));
    }

    finishPrune(dir);
    return {
      ok: false,
      injected: true,
      timedOut: true,
      fallbackSuggested: true,
      taskId,
      target: t,
      mode,
      receiptPath,
      durationMs: Date.now() - startedAt,
      error: `timed out after ${Date.now() - startedAt}ms waiting for receipt${lastError ? ` (${lastError})` : ""}`,
    };
  } finally {
    release();
    if (!receiptPath) {
      // no-op
    }
  }
}

function finishPrune(dir) {
  try {
    pruneOldReceipts(dir, RECEIPT_MAX_AGE_DAYS);
  } catch {
    // ignore
  }
}

function normalizeList(value) {
  if (Array.isArray(value)) return value.map((v) => String(v));
  if (value === undefined || value === null) return [];
  return [String(value)];
}

function shouldAutoDownloadGeminiMedia(prompt, summary, downloadMedia) {
  if (downloadMedia === true) return true;
  if (downloadMedia === false) return false;
  const combined = `${String(prompt || "")}\n${String(summary || "")}`;
  return GEMINI_MEDIA_HINT_RE.test(combined);
}

function readDirFilesSafe(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name);
  } catch {
    return [];
  }
}

async function moveFileWithFallback(src, dest) {
  try {
    await fsp.rename(src, dest);
  } catch (err) {
    if (err && err.code === "EXDEV") {
      await fsp.copyFile(src, dest);
      await fsp.unlink(src);
      return;
    }
    throw err;
  }
}

function uniqueArchivePath(picturesDir, fileName) {
  const initial = path.join(picturesDir, fileName);
  if (!fs.existsSync(initial)) return initial;
  const parsed = path.parse(fileName);
  const stamp = Date.now();
  let candidate = path.join(picturesDir, `${parsed.name}_${stamp}${parsed.ext}`);
  let seq = 1;
  while (fs.existsSync(candidate)) {
    candidate = path.join(picturesDir, `${parsed.name}_${stamp}_${seq}${parsed.ext}`);
    seq += 1;
  }
  return candidate;
}

async function collectGeminiDownloadedMedia({
  runner,
  downloadsDir,
  picturesDir,
  downloadTimeoutMs = DEFAULT_DOWNLOAD_TIMEOUT_MS,
  pollIntervalMs = 300,
}) {
  const dlDir = downloadsDir || path.join(os.homedir(), "Downloads");
  const picDir = picturesDir || DEFAULT_GEMINI_PICTURES_DIR;
  const beforeFiles = new Set(readDirFilesSafe(dlDir));

  let dlRes;
  try {
    dlRes = await runner("download_media", "gemini");
  } catch {
    return [];
  }
  if (!dlRes || dlRes.ok === false || dlRes.clicked === false) {
    return [];
  }

  const maxWait = Math.max(50, Number(downloadTimeoutMs) || DEFAULT_DOWNLOAD_TIMEOUT_MS);
  const stepMs = Math.min(300, Math.max(15, Number(pollIntervalMs) || 200));
  const deadline = Date.now() + maxWait;

  const scanCompleted = () => {
    const current = readDirFilesSafe(dlDir);
    const hasIncomplete = current.some((name) => {
      if (beforeFiles.has(name)) return false;
      const ext = path.extname(name).toLowerCase();
      return INCOMPLETE_DOWNLOAD_EXTS.has(ext);
    });
    const ready = [];
    for (const name of current) {
      if (beforeFiles.has(name)) continue;
      const ext = path.extname(name).toLowerCase();
      if (INCOMPLETE_DOWNLOAD_EXTS.has(ext)) continue;
      if (!ALLOWED_MEDIA_EXTS.has(ext)) continue;
      const full = path.join(dlDir, name);
      try {
        const st = fs.statSync(full);
        if (st.isFile() && st.size > 0) {
          ready.push({ name, full, mtimeMs: st.mtimeMs });
        }
      } catch {
        // file may be transient
      }
    }
    return { ready, hasIncomplete };
  };

  let readyFiles = [];
  while (true) {
    const { ready, hasIncomplete } = scanCompleted();
    if (ready.length > 0 && !hasIncomplete) {
      readyFiles = ready;
      break;
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      readyFiles = ready;
      break;
    }
    await sleep(Math.min(stepMs, remaining));
  }

  if (readyFiles.length === 0) return [];

  try {
    fs.mkdirSync(picDir, { recursive: true });
  } catch {
    return [];
  }

  readyFiles.sort((a, b) => a.mtimeMs - b.mtimeMs || a.name.localeCompare(b.name));
  const archived = [];
  for (const item of readyFiles) {
    const dest = uniqueArchivePath(picDir, item.name);
    try {
      await moveFileWithFallback(item.full, dest);
      archived.push(path.resolve(dest));
    } catch {
      // ignore individual move failure
    }
  }
  return archived;
}

// ---------- Gemini relaunch with accessibility ----------
export async function relaunchGeminiWithAccessibility({ exePath } = {}) {
  if (process.platform !== "win32") {
    return { ok: false, launched: false, error: "relaunchGeminiWithAccessibility is Windows-only" };
  }
  const candidate = exePath ? String(exePath) : findGeminiExe();
  if (!candidate || !fs.existsSync(candidate)) {
    return { ok: false, launched: false, error: "Gemini.exe not found; please pass exePath" };
  }
  // Stop existing Gemini processes (best effort) before relaunching with the flag.
  await runQuiet("taskkill", ["/IM", "Gemini.exe", "/F"]).catch(() => {});
  await sleep(300);
  const args = [...GEMINI_LAUNCH_ARGS];
  // spawn + stdio ignore + detached + unref: never wait on the child's pipes closing.
  const child = spawn(candidate, args, {
    detached: true,
    stdio: "ignore",
    windowsHide: false,
  });
  child.on("error", () => {});
  child.unref?.();
  return { ok: true, launched: true, exePath: candidate, args };
}

function findGeminiExe() {
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  const base = path.join(localAppData, "Google", "Gemini");
  const candidates = [];
  // app-* version directories, newest (highest version) first.
  try {
    for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (!/^app-/i.test(entry.name)) continue;
      const exe = path.join(base, entry.name, "Gemini.exe");
      if (fs.existsSync(exe)) candidates.push({ exe, version: entry.name });
    }
  } catch {
    // ignore
  }
  if (candidates.length) {
    candidates.sort((a, b) => versionScore(b.version) - versionScore(a.version));
    return candidates[0].exe;
  }
  const direct = path.join(base, "Gemini.exe");
  if (fs.existsSync(direct)) return direct;
  return null;
}

function versionScore(name) {
  const m = String(name).match(/(\d+(?:\.\d+)*)/);
  if (!m) return 0;
  return Number(m[1].split(".").map((n) => n.padStart(6, "0")).slice(0, 4).join("")) || 0;
}

function runQuiet(cmd, args) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { windowsHide: true }, (err, stdout, stderr) => {
      if (err) return reject(err);
      resolve({ stdout, stderr });
    });
  });
}

export default {
  DEFAULT_RECEIPTS_DIR,
  DEFAULT_GEMINI_PICTURES_DIR,
  GEMINI_LAUNCH_ARGS,
  getDesktopBridgeStatus,
  ensureDesktopAppReady,
  isMuseTrayOffline,
  launchDesktopApp,
  dispatchToDesktopAgent,
  relaunchGeminiWithAccessibility,
  pruneOldReceipts,
};
