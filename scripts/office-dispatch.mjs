#!/usr/bin/env node
/**
 * office-dispatch.mjs — Route any agent / CLI dispatch visibly through
 * God's Workhorse Office (AgentHub Mesh) Command Room at 127.0.0.1:47880.
 *
 * Usage:
 *   node scripts/office-dispatch.mjs --from agy "@dsh 帮我快速审查一下这个改动"
 *   node scripts/office-dispatch.mjs --from codex --room "v0.1.2 联调" --create "@哈基米 查一下最新文档"
 */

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

import http from "node:http";
import https from "node:https";

const HUB_BASE = process.env.AGENTHUB_URL || "http://127.0.0.1:47880";
const DISPATCH_TIMEOUT_MS = Math.max(
  60_000,
  Number.parseInt(process.env.AGENTHUB_DISPATCH_TIMEOUT_MS || "660000", 10) || 660_000
);

function postJson(urlString, bodyObj, timeoutMs) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlString);
    const transport = url.protocol === "https:" ? https : http;
    const raw = Buffer.from(JSON.stringify(bodyObj), "utf8");
    const req = transport.request(
      url,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "Content-Length": String(raw.length),
        },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          try {
            resolve(JSON.parse(text));
          } catch (err) {
            reject(new Error(`Invalid JSON from hub (HTTP ${res.statusCode}): ${text.slice(0, 200)}`));
          }
        });
      }
    );
    req.on("timeout", () => {
      req.destroy(new Error(`Request timed out after ${timeoutMs}ms`));
    });
    req.on("error", reject);
    req.write(raw);
    req.end();
  });
}

function parseArgs(argv) {
  const opts = {
    from: "agy",
    roomId: null,
    roomName: null,
    createRoom: false,
    cwd: null,
    targetEngine: null,
    mode: "act",
    json: false,
    parts: [],
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--from" && argv[i + 1]) opts.from = argv[++i];
    else if (a === "--room-id" && argv[i + 1]) opts.roomId = argv[++i];
    else if (a === "--room" && argv[i + 1]) opts.roomName = argv[++i];
    else if (a === "--cwd" && argv[i + 1]) opts.cwd = argv[++i];
    else if (a === "--target" && argv[i + 1]) opts.targetEngine = argv[++i];
    else if (a === "--mode" && argv[i + 1]) opts.mode = argv[++i];
    else if (a === "--create") opts.createRoom = true;
    else if (a === "--json") opts.json = true;
    else opts.parts.push(a);
  }
  opts.content = opts.parts.join(" ").trim();
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.content) {
    console.error(
      'Usage: node scripts/office-dispatch.mjs [--from agy|codex|dsh|claude] [--room "房间名"] [--create] [--cwd path] "@claude/@dsh 你的任务"'
    );
    process.exit(2);
  }

  const rpcBody = {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: {
      name: "office_dispatch",
      arguments: {
        content: opts.content,
        from: opts.from,
        ...(opts.roomId ? { roomId: opts.roomId } : {}),
        ...(opts.roomName ? { roomName: opts.roomName } : {}),
        ...(opts.createRoom ? { createRoom: true } : {}),
        ...(opts.cwd ? { cwd: opts.cwd } : {}),
        ...(opts.targetEngine ? { targetEngine: opts.targetEngine } : {}),
        ...(opts.mode ? { mode: opts.mode } : {}),
      },
    },
  };

  const payload = await postJson(`${HUB_BASE}/mcp`, rpcBody, DISPATCH_TIMEOUT_MS);
  if (payload?.error) {
    console.error(`[office-dispatch] Error: ${payload.error.message}`);
    process.exit(1);
  }
  const result = payload?.result || {};
  if (opts.json) {
    console.log(JSON.stringify(result.structuredContent || result, null, 2));
  } else {
    const text = (result.content || [])
      .map((c) => c?.text || "")
      .filter(Boolean)
      .join("\n");
    console.log(text);
  }
  if (result.isError) process.exit(1);
}

main().catch((err) => {
  console.error(`[office-dispatch] Failed to reach ${HUB_BASE}: ${err?.message || err}`);
  process.exit(1);
});
