import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  DEFAULT_WORKTREES_ROOT,
  WorktreeError,
  createRoomWorktree,
  inspectRoomWorktree,
  mergeRoomWorktree,
  parseWorktreeList,
  probeGitRepo,
  removeRoomWorktree,
  validateBranchName,
} from "../lib/worktree.mjs";

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "agenthub-test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "agenthub-test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
};

function git(cwd, ...args) {
  return execFileSync("git", args, {
    cwd,
    env: GIT_ENV,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function initRepo(dir) {
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "agenthub-test");
  git(dir, "config", "user.email", "test@example.invalid");
  git(dir, "config", "commit.gpgsign", "false");
}

function commitFile(dir, name, content, message = "chore: seed") {
  fs.writeFileSync(path.join(dir, name), content);
  git(dir, "add", name);
  git(dir, "commit", "-q", "-m", message);
}

function withTempDir(fn) {
  return async () => {
    const realpath = fs.realpathSync.native || fs.realpathSync;
    const dir = realpath(fs.mkdtempSync(path.join(os.tmpdir(), "agenthub-worktree-test-")));
    try {
      await fn(dir);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

test(
  "probeGitRepo reports non-git directory and missing directory gracefully",
  withTempDir(async (dir) => {
    const plain = path.join(dir, "plain");
    fs.mkdirSync(plain);
    const notRepo = await probeGitRepo(plain);
    assert.equal(notRepo.ok, true);
    assert.equal(notRepo.isGitRepo, false);
    assert.equal(notRepo.repoRoot, null);

    const missing = await probeGitRepo(path.join(dir, "missing"));
    assert.equal(missing.ok, false);
    assert.ok(missing.error);
  })
);

test(
  "createRoomWorktree rejects a repo with no commits",
  withTempDir(async (dir) => {
    const repo = path.join(dir, "empty-repo");
    fs.mkdirSync(repo);
    initRepo(repo);

    const res = await createRoomWorktree({
      sourceCwd: repo,
      roomName: "空仓测试",
      worktreesRoot: path.join(dir, "wt"),
    });
    assert.equal(res.ok, false);
    assert.match(res.error, /commit/i);

    const probe = await probeGitRepo(repo);
    assert.equal(probe.isGitRepo, true);
    assert.equal(probe.hasHeadCommit, false);
  })
);

test(
  "validateBranchName accepts safe names and rejects dangerous ones",
  () => {
    assert.equal(validateBranchName("office/demo-abc123").ok, true);
    assert.equal(validateBranchName("feature_1.2/x").ok, true);

    for (const bad of [
      "",
      "-leading",
      "a..b",
      "x.lock",
      "has space",
      "semi;colon",
      "a//b",
      "too" + "x".repeat(90),
    ]) {
      assert.equal(validateBranchName(bad).ok, false, `should reject ${JSON.stringify(bad)}`);
    }
  }
);

test(
  "createRoomWorktree creates branch + worktree, and inspect reports clean state",
  withTempDir(async (dir) => {
    const repo = path.join(dir, "repo");
    fs.mkdirSync(repo);
    initRepo(repo);
    commitFile(repo, "a.txt", "one\n", "init");
    const wtRoot = path.join(dir, "worktrees");

    const created = await createRoomWorktree({
      sourceCwd: repo,
      roomName: "隔离任务 A",
      worktreesRoot: wtRoot,
    });
    assert.equal(created.ok, true);
    const { worktree } = created;
    assert.ok(path.resolve(worktree.repoRoot).toLowerCase() === path.resolve(repo).toLowerCase());
    assert.equal(worktree.status, "active");
    assert.match(worktree.branch, /^office\/.+-\w{6}$/);
    assert.equal(worktree.baseBranch, "main");
    assert.ok(fs.existsSync(path.join(worktree.worktreePath, "a.txt")));

    const probe = await probeGitRepo(repo);
    assert.equal(probe.isGitRepo, true);
    assert.equal(probe.hasHeadCommit, true);
    assert.ok(
      probe.worktrees.some(
        (w) =>
          path.resolve(w.path).toLowerCase() === path.resolve(worktree.worktreePath).toLowerCase() &&
          w.branch === worktree.branch
      )
    );

    const inspected = await inspectRoomWorktree(worktree);
    assert.equal(inspected.ok, true);
    assert.equal(inspected.exists, true);
    assert.equal(inspected.dirty, false);
    assert.equal(inspected.dirtyCount, 0);
    assert.equal(inspected.ahead, 0);
    assert.equal(inspected.behind, 0);

    // Custom branch name is honored, duplicate is rejected.
    const custom = await createRoomWorktree({
      sourceCwd: repo,
      roomName: "自定义分支",
      branchName: "office/custom-1",
      worktreesRoot: wtRoot,
    });
    assert.equal(custom.ok, true);
    assert.equal(custom.worktree.branch, "office/custom-1");

    const dup = await createRoomWorktree({
      sourceCwd: repo,
      roomName: "重复分支",
      branchName: "office/custom-1",
      worktreesRoot: wtRoot,
    });
    assert.equal(dup.ok, false);
    assert.match(dup.error, /已存在/);

    const badBranch = await createRoomWorktree({
      sourceCwd: repo,
      roomName: "非法分支",
      branchName: "-bad..name",
      worktreesRoot: wtRoot,
    });
    assert.equal(badBranch.ok, false);
  })
);

test(
  "merge blocks dirty worktree unless autoCommitDirty, and merges clean then cleans up",
  withTempDir(async (dir) => {
    const repo = path.join(dir, "repo");
    fs.mkdirSync(repo);
    initRepo(repo);
    commitFile(repo, "a.txt", "one\n", "init");
    const wtRoot = path.join(dir, "worktrees");

    const { worktree } = await createRoomWorktree({
      sourceCwd: repo,
      roomName: "脏工作区任务",
      worktreesRoot: wtRoot,
    });

    fs.writeFileSync(path.join(worktree.worktreePath, "a.txt"), "changed\n");
    fs.writeFileSync(path.join(worktree.worktreePath, "new.txt"), "untracked\n");

    const blocked = await mergeRoomWorktree(worktree);
    assert.equal(blocked.ok, false);
    assert.equal(blocked.code, "WORKTREE_DIRTY");
    assert.equal(blocked.dirtyCount, 2);

    const merged = await mergeRoomWorktree(worktree, {
      autoCommitDirty: true,
      commitMessage: "feat: auto commit room changes",
      deleteBranch: true,
      removeWorktree: true,
    });
    assert.equal(merged.ok, true);
    assert.equal(merged.merged, true);
    assert.ok(merged.mergeCommit);
    assert.equal(merged.targetBranch, "main");
    assert.equal(merged.worktreeRemoved, true);
    assert.equal(merged.branchDeleted, true);

    // Content landed on main and a merge commit exists.
    assert.equal(fs.readFileSync(path.join(repo, "a.txt"), "utf8").replace(/\r\n/g, "\n"), "changed\n");
    assert.ok(fs.existsSync(path.join(repo, "new.txt")));
    const log = git(repo, "log", "--oneline", "-5");
    assert.match(log, /feat: auto commit room changes/);
    assert.match(log, /Merge branch/);

    // Worktree dir removed and no longer listed.
    assert.equal(fs.existsSync(worktree.worktreePath), false);
    const probe = await probeGitRepo(repo);
    assert.equal(probe.worktrees.some((w) => w.path === worktree.worktreePath), false);

    const inspectedGone = await inspectRoomWorktree(worktree);
    assert.equal(inspectedGone.exists, false);
    assert.equal(inspectedGone.status, "removed");
  })
);

test(
  "merge blocks when main repo has uncommitted changes",
  withTempDir(async (dir) => {
    const repo = path.join(dir, "repo");
    fs.mkdirSync(repo);
    initRepo(repo);
    commitFile(repo, "a.txt", "one\n", "init");
    const wtRoot = path.join(dir, "worktrees");

    const { worktree } = await createRoomWorktree({
      sourceCwd: repo,
      roomName: "主仓脏任务",
      worktreesRoot: wtRoot,
    });
    fs.writeFileSync(path.join(worktree.worktreePath, "a.txt"), "from worktree\n");
    git(worktree.worktreePath, "add", "-A");
    git(worktree.worktreePath, "commit", "-q", "-m", "work");

    fs.writeFileSync(path.join(repo, "dirty.txt"), "pending\n");
    const res = await mergeRoomWorktree(worktree);
    assert.equal(res.ok, false);
    assert.equal(res.code, "MAIN_REPO_DIRTY");
    // Worktree still exists, branch not merged.
    assert.ok(fs.existsSync(worktree.worktreePath));
  })
);

test(
  "merge conflict aborts and leaves main repo clean",
  withTempDir(async (dir) => {
    const repo = path.join(dir, "repo");
    fs.mkdirSync(repo);
    initRepo(repo);
    commitFile(repo, "a.txt", "base\n", "init");
    const wtRoot = path.join(dir, "worktrees");

    const { worktree } = await createRoomWorktree({
      sourceCwd: repo,
      roomName: "冲突任务",
      worktreesRoot: wtRoot,
    });

    // Diverge: change a.txt on the worktree branch and on main.
    fs.writeFileSync(path.join(worktree.worktreePath, "a.txt"), "branch-side\n");
    git(worktree.worktreePath, "add", "-A");
    git(worktree.worktreePath, "commit", "-q", "-m", "branch change");

    commitFile(repo, "a.txt", "main-side\n", "main change");

    const res = await mergeRoomWorktree(worktree);
    assert.equal(res.ok, false);
    assert.equal(res.code, "MERGE_CONFLICT");
    assert.ok(res.conflictOutput && res.conflictOutput.length > 0);

    // Main repo must be clean and not stuck mid-merge.
    const status = git(repo, "status", "--porcelain");
    assert.equal(status.trim(), "");
    assert.equal(fs.existsSync(path.join(repo, ".git", "MERGE_HEAD")), false);
    assert.equal(fs.readFileSync(path.join(repo, "a.txt"), "utf8").replace(/\r\n/g, "\n"), "main-side\n");

    // Worktree untouched and still inspectable.
    const inspected = await inspectRoomWorktree(worktree);
    assert.equal(inspected.ok, true);
    assert.equal(inspected.dirty, false);
  })
);

test(
  "removeRoomWorktree refuses to delete the repository root itself",
  withTempDir(async (dir) => {
    const repo = path.join(dir, "repo");
    fs.mkdirSync(repo);
    initRepo(repo);
    commitFile(repo, "a.txt", "one\n", "init");

    const res = await removeRoomWorktree({ repoRoot: repo, worktreePath: repo, branch: "main" });
    assert.equal(res.ok, false);
    assert.equal(res.code, "WORKTREE_IS_REPO_ROOT");
    assert.ok(fs.existsSync(repo));
    assert.ok(fs.existsSync(path.join(repo, ".git")));
  })
);

test(
  "parseWorktreeList handles porcelain blocks and DEFAULT_WORKTREES_ROOT is exported",
  () => {
    const entries = parseWorktreeList(
      [
        "worktree /tmp/repo",
        "HEAD 1111111111111111111111111111111111111111",
        "branch refs/heads/main",
        "",
        "worktree /tmp/wt/demo",
        "HEAD 2222222222222222222222222222222222222222",
        "branch refs/heads/office/demo-abcdef",
        "",
      ].join("\n")
    );
    assert.equal(entries.length, 2);
    assert.equal(entries[0].path, "/tmp/repo");
    assert.equal(entries[0].branch, "main");
    assert.equal(entries[1].branch, "office/demo-abcdef");

    assert.equal(typeof DEFAULT_WORKTREES_ROOT, "string");
    assert.ok(DEFAULT_WORKTREES_ROOT.length > 0);
    assert.ok(new WorktreeError("x", { code: "X", statusCode: 409 }) instanceof Error);
  }
);
