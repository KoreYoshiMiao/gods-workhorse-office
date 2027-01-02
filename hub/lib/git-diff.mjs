/**
 * git-diff.mjs — 房间工作目录的 Git 状态巡检、文件 diff 读取、合成提交与复审提示词
 *
 * 设计约束：
 *  - ESM，Node >= 22，零外部依赖；
 *  - 一律 child_process.execFile(git, [...], { timeout: 10000, maxBuffer: 4 * 1024 * 1024, windowsHide: true })；
 *  - 严禁拼接 shell 字符串（不经过 shell，参数以数组传入）；
 *  - 所有用户提供的路径都必须在 repoRoot 之内。
 */

import { execFile } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";

const GIT_EXEC_TIMEOUT_MS = 10_000;
const GIT_MAX_BUFFER = 4 * 1024 * 1024;
const DEFAULT_MAX_DIFF_BYTES = 120_000;
const BINARY_SNIFF_BYTES = 4096;
const PROMPT_DIFF_MAX_CHARS = 12_000;
const COMMIT_MESSAGE_MAX_CHARS = 500;

export class GitDiffError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "GitDiffError";
    this.code = code;
  }
}

function runGit(cwd, args) {
  return new Promise((resolve) => {
    execFile(
      "git",
      args,
      {
        cwd,
        timeout: GIT_EXEC_TIMEOUT_MS,
        maxBuffer: GIT_MAX_BUFFER,
        windowsHide: true,
        encoding: "utf8",
      },
      (error, stdout, stderr) => {
        if (error) {
          const code = typeof error.code === "number" || typeof error.code === "string" ? error.code : null;
          resolve({
            ok: false,
            stdout: String(stdout ?? ""),
            stderr: String(stderr ?? ""),
            code: error.code ?? null,
            message: error.message || "git 执行失败",
          });
          return;
        }
        resolve({ ok: true, stdout: String(stdout ?? ""), stderr: String(stderr ?? ""), code: 0, message: "" });
      }
    );
  });
}

function gitErrorMessage(result) {
  const text = (result?.stderr || result?.stdout || result?.message || "").trim();
  return text || "git 执行失败";
}

function isExistingDirectory(dir) {
  if (typeof dir !== "string" || !dir.trim()) return false;
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// 状态解析
// ---------------------------------------------------------------------------

function parseBranchHeader(headerLine) {
  // 形如：## main...origin/main [ahead 2, behind 1]
  //       ## HEAD (no branch)
  //       ## No commits yet on main
  let rest = headerLine.replace(/^##\s*/, "").trim();
  let ahead = 0;
  let behind = 0;

  const bracket = rest.match(/\s+\[([^\]]+)\]\s*$/);
  if (bracket) {
    const inside = bracket[1];
    const a = inside.match(/ahead\s+(\d+)/);
    const b = inside.match(/behind\s+(\d+)/);
    if (a) ahead = Number(a[1]);
    if (b) behind = Number(b[1]);
    rest = rest.slice(0, bracket.index).trim();
  }

  if (rest.startsWith("No commits yet on ")) {
    return { branch: rest.slice("No commits yet on ".length).trim() || null, ahead, behind };
  }
  if (rest.startsWith("Initial commit on ")) {
    return { branch: rest.slice("Initial commit on ".length).trim() || null, ahead, behind };
  }
  if (rest.startsWith("HEAD (no branch)")) {
    return { branch: "HEAD", ahead, behind };
  }
  const dots = rest.indexOf("...");
  const branch = (dots >= 0 ? rest.slice(0, dots) : rest).trim();
  return { branch: branch || null, ahead, behind };
}

function parsePorcelainStatus(stdout) {
  // 每行格式：XY <path>，重命名/复制时为 XY <old> -> <new>
  const files = [];
  const lines = String(stdout ?? "").split(/\r?\n/);
  let header = null;

  for (const line of lines) {
    if (!line) continue;
    if (line.startsWith("##")) {
      header = line;
      continue;
    }
    if (line.length < 4) continue;
    const indexStatus = line[0];
    const workTreeStatus = line[1];
    let pathPart = line.slice(3);
    const arrow = pathPart.indexOf(" -> ");
    if (arrow >= 0) pathPart = pathPart.slice(arrow + 4);
    if (pathPart.startsWith('"') && pathPart.endsWith('"')) pathPart = pathPart.slice(1, -1);
    files.push({
      path: pathPart,
      indexStatus,
      workTreeStatus,
      status: indexStatus,
      staged: indexStatus !== " " && indexStatus !== "?" && indexStatus !== "!",
      untracked: indexStatus === "?",
      insertions: 0,
      deletions: 0,
    });
  }

  return { header, files };
}

function parseNumstat(stdout) {
  // 每行：<insertions>\t<deletions>\t<path>
  const map = new Map();
  for (const line of String(stdout ?? "").split(/\r?\n/)) {
    if (!line) continue;
    const parts = line.split("\t");
    if (parts.length < 3) continue;
    const ins = parts[0] === "-" ? 0 : Number(parts[0]);
    const del = parts[1] === "-" ? 0 : Number(parts[1]);
    let p = parts.slice(2).join("\t");
    if (p.includes(" => ")) {
      // 重命名：{old => new} 或 old => new
      const brace = p.match(/^(.*)\{(.*)\s=>\s(.*)\}(.*)$/);
      if (brace) p = `${brace[1]}${brace[3]}${brace[4]}`;
      else p = p.slice(p.indexOf(" => ") + 4);
    }
    map.set(p, {
      insertions: Number.isFinite(ins) ? ins : 0,
      deletions: Number.isFinite(del) ? del : 0,
    });
  }
  return map;
}

function mergeNumstat(files, unstaged, staged) {
  for (const file of files) {
    const u = unstaged.get(file.path);
    const s = staged.get(file.path);
    file.insertions = (u?.insertions || 0) + (s?.insertions || 0);
    file.deletions = (u?.deletions || 0) + (s?.deletions || 0);
  }
  return files;
}

/**
 * 巡检房间工作目录的 Git 状态。
 * @param {string} cwd
 */
export async function inspectRoomGitStatus(cwd) {
  const emptyResult = {
    ok: true,
    isGitRepo: false,
    repoRoot: null,
    branch: null,
    ahead: 0,
    behind: 0,
    clean: true,
    files: [],
  };

  if (!isExistingDirectory(cwd)) {
    return {
      ok: false,
      isGitRepo: false,
      repoRoot: null,
      branch: null,
      ahead: 0,
      behind: 0,
      clean: true,
      files: [],
      error: "工作目录不存在或不是目录",
    };
  }

  const top = await runGit(cwd, ["rev-parse", "--show-toplevel"]);
  if (!top.ok) {
    const msg = gitErrorMessage(top);
    if (/not a git repository/i.test(msg) || /not a repository/i.test(msg) || /not found/i.test(msg)) {
      return emptyResult;
    }
    return { ...emptyResult, ok: false, error: msg };
  }
  const repoRoot = top.stdout.trim().replace(/\r?\n/g, "");
  if (!repoRoot) return emptyResult;

  const statusRes = await runGit(cwd, ["status", "--porcelain=v1", "-b", "-uall"]);
  if (!statusRes.ok) {
    return {
      ok: false,
      isGitRepo: true,
      repoRoot,
      branch: null,
      ahead: 0,
      behind: 0,
      clean: true,
      files: [],
      error: gitErrorMessage(statusRes),
    };
  }

  const { header, files } = parsePorcelainStatus(statusRes.stdout);
  const parsedHeader = header ? parseBranchHeader(header) : { branch: null, ahead: 0, behind: 0 };

  const unstagedRes = await runGit(cwd, ["diff", "--numstat"]);
  const stagedRes = await runGit(cwd, ["diff", "--cached", "--numstat"]);

  const unstaged = parseNumstat(unstagedRes.ok ? unstagedRes.stdout : "");
  const staged = parseNumstat(stagedRes.ok ? stagedRes.stdout : "");
  mergeNumstat(files, unstaged, staged);

  return {
    ok: true,
    isGitRepo: true,
    repoRoot,
    branch: parsedHeader.branch,
    ahead: parsedHeader.ahead,
    behind: parsedHeader.behind,
    clean: files.length === 0,
    files,
  };
}

// ---------------------------------------------------------------------------
// 路径安全
// ---------------------------------------------------------------------------

function normalizeRepoRelativePath(repoRoot, filePath) {
  if (typeof filePath !== "string") {
    throw new GitDiffError("INVALID_PATH", "文件路径必须为非空字符串");
  }
  if (filePath.includes("\0")) {
    throw new GitDiffError("INVALID_PATH", "文件路径包含 NUL 字节");
  }
  const trimmed = filePath.trim();
  if (!trimmed) {
    throw new GitDiffError("INVALID_PATH", "文件路径为空");
  }
  if (/^[A-Za-z]:/.test(trimmed) || path.isAbsolute(trimmed)) {
    throw new GitDiffError("INVALID_PATH", "拒绝绝对路径");
  }
  // 反斜杠在 Windows 上传入，转为 git 使用的前斜杠
  const portable = trimmed.replace(/\\/g, "/");
  const segments = portable.split("/");
  if (segments.some((seg) => seg === "..")) {
    throw new GitDiffError("PATH_TRAVERSAL", "拒绝路径穿越");
  }
  const rootAbs = path.resolve(repoRoot);
  const targetAbs = path.resolve(rootAbs, portable);
  if (targetAbs !== rootAbs && !targetAbs.startsWith(rootAbs + path.sep)) {
    throw new GitDiffError("PATH_TRAVERSAL", "路径越界 repoRoot");
  }
  if (targetAbs === rootAbs) {
    throw new GitDiffError("INVALID_PATH", "文件路径不能指向仓库根目录");
  }
  const rel = path.relative(rootAbs, targetAbs).split(path.sep).join("/");
  return { portable, targetAbs, rel };
}

// ---------------------------------------------------------------------------
// 文件 diff
// ---------------------------------------------------------------------------

function truncateUtf8(text, maxBytes) {
  const source = String(text ?? "");
  const full = Buffer.from(source, "utf8");
  if (full.length <= maxBytes) return { text: source, truncated: false };

  // 直接在 UTF-8 字节上回退到字符边界：绝不切断多字节字符，也不丢失内容
  let end = Math.max(0, Math.floor(maxBytes));
  while (end > 0) {
    const byte = full[end];
    // UTF-8 续字节形如 10xxxxxx；若切点落在续字节上则继续回退到前一个首字节
    if ((byte & 0xc0) === 0x80) {
      end -= 1;
      continue;
    }
    break;
  }
  if (end <= 0) return { text: "", truncated: true };
  return { text: full.subarray(0, end).toString("utf8"), truncated: true };
}

async function readBinaryCheck(targetAbs) {
  let handle;
  try {
    handle = await fsp.open(targetAbs, "r");
  } catch {
    return { exists: false, binary: false, size: 0 };
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) return { exists: false, binary: false, size: 0 };
    const size = stat.size;
    const length = Math.min(BINARY_SNIFF_BYTES, size);
    const buf = Buffer.alloc(length);
    if (length > 0) await handle.read(buf, 0, length, 0);
    return { exists: true, binary: buf.includes(0), size };
  } finally {
    await handle.close().catch(() => {});
  }
}

async function readTextFile(targetAbs) {
  try {
    const content = await fsp.readFile(targetAbs, "utf8");
    return content.replace(/\r\n/g, "\n");
  } catch {
    return null;
  }
}

function buildSyntheticNewFileDiff(rel, content) {
  const normalized = String(content ?? "").replace(/\r\n/g, "\n");
  const trimmedTrailingNewline = normalized.endsWith("\n") ? normalized.slice(0, -1) : normalized;
  const lines = trimmedTrailingNewline ? trimmedTrailingNewline.split("\n") : [];
  if (lines.length === 0) {
    return {
      diff: `--- /dev/null\n+++ b/${rel}\n`,
      insertions: 0,
      deletions: 0,
    };
  }
  const body = lines.map((line) => `+${line}`).join("\n");
  const diff = `--- /dev/null\n+++ b/${rel}\n@@ -0,0 +1,${lines.length} @@\n${body}\n`;
  return { diff, insertions: lines.length, deletions: 0 };
}

/**
 * 读取单个文件的 diff。
 * @param {string} cwd
 * @param {string} filePath
 * @param {{ staged?: boolean, maxBytes?: number }} options
 */
export async function getRoomFileDiff(cwd, filePath, options = {}) {
  const staged = Boolean(options.staged);
  const maxBytes =
    Number.isFinite(options.maxBytes) && options.maxBytes > 0
      ? Math.floor(options.maxBytes)
      : DEFAULT_MAX_DIFF_BYTES;

  const fail = (error, code = "FAILED") => ({
    ok: false,
    code,
    path: typeof filePath === "string" ? filePath : "",
    staged,
    truncated: false,
    binary: false,
    diff: "",
    insertions: 0,
    deletions: 0,
    error,
  });

  if (!isExistingDirectory(cwd)) return fail("工作目录不存在或不是目录", "INVALID_CWD");
  const top = await runGit(cwd, ["rev-parse", "--show-toplevel"]);
  if (!top.ok) return fail(gitErrorMessage(top), "NOT_GIT_REPO");
  const repoRoot = top.stdout.trim().replace(/\r?\n/g, "");
  if (!repoRoot) return fail("非 Git 仓库", "NOT_GIT_REPO");

  let rel;
  let targetAbs;
  try {
    const resolved = normalizeRepoRelativePath(repoRoot, filePath);
    rel = resolved.rel;
    targetAbs = resolved.targetAbs;
  } catch (err) {
    if (err instanceof GitDiffError) return fail(err.message, err.code);
    return fail(err?.message || "路径校验失败", "INVALID_PATH");
  }

  // 校验符号链接/真实路径是否仍位于 repoRoot 内（防止经 symlink 越界）
  try {
    if (fs.existsSync(targetAbs)) {
      const realpath = fs.realpathSync.native || fs.realpathSync;
      const realTargetRaw = realpath(targetAbs);
      const realRootRaw = realpath(repoRoot);
      const realTarget = process.platform === "win32" ? realTargetRaw.toLowerCase() : realTargetRaw;
      const realRoot = process.platform === "win32" ? realRootRaw.toLowerCase() : realRootRaw;
      if (realTarget !== realRoot && !realTarget.startsWith(realRoot + path.sep)) {
        return fail("路径越界 repoRoot", "PATH_TRAVERSAL");
      }
    }
  } catch {
    // 读取 realpath 失败时按普通路径继续
  }

  const args = ["diff", "--no-color"];
  if (staged) args.push("--cached");
  args.push("--", rel);

  const diffRes = await runGit(cwd, args);
  if (!diffRes.ok) return fail(gitErrorMessage(diffRes), "GIT_DIFF_FAILED");
  let diff = diffRes.stdout;

  // 收集增删行数（来自 numstat）
  const numArgs = ["diff", "--numstat"];
  if (staged) numArgs.push("--cached");
  numArgs.push("--", rel);
  const numRes = await runGit(cwd, numArgs);
  let insertions = 0;
  let deletions = 0;
  if (numRes.ok) {
    const stats = parseNumstat(numRes.stdout).get(rel);
    if (stats) {
      insertions = stats.insertions;
      deletions = stats.deletions;
    }
  }

  let binary = /^Binary files .+ differ$/m.test(diff) || /^GIT binary patch$/m.test(diff);

  // 未跟踪文件（git diff 为空且磁盘文件存在）→ 合成 unified diff
  if (!diff && !staged) {
    const probe = await readBinaryCheck(targetAbs);
    if (!probe.exists) {
      return fail("文件不存在", "NOT_FOUND");
    }
    if (probe.binary) {
      binary = true;
      return {
        ok: true,
        path: rel,
        staged,
        truncated: false,
        binary: true,
        diff: "",
        insertions: 0,
        deletions: 0,
      };
    }
    const content = await readTextFile(targetAbs);
    if (content === null) return fail("无法读取文件", "READ_FAILED");
    const synthetic = buildSyntheticNewFileDiff(rel, content);
    diff = synthetic.diff;
    insertions = synthetic.insertions;
    deletions = synthetic.deletions;
  }

  if (binary) {
    return {
      ok: true,
      path: rel,
      staged,
      truncated: false,
      binary: true,
      diff: "",
      insertions,
      deletions,
    };
  }

  const { text, truncated } = truncateUtf8(diff, maxBytes);
  return {
    ok: true,
    path: rel,
    staged,
    truncated,
    binary: false,
    diff: text,
    insertions,
    deletions,
  };
}

// ---------------------------------------------------------------------------
// 提交
// ---------------------------------------------------------------------------

function isValidRepoRelative(repoRoot, filePath) {
  if (typeof filePath !== "string") return null;
  const trimmed = filePath.trim();
  if (!trimmed || trimmed.includes("\0")) return null;
  if (/^[A-Za-z]:/.test(trimmed) || path.isAbsolute(trimmed)) return null;
  const portable = trimmed.replace(/\\/g, "/");
  if (portable.split("/").some((seg) => seg === "..")) return null;
  const rootAbs = path.resolve(repoRoot);
  const targetAbs = path.resolve(rootAbs, portable);
  if (targetAbs === rootAbs || !targetAbs.startsWith(rootAbs + path.sep)) return null;
  return path.relative(rootAbs, targetAbs).split(path.sep).join("/");
}

/**
 * 提交房间工作目录的改动。
 * @param {string} cwd
 * @param {{ message?: string, files?: string[] | null }} options
 */
export async function commitRoomChanges(cwd, options = {}) {
  const fail = (error, code = "FAILED") => ({
    ok: false,
    code,
    commitHash: null,
    summary: "",
    filesCommitted: [],
    error,
  });

  if (!isExistingDirectory(cwd)) return fail("工作目录不存在或不是目录", "INVALID_CWD");

  const rawMessage = typeof options.message === "string" ? options.message : "";
  const message = rawMessage.trim();
  if (!message) return fail("提交信息不能为空", "EMPTY_MESSAGE");
  if (message.length > COMMIT_MESSAGE_MAX_CHARS) {
    return fail(`提交信息不能超过 ${COMMIT_MESSAGE_MAX_CHARS} 个字符`, "MESSAGE_TOO_LONG");
  }

  const top = await runGit(cwd, ["rev-parse", "--show-toplevel"]);
  if (!top.ok) return fail(gitErrorMessage(top), "NOT_GIT_REPO");
  const repoRoot = top.stdout.trim().replace(/\r?\n/g, "");
  if (!repoRoot) return fail("非 Git 仓库", "NOT_GIT_REPO");

  // 先看是否有可提交内容（含已暂存与未暂存/未跟踪）
  const beforeStatus = await runGit(repoRoot, ["status", "--porcelain=v1", "-uall"]);
  if (!beforeStatus.ok) return fail(gitErrorMessage(beforeStatus), "STATUS_FAILED");
  const hasAnyChanges = beforeStatus.stdout.split(/\r?\n/).some((line) => line.trim() !== "");
  const stagedCheck = await runGit(repoRoot, ["diff", "--cached", "--quiet"]);
  const hasStaged = !stagedCheck.ok;
  if (!hasAnyChanges) return fail("没有可提交的改动", "NOTHING_TO_COMMIT");

  const files = options.files;
  if (Array.isArray(files) && files.length > 0) {
    const rels = [];
    for (const item of files) {
      const rel = isValidRepoRelative(repoRoot, item);
      if (!rel) return fail(`非法文件路径：${String(item)}`, "INVALID_PATH");
      rels.push(rel);
    }
    const addRes = await runGit(repoRoot, ["add", "--", ...rels]);
    if (!addRes.ok) return fail(gitErrorMessage(addRes), "GIT_ADD_FAILED");
  } else if (!hasStaged || hasAnyChanges) {
    const addRes = await runGit(repoRoot, ["add", "-A"]);
    if (!addRes.ok) return fail(gitErrorMessage(addRes), "GIT_ADD_FAILED");
  }

  const afterStaged = await runGit(repoRoot, ["diff", "--cached", "--quiet"]);
  if (afterStaged.ok) return fail("没有可提交的改动", "NOTHING_TO_COMMIT");

  // 严禁 --no-verify 与 --amend
  const commitRes = await runGit(repoRoot, ["commit", "-m", message]);
  if (!commitRes.ok) return fail(gitErrorMessage(commitRes), "GIT_COMMIT_FAILED");

  const hashRes = await runGit(repoRoot, ["rev-parse", "--short", "HEAD"]);
  const commitHash = hashRes.ok ? hashRes.stdout.trim() : "";

  const summaryRes = await runGit(repoRoot, ["show", "--stat", "--format=%s", "--name-only", "HEAD"]);
  const summary = summaryRes.ok ? summaryRes.stdout.trim() : "";

  const namesRes = await runGit(repoRoot, ["show", "--name-only", "--format=", "HEAD"]);
  const filesCommitted = namesRes.ok
    ? namesRes.stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean)
    : [];

  return {
    ok: true,
    commitHash,
    summary,
    filesCommitted,
    error: undefined,
  };
}

// ---------------------------------------------------------------------------
// 复审提示词
// ---------------------------------------------------------------------------

function defaultReviewPrompt({ roomName, branch, filePath, diff, targetAlias }) {
  const clipped = String(diff ?? "").slice(0, PROMPT_DIFF_MAX_CHARS);
  const alias = String(targetAlias ?? "").trim();
  const lines = [];
  if (alias) lines.push(`${alias} 请复审以下改动：`);
  else lines.push("请复审以下改动：");
  if (roomName) lines.push(`- 房间：${roomName}`);
  if (branch) lines.push(`- 分支：${branch}`);
  if (filePath) lines.push(`- 文件：${filePath}`);
  lines.push("```diff");
  lines.push(clipped);
  lines.push("```");
  lines.push("请重点检查正确性、回归风险与安全边界，并给出明确结论与修改建议。");
  return lines.join("\n");
}

export function buildDiffReviewPrompt({
  roomName = "",
  branch = "",
  filePath = "",
  diff = "",
  targetAlias = "",
} = {}) {
  return defaultReviewPrompt({ roomName, branch, filePath, diff, targetAlias });
}

export default {
  GitDiffError,
  inspectRoomGitStatus,
  getRoomFileDiff,
  commitRoomChanges,
  buildDiffReviewPrompt,
};
