#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const START_MARKER = "<!-- agenthub-office-dispatch:start -->";
const END_MARKER = "<!-- agenthub-office-dispatch:end -->";
const HUB_HEALTH_URL = "http://127.0.0.1:47880/api/health";
const HUB_MCP_URL = "http://127.0.0.1:47880/mcp";
const MCP_SERVER_NAME = "agenthub-office";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const defaultRepo = path.resolve(scriptDirectory, "..");

function printUsage() {
  console.log(`Usage: node scripts/install-office-rules.mjs [options]

Options:
  --dry-run        Preview changes without writing files
  --check          Exit 1 when detected agent rules are missing or out of date
  --home <dir>     Home directory to inspect (default: current user home)
  --repo <dir>     AgentHub Mesh repository root (default: this repository)
  --register-mcp   Add the agenthub-office HTTP MCP entry to Antigravity
  --force          Create rules for agents whose home directory is absent
  -h, --help       Show this help`);
}

function parseArgs(argv) {
  const options = {
    dryRun: false,
    check: false,
    home: os.homedir(),
    repo: defaultRepo,
    registerMcp: false,
    force: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--dry-run") {
      options.dryRun = true;
    } else if (argument === "--check") {
      options.check = true;
    } else if (argument === "--register-mcp") {
      options.registerMcp = true;
    } else if (argument === "--force") {
      options.force = true;
    } else if (argument === "-h" || argument === "--help") {
      printUsage();
      process.exit(0);
    } else if (argument === "--home" || argument.startsWith("--home=")) {
      const value = argument === "--home" ? argv[++index] : argument.slice("--home=".length);
      if (!value) {
        throw new Error("--home requires a directory");
      }
      options.home = path.resolve(value);
    } else if (argument === "--repo" || argument.startsWith("--repo=")) {
      const value = argument === "--repo" ? argv[++index] : argument.slice("--repo=".length);
      if (!value) {
        throw new Error("--repo requires a directory");
      }
      options.repo = path.resolve(value);
    } else {
      throw new Error(`Unknown option: ${argument}`);
    }
  }

  return options;
}

function isDirectory(candidate) {
  try {
    return fs.statSync(candidate).isDirectory();
  } catch {
    return false;
  }
}

function isFile(candidate) {
  try {
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function quotePathForCommand(filePath) {
  return `"${filePath.replaceAll('"', '\\"')}"`;
}

function buildRulesBlock(repoDirectory) {
  const dispatchScript = path.join(repoDirectory, "scripts", "office-dispatch.mjs");
  return [
    START_MARKER,
    "## Route cross-agent work through AgentHub Office",
    "",
    `When \`${HUB_HEALTH_URL}\` is reachable, do not silently detour around the visible command room:`,
    "",
    "- Prefer the `office_dispatch` MCP tool exposed at `http://127.0.0.1:47880/mcp`.",
    `- If MCP is unavailable, run \`node ${quotePathForCommand(dispatchScript)} --cwd "<project-dir>" --message "<message>"\`.`,
    "  The launcher matches the project directory to an existing room or creates a room automatically.",
    "- If this build does not recognize `--message`, pass the message as the final positional argument.",
    "- Do not call `cospan.mjs`, `cospan_send`, or another low-level dispatcher directly to bypass the Office UI.",
    "- Only when port 47880 is offline may you fall back to the underlying CLI; tell the user that the Office was unreachable.",
    "",
    "Keep these markers so `node scripts/install-office-rules.mjs` can update this block idempotently.",
    END_MARKER,
  ].join("\n");
}

function countOccurrences(text, marker) {
  return text.split(marker).length - 1;
}

function mergeRulesBlock(existingText, block, { ensureAlwaysOnFrontmatter = false } = {}) {
  const startCount = countOccurrences(existingText, START_MARKER);
  const endCount = countOccurrences(existingText, END_MARKER);

  let merged;
  if (startCount === 0 && endCount === 0) {
    if (existingText.length === 0) {
      merged = `${block}\n`;
    } else {
      merged = `${existingText.replace(/\s+$/u, "")}\n\n${block}\n`;
    }
  } else {
    if (startCount !== 1 || endCount !== 1) {
      throw new Error("expected exactly one pair of AgentHub Office markers");
    }

    const startIndex = existingText.indexOf(START_MARKER);
    const endIndex = existingText.indexOf(END_MARKER);
    if (endIndex < startIndex) {
      throw new Error("AgentHub Office end marker appears before the start marker");
    }

    merged =
      existingText.slice(0, startIndex) +
      block +
      existingText.slice(endIndex + END_MARKER.length);
  }

  if (ensureAlwaysOnFrontmatter && !/^---\r?\n[\s\S]*?\btrigger:\s*always_on\b[\s\S]*?\r?\n---\r?\n/u.test(merged)) {
    merged = `---\ntrigger: always_on\n---\n${merged.replace(/^\uFEFF/, "")}`;
  }
  return merged;
}

function backupBeforeChange(filePath) {
  const backupPath = `${filePath}.bak`;
  if (!fs.existsSync(backupPath)) {
    fs.copyFileSync(filePath, backupPath);
  }
  return backupPath;
}

function writeTextFile(filePath, text) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(temporaryPath, text, "utf8");
  try {
    fs.renameSync(temporaryPath, filePath);
  } catch {
    fs.rmSync(temporaryPath, { force: true });
    fs.writeFileSync(filePath, text, "utf8");
  }
}

function describePath(filePath) {
  return filePath;
}

function detectedTargets({ home, force }) {
  const targets = [];
  const geminiDirectory = path.join(home, ".gemini");
  if (force || isDirectory(geminiDirectory)) {
    targets.push({
      agent: "Antigravity",
      filePath: path.join(geminiDirectory, "config", "rules", "agenthub-office-dispatch.md"),
    });
  }

  const codexDefault = path.join(home, ".codex");
  const codexFromEnvironment = process.env.CODEX_HOME
    ? path.resolve(process.env.CODEX_HOME)
    : null;
  let codexDirectory = null;
  if (codexFromEnvironment && isDirectory(codexFromEnvironment)) {
    codexDirectory = codexFromEnvironment;
  } else if (isDirectory(codexDefault)) {
    codexDirectory = codexDefault;
  } else if (force) {
    codexDirectory = codexFromEnvironment || codexDefault;
  }
  if (codexDirectory) {
    targets.push({
      agent: "Codex",
      filePath: path.join(codexDirectory, "AGENTS.md"),
    });
  }

  const dshCandidates = [path.join(home, ".dsh"), path.join(home, ".config", "dsh")];
  const dshDirectories = dshCandidates.filter((candidate) => isDirectory(candidate));
  if (dshDirectories.length === 0 && force) {
    dshDirectories.push(dshCandidates[0]);
  }
  for (const dshDirectory of dshDirectories) {
    targets.push({
      agent: "DSH",
      filePath: path.join(dshDirectory, "AGENTS.md"),
    });
  }

  return targets;
}

function planRulesUpdate(target, block, { dryRun, check }) {
  let existingText = null;
  try {
    existingText = fs.readFileSync(target.filePath, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw error;
    }
  }

  const nextText = mergeRulesBlock(existingText ?? "", block, {
    ensureAlwaysOnFrontmatter: target.agent === "Antigravity",
  });
  const action =
    existingText === null ? "create" : existingText === nextText ? "unchanged" : "update";

  if (check) {
    if (action !== "unchanged") {
      console.log(`[office-rules] CHECK ${target.agent}: ${action} required at ${describePath(target.filePath)}`);
      return { drift: true };
    }
    console.log(`[office-rules] CHECK ${target.agent}: up to date at ${describePath(target.filePath)}`);
    return { drift: false };
  }

  if (dryRun) {
    console.log(`[office-rules] DRY-RUN ${target.agent}: would ${action} ${describePath(target.filePath)}`);
    return { drift: false };
  }

  if (action === "unchanged") {
    console.log(`[office-rules] ${target.agent}: already up to date at ${describePath(target.filePath)}`);
    return { drift: false };
  }

  if (existingText !== null) {
    const backupPath = backupBeforeChange(target.filePath);
    console.log(`[office-rules] ${target.agent}: backup written to ${backupPath}`);
  }
  writeTextFile(target.filePath, nextText);
  console.log(`[office-rules] ${target.agent}: ${action}d ${describePath(target.filePath)}`);
  return { drift: false };
}

function registerAntigravityMcp({ home, dryRun, check }) {
  const configPath = path.join(home, ".gemini", "antigravity", "mcp_config.json");
  if (!isFile(configPath)) {
    console.log(`[office-rules] MCP: skipped (Antigravity config not found at ${configPath})`);
    return { drift: false };
  }

  let config;
  try {
    config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  } catch (error) {
    console.warn(`[office-rules] MCP: skipped invalid JSON at ${configPath}: ${error.message}`);
    return { drift: false };
  }

  if (!isPlainObject(config)) {
    console.warn(`[office-rules] MCP: skipped because ${configPath} is not a JSON object`);
    return { drift: false };
  }

  if (config.mcpServers !== undefined && !isPlainObject(config.mcpServers)) {
    console.warn(`[office-rules] MCP: skipped because mcpServers is not an object in ${configPath}`);
    return { drift: false };
  }

  const currentEntry = isPlainObject(config.mcpServers)
    ? config.mcpServers[MCP_SERVER_NAME]
    : undefined;
  const needsChange = !(
    isPlainObject(currentEntry) && currentEntry.serverUrl === HUB_MCP_URL
  );

  if (check) {
    if (needsChange) {
      console.log(`[office-rules] CHECK MCP: agenthub-office entry required in ${configPath}`);
      return { drift: true };
    }
    console.log(`[office-rules] CHECK MCP: agenthub-office entry is up to date in ${configPath}`);
    return { drift: false };
  }

  if (dryRun) {
    console.log(
      `[office-rules] DRY-RUN MCP: would ${needsChange ? "add or update" : "keep"} agenthub-office in ${configPath}`
    );
    return { drift: false };
  }

  if (!needsChange) {
    console.log(`[office-rules] MCP: agenthub-office already registered in ${configPath}`);
    return { drift: false };
  }

  if (!isPlainObject(config.mcpServers)) {
    config.mcpServers = {};
  }
  config.mcpServers[MCP_SERVER_NAME] = isPlainObject(currentEntry)
    ? { ...currentEntry, serverUrl: HUB_MCP_URL }
    : { serverUrl: HUB_MCP_URL };

  const backupPath = backupBeforeChange(configPath);
  writeTextFile(configPath, `${JSON.stringify(config, null, 2)}\n`);
  console.log(`[office-rules] MCP: backup written to ${backupPath}`);
  console.log(`[office-rules] MCP: registered agenthub-office in ${configPath}`);
  return { drift: false };
}

function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`[office-rules] ${error.message}`);
    printUsage();
    process.exit(2);
  }

  if (!isDirectory(options.home)) {
    console.error(`[office-rules] Home directory does not exist: ${options.home}`);
    process.exit(2);
  }
  if (!isDirectory(options.repo)) {
    console.error(`[office-rules] Repository directory does not exist: ${options.repo}`);
    process.exit(2);
  }

  const dispatchScript = path.join(options.repo, "scripts", "office-dispatch.mjs");
  if (!isFile(dispatchScript)) {
    console.warn(`[office-rules] WARN: ${dispatchScript} was not found; generated rules may be stale.`);
  }

  const block = buildRulesBlock(options.repo);
  const targets = detectedTargets(options);
  let drift = false;
  let failures = 0;

  if (targets.length === 0) {
    console.log("[office-rules] No supported agent homes detected; use --force to create them.");
  }

  for (const target of targets) {
    try {
      const result = planRulesUpdate(target, block, options);
      drift ||= result.drift;
    } catch (error) {
      failures += 1;
      console.error(`[office-rules] ERROR ${target.agent}: ${error.message}`);
    }
  }

  if (options.registerMcp) {
    try {
      const result = registerAntigravityMcp(options);
      drift ||= result.drift;
    } catch (error) {
      failures += 1;
      console.error(`[office-rules] ERROR MCP: ${error.message}`);
    }
  }

  if (failures > 0) {
    process.exit(1);
  }
  if (options.check && drift) {
    process.exit(1);
  }
}

main();
