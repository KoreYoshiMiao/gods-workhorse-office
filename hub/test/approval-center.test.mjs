import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  DEFAULT_BUILTIN_AUTOMATIONS,
  MOBILE_SNAPSHOT_MAX_BYTES,
  createApprovalCenter,
} from "../lib/approval-center.mjs";

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "agenthub-approval-center-"));
}

function makeCenter(options = {}) {
  const dir = tmpDir();
  const filePath = path.join(dir, "approval-center.json");
  const center = createApprovalCenter({ filePath, ...options });
  return { dir, filePath, center };
}

function cleanup(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// 内置自动化
// ---------------------------------------------------------------------------

test("DEFAULT_BUILTIN_AUTOMATIONS has the 3 required builtin tasks", () => {
  assert.equal(DEFAULT_BUILTIN_AUTOMATIONS.length, 3);
  const byId = Object.fromEntries(DEFAULT_BUILTIN_AUTOMATIONS.map((item) => [item.id, item]));
  assert.deepEqual(Object.keys(byId).sort(), [
    "inbox-stale-reaper",
    "muse-radar-scan",
    "room-auto-maintenance",
  ]);
  assert.equal(byId["room-auto-maintenance"].kind, "room_maintenance");
  assert.equal(byId["room-auto-maintenance"].intervalMinutes, 30);
  assert.equal(byId["muse-radar-scan"].kind, "muse_radar");
  assert.equal(byId["muse-radar-scan"].intervalMinutes, 10);
  assert.equal(byId["inbox-stale-reaper"].kind, "inbox_reaper");
  assert.equal(byId["inbox-stale-reaper"].intervalMinutes, 15);
  for (const item of DEFAULT_BUILTIN_AUTOMATIONS) {
    assert.equal(item.enabled, true);
    assert.equal(item.builtin, true);
    assert.ok(item.name.length > 0);
  }
});

test("builtin automations are merged on first access and persist", () => {
  const { dir, filePath, center } = makeCenter();
  const list = center.listAutomations();
  assert.equal(list.length, 3);
  for (const builtin of DEFAULT_BUILTIN_AUTOMATIONS) {
    const found = list.find((item) => item.id === builtin.id);
    assert.ok(found, `missing builtin ${builtin.id}`);
    assert.equal(found.builtin, true);
    assert.equal(found.kind, builtin.kind);
    assert.equal(found.enabled, true);
    assert.equal(found.intervalMinutes, builtin.intervalMinutes);
  }
  assert.ok(center.getAutomation("muse-radar-scan"));

  // 落盘后重载仍是 3 条，不会重复追加。
  const reloaded = createApprovalCenter({ filePath });
  assert.equal(reloaded.listAutomations().length, 3);
  assert.equal(reloaded.getAutomation("room-auto-maintenance").name, "房间自动归档与存档巡检");
  cleanup(dir);
});

test("builtin tasks keep user enabled/interval overrides across reloads", () => {
  const { dir, filePath, center } = makeCenter();
  // 用户改过 enabled / intervalMinutes。
  const updated = center.updateAutomation("muse-radar-scan", { enabled: false, intervalMinutes: 25 });
  assert.equal(updated.enabled, false);
  assert.equal(updated.intervalMinutes, 25);

  const reloaded = createApprovalCenter({ filePath });
  const after = reloaded.getAutomation("muse-radar-scan");
  assert.equal(after.enabled, false);
  assert.equal(after.intervalMinutes, 25);
  // 未被改过的 builtin 仍用默认值。
  assert.equal(reloaded.getAutomation("inbox-stale-reaper").intervalMinutes, 15);
  assert.equal(reloaded.getAutomation("inbox-stale-reaper").enabled, true);
  cleanup(dir);
});

test("merged builtin repairs a partially persisted store file", () => {
  const { dir, filePath } = makeCenter();
  // 手工写一个只有 1 条用户改动过的 builtin + 1 条 custom 的旧文件。
  fs.writeFileSync(
    filePath,
    JSON.stringify({
      version: 1,
      approvals: [],
      automations: [
        { id: "room-auto-maintenance", enabled: false, intervalMinutes: 45, builtin: true },
        {
          id: "auto_custom_1",
          name: "每日总结",
          kind: "room_prompt",
          enabled: true,
          intervalMinutes: 120,
          builtin: false,
          roomId: "room_1",
          prompt: "总结今天的工作",
        },
      ],
    }),
    "utf8"
  );
  const center = createApprovalCenter({ filePath });
  const list = center.listAutomations();
  assert.equal(list.length, 4);
  const maintenance = list.find((item) => item.id === "room-auto-maintenance");
  assert.equal(maintenance.enabled, false);
  assert.equal(maintenance.intervalMinutes, 45);
  assert.equal(maintenance.builtin, true);
  assert.ok(list.find((item) => item.id === "muse-radar-scan"));
  assert.ok(list.find((item) => item.id === "inbox-stale-reaper"));
  assert.ok(list.find((item) => item.id === "auto_custom_1"));
  cleanup(dir);
});

// ---------------------------------------------------------------------------
// 审批创建 / 查询
// ---------------------------------------------------------------------------

test("createApproval stores fields and getApproval/listApprovals read them back", () => {
  const { dir, center } = makeCenter();
  const created = center.createApproval({
    kind: "decision",
    title: "是否合并 P2B 分支",
    summary: "审查通过后合并",
    roomId: "room_42",
    roomName: "主调度室",
    engine: "codex",
    severity: "high",
    source: "hub",
    payload: { pr: 42 },
    dedupeKey: "merge-p2b",
  });
  assert.equal(created.status, "pending");
  assert.equal(created.kind, "decision");
  assert.equal(created.title, "是否合并 P2B 分支");
  assert.equal(created.roomId, "room_42");
  assert.equal(created.engine, "codex");
  assert.equal(created.severity, "high");
  assert.deepEqual(created.payload, { pr: 42 });
  assert.equal(created.dedupeKey, "merge-p2b");
  assert.ok(created.id);
  assert.ok(created.createdAt);
  assert.equal(created.decidedAt, null);
  assert.equal(created.decidedBy, null);

  const readBack = center.getApproval(created.id);
  for (const key of Object.keys(created)) {
    if (key === "updated") continue;
    assert.deepEqual(readBack[key], created[key], `field ${key} mismatch`);
  }
  assert.equal("updated" in readBack, false);

  // 默认值检查。
  const defaults = center.createApproval({ title: "默认字段条目" });
  assert.equal(defaults.kind, "decision");
  assert.equal(defaults.severity, "medium");
  assert.equal(defaults.source, "hub");
  assert.equal(defaults.summary, "");
  assert.equal(defaults.roomId, null);
  assert.equal(defaults.dedupeKey, null);

  assert.equal(center.listApprovals().length, 2);
  assert.equal(center.listApprovals({ status: "pending" }).length, 2);
  assert.equal(center.listApprovals({ status: "approved" }).length, 0);
  assert.equal(center.listApprovals({ limit: 1 }).length, 1);
  // 最新在前
  assert.equal(center.listApprovals()[0].id, defaults.id);
  assert.equal(center.getApproval("missing-id"), null);
  assert.throws(() => center.createApproval({ title: "   " }), /title/);
  cleanup(dir);
});

test("dedupeKey updates the pending entry in place instead of creating a duplicate", () => {
  const { dir, center } = makeCenter();
  const first = center.createApproval({
    title: "Muse 额度告警",
    summary: "已用 82%",
    severity: "medium",
    dedupeKey: "muse-guard-high",
    roomId: "room_1",
  });
  assert.equal(first.updated, false);

  const second = center.createApproval({
    title: "Muse 额度告警（升级）",
    summary: "已用 93%",
    severity: "high",
    dedupeKey: "muse-guard-high",
  });
  assert.equal(second.id, first.id);
  assert.equal(second.updated, true);
  assert.equal(second.title, "Muse 额度告警（升级）");
  assert.equal(second.summary, "已用 93%");
  assert.equal(second.severity, "high");
  assert.equal(second.createdAt, first.createdAt);
  // 未传的字段保持原值（roomId 保留）。
  assert.equal(second.roomId, "room_1");

  assert.equal(center.listApprovals({ status: "pending" }).length, 1);

  // 处置后同 dedupeKey 再次创建则是新条目（不再命中 pending）。
  center.decideApproval(first.id, { decision: "approved" });
  const third = center.createApproval({ title: "Muse 额度告警", dedupeKey: "muse-guard-high" });
  assert.notEqual(third.id, first.id);
  assert.equal(third.updated, false);
  assert.equal(center.listApprovals({ status: "pending" }).length, 1);
  cleanup(dir);
});

// ---------------------------------------------------------------------------
// 处置：批准 / 跳过 / 拒绝
// ---------------------------------------------------------------------------

test("decideApproval supports approved / skipped / rejected and records metadata", () => {
  const { dir, center } = makeCenter();
  const a = center.createApproval({ title: "批准合并" });
  const b = center.createApproval({ title: "跳过巡检" });
  const c = center.createApproval({ title: "拒绝部署" });

  const approved = center.decideApproval(a.id, { decision: "approved", note: "已审", actor: "boss" });
  assert.equal(approved.status, "approved");
  assert.equal(approved.decisionNote, "已审");
  assert.equal(approved.decidedBy, "boss");
  assert.ok(approved.decidedAt);
  assert.ok(approved.updatedAt >= approved.createdAt);

  const skipped = center.decideApproval(b.id, { decision: "skipped" });
  assert.equal(skipped.status, "skipped");
  assert.equal(skipped.decidedBy, "user");
  assert.equal(skipped.decisionNote, "");

  const rejected = center.decideApproval(c.id, { decision: "rejected", note: "风险太高" });
  assert.equal(rejected.status, "rejected");
  assert.equal(rejected.decisionNote, "风险太高");

  // 非法 decision / 不存在 / 重复处置。
  const d = center.createApproval({ title: "非法处置检查" });
  assert.throws(() => center.decideApproval(d.id, { decision: "maybe" }), /decision/);
  assert.throws(() => center.decideApproval("nope", { decision: "approved" }), /不存在/);
  assert.throws(() => center.decideApproval(a.id, { decision: "approved" }), /已处理/);
  cleanup(dir);
});

// ---------------------------------------------------------------------------
// 历史与持久化重载
// ---------------------------------------------------------------------------

test("history persists across reloads and is capped at 30 newest handled entries", () => {
  const { dir, filePath, center } = makeCenter();
  const decidedIds = [];
  for (let i = 0; i < 35; i += 1) {
    const item = center.createApproval({ title: `批量审批 ${i}` });
    center.decideApproval(item.id, { decision: i % 2 === 0 ? "approved" : "skipped" });
    decidedIds.push(item.id);
  }
  // 再加 2 条 pending。
  const pendingA = center.createApproval({ title: "仍待处理 A" });
  const pendingB = center.createApproval({ title: "仍待处理 B" });

  const reloaded = createApprovalCenter({ filePath });
  assert.equal(reloaded.listApprovals({ status: "pending" }).length, 2);
  assert.equal(reloaded.getApproval(pendingA.id).status, "pending");
  assert.equal(reloaded.getApproval(pendingB.id).status, "pending");

  const snap = reloaded.getSnapshot();
  assert.equal(snap.approvals.length, 2);
  assert.equal(snap.pendingCount, 2);
  assert.equal(snap.history.length, 30);
  // history 最多 30 条，且都是已处理条目。
  for (const item of snap.history) {
    assert.ok(item.status === "approved" || item.status === "skipped" || item.status === "rejected");
    assert.ok(decidedIds.includes(item.id));
  }
  // 全部 35 条已处理条目仍在盘上。
  assert.equal(reloaded.listApprovals({ status: "approved" }).length, 18);
  assert.equal(reloaded.listApprovals({ status: "skipped" }).length, 17);
  cleanup(dir);
});

test("decisions and failure state persist atomically to disk", () => {
  const { dir, filePath, center } = makeCenter();
  const item = center.createApproval({ title: "持久化测试" });
  center.decideApproval(item.id, { decision: "rejected", note: "不通过", actor: "qa" });

  const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
  assert.equal(raw.version, 1);
  assert.equal(raw.approvals.length, 1);
  assert.equal(raw.approvals[0].status, "rejected");
  assert.equal(raw.approvals[0].decisionNote, "不通过");
  assert.equal(raw.approvals[0].decidedBy, "qa");
  assert.equal(raw.automations.length, 3);

  // 没有遗留 tmp 文件。
  const leftovers = fs.readdirSync(dir).filter((name) => name.includes(".tmp-"));
  assert.deepEqual(leftovers, []);

  // 重载后状态一致。
  const reloaded = createApprovalCenter({ filePath });
  assert.equal(reloaded.getApproval(item.id).status, "rejected");
  assert.equal(reloaded.getApproval(item.id).decisionNote, "不通过");

  // 损坏的 JSON 退回空存储并可自愈。
  fs.writeFileSync(filePath, "{ 这不是合法 JSON", "utf8");
  const healed = createApprovalCenter({ filePath });
  assert.equal(healed.listApprovals().length, 0);
  assert.equal(healed.listAutomations().length, 3);
  const fresh = healed.createApproval({ title: "自愈后新建" });
  assert.equal(JSON.parse(fs.readFileSync(filePath, "utf8")).approvals[0].id, fresh.id);
  cleanup(dir);
});

// ---------------------------------------------------------------------------
// maxApprovals 裁剪
// ---------------------------------------------------------------------------

test("maxApprovals trims oldest handled entries first and keeps capped after reload", () => {
  const { dir, filePath } = makeCenter({ maxApprovals: 3 });
  const center = createApprovalCenter({ filePath, maxApprovals: 3 });

  const a = center.createApproval({ title: "A" });
  const b = center.createApproval({ title: "B" });
  const c = center.createApproval({ title: "C" });
  center.decideApproval(a.id, { decision: "approved" });
  center.decideApproval(b.id, { decision: "approved" });

  // 当前 3 条，再建 1 条：超限 → 先裁最早的已处理（a），保留 B(已处理)、C(pending)、D(pending)。
  const d = center.createApproval({ title: "D" });
  const all = center.listApprovals({ limit: 50 });
  assert.equal(all.length, 3);
  assert.equal(center.getApproval(a.id), null);
  assert.ok(center.getApproval(b.id));
  assert.ok(center.getApproval(c.id));
  assert.ok(center.getApproval(d.id));

  // 全部为 pending 时，再超限则裁最早的 pending。
  const center2File = path.join(dir, "pending-cap.json");
  const center2 = createApprovalCenter({ filePath: center2File, maxApprovals: 2 });
  const p1 = center2.createApproval({ title: "P1" });
  const p2 = center2.createApproval({ title: "P2" });
  const p3 = center2.createApproval({ title: "P3" });
  assert.equal(center2.listApprovals().length, 2);
  assert.equal(center2.getApproval(p1.id), null);
  assert.ok(center2.getApproval(p2.id));
  assert.ok(center2.getApproval(p3.id));

  // 重载后上限仍生效。
  const reloaded = createApprovalCenter({ filePath, maxApprovals: 3 });
  assert.equal(reloaded.listApprovals({ limit: 50 }).length, 3);
  cleanup(dir);
});

// ---------------------------------------------------------------------------
// custom 自动化增删改
// ---------------------------------------------------------------------------

test("custom automation create validates input and clamps intervalMinutes", () => {
  const { dir, center } = makeCenter();
  const created = center.createAutomation({
    name: "每日工作汇总",
    roomId: "room_main",
    prompt: "汇总今天的任务与风险",
    intervalMinutes: 120,
  });
  assert.equal(created.kind, "room_prompt");
  assert.equal(created.builtin, false);
  assert.equal(created.name, "每日工作汇总");
  assert.equal(created.roomId, "room_main");
  assert.equal(created.prompt, "汇总今天的任务与风险");
  assert.equal(created.intervalMinutes, 120);
  assert.equal(created.enabled, true);
  assert.equal(created.runCount, 0);
  assert.equal(created.lastRunAt, null);

  // 校验非空。
  assert.throws(() => center.createAutomation({ name: " ", roomId: "r", prompt: "p" }), /name/);
  assert.throws(() => center.createAutomation({ name: "n", roomId: "", prompt: "p" }), /roomId/);
  assert.throws(() => center.createAutomation({ name: "n", roomId: "r", prompt: "  " }), /prompt/);

  // 间隔钳制 5..10080。
  const tooSmall = center.createAutomation({ name: "n1", roomId: "r", prompt: "p", intervalMinutes: 1 });
  assert.equal(tooSmall.intervalMinutes, 5);
  const tooBig = center.createAutomation({ name: "n2", roomId: "r", prompt: "p", intervalMinutes: 999999 });
  assert.equal(tooBig.intervalMinutes, 10080);
  const zero = center.createAutomation({ name: "n3", roomId: "r", prompt: "p", intervalMinutes: 0 });
  assert.equal(zero.intervalMinutes, 5);
  const weird = center.createAutomation({ name: "n4", roomId: "r", prompt: "p", intervalMinutes: "abc" });
  assert.equal(weird.intervalMinutes, 60);
  cleanup(dir);
});

test("custom automation update / delete and builtin protection", () => {
  const { dir, filePath, center } = makeCenter();
  const custom = center.createAutomation({
    name: "旧名字",
    roomId: "room_1",
    prompt: "旧提示词",
    intervalMinutes: 30,
  });

  const updated = center.updateAutomation(custom.id, {
    name: "新名字",
    roomId: "room_2",
    prompt: "新提示词",
    enabled: false,
    intervalMinutes: 999999,
  });
  assert.equal(updated.name, "新名字");
  assert.equal(updated.roomId, "room_2");
  assert.equal(updated.prompt, "新提示词");
  assert.equal(updated.enabled, false);
  assert.equal(updated.intervalMinutes, 10080);
  assert.equal(updated.id, custom.id);
  assert.equal(updated.createdAt, custom.createdAt);

  // 非法字段 / 置空校验。
  assert.throws(() => center.updateAutomation(custom.id, { kind: "room_prompt" }), /不支持/);
  assert.throws(() => center.updateAutomation(custom.id, { builtin: true }), /不支持/);
  assert.throws(() => center.updateAutomation(custom.id, { name: "  " }), /name/);
  assert.throws(() => center.updateAutomation(custom.id, { prompt: "" }), /prompt/);
  assert.throws(() => center.updateAutomation("missing", { enabled: false }), /不存在/);
  // 校验失败不产生半更新。
  assert.equal(center.getAutomation(custom.id).name, "新名字");

  // builtin：只能改 enabled / intervalMinutes。
  const builtinEdited = center.updateAutomation("room-auto-maintenance", {
    enabled: false,
    intervalMinutes: 60,
  });
  assert.equal(builtinEdited.enabled, false);
  assert.equal(builtinEdited.intervalMinutes, 60);
  assert.equal(builtinEdited.builtin, true);
  assert.equal(builtinEdited.name, "房间自动归档与存档巡检");
  assert.throws(() => center.updateAutomation("room-auto-maintenance", { name: "改名" }), /内置/);
  assert.throws(() => center.updateAutomation("room-auto-maintenance", { prompt: "x" }), /内置/);
  assert.equal(center.getAutomation("room-auto-maintenance").name, "房间自动归档与存档巡检");

  // 重载后 custom 修改仍在。
  const reloaded = createApprovalCenter({ filePath });
  assert.equal(reloaded.getAutomation(custom.id).name, "新名字");
  assert.equal(reloaded.getAutomation("room-auto-maintenance").enabled, false);

  // 删除 custom 成功，删除 builtin 拒绝。
  const deleted = reloaded.deleteAutomation(custom.id);
  assert.equal(deleted.deleted, true);
  assert.equal(reloaded.getAutomation(custom.id), null);
  assert.throws(() => reloaded.deleteAutomation("muse-radar-scan"), /内置/);
  assert.throws(() => reloaded.deleteAutomation("missing"), /不存在/);
  // builtin 仍在，重载后 custom 不复活。
  assert.equal(reloaded.listAutomations().length, 3);
  const reloadedAgain = createApprovalCenter({ filePath });
  assert.equal(reloadedAgain.getAutomation(custom.id), null);
  cleanup(dir);
});

// ---------------------------------------------------------------------------
// getDueAutomations 到期计算
// ---------------------------------------------------------------------------

test("getDueAutomations returns enabled never-run or interval-elapsed tasks", () => {
  const { dir, center } = makeCenter();
  // 初始：3 条 builtin 全 enabled 且从未运行 → 全到期。
  const initial = center.getDueAutomations(1_000_000);
  assert.equal(initial.length, 3);
  assert.ok(initial.every((item) => item.id.startsWith("inbox-") || item.id.includes("-")));

  const base = Date.parse("2026-12-26T00:00:00.000Z");
  // muse-radar-scan 间隔 10 分钟；记录一次成功运行。
  center.recordAutomationRun("muse-radar-scan", { ok: true, summary: "扫描完成", ranAt: new Date(base).toISOString() });
  const afterRun = center.getDueAutomations(base + 9 * 60_000);
  assert.equal(afterRun.find((item) => item.id === "muse-radar-scan"), undefined);
  // 恰好到 10 分钟边界 → 到期。
  const atBoundary = center.getDueAutomations(base + 10 * 60_000);
  assert.ok(atBoundary.find((item) => item.id === "muse-radar-scan"));
  assert.equal(center.getAutomation("muse-radar-scan").runCount, 1);
  assert.equal(center.getAutomation("muse-radar-scan").lastStatus, "ok");
  assert.equal(center.getAutomation("muse-radar-scan").lastSummary, "扫描完成");

  // 禁用后不再到期；启用后回来。
  center.updateAutomation("muse-radar-scan", { enabled: false });
  assert.equal(
    center.getDueAutomations(base + 60 * 60_000).find((item) => item.id === "muse-radar-scan"),
    undefined
  );
  center.updateAutomation("muse-radar-scan", { enabled: true });
  assert.ok(center.getDueAutomations(base + 60 * 60_000).find((item) => item.id === "muse-radar-scan"));

  // 失败运行也要更新 lastStatus。
  center.recordAutomationRun("muse-radar-scan", { ok: false, summary: "超时" });
  assert.equal(center.getAutomation("muse-radar-scan").lastStatus, "error");
  assert.equal(center.getAutomation("muse-radar-scan").runCount, 2);
  assert.throws(() => center.recordAutomationRun("missing", { ok: true }), /不存在/);
  cleanup(dir);
});

// ---------------------------------------------------------------------------
// getSnapshot 聚合：desktopInbox + Muse 告警
// ---------------------------------------------------------------------------

test("getSnapshot aggregates pending approvals, history, inbox and museGuard alerts", () => {
  const { dir, center } = makeCenter();
  const pending = center.createApproval({ title: "待批准", severity: "high" });
  const approved = center.createApproval({ title: "已批准" });
  center.decideApproval(approved.id, { decision: "approved" });

  // 伪造 desktopInbox：list({limit}) 返回 pending/claimed/done/error 混合。
  let receivedQuery = null;
  const desktopInbox = {
    list(query) {
      receivedQuery = query;
      return [
        { taskId: "t1", status: "pending", prompt: "一" },
        { taskId: "t2", status: "claimed", prompt: "二" },
        { taskId: "t3", status: "done", prompt: "三" },
        { taskId: "t4", status: "error", prompt: "四" },
        { taskId: "t5", status: "pending", prompt: "五" },
      ];
    },
  };

  // blocked -> critical
  const blockedSnap = center.getSnapshot({
    desktopInbox,
    health: { museGuard: { blocked: true, usedPercent: 97, blockReason: "usedPercent >= 95%", resetsOn: "2026-12-30" } },
  });
  assert.deepEqual(receivedQuery, { limit: 30 });
  assert.equal(blockedSnap.approvals.length, 1);
  assert.equal(blockedSnap.approvals[0].id, pending.id);
  assert.equal(blockedSnap.history.length, 1);
  assert.equal(blockedSnap.history[0].id, approved.id);
  assert.equal(blockedSnap.inboxPending.length, 3);
  assert.deepEqual(blockedSnap.inboxPending.map((i) => i.taskId), ["t1", "t2", "t5"]);
  assert.equal(blockedSnap.alerts.length, 1);
  assert.equal(blockedSnap.alerts[0].level, "critical");
  assert.equal(blockedSnap.alerts[0].source, "museGuard");
  // pendingCount = 审批 pending + 收件箱 pending/claimed + critical 告警数
  assert.equal(blockedSnap.pendingCount, 1 + 3 + 1);
  assert.equal(blockedSnap.automations.length, 3);
  assert.ok(blockedSnap.updatedAt);

  // 仅 usedPercent >= 90 且未 blocked -> warning（不计入 pendingCount）。
  const warnSnap = center.getSnapshot({
    desktopInbox,
    health: { museGuard: { blocked: false, usedPercent: 90 } },
  });
  assert.equal(warnSnap.alerts.length, 1);
  assert.equal(warnSnap.alerts[0].level, "warning");
  assert.equal(warnSnap.pendingCount, 1 + 3);

  // usedPercent 低于 90 -> 无告警。
  const calmSnap = center.getSnapshot({
    desktopInbox,
    health: { museGuard: { blocked: false, usedPercent: 89.9 } },
  });
  assert.equal(calmSnap.alerts.length, 0);
  assert.equal(calmSnap.pendingCount, 1 + 3);

  // 无 desktopInbox / 无 health 也不炸。
  const bare = center.getSnapshot();
  assert.equal(bare.inboxPending.length, 0);
  assert.equal(bare.alerts.length, 0);
  assert.equal(bare.pendingCount, 1);

  // desktopInbox.list 抛异常时降级为空列表，不影响审批快照。
  const throwing = center.getSnapshot({
    desktopInbox: { list: () => { throw new Error("boom"); } },
    health: null,
  });
  assert.equal(throwing.inboxPending.length, 0);
  assert.equal(throwing.pendingCount, 1);
  cleanup(dir);
});

test("getSnapshot keeps pending approvals newest-first and history newest-decided-first", () => {
  const { dir, center } = makeCenter();
  const a = center.createApproval({ title: "第一" });
  const b = center.createApproval({ title: "第二" });
  const c = center.createApproval({ title: "第三" });
  // 先处置 c，再处置 a（b 保持 pending）。
  center.decideApproval(c.id, { decision: "approved" });
  center.decideApproval(a.id, { decision: "rejected" });

  const snap = center.getSnapshot();
  assert.deepEqual(snap.approvals.map((x) => x.id), [b.id]);
  // history 按 decidedAt 倒序：a（后处置）在 c 前面。
  assert.deepEqual(snap.history.map((x) => x.id), [a.id, c.id]);
  cleanup(dir);
});

// ---------------------------------------------------------------------------
// getMobileSnapshot 体积限制
// ---------------------------------------------------------------------------

test("getMobileSnapshot stays under 80 KiB UTF-8 with thousands of noisy entries", () => {
  const { dir, center } = makeCenter();

  // 灌入大量 pending 审批 + 历史，带超长 summary / payload / 中文（3 字节 UTF-8）。
  for (let i = 0; i < 60; i += 1) {
    center.createApproval({
      title: `条目 ${i} ${"标题".repeat(40)}`,
      summary: "摘要内容很长".repeat(60),
      roomId: `room_${i}`,
      roomName: "房间名称".repeat(10),
      payload: { blob: "x".repeat(4000), index: i },
      dedupeKey: `k-${i}`,
    });
  }
  for (let i = 0; i < 40; i += 1) {
    const item = center.createApproval({
      title: `已处理 ${i}`,
      summary: "说明".repeat(80),
    });
    center.decideApproval(item.id, { decision: "approved", note: "备注".repeat(50) });
  }
  for (let i = 0; i < 20; i += 1) {
    center.createAutomation({
      name: `自动化 ${i}`,
      roomId: `room_${i}`,
      prompt: "提示词".repeat(100),
      intervalMinutes: 30 + i,
    });
  }

  const desktopInbox = {
    list() {
      return Array.from({ length: 30 }, (_, i) => ({
        taskId: `task_${i}`,
        target: "muse",
        status: i % 2 === 0 ? "pending" : "claimed",
        prompt: "任务提示词".repeat(50),
        roomName: "房间".repeat(10),
        createdAt: new Date(Date.UTC(2026, 11, 26, 0, i)).toISOString(),
      }));
    },
  };
  const health = {
    museGuard: { blocked: false, usedPercent: 91, resetsOn: "2026-12-30", blockReason: "x".repeat(5000) },
  };

  const mobile = center.getMobileSnapshot({ desktopInbox, health });
  const bytes = Buffer.byteLength(JSON.stringify(mobile), "utf8");
  assert.ok(bytes <= MOBILE_SNAPSHOT_MAX_BYTES, `mobile snapshot ${bytes} bytes exceeds 80 KiB`);
  assert.ok(bytes <= 80 * 1024);
  assert.equal(MOBILE_SNAPSHOT_MAX_BYTES, 80 * 1024);

  // 结构完整，且告警/审批/自动化都被保留（至少各 1 条）。
  assert.equal(typeof mobile.generatedAt, "string");
  assert.ok(mobile.approvals.length > 0);
  assert.ok(mobile.history.length > 0);
  assert.ok(mobile.inboxPending.length > 0);
  assert.ok(mobile.automations.length > 0);
  assert.ok(mobile.alerts.length > 0);
  assert.equal(mobile.alerts[0].level, "warning");
  assert.ok(mobile.pendingCount > 0);
  // 超长字段被截断。
  assert.ok(mobile.approvals[0].summary.length <= 120);
  assert.equal(mobile.approvals[0].payload, undefined);
  assert.ok(mobile.alerts[0].summary.length <= 120);
  cleanup(dir);
});

test("getMobileSnapshot with empty state is tiny and plain JSON-safe", () => {
  const { dir, center } = makeCenter();
  const mobile = center.getMobileSnapshot();
  const json = JSON.stringify(mobile);
  assert.ok(Buffer.byteLength(json, "utf8") <= 80 * 1024);
  assert.equal(mobile.pendingCount, 0);
  assert.deepEqual(mobile.approvals, []);
  assert.deepEqual(mobile.history, []);
  assert.deepEqual(mobile.inboxPending, []);
  assert.deepEqual(mobile.alerts, []);
  assert.equal(mobile.automations.length, 3);
  assert.equal(mobile.truncated, false);
  // 返回值必须可往返 JSON。
  assert.deepEqual(JSON.parse(json), mobile);
  cleanup(dir);
});

test("getMobileSnapshot truncates single monstrous entry to stay within budget", () => {
  const { dir, center } = makeCenter();
  center.createApproval({
    title: "巨大条目",
    summary: "汉".repeat(500_000),
  });
  const mobile = center.getMobileSnapshot();
  const bytes = Buffer.byteLength(JSON.stringify(mobile), "utf8");
  assert.ok(bytes <= 80 * 1024, `mobile snapshot ${bytes} bytes exceeds 80 KiB`);
  assert.equal(mobile.truncated, true);
  cleanup(dir);
});
