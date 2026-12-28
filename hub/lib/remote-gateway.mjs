/**
 * Unified remote MCP gateway for Gemini Desktop and Meta Muse Desktop.
 *
 * Listens on 127.0.0.1:${OFFICE_GATEWAY_PORT || 47881} and fronts:
 *   - OAuth 2.1 + PKCE (+ local one-time PIN) discovery/auth routes (oauth2-gate.mjs)
 *   - /mcp (Bearer access token or client bearerToken / adminToken)
 *   - /mcp/c/:clientId/:secret (SecretPath direct access)
 *   - /_office_auth/login|logout and the Web UI (/ , /assets/*, /api/*, /api/events)
 *     reverse-proxied to the local Hub on 127.0.0.1:${hubPort || 47880}
 *
 * MCP handling is Streamable HTTP JSON-RPC (initialize, notifications/initialized,
 * ping, tools/list, tools/call) aggregating officeTools + managed tool engine.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { createOAuth2Gate } from "./oauth2-gate.mjs";
import { filterToolsForClient } from "./managed-tool-engine.mjs";

const DEFAULT_PORT = () => Number(process.env.OFFICE_GATEWAY_PORT || 47881);
const DEFAULT_HUB_PORT = () => Number(process.env.AGENTHUB_PORT || process.env.HUB_PORT || 47880);
const DEFAULT_DATA_DIR = () => path.join(os.homedir(), ".agenthub-mesh");
const CONFIG_FILE = "gateway-config.json";
const COOKIE_NAME = "office_session";
const SESSION_MAX_AGE = 60 * 60 * 24 * 30;
const MAX_BODY = 4 * 1024 * 1024;
const MAX_LOGIN_BODY = 8 * 1024;

const GATEWAY_VERSION = "0.1.0";
const MCP_PROTOCOL_VERSION = "2025-06-18";

function hex32() {
  return crypto.randomBytes(16).toString("hex");
}

function safeEqualStr(got, expected) {
  if (typeof got !== "string" || typeof expected !== "string") return false;
  const a = Buffer.from(got);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

function mask(secret) {
  const s = String(secret || "");
  if (!s) return "";
  if (s.length <= 8) return `${s.slice(0, 2)}***${s.slice(-2)}`;
  return `${s.slice(0, 4)}…${s.slice(-4)}`;
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || "").split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = v;
  }
  return out;
}

function timingSafeEqualsBuf(got, expectedBuf) {
  if (typeof got !== "string" || !got) return false;
  const buf = Buffer.from(got);
  return buf.length === expectedBuf.length && crypto.timingSafeEqual(buf, expectedBuf);
}

function defaultProfiles() {
  return {
    gemini: {
      id: "gemini",
      label: "Gemini Desktop",
      secret: hex32(),
      bearerToken: hex32(),
      allowedRoots: [],
      enabledToolGroups: ["*"],
      allowOfficeTools: true,
    },
    muse: {
      id: "muse",
      label: "Meta Muse Desktop",
      secret: hex32(),
      bearerToken: hex32(),
      allowedRoots: [],
      enabledToolGroups: ["*"],
      allowOfficeTools: true,
    },
  };
}

function readAdminTokenFromLegacy() {
  try {
    const legacyFile = path.join(os.homedir(), ".local-office", "mcp-token.txt");
    if (!fs.existsSync(legacyFile)) return null;
    const t = fs.readFileSync(legacyFile, "utf8").trim();
    return t || null;
  } catch {
    return null;
  }
}

function ensureConfig(dataDir) {
  const configPath = path.join(dataDir, CONFIG_FILE);
  fs.mkdirSync(dataDir, { recursive: true });
  let cfg = null;
  if (fs.existsSync(configPath)) {
    try {
      cfg = JSON.parse(fs.readFileSync(configPath, "utf8"));
    } catch {
      cfg = null;
    }
  }
  if (!cfg || typeof cfg !== "object") {
    cfg = {
      version: 1,
      adminToken: readAdminTokenFromLegacy() || crypto.randomBytes(32).toString("hex"),
      clients: defaultProfiles(),
      createdAt: new Date().toISOString(),
    };
    persist(configPath, cfg);
  }
  // Merge missing pieces from defaults (keeps existing secrets stable).
  if (!cfg.clients || typeof cfg.clients !== "object") cfg.clients = {};
  const defaults = defaultProfiles();
  for (const [id, profile] of Object.entries(defaults)) {
    if (!cfg.clients[id] || typeof cfg.clients[id] !== "object") {
      cfg.clients[id] = profile;
    } else {
      const existing = cfg.clients[id];
      existing.id = existing.id || id;
      existing.label = existing.label || profile.label;
      existing.secret = existing.secret || profile.secret;
      existing.bearerToken = existing.bearerToken || profile.bearerToken;
      if (!Array.isArray(existing.allowedRoots)) existing.allowedRoots = [];
      if (!Array.isArray(existing.enabledToolGroups)) existing.enabledToolGroups = ["*"];
      if (typeof existing.allowOfficeTools !== "boolean") existing.allowOfficeTools = true;
    }
  }
  if (!cfg.adminToken) {
    cfg.adminToken = readAdminTokenFromLegacy() || crypto.randomBytes(32).toString("hex");
  }
  persist(configPath, cfg);
  return { cfg, configPath };
}

function persist(configPath, cfg) {
  try {
    const tmp = `${configPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, configPath);
  } catch {
    // best effort
  }
}

// ── MCP JSON-RPC helpers ────────────────────────────────────────────────────
function rpcOk(id, result) {
  return { jsonrpc: "2.0", id: id ?? null, result };
}

function rpcErr(id, code, message, data) {
  const error = { code, message };
  if (data !== undefined) error.data = data;
  return { jsonrpc: "2.0", id: id ?? null, error };
}

function toToolResult(text, { isError = false } = {}) {
  return {
    content: [{ type: "text", text: String(text ?? "") }],
    isError,
  };
}

function normalizeToolResult(res) {
  if (res && typeof res === "object" && Array.isArray(res.content)) return res;
  if (res && typeof res === "object" && "isError" in res && "content" in res) return res;
  if (typeof res === "string") return toToolResult(res);
  try {
    return toToolResult(JSON.stringify(res));
  } catch {
    return toToolResult(String(res));
  }
}

function readBody(req, limit = MAX_BODY) {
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

function sendJson(res, status, body, headers = {}) {
  if (res.writableEnded) return;
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": String(Buffer.byteLength(payload)),
    ...headers,
  });
  res.end(payload);
}

function wantsJson(req) {
  const accept = String(req.headers?.accept || "");
  return accept.includes("application/json") && !accept.includes("text/html");
}

// ── Secret Shield (lightweight clean-room redaction for office_* MCP results) ─
const PLACEHOLDER_SECRET_RE =
  /(?:YOUR_[A-Z0-9_]+|REPLACE_WITH_[A-Z0-9_]*|REPLACE_ME|EXAMPLE|REDACTED|PLACEHOLDER|CHANGEME)/i;

const CODE_REF_VALUE_RE =
  /^(?:true|false|null|undefined|none|nil|\$[A-Za-z0-9_{}]+|\{\{[^}]+\}\}|<[^<>]+>|(?:process\.env|import\.meta\.env|os\.environ|env|config|cfg|opts|options|params|args|req|res|ctx|this|self)\.[A-Za-z0-9_.$]+)$/i;

const PEM_PRIVATE_KEY_RE =
  /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/g;
const SK_SECRET_RE = /(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{16,}/g;
const GOOGLE_API_KEY_RE = /(?<![A-Za-z0-9_])AIza[0-9A-Za-z_-]{20,}/g;
const GITHUB_CLASSIC_TOKEN_RE = /(?<![A-Za-z0-9_])gh[pousr]_[A-Za-z0-9_]{20,}/g;
const GITHUB_PAT_RE = /(?<![A-Za-z0-9_])github_pat_[A-Za-z0-9_]{20,}/g;
const BEARER_TOKEN_RE = /\b(Bearer\s+)([A-Za-z0-9._~+\/=-]{16,})/gi;
// Authorization header with any of the common schemes. Tokens of 8+ opaque
// chars are masked; placeholders (YOUR_TOKEN, process.env.X, <token>, ...) are
// protected by isPlaceholderSecret() and left untouched.
const AUTH_SCHEME_TOKEN_RE =
  /\b(Authorization\s*:\s*(?:Bearer|Token|Basic|ApiKey)\s+)([A-Za-z0-9._~+\/=-]{8,})/gi;
// Header-style API keys (X-API-Key, X-Auth-Token, Api-Key, X-Api-Key, ...).
const API_KEY_HEADER_RE =
  /\b((?:X-)?(?:API[-_]?Key|Auth[-_]?Token|Access[-_]?Token)\s*:\s*)([^\s"',;)}\]]{8,})/gi;
const ENV_ASSIGN_QUOTED_RE =
  /(?<![A-Za-z0-9_])((?:[A-Z][A-Z0-9_]*_)?(?:AUTH_TOKEN|API_KEY|SECRET_KEY|ACCESS_TOKEN|PASSWORD))(\s*=\s*)(\\"|["'])([^"'\r\n]+?)\3/g;
const ENV_ASSIGN_UNQUOTED_RE =
  /(?<![A-Za-z0-9_])((?:[A-Z][A-Z0-9_]*_)?(?:AUTH_TOKEN|API_KEY|SECRET_KEY|ACCESS_TOKEN|PASSWORD))(\s*=\s*)([^\s"'\\`,;)}\]]+)/g;

function isPlaceholderSecret(val) {
  const s = String(val || "").trim();
  if (!s) return true;
  if (PLACEHOLDER_SECRET_RE.test(s)) return true;
  if (CODE_REF_VALUE_RE.test(s)) return true;
  return false;
}

export function redactGatewaySecrets(text) {
  if (typeof text !== "string" || !text) return text;
  let out = text;
  out = out.replace(PEM_PRIVATE_KEY_RE, "[REDACTED:PEM_PRIVATE_KEY]");
  out = out.replace(SK_SECRET_RE, (m) => (isPlaceholderSecret(m) ? m : "[REDACTED:SK_KEY]"));
  out = out.replace(GOOGLE_API_KEY_RE, (m) => (isPlaceholderSecret(m) ? m : "[REDACTED:GOOGLE_API_KEY]"));
  out = out.replace(GITHUB_CLASSIC_TOKEN_RE, (m) => (isPlaceholderSecret(m) ? m : "[REDACTED:GITHUB_TOKEN]"));
  out = out.replace(GITHUB_PAT_RE, (m) => (isPlaceholderSecret(m) ? m : "[REDACTED:GITHUB_TOKEN]"));
  out = out.replace(BEARER_TOKEN_RE, (m, prefix, token) =>
    isPlaceholderSecret(token) ? m : `${prefix}[REDACTED:BEARER_TOKEN]`,
  );
  out = out.replace(AUTH_SCHEME_TOKEN_RE, (m, prefix, token) =>
    isPlaceholderSecret(token) ? m : `${prefix}[REDACTED:BEARER_TOKEN]`,
  );
  out = out.replace(API_KEY_HEADER_RE, (m, prefix, token) =>
    isPlaceholderSecret(token) ? m : `${prefix}[REDACTED:API_KEY]`,
  );
  out = out.replace(ENV_ASSIGN_QUOTED_RE, (m, key, eq, quote, val) => {
    if (val.length < 4 || isPlaceholderSecret(val)) return m;
    return `${key}${eq}${quote}[REDACTED]${quote}`;
  });
  out = out.replace(ENV_ASSIGN_UNQUOTED_RE, (m, key, eq, val) => {
    if (val.length < 4 || isPlaceholderSecret(val)) return m;
    return `${key}${eq}[REDACTED]`;
  });
  return out;
}

function redactValueDeep(value, seen = new WeakSet()) {
  if (typeof value === "string") return redactGatewaySecrets(value);
  if (!value || typeof value !== "object") return value;
  if (seen.has(value)) return value;
  seen.add(value);
  if (Array.isArray(value)) {
    return value.map((item) => redactValueDeep(item, seen));
  }
  const isImageObj = value.type === "image" && typeof value.data === "string";
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (isImageObj && k === "data") {
      out[k] = v;
    } else {
      out[k] = redactValueDeep(v, seen);
    }
  }
  return out;
}

export function redactMcpToolResult(result) {
  if (!result || typeof result !== "object") return result;
  const out = { ...result };
  if (Array.isArray(result.content)) {
    out.content = result.content.map((item) => {
      if (!item || typeof item !== "object") return item;
      if (item.type === "image") {
        // Preserve base64 image data untouched.
        return { ...item };
      }
      if (item.type === "text" && typeof item.text === "string") {
        return { ...item, text: redactGatewaySecrets(item.text) };
      }
      if (item.type === "resource" && item.resource && typeof item.resource === "object") {
        const resObj = { ...item.resource };
        if (typeof resObj.text === "string") {
          resObj.text = redactGatewaySecrets(resObj.text);
        }
        return { ...item, resource: resObj };
      }
      if (typeof item.text === "string") {
        return { ...item, text: redactGatewaySecrets(item.text) };
      }
      return item;
    });
  }
  if (result.structuredContent !== undefined) {
    out.structuredContent = redactValueDeep(result.structuredContent);
  }
  return out;
}

function sanitizeErrorMessage(msg) {
  // Never echo secrets in error text.
  return redactGatewaySecrets(String(msg || "error")).slice(0, 500);
}

export function createRemoteGateway({
  port = DEFAULT_PORT(),
  host = "127.0.0.1",
  hubPort = DEFAULT_HUB_PORT(),
  dataDir = DEFAULT_DATA_DIR(),
  officeTools = [],
  officeToolHandler = null,
  toolEngine = null,
  logger: rawLogger = null,
} = {}) {
  const listenPort = Number(port);
  const upstreamHubPort = Number(hubPort);
  const gatewayDataDir = path.resolve(dataDir);

  const logger = {
    info: (msg, extra) => {
      try {
        rawLogger?.info?.(msg, extra);
      } catch {}
    },
    warn: (msg, extra) => {
      try {
        rawLogger?.warn?.(msg, extra);
      } catch {}
    },
    error: (msg, extra) => {
      try {
        rawLogger?.error?.(msg, extra);
      } catch {}
    },
  };

  const { cfg, configPath } = ensureConfig(gatewayDataDir);
  let config = cfg;

  function getClient(clientId) {
    return config.clients?.[clientId] || null;
  }

  function audit(event, detail = {}) {
    try {
      logger.info(`[audit] ${event}`, detail);
    } catch {
      // ignore
    }
  }

  const oauth = createOAuth2Gate({
    dataDir: gatewayDataDir,
    issuer: undefined,
    extraRedirectHosts: [],
    onAudit: (event, detail) => audit(`oauth.${event}`, detail),
  });

  // ── Auth helpers ────────────────────────────────────────────────────────
  function checkBearerAuth(req) {
    const h = String(req.headers?.authorization || "");
    if (!h.startsWith("Bearer ")) return null;
    const token = h.slice(7).trim();
    if (!token) return null;

    // 1) OAuth access token.
    const access = oauth.validateAccessToken(token);
    if (access) {
      const oauthClient = oauth.findClientById(access.clientId);
      const clientName = String(oauthClient?.clientName || "").trim().toLowerCase();
      const matched = clientName ? getClient(clientName) : null;
      if (matched) {
        return { clientId: matched.id, clientProfile: { ...matched }, via: "oauth", scope: access.scope };
      }
      // Dynamically registered OAuth client without a gateway profile: match
      // by the registered client_id name if it maps to a known profile id,
      // otherwise fall back to the full-access default profile.
      const fallbackId = "oauth";
      const fallback = getClient(fallbackId) || {
        id: fallbackId,
        label: oauthClient?.clientName || "OAuth Client",
        allowedRoots: [],
        enabledToolGroups: ["*"],
        allowOfficeTools: true,
      };
      return {
        clientId: fallback.id,
        clientProfile: { ...fallback },
        via: "oauth",
        scope: access.scope,
        oauthClientId: access.clientId,
      };
    }

    // 2) Per-client bearerToken.
    for (const client of Object.values(config.clients || {})) {
      if (client.bearerToken && safeEqualStr(token, client.bearerToken)) {
        return { clientId: client.id, clientProfile: { ...client }, via: "client_bearer" };
      }
    }

    // 3) Admin token.
    if (config.adminToken && safeEqualStr(token, config.adminToken)) {
      return {
        clientId: "admin",
        clientProfile: {
          id: "admin",
          label: "Gateway Admin",
          allowedRoots: [],
          enabledToolGroups: ["*"],
          allowOfficeTools: true,
        },
        via: "admin",
      };
    }
    return null;
  }

  function checkSecretPath(clientId, secret) {
    const client = getClient(clientId);
    if (!client) return null;
    if (!safeEqualStr(secret, client.secret)) return null;
    return { clientId: client.id, clientProfile: { ...client }, via: "secret_path" };
  }

  function bearerChallenge(req, res) {
    const base = oauth.resolveIssuer(req);
    res.writeHead(401, {
      "Content-Type": "application/json; charset=utf-8",
      "WWW-Authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource"`,
      "Cache-Control": "no-store",
    });
    res.end(JSON.stringify({ error: "unauthorized", error_description: "Bearer authentication required" }));
  }

  // ── MCP handling ────────────────────────────────────────────────────────
  function officeToolByName(name) {
    if (!Array.isArray(officeTools)) return null;
    return officeTools.find((t) => t?.name === name) || null;
  }

  async function buildToolList(auth) {
    const profile = auth.clientProfile || {};
    const tools = [];
    const allowOffice = profile.allowOfficeTools !== false;

    if (allowOffice && Array.isArray(officeTools)) {
      for (const t of officeTools) {
        if (t && typeof t === "object" && typeof t.name === "string") tools.push(t);
      }
    }

    if (toolEngine && typeof toolEngine.listTools === "function") {
      try {
        const engineTools = await toolEngine.listTools();
        const filtered = filterToolsForClient(engineTools, profile.enabledToolGroups);
        tools.push(...filtered);
      } catch (err) {
        audit("engine_list_error", { clientId: auth.clientId, message: sanitizeErrorMessage(err?.message) });
      }
    }
    return tools;
  }

  async function handleToolCall(id, name, args, auth, traceId, hopCount) {
    const profile = auth.clientProfile || {};
    const allowedRoots = Array.isArray(profile.allowedRoots) ? profile.allowedRoots : [];

    const officeTool = officeToolByName(name);
    if (officeTool) {
      if (profile.allowOfficeTools === false) {
        return rpcOk(id, toToolResult(`Office tool "${name}" is disabled for client ${auth.clientId}`, { isError: true }));
      }
      if (typeof officeToolHandler !== "function") {
        return rpcOk(id, toToolResult(`Office tool handler is not configured`, { isError: true }));
      }
      try {
        const result = await officeToolHandler(name, args || {}, {
          clientId: auth.clientId,
          clientProfile: profile,
          traceId,
          hopCount,
        });
        const normalized = normalizeToolResult(result);
        const shouldRedact = typeof name === "string" && name.startsWith("office_");
        return rpcOk(id, shouldRedact ? redactMcpToolResult(normalized) : normalized);
      } catch (err) {
        return rpcOk(id, toToolResult(`Office tool "${name}" failed: ${sanitizeErrorMessage(err?.message)}`, { isError: true }));
      }
    }

    if (!toolEngine || typeof toolEngine.callTool !== "function") {
      return rpcOk(id, toToolResult("No tool engine configured on this gateway", { isError: true }));
    }
    const engineStatus = typeof toolEngine.getStatus === "function" ? toolEngine.getStatus() : { running: true };
    if (engineStatus && engineStatus.running === false) {
      return rpcOk(
        id,
        toToolResult("Managed tool engine is not running; cannot execute this tool. Restart the gateway or start the tool engine.", { isError: true }),
      );
    }
    try {
      const result = await toolEngine.callTool(name, args || {}, {
        clientId: auth.clientId,
        allowedRoots,
      });
      const normalized = normalizeToolResult(result);
      const shouldRedact = typeof name === "string" && name.startsWith("office_");
      return rpcOk(id, shouldRedact ? redactMcpToolResult(normalized) : normalized);
    } catch (err) {
      const code = err?.code === "LOCK_TIMEOUT" ? "resource busy" : "tool call failed";
      return rpcOk(id, toToolResult(`${code}: ${sanitizeErrorMessage(err?.message)}`, { isError: true }));
    }
  }

  async function handleRpcMessage(msg, auth) {
    if (!msg || typeof msg !== "object") {
      return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } };
    }
    const id = msg.id ?? null;
    const method = msg.method || "";
    const params = msg.params || {};

    if (msg.id === undefined && msg.method) {
      // notification: no response
      return null;
    }

    switch (method) {
      case "initialize": {
        return rpcOk(id, {
          protocolVersion: params.protocolVersion || MCP_PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "agenthub-mesh-remote-gateway", version: GATEWAY_VERSION },
        });
      }
      case "notifications/initialized":
        return null;
      case "ping":
        return rpcOk(id, {});
      case "tools/list": {
        const tools = await buildToolList(auth);
        return rpcOk(id, { tools });
      }
      case "tools/call": {
        const name = params.name || "";
        const args = params.arguments && typeof params.arguments === "object" ? { ...params.arguments } : {};
        // Trace propagation / injection from params._meta or params.
        const traceId =
          (params._meta && typeof params._meta === "object" && params._meta.traceId) ||
          params.traceId ||
          args._traceId ||
          msg._meta?.traceId ||
          crypto.randomUUID();
        let hopCount = params._meta?.hopCount ?? params.hopCount ?? args._hopCount ?? 0;
        hopCount = Number.isFinite(Number(hopCount)) ? Number(hopCount) + 1 : 1;
        return await handleToolCall(id, name, args, auth, traceId, hopCount);
      }
      default:
        return rpcErr(id, -32601, `Method not found: ${method}`);
    }
  }

  async function parseRpcBody(req) {
    const raw = await readBody(req);
    if (!raw.trim()) return [];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed;
    return [parsed];
  }

  function corsHeaders(req) {
    const origin = req.headers?.origin;
    const headers = {
      "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
      "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version",
      "Access-Control-Expose-Headers": "Mcp-Session-Id",
      "Access-Control-Max-Age": "600",
    };
    if (origin) {
      headers["Access-Control-Allow-Origin"] = origin;
      headers["Vary"] = "Origin";
    }
    return headers;
  }

  function mcpJsonResponse(req, res, status, body, extraHeaders = {}) {
    sendJson(res, status, body, { ...corsHeaders(req), ...extraHeaders });
  }

  async function handleMcp(req, res, auth, getAuth) {
    const method = String(req.method || "GET").toUpperCase();

    if (method === "OPTIONS") {
      res.writeHead(204, corsHeaders(req));
      res.end();
      return;
    }

    // Auth check (SecretPath already authenticated before calling; Bearer handled here).
    if (!auth) {
      auth = await getAuth(req);
    }
    if (!auth) {
      bearerChallenge(req, res);
      return;
    }

    const sessionId =
      String(req.headers?.["mcp-session-id"] || "").trim() ||
      `agenthub-${crypto.createHash("sha256").update(String(auth.clientId || "default")).digest("hex").slice(0, 16)}`;

    if (method === "DELETE") {
      res.writeHead(200, { ...corsHeaders(req), "Mcp-Session-Id": sessionId, "Cache-Control": "no-store" });
      res.end();
      return;
    }

    if (method === "GET") {
      // Streamable HTTP: no server-initiated SSE stream; return simple method info.
      mcpJsonResponse(req, res, 405, {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32000, message: "GET not supported; use POST for JSON-RPC" },
      }, { "Mcp-Session-Id": sessionId });
      return;
    }

    if (method !== "POST") {
      res.writeHead(405, { Allow: "GET, POST, DELETE", ...corsHeaders(req) });
      res.end();
      return;
    }

    let messages;
    try {
      messages = await parseRpcBody(req);
    } catch (err) {
      mcpJsonResponse(req, res, err?.statusCode || 400, rpcErr(null, -32700, "Parse error"));
      return;
    }

    if (messages.length === 0) {
      mcpJsonResponse(req, res, 400, rpcErr(null, -32600, "Empty body"));
      return;
    }

    const responses = [];
    for (const msg of messages) {
      try {
        const out = await handleRpcMessage(msg, auth);
        if (out !== null) responses.push(out);
      } catch (err) {
        if (msg && msg.id !== undefined) {
          responses.push(rpcErr(msg.id, -32603, sanitizeErrorMessage(err?.message)));
        }
      }
    }

    if (responses.length === 0) {
      res.writeHead(202, { ...corsHeaders(req), "Mcp-Session-Id": sessionId, "Cache-Control": "no-store" });
      res.end();
      return;
    }

    const body = responses.length === 1 ? responses[0] : responses;
    mcpJsonResponse(req, res, 200, body, { "Mcp-Session-Id": sessionId });
  }

  // ── Web UI auth + reverse proxy to Hub ──────────────────────────────────
  const adminBuf = Buffer.from(config.adminToken || "");
  const sessionValue = crypto.createHmac("sha256", adminBuf).update("office-web-session-v1").digest("hex");
  const sessionBuf = Buffer.from(sessionValue);

  function hasValidSessionCookie(req) {
    const cookies = parseCookies(req.headers?.cookie);
    return timingSafeEqualsBuf(cookies[COOKIE_NAME] || "", sessionBuf);
  }

  function hasValidAdminBearer(req) {
    const h = String(req.headers?.authorization || "");
    if (!h.startsWith("Bearer ")) return false;
    const token = h.slice(7).trim();
    return (config.adminToken && safeEqualStr(token, config.adminToken)) || Boolean(checkBearerAuth(req));
  }

  function buildSessionCookie(value, maxAge) {
    // SameSite=None; Secure and NO Partitioned attribute: login performed in a
    // top-level tab must be visible when the same origin is embedded by Muse.
    return `${COOKIE_NAME}=${value}; Path=/; HttpOnly; Secure; SameSite=None; Max-Age=${maxAge}`;
  }

  function renderLoginPage(errorMessage = "") {
    const errHtml = errorMessage
      ? `<p class="err" role="alert">${String(errorMessage).replace(/[<>&"]/g, "")}</p>`
      : "";
    return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>上帝的牛马办公室 · 登录</title>
  <style>
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f5f7fb; font-family: -apple-system, "Segoe UI", "PingFang SC", sans-serif; color: #1a202c; }
    .card { width: 100%; max-width: 380px; padding: 28px 24px; border-radius: 16px; background: #fff; border: 1px solid #e2e8f0; box-shadow: 0 10px 30px rgba(0,0,0,.08); }
    h1 { margin: 0 0 6px; font-size: 20px; }
    p.sub { margin: 0 0 18px; font-size: 13px; opacity: .75; }
    input { width: 100%; box-sizing: border-box; padding: 10px 12px; border-radius: 10px; border: 1px solid #cbd5e1; font-size: 14px; }
    button { margin-top: 14px; width: 100%; padding: 10px 14px; border: 0; border-radius: 10px; background: #4f46e5; color: #fff; font-weight: 600; cursor: pointer; }
    .err { margin: 0 0 14px; padding: 8px 10px; border-radius: 8px; background: rgba(220,38,38,.12); color: #dc2626; font-size: 13px; }
  </style>
</head>
<body>
  <form class="card" method="POST" action="/_office_auth/login">
    <h1>上帝的牛马办公室</h1>
    <p class="sub">请输入办公室访问口令以进入 Web 界面</p>
    ${errHtml}
    <label for="token" style="display:block;font-size:13px;font-weight:600;margin-bottom:6px;">访问口令</label>
    <input id="token" name="token" type="password" autocomplete="current-password" required autofocus placeholder="粘贴访问口令" />
    <button type="submit">登录进入办公室</button>
  </form>
</body>
</html>`;
  }

  function sendLoginPage(res, status = 200, errorMessage = "") {
    const payload = Buffer.from(renderLoginPage(errorMessage), "utf8");
    res.writeHead(status, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Length": String(payload.length),
    });
    res.end(payload);
  }

  async function handleOfficeAuth(req, res, url) {
    const pathname = url.pathname;
    if (pathname === "/_office_auth/login") {
      if (req.method === "GET") {
        if (hasValidSessionCookie(req) || hasValidAdminBearer(req)) {
          res.writeHead(303, { Location: "/", "Cache-Control": "no-store" }).end();
          return true;
        }
        sendLoginPage(res, 200);
        return true;
      }
      if (req.method === "POST") {
        let raw = "";
        try {
          raw = await readBody(req, MAX_LOGIN_BODY);
        } catch {
          res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" }).end("bad request");
          return true;
        }
        const ct = String(req.headers["content-type"] || "").toLowerCase();
        let supplied = "";
        if (ct.includes("application/json")) {
          try {
            const parsed = JSON.parse(raw || "{}");
            supplied = typeof parsed?.token === "string" ? parsed.token.trim() : "";
          } catch {
            supplied = "";
          }
        } else {
          supplied = String(new URLSearchParams(raw).get("token") || "").trim();
        }
        if (!safeEqualStr(supplied, config.adminToken || "")) {
          if (wantsJson(req)) {
            sendJson(res, 401, { ok: false, error: "invalid token" });
          } else {
            sendLoginPage(res, 401, "访问口令不正确，请重试");
          }
          return true;
        }
        const cookie = buildSessionCookie(sessionValue, SESSION_MAX_AGE);
        if (wantsJson(req)) {
          sendJson(res, 200, { ok: true }, { "Set-Cookie": cookie });
        } else {
          res.writeHead(303, { Location: "/", "Cache-Control": "no-store", "Set-Cookie": cookie }).end();
        }
        return true;
      }
      res.writeHead(405).end("method not allowed");
      return true;
    }

    if (pathname === "/_office_auth/logout" && req.method === "POST") {
      const clearCookie = buildSessionCookie("", 0);
      if (wantsJson(req)) {
        sendJson(res, 200, { ok: true }, { "Set-Cookie": clearCookie });
      } else {
        res.writeHead(303, { Location: "/_office_auth/login", "Cache-Control": "no-store", "Set-Cookie": clearCookie }).end();
      }
      return true;
    }
    return false;
  }

  const FORWARD_REQ_HEADERS = [
    "cookie", "content-type", "content-length", "accept", "accept-encoding", "accept-language",
    "if-none-match", "if-modified-since", "range", "last-event-id", "cache-control",
  ];

  function proxyToHub(req, res, targetPath, { isSse = false } = {}) {
    const fwdHeaders = { host: `127.0.0.1:${upstreamHubPort}` };
    for (const name of FORWARD_REQ_HEADERS) {
      if (req.headers[name] !== undefined) fwdHeaders[name] = req.headers[name];
    }
    const up = http.request(
      {
        host: "127.0.0.1",
        port: upstreamHubPort,
        path: targetPath,
        method: req.method,
        agent: false,
        headers: fwdHeaders,
      },
      (r) => {
        const outHeaders = { ...r.headers };
        delete outHeaders["x-frame-options"];
        delete outHeaders["content-security-policy"];
        res.writeHead(r.statusCode || 502, outHeaders);
        if (isSse) {
          req.socket?.setTimeout?.(0);
          res.flushHeaders?.();
        }
        r.pipe(res);
      },
    );
    up.on("error", (e) => {
      logger.warn(`[gateway] hub offline ${req.method} ${targetPath.split("?")[0]} ${e.code || e.message}`);
      if (!res.headersSent) {
        res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
      }
      if (!res.writableEnded) res.end("hub offline");
    });
    res.on("close", () => {
      if (!res.writableEnded) up.destroy();
    });
    req.pipe(up);
  }

  // ── Main request handler ────────────────────────────────────────────────
  function maskLogPath(pathname) {
    return String(pathname || "/").replace(/^(\/mcp\/c\/[^/]+\/)[^/]+/, "$1<REDACTED>");
  }

  async function handleRequest(req, res) {
    const url = new URL(req.url || "/", `http://${host}:${listenPort}`);
    const pathname = url.pathname;
    if (pathname.startsWith("/mcp") || pathname.startsWith("/oauth") || pathname.startsWith("/.well-known")) {
      const masked = maskLogPath(pathname);
      res.on("finish", () => {
        logger.info?.(`[gateway] ${req.method} ${masked} -> ${res.statusCode}`);
      });
    }

    // 0) OAuth discovery + auth routes.
    if (pathname.startsWith("/.well-known/") || pathname.startsWith("/oauth/")) {
      const handled = await oauth.handleRequest(req, res, url);
      if (handled) return;
    }

    // 1) MCP SecretPath: /mcp/c/:clientId/:secret
    const secretMatch = pathname.match(/^\/mcp\/c\/([^/]+)\/([^/]+)\/?$/);
    if (secretMatch) {
      let clientId;
      let secret;
      try {
        clientId = decodeURIComponent(secretMatch[1]);
        secret = decodeURIComponent(secretMatch[2]);
      } catch {
        clientId = secretMatch[1];
        secret = secretMatch[2];
      }
      const auth = checkSecretPath(clientId, secret);
      if (!auth) {
        audit("secret_path_denied", { clientId, method: req.method });
        bearerChallenge(req, res);
        return;
      }
      await handleMcp(req, res, auth, async () => null);
      return;
    }

    // 2) MCP Bearer endpoint: /mcp
    if (pathname === "/mcp" || pathname === "/mcp/") {
      await handleMcp(req, res, null, async (r) => checkBearerAuth(r));
      return;
    }

    // 3) Web UI auth routes.
    if (pathname === "/_office_auth/login" || pathname === "/_office_auth/logout") {
      const handled = await handleOfficeAuth(req, res, url);
      if (handled) return;
    }

    // 4) Web UI / assets / API / SSE proxy to the local Hub.
    const allowedProxy =
      pathname === "/" ||
      pathname === "/index.html" ||
      pathname.startsWith("/assets/") ||
      pathname.startsWith("/api/");
    if (!allowedProxy) {
      sendJson(res, 404, { ok: false, error: "not found" });
      return;
    }

    if (!hasValidSessionCookie(req) && !hasValidAdminBearer(req)) {
      if (pathname.startsWith("/api/")) {
        sendJson(res, 401, { ok: false, error: "unauthorized" });
        return;
      }
      sendLoginPage(res, 200);
      return;
    }

    proxyToHub(req, res, `${pathname}${url.search}`, { isSse: pathname === "/api/events" });
  }

  // ── Public API ──────────────────────────────────────────────────────────
  let server = null;
  let running = false;

  function start() {
    if (running && server) return Promise.resolve(getStatus());
    return new Promise((resolve, reject) => {
      server = http.createServer((req, res) => {
        handleRequest(req, res).catch((err) => {
          logger.error("[gateway] request error", { message: err?.message });
          if (!res.headersSent) {
            res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
          }
          if (!res.writableEnded) res.end(JSON.stringify({ error: "internal_error" }));
        });
      });
      server.requestTimeout = 0;
      server.headersTimeout = 60_000;
      server.on("error", (err) => {
        running = false;
        reject(err);
      });
      server.listen(listenPort, host, () => {
        running = true;
        logger.info(`[gateway] listening on http://${host}:${listenPort} -> hub ${upstreamHubPort}`);
        resolve(getStatus());
      });
    });
  }

  function stop() {
    return new Promise((resolve) => {
      if (!server) {
        running = false;
        resolve({ stopped: true });
        return;
      }
      const s = server;
      server = null;
      running = false;
      s.close(() => resolve({ stopped: true }));
      s.closeAllConnections?.();
    });
  }

  function getStatus() {
    return {
      running,
      host,
      port: listenPort,
      hubPort: upstreamHubPort,
      dataDir: gatewayDataDir,
      configPath,
      mcpEndpoint: `http://${host}:${listenPort}/mcp`,
      mcpPathTemplate: `/mcp/c/:clientId/:secret`,
      oauth: oauth.getStatus(),
      clients: Object.values(config.clients || {}).map((c) => ({
        id: c.id,
        label: c.label,
        secretMasked: mask(c.secret),
        secretLength: c.secret?.length || 0,
        bearerTokenMasked: mask(c.bearerToken),
        bearerTokenLength: c.bearerToken?.length || 0,
        allowedRoots: c.allowedRoots || [],
        enabledToolGroups: c.enabledToolGroups || ["*"],
        allowOfficeTools: c.allowOfficeTools !== false,
      })),
      adminTokenMasked: mask(config.adminToken),
      adminTokenLength: config.adminToken?.length || 0,
      officeToolsCount: Array.isArray(officeTools) ? officeTools.length : 0,
      toolEngine: toolEngine && typeof toolEngine.getStatus === "function" ? toolEngine.getStatus() : null,
    };
  }

  function issueOAuthPin() {
    return oauth.issuePin();
  }

  function updateConfig(patch = {}) {
    if (!patch || typeof patch !== "object") return { ok: false, error: "invalid patch" };
    const clientsPatch = patch.clients || {};
    const updated = [];
    for (const [clientId, updates] of Object.entries(clientsPatch)) {
      const client = getClient(clientId);
      if (!client) continue;
      if (updates && typeof updates === "object") {
        if (Array.isArray(updates.enabledToolGroups)) {
          client.enabledToolGroups = updates.enabledToolGroups.map(String);
        }
        if (Array.isArray(updates.allowedRoots)) {
          client.allowedRoots = updates.allowedRoots.map(String);
        }
        if (typeof updates.allowOfficeTools === "boolean") {
          client.allowOfficeTools = updates.allowOfficeTools;
        }
        updated.push(clientId);
      }
    }
    if (updated.length > 0) {
      persist(configPath, config);
      audit("config_updated", { clients: updated });
    }
    return { ok: true, updated, status: getStatus() };
  }

  return {
    start,
    stop,
    getStatus,
    issueOAuthPin,
    updateConfig,
    // diagnostics
    _oauth: oauth,
    _config: () => config,
    _handleRequest: handleRequest,
    _getServer: () => server,
  };
}

export default createRemoteGateway;
