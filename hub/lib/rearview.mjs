/**
 * rearview.mjs — Zero-dependency, privacy-preserving "rearview" ledger.
 *
 * Inspired by Alma's closed-vocabulary ledger: every persisted record is
 * built exclusively from a closed waypoint vocabulary (WAYPOINTS), a
 * minute-granularity UTC timestamp, a monotonic status (✓ → ? → !), and
 * an opaque chain id. Nothing else — no prompt, no path, no filename, no
 * error message, no tool arguments, no user identity — ever reaches disk.
 *
 * PURE NODE ESM. ZERO NETWORK. ZERO UPLOAD.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/** Closed waypoint vocabulary. Anything outside this set is dropped. */
export const WAYPOINTS = Object.freeze(
  new Set([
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
  ]),
);

/** Closed status vocabulary. ✓ = ok, ? = unknown, ! = fail. */
export const STATUS = Object.freeze({
  OK: "✓",
  UNKNOWN: "?",
  FAIL: "!",
});

const STATUS_RANK = Object.freeze({
  [STATUS.OK]: 0,
  [STATUS.UNKNOWN]: 1,
  [STATUS.FAIL]: 2,
});

const OPEN_STATUS = STATUS.UNKNOWN;

function statusRank(status) {
  return Object.prototype.hasOwnProperty.call(STATUS_RANK, status)
    ? STATUS_RANK[status]
    : null;
}

/**
 * Strictly monotonic degradation: ✓ → ? → !.
 *
 * Once a chain has reached "!" it can never go back to "?" or "✓".
 * Unknown/invalid previous status degrades conservatively to "?" (or "!"
 * when the next status is "!"). Unknown/invalid next status degrades to "?".
 */
export function downgradeStatus(prev, next) {
  const prevRank = statusRank(prev);
  const nextRank = statusRank(next);

  // Once failed, never recover.
  if (prev === STATUS.FAIL) return STATUS.FAIL;

  // An explicit failure always wins over any earlier state.
  if (next === STATUS.FAIL) return STATUS.FAIL;

  // Invalid/unknown previous state is treated as "unknown".
  if (prevRank === null) {
    if (next === STATUS.OK) return STATUS.UNKNOWN;
    return STATUS.UNKNOWN;
  }

  // Invalid/unknown next state degrades to "unknown".
  if (nextRank === null) return STATUS.UNKNOWN;

  // Valid pair: take the worse (higher rank) of the two.
  return prevRank >= nextRank ? prev : next;
}

/**
 * Minute-granularity UTC timestamp: YYYY-MM-DDTHH:MMZ.
 *
 * Deliberately avoids seconds/milliseconds to reduce fingerprinting.
 */
export function formatMinuteUtc(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return "1970-01-01T00:00Z";
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(
    d.getUTCDate(),
  )}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}Z`;
}

function isValidWaypoint(name) {
  return typeof name === "string" && WAYPOINTS.has(name);
}

function newChainId() {
  return `rv_${crypto.randomBytes(4).toString("hex")}`;
}

/**
 * Create a privacy-preserving rearview ledger.
 *
 * Persistent format: JSONL at `filePath`, one line per closed/recorded chain.
 * Each line: { id, ts, chain, status, roomId }.
 * Fixed public snapshot columns: id, ts, chain, status.
 */
export function createRearviewLedger({
  filePath,
  maxEntries = 2000,
  staleMs = 60 * 60 * 1000,
  now = () => Date.now(),
} = {}) {
  if (!filePath || typeof filePath !== "string") {
    throw new Error("rearview ledger requires a filePath");
  }

  const entries = [];
  const open = new Map(); // chainId -> { id, tsMs, chain, status, roomId, steps }

  // Ensure parent directory exists.
  const parentDir = path.dirname(path.resolve(filePath));
  fs.mkdirSync(parentDir, { recursive: true });

  // Load existing JSONL from disk (tolerate missing/partial/garbage lines).
  function load() {
    let raw;
    try {
      raw = fs.readFileSync(filePath, "utf8");
    } catch (err) {
      if (err && err.code === "ENOENT") return;
      throw err;
    }
    entries.length = 0;
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const obj = JSON.parse(trimmed);
        if (
          obj &&
          typeof obj.id === "string" &&
          typeof obj.ts === "string" &&
          typeof obj.chain === "string" &&
          typeof obj.status === "string" &&
          statusRank(obj.status) !== null
        ) {
          entries.push({
            id: obj.id,
            ts: obj.ts,
            chain: obj.chain,
            status: obj.status,
            roomId: obj.roomId == null ? null : obj.roomId,
          });
        }
      } catch {
        // Skip corrupt lines. Fail-closed: never crash, never guess.
      }
    }
    trimToMax();
  }

  function trimToMax() {
    if (maxEntries > 0 && entries.length > maxEntries) {
      entries.splice(0, entries.length - maxEntries);
    }
  }

  function persist() {
    trimToMax();
    const body =
      entries.length === 0
        ? ""
        : entries.map((e) => JSON.stringify(serializePublic(e))).join("\n") + "\n";
    fs.writeFileSync(filePath, body, "utf8");
  }

  function serializePublic(e) {
    return {
      id: e.id,
      ts: e.ts,
      chain: e.chain,
      status: e.status,
      roomId: e.roomId == null ? null : e.roomId,
    };
  }

  load();

  function currentMs() {
    const v = Number(now());
    return Number.isFinite(v) ? v : Date.now();
  }

  function stepsToString(steps) {
    return steps
      .map((s) => (s.suffix ? `${s.waypoint}${s.suffix}` : s.waypoint))
      .join(">");
  }

  function startChain(rootWaypoint, { roomId = null } = {}) {
    if (!isValidWaypoint(rootWaypoint)) return null;
    const id = newChainId();
    const tsMs = currentMs();
    const ts = formatMinuteUtc(new Date(tsMs));
    const room = roomId == null ? null : String(roomId);
    const rec = {
      id,
      ts,
      tsMs,
      roomId: room,
      chain: rootWaypoint, // built from steps; root is the starting segment
      steps: [{ waypoint: rootWaypoint, suffix: "" }],
      status: OPEN_STATUS,
      degraded: false, // true once any step was ? or !
      failed: false,
      finished: false,
      finalStatus: null,
    };
    open.set(id, rec);
    return id;
  }

  function addWaypoint(chainId, waypoint, stepStatus = STATUS.OK) {
    const rec = open.get(chainId);
    if (!rec || rec.finished) return null;
    if (!isValidWaypoint(waypoint)) return null;

    // Validate status; anything invalid is treated as unknown.
    let suffix = "";
    if (stepStatus === STATUS.OK) {
      suffix = "";
    } else if (stepStatus === STATUS.UNKNOWN) {
      suffix = STATUS.UNKNOWN;
      rec.degraded = true;
      rec.status = downgradeStatus(rec.status, STATUS.UNKNOWN);
    } else if (stepStatus === STATUS.FAIL) {
      suffix = STATUS.FAIL;
      rec.degraded = true;
      rec.status = STATUS.FAIL;
      rec.failed = true;
    } else {
      // Invalid step status → fail-closed: unknown.
      suffix = STATUS.UNKNOWN;
      rec.degraded = true;
      rec.status = downgradeStatus(rec.status, STATUS.UNKNOWN);
    }

    rec.steps.push({ waypoint, suffix });
    rec.chain = stepsToString(rec.steps);
    return rec.chain;
  }

  function finishChain(chainId, finalStatus = STATUS.OK) {
    const rec = open.get(chainId);
    if (!rec || rec.finished) return null;

    // The open chain's status is "?" only as a placeholder; actual fitness is
    // derived from whether any step degraded and the explicit final status.
    let status;
    if (rec.failed || finalStatus === STATUS.FAIL) {
      status = STATUS.FAIL;
    } else if (finalStatus === STATUS.UNKNOWN) {
      status = STATUS.UNKNOWN;
    } else if (finalStatus === STATUS.OK) {
      status = rec.degraded ? STATUS.UNKNOWN : STATUS.OK;
    } else {
      // Invalid finalStatus → fail-closed: unknown.
      status = STATUS.UNKNOWN;
    }

    const entry = {
      id: rec.id,
      ts: rec.ts,
      chain: rec.chain,
      status,
      roomId: rec.roomId,
    };
    entries.push(entry);
    rec.finished = true;
    rec.finalStatus = status;
    open.delete(chainId);
    persist();
    return serializePublic(entry);
  }

  function recordQuick(waypoints, status = STATUS.OK, { roomId = null } = {}) {
    const list = Array.isArray(waypoints) ? waypoints : [waypoints];
    const filtered = list.filter((w) => isValidWaypoint(w));
    if (filtered.length === 0) return null;

    // A quick record without an explicit status: derive from list only.
    // Status must be a valid status; invalid → unknown (fail-closed).
    let finalStatus;
    if (status === STATUS.OK || status === STATUS.UNKNOWN || status === STATUS.FAIL) {
      finalStatus = status;
    } else {
      finalStatus = STATUS.UNKNOWN;
    }

    const id = newChainId();
    const tsMs = currentMs();
    const rec = {
      id,
      ts: formatMinuteUtc(new Date(tsMs)),
      tsMs,
      chain: filtered.join(">"),
      status: finalStatus,
      roomId: roomId == null ? null : String(roomId),
    };
    entries.push(rec);
    persist();
    return serializePublic(rec);
  }

  function sweepStale() {
    const nowMs = currentMs();
    const swept = [];
    for (const [id, rec] of [...open.entries()]) {
      if (nowMs - rec.tsMs >= staleMs) {
        // Honest: an abandoned open chain lands as unknown, not ok.
        const entry = {
          id: rec.id,
          ts: rec.ts,
          chain: rec.chain,
          status: OPEN_STATUS,
          roomId: rec.roomId,
        };
        entries.push(entry);
        rec.finished = true;
        rec.finalStatus = OPEN_STATUS;
        open.delete(id);
        swept.push(serializePublic(entry));
      }
    }
    if (swept.length > 0) persist();
    return swept.length;
  }

  function list({ limit = 50, status = null } = {}) {
    const lim = Number.isFinite(Number(limit)) && Number(limit) > 0 ? Number(limit) : 50;
    let out = entries.slice().reverse(); // newest first
    if (status != null) {
      out = out.filter((e) => e.status === status);
    }
    return out.slice(0, lim).map((e) => ({ ...serializePublic(e) }));
  }

  function stats() {
    const total = entries.length;
    let ok = 0;
    let unknown = 0;
    let fail = 0;
    const counts = new Map();
    for (const e of entries) {
      if (e.status === STATUS.OK) ok++;
      else if (e.status === STATUS.UNKNOWN) unknown++;
      else if (e.status === STATUS.FAIL) fail++;
      // Count waypoints from the chain field (strip suffixes).
      for (const part of String(e.chain || "").split(">")) {
        const waypoint = part.replace(/[!?]+$/, "");
        if (isValidWaypoint(waypoint)) {
          counts.set(waypoint, (counts.get(waypoint) || 0) + 1);
        }
      }
    }
    const topWaypoints = [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 10)
      .map(([waypoint, count]) => ({ waypoint, count }));
    return {
      total,
      ok,
      unknown,
      fail,
      openChains: open.size,
      topWaypoints,
    };
  }

  function freezeSnapshot() {
    // Strictly public columns only: id, ts, chain, status. NEVER roomId.
    const rows = entries.map((e) => ({
      id: e.id,
      ts: e.ts,
      chain: e.chain,
      status: e.status,
    }));
    const jsonl = rows.length
      ? rows.map((r) => JSON.stringify(r)).join("\n") + "\n"
      : "";
    const text = rows.length
      ? rows
          .map((r) => `${r.ts} ${r.status} ${r.id} ${r.chain}`)
          .join("\n") + "\n"
      : "";
    return {
      count: rows.length,
      generatedAt: new Date(currentMs()).toISOString(),
      jsonl,
      text,
    };
  }

  return {
    startChain,
    addWaypoint,
    finishChain,
    recordQuick,
    sweepStale,
    list,
    stats,
    freezeSnapshot,
  };
}
