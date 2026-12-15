#!/usr/bin/env node
/**
 * Meta Muse 95% Free Weekly Quota Hard Guard & Streamable HTTP MCP Proxy.
 *
 * Strictly binds to 127.0.0.1:47822 (loopback-only) with zero external npm dependencies.
 * Reads MuseStudio's local SQLite account quota in read-only mode before allowing
 * any non-read-only MCP tool call through to upstream Muse4AI.
 */

import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

// Loopback-only proxy: never let Clash/system HTTP_PROXY hijack 127.0.0.1 upstream fetch calls.
for (const key of [
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "http_proxy",
  "https_proxy",
  "ALL_PROXY",
  "all_proxy",
]) {
  delete process.env[key];
}
process.env.NODE_USE_ENV_PROXY = "0";

// ── Configuration ────────────────────────────────────────────────────────────

const LOOPBACK_HOST = "127.0.0.1";
const PORT = parsePort(process.env.MUSE_GUARD_PORT, 47822);
const UPSTREAM_URL = process.env.MUSE_UPSTREAM_URL || "http://127.0.0.1:47821/mcp";
function defaultMuseDbPath() {
  const home = os.homedir();
  if (process.platform === "win32") {
    return path.join(
      process.env.APPDATA || path.join(home, "AppData", "Roaming"),
      "MuseStudio",
      "data",
      "muse.sqlite"
    );
  }
  if (process.platform === "darwin") {
    return path.join(home, "Library", "Application Support", "MuseStudio", "data", "muse.sqlite");
  }
  return path.join(home, ".config", "MuseStudio", "data", "muse.sqlite");
}

const MUSE_DB_PATH = process.env.MUSE_DB_PATH || defaultMuseDbPath();
const MAX_WEEKLY_PCT = parseThreshold(process.env.MUSE_GUARD_MAX_WEEKLY_PCT, 95);

const MAX_HTTP_BODY_BYTES = 24 * 1024 * 1024; // Supports base64 image payloads.

// Read-only tools verified against Muse4AI v2.1.0-beta.3 (plus our virtual tool).
// Every mutating, generation, cancel, or delete tool evaluates the live quota guard.
const SAFE_READ_ONLY_TOOLS = new Set([
  "muse_quota_status",
  "muse_status",
  "muse_get_job",
  "muse_list_jobs",
  "muse_get_extend",
  "employee_list",
  "employee_get",
  "task_get",
  "task_wait",
  "task_list",
  "employee_files",
  "employee_file_read",
  "employee_snapshots",
  "employee_swaps",
  "account_list",
  "employee_export",
]);

const MUSE_QUOTA_STATUS_TOOL = {
  name: "muse_quota_status",
  description:
    "Read the Meta Muse free weekly quota (usedPercent, remainingPercent, resetsOn), never-expires token balance (additional.usedPercent, remainingLabel), and the 95% hard-guard block status directly from local muse.sqlite without calling upstream.",
  inputSchema: {
    type: "object",
    properties: {},
    additionalProperties: false,
  },
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
};

function parsePort(raw, fallback) {
  if (raw === undefined || raw === "") return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new Error(`Invalid port value: ${raw}`);
  }
  return parsed;
}

function parseThreshold(raw, fallback) {
  if (raw === undefined || raw === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
    throw new Error(`Invalid MUSE_GUARD_MAX_WEEKLY_PCT value: ${raw}`);
  }
  return parsed;
}

// ── Console Logger (never logs Authorization headers or tokens) ─────────────

function log(level, message) {
  const line = `[${new Date().toISOString()}] [${level}] ${message}`;
  try {
    if (level === "ERROR") {
      console.error(line);
    } else {
      console.log(line);
    }
  } catch {
    // Ignore stdout/stderr EPIPE when running detached/silently.
  }
}

process.on("uncaughtException", (err) => {
  if (err?.code === "EPIPE" || /EPIPE/i.test(err?.message || "")) return;
  log("ERROR", `Uncaught exception: ${err?.stack || err}`);
});

process.on("unhandledRejection", (err) => {
  log("ERROR", `Unhandled rejection: ${err?.stack || err}`);
});

// ── Read-Only SQLite Quota Reader (node:sqlite with python fallback) ────────

let nodeSqliteModulePromise = null;
async function getNodeSqlite() {
  if (!nodeSqliteModulePromise) {
    nodeSqliteModulePromise = import("node:sqlite").catch(() => null);
  }
  return nodeSqliteModulePromise;
}

function queryAccountsWithNodeSqlite(DatabaseSync, dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    try {
      db.exec("PRAGMA busy_timeout = 1000;");
    } catch {
      // Ignore if the read-only driver rejects PRAGMA.
    }
    return db.prepare("SELECT alias, state, quota FROM accounts").all();
  } finally {
    db.close();
  }
}

function queryAccountsWithPython(dbPath) {
  const pyCode = [
    "import json, sqlite3, sys",
    "uri = 'file:' + sys.argv[1].replace('\\\\', '/') + '?mode=ro'",
    "conn = sqlite3.connect(uri, uri=True, timeout=1.0)",
    "try:",
    "    rows = conn.execute('SELECT alias, state, quota FROM accounts').fetchall()",
    "    print(json.dumps([{'alias': r[0], 'state': r[1], 'quota': r[2]} for r in rows]))",
    "finally:",
    "    conn.close()",
  ].join("\n");

  const stdout = execFileSync("python", ["-c", pyCode, dbPath], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 5000,
    stdio: ["ignore", "pipe", "pipe"],
  });
  return JSON.parse(stdout);
}

async function readRawAccountRows() {
  if (!fs.existsSync(MUSE_DB_PATH)) {
    throw new Error(`Muse SQLite database not found: ${MUSE_DB_PATH}`);
  }
  const sqliteMod = await getNodeSqlite();
  if (sqliteMod?.DatabaseSync) {
    return queryAccountsWithNodeSqlite(sqliteMod.DatabaseSync, MUSE_DB_PATH);
  }
  return queryAccountsWithPython(MUSE_DB_PATH);
}

function toFiniteNumber(val) {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val === "string" && val.trim() !== "") {
    const n = Number(val);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function parseAccountRow(row) {
  let quotaObj = null;
  let quotaParseError = null;
  if (typeof row?.quota === "string" && row.quota.trim().length > 0) {
    try {
      quotaObj = JSON.parse(row.quota);
    } catch (err) {
      quotaParseError = err?.message || "Invalid quota JSON";
    }
  } else if (row?.quota && typeof row.quota === "object") {
    quotaObj = row.quota;
  }

  const usedPercent = toFiniteNumber(quotaObj?.usedPercent);
  const remainingPercent =
    usedPercent !== null ? Math.max(0, Math.round((100 - usedPercent) * 100) / 100) : null;

  const rawAdd =
    quotaObj?.additional && typeof quotaObj.additional === "object"
      ? quotaObj.additional
      : null;
  const additional = rawAdd
    ? {
        usedPercent: toFiniteNumber(rawAdd.usedPercent),
        remainingLabel: rawAdd.remainingLabel ?? null,
        remainingApprox: toFiniteNumber(rawAdd.remainingApprox),
        expiryLabel: rawAdd.expiryLabel ?? null,
      }
    : null;

  const addUsed = additional?.usedPercent ?? 0;
  const accountBlocked = usedPercent === null || usedPercent >= MAX_WEEKLY_PCT || addUsed > 0;

  return {
    alias: row?.alias ?? "unknown",
    state: row?.state ?? "unknown",
    plan: quotaObj?.plan ?? null,
    usedPercent,
    remainingPercent,
    resetsOn: quotaObj?.resetsOn ?? null,
    resetAt: toFiniteNumber(quotaObj?.resetAt),
    additional,
    checkedAt: toFiniteNumber(quotaObj?.checkedAt),
    error: quotaObj?.error ?? quotaParseError,
    failures: toFiniteNumber(quotaObj?.failures) ?? 0,
    limitFrom: quotaObj?.limitFrom ?? null,
    blocked: accountBlocked,
  };
}

async function evaluateQuotaStatus() {
  const checkedAtIso = new Date().toISOString();
  let rawRows;
  try {
    rawRows = await readRawAccountRows();
  } catch (err) {
    return {
      ok: false,
      guardThresholdPercent: MAX_WEEKLY_PCT,
      alias: null,
      state: null,
      plan: null,
      usedPercent: null,
      remainingPercent: null,
      resetsOn: null,
      resetAt: null,
      additional: null,
      blocked: true,
      blockReason: `Failed to read muse.sqlite: ${err?.message || String(err)}`,
      accounts: [],
      checkedAt: checkedAtIso,
    };
  }

  const accounts = (Array.isArray(rawRows) ? rawRows : []).map(parseAccountRow);
  if (accounts.length === 0) {
    return {
      ok: true,
      guardThresholdPercent: MAX_WEEKLY_PCT,
      alias: null,
      state: null,
      plan: null,
      usedPercent: null,
      remainingPercent: null,
      resetsOn: null,
      resetAt: null,
      additional: null,
      blocked: true,
      blockReason: "No Muse accounts found in muse.sqlite",
      accounts: [],
      checkedAt: checkedAtIso,
    };
  }

  const readyAccounts = accounts.filter((a) => a.state === "ready");
  const primary = readyAccounts.find((a) => !a.blocked) || readyAccounts[0] || accounts[0];

  // Fail closed if any account has dipped into never-expires tokens, or if no
  // ready account remains strictly below the weekly hard threshold.
  const anyAdditionalUsed = accounts.some((a) => (a.additional?.usedPercent ?? 0) > 0);
  const anyUnblockedReady =
    readyAccounts.length > 0
      ? readyAccounts.some((a) => !a.blocked)
      : !primary.blocked;

  const blocked = anyAdditionalUsed || !anyUnblockedReady || primary.blocked;

  let blockReason = null;
  if (blocked) {
    const x = primary.usedPercent !== null ? primary.usedPercent : "未知";
    const y =
      primary.additional?.usedPercent !== null && primary.additional?.usedPercent !== undefined
        ? primary.additional.usedPercent
        : "未知";
    blockReason =
      `已触发 Muse 免费周额度安全熔断（周额度已用 ${x}%，阈值 ${MAX_WEEKLY_PCT}%；` +
      `永不过期 31B 额度已用 ${y}%），已拦截本次派单以保护永不过期额度，` +
      "请改派其他引擎或等待周重置。";
  }

  return {
    ok: true,
    guardThresholdPercent: MAX_WEEKLY_PCT,
    alias: primary.alias,
    state: primary.state,
    plan: primary.plan,
    usedPercent: primary.usedPercent,
    remainingPercent: primary.remainingPercent,
    resetsOn: primary.resetsOn,
    resetAt: primary.resetAt,
    additional: primary.additional,
    blocked,
    blockReason,
    accounts,
    checkedAt: checkedAtIso,
  };
}

function formatBlockMessage(status) {
  if (status.blockReason && status.blockReason.startsWith("已触发")) {
    return status.blockReason;
  }
  const x = status.usedPercent !== null ? status.usedPercent : "未知";
  const y =
    status.additional?.usedPercent !== null && status.additional?.usedPercent !== undefined
      ? status.additional.usedPercent
      : "未知";
  return (
    `已触发 Muse 免费周额度安全熔断（周额度已用 ${x}%，阈值 ${MAX_WEEKLY_PCT}%；` +
    `永不过期 31B 额度已用 ${y}%），已拦截本次派单以保护永不过期额度，` +
    "请改派其他引擎或等待周重置。"
  );
}

// ── HTTP & JSON-RPC Helpers ─────────────────────────────────────────────────

function isAllowedLoopbackHost(hostHeader) {
  if (!hostHeader) return true;
  const normalized = String(hostHeader).trim().toLowerCase();
  return (
    /^127\.0\.0\.1(:\d+)?$/.test(normalized) ||
    /^localhost(:\d+)?$/.test(normalized) ||
    /^\[::1\](:\d+)?$/.test(normalized)
  );
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  if (res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(body);
}

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;

    req.on("data", (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_HTTP_BODY_BYTES) {
        reject(Object.assign(new Error("Payload too large"), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function makeJsonRpcError(id, code, message, data) {
  const err = { code, message };
  if (data !== undefined) err.data = data;
  return { jsonrpc: "2.0", id: id ?? null, error: err };
}

function makeJsonRpcResult(id, result) {
  return { jsonrpc: "2.0", id, result };
}

function hasRpcId(msg) {
  return (
    Boolean(msg) &&
    typeof msg === "object" &&
    Object.prototype.hasOwnProperty.call(msg, "id") &&
    msg.id !== undefined &&
    msg.id !== null
  );
}

const HOP_BY_HOP_HEADERS = new Set([
  "host",
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "content-length",
]);

function buildForwardHeaders(incomingHeaders) {
  const out = {};
  for (const [k, v] of Object.entries(incomingHeaders || {})) {
    const lower = k.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(lower)) continue;
    if (v === undefined) continue;
    out[k] = Array.isArray(v) ? v.join(", ") : String(v);
  }
  return out;
}

function extractResponseHeaders(upstreamRes) {
  const out = {};
  for (const [k, v] of upstreamRes.headers.entries()) {
    const lower = k.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(lower)) continue;
    if (lower === "content-encoding") continue; // fetch() auto-decompresses.
    out[k] = v;
  }
  return out;
}

function injectVirtualToolIntoRpcPayload(payload) {
  if (!payload || typeof payload !== "object") return payload;
  if (Array.isArray(payload)) {
    return payload.map(injectVirtualToolIntoRpcPayload);
  }
  if (payload.result && Array.isArray(payload.result.tools)) {
    const exists = payload.result.tools.some(
      (t) => t && t.name === MUSE_QUOTA_STATUS_TOOL.name
    );
    if (!exists) {
      return {
        ...payload,
        result: {
          ...payload.result,
          tools: [MUSE_QUOTA_STATUS_TOOL, ...payload.result.tools],
        },
      };
    }
  }
  return payload;
}

function rewriteSseToolsList(rawSseText) {
  const lines = rawSseText.split(/\r?\n/);
  const outLines = [];
  let dataLines = [];

  const flushData = () => {
    if (dataLines.length === 0) return;
    const joined = dataLines.join("\n").trim();
    dataLines = [];
    if (!joined || joined === "[DONE]") {
      outLines.push(`data: ${joined}`);
      return;
    }
    try {
      const parsed = JSON.parse(joined);
      const patched = injectVirtualToolIntoRpcPayload(parsed);
      outLines.push(`data: ${JSON.stringify(patched)}`);
    } catch {
      for (const dl of joined.split("\n")) {
        outLines.push(`data: ${dl}`);
      }
    }
  };

  for (const line of lines) {
    if (line.startsWith("data:")) {
      dataLines.push(line.startsWith("data: ") ? line.slice(6) : line.slice(5));
    } else {
      if (dataLines.length > 0) flushData();
      outLines.push(line);
    }
  }
  if (dataLines.length > 0) flushData();

  return outLines.join("\n");
}

async function streamUpstreamResponse(upstreamRes, res) {
  const headers = extractResponseHeaders(upstreamRes);
  if (!headers["cache-control"]) {
    headers["cache-control"] = "no-store";
  }
  res.writeHead(upstreamRes.status, headers);

  if (!upstreamRes.body) {
    res.end();
    return;
  }

  const reader = upstreamRes.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!res.writableEnded) {
        res.write(Buffer.from(value));
      }
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Ignore release errors.
    }
    if (!res.writableEnded) {
      res.end();
    }
  }
}

async function forwardMcpPost(rawBodyBuffer, incomingHeaders, signal, injectToolsList = false) {
  const headers = buildForwardHeaders(incomingHeaders);
  if (!Object.keys(headers).some((k) => k.toLowerCase() === "content-type")) {
    headers["Content-Type"] = "application/json";
  }

  const upstreamRes = await fetch(UPSTREAM_URL, {
    method: "POST",
    headers,
    body: rawBodyBuffer,
    signal,
  });

  if (!injectToolsList) {
    return { kind: "stream", upstreamRes };
  }

  const contentType = (upstreamRes.headers.get("content-type") || "").toLowerCase();
  const resHeaders = extractResponseHeaders(upstreamRes);
  const rawText = await upstreamRes.text();

  if (contentType.includes("text/event-stream")) {
    return {
      kind: "buffered",
      status: upstreamRes.status,
      headers: resHeaders,
      body: rewriteSseToolsList(rawText),
    };
  }

  if (rawText.trim().length > 0) {
    try {
      const parsed = JSON.parse(rawText);
      const patched = injectVirtualToolIntoRpcPayload(parsed);
      return {
        kind: "buffered",
        status: upstreamRes.status,
        headers: resHeaders,
        body: JSON.stringify(patched),
      };
    } catch {
      // Non-JSON error response; pass through untouched.
    }
  }

  return {
    kind: "buffered",
    status: upstreamRes.status,
    headers: resHeaders,
    body: rawText,
  };
}

function sendLocalQuotaStatusRpc(id, status) {
  return makeJsonRpcResult(id, {
    content: [{ type: "text", text: JSON.stringify(status, null, 2) }],
    isError: false,
  });
}

function sendQuotaBlockedRpc(id, status) {
  return makeJsonRpcResult(id, {
    content: [{ type: "text", text: formatBlockMessage(status) }],
    isError: true,
  });
}

async function handleSingleRpcMessage(msg, rawBodyBuffer, incomingHeaders, res, signal) {
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) {
    sendJson(res, 400, makeJsonRpcError(null, -32600, "Invalid Request"));
    return;
  }

  const method = msg.method;
  const msgHasId = hasRpcId(msg);

  if (method === "tools/call") {
    const params = msg.params && typeof msg.params === "object" ? msg.params : {};
    const toolName = typeof params.name === "string" ? params.name : "";

    if (toolName === "muse_quota_status") {
      const status = await evaluateQuotaStatus();
      if (!msgHasId) {
        res.writeHead(202, { "Cache-Control": "no-store" });
        res.end();
        return;
      }
      sendJson(res, 200, sendLocalQuotaStatusRpc(msg.id, status));
      return;
    }

    if (!SAFE_READ_ONLY_TOOLS.has(toolName)) {
      const status = await evaluateQuotaStatus();
      if (status.blocked) {
        log(
          "WARN",
          `HARD BLOCKED billable tool "${toolName}" (usedPercent=${status.usedPercent}%, threshold=${MAX_WEEKLY_PCT}%, additionalUsed=${status.additional?.usedPercent ?? "unknown"}%)`
        );
        if (!msgHasId) {
          res.writeHead(202, { "Cache-Control": "no-store" });
          res.end();
          return;
        }
        sendJson(res, 200, sendQuotaBlockedRpc(msg.id, status));
        return;
      }
      log(
        "INFO",
        `Allowed tool "${toolName}" (usedPercent=${status.usedPercent}% < ${MAX_WEEKLY_PCT}%, additionalUsed=${status.additional?.usedPercent ?? 0}%)`
      );
    }
  }

  const isToolsList = method === "tools/list";
  const result = await forwardMcpPost(rawBodyBuffer, incomingHeaders, signal, isToolsList);

  if (result.kind === "buffered") {
    res.writeHead(result.status, {
      "Cache-Control": "no-store",
      ...result.headers,
    });
    res.end(result.body);
    return;
  }

  await streamUpstreamResponse(result.upstreamRes, res);
}

// ── HTTP Server (127.0.0.1:47822) ───────────────────────────────────────────

const server = http.createServer(async (req, res) => {
  if (!isAllowedLoopbackHost(req.headers.host)) {
    sendJson(res, 403, { error: "Forbidden: non-loopback Host header" });
    return;
  }

  const reqUrl = new URL(req.url || "/", `http://${LOOPBACK_HOST}:${PORT}`);
  const pathname = reqUrl.pathname;

  if (pathname === "/health") {
    if (req.method !== "GET") {
      sendJson(res, 405, { error: "Method not allowed" }, { Allow: "GET" });
      return;
    }
    const status = await evaluateQuotaStatus();
    sendJson(res, status.ok ? 200 : 500, {
      ok: status.ok,
      guardThresholdPercent: MAX_WEEKLY_PCT,
      upstreamUrl: UPSTREAM_URL,
      blocked: status.blocked,
      usedPercent: status.usedPercent,
      remainingPercent: status.remainingPercent,
      resetsOn: status.resetsOn,
      additional: status.additional,
      accounts: status.accounts,
      ...(status.blockReason ? { blockReason: status.blockReason } : {}),
    });
    return;
  }

  if (pathname === "/quota") {
    if (req.method !== "GET") {
      sendJson(res, 405, { error: "Method not allowed" }, { Allow: "GET" });
      return;
    }
    const status = await evaluateQuotaStatus();
    sendJson(res, status.ok ? 200 : 500, status);
    return;
  }

  if (pathname === "/v1/magpie/quotas") {
    if (req.method !== "GET") {
      sendJson(res, 405, { error: "Method not allowed" }, { Allow: "GET" });
      return;
    }
    const status = await evaluateQuotaStatus();
    const used = status.usedPercent ?? 0;
    const rem = status.remainingPercent ?? Math.max(0, 100 - used);
    const resetsIso = status.resetAt ? new Date(status.resetAt).toISOString() : null;
    const addUsed = status.additional?.usedPercent ?? 0;
    const nowIso = new Date().toISOString();
    sendJson(res, 200, {
      object: "list",
      data: [
        {
          provider: "muse-weekly",
          name: "Meta Muse 免费周额度",
          kind: "balance",
          windows: [
            {
              name: "免费周额度",
              label: "免费周额度",
              usedPercent: used,
              remainingPercent: rem,
              ...(resetsIso ? { resetsAt: resetsIso, resetAt: resetsIso } : {}),
            },
          ],
          balance: `免费周额度 · 剩余 ${rem.toFixed(1)}% (31B永不过期已用 ${addUsed}%)`,
          readAt: nowIso,
          lastServedAt: nowIso,
          last: true,
        },
      ],
    });
    return;
  }

  if (pathname === "/mcp") {
    const ac = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) ac.abort();
    };
    res.on("close", onClose);

    try {
      if (req.method === "GET" || req.method === "DELETE") {
        const upstreamRes = await fetch(UPSTREAM_URL, {
          method: req.method,
          headers: buildForwardHeaders(req.headers),
          signal: ac.signal,
        });
        await streamUpstreamResponse(upstreamRes, res);
        return;
      }

      if (req.method !== "POST") {
        sendJson(res, 405, makeJsonRpcError(null, -32000, "Method not allowed"), {
          Allow: "GET, POST, DELETE",
        });
        return;
      }

      let rawBodyBuffer;
      try {
        rawBodyBuffer = await readRawBody(req);
      } catch (err) {
        if (err?.statusCode === 413) {
          sendJson(res, 413, makeJsonRpcError(null, -32000, "Payload too large"));
        } else {
          sendJson(res, 400, makeJsonRpcError(null, -32700, "Failed to read body"));
        }
        return;
      }

      let parsedBody;
      try {
        parsedBody = JSON.parse(rawBodyBuffer.toString("utf8"));
      } catch {
        sendJson(res, 400, makeJsonRpcError(null, -32700, "Parse error: Invalid JSON"));
        return;
      }

      if (!Array.isArray(parsedBody)) {
        await handleSingleRpcMessage(parsedBody, rawBodyBuffer, req.headers, res, ac.signal);
        return;
      }

      if (parsedBody.length === 0) {
        sendJson(res, 400, makeJsonRpcError(null, -32600, "Invalid Request: empty batch"));
        return;
      }

      const needsCustomHandling = parsedBody.some((item) => {
        if (!item || typeof item !== "object") return false;
        if (item.method === "tools/list") return true;
        if (item.method === "tools/call") {
          const tn = item.params?.name || "";
          return tn === "muse_quota_status" || !SAFE_READ_ONLY_TOOLS.has(tn);
        }
        return false;
      });

      if (!needsCustomHandling) {
        const result = await forwardMcpPost(rawBodyBuffer, req.headers, ac.signal, false);
        await streamUpstreamResponse(result.upstreamRes, res);
        return;
      }

      const replies = [];
      for (const item of parsedBody) {
        if (!item || typeof item !== "object") {
          replies.push(makeJsonRpcError(null, -32600, "Invalid Request"));
          continue;
        }
        const itemHasId = hasRpcId(item);
        if (item.method === "tools/call") {
          const tn = typeof item.params?.name === "string" ? item.params.name : "";
          if (tn === "muse_quota_status") {
            const status = await evaluateQuotaStatus();
            if (itemHasId) replies.push(sendLocalQuotaStatusRpc(item.id, status));
            continue;
          }
          if (!SAFE_READ_ONLY_TOOLS.has(tn)) {
            const status = await evaluateQuotaStatus();
            if (status.blocked) {
              log(
                "WARN",
                `HARD BLOCKED billable batch tool "${tn}" (usedPercent=${status.usedPercent}%, threshold=${MAX_WEEKLY_PCT}%)`
              );
              if (itemHasId) replies.push(sendQuotaBlockedRpc(item.id, status));
              continue;
            }
          }
        }

        const singleBuf = Buffer.from(JSON.stringify(item), "utf8");
        const isList = item.method === "tools/list";
        const fwd = await forwardMcpPost(singleBuf, req.headers, ac.signal, isList);
        let text;
        let ct;
        if (fwd.kind === "buffered") {
          text = fwd.body;
          ct = (fwd.headers["content-type"] || "").toLowerCase();
        } else {
          ct = (fwd.upstreamRes.headers.get("content-type") || "").toLowerCase();
          text = await fwd.upstreamRes.text();
        }
        if (!itemHasId || !text.trim()) continue;
        if (ct.includes("text/event-stream")) {
          const dataMatch = text
            .split(/\r?\n/)
            .filter((l) => l.startsWith("data:"))
            .map((l) => (l.startsWith("data: ") ? l.slice(6) : l.slice(5)))
            .join("\n")
            .trim();
          if (dataMatch) replies.push(JSON.parse(dataMatch));
        } else {
          replies.push(JSON.parse(text));
        }
      }

      if (replies.length === 0) {
        res.writeHead(202, { "Cache-Control": "no-store" });
        res.end();
        return;
      }
      sendJson(res, 200, replies);
    } catch (err) {
      if (err?.name === "AbortError") return;
      log("ERROR", `Upstream /mcp proxy error: ${err?.message || err}`);
      if (!res.headersSent) {
        sendJson(
          res,
          502,
          makeJsonRpcError(
            null,
            -32000,
            `Muse4AI upstream unreachable (${UPSTREAM_URL}): ${err?.message || String(err)}`
          )
        );
      } else if (!res.writableEnded) {
        res.end();
      }
    } finally {
      res.off("close", onClose);
    }
    return;
  }

  sendJson(res, 404, { error: "Not found" });
});

server.requestTimeout = 0; // Allow long-running task_wait / generation polls.
server.headersTimeout = 60_000;

server.on("error", (err) => {
  log("ERROR", `HTTP server error on ${LOOPBACK_HOST}:${PORT}: ${err?.stack || err}`);
  if (err?.code === "EADDRINUSE") {
    process.exit(1);
  }
});

server.listen(PORT, LOOPBACK_HOST, () => {
  log(
    "INFO",
    `Muse Quota Guard listening on http://${LOOPBACK_HOST}:${PORT} (upstream=${UPSTREAM_URL}, threshold=${MAX_WEEKLY_PCT}%)`
  );
});

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  log("INFO", `Received ${signal}, shutting down...`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
