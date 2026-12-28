import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { createOAuth2Gate } from "../lib/oauth2-gate.mjs";
import { createManagedToolEngine, filterToolsForClient } from "../lib/managed-tool-engine.mjs";
import { createRemoteGateway, redactGatewaySecrets, redactMcpToolResult } from "../lib/remote-gateway.mjs";

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve(port);
    });
  });
}

function closeServer(server) {
  return new Promise((resolve) => {
    if (!server) return resolve();
    server.close(() => resolve());
    server.closeAllConnections?.();
  });
}

function httpJson(port, method, pathname, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== undefined ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined;
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path: pathname,
        method,
        headers: {
          ...(payload !== undefined ? { "Content-Length": Buffer.byteLength(payload) } : {}),
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      },
    );
    req.on("error", reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

// Mock stdio MCP engine: responds to initialize / tools/list / tools/call.
const MOCK_ENGINE_SOURCE = `
const readline = require("node:readline");
const rl = readline.createInterface({ input: process.stdin });
let seq = 0;
function send(obj) { process.stdout.write(JSON.stringify(obj) + "\\n"); }
rl.on("line", (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.id === undefined) return;
  if (msg.method === "initialize") {
    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "mock-engine", version: "1.0.0" } } });
  } else if (msg.method === "tools/list") {
    send({ jsonrpc: "2.0", id: msg.id, result: { tools: [
      { name: "read_file", description: "read", inputSchema: { type: "object" } },
      { name: "run_shell", description: "shell", inputSchema: { type: "object" } },
      { name: "desktop_click", description: "click", inputSchema: { type: "object" } },
      { name: "desktop_type_text", description: "type", inputSchema: { type: "object" } },
      { name: "browser_cua", description: "cua", inputSchema: { type: "object" } },
    ] } });
  } else if (msg.method === "tools/call") {
    const name = msg.params && msg.params.name;
    const args = (msg.params && msg.params.arguments) || {};
    if (name === "desktop_click" || name === "desktop_type_text") {
      const sleepMs = Number(args.sleepMs || 0);
      setTimeout(() => {
        send({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: JSON.stringify({ name, beganAt: Date.now(), endedAt: Date.now() }) }] } });
      }, sleepMs);
    } else {
      send({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: JSON.stringify({ ok: true, name, args }) }] } });
    }
  } else {
    send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "method not found" } });
  }
});
`;

function pkcePair() {
  const verifier = crypto.randomBytes(32).toString("base64url");
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

// ── 1. OAuth2 gate (RFC 9728/8414/7591 + PIN + PKCE) ────────────────────────

test("oauth2 gate: metadata, dynamic registration, PIN lockout, PKCE token exchange", async () => {
  const dir = makeTempDir("agenthub-oauth-test-");
  const audits = [];
  const gate = createOAuth2Gate({
    dataDir: dir,
    issuer: "https://office.example.test",
    onAudit: (event, detail) => audits.push({ event, detail }),
  });

  const server = http.createServer((req, res) => {
    const url = new URL(req.url || "/", "http://x");
    Promise.resolve(gate.handleRequest(req, res, url)).then((handled) => {
      if (!handled) {
        res.writeHead(404, { "Content-Type": "text/plain" });
        res.end("not found");
      }
    });
  });
  const port = await listen(server);
  try {
    // RFC 9728 protected resource metadata (both paths)
    for (const p of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"]) {
      const r = await httpJson(port, "GET", p);
      assert.equal(r.status, 200);
      assert.equal(r.json.resource, "https://office.example.test");
      assert.deepEqual(r.json.authorization_servers, ["https://office.example.test"]);
    }

    // RFC 8414 authorization server metadata
    const asMeta = await httpJson(port, "GET", "/.well-known/oauth-authorization-server");
    assert.equal(asMeta.status, 200);
    assert.equal(asMeta.json.issuer, "https://office.example.test");
    assert.equal(asMeta.json.authorization_endpoint, "https://office.example.test/oauth/authorize");
    assert.equal(asMeta.json.token_endpoint, "https://office.example.test/oauth/token");
    assert.equal(asMeta.json.registration_endpoint, "https://office.example.test/oauth/register");
    assert.deepEqual(asMeta.json.code_challenge_methods_supported, ["S256"]);

    // RFC 7591 dynamic client registration
    const reg = await httpJson(port, "POST", "/oauth/register", {
      headers: { "Content-Type": "application/json" },
      body: {
        client_name: "test-client",
        redirect_uris: ["https://oauth-redirect.googleusercontent.com/r/x", "http://127.0.0.1:9999/cb"],
        token_endpoint_auth_method: "none",
      },
    });
    assert.equal(reg.status, 201);
    assert.match(reg.json.client_id, /^mcp_/);
    assert.ok(reg.json.client_secret);

    // Invalid redirect_uri rejected
    const badReg = await httpJson(port, "POST", "/oauth/register", {
      headers: { "Content-Type": "application/json" },
      body: { redirect_uris: ["https://evil.example.com/cb"] },
    });
    assert.equal(badReg.status, 400);
    assert.equal(badReg.json.error, "invalid_redirect_uri");
    const fragmentReg = await httpJson(port, "POST", "/oauth/register", {
      headers: { "Content-Type": "application/json" },
      body: { redirect_uris: ["https://claude.ai/cb#frag"] },
    });
    assert.equal(fragmentReg.status, 400);
    const userinfoReg = await httpJson(port, "POST", "/oauth/register", {
      headers: { "Content-Type": "application/json" },
      body: { redirect_uris: ["https://user:pass@claude.ai/cb"] },
    });
    assert.equal(userinfoReg.status, 400);

    // Extra redirect hosts supported
    const gate2 = createOAuth2Gate({ dataDir: makeTempDir("agenthub-oauth-extra-"), extraRedirectHosts: ["myapp.example.org"] });
    assert.equal(gate2.validateRedirectUri("https://myapp.example.org/cb").ok, true);
    assert.equal(gate2.validateRedirectUri("http://myapp.example.org/cb").ok, false);

    const clientId = reg.json.client_id;
    const redirectUri = "https://oauth-redirect.googleusercontent.com/r/x";
    const { verifier, challenge } = pkcePair();

    const authorizeBase = (extra = "") =>
      `/oauth/authorize?response_type=code&client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&state=st123&code_challenge=${challenge}&code_challenge_method=S256${extra}`;

    // GET authorize renders PIN page, not a code
    const authPage = await httpJson(port, "GET", authorizeBase());
    assert.equal(authPage.status, 200);
    assert.match(authPage.text, /type="password"/);

    // Wrong PIN x5 -> lockout
    const pin = gate.issuePin();
    assert.match(pin, /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    assert.ok(!/0|O|1|I/.test(pin), "PIN must exclude ambiguous chars");

    const postPin = (pinValue) =>
      httpJson(port, "POST", "/oauth/authorize", {
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: new URLSearchParams({
          response_type: "code",
          client_id: clientId,
          redirect_uri: redirectUri,
          state: "st123",
          code_challenge: challenge,
          code_challenge_method: "S256",
          pin: pinValue,
        }).toString(),
      });

    for (let i = 0; i < 5; i++) {
      const wrong = await postPin("AAAA-AAAA-AAAA");
      assert.equal(wrong.status, 401);
      assert.equal(wrong.json.error, "invalid_pin");
    }
    // 6th attempt even with the correct PIN is locked
    const locked = await postPin(pin);
    assert.equal(locked.status, 429);
    assert.equal(locked.json.error, "pin_locked");

    // getStatus must never leak the plaintext PIN or secret
    const status = gate.getStatus();
    assert.ok(!JSON.stringify(status).includes(pin), "getStatus leaked PIN");
    assert.ok(!JSON.stringify(status).includes(reg.json.client_secret), "getStatus leaked client_secret");

    // New PIN (issuePin resets failures/lock) -> valid authorize issues code
    gate._state.pin.lockedUntil = 0;
    const freshPin = gate.issuePin();
    const approved = await postPin(freshPin);
    assert.equal(approved.status, 200);
    assert.ok(approved.json.code);

    // One-time PIN: second use fails
    const reuse = await postPin(freshPin);
    assert.equal(reuse.status, 401);

    // Token exchange with PKCE S256
    const tokenRes = await httpJson(port, "POST", "/oauth/token", {
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: approved.json.code,
        client_id: clientId,
        redirect_uri: redirectUri,
        code_verifier: verifier,
      }).toString(),
    });
    assert.equal(tokenRes.status, 200);
    assert.ok(tokenRes.json.access_token);
    assert.ok(tokenRes.json.refresh_token);
    assert.equal(tokenRes.json.token_type, "Bearer");

    // Wrong verifier rejected
    const { challenge: challenge2 } = pkcePair();
    const pin2 = gate.issuePin();
    const approved2 = await httpJson(port, "POST", "/oauth/authorize", {
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({
        response_type: "code",
        client_id: clientId,
        redirect_uri: redirectUri,
        state: "st",
        code_challenge: challenge2,
        code_challenge_method: "S256",
        pin: pin2,
      }).toString(),
    });
    assert.equal(approved2.status, 200);
    const badVerifier = await httpJson(port, "POST", "/oauth/token", {
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: approved2.json.code,
        client_id: clientId,
        redirect_uri: redirectUri,
        code_verifier: "wrong-verifier-value-that-should-not-pass",
      }).toString(),
    });
    assert.equal(badVerifier.status, 400);

    // Refresh token is non-rotating and yields new access token
    const refreshed = await httpJson(port, "POST", "/oauth/token", {
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: tokenRes.json.refresh_token,
        client_id: clientId,
      }).toString(),
    });
    assert.equal(refreshed.status, 200);
    assert.equal(refreshed.json.refresh_token, tokenRes.json.refresh_token);
    assert.ok(refreshed.json.access_token);

    // validateAccessToken works
    const validated = gate.validateAccessToken(refreshed.json.access_token);
    assert.equal(validated.clientId, clientId);
  } finally {
    await closeServer(server);
  }
});

// ── 2. Managed tool engine resource locks ───────────────────────────────────

test("managed-tool-engine: desktop_* calls are strictly serialized by resource lock", async () => {
  const dir = makeTempDir("agenthub-engine-test-");
  const mockScript = path.join(dir, "mock-engine.cjs");
  fs.writeFileSync(mockScript, MOCK_ENGINE_SOURCE, "utf8");

  const engine = createManagedToolEngine({
    repoRoot: dir,
    dataDir: path.join(dir, "engine-data"),
    command: process.execPath,
    args: [mockScript],
  });

  try {
    await engine.start();
    const status = engine.getStatus();
    assert.equal(status.running, true);

    const tools = await engine.listTools();
    assert.equal(tools.length, 5);

    // Start two overlapping desktop_* calls. Call B is issued after A is
    // known to hold the lock so the queue is deterministic; a slow A proves
    // B waits for the full A duration (200ms) rather than starting immediately.
    const order = [];
    let aEndedWall = null;
    const callA = engine
      .callTool("desktop_click", { sleepMs: 200 }, { clientId: "c1" })
      .then((r) => {
        aEndedWall = Date.now();
        order.push("A-start");
        return r;
      });

    // Wait until A holds the desktop lock.
    for (let i = 0; i < 100; i++) {
      if (engine.getStatus().activeLocks.desktop?.held) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    const midStatus = engine.getStatus();
    assert.ok(midStatus.activeLocks.desktop, "activeLocks.desktop should be visible");
    assert.equal(midStatus.activeLocks.desktop.held, true);

    const callB = engine
      .callTool("desktop_type_text", { sleepMs: 20 }, { clientId: "c2" })
      .then((r) => {
        order.push("B-done");
        return r;
      });

    // B must now be queued behind A.
    await new Promise((r) => setTimeout(r, 30));
    const queuedStatus = engine.getStatus();
    assert.equal(queuedStatus.activeLocks.desktop.queueLength, 1);
    assert.equal(queuedStatus.activeLocks.desktop.waiting[0].clientId, "c2");

    const [resA, resB] = await Promise.all([callA, callB]);
    const bBegan = JSON.parse(resB.content[0].text).beganAt;
    const bEnded = JSON.parse(resB.content[0].text).endedAt;
    // The engine releases the desktop slot only after A's response arrives, so
    // B cannot begin before A's call resolved (~= when the child answered A).
    assert.ok(aEndedWall !== null, "A must have completed first");
    assert.ok(bBegan >= aEndedWall - 5, `expected B to start after A finished (bBegan-aEnded=${bBegan - aEndedWall}ms)`);
    assert.ok(bEnded >= bBegan);
    assert.deepEqual(order.sort(), ["A-start", "B-done"]);

    // Locks released after calls complete.
    const endStatus = engine.getStatus();
    assert.deepEqual(endStatus.activeLocks, {});

    // Queue timeout: a long holder forces the waiter to time out and release.
    const hold = engine.callTool("desktop_click", { sleepMs: 400 }, { clientId: "c1" });
    await new Promise((r) => setTimeout(r, 20));
    await assert.rejects(
      () => engine.callTool("desktop_click", { sleepMs: 1 }, { clientId: "c3", lockTimeoutMs: 60 }),
      (err) => err.code === "LOCK_TIMEOUT",
    );
    // The waiter is removed from the queue after timing out.
    assert.equal(engine.getStatus().activeLocks.desktop.queueLength, 0);
    await hold;
    assert.deepEqual(engine.getStatus().activeLocks, {});
  } finally {
    await engine.stop();
  }
});

test("filterToolsForClient groups and wildcard handling", async () => {
  const tools = [
    { name: "read_file" },
    { name: "run_shell" },
    { name: "desktop_click" },
    { name: "browser_cua" },
    { name: "git_action" },
    { name: "cocos_build" },
    { name: "unknown_custom_tool" },
  ];
  assert.equal(filterToolsForClient(tools, ["*"]).length, 7);
  assert.equal(filterToolsForClient(tools, []).length, 7);
  assert.equal(filterToolsForClient(tools, undefined).length, 7);
  const onlyCore = filterToolsForClient(tools, ["core"]).map((t) => t.name);
  assert.deepEqual(onlyCore, ["read_file"]);
  const coreDesktop = filterToolsForClient(tools, ["core", "desktop"]).map((t) => t.name);
  assert.deepEqual(coreDesktop, ["read_file", "desktop_click"]);
  const browser = filterToolsForClient(tools, ["browser"]).map((t) => t.name);
  assert.deepEqual(browser, ["browser_cua"]);
});

// ── 3. Remote gateway: OAuth + Bearer + SecretPath + proxy ──────────────────

test("remote gateway: OAuth flow -> /mcp, SecretPath tool filtering, office tools, Web UI proxy", async () => {
  const dir = makeTempDir("agenthub-gateway-test-");

  // Mock stdio engine
  const mockEnginePath = path.join(dir, "mock-engine.cjs");
  fs.writeFileSync(mockEnginePath, MOCK_ENGINE_SOURCE, "utf8");

  const toolEngine = createManagedToolEngine({
    repoRoot: dir,
    dataDir: path.join(dir, "engine-data"),
    command: process.execPath,
    args: [mockEnginePath],
  });
  await toolEngine.start();

  // Mock upstream hub HTTP server (serves /, /api/ping, /api/events SSE)
  const upstream = http.createServer((req, res) => {
    const u = new URL(req.url || "/", "http://x");
    if (u.pathname === "/") {
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "X-Frame-Options": "DENY",
        "Content-Security-Policy": "frame-ancestors 'none'",
      });
      res.end("<html>office-ui</html>");
      return;
    }
    if (u.pathname === "/api/ping") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, cookie: req.headers.cookie || "" }));
      return;
    }
    if (u.pathname === "/api/events") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        "X-Frame-Options": "DENY",
      });
      res.write("retry: 3000\n\n");
      res.write("event: hello\ndata: {\"ok\":true}\n\n");
      // Keep open a moment, then end so the test can finish.
      setTimeout(() => res.end(), 200);
      return;
    }
    res.writeHead(404);
    res.end("nope");
  });
  const hubPort = await listen(upstream);

  const officeTools = [
    { name: "office_list_rooms", description: "list rooms", inputSchema: { type: "object", properties: {} } },
    { name: "office_dispatch", description: "dispatch", inputSchema: { type: "object", properties: {} } },
  ];
  const officeCalls = [];
  const officeToolHandler = async (name, args, ctx) => {
    officeCalls.push({ name, args, ctx });
    return {
      content: [{ type: "text", text: JSON.stringify({ ok: true, name, clientId: ctx.clientId, traceId: ctx.traceId, hopCount: ctx.hopCount }) }],
    };
  };

  // Find a free ephemeral port first (gateway listens on a concrete port).
  const started = await new Promise((resolve) => {
    const probe = http.createServer();
    probe.listen(0, "127.0.0.1", () => {
      const freePort = probe.address().port;
      probe.close(() => resolve(freePort));
    });
  });
  const gw = createRemoteGateway({
    port: started,
    host: "127.0.0.1",
    hubPort,
    dataDir: dir,
    officeTools,
    officeToolHandler,
    toolEngine,
  });
  await gw.start();

  try {
    const gport = started;

    // Unauthenticated /mcp -> 401 with WWW-Authenticate resource_metadata
    const unauth = await httpJson(gport, "GET", "/mcp");
    assert.equal(unauth.status, 401);
    assert.match(unauth.headers["www-authenticate"] || "", /resource_metadata="https?:\/\/[^"]+\/\.well-known\/oauth-protected-resource"/);

    // // Discovery metadata
    const prm = await httpJson(gport, "GET", "/.well-known/oauth-protected-resource");
    assert.equal(prm.status, 200);

    // Register client + PIN flow
    const reg = await httpJson(gport, "POST", "/oauth/register", {
      headers: { "Content-Type": "application/json" },
      body: { client_name: "gemini-desktop", redirect_uris: ["https://claude.ai/cb"], token_endpoint_auth_method: "none" },
    });
    assert.equal(reg.status, 201);
    const clientId = reg.json.client_id;
    const { verifier, challenge } = pkcePair();
    const pin = gw.issueOAuthPin();
    const authz = await httpJson(gport, "POST", "/oauth/authorize", {
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({
        response_type: "code",
        client_id: clientId,
        redirect_uri: "https://claude.ai/cb",
        state: "s",
        code_challenge: challenge,
        code_challenge_method: "S256",
        pin,
      }).toString(),
    });
    assert.equal(authz.status, 200);
    const code = authz.json.code;
    const tok = await httpJson(gport, "POST", "/oauth/token", {
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        client_id: clientId,
        redirect_uri: "https://claude.ai/cb",
        code_verifier: verifier,
      }).toString(),
    });
    assert.equal(tok.status, 200);
    const accessToken = tok.json.access_token;

    // /mcp with OAuth access token -> initialize
    const init = await httpJson(gport, "POST", "/mcp", {
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
      body: { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } },
    });
    assert.equal(init.status, 200);
    assert.equal(init.json.id, 1);
    assert.ok(init.json.result.protocolVersion);

    // ping
    const ping = await httpJson(gport, "POST", "/mcp", {
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
      body: { jsonrpc: "2.0", id: 2, method: "ping" },
    });
    assert.equal(ping.status, 200);
    assert.deepEqual(ping.json.result, {});

    // tools/list with OAuth client -> all tools (default enabledToolGroups ["*"], office tools true)
    const listAll = await httpJson(gport, "POST", "/mcp", {
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
      body: { jsonrpc: "2.0", id: 3, method: "tools/list" },
    });
    assert.equal(listAll.status, 200);
    const namesAll = listAll.json.result.tools.map((t) => t.name);
    assert.ok(namesAll.includes("office_list_rooms"));
    assert.ok(namesAll.includes("read_file"));
    assert.ok(namesAll.includes("desktop_click"));

    // Config file was created in dataDir with gemini + muse profiles
    const cfgPath = path.join(dir, "gateway-config.json");
    assert.ok(fs.existsSync(cfgPath));
    const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
    assert.ok(cfg.clients.gemini);
    assert.ok(cfg.clients.muse);
    assert.equal(cfg.clients.gemini.secret.length, 32);
    assert.equal(cfg.clients.gemini.bearerToken.length, 32);
    assert.ok(cfg.adminToken);

    // getStatus never leaks plaintext secret/token
    const status = gw.getStatus();
    const statusText = JSON.stringify(status);
    assert.ok(!statusText.includes(cfg.clients.gemini.secret), "status leaked gemini secret");
    assert.ok(!statusText.includes(cfg.clients.muse.secret), "status leaked muse secret");
    assert.ok(!statusText.includes(cfg.adminToken), "status leaked admin token");

    // SecretPath wrong secret -> 401
    const badSecret = await httpJson(gport, "POST", `/mcp/c/muse/${"0".repeat(32)}`, {
      headers: { "Content-Type": "application/json" },
      body: { jsonrpc: "2.0", id: 1, method: "tools/list" },
    });
    assert.equal(badSecret.status, 401);

    // SecretPath for gemini: restrict enabledToolGroups to ["core"] and alias "gemini"
    const geminiSecret = cfg.clients.gemini.secret;
    const update = gw.updateConfig({ clients: { gemini: { enabledToolGroups: ["core"], allowOfficeTools: false } } });
    assert.equal(update.ok, true);
    const persistCheck = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
    assert.deepEqual(persistCheck.clients.gemini.enabledToolGroups, ["core"]);
    assert.equal(persistCheck.clients.gemini.allowOfficeTools, false);

    const filtered = await httpJson(gport, "POST", `/mcp/c/gemini/${geminiSecret}`, {
      headers: { "Content-Type": "application/json" },
      body: { jsonrpc: "2.0", id: 4, method: "tools/list" },
    });
    assert.equal(filtered.status, 200);
    const namesFiltered = filtered.json.result.tools.map((t) => t.name);
    assert.deepEqual(namesFiltered, ["read_file"]);
    assert.ok(!namesFiltered.includes("office_list_rooms"));

    // Muse keeps defaults (all groups, office tools)
    const museSecret = cfg.clients.muse.secret;
    const museList = await httpJson(gport, "POST", `/mcp/c/muse/${museSecret}`, {
      headers: { "Content-Type": "application/json" },
      body: { jsonrpc: "2.0", id: 5, method: "tools/list" },
    });
    assert.equal(museList.status, 200);
    const museNames = museList.json.result.tools.map((t) => t.name);
    assert.ok(museNames.includes("office_dispatch"));
    assert.ok(museNames.includes("desktop_click"));

    // tools/call on office tool via Muse SecretPath + trace propagation
    const officeCall = await httpJson(gport, "POST", `/mcp/c/muse/${museSecret}`, {
      headers: { "Content-Type": "application/json" },
      body: {
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: {
          name: "office_dispatch",
          arguments: { content: "@codex hi" },
          _meta: { traceId: "trace-abc", hopCount: 2 },
        },
      },
    });
    assert.equal(officeCall.status, 200);
    const officePayload = JSON.parse(officeCall.json.result.content[0].text);
    assert.equal(officePayload.ok, true);
    assert.equal(officePayload.name, "office_dispatch");
    assert.equal(officePayload.clientId, "muse");
    assert.equal(officePayload.traceId, "trace-abc");
    assert.equal(officePayload.hopCount, 3);
    assert.equal(officeCalls.length, 1);
    assert.equal(officeCalls[0].ctx.clientId, "muse");
    assert.equal(officeCalls[0].ctx.traceId, "trace-abc");
    assert.equal(officeCalls[0].ctx.hopCount, 3);

    // tools/call on engine tool via SecretPath
    const engineCall = await httpJson(gport, "POST", `/mcp/c/muse/${museSecret}`, {
      headers: { "Content-Type": "application/json" },
      body: { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "read_file", arguments: { path: "x" } } },
    });
    assert.equal(engineCall.status, 200);
    const enginePayload = JSON.parse(engineCall.json.result.content[0].text);
    assert.equal(enginePayload.name, "read_file");

    // Bearer with client bearerToken works (admin token also accepted)
    const bearerCall = await httpJson(gport, "POST", "/mcp", {
      headers: { Authorization: `Bearer ${cfg.adminToken}`, "Content-Type": "application/json" },
      body: { jsonrpc: "2.0", id: 8, method: "tools/list" },
    });
    assert.equal(bearerCall.status, 200);

    // CORS: no wildcard for credentialed origin
    const corsRes = await httpJson(gport, "POST", "/mcp", {
      headers: { Origin: "https://muse.example", Authorization: `Bearer ${cfg.clients.gemini.bearerToken}`, "Content-Type": "application/json" },
      body: { jsonrpc: "2.0", id: 9, method: "ping" },
    });
    assert.equal(corsRes.headers["access-control-allow-origin"], "https://muse.example");
    assert.notEqual(corsRes.headers["access-control-allow-origin"], "*");

    // ── Web UI /_office_auth/login ─────────────────────────────────────
    const loginPage = await httpJson(gport, "GET", "/_office_auth/login");
    assert.equal(loginPage.status, 200);
    assert.match(loginPage.text, /access|口令/i);

    const loginPost = await httpJson(gport, "POST", "/_office_auth/login", {
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({ token: cfg.adminToken }).toString(),
    });
    assert.equal(loginPost.status, 200);
    const setCookie = String(loginPost.headers["set-cookie"] || "");
    assert.match(setCookie, /SameSite=None/);
    assert.match(setCookie, /Secure/);
    assert.match(setCookie, /HttpOnly/);
    assert.ok(!/Partitioned/i.test(setCookie), "cookie must not include Partitioned");
    const cookiePair = setCookie.split(";")[0];

    // Proxy to hub: / removes X-Frame-Options and CSP
    const rootRes = await httpJson(gport, "GET", "/", { headers: { Cookie: cookiePair } });
    assert.equal(rootRes.status, 200);
    assert.equal(rootRes.headers["x-frame-options"], undefined);
    assert.equal(rootRes.headers["content-security-policy"], undefined);
    assert.match(rootRes.text, /office-ui/);

    // Proxy /api/ping forwards cookie
    const apiRes = await httpJson(gport, "GET", "/api/ping", { headers: { Cookie: cookiePair } });
    assert.equal(apiRes.status, 200);
    assert.match(apiRes.json.cookie, /office_session=/);

    // /api/events SSE proxy works
    const sseText = await new Promise((resolve, reject) => {
      const req = http.request(
        { host: "127.0.0.1", port: gport, path: "/api/events", method: "GET", headers: { Cookie: cookiePair, Accept: "text/event-stream" } },
        (res) => {
          const chunks = [];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString("utf8") }));
        },
      );
      req.on("error", reject);
      req.end();
    });
    assert.equal(sseText.status, 200);
    assert.match(String(sseText.headers["content-type"] || ""), /text\/event-stream/);
    assert.match(sseText.text, /event: hello/);
    assert.equal(sseText.headers["x-frame-options"], undefined);

    // Unauthenticated API -> 401
    const noAuthApi = await httpJson(gport, "GET", "/api/ping");
    assert.equal(noAuthApi.status, 401);
  } finally {
    await gw.stop();
    await toolEngine.stop();
    await closeServer(upstream);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. Secret Shield redaction for office_* MCP results
// ─────────────────────────────────────────────────────────────────────────────
test("redactGatewaySecrets redacts secrets while preserving code identifiers and placeholders", () => {
  const pem = [
    "-----BEGIN RSA PRIVATE KEY-----",
    "MIIEowIBAAKCAQEAn9fakekeydata1234567890abcdef",
    "-----END RSA PRIVATE KEY-----",
  ].join("\n");
  // Fake secrets are assembled at runtime so the literals never match the
  // privacy scanner or GitHub push protection patterns.
  const sk = ["sk", "-proj-9f8e7d6c5b4a32109876543210abcdef"].join("");
  const aiza = ["AIza", "SyD9f8e7d6c5b4a32109876543210abcdef"].join("");
  const ghp = ["ghp", "_1234567890abcdef1234567890abcdef1234"].join("");
  const ghs = ["ghs", "_abcdef1234567890abcdef1234567890abcd"].join("");
  const ghPat = ["github", "_pat_11ABCDEF0123456789_abcdefghijklmnopQRSTUV"].join("");
  const bearer = [
    "Bearer ",
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.",
    "eyJzdWIiOiIxMjM0NTYifQ.sig1234567890",
  ].join("");

  const input = [
    pem,
    `openai=${sk}`,
    `google=${aiza}`,
    `gh1=${ghp} gh2=${ghs} pat=${ghPat}`,
    `Authorization: ${bearer}`,
    "AUTH_TOKEN=super_secret_auth_9988",
    'API_KEY="my_live_api_key_7766"',
    "SECRET_KEY='top_secret_val_5544'",
    "ACCESS_TOKEN=acc_tok_real_value_3322",
    "PASSWORD=MyP@ssw0rd2026!",
    // Should NOT be redacted:
    ["const taskId = ", "task-", "1234567890abcdef12345678;"].join(""),
    "const ghp_mode = true; const AIzaHelper = 1;",
    "const API_KEY = process.env.API_KEY;",
    "AUTH_TOKEN=YOUR_TOKEN",
    "API_KEY=REPLACE_WITH_REAL_KEY",
    "SECRET_KEY=EXAMPLE_SECRET_VALUE",
    "ACCESS_TOKEN=REDACTED",
    "Authorization: Bearer YOUR_TOKEN_1234567890",
    "Authorization: Bearer short",
    "sk-YOUR_TOKEN_1234567890123456",
  ].join("\n");

  const redacted = redactGatewaySecrets(input);

  // Secrets must be gone
  assert.ok(!redacted.includes("MIIEowIBAAKCAQEAn9fakekeydata"));
  assert.ok(!redacted.includes(sk));
  assert.ok(!redacted.includes(aiza));
  assert.ok(!redacted.includes(ghp));
  assert.ok(!redacted.includes(ghs));
  assert.ok(!redacted.includes(ghPat));
  assert.ok(!redacted.includes(["eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9", "eyJzdWIiOiIxMjM0NTYifQ.sig1234567890"].join(".")));
  assert.ok(!redacted.includes("super_secret_auth_9988"));
  assert.ok(!redacted.includes("my_live_api_key_7766"));
  assert.ok(!redacted.includes("top_secret_val_5544"));
  assert.ok(!redacted.includes("acc_tok_real_value_3322"));
  assert.ok(!redacted.includes("MyP@ssw0rd2026!"));

  // Redaction markers present
  assert.match(redacted, /\[REDACTED:PEM_PRIVATE_KEY\]/);
  assert.match(redacted, /\[REDACTED:SK_KEY\]/);
  assert.match(redacted, /\[REDACTED:GOOGLE_API_KEY\]/);
  assert.match(redacted, /\[REDACTED:GITHUB_TOKEN\]/);
  assert.match(redacted, /Bearer \[REDACTED:BEARER_TOKEN\]/);
  assert.match(redacted, /AUTH_TOKEN=\[REDACTED\]/);
  assert.match(redacted, /API_KEY="\[REDACTED\]"/);
  assert.match(redacted, /SECRET_KEY='\[REDACTED\]'/);
  assert.match(redacted, /ACCESS_TOKEN=\[REDACTED\]/);
  assert.match(redacted, /PASSWORD=\[REDACTED\]/);

  // Code identifiers and placeholders preserved
  assert.ok(redacted.includes(["const taskId = ", "task-", "1234567890abcdef12345678;"].join("")));
  assert.ok(redacted.includes("const ghp_mode = true; const AIzaHelper = 1;"));
  assert.ok(redacted.includes("const API_KEY = process.env.API_KEY;"));
  assert.ok(redacted.includes("AUTH_TOKEN=YOUR_TOKEN"));
  assert.ok(redacted.includes("API_KEY=REPLACE_WITH_REAL_KEY"));
  assert.ok(redacted.includes("SECRET_KEY=EXAMPLE_SECRET_VALUE"));
  assert.ok(redacted.includes("ACCESS_TOKEN=REDACTED"));
  assert.ok(redacted.includes("Authorization: Bearer YOUR_TOKEN_1234567890"));
  assert.ok(redacted.includes("Authorization: Bearer short"));
  assert.ok(redacted.includes("sk-YOUR_TOKEN_1234567890123456"));
});

test("redactMcpToolResult redacts text and structuredContent while preserving image base64 data", () => {
  const base64Head = ["iVBORw0KGgoAAAANSUhEUgAAAIza", "SyD123456789012345678901234567890"].join("");
  const base64Tail = ["s", "k-1234567890abcdef123456=="].join("");
  const fakeImageB64 = base64Head + base64Tail;
  const original = {
    content: [
      { type: "text", text: `token=${["sk", "-live-1234567890abcdef12345678"].join("")} placeholder=YOUR_TOKEN` },
      { type: "image", mimeType: "image/png", data: fakeImageB64 },
    ],
    structuredContent: {
      messages: [
        { body: ["ghp", "_1234567890abcdef1234567890abcdef1234"].join(""), safe: "REPLACE_WITH_TOKEN" },
        { type: "image", mimeType: "image/png", data: fakeImageB64 },
      ],
      envLine: "PASSWORD=SecretPass999!",
    },
  };

  const redacted = redactMcpToolResult(original);
  assert.ok(!redacted.content[0].text.includes(["sk", "-live-1234567890abcdef12345678"].join("")));
  assert.ok(redacted.content[0].text.includes("placeholder=YOUR_TOKEN"));
  assert.equal(redacted.content[1].data, fakeImageB64);
  assert.equal(redacted.structuredContent.messages[0].body, "[REDACTED:GITHUB_TOKEN]");
  assert.equal(redacted.structuredContent.messages[0].safe, "REPLACE_WITH_TOKEN");
  assert.equal(redacted.structuredContent.messages[1].data, fakeImageB64);
  assert.equal(redacted.structuredContent.envLine, "PASSWORD=[REDACTED]");
  // Must not mutate original input
  assert.ok(original.content[0].text.includes(["sk", "-live-1234567890abcdef12345678"].join("")));
});

test("remote gateway redacts secrets in office_* tool responses on both /mcp and /mcp/c/:clientId/:secret", async () => {
  const dir = makeTempDir("rg-shield-");
  const imageData = ["iVBORw0KGgoAAAANSUhEUgAAAIza", "SyD999999999999999999999999999999=="].join("");
  const leakedSk = ["sk", "-ant-99887766554433221100aabbccddeeff"].join("");
  const leakedAiza = ["AIza", "SyB11223344556677889900aabbccddeeff"].join("");
  const leakedBearer = "Bearer 0123456789abcdef0123456789abcdef";

  const officeTools = [
    { name: "office_read_room", description: "read room", inputSchema: { type: "object" } },
  ];
  const gw = createRemoteGateway({
    port: 0,
    dataDir: dir,
    officeTools,
    officeToolHandler: async () => ({
      content: [
        {
          type: "text",
          text: `secret=${leakedSk} auth=${leakedBearer} keep=EXAMPLE_TOKEN ident=${"task-"}1234567890abcdef1234`,
        },
        { type: "image", mimeType: "image/png", data: imageData },
      ],
      structuredContent: {
        room: "general",
        googleKey: leakedAiza,
        env: "AUTH_TOKEN=live_token_abc12345",
        placeholder: "API_KEY=REPLACE_WITH_YOUR_KEY",
      },
    }),
  });

  try {
    await gw.start();
    const gport = gw._getServer().address().port;
    const cfg = gw._config();
    const rpcBody = {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "office_read_room", arguments: { roomName: "general" } },
    };

    // 1) /mcp via Bearer
    const bearerRes = await httpJson(gport, "POST", "/mcp", {
      headers: { Authorization: `Bearer ${cfg.adminToken}`, "Content-Type": "application/json" },
      body: rpcBody,
    });
    assert.equal(bearerRes.status, 200);
    const r1 = bearerRes.json.result;
    assert.ok(!r1.content[0].text.includes(leakedSk));
    assert.ok(!r1.content[0].text.includes("0123456789abcdef0123456789abcdef"));
    assert.ok(r1.content[0].text.includes("keep=EXAMPLE_TOKEN"));
    assert.ok(r1.content[0].text.includes(`ident=${"task-"}1234567890abcdef1234`));
    assert.equal(r1.content[1].data, imageData);
    assert.equal(r1.structuredContent.googleKey, "[REDACTED:GOOGLE_API_KEY]");
    assert.equal(r1.structuredContent.env, "AUTH_TOKEN=[REDACTED]");
    assert.equal(r1.structuredContent.placeholder, "API_KEY=REPLACE_WITH_YOUR_KEY");

    // 2) /mcp/c/:clientId/:secret via SecretPath
    const secretRes = await httpJson(gport, "POST", `/mcp/c/muse/${cfg.clients.muse.secret}`, {
      headers: { "Content-Type": "application/json" },
      body: rpcBody,
    });
    assert.equal(secretRes.status, 200);
    const r2 = secretRes.json.result;
    assert.ok(!r2.content[0].text.includes(leakedSk));
    assert.ok(!r2.content[0].text.includes("0123456789abcdef0123456789abcdef"));
    assert.ok(r2.content[0].text.includes("keep=EXAMPLE_TOKEN"));
    assert.equal(r2.content[1].data, imageData);
    assert.equal(r2.structuredContent.googleKey, "[REDACTED:GOOGLE_API_KEY]");
    assert.equal(r2.structuredContent.env, "AUTH_TOKEN=[REDACTED]");
    assert.equal(r2.structuredContent.placeholder, "API_KEY=REPLACE_WITH_YOUR_KEY");
  } finally {
    await gw.stop();
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 6. Authorization schemes + API key headers redaction
// ─────────────────────────────────────────────────────────────────────────────
test("redactGatewaySecrets redacts Authorization Token/Basic/ApiKey/Bearer and API key headers while preserving placeholders", () => {
  // Runtime-assembled dummy secrets (never real credentials).
  const tok = ["tok", "_9f8e7d6c5b4a3210"].join("");
  const basic = ["dXNlcjpw", "YXNzd29yZA=="].join("");
  const bearer10 = ["abc", "def1234"].join(""); // 10 opaque chars
  const apiKey = ["key", "_12345678"].join("");
  const authTok = ["auth", "_abcdefgh"].join("");

  const input = [
    `Authorization: Token ${tok}`,
    `Authorization: Basic ${basic}`,
    `Authorization: Bearer ${bearer10}`,
    `Authorization: ApiKey ${apiKey}`,
    `X-API-Key: ${apiKey}`,
    `X-Auth-Token: ${authTok}`,
    `Api-Key: ${apiKey}`,
    // Must NOT be redacted (placeholders / code refs / short token):
    "Authorization: Bearer YOUR_TOKEN",
    "Authorization: Bearer process.env.TOKEN",
    "Authorization: Bearer <token>",
    "X-API-Key: process.env.API_KEY",
    "X-API-Key: YOUR_API_KEY",
    "Api-Key: REPLACE_ME",
    "Authorization: Token short",
  ].join("\n");

  const redacted = redactGatewaySecrets(input);

  // Secrets are gone.
  assert.ok(!redacted.includes(tok));
  assert.ok(!redacted.includes(basic));
  assert.ok(!redacted.includes(bearer10));
  assert.ok(!redacted.includes(apiKey));
  assert.ok(!redacted.includes(authTok));

  // Redaction markers are present.
  assert.match(redacted, /Authorization: Token \[REDACTED:BEARER_TOKEN\]/);
  assert.match(redacted, /Authorization: Basic \[REDACTED:BEARER_TOKEN\]/);
  assert.match(redacted, /Authorization: Bearer \[REDACTED:BEARER_TOKEN\]/);
  assert.match(redacted, /Authorization: ApiKey \[REDACTED:BEARER_TOKEN\]/);
  assert.match(redacted, /X-API-Key: \[REDACTED:API_KEY\]/);
  assert.match(redacted, /X-Auth-Token: \[REDACTED:API_KEY\]/);
  assert.match(redacted, /Api-Key: \[REDACTED:API_KEY\]/);

  // Placeholders and short values are preserved verbatim.
  assert.ok(redacted.includes("Authorization: Bearer YOUR_TOKEN"));
  assert.ok(redacted.includes("Authorization: Bearer process.env.TOKEN"));
  assert.ok(redacted.includes("Authorization: Bearer <token>"));
  assert.ok(redacted.includes("X-API-Key: process.env.API_KEY"));
  assert.ok(redacted.includes("X-API-Key: YOUR_API_KEY"));
  assert.ok(redacted.includes("Api-Key: REPLACE_ME"));
  assert.ok(redacted.includes("Authorization: Token short"));
});
