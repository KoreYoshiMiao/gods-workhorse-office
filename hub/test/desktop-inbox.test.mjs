import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { createDesktopInbox, DEFAULT_INBOX_FILE } from "../lib/desktop-inbox.mjs";

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "agenthub-desktop-inbox-"));
}

test("DEFAULT_INBOX_FILE points at ~/.agenthub-mesh/desktop-inbox.json", () => {
  assert.equal(DEFAULT_INBOX_FILE, path.join(os.homedir(), ".agenthub-mesh", "desktop-inbox.json"));
});

test("enqueue -> pull(claim) -> second pull returns empty", async () => {
  const dir = tmpDir();
  const inbox = createDesktopInbox({ filePath: path.join(dir, "inbox.json") });

  const item = await inbox.enqueue({
    target: "muse",
    prompt: "整理今天的收件箱",
    workspace: path.join(os.tmpdir(), "demo-workspace"),
    roomId: "room_1",
    roomName: "主调度室",
    traceId: "trace_1",
    hopCount: 2,
  });
  assert.match(item.taskId, /^ib_muse_\d+_[0-9a-f]{6}$/);
  assert.equal(item.status, "pending");
  assert.equal(item.target, "muse");
  assert.equal(item.roomId, "room_1");
  assert.equal(item.traceId, "trace_1");
  assert.equal(item.hopCount, 2);
  assert.equal(item.claimedAt, null);
  assert.equal(item.completedAt, null);
  assert.equal(item.result, null);

  const first = await inbox.pull({ target: "muse", limit: 5, claim: true });
  assert.equal(first.length, 1);
  assert.equal(first[0].taskId, item.taskId);
  assert.equal(first[0].status, "claimed");
  assert.ok(first[0].claimedAt);

  const second = await inbox.pull({ target: "muse", limit: 5, claim: true });
  assert.deepEqual(second, []);

  // 另一 target 不会拿到 muse 的任务。
  const geminiPull = await inbox.pull({ target: "gemini" });
  assert.deepEqual(geminiPull, []);

  await fsp.rm(dir, { recursive: true, force: true });
});

test("enqueue rejects invalid target and empty prompt; generated taskId can be overridden", async () => {
  const dir = tmpDir();
  const inbox = createDesktopInbox({ filePath: path.join(dir, "inbox.json") });

  await assert.rejects(() => inbox.enqueue({ target: "codex", prompt: "x" }), /muse.*gemini/);
  await assert.rejects(() => inbox.enqueue({ target: "gemini", prompt: "   " }), /prompt/);

  const fixed = await inbox.enqueue({ taskId: "ib_fixed_1", target: "gemini", prompt: "hello" });
  assert.equal(fixed.taskId, "ib_fixed_1");
  assert.equal(fixed.status, "pending");

  // 同一 taskId 再入队：覆盖旧记录而不是留两份。
  const again = await inbox.enqueue({ taskId: "ib_fixed_1", target: "gemini", prompt: "hello v2" });
  assert.equal(again.taskId, "ib_fixed_1");
  const listed = inbox.list({ target: "gemini" });
  assert.equal(listed.length, 1);
  assert.equal(listed[0].prompt, "hello v2");

  await fsp.rm(dir, { recursive: true, force: true });
});

test("complete updates status and atomically writes a valid .receipt.json", async () => {
  const dir = tmpDir();
  const receiptDir = path.join(dir, "nested", "receipts");
  const receiptPath = path.join(receiptDir, "ib_muse_1.receipt.json");
  const inbox = createDesktopInbox({ filePath: path.join(dir, "inbox.json") });

  const item = await inbox.enqueue({
    taskId: "ib_muse_1",
    target: "muse",
    prompt: "写回执",
    receiptPath,
  });

  const res = await inbox.complete({
    taskId: item.taskId,
    status: "done",
    summary: "全部完成",
    filesChanged: ["a.txt", "b.txt"],
    nextSteps: ["复核", "提交"],
  });
  assert.equal(res.ok, true);
  assert.equal(res.receiptWritten, true);
  assert.equal(res.item.status, "done");
  assert.ok(res.item.completedAt);
  assert.equal(res.item.result.summary, "全部完成");
  assert.deepEqual(res.item.result.filesChanged, ["a.txt", "b.txt"]);
  assert.deepEqual(res.item.result.nextSteps, ["复核", "提交"]);

  // 回执文件真实存在、是合法 JSON、字段与 taskId 一致。
  assert.ok(fs.existsSync(receiptPath));
  const receipt = JSON.parse(await fsp.readFile(receiptPath, "utf8"));
  assert.equal(receipt.taskId, item.taskId);
  assert.equal(receipt.status, "done");
  assert.equal(receipt.summary, "全部完成");
  assert.deepEqual(receipt.filesChanged, ["a.txt", "b.txt"]);
  assert.deepEqual(receipt.nextSteps, ["复核", "提交"]);

  // 目录里不残留临时文件（原子写 rename 后只剩回执）。
  const leftovers = fs.readdirSync(receiptDir).filter((f) => f.includes(".tmp-"));
  assert.deepEqual(leftovers, []);

  // 未找到任务时返回结构化错误。
  const missing = await inbox.complete({ taskId: "nope", summary: "x" });
  assert.deepEqual(missing, { ok: false, error: "task not found" });

  await fsp.rm(dir, { recursive: true, force: true });
});

test("complete without receiptPath does not write a receipt", async () => {
  const dir = tmpDir();
  const inbox = createDesktopInbox({ filePath: path.join(dir, "inbox.json") });
  const item = await inbox.enqueue({ target: "gemini", prompt: "no receipt" });
  const res = await inbox.complete({ taskId: item.taskId, status: "error", summary: "失败原因" });
  assert.equal(res.ok, true);
  assert.equal(res.receiptWritten, false);
  assert.equal(res.item.status, "error");

  await fsp.rm(dir, { recursive: true, force: true });
});

test("stale claimed task is auto-released back to pending after claimTtlMs", async () => {
  const dir = tmpDir();
  const filePath = path.join(dir, "inbox.json");
  let fakeNow = Date.parse("2027-01-01T00:00:00.000Z");
  const inbox = createDesktopInbox({ filePath, claimTtlMs: 1000, now: () => fakeNow });

  await inbox.enqueue({ taskId: "ib_stale", target: "muse", prompt: "long job" });
  const claimed = await inbox.pull({ target: "muse", claim: true });
  assert.equal(claimed.length, 1);
  assert.equal(claimed[0].status, "claimed");

  // 推进时钟超出 TTL，再 pull：应先被释放回 pending 并重新领取。
  fakeNow += 1500;
  const afterTtl = await inbox.pull({ target: "muse", claim: true });
  assert.equal(afterTtl.length, 1);
  assert.equal(afterTtl[0].taskId, "ib_stale");
  assert.equal(afterTtl[0].status, "claimed");

  // 未过 TTL 时不会重复领取。
  fakeNow += 200;
  const tooSoon = await inbox.pull({ target: "muse", claim: true });
  assert.deepEqual(tooSoon, []);

  await fsp.rm(dir, { recursive: true, force: true });
});

test("state persists across createDesktopInbox() reloads", async () => {
  const dir = tmpDir();
  const filePath = path.join(dir, "inbox.json");
  const first = createDesktopInbox({ filePath });

  const a = await first.enqueue({ taskId: "ib_a", target: "muse", prompt: "A" });
  const b = await first.enqueue({ taskId: "ib_b", target: "muse", prompt: "B" });
  await first.pull({ target: "muse", limit: 1, claim: true });
  await first.complete({ taskId: a.taskId, status: "done", summary: "A done" });

  // 重新加载：队列、状态、结果都在。
  const second = createDesktopInbox({ filePath });
  const all = second.list({ limit: 10 });
  assert.equal(all.length, 2);
  const reloadedA = all.find((x) => x.taskId === "ib_a");
  const reloadedB = all.find((x) => x.taskId === "ib_b");
  assert.equal(reloadedA.status, "done");
  assert.equal(reloadedA.result.summary, "A done");
  assert.equal(reloadedB.status, "pending");

  const remaining = await second.pull({ target: "muse", claim: true });
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].taskId, b.taskId);

  // list 按 createdAt 倒序，且只读不改状态。
  const listAgain = second.list({ target: "muse", status: "claimed" });
  assert.equal(listAgain.length, 1);
  assert.equal(listAgain[0].taskId, "ib_b");
  assert.equal(second.list({ target: "muse" }).length, 2);

  await fsp.rm(dir, { recursive: true, force: true });
});

test("maxItems trims oldest done/error records first", async () => {
  const dir = tmpDir();
  const inbox = createDesktopInbox({ filePath: path.join(dir, "inbox.json"), maxItems: 3 });

  await inbox.enqueue({ taskId: "ib_1", target: "muse", prompt: "1" });
  await inbox.enqueue({ taskId: "ib_2", target: "muse", prompt: "2" });
  await inbox.enqueue({ taskId: "ib_3", target: "muse", prompt: "3" });
  await inbox.complete({ taskId: "ib_1", status: "done", summary: "done 1" });
  await inbox.complete({ taskId: "ib_2", status: "error", summary: "err 2" });

  // 再入队一条：应优先裁掉最早的 done/error（ib_1），而不是 pending 的 ib_3。
  await inbox.enqueue({ taskId: "ib_4", target: "muse", prompt: "4" });
  const ids = inbox.list({ limit: 10 }).map((x) => x.taskId).sort();
  assert.equal(ids.length, 3);
  assert.ok(!ids.includes("ib_1"), "oldest done item should be trimmed");
  assert.ok(ids.includes("ib_3") && ids.includes("ib_4"));

  await fsp.rm(dir, { recursive: true, force: true });
});

test("setReceiptPath aligns the queue item's receipt path", async () => {
  const dir = tmpDir();
  const filePath = path.join(dir, "inbox.json");
  const inbox = createDesktopInbox({ filePath });
  const item = await inbox.enqueue({ target: "muse", prompt: "align me" });

  const updated = await inbox.setReceiptPath(item.taskId, path.join(dir, "real.receipt.json"));
  assert.equal(updated.receiptPath, path.join(dir, "real.receipt.json"));
  assert.equal(updated.status, "pending");

  const reloaded = createDesktopInbox({ filePath }).list({ limit: 5 })[0];
  assert.equal(reloaded.receiptPath, path.join(dir, "real.receipt.json"));

  assert.equal(await inbox.setReceiptPath("missing", "x"), null);

  await fsp.rm(dir, { recursive: true, force: true });
});
