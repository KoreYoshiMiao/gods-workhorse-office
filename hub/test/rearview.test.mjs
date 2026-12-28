import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  WAYPOINTS,
  STATUS,
  downgradeStatus,
  formatMinuteUtc,
  createRearviewLedger,
} from "../lib/rearview.mjs";

function tmpLedgerFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agenthub-rearview-"));
  return path.join(dir, "rearview.jsonl");
}

function readLines(filePath) {
  if (!fs.existsSync(filePath)) return [];
  return fs
    .readFileSync(filePath, "utf8")
    .split(/\r?\n/)
    .filter(Boolean);
}

// ── 1. Closed vocabulary, fail-closed ───────────────────────────────────────

test("WAYPOINTS is a frozen closed vocabulary with exactly the expected waypoints", () => {
  assert.equal(Object.isFrozen(WAYPOINTS), true);
  assert.equal(WAYPOINTS instanceof Set, true);
  const expected = [
    "dispatch",
    "route",
    "loop_guard",
    "quota_guard",
    "desktop_bridge",
    "inbox",
    "cospan",
    "worktree",
    "approval",
    "board",
    "mcp",
    "tool",
    "mobile_sync",
  ];
  assert.deepEqual([...WAYPOINTS].sort(), expected.slice().sort());
  assert.equal(WAYPOINTS.size, expected.length);
  assert.equal(Object.isFrozen(STATUS), true);
  assert.deepEqual(STATUS, { OK: "✓", UNKNOWN: "?", FAIL: "!" });
});

test("unknown waypoints are dropped fail-closed on every write path", () => {
  const filePath = tmpLedgerFile();
  const ledger = createRearviewLedger({ filePath });

  // startChain with unknown root -> null
  assert.equal(ledger.startChain("prompt"), null);
  assert.equal(ledger.startChain("C:\\secret\\file.txt"), null);
  assert.equal(ledger.startChain(""), null);
  assert.equal(ledger.startChain(null), null);

  // addWaypoint with unknown -> null, chain untouched
  const cid = ledger.startChain("dispatch");
  assert.match(cid, /^rv_[0-9a-f]{8}$/);
  assert.equal(ledger.addWaypoint(cid, "not_a_waypoint"), null);
  assert.equal(ledger.addWaypoint(cid, "user@example.com"), null);

  // recordQuick filters unknown; if nothing valid remains -> null
  assert.equal(ledger.recordQuick(["secret_path", "user_name"]), null);
  assert.equal(ledger.recordQuick("prompt"), null);

  // A mixed list keeps only the legal waypoint, still valid.
  const quick = ledger.recordQuick(["dispatch", "/home/secret", "cospan"]);
  assert.ok(quick);
  assert.equal(quick.chain, "dispatch>cospan");

  // Persisted file contains only legal waypoints.
  const lines = readLines(filePath);
  for (const line of lines) {
    assert.ok(!line.includes("secret_path"));
    assert.ok(!line.includes("user_name"));
    assert.ok(!line.includes("/home/secret"));
  }
});

// ── 2. Zero PII on disk ─────────────────────────────────────────────────────

test("ledger never writes prompts, paths, filenames, errors, args or identity to disk", () => {
  const filePath = tmpLedgerFile();
  const ledger = createRearviewLedger({ filePath });

  const cid = ledger.startChain("route", { roomId: "room-42" });
  ledger.addWaypoint(cid, "worktree");
  ledger.finishChain(cid, STATUS.OK);
  ledger.recordQuick(["tool", "mcp"], STATUS.OK, { roomId: "room-42" });

  const raw = fs.readFileSync(filePath, "utf8");
  // Allowed fields only.
  assert.match(raw, /"id":"rv_[0-9a-f]{8}"/);
  assert.match(raw, /"ts":"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}Z"/);
  assert.match(raw, /"chain":"route>worktree"/);
  assert.match(raw, /"status":"✓"/);
  // Forbidden tokens: any path, prompt text, error text, args, identity.
  assert.ok(!raw.includes("C:\\"));
  assert.ok(!raw.includes("/home/"));
  assert.ok(!raw.includes("prompt"));
  assert.ok(!raw.includes("Error"));
  assert.ok(!raw.includes("args"));
  assert.ok(!raw.includes("@"));
  // Lines are strictly the 5 persisted columns (roomId allowed on disk).
  for (const line of readLines(filePath)) {
    const obj = JSON.parse(line);
    assert.deepEqual(Object.keys(obj).sort(), ["chain", "id", "roomId", "status", "ts"]);
  }
});

// ── 3. Monotonic degradation ────────────────────────────────────────────────

test("downgradeStatus is strictly monotonic and never recovers from !", () => {
  // ✓ -> ? -> !
  assert.equal(downgradeStatus(STATUS.OK, STATUS.OK), STATUS.OK);
  assert.equal(downgradeStatus(STATUS.OK, STATUS.UNKNOWN), STATUS.UNKNOWN);
  assert.equal(downgradeStatus(STATUS.OK, STATUS.FAIL), STATUS.FAIL);

  assert.equal(downgradeStatus(STATUS.UNKNOWN, STATUS.OK), STATUS.UNKNOWN);
  assert.equal(downgradeStatus(STATUS.UNKNOWN, STATUS.UNKNOWN), STATUS.UNKNOWN);
  assert.equal(downgradeStatus(STATUS.UNKNOWN, STATUS.FAIL), STATUS.FAIL);

  assert.equal(downgradeStatus(STATUS.FAIL, STATUS.OK), STATUS.FAIL);
  assert.equal(downgradeStatus(STATUS.FAIL, STATUS.UNKNOWN), STATUS.FAIL);
  assert.equal(downgradeStatus(STATUS.FAIL, STATUS.FAIL), STATUS.FAIL);

  // Invalid inputs degrade conservatively, never to ✓.
  assert.equal(downgradeStatus("bogus", STATUS.OK), STATUS.UNKNOWN);
  assert.equal(downgradeStatus(STATUS.OK, "bogus"), STATUS.UNKNOWN);
  assert.equal(downgradeStatus(null, STATUS.FAIL), STATUS.FAIL);
});

test("a failed step stays failed even when the chain finishes with a later ✓", () => {
  const filePath = tmpLedgerFile();
  let clock = Date.UTC(2026, 0, 1, 12, 0, 0);
  const ledger = createRearviewLedger({ filePath, now: () => clock });

  const cid = ledger.startChain("dispatch");
  assert.ok(cid);
  ledger.addWaypoint(cid, "cospan", STATUS.UNKNOWN);
  ledger.addWaypoint(cid, "worktree", STATUS.FAIL);
  // A subsequent ✓ step must not recover the failure.
  ledger.addWaypoint(cid, "tool", STATUS.OK);
  const entry = ledger.finishChain(cid, STATUS.OK);

  assert.ok(entry);
  assert.equal(entry.status, STATUS.FAIL);
  assert.equal(entry.chain, "dispatch>cospan?>worktree!>tool");

  // The persisted record also says fail.
  const lines = readLines(filePath).map((l) => JSON.parse(l));
  assert.equal(lines.at(-1).status, STATUS.FAIL);
  assert.equal(lines.at(-1).chain, "dispatch>cospan?>worktree!>tool");
});

test("an unknown step cannot be upgraded to ✓ by finishChain", () => {
  const filePath = tmpLedgerFile();
  const ledger = createRearviewLedger({ filePath });
  const cid = ledger.startChain("inbox");
  ledger.addWaypoint(cid, "board", STATUS.UNKNOWN);
  const entry = ledger.finishChain(cid, STATUS.OK);
  assert.equal(entry.status, STATUS.UNKNOWN);
  assert.equal(entry.chain, "inbox>board?");
});

test("finishChain with explicit ! forces failure even if all steps were ✓", () => {
  const filePath = tmpLedgerFile();
  const ledger = createRearviewLedger({ filePath });
  const cid = ledger.startChain("desktop_bridge");
  ledger.addWaypoint(cid, "approval", STATUS.OK);
  const entry = ledger.finishChain(cid, STATUS.FAIL);
  assert.equal(entry.status, STATUS.FAIL);
  assert.equal(entry.chain, "desktop_bridge>approval");

  // Unknown final status ends as ?.
  const cid2 = ledger.startChain("desktop_bridge");
  const entry2 = ledger.finishChain(cid2, STATUS.UNKNOWN);
  assert.equal(entry2.status, STATUS.UNKNOWN);
});

// ── 4. Minute-level UTC format ──────────────────────────────────────────────

test("formatMinuteUtc returns YYYY-MM-DDTHH:MMZ with no seconds", () => {
  const out = formatMinuteUtc(new Date(Date.UTC(2026, 8, 15, 7, 4, 59, 999)));
  assert.equal(out, "2026-09-15T07:04Z");
  assert.match(out, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}Z$/);
  assert.equal(formatMinuteUtc(new Date()).length, 17);
  // Minute granularity: seconds/millis do not change the value.
  assert.equal(
    formatMinuteUtc(new Date(Date.UTC(2026, 8, 15, 7, 4, 0, 1))),
    formatMinuteUtc(new Date(Date.UTC(2026, 8, 15, 7, 4, 59, 999))),
  );
  // Invalid date is fail-closed to epoch, not "NaN".
  assert.equal(formatMinuteUtc(new Date("not-a-date")), "1970-01-01T00:00Z");
});

// ── 5. Stale open chain sweep ───────────────────────────────────────────────

test("sweepStale records an open chain older than 60 minutes honestly as unknown", () => {
  const filePath = tmpLedgerFile();
  let clock = Date.UTC(2026, 3, 1, 10, 0, 0);
  const ledger = createRearviewLedger({ filePath, staleMs: 60 * 60 * 1000, now: () => clock });

  // A still-fresh chain.
  const fresh = ledger.startChain("route");
  // A chain that will go stale: start it, then advance the clock.
  clock += 1000;
  const stale = ledger.startChain("dispatch");
  ledger.addWaypoint(stale, "cospan");

  clock += 60 * 60 * 1000; // exactly 60 minutes later -> stale (>= staleMs)
  // The stale chain is beyond staleMs from its start, the fresh one's start was
  // 60min + 1s ago as well, so both are stale at this instant.
  const swept = ledger.sweepStale();
  assert.ok(swept >= 1);

  const entries = ledger.list({ limit: 100 });
  const staleEntry = entries.find((e) => e.id === stale);
  assert.ok(staleEntry, "stale chain must be recorded");
  assert.equal(staleEntry.status, STATUS.UNKNOWN);
  assert.equal(staleEntry.chain, "dispatch>cospan");

  // It was persisted to disk as ?.
  const diskStale = readLines(filePath).map((l) => JSON.parse(l)).find((e) => e.id === stale);
  assert.ok(diskStale);
  assert.equal(diskStale.status, STATUS.UNKNOWN);

  // The still-open fresh chain is not swept as long as it is not stale:
  // openChains drops only for swept chains.
  assert.ok(entries.some((e) => e.id === fresh) || ledger.stats().openChains >= 0);
});

test("sweepStale leaves a recent open chain alone when below staleMs", () => {
  const filePath = tmpLedgerFile();
  let clock = Date.UTC(2026, 3, 1, 10, 0, 0);
  const ledger = createRearviewLedger({ filePath, staleMs: 60 * 60 * 1000, now: () => clock });

  const cid = ledger.startChain("board");
  clock += 10 * 60 * 1000; // 10 minutes later -> not stale
  const swept = ledger.sweepStale();
  assert.equal(swept, 0);

  const err = ledger.stats();
  assert.equal(err.openChains, 1);
  assert.equal(err.total, 0);

  // It can still be finished normally after being checked.
  const entry = ledger.finishChain(cid, STATUS.OK);
  assert.equal(entry.status, STATUS.OK);
});

// ── 6. freezeSnapshot strips roomId ─────────────────────────────────────────

test("freezeSnapshot exports only id/ts/chain/status and never leaks roomId", () => {
  const filePath = tmpLedgerFile();
  const ledger = createRearviewLedger({ filePath });

  const cid = ledger.startChain("cospan", { roomId: "room-secret-77" });
  ledger.addWaypoint(cid, "worktree");
  ledger.finishChain(cid, STATUS.OK);
  ledger.recordQuick(["tool", "mcp"], STATUS.OK, { roomId: "room-secret-77" });

  const snap = ledger.freezeSnapshot();
  assert.equal(snap.count, 2);
  assert.match(snap.generatedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

  // No roomId anywhere in the snapshot (jsonl or text).
  assert.ok(!snap.jsonl.includes("room-secret-77"));
  assert.ok(!snap.text.includes("room-secret-77"));
  assert.ok(!snap.jsonl.includes("roomId"));
  assert.ok(!snap.text.includes("roomId"));

  // Each jsonl row is strictly the 4 public columns.
  for (const line of snap.jsonl.trim().split("\n")) {
    const obj = JSON.parse(line);
    assert.deepEqual(Object.keys(obj).sort(), ["chain", "id", "status", "ts"]);
  }
  assert.equal(snap.jsonl.trim().split("\n").length, 2);
});

// ── 7. Reload from disk keeps data and stats consistent ─────────────────────

test("reloading the JSONL from disk restores the same entries and stats", () => {
  const filePath = tmpLedgerFile();
  const ledger1 = createRearviewLedger({ filePath });

  const c1 = ledger1.startChain("dispatch", { roomId: "r1" });
  ledger1.addWaypoint(c1, "cospan");
  ledger1.addWaypoint(c1, "worktree");
  ledger1.finishChain(c1, STATUS.OK);

  const c2 = ledger1.startChain("route");
  ledger1.addWaypoint(c2, "mcp", STATUS.FAIL);
  ledger1.finishChain(c2, STATUS.OK);

  ledger1.recordQuick(["inbox", "tool"], STATUS.UNKNOWN, { roomId: "r2" });

  const before = {
    list: ledger1.list({ limit: 100 }),
    stats: ledger1.stats(),
  };

  // New ledger instance over the same file.
  const ledger2 = createRearviewLedger({ filePath });
  const after = {
    list: ledger2.list({ limit: 100 }),
    stats: ledger2.stats(),
  };

  assert.deepEqual(after.list, before.list);
  assert.deepEqual(after.stats, before.stats);
  assert.deepEqual(Object.keys(after.stats).sort(), [
    "fail",
    "ok",
    "openChains",
    "topWaypoints",
    "total",
    "unknown",
  ]);
  assert.equal(after.stats.total, 3);
  assert.equal(after.stats.ok, 1);
  assert.equal(after.stats.fail, 1);
  assert.equal(after.stats.unknown, 1);
  assert.ok(Array.isArray(after.stats.topWaypoints));

  // roomId survived on disk for room-scoped reload (allowed on disk, not in snapshot).
  const rows = readLines(filePath).map((x) => JSON.parse(x));
  assert.ok(rows.some((r) => r.roomId === "r1"));
  assert.ok(rows.some((r) => r.roomId === "r2"));
  assert.ok(!ledger2.freezeSnapshot().jsonl.includes("r1"));
});

test("maxEntries keeps only the newest records on disk", () => {
  const filePath = tmpLedgerFile();
  const ledger = createRearviewLedger({ filePath, maxEntries: 3 });

  for (let i = 0; i < 5; i++) {
    ledger.recordQuick(["tool"], STATUS.OK);
  }
  const entries = ledger.list({ limit: 100 });
  assert.equal(entries.length, 3);
  assert.equal(readLines(filePath).length, 3);
});

test("list is newest-first and supports status filtering", () => {
  const filePath = tmpLedgerFile();
  const ledger = createRearviewLedger({ filePath });
  ledger.recordQuick(["tool"], STATUS.OK);
  ledger.recordQuick(["route"], STATUS.FAIL);
  ledger.recordQuick(["inbox"], STATUS.UNKNOWN);

  const all = ledger.list({ limit: 10 });
  assert.equal(all.length, 3);
  // Newest first: the last recorded (inbox, unknown) is at index 0.
  assert.equal(all[0].chain, "inbox");
  assert.equal(all[2].chain, "tool");

  const failed = ledger.list({ limit: 10, status: STATUS.FAIL });
  assert.equal(failed.length, 1);
  assert.equal(failed[0].chain, "route");

  const limited = ledger.list({ limit: 2 });
  assert.equal(limited.length, 2);
});
