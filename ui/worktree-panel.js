/**
 * worktree-panel.js — 房间 Worktree 弹窗（v0.2 P2C）
 *
 * 纯 ES Module，零依赖，可被 Node 直接 import 做静态检查（不触碰 window/document）。
 *
 * 用法：
 *   import { openWorktreeModal, formatWorktreeBadgeText } from "./worktree-panel.js";
 *   openWorktreeModal({
 *     room, api, openModal, closeModal, onToast, onRoomChanged, getLang
 *   });
 */

import { escapeAttr, escapeHtml } from "./markdown.js";

const STRINGS = {
  zh: {
    title: "Worktree 管理",
    loading: "正在读取 worktree 状态…",
    loadFailed: "读取 worktree 状态失败",
    noWorktree: "当前房间没有绑定 Worktree",
    branch: "分支",
    baseBranch: "基线分支",
    worktreePath: "Worktree 路径",
    ahead: "领先 base",
    behind: "落后 base",
    dirtyCount: "未提交改动",
    dirtyUnit: "个文件",
    commitUnit: "个提交",
    exists: "存在",
    missing: "已移除",
    autoCommit: "合并前自动提交未提交改动",
    commitMessage: "提交信息",
    commitPlaceholder: "留空则使用默认合并信息",
    removeAfter: "合并后删除临时分支与 Worktree",
    mergeArchive: "合并并归档房间",
    mergeArchiveBusy: "正在合并并归档…",
    cleanup: "仅清理 Worktree",
    cleanupBusy: "正在清理…",
    close: "关闭",
    dirtyWarning: "worktree 有 {n} 个未提交改动；合并前需勾选「自动提交」或先手动提交。",
    behindWarning: "当前分支落后基线 {n} 个提交，合并前请确认是否需要先同步基线。",
    mergeSuccess: "已合并并归档房间",
    mergeConflict: "合并冲突，已自动 abort 并保持主仓干净",
    mergeFailed: "合并失败",
    cleanupSuccess: "Worktree 已清理",
    cleanupFailed: "清理 Worktree 失败",
    cleanupBranchDeleted: "分支已删除",
    cleanupBranchKept: "分支保留",
    pickRoom: "请先选择一个房间",
    worktreeTitle: "Worktree 状态",
    statsTitle: "状态概览",
    optionsTitle: "合并选项",
    mergeConfirmTitle: "合并并归档",
    cleanupConfirmTitle: "仅清理 Worktree",
    mergeConfirmBody: "将把分支 <strong>{branch}</strong> 合并回 <strong>{base}</strong> 并归档房间，确定继续？",
    cleanupConfirmBody: "将移除 worktree 目录 <strong>{path}</strong>，确定继续？",
    confirm: "确认",
    cancel: "取消",
    badgeMerged: "已合并",
    fileListEmpty: "（无）",
    updatedAt: "更新于",
    reopen: "重新检查",
    pathCopied: "路径已复制"
  },
  en: {
    title: "Worktree Manager",
    loading: "Reading worktree status…",
    loadFailed: "Failed to load worktree status",
    noWorktree: "This room has no worktree",
    branch: "Branch",
    baseBranch: "Base branch",
    worktreePath: "Worktree path",
    ahead: "Ahead of base",
    behind: "Behind base",
    dirtyCount: "Uncommitted changes",
    dirtyUnit: "files",
    commitUnit: "commits",
    exists: "Present",
    missing: "Removed",
    autoCommit: "Auto-commit uncommitted changes before merging",
    commitMessage: "Commit message",
    commitPlaceholder: "Leave empty to use the default merge message",
    removeAfter: "Delete temp branch and worktree after merge",
    mergeArchive: "Merge & archive room",
    mergeArchiveBusy: "Merging & archiving…",
    cleanup: "Clean up worktree only",
    cleanupBusy: "Cleaning up…",
    close: "Close",
    dirtyWarning: "{n} uncommitted change(s) in the worktree; enable auto-commit or commit manually before merging.",
    behindWarning: "Branch is {n} commit(s) behind the base branch; sync the base before merging if needed.",
    mergeSuccess: "Merged and archived the room",
    mergeConflict: "Merge conflict — aborted automatically, main repo stays clean",
    mergeFailed: "Merge failed",
    cleanupSuccess: "Worktree cleaned up",
    cleanupFailed: "Failed to clean up worktree",
    cleanupBranchDeleted: "Branch deleted",
    cleanupBranchKept: "Branch kept",
    pickRoom: "Select a room first",
    worktreeTitle: "Worktree status",
    statsTitle: "Overview",
    optionsTitle: "Merge options",
    mergeConfirmTitle: "Merge & archive",
    cleanupConfirmTitle: "Clean up worktree only",
    mergeConfirmBody: "Branch <strong>{branch}</strong> will be merged into <strong>{base}</strong> and the room archived. Continue?",
    cleanupConfirmBody: "Worktree directory <strong>{path}</strong> will be removed. Continue?",
    confirm: "Confirm",
    cancel: "Cancel",
    badgeMerged: "merged",
    fileListEmpty: "(none)",
    updatedAt: "Updated",
    reopen: "Re-check",
    pathCopied: "Path copied"
  }
};

function pickStrings(lang) {
  return String(lang ?? "").toLowerCase().startsWith("en") ? STRINGS.en : STRINGS.zh;
}

function fill(template, values = {}) {
  return String(template).replace(/\{(\w+)\}/g, (_, key) =>
    Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : `{${key}}`
  );
}

function normalizeWorktree(worktree, status) {
  const meta = worktree && typeof worktree === "object" ? worktree : null;
  if (!meta) return null;
  // status 可能是 inspect 返回的对象，也可能直接是状态字符串
  const statusObj = status && typeof status === "object" ? status : null;
  const statusText =
    typeof status === "string" && status
      ? status
      : String(statusObj?.status ?? statusObj?.state ?? meta.status ?? "active");
  const branch = String(meta.branch ?? statusObj?.branch ?? "").trim();
  const worktreePath = String(meta.worktreePath ?? statusObj?.worktreePath ?? "").trim();
  if (!branch && !worktreePath) return null;
  return {
    branch,
    worktreePath,
    baseBranch: String(meta.baseBranch ?? statusObj?.baseBranch ?? "").trim()
  };
}

function isActiveWorktree(meta, status) {
  if (!meta) return false;
  const statusObj = status && typeof status === "object" ? status : null;
  const statusText =
    typeof status === "string" && status
      ? status
      : String(statusObj?.status ?? statusObj?.state ?? meta.status ?? "active");
  if (statusText && statusText !== "active") return false;
  if (statusObj && statusObj.exists === false) return false;
  return Boolean(meta.worktreePath || meta.branch);
}

/**
 * 生成房间列表上的 worktree 徽标文案。
 * 非活跃 / 无 worktree 返回空串。
 * 例（zh）：`🌿 office/feat-a1b2 (+2 / 1 改)`
 * 例（en）：`🌿 office/feat-a1b2 (+2 / 1 dirty)`
 */
export function formatWorktreeBadgeText(worktree, status = null, lang = "zh") {
  const meta = normalizeWorktree(worktree, status);
  if (!meta) return "";
  if (!isActiveWorktree(worktree, status)) return "";

  const strings = pickStrings(lang);
  const statusObj = status && typeof status === "object" ? status : null;
  const ahead = Number(statusObj?.ahead ?? worktree?.ahead ?? 0) || 0;
  const behind = Number(statusObj?.behind ?? worktree?.behind ?? 0) || 0;
  const dirtyCount = Number(
    statusObj?.dirtyCount ?? worktree?.dirtyCount ?? (statusObj?.dirty || worktree?.dirty ? 1 : 0)
  ) || 0;

  const branch = meta.branch || "(no branch)";
  const dirtyLabel = strings.dirtyUnit === "files" ? "dirty" : "改";
  const parts = [`+${ahead}`];
  if (behind > 0) parts.push(`-${behind}`);
  parts.push(dirtyCount > 0 ? `${dirtyCount} ${dirtyLabel}` : dirtyLabel === "dirty" ? "clean" : "干净");

  return `🌿 ${branch} (${parts.join(" / ")})`;
}

function statCard(label, value, hint = "") {
  return (
    `<div class="wt-stat-card">` +
    `<span class="wt-stat-label">${escapeHtml(label)}</span>` +
    `<strong class="wt-stat-value">${escapeHtml(String(value))}</strong>` +
    (hint ? `<span class="wt-stat-hint">${escapeHtml(hint)}</span>` : "") +
    `</div>`
  );
}

function buildModalHtml({ raw, info, meta, strings, lang }) {
  const exists = info?.exists !== false && info?.status !== "removed";
  const dirtyCount = Number(info?.dirtyCount ?? meta?.dirtyCount ?? 0) || 0;
  const behind = Number(info?.behind ?? meta?.behind ?? 0) || 0;
  const ahead = Number(info?.ahead ?? meta?.ahead ?? 0) || 0;

  const branch = info?.branch ?? meta?.branch ?? "(no branch)";
  const baseBranch = info?.baseBranch ?? meta?.baseBranch ?? "—";
  const worktreePath = info?.worktreePath ?? meta?.worktreePath ?? "—";
  const statusLabel = exists ? strings.exists : strings.missing;

  const warnings = [];
  if (!exists) {
    warnings.push(
      `<div class="wt-warning wt-warning--muted">${escapeHtml(strings.missing)}</div>`
    );
  }
  if (dirtyCount > 0) {
    warnings.push(
      `<div class="wt-warning wt-warning--dirty" data-wt-warning="dirty">⚠ ${escapeHtml(
        fill(strings.dirtyWarning, { n: dirtyCount })
      )}</div>`
    );
  }
  if (behind > 0) {
    warnings.push(
      `<div class="wt-warning" data-wt-warning="behind">⏬ ${escapeHtml(
        fill(strings.behindWarning, { n: behind })
      )}</div>`
    );
  }

  return (
    `<div class="wt-modal">` +
    `<div class="wt-modal-meta">` +
    `<div class="wt-meta-row"><span>${escapeHtml(strings.branch)}</span><code>${escapeHtml(branch)}</code></div>` +
    `<div class="wt-meta-row"><span>${escapeHtml(strings.baseBranch)}</span><code>${escapeHtml(baseBranch)}</code></div>` +
    `<div class="wt-meta-row"><span>${escapeHtml(strings.worktreePath)}</span><code>${escapeHtml(worktreePath)}</code></div>` +
    `<div class="wt-meta-row"><span>${escapeHtml(strings.worktreeTitle)}</span><em>${escapeHtml(statusLabel)}</em></div>` +
    `</div>` +
    `<div class="wt-stat-grid">` +
    statCard(strings.ahead, `+${ahead}`, strings.commitUnit) +
    statCard(strings.behind, `-${behind}`, strings.commitUnit) +
    statCard(strings.dirtyCount, dirtyCount, strings.dirtyUnit) +
    `</div>` +
    (warnings.length ? `<div class="wt-warnings">${warnings.join("")}</div>` : "") +
    `<div class="wt-options">` +
    `<label class="wt-option-row">` +
    `<input type="checkbox" id="wt-auto-commit" ${dirtyCount > 0 ? "checked" : ""} />` +
    `<span>${escapeHtml(strings.autoCommit)}</span>` +
    `</label>` +
    `<label class="wt-field-label" for="wt-commit-message">${escapeHtml(strings.commitMessage)}</label>` +
    `<input class="input wt-commit-input" id="wt-commit-message" type="text" ` +
    `placeholder="${escapeAttr(strings.commitPlaceholder)}" ${dirtyCount > 0 ? "" : "disabled"} />` +
    `<label class="wt-option-row">` +
    `<input type="checkbox" id="wt-remove-after" checked />` +
    `<span>${escapeHtml(strings.removeAfter)}</span>` +
    `</label>` +
    `</div>` +
    `<p class="wt-modal-hint">${escapeHtml(strings.updatedAt)} ${escapeHtml(
      new Date().toLocaleTimeString(lang === "en" ? "en-US" : "zh-CN")
    )}</p>` +
    `</div>`
  );
}

function readOptions(bodyEl) {
  const read = (id, fallback) => {
    const node = bodyEl?.querySelector?.(`#${id}`);
    return node ? Boolean(node.checked) : fallback;
  };
  const msgNode = bodyEl?.querySelector?.(`#wt-commit-message`);
  const commitMessage = msgNode && typeof msgNode.value === "string" ? msgNode.value.trim() : "";
  return {
    autoCommit: read("wt-auto-commit", false),
    removeAfter: read("wt-remove-after", true),
    commitMessage
  };
}

/**
 * 打开 Worktree 管理弹窗。
 * 返回 Promise<void>，交互过程中通过 openModal/closeModal 驱动宿主。
 */
export function openWorktreeModal({
  room,
  api,
  openModal,
  closeModal,
  onToast,
  onRoomChanged,
  getLang
} = {}) {
  const getLangSafe = typeof getLang === "function" ? getLang : () => "zh";
  const lang = String(getLangSafe() ?? "zh").toLowerCase().startsWith("en") ? "en" : "zh";
  const strings = pickStrings(lang);
  const toast = (msg, kind = "info") => {
    if (typeof onToast === "function") onToast(msg, kind);
  };
  const roomId = room?.id ? String(room.id) : "";
  const roomName = room?.name ? String(room.name) : "";

  if (!roomId) {
    toast(strings.pickRoom, "warn");
    return Promise.resolve();
  }
  if (typeof api !== "function" || typeof openModal !== "function") {
    return Promise.resolve();
  }

  const meta = normalizeWorktree(room?.worktree, null);
  let cleanupConfirmed = false;

  const load = async () => {
    try {
      const res = await api(`/api/rooms/${encodeURIComponent(roomId)}/worktree`);
      return res && typeof res === "object" ? res : {};
    } catch (error) {
      toast(`${strings.loadFailed}: ${error?.message || error}`, "error");
      return null;
    }
  };

  const render = async () => {
    const raw = await load();
    const info =
      raw && typeof raw === "object"
        ? raw.worktree && typeof raw.worktree === "object"
          ? { ...raw.worktree, ...raw, worktree: undefined }
          : raw
        : null;
    const merged = { ...(meta || {}), ...(info || {}) };
    const bodyHtml = buildModalHtml({ raw, info, meta: merged, strings, lang });

    // 合并并归档
    const onMergeArchive = async ({ bodyEl } = {}) => {
      const opts = readOptions(bodyEl);
      if (!opts.autoCommit && Number(info?.dirtyCount ?? 0) > 0) {
        toast(strings.dirtyWarning.replace("{n}", String(info?.dirtyCount ?? 0)), "warn");
        return;
      }
      try {
        const pending = api(`/api/rooms/${encodeURIComponent(roomId)}/worktree/merge-archive`, {
          method: "POST",
          body: {
            autoCommitDirty: opts.autoCommit,
            commitMessage: opts.commitMessage || null,
            deleteBranch: opts.removeAfter,
            removeWorktree: opts.removeAfter
          }
        });
        // 按钮置忙，避免重复点击
        setBusy(bodyEl, true, strings.mergeArchiveBusy);
        const res = await pending;
        if (res && res.ok === false) {
          const code = res.code || "";
          const msg = code === "MERGE_CONFLICT" ? strings.mergeConflict : res.error || strings.mergeFailed;
          toast(msg, "error");
          setBusy(bodyEl, false);
          await render();
          return;
        }
        toast(strings.mergeSuccess, "ok");
        if (typeof onRoomChanged === "function") {
          try {
            await onRoomChanged({ roomId, action: "merge-archive", result: res });
          } catch {
            /* 宿主回调异常不影响关闭 */
          }
        }
        if (typeof closeModal === "function") closeModal();
      } catch (error) {
        setBusy(bodyEl, false);
        toast(`${strings.mergeFailed}: ${error?.message || error}`, "error");
      }
    };

    // 仅清理 worktree
    const onCleanup = async ({ bodyEl } = {}) => {
      if (!cleanupConfirmed) {
        cleanupConfirmed = true;
        const confirmed = await confirmInBody(bodyEl, {
          strings,
          title: strings.cleanupConfirmTitle,
          body: fill(strings.cleanupConfirmBody, {
            path: escapeHtml(info?.worktreePath ?? meta?.worktreePath ?? "")
          }),
          okLabel: strings.confirm,
          cancelLabel: strings.cancel
        });
        if (!confirmed) {
          cleanupConfirmed = false;
          return;
        }
      }
      try {
        const pending = api(`/api/rooms/${encodeURIComponent(roomId)}/worktree/cleanup`, {
          method: "POST",
          body: { deleteBranch: readOptions(bodyEl).removeAfter, force: false }
        });
        setBusy(bodyEl, true, strings.cleanupBusy);
        const res = await pending;
        if (res && res.ok === false) {
          toast(`${strings.cleanupFailed}: ${res.error || res.code || ""}`, "error");
          setBusy(bodyEl, false);
          return;
        }
        toast(strings.cleanupSuccess, "ok");
        if (typeof onRoomChanged === "function") {
          try {
            await onRoomChanged({ roomId, action: "cleanup", result: res });
          } catch {
            /* ignore */
          }
        }
        cleanupConfirmed = false;
        closeModal?.();
      } catch (error) {
        cleanupConfirmed = false;
        setBusy(bodyEl, false);
        toast(`${strings.cleanupFailed}: ${error?.message || error}`, "error");
      }
    };

    openModal({
      title: `${strings.title}${roomName ? " · " + roomName : ""}`,
      bodyHtml,
      actions: [
        {
          label: strings.cleanup,
          className: "btn btn-ghost wt-btn-cleanup",
          onClick: onCleanup
        },
        {
          label: strings.mergeArchive,
          className: "btn btn-primary wt-btn-merge",
          onClick: onMergeArchive
        },
        {
          label: strings.close,
          className: "btn btn-ghost wt-btn-close",
          onClick: () => closeModal?.()
        }
      ]
    });
  };

  return render();
}

function setBusy(bodyEl, busy, label) {
  if (!bodyEl?.querySelectorAll) return;
  for (const btn of bodyEl.querySelectorAll("button")) {
    btn.disabled = busy;
    if (busy && btn.dataset?.wtBusyLabel && label) {
      btn.textContent = label;
    }
  }
}

function confirmInBody(bodyEl, { strings, title, body, okLabel, cancelLabel }) {
  return new Promise((resolve) => {
    const host = bodyEl?.querySelector?.(".wt-confirm");
    if (!host) {
      // 无 DOM 环境（或宿主未提供确认容器）时直接放行
      resolve(true);
      return;
    }
    host.hidden = false;
    host.innerHTML =
      `<div class="wt-confirm-card">` +
      `<strong>${escapeHtml(title)}</strong>` +
      `<p>${body}</p>` +
      `<div class="wt-confirm-actions">` +
      `<button type="button" class="btn btn-ghost" data-wt-confirm="cancel">${escapeHtml(cancelLabel)}</button>` +
      `<button type="button" class="btn btn-primary" data-wt-confirm="ok">${escapeHtml(okLabel)}</button>` +
      `</div></div>`;
    const onOk = host.querySelector?.('[data-wt-confirm="ok"]');
    const onCancel = host.querySelector?.('[data-wt-confirm="cancel"]');
    const done = (value) => {
      host.hidden = true;
      host.innerHTML = "";
      resolve(value);
    };
    onOk?.addEventListener?.("click", () => done(true));
    onCancel?.addEventListener?.("click", () => done(false));
  });
}

export default {
  formatWorktreeBadgeText,
  openWorktreeModal
};
