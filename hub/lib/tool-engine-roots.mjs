/**
 * Atomic, BOM-free UTF-8 manager for the managed local tool engine's
 * `allowedRoots` whitelist (`~/.agenthub-mesh/tool-engine-data/config.json`).
 *
 * Security invariants:
 *   - Never exposes `bearerToken`, `secretPath`, API keys, or other secrets.
 *   - Never overwrites a corrupted or unparseable config.json.
 *   - Rejects drive/filesystem roots, OS system dirs, credential dirs,
 *     tool-engine data dir, device paths (`\\?\` / `\\.\`), NUL bytes, and ADS.
 *   - Always writes UTF-8 without BOM via temp file + rename.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const IS_WIN = process.platform === "win32";
const IS_MAC = process.platform === "darwin";
const CASE_INSENSITIVE = IS_WIN || IS_MAC;

export const DEFAULT_TOOL_ENGINE_DATA_DIR = path.join(
  os.homedir(),
  ".agenthub-mesh",
  "tool-engine-data",
);

const SENSITIVE_HOME_DIRS = Object.freeze([
  [".ssh"],
  [".gnupg"],
  [".aws"],
  [".kube"],
  [".config", "gh"],
  [".config", "gcloud"],
  [".config", "op"],
  [".cloudflared"],
  ["AppData", "Local", "Google", "Chrome", "User Data"],
  ["AppData", "Local", "Microsoft", "Edge", "User Data"],
  ["AppData", "Roaming", "Microsoft", "Credentials"],
  ["AppData", "Local", "Microsoft", "Credentials"],
  ["AppData", "Roaming", "Microsoft", "Vault"],
  ["AppData", "Roaming", "Mozilla", "Firefox", "Profiles"],
]);

const WIN_SYSTEM_ROOTS = Object.freeze([
  "C:\\Windows",
  "C:\\Program Files",
  "C:\\Program Files (x86)",
  "C:\\ProgramData",
  "C:\\System Volume Information",
  "C:\\$Recycle.Bin",
]);

export function normalizeForCompare(p) {
  const resolved = path.resolve(String(p || ""));
  const root = path.parse(resolved).root;
  let cleaned = resolved;
  while (cleaned.length > root.length && (cleaned.endsWith("\\") || cleaned.endsWith("/"))) {
    cleaned = cleaned.slice(0, -1);
  }
  return CASE_INSENSITIVE ? cleaned.toLowerCase() : cleaned;
}

function isSameOrChild(candidate, base) {
  const c = normalizeForCompare(candidate);
  const b = normalizeForCompare(base);
  if (c === b) return true;
  const sep = b.endsWith(path.sep) ? "" : path.sep;
  return c.startsWith(b + sep);
}

export function isPathCoveredByRoots(targetPath, roots) {
  if (!targetPath || !Array.isArray(roots) || roots.length === 0) return false;
  const target = String(targetPath).trim();
  if (!target) return false;
  for (const r of roots) {
    if (typeof r !== "string") continue;
    const entry = r.trim();
    if (!entry) continue;
    if (isSameOrChild(target, entry)) return true;
  }
  return false;
}

export function validateWorkspaceRootCandidate(
  rawPath,
  {
    dataDir = DEFAULT_TOOL_ENGINE_DATA_DIR,
    userHome = os.homedir(),
    requireExistingDir = true,
  } = {},
) {
  if (typeof rawPath !== "string") {
    return { ok: false, error: "路径必须是字符串" };
  }
  const trimmed = rawPath.trim();
  if (!trimmed) {
    return { ok: false, error: "路径不能为空" };
  }
  if (trimmed.includes("\0")) {
    return { ok: false, error: "路径包含非法空字节" };
  }
  if (/^[\\/]{2}[?.][\\/]/.test(trimmed)) {
    return { ok: false, error: "禁止添加 Windows 设备前缀路径" };
  }
  if (/::\$DATA/i.test(trimmed)) {
    return { ok: false, error: "禁止添加 NTFS 备用数据流路径" };
  }
  if (!path.isAbsolute(trimmed)) {
    return { ok: false, error: "必须提供绝对路径" };
  }

  const resolved = path.resolve(trimmed);
  const parsedRoot = path.parse(resolved).root;
  if (normalizeForCompare(resolved) === normalizeForCompare(parsedRoot)) {
    return { ok: false, error: `禁止将盘符/根目录 ${parsedRoot} 加入白名单` };
  }

  if (IS_WIN) {
    for (const sysRoot of WIN_SYSTEM_ROOTS) {
      if (isSameOrChild(resolved, sysRoot)) {
        return { ok: false, error: `禁止将系统目录 ${sysRoot} 加入白名单` };
      }
    }
  }

  if (dataDir && isSameOrChild(resolved, dataDir)) {
    return { ok: false, error: "禁止将工具引擎配置目录加入白名单" };
  }

  if (userHome) {
    for (const segs of SENSITIVE_HOME_DIRS) {
      const sensDir = path.join(userHome, ...segs);
      if (isSameOrChild(resolved, sensDir)) {
        return { ok: false, error: `禁止将敏感凭证目录 ${sensDir} 加入白名单` };
      }
    }
  }

  if (requireExistingDir) {
    let stat;
    try {
      stat = fs.statSync(resolved);
    } catch {
      return { ok: false, error: `目录不存在或无法访问：${resolved}` };
    }
    if (!stat.isDirectory()) {
      return { ok: false, error: `目标路径不是文件夹：${resolved}` };
    }
  }

  return { ok: true, resolved };
}

function readConfigRaw(dataDir) {
  const configPath = path.join(dataDir, "config.json");
  if (!fs.existsSync(configPath)) {
    return { ok: false, exists: false, configPath, error: `配置文件不存在：${configPath}` };
  }
  try {
    const raw = fs.readFileSync(configPath, "utf8").replace(/^\uFEFF/, "");
    const cfg = JSON.parse(raw);
    if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) {
      return { ok: false, exists: true, configPath, error: "配置文件格式无效（需为 JSON 对象）" };
    }
    return { ok: true, exists: true, configPath, cfg };
  } catch (err) {
    return {
      ok: false,
      exists: true,
      configPath,
      error: `配置文件解析失败：${err?.message || String(err)}`,
    };
  }
}

function writeConfigAtomicNoBom(configPath, cfg) {
  const dir = path.dirname(configPath);
  const tmpPath = path.join(
    dir,
    `.config.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`,
  );
  const payload = JSON.stringify(cfg, null, 2) + "\n";
  try {
    fs.writeFileSync(tmpPath, payload, { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmpPath, configPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

export function readToolEngineRoots({ dataDir = DEFAULT_TOOL_ENGINE_DATA_DIR } = {}) {
  const loaded = readConfigRaw(dataDir);
  if (!loaded.ok) {
    return {
      ok: false,
      configPath: loaded.configPath,
      exists: loaded.exists,
      allowAllPaths: false,
      secretShield: true,
      sensitivePathGuard: true,
      allowedRoots: [],
      error: loaded.error,
    };
  }
  const cfg = loaded.cfg;
  return {
    ok: true,
    configPath: loaded.configPath,
    exists: true,
    allowAllPaths: Boolean(cfg.allowAllPaths),
    secretShield: cfg.secretShield !== false,
    sensitivePathGuard: cfg.sensitivePathGuard !== false,
    allowedRoots: Array.isArray(cfg.allowedRoots) ? cfg.allowedRoots.map(String) : [],
  };
}

export function ensureAllowedRoot(
  rawPath,
  {
    dataDir = DEFAULT_TOOL_ENGINE_DATA_DIR,
    userHome = os.homedir(),
    requireExistingDir = true,
  } = {},
) {
  const validation = validateWorkspaceRootCandidate(rawPath, {
    dataDir,
    userHome,
    requireExistingDir,
  });
  if (!validation.ok) {
    return { ok: false, added: false, alreadyCovered: false, error: validation.error };
  }
  const resolved = validation.resolved;

  const loaded = readConfigRaw(dataDir);
  if (!loaded.ok) {
    return { ok: false, added: false, alreadyCovered: false, error: loaded.error };
  }
  const cfg = loaded.cfg;
  const existingRoots = Array.isArray(cfg.allowedRoots) ? cfg.allowedRoots.map(String) : [];

  if (cfg.allowAllPaths === true || isPathCoveredByRoots(resolved, existingRoots)) {
    return {
      ok: true,
      added: false,
      alreadyCovered: true,
      root: resolved,
      allowedRoots: existingRoots,
    };
  }

  const nextRoots = [...existingRoots, resolved];
  const nextCfg = { ...cfg, allowedRoots: nextRoots };
  writeConfigAtomicNoBom(loaded.configPath, nextCfg);
  return {
    ok: true,
    added: true,
    alreadyCovered: false,
    root: resolved,
    allowedRoots: nextRoots,
  };
}

export function removeAllowedRoot(rawPath, { dataDir = DEFAULT_TOOL_ENGINE_DATA_DIR } = {}) {
  if (typeof rawPath !== "string" || !rawPath.trim()) {
    return { ok: false, removed: false, error: "路径不能为空" };
  }
  const loaded = readConfigRaw(dataDir);
  if (!loaded.ok) {
    return { ok: false, removed: false, error: loaded.error };
  }
  const cfg = loaded.cfg;
  const existingRoots = Array.isArray(cfg.allowedRoots) ? cfg.allowedRoots.map(String) : [];
  const targetNorm = normalizeForCompare(rawPath.trim());
  const nextRoots = existingRoots.filter((r) => normalizeForCompare(r) !== targetNorm);
  if (nextRoots.length === existingRoots.length) {
    return { ok: true, removed: false, allowedRoots: existingRoots };
  }
  if (nextRoots.length === 0) {
    return { ok: false, removed: false, error: "至少需要保留 1 个白名单目录，不能全部清空" };
  }
  const nextCfg = { ...cfg, allowedRoots: nextRoots };
  writeConfigAtomicNoBom(loaded.configPath, nextCfg);
  return { ok: true, removed: true, allowedRoots: nextRoots };
}
