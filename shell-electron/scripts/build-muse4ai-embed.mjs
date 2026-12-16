import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const shellRoot = path.resolve(scriptDir, "..");
const repoRoot = path.resolve(shellRoot, "..");
const defaultSourceDir = path.join(shellRoot, ".cache", "muse4ai");
const embeddedRoot = path.join(shellRoot, "embedded", "muse4ai");
const mainOutDir = path.join(embeddedRoot, "main");
const rendererOutDir = path.join(embeddedRoot, "renderer");
const dictionaryFile = path.join(repoRoot, "patches", "muse4ai-zh-cn", "zh-cn.json");
const embedEntrySource = path.join(shellRoot, "modules", "muse4ai-embed", "embed-entry.ts");

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    stdio: "inherit",
    windowsHide: true,
    ...options,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed with exit code ${result.status}`);
  }
  return result;
}

function runCapture(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    windowsHide: true,
    ...options,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed: ${(result.stderr || "").trim()}`);
  }
  return (result.stdout || "").trim();
}

function ensureSource() {
  const configured = String(process.env.MUSE4AI_SRC_DIR || "").trim();
  const sourceDir = configured ? path.resolve(configured) : defaultSourceDir;
  if (fs.existsSync(sourceDir)) {
    if (!fs.statSync(sourceDir).isDirectory()) throw new Error(`MUSE4AI_SRC_DIR is not a directory: ${sourceDir}`);
    return sourceDir;
  }
  if (configured) throw new Error(`MUSE4AI_SRC_DIR does not exist: ${sourceDir}`);
  fs.mkdirSync(path.dirname(sourceDir), { recursive: true });
  console.log(`[muse4ai] cloning upstream into ${sourceDir}`);
  run("git", ["clone", "--depth", "1", "https://github.com/andrew-babo/muse4ai.git", sourceDir]);
  return sourceDir;
}

function ensureDesktopDependencies(desktopDir) {
  const nodeModules = path.join(desktopDir, "node_modules");
  if (fs.existsSync(nodeModules)) return;
  console.log("[muse4ai] installing upstream desktop dependencies (Electron binary download disabled)");
  const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";
  run(npmCommand, ["install", "--no-audit", "--no-fund", "--ignore-scripts"], {
    cwd: desktopDir,
    shell: process.platform === "win32",
    env: {
      ...process.env,
      ELECTRON_SKIP_BINARY_DOWNLOAD: "1",
      npm_config_electron_skip_binary_download: "true",
    },
  });
}

function findBalancedEnd(source, start) {
  const openParen = source.indexOf("(", start);
  if (openParen < 0) throw new Error("Translation dictionary expression has no opening parenthesis.");
  let depth = 0;
  let quote = null;
  for (let index = openParen; index < source.length; index++) {
    const char = source[index];
    if (quote) {
      if (char === "\\") {
        index++;
        continue;
      }
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      quote = char;
      continue;
    }
    if (char === "(" || char === "[" || char === "{") depth++;
    else if (char === ")" || char === "]" || char === "}") {
      depth--;
      if (depth === 0) return index + 1;
    }
  }
  throw new Error("Translation dictionary expression is not balanced.");
}

function variableNames(value) {
  const names = new Set();
  if (typeof value !== "string") return names;
  for (const match of value.matchAll(/\{(\w+)(?:\|[^{}|]*\|[^{}|]*)?\}/g)) names.add(match[1]);
  return names;
}

function sameSet(left, right) {
  if (left.size !== right.size) return false;
  for (const value of left) if (!right.has(value)) return false;
  return true;
}

function checkJavaScript(source, label) {
  const suffix = ".mjs";
  const tempFile = path.join(os.tmpdir(), `muse-zh-check-${process.pid}-${Date.now()}${suffix}`);
  try {
    fs.writeFileSync(tempFile, source, "utf8");
    const result = spawnSync(process.execPath, ["--check", tempFile], { encoding: "utf8", windowsHide: true });
    if (result.status !== 0) {
      throw new Error(`${label} failed node --check:\n${(result.stderr || result.stdout || "").slice(0, 4000)}`);
    }
  } finally {
    fs.rmSync(tempFile, { force: true });
  }
}

function patchRenderer(desktopDir) {
  const assetDir = path.join(rendererOutDir, "assets");
  const indexFiles = fs.existsSync(assetDir)
    ? fs
        .readdirSync(assetDir, { withFileTypes: true })
        .filter((entry) => entry.isFile() && /^index-.*\.js$/.test(entry.name))
        .map((entry) => path.join(assetDir, entry.name))
    : [];

  const nativeZhCatalog =
    desktopDir && fs.existsSync(path.join(desktopDir, "src", "shared", "i18n", "catalog", "zh", "ui.ts"));
  const nativeZhBundle = indexFiles.find((file) => {
    const text = fs.readFileSync(file, "utf8");
    return text.includes("简体中文") && (text.includes("zh-Hans") || text.includes('"zh"'));
  });
  if (nativeZhCatalog || nativeZhBundle) {
    const target = nativeZhBundle || indexFiles[0] || path.join(rendererOutDir, "index.html");
    if (target.endsWith(".js")) {
      checkJavaScript(fs.readFileSync(target, "utf8"), "upstream native-zh renderer bundle");
    }
    return {
      mode: "native-zh",
      target: path.relative(embeddedRoot, target).replaceAll("\\", "/"),
      dictionaryEntries: 0,
      translatedEntries: 0,
      missing: 0,
      mismatched: 0,
      languageLabelPatches: 0,
    };
  }

  const marker = "Object.assign(Object.create(null),";
  const candidates = indexFiles.filter((file) => fs.readFileSync(file, "utf8").includes(marker));
  if (candidates.length !== 1) {
    throw new Error(`Expected exactly one renderer dictionary bundle, found ${candidates.length}.`);
  }

  const target = candidates[0];
  const original = fs.readFileSync(target, "utf8");
  const start = original.indexOf(marker);
  const end = findBalancedEnd(original, start);
  const expression = original.slice(start, end);
  if (expression.includes("${")) throw new Error("Renderer dictionary contains a template interpolation; refusing to patch.");

  const dictionary = JSON.parse(fs.readFileSync(dictionaryFile, "utf8"));
  if (!dictionary || typeof dictionary !== "object" || Array.isArray(dictionary)) {
    throw new Error("zh-cn.json must be an object of source strings to Simplified Chinese.");
  }
  const dictionaryEntries = Object.keys(dictionary).length;
  if (dictionaryEntries < 1000) throw new Error(`zh-cn.json is unexpectedly small (${dictionaryEntries} entries).`);

  const originalObject = Function(`"use strict"; return (${expression});`)();
  const translated = {};
  let translatedEntries = 0;
  let missing = 0;
  let mismatched = 0;
  for (const [key, value] of Object.entries(originalObject)) {
    const zh = dictionary[key];
    if (typeof zh !== "string" || !zh.trim()) {
      translated[key] = value;
      missing++;
      continue;
    }
    const keyVars = variableNames(key);
    const valueVars = variableNames(value);
    const zhVars = variableNames(zh);
    if (!sameSet(keyVars, zhVars) || !sameSet(valueVars, zhVars)) {
      translated[key] = value;
      mismatched++;
      continue;
    }
    translated[key] = zh;
    translatedEntries++;
  }
  const originalEntries = Object.keys(originalObject).length;
  if (translatedEntries < originalEntries * 0.8) {
    throw new Error(
      `Only ${translatedEntries}/${originalEntries} renderer strings translated; upstream text likely changed.`,
    );
  }

  const replacement = marker + JSON.stringify(translated) + ")";
  let patched = original.slice(0, start) + replacement + original.slice(end);
  const languageLabel = /(\{\s*id\s*:\s*[`"']en[`"']\s*,\s*label\s*:\s*[`"'])English([`"']\s*\})/g;
  let languageLabelPatches = 0;
  patched = patched.replace(languageLabel, (_match, before, after) => {
    languageLabelPatches++;
    return `${before}简体中文${after}`;
  });

  fs.writeFileSync(target, patched, "utf8");
  try {
    checkJavaScript(patched, "patched renderer bundle");
  } catch (error) {
    fs.writeFileSync(target, original, "utf8");
    throw error;
  }

  return {
    target: path.relative(embeddedRoot, target).replaceAll("\\", "/"),
    dictionaryEntries,
    translatedEntries,
    missing,
    mismatched,
    languageLabelPatches,
  };
}

function patchRendererHtml() {
  const htmlFile = path.join(rendererOutDir, "index.html");
  const token = '<meta http-equiv="Content-Security-Policy" content="';
  const policy =
    "default-src 'self' app:; " +
    "script-src 'self' app:; " +
    "style-src 'self' 'unsafe-inline' app:; " +
    "img-src 'self' app: data: blob: muse-media:; " +
    "media-src 'self' app: muse-media: blob:; " +
    "font-src 'self' app: data:; " +
    "connect-src 'self' app: muse-media:; " +
    "object-src 'none'; base-uri 'none'";
  const html = fs.readFileSync(htmlFile, "utf8");
  const start = html.indexOf(token);
  if (start < 0) throw new Error("Renderer index.html has no Content-Security-Policy meta tag.");
  const contentStart = start + token.length;
  const contentEnd = html.indexOf('" />', contentStart);
  if (contentEnd < 0) throw new Error("Renderer Content-Security-Policy meta tag is malformed.");
  const patched = (
    html.slice(0, contentStart) +
    policy +
    html.slice(contentEnd)
  ).replace('<html lang="en"', '<html lang="zh-CN"');
  fs.writeFileSync(htmlFile, patched, "utf8");
}

async function buildMainAndPreload(desktopDir) {
  const upstreamMainDir = path.join(desktopDir, "src", "main");
  const tempEntry = path.join(upstreamMainDir, "_agenthubEmbedEntry.ts");
  const requireFromDesktop = createRequire(path.join(desktopDir, "package.json"));
  const esbuild = requireFromDesktop("esbuild");
  const rawText = {
    name: "agenthub-raw-text",
    setup(builder) {
      builder.onResolve({ filter: /\?raw$/ }, (args) => ({
        path: path.resolve(args.resolveDir, args.path.replace(/\?raw$/, "")),
        namespace: "agenthub-raw-text",
      }));
      builder.onLoad({ filter: /.*/, namespace: "agenthub-raw-text" }, (args) => ({
        contents: fs.readFileSync(args.path, "utf8"),
        loader: "text",
      }));
    },
  };
  const common = {
    absWorkingDir: desktopDir,
    alias: { "@content": path.join(desktopDir, "..", "content") },
    plugins: [rawText],
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    external: ["electron", "node:sqlite"],
    sourcemap: false,
    logLevel: "info",
    legalComments: "inline",
  };

  fs.copyFileSync(embedEntrySource, tempEntry);
  try {
    await esbuild.build({
      ...common,
      entryPoints: [tempEntry],
      outfile: path.join(mainOutDir, "embed.cjs"),
    });
    await esbuild.build({
      ...common,
      entryPoints: [path.join(desktopDir, "src", "preload", "preload.ts")],
      outfile: path.join(mainOutDir, "preload.cjs"),
    });
    await esbuild.build({
      entryPoints: [path.join(desktopDir, "src", "page", "gatewayPage.ts")],
      outfile: path.join(mainOutDir, "gateway-page.js"),
      absWorkingDir: desktopDir,
      bundle: true,
      platform: "browser",
      format: "iife",
      target: "chrome130",
      sourcemap: false,
      legalComments: "none",
      logLevel: "info",
    });
  } finally {
    fs.rmSync(tempEntry, { force: true });
  }
}

function buildRenderer(desktopDir) {
  const viteBin = path.join(desktopDir, "node_modules", "vite", "bin", "vite.js");
  if (!fs.existsSync(viteBin)) throw new Error(`Upstream Vite is missing at ${viteBin}`);
  run(process.execPath, [viteBin, "build", "--outDir", rendererOutDir, "--emptyOutDir"], {
    cwd: desktopDir,
  });
}

async function main() {
  const sourceDir = ensureSource();
  const desktopDir = path.join(sourceDir, "desktop");
  if (!fs.existsSync(desktopDir)) throw new Error(`Upstream desktop directory is missing: ${desktopDir}`);
  ensureDesktopDependencies(desktopDir);

  fs.rmSync(embeddedRoot, { recursive: true, force: true });
  fs.mkdirSync(mainOutDir, { recursive: true });
  fs.mkdirSync(rendererOutDir, { recursive: true });

  await buildMainAndPreload(desktopDir);
  buildRenderer(desktopDir);
  patchRendererHtml();
  const translation = patchRenderer(desktopDir);

  let commit = "unknown";
  try {
    commit = runCapture("git", ["-C", sourceDir, "rev-parse", "HEAD"]);
  } catch {
    // A source archive without .git is still buildable.
  }

  const meta = {
    upstream: "https://github.com/andrew-babo/muse4ai",
    commit,
    builtAt: new Date().toISOString(),
    localizationMode: translation.mode || "legacy-zh-patch",
    dictionaryEntries: translation.dictionaryEntries,
    translatedEntries: translation.translatedEntries,
    missingTranslations: translation.missing,
    skippedPlaceholderMismatches: translation.mismatched,
    languageLabelPatches: translation.languageLabelPatches,
    rendererAsset: translation.target,
  };
  fs.writeFileSync(path.join(embeddedRoot, "meta.json"), `${JSON.stringify(meta, null, 2)}\n`, "utf8");

  console.log("[muse4ai] build complete");
  if (translation.mode === "native-zh") {
    console.log("[muse4ai] upstream natively includes Simplified Chinese (zh); skipped legacy dictionary patch; node --check passed");
  } else {
    console.log(
      `[muse4ai] translated ${translation.translatedEntries}/${translation.dictionaryEntries} dictionary entries; ` +
        `${translation.languageLabelPatches} language label(s); node --check passed`,
    );
  }
  console.log(`[muse4ai] output: ${embeddedRoot}`);
}

main().catch((error) => {
  console.error(`[muse4ai] build failed: ${error?.stack || error}`);
  process.exitCode = 1;
});
