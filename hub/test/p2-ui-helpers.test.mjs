import assert from "node:assert/strict";
import test from "node:test";

import {
  formatWorktreeBadgeText,
  openWorktreeModal
} from "../../ui/worktree-panel.js";
import {
  computeAttentionCount,
  createApprovalCenterPanel,
  filterApprovalItems,
  formatAutomationSchedule
} from "../../ui/approval-center.js";

/* --------------------------------------------------------------------------
   Module surface — Node import must not touch window/document
   -------------------------------------------------------------------------- */

test("importing worktree-panel.js and approval-center.js in Node requires no DOM", () => {
  assert.equal(typeof window, "undefined");
  assert.equal(typeof document, "undefined");
  assert.equal(typeof formatWorktreeBadgeText, "function");
  assert.equal(typeof openWorktreeModal, "function");
  assert.equal(typeof computeAttentionCount, "function");
  assert.equal(typeof filterApprovalItems, "function");
  assert.equal(typeof formatAutomationSchedule, "function");
  assert.equal(typeof createApprovalCenterPanel, "function");
});

/* --------------------------------------------------------------------------
   formatWorktreeBadgeText
   -------------------------------------------------------------------------- */

const WT = {
  repoRoot: "D:\\repo",
  worktreePath: "D:\\wt\\office-feat",
  branch: "office/feat-a1b2",
  baseBranch: "main",
  status: "active"
};

test("formatWorktreeBadgeText: active worktree with ahead/dirty renders branch + counters (zh)", () => {
  assert.equal(
    formatWorktreeBadgeText(WT, { ahead: 2, behind: 0, dirtyCount: 1 }, "zh"),
    "🌿 office/feat-a1b2 (+2 / 1 改)"
  );
  // default lang is zh
  assert.equal(
    formatWorktreeBadgeText(WT, { ahead: 2, behind: 0, dirtyCount: 1 }),
    "🌿 office/feat-a1b2 (+2 / 1 改)"
  );
});

test("formatWorktreeBadgeText: english variant uses 'dirty' wording", () => {
  assert.equal(
    formatWorktreeBadgeText(WT, { ahead: 2, behind: 0, dirtyCount: 1 }, "en"),
    "🌿 office/feat-a1b2 (+2 / 1 dirty)"
  );
});

test("formatWorktreeBadgeText: clean & zero-ahead still renders a readable badge", () => {
  assert.equal(
    formatWorktreeBadgeText(WT, { ahead: 0, behind: 0, dirtyCount: 0 }, "zh"),
    "🌿 office/feat-a1b2 (+0 / 干净)"
  );
  assert.equal(
    formatWorktreeBadgeText(WT, { ahead: 0, behind: 0, dirtyCount: 0 }, "en"),
    "🌿 office/feat-a1b2 (+0 / clean)"
  );
});

test("formatWorktreeBadgeText: behind adds a -N counter", () => {
  assert.equal(
    formatWorktreeBadgeText(WT, { ahead: 1, behind: 3, dirtyCount: 2 }, "zh"),
    "🌿 office/feat-a1b2 (+1 / -3 / 2 改)"
  );
});

test("formatWorktreeBadgeText: meta-only worktree (counters on the object) works", () => {
  const withStats = { ...WT, ahead: 4, behind: 0, dirtyCount: 0 };
  assert.equal(formatWorktreeBadgeText(withStats, null, "zh"), "🌿 office/feat-a1b2 (+4 / 干净)");
});

test("formatWorktreeBadgeText: inactive / missing worktree returns empty string", () => {
  // status null
  assert.equal(formatWorktreeBadgeText(null, null, "zh"), "");
  assert.equal(formatWorktreeBadgeText(undefined, undefined, "zh"), "");
  // merged / removed status on meta
  assert.equal(formatWorktreeBadgeText({ ...WT, status: "merged" }, { ahead: 1, dirtyCount: 0 }), "");
  assert.equal(formatWorktreeBadgeText({ ...WT, status: "removed" }, null), "");
  // status string
  assert.equal(formatWorktreeBadgeText(WT, "merged"), "");
  assert.equal(formatWorktreeBadgeText(WT, "removed"), "");
  // inspect result says exists:false
  assert.equal(formatWorktreeBadgeText(WT, { exists: false, status: "active" }), "");
  // object without branch & path
  assert.equal(formatWorktreeBadgeText({}, null), "");
});

test("formatWorktreeBadgeText: malformed inputs never throw and return empty string", () => {
  for (const value of [null, undefined, 0, "", "x", [], 42]) {
    assert.doesNotThrow(() => formatWorktreeBadgeText(value));
    assert.equal(formatWorktreeBadgeText(value), "");
  }
});

/* --------------------------------------------------------------------------
   computeAttentionCount
   -------------------------------------------------------------------------- */

test("computeAttentionCount: sums approvals + inbox + unread alerts", () => {
  const snapshot = {
    approvals: [{ id: "a1" }, { id: "a2" }],
    inbox: [{ taskId: "t1" }],
    alerts: [{ id: "al1" }, { id: "al2" }]
  };
  assert.equal(computeAttentionCount(snapshot), 5);
});

test("computeAttentionCount: resolved/acknowledged/dismissed alerts are excluded", () => {
  const snapshot = {
    approvals: [{ id: "a1" }],
    inbox: [],
    alerts: [
      { id: "al1" },
      { id: "al2", acknowledged: true },
      { id: "al3", dismissed: true },
      { id: "al4", resolved: true },
      { id: "al5", status: "resolved" },
      { id: "al6", status: "acknowledged" },
      { id: "al7", status: "dismissed" }
    ]
  };
  assert.equal(computeAttentionCount(snapshot), 2);
});

test("computeAttentionCount: alternative snapshot keys are tolerated", () => {
  assert.equal(
    computeAttentionCount({
      pendingApprovals: [{ id: 1 }],
      inboxItems: [{}, {}],
      systemAlerts: [{ id: "x" }]
    }),
    4
  );
  assert.equal(computeAttentionCount({ desktopInbox: [{}, {}, {}] }), 3);
  assert.equal(computeAttentionCount({ alarmItems: [] }), 0);
});

test("computeAttentionCount: empty / malformed snapshots return 0 without throwing", () => {
  assert.equal(computeAttentionCount(undefined), 0);
  assert.equal(computeAttentionCount(null), 0);
  assert.equal(computeAttentionCount({}), 0);
  assert.equal(computeAttentionCount([]), 0);
  assert.equal(computeAttentionCount({ approvals: null, inbox: "bad", alerts: {} }), 0);
  assert.equal(computeAttentionCount({ alerts: "not-an-array" }), 0);
  assert.equal(computeAttentionCount({ alerts: 3 }), 3);
});

/* --------------------------------------------------------------------------
   filterApprovalItems
   -------------------------------------------------------------------------- */

const ITEMS = [
  { id: "p1", title: "部署到生产分支", roomId: "r1", status: "pending" },
  { id: "p2", title: "合并 worktree PR", roomId: "r2", status: "pending" },
  { id: "d1", title: "旧审批：发布 v0.1", roomId: "r3", status: "approved" },
  { id: "d2", title: "旧审批：跳过清理", roomId: "r4", status: "skipped" },
  { id: "d3", title: "旧审批：拒绝删除", roomId: "r5", status: "rejected" },
  { id: "r1", title: "已完成任务", resolved: true }
];

test("filterApprovalItems: default tab is pending and keeps original order", () => {
  const out = filterApprovalItems(ITEMS);
  assert.deepEqual(out.map((i) => i.id), ["p1", "p2"]);
  // identity preserved
  assert.equal(out[0], ITEMS[0]);
});

test("filterApprovalItems: history tab returns decided items", () => {
  const out = filterApprovalItems(ITEMS, { tab: "history" });
  assert.deepEqual(out.map((i) => i.id), ["d1", "d2", "d3", "r1"]);
});

test("filterApprovalItems: empty query matches everything in the tab", () => {
  assert.equal(filterApprovalItems(ITEMS, { tab: "pending", query: "" }).length, 2);
  assert.equal(filterApprovalItems(ITEMS, { tab: "history", query: "   " }).length, 4);
});

test("filterApprovalItems: query is case-insensitive and matches title", () => {
  const out = filterApprovalItems(ITEMS, { query: "WORKTREE" });
  assert.deepEqual(out.map((i) => i.id), ["p2"]);
  const zh = filterApprovalItems(ITEMS, { query: "部署" });
  assert.deepEqual(zh.map((i) => i.id), ["p1"]);
});

test("filterApprovalItems: query also matches id / roomId and composes with tab", () => {
  const byId = filterApprovalItems(ITEMS, { tab: "history", query: "d2" });
  assert.deepEqual(byId.map((i) => i.id), ["d2"]);
  const byRoom = filterApprovalItems(ITEMS, { query: "r2" });
  assert.deepEqual(byRoom.map((i) => i.id), ["p2"]);
  const none = filterApprovalItems(ITEMS, { tab: "pending", query: "r5" });
  assert.deepEqual(none, []);
});

test("filterApprovalItems: unknown tab falls back to pending", () => {
  const out = filterApprovalItems(ITEMS, { tab: "weird-tab" });
  assert.deepEqual(out.map((i) => i.id), ["p1", "p2"]);
});

test("filterApprovalItems: tolerates missing / malformed input", () => {
  assert.deepEqual(filterApprovalItems(undefined), []);
  assert.deepEqual(filterApprovalItems(null, { tab: "history" }), []);
  assert.deepEqual(filterApprovalItems([], { query: "x" }), []);
  assert.deepEqual(
    filterApprovalItems([{ id: "ok", status: "pending" }, null, "bad", 42], {}).map((i) => i.id),
    ["ok"]
  );
});

test("filterApprovalItems: item with handled/done flags counts as history", () => {
  const out = filterApprovalItems(
    [{ id: "a", status: "pending", handled: true }, { id: "b", status: "pending" }],
    { tab: "history" }
  );
  assert.deepEqual(out.map((i) => i.id), ["a"]);
});

/* --------------------------------------------------------------------------
   formatAutomationSchedule
   -------------------------------------------------------------------------- */

test("formatAutomationSchedule: minutes < 60 -> 每 N 分钟 / Every Nm", () => {
  assert.equal(formatAutomationSchedule({ intervalMinutes: 30 }), "每 30 分钟");
  assert.equal(formatAutomationSchedule({ intervalMinutes: 30 }, "en"), "Every 30m");
  assert.equal(formatAutomationSchedule({ intervalMinutes: 1 }, "zh"), "每 1 分钟");
  assert.equal(formatAutomationSchedule({ everyMinutes: 15 }, "zh"), "每 15 分钟");
});

test("formatAutomationSchedule: whole hours / whole days", () => {
  assert.equal(formatAutomationSchedule({ intervalMinutes: 60 }, "zh"), "每 1 小时");
  assert.equal(formatAutomationSchedule({ intervalMinutes: 180 }, "zh"), "每 3 小时");
  assert.equal(formatAutomationSchedule({ intervalMinutes: 180 }, "en"), "Every 3h");
  assert.equal(formatAutomationSchedule({ intervalMinutes: 1440 }, "zh"), "每 1 天");
  assert.equal(formatAutomationSchedule({ intervalMinutes: 2880 }, "zh"), "每 2 天");
  assert.equal(formatAutomationSchedule({ intervalMinutes: 1440 }, "en"), "Every 1d");
  // 90 minutes does not divide evenly into hours -> falls back to minutes
  assert.equal(formatAutomationSchedule({ intervalMinutes: 90 }, "zh"), "每 90 分钟");
});

test("formatAutomationSchedule: nested schedule object variants", () => {
  assert.equal(formatAutomationSchedule({ schedule: { intervalMinutes: 45 } }, "zh"), "每 45 分钟");
  assert.equal(formatAutomationSchedule({ schedule: { everyMinutes: 600 } }, "en"), "Every 10h");
  assert.equal(formatAutomationSchedule({ interval: 30 }, "zh"), "每 30 分钟");
});

test("formatAutomationSchedule: missing / invalid interval -> manual only", () => {
  assert.equal(formatAutomationSchedule({}), "仅手动触发");
  assert.equal(formatAutomationSchedule(null), "仅手动触发");
  assert.equal(formatAutomationSchedule(undefined, "en"), "Manual only");
  assert.equal(formatAutomationSchedule({ intervalMinutes: 0 }), "仅手动触发");
  assert.equal(formatAutomationSchedule({ intervalMinutes: -5 }), "仅手动触发");
  assert.equal(formatAutomationSchedule({ intervalMinutes: "abc" }), "仅手动触发");
});

test("formatAutomationSchedule: cron fallback when no interval", () => {
  assert.equal(formatAutomationSchedule({ cron: "0 9 * * *" }, "zh"), "cron 0 9 * * *");
  assert.equal(formatAutomationSchedule({ schedule: { cron: "*/5 * * * *" } }, "en"), "cron */5 * * * *");
  // numeric cron string is not a valid interval -> not treated as minutes
  assert.equal(formatAutomationSchedule({ cron: "30", intervalMinutes: 30 }, "zh"), "每 30 分钟");
});

/* --------------------------------------------------------------------------
   createApprovalCenterPanel — Node-safe surface
   -------------------------------------------------------------------------- */

test("createApprovalCenterPanel: returns the controller surface and works without DOM", () => {
  const panel = createApprovalCenterPanel({
    getLang: () => "zh",
    getRooms: () => []
  });
  for (const key of ["open", "close", "refresh", "applySnapshot", "getPendingCount", "isOpen"]) {
    assert.equal(typeof panel[key], "function", `${key} should be a function`);
  }
  assert.equal(panel.isOpen(), false);
  assert.equal(panel.getPendingCount(), 0);

  panel.applySnapshot({
    approvals: [{ id: "a1" }, { id: "a2" }],
    inbox: [{ taskId: "t1" }],
    alerts: [{ id: "al1" }]
  });
  assert.equal(panel.getPendingCount(), 4);

  // opening/closing in Node must not throw (no document/api)
  panel.open();
  assert.equal(panel.isOpen(), true);
  panel.close();
  assert.equal(panel.isOpen(), false);

  return panel.refresh().then((snap) => {
    assert.equal(typeof snap, "object");
    assert.equal(panel.getPendingCount(), 4, "snapshot survives a failed refresh");
  });
});

test("createApprovalCenterPanel: applySnapshot tolerates malformed data", () => {
  const panel = createApprovalCenterPanel({ getLang: () => "zh" });
  panel.applySnapshot(null);
  assert.equal(panel.getPendingCount(), 0);
  panel.applySnapshot({ approvals: null, inbox: "x", alerts: 2 });
  assert.equal(panel.getPendingCount(), 2);
});

/* --------------------------------------------------------------------------
   openWorktreeModal — Node-safe guard
   -------------------------------------------------------------------------- */

test("openWorktreeModal: missing room is a no-op that reports via onToast", async () => {
  const toasts = [];
  await openWorktreeModal({
    room: null,
    api: async () => ({}),
    openModal: () => {
      throw new Error("should not open without a room");
    },
    closeModal: () => {},
    onToast: (msg, kind) => toasts.push({ msg, kind }),
    getLang: () => "zh"
  });
  assert.equal(toasts.length, 1);
  assert.equal(toasts[0].kind, "warn");
});

test("openWorktreeModal: without api/openModal it resolves without throwing", async () => {
  await assert.doesNotReject(() => openWorktreeModal({ room: { id: "r1", name: "R" } }));
});

test("openWorktreeModal: renders via host openModal and wires the merge/cleanup endpoints", async () => {
  const calls = [];
  const changes = [];
  const toasts = [];
  let modal = null;
  const fakeBody = {
    _html: "",
    get innerHTML() {
      return this._html;
    },
    set innerHTML(v) {
      this._html = String(v);
    },
    // 模拟宿主模态框里的复选框：合并前自动提交被勾选
    querySelector(sel) {
      if (String(sel).includes("wt-auto-commit")) return { checked: true };
      if (String(sel).includes("wt-remove-after")) return { checked: true };
      if (String(sel).includes("wt-commit-message")) return { value: "feat: merge room" };
      return null;
    },
    querySelectorAll: () => []
  };

  await openWorktreeModal({
    room: {
      id: "room-1",
      name: "功能房",
      worktree: {
        repoRoot: "D:\\repo",
        worktreePath: "D:\\wt\\room",
        branch: "office/feat-a1b2",
        baseBranch: "main",
        status: "active"
      }
    },
    api: async (path, options) => {
      calls.push({ path, method: options?.method || "GET", body: options?.body });
      if (path.endsWith("/worktree") && (!options || !options.method)) {
        return {
          exists: true,
          branch: "office/feat-a1b2",
          baseBranch: "main",
          worktreePath: "D:\\wt\\room",
          ahead: 2,
          behind: 0,
          dirtyCount: 1,
          status: "active"
        };
      }
      return { ok: true, merged: true };
    },
    openModal: (payload) => {
      modal = payload;
    },
    closeModal: () => {},
    onToast: (msg, kind) => toasts.push({ msg, kind }),
    onRoomChanged: (evt) => changes.push(evt),
    getLang: () => "zh"
  });

  assert.ok(modal, "openModal was called");
  assert.equal(calls[0].path, "/api/rooms/room-1/worktree");
  assert.match(modal.title, /Worktree/);
  assert.match(modal.bodyHtml, /wt-modal-meta/);
  assert.match(modal.bodyHtml, /wt-stat-grid/);
  assert.match(modal.bodyHtml, /wt-stat-card/);
  assert.match(modal.bodyHtml, /wt-warning/);
  assert.match(modal.bodyHtml, /合并前自动提交未提交改动/);
  assert.match(modal.bodyHtml, /合并后删除临时分支与 Worktree/);
  assert.match(modal.bodyHtml, /office\/feat-a1b2/);
  assert.match(modal.bodyHtml, /main/);
  const labels = modal.actions.map((a) => a.label);
  assert.deepEqual(labels, ["仅清理 Worktree", "合并并归档房间", "关闭"]);

  // Invoke the merge action; this is the "合并并归档房间" handler
  const mergeAction = modal.actions.find((a) => a.label === "合并并归档房间");
  await mergeAction.onClick({ bodyEl: fakeBody });
  const mergeCall = calls.find((c) => c.method === "POST");
  assert.ok(mergeCall, "merge POST issued");
  assert.equal(mergeCall.path, "/api/rooms/room-1/worktree/merge-archive");
  assert.equal(mergeCall.body.autoCommitDirty, true);
  assert.equal(mergeCall.body.commitMessage, "feat: merge room");
  assert.equal(mergeCall.body.removeWorktree, true);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].action, "merge-archive");

  // Invoke the cleanup action with no DOM confirm container -> proceeds directly
  const cleanupAction = modal.actions.find((a) => a.label === "仅清理 Worktree");
  await cleanupAction.onClick({ bodyEl: fakeBody });
  const cleanupCall = calls.find((c) => c.path.endsWith("/worktree/cleanup"));
  assert.ok(cleanupCall, "cleanup POST issued");
  assert.equal(cleanupCall.method, "POST");
  assert.equal(changes.length, 2);
  assert.equal(changes[1].action, "cleanup");
});

test("openWorktreeModal: english locale uses english labels and warning text", async () => {
  let modal = null;
  await openWorktreeModal({
    room: {
      id: "r9",
      name: "Feature room",
      worktree: { repoRoot: "D:\\repo", worktreePath: "D:\\wt\\x", branch: "office/x", baseBranch: "main", status: "active" }
    },
    api: async () => ({ exists: true, branch: "office/x", baseBranch: "main", worktreePath: "D:\\wt\\x", ahead: 0, behind: 2, dirtyCount: 0 }),
    openModal: (payload) => {
      modal = payload;
    },
    closeModal: () => {},
    onToast: () => {},
    getLang: () => "en"
  });
  assert.ok(modal);
  assert.match(modal.bodyHtml, /Auto-commit uncommitted changes before merging/);
  assert.match(modal.bodyHtml, /Delete temp branch and worktree after merge/);
  assert.match(modal.bodyHtml, /behind the base branch/);
  assert.deepEqual(modal.actions.map((a) => a.label), ["Clean up worktree only", "Merge & archive room", "Close"]);
});
