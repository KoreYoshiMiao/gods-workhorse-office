/**
 * worktree.mjs — Git Worktree 隔离与合并归档引擎（v0.2 P2A）
 *
 * 设计约束：
 *  - 纯 Node ESM，Node >= 22，零外部依赖；
 *  - 一律 child_process.execFile(git, [...], { timeout: 15000, maxBuffer: 4 * 1024 * 1024, windowsHide: true })；
 *  - 严禁拼接 shell 字符串（不经过 shell，参数以数组传入）；
 *  - 永不操作 repoRoot 本身；所有 worktree 操作前必须核对 `git worktree list --porcelain` 注册表。
 */

import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const GIT_EXEC_TIMEOUT_MS = 15_000;
const GIT_MAX_BUFFER = 4 * 1024 * 1024;
const SLUG_MAX = 40;

export const DEFAULT_WORKTREES_ROOT =
  process.env.AGENTHUB_WORKTREES_DIR || path.join(os.homedir(), ".agenthub-mesh", "worktrees");

export class WorktreeError extends Error {
  constructor(message, { code = "WORKTREE_ERROR", statusCode = 400 } = {}) {
    super(message);
    this.name = "WorktreeError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

// ---------------------------------------------------------------------------
// 执行器
// ---------------------------------------------------------------------------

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

function hasHeadCommit(repoRoot) {
  return runGit(repoRoot, ["rev-parse", "--verify", "--quiet", "HEAD"]).then((res) => res.ok);
}

// ---------------------------------------------------------------------------
// worktree 注册表解析
// ---------------------------------------------------------------------------

/**
 * 解析 `git worktree list --porcelain` 输出。
 * 返回 [{ path, head, branch, bare, detached, locked, prunable }]
 */
export function parseWorktreeList(stdout) {
  const entries = [];
  let current = null;
  const lines = String(stdout ?? "").split(/\r?\n/);
  const flush = () => {
    if (!current) return;
    entries.push({
      path: current.path ? current.path.replace(/^file:\/\//i, "") : null,
      head: current.head || null,
      branch: current.branch || null,
      bare: Boolean(current.bare),
      detached: Boolean(current.detached),
      locked: Boolean(current.locked),
      prunable: Boolean(current.prunable),
    });
    current = null;
  };
  for (const line of lines) {
    if (!line.trim()) {
      flush();
      continue;
    }
    if (line.startsWith("worktree ")) {
      flush();
      current = { path: line.slice("worktree ".length).trim() };
      continue;
    }
    if (!current) continue;
    if (line.startsWith("HEAD ")) current.head = line.slice("HEAD ".length).trim();
    else if (line.startsWith("branch ")) {
      const ref = line.slice("branch ".length).trim();
      current.branch = ref.replace(/^refs\/heads\//, "");
    } else if (line === "detached") current.detached = true;
    else if (line === "bare") current.bare = true;
    else if (line.startsWith("locked")) current.locked = true;
    else if (line.startsWith("prunable")) current.prunable = true;
  }
  flush();
  return entries;
}

/** Resolve symlinks and Windows 8.3 short paths (walking up for missing leaf paths). */
function canonicalPath(p) {
  if (!p) return "";
  const abs = path.resolve(String(p).trim());
  const realpath = fs.realpathSync.native || fs.realpathSync;
  try {
    return realpath(abs);
  } catch {
    const tail = [];
    let cur = abs;
    while (true) {
      const parent = path.dirname(cur);
      if (parent === cur) return abs;
      tail.unshift(path.basename(cur));
      cur = parent;
      try {
        return path.join(realpath(cur), ...tail);
      } catch {
        // walk up to nearest existing ancestor
      }
    }
  }
}

/** Normalize a filesystem path for comparison across Windows slash styles. */
function normalizePath(p) {
  if (!p) return "";
  const canon = canonicalPath(p);
  return process.platform === "win32" ? canon.toLowerCase() : canon;
}

function samePath(a, b) {
  if (!a || !b) return false;
  return normalizePath(a) === normalizePath(b);
}

function findRegisteredWorktree(entries, worktreePath) {
  return entries.find((entry) => samePath(entry.path, worktreePath)) || null;
}

async function listWorktrees(repoRoot) {
  const res = await runGit(repoRoot, ["worktree", "list", "--porcelain"]);
  if (!res.ok) return { ok: false, error: gitErrorMessage(res), worktrees: [] };
  return { ok: true, worktrees: parseWorktreeList(res.stdout) };
}

// ---------------------------------------------------------------------------
// 工具函数
// ---------------------------------------------------------------------------

function slugify(value, fallback) {
  const raw = String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  const slug = raw.slice(0, SLUG_MAX).replace(/^-+|-+$/g, "");
  return slug || fallback;
}

function randomSuffix(bytes = 4) {
  return randomBytes(bytes).toString("hex").slice(0, 6);
}

/**
 * 校验自定义分支名：/^[A-Za-z0-9._/-]{1,80}$/，不含 `..`，不以 `/` 或 `-` 开头，
 * 不以 `.lock` 结尾，且不含空路径段。
 */
export function validateBranchName(branchName) {
  if (typeof branchName !== "string") {
    return { ok: false, error: "branchName 必须是字符串" };
  }
  const name = branchName.trim();
  if (!name) return { ok: false, error: "branchName 不能为空" };
  if (!/^[A-Za-z0-9._/-]{1,80}$/.test(name)) {
    return { ok: false, error: "branchName 只能包含字母、数字、点、下划线、斜杠、连字符（1-80 位）" };
  }
  if (name.includes("..")) return { ok: false, error: "branchName 不能包含 `..`" };
  if (name.startsWith("-") || name.startsWith("/")) {
    return { ok: false, error: "branchName 不能以 `-` 或 `/` 开头" };
  }
  if (name.endsWith(".lock")) return { ok: false, error: "branchName 不能以 `.lock` 结尾" };
  if (name.split("/").some((seg) => !seg)) {
    return { ok: false, error: "branchName 不能包含连续或空路径段" };
  }
  if (name.includes("@{") || name === "@") {
    return { ok: false, error: "branchName 不能包含 `@{`" };
  }
  return { ok: true, name };
}

function parseStatusPaths(stdout) {
  return String(stdout ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

/**
 * 在 `merge --abort` 后兜底把工作区恢复成“干净的 HEAD 状态”。
 *
 * 说明：正常 abort 后工作区已与 HEAD 一致（在 core.autocrlf=true 下文件可能是 CRLF，
 * 但 git status 仍判为干净）。仅当 status 非空时才尝试 checkout-index 重写；
 * 不做字节级改写，避免破坏 autocrlf 的 eol 归一化语义。
 */
async function restoreCleanWorktree(repoRoot) {
  await runGit(repoRoot, ["checkout-index", "-a", "-f"]);
  const leftover = await runGit(repoRoot, ["status", "--porcelain"]);
  if (leftover.ok && parseStatusPaths(leftover.stdout).length > 0) {
    await runGit(repoRoot, ["reset", "--hard", "HEAD"]);
  }
}

/** 让同一随机后缀循环重试，避免分支名撞车。 */
async function resolveUniqueBranch(repoRoot, { explicitBranch, nameSlug }) {
  if (explicitBranch) {
    const check = validateBranchName(explicitBranch);
    if (!check.ok) return { ok: false, error: check.error };
    const exists = await runGit(repoRoot, ["show-ref", "--verify", "--quiet", `refs/heads/${check.name}`]);
    if (exists.ok) {
      return { ok: false, error: `分支已存在: ${check.name}` };
    }
    return { ok: true, branch: check.name };
  }
  for (let i = 0; i < 5; i += 1) {
    const candidate = `office/${nameSlug}-${randomSuffix()}`.slice(0, 80);
    const exists = await runGit(repoRoot, ["show-ref", "--verify", "--quiet", `refs/heads/${candidate}`]);
    if (!exists.ok) return { ok: true, branch: candidate };
  }
  return { ok: false, error: "无法生成唯一分支名，请重试" };
}

function baseDateStamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
}

// ---------------------------------------------------------------------------
// 能力探针
// ---------------------------------------------------------------------------

/**
 * 探测一个目录是不是 git 仓库，并返回当前状态与已注册 worktree 列表。
 */
export async function probeGitRepo(cwd) {
  const empty = {
    ok: true,
    isGitRepo: false,
    repoRoot: null,
    branch: null,
    dirty: false,
    hasHeadCommit: false,
    worktrees: [],
  };
  if (!isExistingDirectory(cwd)) {
    return { ...empty, ok: false, error: "工作目录不存在或不是目录" };
  }

  const top = await runGit(cwd, ["rev-parse", "--show-toplevel"]);
  if (!top.ok) {
    const msg = gitErrorMessage(top);
    if (/not a git repository/i.test(msg) || /not a repository/i.test(msg)) {
      return empty;
    }
    return { ...empty, ok: false, error: msg };
  }
  const rawRoot = top.stdout.trim().replace(/\r?\n/g, "");
  if (!rawRoot) return empty;
  const repoRoot = canonicalPath(rawRoot);

  const branchRes = await runGit(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const branch = branchRes.ok ? branchRes.stdout.trim() : null;
  const statusRes = await runGit(cwd, ["status", "--porcelain"]);
  const dirty = statusRes.ok ? parseStatusPaths(statusRes.stdout).length > 0 : false;
  const hasHead = await hasHeadCommit(repoRoot);
  const listed = await listWorktrees(repoRoot);
  const worktrees = listed.worktrees.map((entry, index) => ({
    path: entry.path,
    head: entry.head,
    branch: entry.branch,
    isMain: index === 0,
  }));

  return {
    ok: true,
    isGitRepo: true,
    repoRoot,
    branch: branch || null,
    dirty,
    hasHeadCommit: hasHead,
    worktrees,
  };
}

// ---------------------------------------------------------------------------
// 创建
// ---------------------------------------------------------------------------

/**
 * 为房间创建一个隔离 worktree + 独立分支。
 * 返回 { ok, worktree: { repoRoot, worktreePath, branch, baseBranch, createdAt, status } }。
 */
export async function createRoomWorktree({
  sourceCwd,
  roomName,
  branchName = null,
  baseBranch = null,
  worktreesRoot = DEFAULT_WORKTREES_ROOT,
} = {}) {
  const probe = await probeGitRepo(sourceCwd);
  if (!probe.ok) {
    return { ok: false, error: probe.error || "源目录不可用" };
  }
  if (!probe.isGitRepo) {
    return { ok: false, error: "源目录不是 git 仓库" };
  }
  if (!probe.hasHeadCommit) {
    return { ok: false, error: "仓库至少需要 1 次 commit 才能创建 worktree" };
  }

  const repoRoot = probe.repoRoot;
  const nameSlug = slugify(roomName, "room");
  const repoSlug = slugify(path.basename(repoRoot), "repo");
  const resolvedRoot = canonicalPath(String(worktreesRoot || DEFAULT_WORKTREES_ROOT));
  const worktreePath = path.join(resolvedRoot, repoSlug, nameSlug);

  if (samePath(worktreePath, repoRoot)) {
    return { ok: false, error: "worktree 路径不能与仓库根目录相同" };
  }
  if (isExistingDirectory(worktreePath)) {
    return { ok: false, error: `worktree 目录已存在: ${worktreePath}` };
  }

  const branchResult = await resolveUniqueBranch(repoRoot, {
    explicitBranch: branchName,
    nameSlug: `${nameSlug}-${baseDateStamp().slice(4)}`,
  });
  if (!branchResult.ok) {
    return { ok: false, error: branchResult.error };
  }

  const baseRef = baseBranch || probe.branch || "HEAD";
  const baseCheck = await runGit(repoRoot, ["rev-parse", "--verify", "--quiet", `${baseRef}^{commit}`]);
  if (!baseCheck.ok) {
    return { ok: false, error: `base 分支不存在或有误: ${baseRef}` };
  }

  fs.mkdirSync(path.dirname(worktreePath), { recursive: true });

  const addRes = await runGit(repoRoot, [
    "worktree",
    "add",
    "-b",
    branchResult.branch,
    worktreePath,
    baseRef,
  ]);
  if (!addRes.ok) {
    return { ok: false, error: gitErrorMessage(addRes) };
  }

  const worktree = {
    repoRoot,
    worktreePath: canonicalPath(worktreePath),
    branch: branchResult.branch,
    baseBranch: baseRef,
    createdAt: new Date().toISOString(),
    status: "active",
  };
  return { ok: true, worktree };
}

// ---------------------------------------------------------------------------
// 巡检
// ---------------------------------------------------------------------------

/**
 * 巡检 worktree 状态：存在性、注册表归属、脏文件、相对 baseBranch 的前后距离。
 */
export async function inspectRoomWorktree(worktreeMeta) {
  const meta = worktreeMeta && typeof worktreeMeta === "object" ? worktreeMeta : null;
  if (!meta || !meta.worktreePath || !meta.repoRoot) {
    return {
      ok: false,
      exists: false,
      repoRoot: null,
      worktreePath: null,
      branch: null,
      baseBranch: null,
      dirty: false,
      dirtyCount: 0,
      ahead: 0,
      behind: 0,
      status: "unknown",
      error: "缺少 worktree 元数据",
    };
  }

  const worktreePath = meta.worktreePath;
  const repoRoot = meta.repoRoot;
  const baseBranch = meta.baseBranch || null;
  const exists = isExistingDirectory(worktreePath);

  const listed = await listWorktrees(repoRoot);
  const registered = listed.ok ? findRegisteredWorktree(listed.worktrees, worktreePath) : null;

  if (!exists || !registered) {
    return {
      ok: true,
      exists: false,
      repoRoot,
      worktreePath,
      branch: meta.branch || null,
      baseBranch,
      dirty: false,
      dirtyCount: 0,
      ahead: 0,
      behind: 0,
      status: "removed",
    };
  }

  const headBranchRes = await runGit(worktreePath, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const branch = (headBranchRes.ok ? headBranchRes.stdout.trim() : "") || registered.branch || meta.branch || null;

  const statusRes = await runGit(worktreePath, ["status", "--porcelain"]);
  const dirtyPaths = statusRes.ok ? parseStatusPaths(statusRes.stdout) : [];
  const dirty = dirtyPaths.length > 0;

  let ahead = 0;
  let behind = 0;
  if (branch && baseBranch && branch !== baseBranch) {
    const rangeRes = await runGit(repoRoot, [
      "rev-list",
      "--left-right",
      "--count",
      `${baseBranch}...${branch}`,
    ]);
    if (rangeRes.ok) {
      const parts = rangeRes.stdout.trim().split(/\s+/);
      behind = Number(parts[0]) || 0;
      ahead = Number(parts[1]) || 0;
    }
  }

  return {
    ok: true,
    exists: true,
    repoRoot,
    worktreePath,
    branch,
    baseBranch,
    dirty,
    dirtyCount: dirtyPaths.length,
    ahead,
    behind,
    status: meta.status || "active",
  };
}

// ---------------------------------------------------------------------------
// 合并
// ---------------------------------------------------------------------------

/**
 * 把 worktree 分支合回主仓目标分支。
 *
 * 安全铁律：
 *  1) worktreePath 必须存在且注册在 `git worktree list --porcelain`；
 *  2) worktree 脏且未允许自动提交 -> WORKTREE_DIRTY；
 *  3) 允许自动提交时执行 add -A + commit（绝不 --no-verify / --amend）；
 *  4) 主仓脏 -> MAIN_REPO_DIRTY；
 *  5) 检出目标分支后 `git merge --no-ff`；
 *  6) 冲突立即 `merge --abort` 保持主仓干净 -> MERGE_CONFLICT；
 *  7) 成功后按选项清理 worktree / 分支。
 */
export async function mergeRoomWorktree(
  worktreeMeta,
  {
    targetBranch = null,
    commitMessage = null,
    autoCommitDirty = false,
    deleteBranch = true,
    removeWorktree = true,
  } = {}
) {
  const meta = worktreeMeta && typeof worktreeMeta === "object" ? worktreeMeta : null;
  const fail = (code, error, extra = {}) => ({ ok: false, merged: false, code, error, ...extra });

  if (!meta || !meta.worktreePath || !meta.repoRoot) {
    return fail("INVALID_METADATA", "缺少 worktree 元数据");
  }
  const { repoRoot, worktreePath } = meta;
  const branch = meta.branch || null;
  const lastMerged = {
    merged: false,
    mergeCommit: null,
    targetBranch: extraTarget(meta, targetBranch),
    branch,
    worktreeRemoved: false,
    branchDeleted: false,
  };

  if (!branch) return fail("INVALID_METADATA", "缺少 worktree 分支名");

  // 1) 存在性 + 注册表校验
  if (!isExistingDirectory(worktreePath)) {
    return fail("WORKTREE_MISSING", `worktree 目录不存在: ${worktreePath}`);
  }
  if (samePath(worktreePath, repoRoot)) {
    return fail("WORKTREE_IS_REPO_ROOT", "拒绝操作仓库根目录本身");
  }
  const listed = await listWorktrees(repoRoot);
  if (!listed.ok) {
    return fail("REPO_UNAVAILABLE", listed.error || "无法读取仓库 worktree 列表");
  }
  if (!findRegisteredWorktree(listed.worktrees, worktreePath)) {
    return fail("WORKTREE_NOT_REGISTERED", "目标目录未注册为 git worktree");
  }

  // 2) 脏检查
  const statusRes = await runGit(worktreePath, ["status", "--porcelain"]);
  if (!statusRes.ok) {
    return fail("STATUS_FAILED", gitErrorMessage(statusRes));
  }
  const dirtyCount = parseStatusPaths(statusRes.stdout).length;
  if (dirtyCount > 0 && !autoCommitDirty) {
    return fail("WORKTREE_DIRTY", `worktree 有 ${dirtyCount} 个未提交改动`, { dirtyCount });
  }

  // 3) 自动提交
  if (dirtyCount > 0) {
    const addRes = await runGit(worktreePath, ["add", "-A"]);
    if (!addRes.ok) {
      return fail("AUTO_COMMIT_FAILED", gitErrorMessage(addRes), { dirtyCount });
    }
    // commitMessage 只用于自动提交；merge 提交信息始终单独生成，避免两者混淆。
    const msg = commitMessage || `chore: room worktree auto-commit (${branch})`;
    const commitRes = await runGit(worktreePath, ["commit", "-m", msg]);
    if (!commitRes.ok) {
      return fail("AUTO_COMMIT_FAILED", gitErrorMessage(commitRes), { dirtyCount });
    }
  }

  // 4) 主仓脏检查
  const mainStatus = await runGit(repoRoot, ["status", "--porcelain"]);
  if (!mainStatus.ok) {
    return fail("STATUS_FAILED", gitErrorMessage(mainStatus));
  }
  if (parseStatusPaths(mainStatus.stdout).length > 0) {
    return fail("MAIN_REPO_DIRTY", "主仓存在未提交改动，拒绝合并");
  }

  // 5) 检出目标分支 + 合并
  const mergeTarget = targetBranch || meta.baseBranch || "main";
  const coRes = await runGit(repoRoot, ["checkout", mergeTarget]);
  if (!coRes.ok) {
    return fail("CHECKOUT_FAILED", gitErrorMessage(coRes), { ...lastMerged, targetBranch: mergeTarget });
  }

  // 合并提交信息与自动提交信息分开：commitMessage 只作用于自动提交，merge 消息独立生成。
  const message = `Merge branch '${branch}' into ${mergeTarget}`;
  const mergeRes = await runGit(repoRoot, ["merge", "--no-ff", branch, "-m", message]);
  if (!mergeRes.ok) {
    const conflictOutput = [mergeRes.stdout, mergeRes.stderr].filter(Boolean).join("\n").trim();
    // 6) 立即 abort；若工作区仍残留（如 core.autocrlf 把换行归一化后又被写回），
    //    逐文件按索引 blob 的原始字节重写工作区（不经过 eol 转换），保证 status 干净。
    await runGit(repoRoot, ["merge", "--abort"]);
    const leftover = await runGit(repoRoot, ["status", "--porcelain"]);
    if (leftover.ok && parseStatusPaths(leftover.stdout).length > 0) {
      await restoreCleanWorktree(repoRoot);
    }
    const isConflict = /CONFLICT|conflict/i.test(conflictOutput);
    return fail(
      isConflict ? "MERGE_CONFLICT" : "MERGE_FAILED",
      isConflict ? "合并冲突，已自动 abort 并保持主仓干净" : `合并失败: ${conflictOutput || gitErrorMessage(mergeRes)}`,
      { ...lastMerged, targetBranch: mergeTarget, conflictOutput }
    );
  }

  // 7) 记录合并点 + 清理
  const headRes = await runGit(repoRoot, ["rev-parse", "--short", "HEAD"]);
  const mergeCommit = headRes.ok ? headRes.stdout.trim() : null;

  let cleanup = { worktreeRemoved: false, branchDeleted: false };
  if (removeWorktree) {
    const removed = await removeRoomWorktree(
      { ...meta, branch },
      { deleteBranch, force: false }
    );
    cleanup = {
      worktreeRemoved: Boolean(removed.worktreeRemoved),
      branchDeleted: Boolean(removed.branchDeleted),
    };
  }

  return {
    ok: true,
    merged: true,
    mergeCommit,
    targetBranch: mergeTarget,
    branch,
    worktreeRemoved: cleanup.worktreeRemoved,
    branchDeleted: cleanup.branchDeleted,
  };
}

function extraTarget(meta, targetBranch) {
  return targetBranch || meta?.baseBranch || null;
}

// ---------------------------------------------------------------------------
// 删除
// ---------------------------------------------------------------------------

/**
 * 删除已注册的 worktree，可选删除对应分支。
 * 拒绝删除 repoRoot 本身。
 */
export async function removeRoomWorktree(
  worktreeMeta,
  { deleteBranch = false, force = false } = {}
) {
  const meta = worktreeMeta && typeof worktreeMeta === "object" ? worktreeMeta : null;
  const fail = (code, error) => ({
    ok: false,
    worktreeRemoved: false,
    branchDeleted: false,
    code,
    error,
  });
  if (!meta || !meta.worktreePath) {
    return fail("INVALID_METADATA", "缺少 worktree 元数据");
  }
  const { repoRoot, worktreePath, branch } = meta;
  if (!repoRoot) return fail("INVALID_METADATA", "缺少 repoRoot");

  if (samePath(worktreePath, repoRoot)) {
    return fail("WORKTREE_IS_REPO_ROOT", "拒绝删除仓库根目录本身");
  }

  const listed = await listWorktrees(repoRoot);
  if (!listed.ok) {
    return fail("REPO_UNAVAILABLE", listed.error || "无法读取仓库 worktree 列表");
  }
  const registered = findRegisteredWorktree(listed.worktrees, worktreePath);

  let worktreeRemoved = false;
  if (isExistingDirectory(worktreePath) || registered) {
    if (!registered) {
      return fail("WORKTREE_NOT_REGISTERED", "目标目录不是已注册的 git worktree");
    }
    const args = ["worktree", "remove"];
    if (force) args.push("--force");
    args.push(worktreePath);
    const removeRes = await runGit(repoRoot, args);
    if (!removeRes.ok) {
      return fail("WORKTREE_REMOVE_FAILED", gitErrorMessage(removeRes));
    }
    worktreeRemoved = true;
  }

  await runGit(repoRoot, ["worktree", "prune"]);

  let branchDeleted = false;
  if (deleteBranch && branch) {
    const delRes = await runGit(repoRoot, ["branch", force ? "-D" : "-d", branch]);
    if (!delRes.ok) {
      return {
        ok: false,
        worktreeRemoved,
        branchDeleted: false,
        code: "BRANCH_DELETE_FAILED",
        error: gitErrorMessage(delRes),
      };
    }
    branchDeleted = true;
  }

  return { ok: true, worktreeRemoved, branchDeleted };
}

export default {
  DEFAULT_WORKTREES_ROOT,
  WorktreeError,
  parseWorktreeList,
  validateBranchName,
  probeGitRepo,
  createRoomWorktree,
  inspectRoomWorktree,
  mergeRoomWorktree,
  removeRoomWorktree,
};
