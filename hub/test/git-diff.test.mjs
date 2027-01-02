import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  GitDiffError,
  buildDiffReviewPrompt,
  commitRoomChanges,
  getRoomFileDiff,
  inspectRoomGitStatus,
} from "../lib/git-diff.mjs";

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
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

function makeTempDir(prefix = "agenthub-git-diff-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function initRepo(dir) {
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "agenthub-test");
  git(dir, "config", "user.email", "test@example.invalid");
  git(dir, "config", "commit.gpgsign", "false");
}

function withTempRepo(fn) {
  return async () => {
    const dir = makeTempDir();
    try {
      await fn(dir);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

test(
  "inspectRoomGitStatus reports non-git directory gracefully",
  withTempRepo(async (dir) => {
    const result = await inspectRoomGitStatus(dir);
    assert.equal(result.ok, true);
    assert.equal(result.isGitRepo, false);
    assert.equal(result.repoRoot, null);
    assert.equal(result.branch, null);
    assert.equal(result.ahead, 0);
    assert.equal(result.behind, 0);
    assert.equal(result.clean, true);
    assert.deepEqual(result.files, []);
  })
);

test(
  "inspectRoomGitStatus rejects missing or non-directory cwd",
  withTempRepo(async (dir) => {
    const missing = path.join(dir, "does-not-exist");
    const res1 = await inspectRoomGitStatus(missing);
    assert.equal(res1.ok, false);
    assert.ok(res1.error);

    const filePath = path.join(dir, "plain.txt");
    fs.writeFileSync(filePath, "x");
    const res2 = await inspectRoomGitStatus(filePath);
    assert.equal(res2.ok, false);
    assert.ok(res2.error);
  })
);

test(
  "inspectRoomGitStatus lists modified, staged and untracked files with stats",
  withTempRepo(async (dir) => {
    initRepo(dir);
    fs.writeFileSync(path.join(dir, "tracked.txt"), "line1\nline2\nline3\n");
    fs.writeFileSync(path.join(dir, "staged.txt"), "a\nb\nc\n");
    fs.writeFileSync(path.join(dir, "deleted.txt"), "to be removed\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "init");

    // tracked.txt 修改（未暂存）
    fs.writeFileSync(path.join(dir, "tracked.txt"), "line1\nline2-changed\nline3\nline4\n");
    // staged.txt 暂存修改
    fs.writeFileSync(path.join(dir, "staged.txt"), "a\nb\nc\nd\ne\n");
    git(dir, "add", "staged.txt");
    // 删除 deleted.txt
    fs.rmSync(path.join(dir, "deleted.txt"));
    // 新增未跟踪文件
    fs.writeFileSync(path.join(dir, "untracked.txt"), "hello\nworld\n");

    const status = await inspectRoomGitStatus(dir);
    assert.equal(status.ok, true);
    assert.equal(status.isGitRepo, true);
    assert.equal(status.branch, "main");
    assert.equal(status.clean, false);
    assert.equal(status.repoRoot.replace(/\\/g, "/").toLowerCase(), (fs.realpathSync.native || fs.realpathSync)(dir).replace(/\\/g, "/").toLowerCase());

    const byPath = Object.fromEntries(status.files.map((f) => [f.path, f]));
    assert.ok(byPath["tracked.txt"], "modified file present");
    assert.equal(byPath["tracked.txt"].indexStatus, " ");
    assert.equal(byPath["tracked.txt"].workTreeStatus, "M");
    assert.equal(byPath["tracked.txt"].staged, false);
    assert.equal(byPath["tracked.txt"].untracked, false);
    assert.equal(byPath["tracked.txt"].insertions, 2);
    assert.equal(byPath["tracked.txt"].deletions, 1);

    assert.ok(byPath["staged.txt"], "staged file present");
    assert.equal(byPath["staged.txt"].indexStatus, "M");
    assert.equal(byPath["staged.txt"].staged, true);
    assert.equal(byPath["staged.txt"].insertions, 2);
    assert.equal(byPath["staged.txt"].deletions, 0);

    assert.ok(byPath["untracked.txt"], "untracked file present");
    assert.equal(byPath["untracked.txt"].indexStatus, "?");
    assert.equal(byPath["untracked.txt"].untracked, true);
    assert.equal(byPath["untracked.txt"].staged, false);

    assert.ok(byPath["deleted.txt"], "deleted file present");
    assert.equal(byPath["deleted.txt"].workTreeStatus, "D");
    assert.equal(byPath["deleted.txt"].deletions, 1);
  })
);

test(
  "getRoomFileDiff returns numstat and diff for modified file",
  withTempRepo(async (dir) => {
    initRepo(dir);
    const file = path.join(dir, "app.js");
    fs.writeFileSync(file, "const a = 1;\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "init");
    fs.writeFileSync(file, "const a = 2;\nconst b = 3;\n");

    const res = await getRoomFileDiff(dir, "app.js", { staged: false });
    assert.equal(res.ok, true);
    assert.equal(res.path, "app.js");
    assert.equal(res.staged, false);
    assert.equal(res.binary, false);
    assert.equal(res.truncated, false);
    assert.match(res.diff, /-const a = 1;/);
    assert.match(res.diff, /\+const b = 3;/);
    assert.equal(res.insertions, 2);
    assert.equal(res.deletions, 1);
  })
);

test(
  "getRoomFileDiff returns staged diff when staged=true",
  withTempRepo(async (dir) => {
    initRepo(dir);
    const file = path.join(dir, "s.txt");
    fs.writeFileSync(file, "old\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "init");
    fs.writeFileSync(file, "new\n");
    git(dir, "add", "s.txt");

    const res = await getRoomFileDiff(dir, "s.txt", { staged: true });
    assert.equal(res.ok, true);
    assert.equal(res.staged, true);
    assert.match(res.diff, /-old/);
    assert.match(res.diff, /\+new/);
  })
);

test(
  "getRoomFileDiff rejects path traversal, absolute paths, empty paths and NUL bytes",
  withTempRepo(async (dir) => {
    initRepo(dir);
    fs.writeFileSync(path.join(dir, "ok.txt"), "ok\n");
    const outside = path.join(os.tmpdir(), "agenthub-outside-secret.txt");
    fs.writeFileSync(outside, "secret\n");

    const trav = await getRoomFileDiff(dir, "../outside-secret.txt");
    assert.equal(trav.ok, false);
    assert.equal(trav.code, "PATH_TRAVERSAL");

    const nestedTrav = await getRoomFileDiff(dir, "sub/../../outside-secret.txt");
    assert.equal(nestedTrav.ok, false);
    assert.equal(nestedTrav.code, "PATH_TRAVERSAL");

    const abs = await getRoomFileDiff(dir, outside);
    assert.equal(abs.ok, false);
    assert.equal(abs.code, "INVALID_PATH");

    const empty = await getRoomFileDiff(dir, "   ");
    assert.equal(empty.ok, false);
    assert.equal(empty.code, "INVALID_PATH");

    const nul = await getRoomFileDiff(dir, "ok.txt\u0000.png");
    assert.equal(nul.ok, false);
    assert.equal(nul.code, "INVALID_PATH");

    // 正常文件仍可读取
    const good = await getRoomFileDiff(dir, "ok.txt");
    assert.equal(good.ok, true);
    assert.match(good.diff || "+ok", /\+ok/);

    fs.rmSync(outside, { force: true });
  })
);

test(
  "getRoomFileDiff synthesizes unified diff for untracked text file",
  withTempRepo(async (dir) => {
    initRepo(dir);
    fs.writeFileSync(path.join(dir, "plain.txt"), "first\nsecond\nthird\n");

    const res = await getRoomFileDiff(dir, "plain.txt");
    assert.equal(res.ok, true);
    assert.equal(res.binary, false);
    assert.equal(res.truncated, false);
    assert.match(res.diff, /^--- \/dev\/null/);
    assert.match(res.diff, /\+\+\+ b\/plain\.txt/);
    assert.match(res.diff, /@@ -0,0 \+1,3 @@/);
    assert.match(res.diff, /\+first\n\+second\n\+third/);
    assert.equal(res.insertions, 3);
    assert.equal(res.deletions, 0);
  })
);

test(
  "getRoomFileDiff detects binary content for untracked files",
  withTempRepo(async (dir) => {
    initRepo(dir);
    fs.writeFileSync(path.join(dir, "blob.bin"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02, 0x03]));

    const res = await getRoomFileDiff(dir, "blob.bin");
    assert.equal(res.ok, true);
    assert.equal(res.binary, true);
    assert.equal(res.diff, "");
  })
);

test(
  "getRoomFileDiff truncates oversized diff by maxBytes without splitting UTF-8",
  withTempRepo(async (dir) => {
    initRepo(dir);
    fs.writeFileSync(path.join(dir, "big.txt"), "");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "init");

    const chinese = "中文行内容-测试截断\n".repeat(200);
    fs.writeFileSync(path.join(dir, "big.txt"), chinese);

    const maxBytes = 512;
    const res = await getRoomFileDiff(dir, "big.txt", { maxBytes });
    assert.equal(res.ok, true);
    assert.equal(res.truncated, true);
    assert.ok(Buffer.byteLength(res.diff, "utf8") <= maxBytes, "truncated diff stays within maxBytes");
    assert.ok(res.diff.length > 0);
    // 不出现替换字符（未切断多字节字符）
    assert.equal(res.diff.includes("\uFFFD"), false);
  })
);

test(
  "commitRoomChanges commits staged changes and returns hash/summary",
  withTempRepo(async (dir) => {
    initRepo(dir);
    fs.writeFileSync(path.join(dir, "a.txt"), "one\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "initial");

    fs.writeFileSync(path.join(dir, "a.txt"), "one\ntwo\n");
    fs.writeFileSync(path.join(dir, "b.txt"), "brand new\n");

    const res = await commitRoomChanges(dir, { message: "feat: add two and b" });
    assert.equal(res.ok, true);
    assert.match(res.commitHash, /^[0-9a-f]{7,}$/);
    assert.deepEqual(res.filesCommitted.sort(), ["a.txt", "b.txt"]);
    assert.match(res.summary, /feat: add two and b/);

    const after = await inspectRoomGitStatus(dir);
    assert.equal(after.clean, true);
    assert.equal(after.files.length, 0);
    assert.equal(after.branch, "main");
  })
);

test(
  "commitRoomChanges supports explicit file subset and validates message",
  withTempRepo(async (dir) => {
    initRepo(dir);
    fs.writeFileSync(path.join(dir, "keep.txt"), "keep\n");
    fs.writeFileSync(path.join(dir, "first.txt"), "first\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "initial");

    fs.writeFileSync(path.join(dir, "first.txt"), "first-changed\n");
    fs.writeFileSync(path.join(dir, "keep.txt"), "keep-changed\n");

    const res = await commitRoomChanges(dir, { message: "only first", files: ["first.txt"] });
    assert.equal(res.ok, true);
    assert.deepEqual(res.filesCommitted, ["first.txt"]);

    // 剩余改动仍在工作区
    const after = await inspectRoomGitStatus(dir);
    assert.equal(after.clean, false);
    assert.deepEqual(after.files.map((f) => f.path), ["keep.txt"]);

    // 空 / 过长 / 无改动
    const emptyMsg = await commitRoomChanges(dir, { message: "   " });
    assert.equal(emptyMsg.ok, false);
    assert.equal(emptyMsg.code, "EMPTY_MESSAGE");

    const tooLong = await commitRoomChanges(dir, { message: "x".repeat(501) });
    assert.equal(tooLong.ok, false);
    assert.equal(tooLong.code, "MESSAGE_TOO_LONG");

    // 越界文件被拒绝
    const badFile = await commitRoomChanges(dir, { message: "bad", files: ["../evil.txt"] });
    assert.equal(badFile.ok, false);
    assert.equal(badFile.code, "INVALID_PATH");

    // 提交第一个文件之外的剩余改动
    const second = await commitRoomChanges(dir, { message: "only keep" });
    assert.equal(second.ok, true);
    assert.deepEqual(second.filesCommitted, ["keep.txt"]);

    const nothing = await commitRoomChanges(dir, { message: "nothing left" });
    assert.equal(nothing.ok, false);
    assert.equal(nothing.code, "NOTHING_TO_COMMIT");
  })
);

test(
  "commitRoomChanges rejects non-git directory and missing cwd",
  withTempRepo(async (dir) => {
    const res = await commitRoomChanges(dir, { message: "x" });
    assert.equal(res.ok, false);
    assert.equal(res.code, "NOT_GIT_REPO");

    const missing = await commitRoomChanges(path.join(dir, "nope"), { message: "x" });
    assert.equal(missing.ok, false);
    assert.equal(missing.code, "INVALID_CWD");
  })
);

test("buildDiffReviewPrompt includes branch, file, fenced diff and caps diff length", () => {
  const diff = "x".repeat(20_000);
  const prompt = buildDiffReviewPrompt({
    roomName: "主调度室",
    branch: "main",
    filePath: "src/app.js",
    diff,
    targetAlias: "@codex",
  });

  assert.ok(prompt.startsWith("@codex"));
  assert.match(prompt, /main/);
  assert.match(prompt, /src\/app\.js/);
  assert.match(prompt, /```diff\n/);
  // diff 最多 12000 字符
  const fenced = prompt.match(/```diff\n([\s\S]*?)\n```/);
  assert.ok(fenced, "fenced diff block exists");
  assert.ok(fenced[1].length <= 12_000);
  assert.equal(fenced[1].length, 12_000);
});

test("buildDiffReviewPrompt works without targetAlias and with defaults", () => {
  const prompt = buildDiffReviewPrompt({ branch: "dev", filePath: "a.txt", diff: "+1\n" });
  assert.equal(prompt.startsWith("@"), false);
  assert.match(prompt, /dev/);
  assert.match(prompt, /\+1/);
  assert.match(prompt, /```diff/);
});

test("getRoomFileDiff returns NOT_FOUND for missing untracked path", withTempRepo(async (dir) => {
  initRepo(dir);
  fs.writeFileSync(path.join(dir, "seed.txt"), "seed\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");

  const res = await getRoomFileDiff(dir, "ghost.txt");
  assert.equal(res.ok, false);
  assert.equal(res.code, "NOT_FOUND");
}));

test("GitDiffError exposes code and message", () => {
  const err = new GitDiffError("X", "boom");
  assert.equal(err instanceof Error, true);
  assert.equal(err.code, "X");
  assert.equal(err.message, "boom");
});
