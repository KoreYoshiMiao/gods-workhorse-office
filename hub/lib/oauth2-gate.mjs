/**
 * Clean-room OAuth 2.1 + PKCE (S256) authorization gate for the AgentHub Mesh
 * unified remote MCP gateway.
 *
 * Implements:
 *   - RFC 9728 Protected Resource Metadata
 *     (/.well-known/oauth-protected-resource and /.well-known/oauth-protected-resource/mcp)
 *   - RFC 8414 Authorization Server Metadata (/.well-known/oauth-authorization-server)
 *   - RFC 7591 Dynamic Client Registration (POST /oauth/register)
 *   - OAuth 2.1 authorization code + PKCE S256 (GET/POST /oauth/authorize, POST /oauth/token)
 *   - A local one-time PIN gate (scrypt hashed, never stored in plaintext, 5 failures -> 5 min lock)
 *   - Non-rotating refresh tokens so multiple workers can refresh without racing
 *
 * State is persisted to <dataDir>/oauth-state.json (default ~/.agenthub-mesh/oauth-state.json).
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const DEFAULT_DATA_DIR = path.join(os.homedir(), ".agenthub-mesh");
const STATE_FILE = "oauth-state.json";

// Unambiguous alphabet: excludes 0/O/1/I.
export const PIN_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const PIN_LENGTH = 12;
const PIN_GROUP = 4;

const DEFAULT_ACCESS_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const DEFAULT_REFRESH_TTL_MS = 90 * 24 * 60 * 60 * 1000; // 90 days
const DEFAULT_CODE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const DEFAULT_LOCK_MS = 5 * 60 * 1000; // 5 minutes
const MAX_PIN_FAILURES = 5;

const DEFAULT_REDIRECT_HOSTS = Object.freeze([
  "oauth-redirect.googleusercontent.com",
  "oauth-redirect-sandbox.googleusercontent.com",
  "oauth-redirect-test.googleusercontent.com",
  "vertexaisearch.cloud.google.com",
  "chatgpt.com",
  "chat.openai.com",
  "platform.openai.com",
  "claude.ai",
  "console.anthropic.com",
  "127.0.0.1",
  "localhost",
]);

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

function nowMs() {
  return Date.now();
}

function iso(ms = nowMs()) {
  return new Date(ms).toISOString();
}

function b64url(buf) {
  return Buffer.from(buf).toString("base64url");
}

function sha256b64url(input) {
  return crypto.createHash("sha256").update(input).digest("base64url");
}

function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString("base64url");
}

function hex32() {
  return crypto.randomBytes(16).toString("hex");
}

function isObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/** Normalize a host to lowercase, stripping any port. */
function normalizeHost(host) {
  const s = String(host || "").trim().toLowerCase();
  if (!s) return "";
  if (s.startsWith("[")) {
    const end = s.indexOf("]");
    return end > 0 ? s.slice(0, end + 1) : s;
  }
  const colon = s.indexOf(":");
  return colon >= 0 ? s.slice(0, colon) : s;
}

/**
 * Validate redirect_uri against OAuth 2.1 + the host allow-list.
 * Rejects: fragments, userinfo, non-https (except local loopback http/https),
 * unparseable URLs, and hosts not in the allow-list.
 */
export function validateRedirectUri(uri, allowedHosts) {
  if (typeof uri !== "string" || !uri.trim()) {
    return { ok: false, error: "redirect_uri is required" };
  }
  let parsed;
  try {
    parsed = new URL(uri);
  } catch {
    return { ok: false, error: "redirect_uri is not a valid URL" };
  }
  if (parsed.hash) {
    return { ok: false, error: "redirect_uri must not contain a fragment" };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: "redirect_uri must not contain userinfo" };
  }
  const host = normalizeHost(parsed.hostname);
  const isLoopback = LOOPBACK_HOSTS.has(host);
  const proto = parsed.protocol;
  if (proto !== "https:") {
    // Local loopback may use http (native app callbacks); everything else must be https.
    if (!(isLoopback && proto === "http:")) {
      return { ok: false, error: "redirect_uri must use https (except local loopback)" };
    }
  }
  const allow = new Set(DEFAULT_REDIRECT_HOSTS.map((h) => normalizeHost(h)));
  for (const extra of allowedHosts || []) {
    const n = normalizeHost(extra);
    if (n) allow.add(n);
  }
  if (!isLoopback && !allow.has(host)) {
    return { ok: false, error: `redirect_uri host not allowed: ${host}` };
  }
  // Always re-check full host (with port) formatting; loopback host must be exact.
  return { ok: true, url: parsed, host, isLoopback };
}

function generatePin() {
  const bytes = crypto.randomBytes(PIN_LENGTH);
  let raw = "";
  for (let i = 0; i < PIN_LENGTH; i++) {
    raw += PIN_ALPHABET[bytes[i] % PIN_ALPHABET.length];
  }
  const groups = [];
  for (let i = 0; i < PIN_LENGTH; i += PIN_GROUP) {
    groups.push(raw.slice(i, i + PIN_GROUP));
  }
  return groups.join("-");
}

function normalizePin(pin) {
  return String(pin || "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

function scryptHash(pin, saltHex) {
  const salt = Buffer.from(saltHex, "hex");
  return crypto.scryptSync(normalizePin(pin), salt, 64).toString("hex");
}

/** Compare two hex/base64 strings in constant time. */
function safeEqual(a, b) {
  const ba = Buffer.from(String(a ?? ""));
  const bb = Buffer.from(String(b ?? ""));
  if (ba.length !== bb.length) return false;
  try {
    return crypto.timingSafeEqual(ba, bb);
  } catch {
    return false;
  }
}

function htmlEscape(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => {
    switch (c) {
      case "&": return "&amp;";
      case "<": return "&lt;";
      case ">": return "&gt;";
      case '"': return "&quot;";
      default: return "&#39;";
    }
  });
}

function wantsJson(req) {
  const accept = String(req.headers?.accept || "");
  return accept.includes("application/json") && !accept.includes("text/html");
}

function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let done = false;
    req.on("data", (chunk) => {
      if (done) return;
      total += chunk.length;
      if (total > limit) {
        done = true;
        reject(Object.assign(new Error("body too large"), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (done) return;
      done = true;
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("error", (err) => {
      if (done) return;
      done = true;
      reject(err);
    });
  });
}

function sendJson(res, status, body, extraHeaders = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": String(Buffer.byteLength(payload)),
    ...extraHeaders,
  });
  res.end(payload);
}

function sendHtml(res, status, html, extraHeaders = {}) {
  const payload = Buffer.from(html, "utf8");
  res.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": String(payload.length),
    ...extraHeaders,
  });
  res.end(payload);
}

function defaultState() {
  return {
    version: 1,
    clients: {},
    authCodes: {},
    accessTokens: {},
    refreshTokens: {},
    pin: null,
  };
}

export function createOAuth2Gate({
  dataDir,
  issuer,
  extraRedirectHosts,
  onAudit,
  accessTokenTtlMs = DEFAULT_ACCESS_TTL_MS,
  refreshTokenTtlMs = DEFAULT_REFRESH_TTL_MS,
  codeTtlMs = DEFAULT_CODE_TTL_MS,
  lockMs = DEFAULT_LOCK_MS,
  maxPinFailures = MAX_PIN_FAILURES,
  pinOneTime = true,
} = {}) {
  const stateDir = dataDir || process.env.AGENTHUB_OAUTH_DATA_DIR || DEFAULT_DATA_DIR;
  const statePath = path.join(stateDir, STATE_FILE);
  fs.mkdirSync(stateDir, { recursive: true });

  const audit = (event, detail = {}) => {
    try {
      onAudit?.(event, detail);
    } catch {
      // Audit callbacks must never break the auth path.
    }
  };

  // ── Persistence ─────────────────────────────────────────────────────────
  let state;
  try {
    state = JSON.parse(fs.readFileSync(statePath, "utf8"));
    if (!isObject(state)) state = defaultState();
  } catch {
    state = defaultState();
  }
  for (const k of ["clients", "authCodes", "accessTokens", "refreshTokens"]) {
    if (!isObject(state[k])) state[k] = {};
  }
  if (!("pin" in state)) state.pin = null;

  let saveTimer = null;
  function saveNow() {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    try {
      const tmp = `${statePath}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { encoding: "utf8", mode: 0o600 });
      fs.renameSync(tmp, statePath);
    } catch (err) {
      audit("persist_error", { message: err?.message || String(err) });
    }
  }
  function save() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      saveNow();
    }, 20);
    saveTimer.unref?.();
  }

  // Lazy prune on load and on access.
  function pruneExpired() {
    const now = nowMs();
    let changed = false;
    for (const [k, v] of Object.entries(state.authCodes)) {
      if (!v || (v.expiresAt && v.expiresAt < now)) {
        delete state.authCodes[k];
        changed = true;
      }
    }
    for (const [k, v] of Object.entries(state.accessTokens)) {
      if (!v || (v.expiresAt && v.expiresAt < now)) {
        delete state.accessTokens[k];
        changed = true;
      }
    }
    for (const [k, v] of Object.entries(state.refreshTokens)) {
      if (!v || (v.expiresAt && v.expiresAt < now)) {
        delete state.refreshTokens[k];
        changed = true;
      }
    }
    if (changed) save();
  }
  pruneExpired();

  // ── Issuer derivation ───────────────────────────────────────────────────
  function resolveIssuer(req) {
    if (issuer) return String(issuer).replace(/\/+$/, "");
    const proto = String(req?.headers?.["x-forwarded-proto"] || "").split(",")[0].trim() || "https";
    const host = String(req?.headers?.["x-forwarded-host"] || req?.headers?.host || "").split(",")[0].trim();
    if (!host) {
      // Fallback: still produce a syntactically valid issuer for metadata.
      return `http://127.0.0.1:47881`;
    }
    return `${proto}://${host}`;
  }

  function protectedResourceMetadata(issuerUrl) {
    return {
      resource: issuerUrl,
      authorization_servers: [issuerUrl],
      bearer_methods_supported: ["header"],
      resource_name: "AgentHub Mesh Remote MCP",
      scopes_supported: ["mcp:tools"],
    };
  }

  function authorizationServerMetadata(issuerUrl) {
    return {
      issuer: issuerUrl,
      authorization_endpoint: `${issuerUrl}/oauth/authorize`,
      token_endpoint: `${issuerUrl}/oauth/token`,
      registration_endpoint: `${issuerUrl}/oauth/register`,
      revocation_endpoint: `${issuerUrl}/oauth/revoke`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
      scopes_supported: ["mcp:tools"],
      service_documentation: `${issuerUrl}/oauth/authorize`,
    };
  }

  // ── PIN management ──────────────────────────────────────────────────────
  function issuePin() {
    const pin = generatePin();
    const salt = crypto.randomBytes(16).toString("hex");
    const hash = scryptHash(pin, salt);
    state.pin = {
      salt,
      hash,
      createdAt: nowMs(),
      failures: 0,
      lockedUntil: 0,
      used: false,
    };
    save();
    audit("pin_issued", { at: iso() });
    return pin;
  }

  function checkPinLock() {
    const p = state.pin;
    if (!p) return { locked: false, missing: true };
    const now = nowMs();
    if (p.lockedUntil && p.lockedUntil > now) {
      return { locked: true, retryAfterSec: Math.ceil((p.lockedUntil - now) / 1000) };
    }
    return { locked: false };
  }

  function verifyPin(pin) {
    const p = state.pin;
    if (!p || !p.hash) return { ok: false, error: "no_active_pin" };
    const lock = checkPinLock();
    if (lock.locked) {
      return { ok: false, error: "pin_locked", retryAfterSec: lock.retryAfterSec };
    }
    const candidate = scryptHash(pin, p.salt);
    const good = safeEqual(candidate, p.hash);
    if (!good) {
      p.failures = (p.failures || 0) + 1;
      if (p.failures >= maxPinFailures) {
        p.lockedUntil = nowMs() + lockMs;
        // Keep the fifth wrong attempt reported as invalid_pin so the client
        // can see the lock take effect on the next request.
        audit("pin_locked", { at: iso(), lockUntil: iso(p.lockedUntil) });
        save();
        return { ok: false, error: "invalid_pin", remaining: 0, lockedUntil: p.lockedUntil };
      }
      save();
      audit("pin_failed", { at: iso(), failures: p.failures });
      return { ok: false, error: "invalid_pin", remaining: maxPinFailures - p.failures };
    }
    // Success.
    p.failures = 0;
    p.lockedUntil = 0;
    return { ok: true };
  }

  // ── Client registration ─────────────────────────────────────────────────
  function registerClient(body) {
    const body_ = isObject(body) ? body : {};
    const redirectUris = Array.isArray(body_.redirect_uris) ? body_.redirect_uris : [];
    if (redirectUris.length === 0) {
      return { error: "invalid_client_metadata", error_description: "redirect_uris is required" };
    }
    for (const uri of redirectUris) {
      const check = validateRedirectUri(uri, extraRedirectHosts);
      if (!check.ok) {
        return { error: "invalid_redirect_uri", error_description: check.error };
      }
    }
    const clientId = `mcp_${hex32()}`;
    const clientSecret = randomToken(32);
    const grantTypes = Array.isArray(body_.grant_types) && body_.grant_types.length
      ? body_.grant_types.map(String)
      : ["authorization_code", "refresh_token"];
    const responseTypes = Array.isArray(body_.response_types) && body_.response_types.length
      ? body_.response_types.map(String)
      : ["code"];
    const authMethod = typeof body_.token_endpoint_auth_method === "string"
      ? body_.token_endpoint_auth_method
      : "none";
    const client = {
      clientId,
      clientSecret,
      clientName: typeof body_.client_name === "string" ? body_.client_name.slice(0, 120) : "MCP Client",
      redirectUris: [...redirectUris],
      grantTypes,
      responseTypes,
      tokenEndpointAuthMethod: authMethod,
      createdAt: nowMs(),
    };
    state.clients[clientId] = client;
    saveNow();
    audit("client_registered", { at: iso(), clientId });
    return {
      result: {
        client_id: clientId,
        client_secret: clientSecret,
        client_id_issued_at: Math.floor(client.createdAt / 1000),
        client_name: client.clientName,
        redirect_uris: client.redirectUris,
        grant_types: client.grantTypes,
        response_types: client.responseTypes,
        token_endpoint_auth_method: authMethod,
      },
    };
  }

  // ── PKCE ────────────────────────────────────────────────────────────────
  function verifyPkce(codeVerifier, codeChallenge, method) {
    if (method !== "S256") return false;
    if (typeof codeVerifier !== "string" || !codeVerifier) return false;
    const computed = sha256b64url(codeVerifier);
    return safeEqual(computed, codeChallenge);
  }

  // ── Authorization ───────────────────────────────────────────────────────
  function parseAuthorizeParams(src) {
    return {
      response_type: src.response_type || "",
      client_id: src.client_id || "",
      redirect_uri: src.redirect_uri || "",
      state: src.state || "",
      scope: src.scope || "mcp:tools",
      code_challenge: src.code_challenge || "",
      code_challenge_method: src.code_challenge_method || "",
      resource: src.resource || "",
      pin: src.pin || "",
    };
  }

  function validateAuthorize(params) {
    const client = state.clients[params.client_id];
    if (!client) return { ok: false, status: 400, error: "invalid_client", description: "Unknown client_id" };
    if (params.response_type !== "code") {
      return { ok: false, status: 400, error: "unsupported_response_type", description: "Only response_type=code is supported" };
    }
    if (!params.redirect_uri) {
      return { ok: false, status: 400, error: "invalid_request", description: "redirect_uri is required" };
    }
    const uriCheck = validateRedirectUri(params.redirect_uri, extraRedirectHosts);
    if (!uriCheck.ok) {
      return { ok: false, status: 400, error: "invalid_request", description: uriCheck.error };
    }
    const exact = client.redirectUris.some((u) => u === params.redirect_uri);
    if (!exact) {
      return { ok: false, status: 400, error: "invalid_request", description: "redirect_uri does not match registered URI" };
    }
    if (params.code_challenge_method !== "S256") {
      return { ok: false, status: 400, error: "invalid_request", description: "code_challenge_method must be S256" };
    }
    if (typeof params.code_challenge !== "string" || params.code_challenge.length < 43) {
      return { ok: false, status: 400, error: "invalid_request", description: "code_challenge is missing or too short" };
    }
    return { ok: true, client };
  }

  function renderPinPage({ params, error, lockInfo } = {}) {
    const errHtml = error
      ? `<p class="err" role="alert">${htmlEscape(error)}</p>`
      : "";
    const lockHtml = lockInfo?.locked
      ? `<p class="warn">PIN 已锁定，请 ${htmlEscape(lockInfo.retryAfterSec)} 秒后再试。</p>`
      : "";
    const hidden = [
      "response_type", "client_id", "redirect_uri", "state", "scope",
      "code_challenge", "code_challenge_method", "resource",
    ].map((k) => `<input type="hidden" name="${k}" value="${htmlEscape(params?.[k] || "")}" />`).join("\n      ");
    return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>OAuth 2.1 PIN 授权</title>
  <style>
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f5f7fb; font-family: -apple-system, "Segoe UI", sans-serif; color: #1a202c; }
    .card { width: 100%; max-width: 380px; padding: 26px 24px; border-radius: 16px; background: #fff; border: 1px solid #e2e8f0; }
    h1 { margin: 0 0 6px; font-size: 19px; }
    p { font-size: 13px; }
    input[type=password] { width: 100%; box-sizing: border-box; padding: 10px 12px; border-radius: 10px; border: 1px solid #cbd5e1; font-size: 15px; letter-spacing: .08em; }
    button { margin-top: 14px; width: 100%; padding: 10px; border: 0; border-radius: 10px; background: #4f46e5; color: #fff; font-weight: 600; cursor: pointer; }
    .err { color: #dc2626; background: rgba(220,38,38,.1); padding: 8px 10px; border-radius: 8px; }
    .warn { color: #b45309; background: rgba(180,83,9,.1); padding: 8px 10px; border-radius: 8px; }
  </style>
</head>
<body>
  <form class="card" method="POST" action="/oauth/authorize">
    <h1>AgentHub Mesh · 授权确认</h1>
    <p>请输入本机生成的一次性 PIN 以授权此客户端访问远程 MCP。</p>
    ${errHtml}
    ${lockHtml}
    <input type="hidden" name="approval" value="1" />
    ${hidden}
    <label for="pin" style="display:block;font-size:13px;font-weight:600;margin:10px 0 6px;">本机一次性 PIN</label>
    <input id="pin" name="pin" type="password" autocomplete="one-time-code" required autofocus placeholder="XXXX-XXXX-XXXX" />
    <button type="submit">授权</button>
  </form>
</body>
</html>`;
  }

function issueAuthorizationCode({ params, client }) {
    const code = randomToken(32);
    const now = nowMs();
    state.authCodes[code] = {
      clientId: client.clientId,
      redirectUri: params.redirect_uri,
      codeChallenge: params.code_challenge,
      codeChallengeMethod: params.code_challenge_method,
      scope: params.scope || "mcp:tools",
      resource: params.resource || "",
      createdAt: now,
      expiresAt: now + codeTtlMs,
    };
    save();
    audit("code_issued", { at: iso(), clientId: client.clientId });
    return code;
  }

  function consumeCode(code) {
    const rec = state.authCodes[code];
    if (!rec) return null;
    delete state.authCodes[code];
    save();
    if (rec.expiresAt < nowMs()) return null;
    return rec;
  }

  // ── Token issuance ──────────────────────────────────────────────────────
  function mintAccessToken({ clientId, scope, resource }) {
    const now = nowMs();
    const token = `at_${randomToken(32)}`;
    const rec = {
      clientId,
      scope: scope || "mcp:tools",
      resource: resource || "",
      createdAt: now,
      expiresAt: now + accessTokenTtlMs,
    };
    state.accessTokens[token] = rec;
    return { token, rec };
  }

  function mintRefreshToken({ clientId, scope, resource }) {
    const now = nowMs();
    const token = `rt_${randomToken(32)}`;
    const rec = {
      clientId,
      scope: scope || "mcp:tools",
      resource: resource || "",
      createdAt: now,
      expiresAt: now + refreshTokenTtlMs,
      revoked: false,
    };
    state.refreshTokens[token] = rec;
    return { token, rec };
  }

  function tokenResponse({ clientId, scope, resource }) {
    const { token: accessToken } = mintAccessToken({ clientId, scope, resource });
    const { token: refreshToken } = mintRefreshToken({ clientId, scope, resource });
    saveNow();
    return {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: Math.floor(accessTokenTtlMs / 1000),
      refresh_token: refreshToken,
      scope: scope || "mcp:tools",
    };
  }

  function authenticateClient(body, req) {
    // Public clients (auth method "none") may omit client_secret.
    let clientId = body.client_id || "";
    let clientSecret = body.client_secret || "";
    const auth = String(req?.headers?.authorization || "");
    if (auth.startsWith("Basic ")) {
      try {
        const decoded = Buffer.from(auth.slice(6), "base64").toString("utf8");
        const idx = decoded.indexOf(":");
        if (idx >= 0) {
          clientId = decodeURIComponent(decoded.slice(0, idx));
          clientSecret = decodeURIComponent(decoded.slice(idx + 1));
        }
      } catch {
        // ignore malformed basic auth
      }
    }
    const client = state.clients[clientId];
    if (!client) return { ok: false, error: "invalid_client" };
    const method = client.tokenEndpointAuthMethod || "none";
    if (method !== "none") {
      if (!safeEqual(clientSecret, client.clientSecret)) {
        return { ok: false, error: "invalid_client" };
      }
    }
    return { ok: true, client };
  }

  // ── Token endpoints ─────────────────────────────────────────────────────
  function parseBody(raw, contentType) {
    const ct = String(contentType || "").toLowerCase();
    if (ct.includes("application/json")) {
      try {
        const obj = JSON.parse(raw || "{}");
        return isObject(obj) ? obj : {};
      } catch {
        return {};
      }
    }
    const out = {};
    for (const [k, v] of new URLSearchParams(raw || "").entries()) out[k] = v;
    return out;
  }

  async function handleRegister(req, res) {
    try {
      const raw = await readBody(req);
      const body = parseBody(raw, req.headers["content-type"]);
      const out = registerClient(body);
      if (out.error) {
        sendJson(res, 400, { error: out.error, error_description: out.error_description });
        return true;
      }
      sendJson(res, 201, out.result);
    } catch (err) {
      sendJson(res, err?.statusCode || 500, { error: "server_error", error_description: err?.message || "error" });
    }
    return true;
  }

  async function handleToken(req, res) {
    let raw = "";
    try {
      raw = await readBody(req);
    } catch (err) {
      sendJson(res, err?.statusCode || 400, { error: "invalid_request", error_description: "invalid body" });
      return true;
    }
    const body = parseBody(raw, req.headers["content-type"]);
    const grantType = body.grant_type || "";
    const clientAuth = authenticateClient(body, req);
    if (!clientAuth.ok) {
      sendJson(res, 401, { error: "invalid_client", error_description: "Client authentication failed" });
      audit("token_invalid_client", { at: iso() });
      return true;
    }
    const { client } = clientAuth;

    if (grantType === "authorization_code") {
      const code = body.code || "";
      const rec = consumeCode(code);
      if (!rec) {
        sendJson(res, 400, { error: "invalid_grant", error_description: "Authorization code is invalid or expired" });
        return true;
      }
      if (rec.clientId !== client.clientId) {
        sendJson(res, 400, { error: "invalid_grant", error_description: "Code was issued to a different client" });
        return true;
      }
      if (body.redirect_uri && body.redirect_uri !== rec.redirectUri) {
        sendJson(res, 400, { error: "invalid_grant", error_description: "redirect_uri mismatch" });
        return true;
      }
      if (!verifyPkce(body.code_verifier || "", rec.codeChallenge, rec.codeChallengeMethod)) {
        sendJson(res, 400, { error: "invalid_grant", error_description: "PKCE verification failed" });
        audit("token_pkce_failed", { at: iso(), clientId: client.clientId });
        return true;
      }
      const payload = tokenResponse({
        clientId: client.clientId,
        scope: rec.scope,
        resource: rec.resource,
      });
      audit("token_issued", { at: iso(), clientId: client.clientId, grant: "authorization_code" });
      sendJson(res, 200, payload);
      return true;
    }

    if (grantType === "refresh_token") {
      const refreshToken = body.refresh_token || "";
      const rec = state.refreshTokens[refreshToken];
      if (!rec || rec.revoked || rec.expiresAt < nowMs()) {
        sendJson(res, 400, { error: "invalid_grant", error_description: "Refresh token is invalid or expired" });
        return true;
      }
      if (rec.clientId !== client.clientId) {
        sendJson(res, 400, { error: "invalid_grant", error_description: "Refresh token was issued to a different client" });
        return true;
      }
      // Non-rotating: keep the same refresh token record to avoid multi-worker race.
      const access = mintAccessToken({ clientId: client.clientId, scope: rec.scope, resource: rec.resource });
      saveNow();
      audit("token_refreshed", { at: iso(), clientId: client.clientId });
      sendJson(res, 200, {
        access_token: access.token,
        token_type: "Bearer",
        expires_in: Math.floor(accessTokenTtlMs / 1000),
        refresh_token: refreshToken,
        scope: rec.scope || "mcp:tools",
      });
      return true;
    }

    sendJson(res, 400, { error: "unsupported_grant_type", error_description: "Unsupported grant_type" });
    return true;
  }

  async function handleRevoke(req, res) {
    let raw = "";
    try {
      raw = await readBody(req);
    } catch {
      sendJson(res, 400, { error: "invalid_request" });
      return true;
    }
    const body = parseBody(raw, req.headers["content-type"]);
    const token = body.token || "";
    if (token) {
      if (state.accessTokens[token]) delete state.accessTokens[token];
      if (state.refreshTokens[token]) {
        state.refreshTokens[token].revoked = true;
        delete state.refreshTokens[token];
      }
      saveNow();
      audit("token_revoked", { at: iso() });
    }
    sendJson(res, 200, { ok: true });
    return true;
  }

  // ── Authorize endpoint ──────────────────────────────────────────────────
  async function handleAuthorize(req, res, url) {
    const isPost = req.method === "POST";
    let params;
    if (isPost) {
      let raw = "";
      try {
        raw = await readBody(req, 32 * 1024);
      } catch {
        sendJson(res, 400, { error: "invalid_request" });
        return true;
      }
      params = parseAuthorizeParams(parseBody(raw, req.headers["content-type"]));
    } else {
      const sp = url.searchParams;
      params = parseAuthorizeParams({
        response_type: sp.get("response_type") || "",
        client_id: sp.get("client_id") || "",
        redirect_uri: sp.get("redirect_uri") || "",
        state: sp.get("state") || "",
        scope: sp.get("scope") || "mcp:tools",
        code_challenge: sp.get("code_challenge") || "",
        code_challenge_method: sp.get("code_challenge_method") || "",
        resource: sp.get("resource") || "",
      });
    }

    const check = validateAuthorize(params);
    if (!check.ok) {
      if (wantsJson(req)) {
        sendJson(res, check.status, { error: check.error, error_description: check.description });
      } else {
        sendHtml(res, check.status, `<h1>${htmlEscape(check.error)}</h1><p>${htmlEscape(check.description)}</p>`);
      }
      return true;
    }
    const { client } = check;

    // GET without approval -> render PIN page.
    if (!isPost) {
      const lockInfo = checkPinLock();
      sendHtml(res, 200, renderPinPage({ params, error: "", lockInfo }));
      return true;
    }

    // POST: verify the PIN, then issue an authorization code.
    const lock = checkPinLock();
    if (lock.locked) {
      const err = `PIN 已锁定，请 ${lock.retryAfterSec} 秒后再试`;
      if (wantsJson(req)) {
        sendJson(res, 429, { error: "pin_locked", error_description: err, retry_after: lock.retryAfterSec });
      } else {
        sendHtml(res, 429, renderPinPage({ params, error: err, lockInfo: lock }));
      }
      return true;
    }
    if (!params.pin) {
      if (wantsJson(req)) {
        sendJson(res, 400, { error: "invalid_request", error_description: "PIN is required" });
      } else {
        sendHtml(res, 400, renderPinPage({ params, error: "请输入 PIN" }));
      }
      return true;
    }

    const pinResult = verifyPin(params.pin);
    if (!pinResult.ok) {
      if (pinResult.error === "pin_locked") {
        if (wantsJson(req)) {
          sendJson(res, 429, { error: "pin_locked", error_description: "Too many failed PIN attempts", retry_after: pinResult.retryAfterSec });
        } else {
          sendHtml(res, 429, renderPinPage({ params, error: "PIN 已锁定，请稍后再试", lockInfo: { locked: true, retryAfterSec: pinResult.retryAfterSec } }));
        }
      } else {
        const remaining = pinResult.remaining;
        const msg = remaining !== undefined ? `PIN 不正确，还可尝试 ${remaining} 次` : "PIN 不正确";
        if (wantsJson(req)) {
          sendJson(res, 401, { error: "invalid_pin", error_description: msg, remaining });
        } else {
          sendHtml(res, 401, renderPinPage({ params, error: msg }));
        }
      }
      return true;
    }

    // PIN valid -> consume/invalidate it before issuing the code.
    if (pinOneTime && state.pin) {
      state.pin.used = true;
      state.pin.hash = "";
    }
    save();

    const code = issueAuthorizationCode({ params, client });
    const redirect = new URL(params.redirect_uri);
    redirect.searchParams.set("code", code);
    if (params.state) redirect.searchParams.set("state", params.state);
    if (wantsJson(req)) {
      sendJson(res, 200, {
        redirect_to: redirect.toString(),
        code,
        state: params.state || undefined,
      });
    } else {
      res.writeHead(302, { Location: redirect.toString(), "Cache-Control": "no-store" });
      res.end();
    }
    audit("authorize_approved", { at: iso(), clientId: client.clientId });
    return true;
  }

  // ── Token validation ────────────────────────────────────────────────────
  function validateAccessToken(token) {
    if (typeof token !== "string" || !token) return null;
    const rec = state.accessTokens[token];
    if (!rec) return null;
    if (rec.expiresAt && rec.expiresAt < nowMs()) {
      delete state.accessTokens[token];
      save();
      return null;
    }
    return {
      token,
      clientId: rec.clientId,
      scope: rec.scope,
      resource: rec.resource,
      expiresAt: rec.expiresAt,
    };
  }

  function findClientById(clientId) {
    const c = state.clients[clientId];
    return c ? { ...c, redirectUris: [...c.redirectUris] } : null;
  }

  // ── Router entry ────────────────────────────────────────────────────────
  async function handleRequest(req, res, url) {
    const pathname = url.pathname;
    const method = String(req.method || "GET").toUpperCase();

    if (
      pathname === "/.well-known/oauth-protected-resource" ||
      pathname === "/.well-known/oauth-protected-resource/mcp"
    ) {
      const iss = resolveIssuer(req);
      sendJson(res, 200, protectedResourceMetadata(iss));
      return true;
    }

    if (
      pathname === "/.well-known/oauth-authorization-server" ||
      pathname === "/.well-known/oauth-authorization-server/oauth"
    ) {
      const iss = resolveIssuer(req);
      sendJson(res, 200, authorizationServerMetadata(iss));
      return true;
    }

    if (pathname === "/oauth/register") {
      if (method !== "POST") {
        sendJson(res, 405, { error: "method_not_allowed" }, { Allow: "POST" });
        return true;
      }
      return await handleRegister(req, res);
    }

    if (pathname === "/oauth/authorize") {
      if (method !== "GET" && method !== "POST") {
        sendJson(res, 405, { error: "method_not_allowed" }, { Allow: "GET, POST" });
        return true;
      }
      return await handleAuthorize(req, res, url);
    }

    if (pathname === "/oauth/token") {
      if (method !== "POST") {
        sendJson(res, 405, { error: "method_not_allowed" }, { Allow: "POST" });
        return true;
      }
      return await handleToken(req, res);
    }

    if (pathname === "/oauth/revoke") {
      if (method !== "POST") {
        sendJson(res, 405, { error: "method_not_allowed" }, { Allow: "POST" });
        return true;
      }
      return await handleRevoke(req, res);
    }

    return false;
  }

  // ── Status (never leaks plaintext tokens/secrets) ───────────────────────
  function getStatus() {
    const now = nowMs();
    return {
      issuer: issuer ? String(issuer).replace(/\/+$/, "") : null,
      dataDir: stateDir,
      statePath,
      pin: state.pin
        ? {
            exists: Boolean(state.pin.hash),
            used: Boolean(state.pin.used),
            locked: Boolean(state.pin.lockedUntil && state.pin.lockedUntil > now),
            lockedUntil: state.pin.lockedUntil && state.pin.lockedUntil > now ? iso(state.pin.lockedUntil) : null,
            failures: state.pin.failures || 0,
          }
        : { exists: false, used: false, locked: false, lockedUntil: null, failures: 0 },
      clients: Object.values(state.clients).map((c) => ({
        clientId: c.clientId,
        clientName: c.clientName,
        redirectUris: c.redirectUris,
        createdAt: iso(c.createdAt),
        // clientSecret intentionally omitted (length only).
        clientSecretLength: c.clientSecret ? c.clientSecret.length : 0,
      })),
      counts: {
        authCodes: Object.keys(state.authCodes).length,
        accessTokens: Object.keys(state.accessTokens).length,
        refreshTokens: Object.keys(state.refreshTokens).length,
      },
      ttl: {
        accessTokenTtlMs,
        refreshTokenTtlMs,
        codeTtlMs,
        lockMs,
      },
    };
  }

  return {
    handleRequest,
    issuePin,
    validateAccessToken,
    getStatus,
    // Helpers used by the remote gateway / tests:
    resolveIssuer,
    protectedResourceMetadata,
    authorizationServerMetadata,
    validateRedirectUri: (uri) => validateRedirectUri(uri, extraRedirectHosts),
    findClientById,
    _state: state,
    _save: saveNow,
  };
}

export default createOAuth2Gate;
