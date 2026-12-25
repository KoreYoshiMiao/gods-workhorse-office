/**
 * Small HTTP toolkit: route matching, JSON helpers, and safe static serving.
 * Built only on Node 20+ core modules.
 */

import fs from "node:fs";
import path from "node:path";

export class HttpError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.name = "HttpError";
    this.statusCode = statusCode;
  }
}

function normalizePathname(pathname) {
  if (!pathname) return "/";
  if (pathname.length > 1 && pathname.endsWith("/")) return pathname.slice(0, -1);
  return pathname;
}

export class Router {
  constructor() {
    this.routes = [];
  }

  add(method, pattern, handler) {
    const parts = normalizePathname(pattern).split("/").filter(Boolean);
    this.routes.push({ method: method.toUpperCase(), parts, handler, pattern });
    return this;
  }

  get(pattern, handler) {
    return this.add("GET", pattern, handler);
  }

  post(pattern, handler) {
    return this.add("POST", pattern, handler);
  }

  patch(pattern, handler) {
    return this.add("PATCH", pattern, handler);
  }

  delete(pattern, handler) {
    return this.add("DELETE", pattern, handler);
  }

  match(method, pathname) {
    const target = normalizePathname(pathname).split("/").filter(Boolean);
    let pathMatched = false;
    for (const route of this.routes) {
      if (route.parts.length !== target.length) continue;
      const params = {};
      let matched = true;
      for (let i = 0; i < route.parts.length; i++) {
        const expected = route.parts[i];
        const actual = target[i];
        if (expected.startsWith(":")) {
          try {
            params[expected.slice(1)] = decodeURIComponent(actual);
          } catch {
            matched = false;
            break;
          }
        } else if (expected !== actual) {
          matched = false;
          break;
        }
      }
      if (!matched) continue;
      pathMatched = true;
      if (route.method === method.toUpperCase()) {
        return { handler: route.handler, params };
      }
    }
    return pathMatched ? { methodNotAllowed: true } : null;
  }
}

export function sendJson(res, statusCode, payload, extraHeaders = {}) {
  if (res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...extraHeaders,
  });
  res.end(body);
}

export function sendText(res, statusCode, text, extraHeaders = {}) {
  if (res.writableEnded) return;
  res.writeHead(statusCode, {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...extraHeaders,
  });
  res.end(text);
}

export function sendError(res, statusCode, message) {
  sendJson(res, statusCode, { ok: false, error: message });
}

export function readJsonBody(req, limitBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;

    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > limitBytes) {
        reject(new HttpError(413, "请求体过大"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          reject(new HttpError(400, "请求体必须是 JSON 对象"));
          return;
        }
        resolve(parsed);
      } catch {
        reject(new HttpError(400, "JSON 解析失败"));
      }
    });

    req.on("error", reject);
  });
}

const MIME_TYPES = new Map([
  [".html", "text/html; charset=utf-8"],
  [".htm", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".svg", "image/svg+xml"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
  [".gif", "image/gif"],
  [".mp4", "video/mp4"],
  [".ico", "image/x-icon"],
  [".woff", "font/woff"],
  [".woff2", "font/woff2"],
  [".ttf", "font/ttf"],
  [".otf", "font/otf"],
  [".txt", "text/plain; charset=utf-8"],
  [".map", "application/json; charset=utf-8"],
]);

export function mimeTypeFor(filePath) {
  return MIME_TYPES.get(path.extname(filePath).toLowerCase()) || "application/octet-stream";
}

export function resolveInside(root, requestPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(requestPath);
  } catch {
    return null;
  }
  if (decoded.includes("\0")) return null;
  const rootAbs = path.resolve(root);
  const target = path.resolve(rootAbs, decoded.replace(/^[/\\]+/, ""));
  if (target !== rootAbs && !target.startsWith(rootAbs + path.sep)) return null;
  return target;
}

export function realPathInside(filePath, roots) {
  let real;
  try {
    real = fs.realpathSync(filePath);
  } catch {
    return false;
  }
  for (const root of roots) {
    let rootReal;
    try {
      rootReal = fs.realpathSync(root);
    } catch {
      continue;
    }
    if (real === rootReal || real.startsWith(rootReal + path.sep)) return true;
  }
  return false;
}

export function serveFile(req, res, filePath, extraHeaders = {}) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    sendError(res, 404, "文件不存在");
    return;
  }
  if (!stat.isFile()) {
    sendError(res, 404, "文件不存在");
    return;
  }

  const headers = {
    "Content-Type": mimeTypeFor(filePath),
    "Content-Length": String(stat.size),
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": /\.(?:html|js|mjs|css)$/i.test(filePath) ? "no-cache" : "public, max-age=120",
    ...extraHeaders,
  };

  if (req.method === "HEAD") {
    res.writeHead(200, headers);
    res.end();
    return;
  }

  res.writeHead(200, headers);
  const stream = fs.createReadStream(filePath);
  stream.on("error", () => {
    if (!res.writableEnded) res.end();
  });
  stream.pipe(res);
}

export function serveStatic(req, res, { root, urlPath, index = "index.html" }) {
  const target = resolveInside(root, urlPath);
  if (!target) {
    sendError(res, 400, "非法路径");
    return;
  }

  let stat = null;
  try {
    stat = fs.statSync(target);
  } catch {
    stat = null;
  }

  if (stat?.isFile() && realPathInside(target, [root])) {
    serveFile(req, res, target);
    return;
  }

  if (stat?.isDirectory()) {
    const indexPath = path.join(target, index);
    if (fs.existsSync(indexPath) && realPathInside(indexPath, [root])) {
      serveFile(req, res, indexPath);
      return;
    }
  }

  // SPA fallback for extensionless routes, but never for real missing files.
  if (!path.extname(target) && fs.existsSync(path.join(root, index))) {
    serveFile(req, res, path.join(root, index));
    return;
  }

  sendError(res, 404, "页面不存在");
}
