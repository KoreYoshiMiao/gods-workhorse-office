/**
 * Safe, dependency-free Happy quick-config reader/writer.
 *
 * The UI only needs a tiny editable subset of happy.toml and mcp.toml, so this
 * module intentionally avoids a full TOML parser. It never returns env tables,
 * bearer tokens, inline headers, or any other secret-bearing value.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const HAPPY_KEYS = ["provider", "model", "effort", "permission_mode"];
const SETTINGS_KEYS = ["completion_chime", "show_usage"];

function configError(message) {
  const err = new Error(message);
  err.statusCode = 400;
  return err;
}

function unquoteKey(raw) {
  const text = String(raw || "").trim();
  if (
    (text.startsWith('"') && text.endsWith('"')) ||
    (text.startsWith("'") && text.endsWith("'"))
  ) {
    return text.slice(1, -1);
  }
  return text;
}

function stripTomlComment(line) {
  let quote = null;
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (quote === '"' && ch === "\\" && !escaped) {
        escaped = true;
        continue;
      }
      if (ch === quote && !escaped) quote = null;
      escaped = false;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "#") return line.slice(0, i);
  }
  return line;
}

function findTopLevelEquals(line) {
  let quote = null;
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (quote === '"' && ch === "\\" && !escaped) {
        escaped = true;
        continue;
      }
      if (ch === quote && !escaped) quote = null;
      escaped = false;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "=") return i;
  }
  return -1;
}

function bracketBalance(text) {
  let depth = 0;
  let quote = null;
  let escaped = false;
  for (const ch of text) {
    if (quote) {
      if (quote === '"' && ch === "\\" && !escaped) {
        escaped = true;
        continue;
      }
      if (ch === quote && !escaped) quote = null;
      escaped = false;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "[") depth += 1;
    if (ch === "]") depth -= 1;
  }
  return depth;
}

function splitTopLevel(raw, delimiter) {
  const parts = [];
  let current = "";
  let quote = null;
  let escaped = false;
  let depth = 0;
  for (const ch of raw) {
    if (quote) {
      current += ch;
      if (quote === '"' && ch === "\\" && !escaped) {
        escaped = true;
        continue;
      }
      if (ch === quote && !escaped) quote = null;
      escaped = false;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "[" || ch === "{") depth += 1;
    if (ch === "]" || ch === "}") depth -= 1;
    if (ch === delimiter && depth === 0) {
      parts.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  parts.push(current);
  return parts;
}

function parseTomlString(raw) {
  const text = raw.trim();
  if (text.startsWith('"')) {
    const end = text.lastIndexOf('"');
    if (end > 0) {
      const body = text.slice(0, end + 1);
      try {
        return JSON.parse(body);
      } catch {
        return body.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
      }
    }
  }
  if (text.startsWith("'")) {
    const end = text.lastIndexOf("'");
    if (end > 0) return text.slice(1, end);
  }
  return text;
}

export function parseTomlValue(raw) {
  const text = String(raw || "").trim();
  if (!text) return "";
  if (text.startsWith("[")) {
    const inner = text.slice(1, text.lastIndexOf("]"));
    return splitTopLevel(inner, ",")
      .map((part) => part.trim())
      .filter(Boolean)
      .map(parseTomlValue);
  }
  if (text.startsWith("{")) return null;
  if (text === "true") return true;
  if (text === "false") return false;
  if (text.startsWith('"') || text.startsWith("'")) return parseTomlString(text);
  if (/^[+-]?\d+(?:\.\d+)?$/.test(text)) return Number(text);
  return text;
}

export function parseToml(text) {
  const sections = Object.create(null);
  let current = "";
  sections[current] = Object.create(null);
  let pending = null;

  const assign = (section, key, value) => {
    if (!sections[section]) sections[section] = Object.create(null);
    sections[section][key] = parseTomlValue(value);
  };

  for (const rawLine of String(text || "").split(/\r?\n/)) {
    const line = stripTomlComment(rawLine).trim();
    if (!line) continue;

    if (pending) {
      pending.value += ` ${line}`;
      if (bracketBalance(pending.value) <= 0) {
        assign(pending.section, pending.key, pending.value);
        pending = null;
      }
      continue;
    }

    const sectionMatch = /^\[\s*([^\]]+?)\s*\]$/.exec(line);
    if (sectionMatch) {
      current = sectionMatch[1].trim();
      if (!sections[current]) sections[current] = Object.create(null);
      continue;
    }

    const eq = findTopLevelEquals(line);
    if (eq === -1) continue;
    const key = unquoteKey(line.slice(0, eq));
    const value = line.slice(eq + 1).trim();
    if (!key) continue;

    if (value.startsWith("[") && bracketBalance(value) > 0) {
      pending = { section: current, key, value };
      continue;
    }
    assign(current, key, value);
  }

  if (pending) assign(pending.section, pending.key, pending.value);
  return sections;
}

function formatTomlValue(value) {
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (Array.isArray(value)) return `[${value.map(formatTomlValue).join(", ")}]`;
  return JSON.stringify(String(value));
}

function setTomlKey(text, section, key, value) {
  const lines = String(text || "").split(/\r?\n/);
  const header = `[${section}]`;
  let start = -1;

  for (let i = 0; i < lines.length; i++) {
    if (stripTomlComment(lines[i]).trim() === header) {
      start = i;
      break;
    }
  }

  if (start === -1) {
    const prefix = lines.join("\n").replace(/\s+$/, "");
    return `${prefix}\n\n${header}\n${key} = ${formatTomlValue(value)}\n`;
  }

  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^\s*\[[^\]]+\]\s*$/.test(stripTomlComment(lines[i]))) {
      end = i;
      break;
    }
  }

  const keyRe = new RegExp(
    `^(\\s*)["']?${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["']?\\s*=`
  );
  for (let i = start + 1; i < end; i++) {
    const match = keyRe.exec(lines[i]);
    if (match) {
      lines[i] = `${match[1]}${key} = ${formatTomlValue(value)}`;
      return lines.join("\n");
    }
  }

  let insertAt = end;
  while (insertAt > start + 1 && lines[insertAt - 1].trim() === "") insertAt -= 1;
  lines.splice(insertAt, 0, `${key} = ${formatTomlValue(value)}`);
  return lines.join("\n");
}

function sanitizeShownPath(value, homeDir) {
  let text = String(value || "");
  if (!text) return text;
  if (homeDir) {
    const escapedHome = homeDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    text = text.replace(new RegExp(escapedHome, "gi"), "~");
  }
  text = text.replace(/[A-Za-z]:\\Users\\[^\\]+/g, "~");
  text = text.replace(/\/(?:Users|home)\/[^\\/]+/g, "~");
  return text;
}

function happyConfigDirCandidates(homeDir) {
  const legacy = path.join(homeDir, "happy", "config");
  const dotHappy = path.join(homeDir, ".happy", "config");
  const dotHappyRoot = path.join(homeDir, ".happy");
  const macAppSupport = path.join(
    homeDir,
    "Library",
    "Application Support",
    "Happy",
    "config"
  );
  const macAppSupportRoot = path.join(homeDir, "Library", "Application Support", "Happy");
  // Keep the historical Windows path first; on macOS prefer Happy's native
  // dot-directory and fall back to Application Support. Both `<root>/config`
  // and the root itself are probed so upgrades that relocate the files still work.
  if (process.platform === "darwin") {
    return [dotHappy, dotHappyRoot, macAppSupport, macAppSupportRoot, legacy];
  }
  return [legacy, dotHappy, dotHappyRoot, macAppSupport, macAppSupportRoot];
}

function resolveHappyConfigDir(homeDir) {
  const candidates = happyConfigDirCandidates(homeDir);
  for (const dir of candidates) {
    if (
      fs.existsSync(path.join(dir, "happy.toml")) ||
      fs.existsSync(path.join(dir, "mcp.toml"))
    ) {
      return dir;
    }
  }
  return candidates[0];
}

function sanitizeUrl(raw) {
  const text = String(raw || "").trim();
  if (!text) return null;
  try {
    const url = new URL(text);
    url.username = "";
    url.password = "";
    for (const key of [...url.searchParams.keys()]) {
      if (/token|key|secret|sig|auth|password/i.test(key)) {
        url.searchParams.set(key, "<redacted>");
      }
    }
    return url.toString();
  } catch {
    return text.replace(/\/\/[^/@\s]+@/, "//");
  }
}

function readTextIfExists(filePath) {
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

export function readHappyConfig({ homeDir = os.homedir() } = {}) {
  const configDir = resolveHappyConfigDir(homeDir);
  const happyPath = path.join(configDir, "happy.toml");
  const mcpPath = path.join(configDir, "mcp.toml");
  const happyText = readTextIfExists(happyPath) ?? "";
  const mcpText = readTextIfExists(mcpPath) ?? "";
  const happy = parseToml(happyText);
  const mcp = parseToml(mcpText);
  const defaults = happy.defaults || {};
  const settings = happy.settings || {};

  const mcpServers = [];
  for (const [section, values] of Object.entries(mcp)) {
    const match = /^mcp_servers\.(.+)$/.exec(section);
    if (!match) continue;
    const name = unquoteKey(match[1]);
    if (!name) continue;
    mcpServers.push({
      name,
      enabled: values.enabled !== false,
      url: values.url ? sanitizeUrl(values.url) : null,
      command: values.command ? sanitizeShownPath(values.command, homeDir) : null,
      enabled_tools: Array.isArray(values.enabled_tools) ? values.enabled_tools : [],
    });
  }

  return {
    provider: typeof defaults.provider === "string" ? defaults.provider : null,
    model: typeof defaults.model === "string" ? defaults.model : null,
    effort: typeof defaults.effort === "string" ? defaults.effort : null,
    permission_mode:
      typeof defaults.permission_mode === "string" ? defaults.permission_mode : null,
    completion_chime:
      typeof settings.completion_chime === "boolean" ? settings.completion_chime : null,
    show_usage: typeof settings.show_usage === "boolean" ? settings.show_usage : null,
    mcpServers,
    files: {
      happyToml: sanitizeShownPath(happyPath, homeDir).replace(/\\/g, "/"),
      mcpToml: sanitizeShownPath(mcpPath, homeDir).replace(/\\/g, "/"),
      happyExists: happyText.length > 0,
      mcpExists: mcpText.length > 0,
    },
  };
}

function backupFile(filePath, stamp) {
  if (!fs.existsSync(filePath)) return null;
  const backupPath = `${filePath}.bak-${stamp}`;
  fs.copyFileSync(filePath, backupPath);
  return backupPath;
}

function writeFileAtomic(filePath, text) {
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, text, "utf8");
  try {
    fs.renameSync(tmp, filePath);
  } catch {
    fs.copyFileSync(tmp, filePath);
    fs.rmSync(tmp, { force: true });
  }
}

function validateTextValue(key, value) {
  if (typeof value !== "string" || !value.trim()) {
    throw configError(`${key} 必须是非空字符串`);
  }
  if (value.length > 200) throw configError(`${key} 不能超过 200 个字符`);
  return value.trim();
}

export function updateHappyConfig(patch = {}, { homeDir = os.homedir() } = {}) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
    throw configError("配置更新必须是 JSON 对象");
  }

  const defaultsPatch = {};
  const settingsPatch = {};
  const defaultsSource =
    patch.defaults && typeof patch.defaults === "object" ? patch.defaults : {};
  const settingsSource =
    patch.settings && typeof patch.settings === "object" ? patch.settings : {};

  for (const key of HAPPY_KEYS) {
    const value = defaultsSource[key] ?? patch[key];
    if (value !== undefined) defaultsPatch[key] = validateTextValue(key, value);
  }
  for (const key of SETTINGS_KEYS) {
    const value = settingsSource[key] ?? patch[key];
    if (value !== undefined) {
      if (typeof value !== "boolean") throw configError(`${key} 必须是布尔值`);
      settingsPatch[key] = value;
    }
  }

  const serverPatch = new Map();
  const rawServers = patch.mcpServers ?? patch.mcp_servers;
  if (rawServers !== undefined) {
    const entries = Array.isArray(rawServers)
      ? rawServers.map((item) => [item?.name, item])
      : Object.entries(rawServers || {});
    for (const [rawName, item] of entries) {
      const name = typeof rawName === "string" ? rawName.trim() : "";
      if (!name) continue;
      if (!item || typeof item !== "object") throw configError(`MCP 服务 ${name} 配置无效`);
      if (item.enabled !== undefined && typeof item.enabled !== "boolean") {
        throw configError(`MCP 服务 ${name} 的 enabled 必须是布尔值`);
      }
      if (item.enabled !== undefined) serverPatch.set(name, item.enabled);
    }
  }

  if (
    Object.keys(defaultsPatch).length === 0 &&
    Object.keys(settingsPatch).length === 0 &&
    serverPatch.size === 0
  ) {
    throw configError("没有可更新的配置项");
  }

  const configDir = resolveHappyConfigDir(homeDir);
  fs.mkdirSync(configDir, { recursive: true });
  const happyPath = path.join(configDir, "happy.toml");
  const mcpPath = path.join(configDir, "mcp.toml");
  const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
  const backups = [];
  const changed = [];

  if (Object.keys(defaultsPatch).length > 0 || Object.keys(settingsPatch).length > 0) {
    const current = readTextIfExists(happyPath) ?? "";
    let next = current;
    for (const [key, value] of Object.entries(defaultsPatch)) {
      next = setTomlKey(next, "defaults", key, value);
    }
    for (const [key, value] of Object.entries(settingsPatch)) {
      next = setTomlKey(next, "settings", key, value);
    }
    if (next !== current) {
      const backup = backupFile(happyPath, stamp);
      if (backup) backups.push(path.basename(backup));
      writeFileAtomic(happyPath, next.endsWith("\n") ? next : `${next}\n`);
      changed.push("happy.toml");
    }
  }

  if (serverPatch.size > 0) {
    const current = readTextIfExists(mcpPath) ?? "";
    const parsed = parseToml(current);
    let next = current;
    for (const [name, enabled] of serverPatch) {
      if (!parsed[`mcp_servers.${name}`]) {
        throw Object.assign(configError(`MCP 服务不存在: ${name}`), { statusCode: 404 });
      }
      next = setTomlKey(next, `mcp_servers.${name}`, "enabled", enabled);
    }
    if (next !== current) {
      const backup = backupFile(mcpPath, stamp);
      if (backup) backups.push(path.basename(backup));
      writeFileAtomic(mcpPath, next.endsWith("\n") ? next : `${next}\n`);
      changed.push("mcp.toml");
    }
  }

  return {
    ok: true,
    changed,
    backups,
    config: readHappyConfig({ homeDir }),
  };
}
