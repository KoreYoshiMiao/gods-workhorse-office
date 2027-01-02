import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  ensureAllowedRoot,
  isPathCoveredByRoots,
  readToolEngineRoots,
  removeAllowedRoot,
  validateWorkspaceRootCandidate,
} from "../lib/tool-engine-roots.mjs";

function makeTempFixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "office-roots-test-"));
  const dataDir = path.join(base, "tool-engine-data");
  const fakeHome = path.join(base, "home");
  const projA = path.join(base, "projects", "alpha");
  const projAChild = path.join(projA, "src");
  const projB = path.join(base, "projects", "beta");
  const sshDir = path.join(fakeHome, ".ssh");
  for (const d of [dataDir, fakeHome, projA, projAChild, projB, sshDir]) {
    fs.mkdirSync(d, { recursive: true });
  }
  const cfgPath = path.join(dataDir, "config.json");
  fs.writeFileSync(
    cfgPath,
    JSON.stringify(
      {
        host: "127.0.0.1",
        port: 28790,
        bearerToken: "secret-token-keep-me-1234567890",
        secretPath: "/mcp-abcdef1234567890abcdef123456",
        allowAllPaths: false,
        secretShield: true,
        sensitivePathGuard: true,
        allowedRoots: [projA],
      },
      null,
      2,
    ),
    "utf8",
  );
  return { base, dataDir, fakeHome, projA, projAChild, projB, sshDir, cfgPath };
}

test("ensureAllowedRoot adds valid root atomically without BOM and preserves secrets", () => {
  const fx = makeTempFixture();
  try {
    const res = ensureAllowedRoot(fx.projB, {
      dataDir: fx.dataDir,
      userHome: fx.fakeHome,
    });
    assert.equal(res.ok, true);
    assert.equal(res.added, true);
    assert.equal(res.alreadyCovered, false);
    assert.equal(res.allowedRoots.length, 2);

    const buf = fs.readFileSync(fx.cfgPath);
    // Verify no UTF-8 BOM
    assert.equal(buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf, false);

    const rawCfg = JSON.parse(buf.toString("utf8"));
    assert.equal(rawCfg.bearerToken, "secret-token-keep-me-1234567890");
    assert.equal(rawCfg.secretPath, "/mcp-abcdef1234567890abcdef123456");
    assert.equal(rawCfg.allowAllPaths, false);
    assert.equal(rawCfg.secretShield, true);
    assert.equal(rawCfg.sensitivePathGuard, true);

    const pub = readToolEngineRoots({ dataDir: fx.dataDir });
    assert.equal(pub.ok, true);
    assert.equal("bearerToken" in pub, false);
    assert.equal("secretPath" in pub, false);
    assert.equal(pub.allowedRoots.length, 2);
  } finally {
    fs.rmSync(fx.base, { recursive: true, force: true });
  }
});

test("already-covered child directory returns added:false with no duplicate", () => {
  const fx = makeTempFixture();
  try {
    assert.equal(isPathCoveredByRoots(fx.projAChild, [fx.projA]), true);
    const res = ensureAllowedRoot(fx.projAChild, {
      dataDir: fx.dataDir,
      userHome: fx.fakeHome,
    });
    assert.equal(res.ok, true);
    assert.equal(res.added, false);
    assert.equal(res.alreadyCovered, true);
    assert.equal(res.allowedRoots.length, 1);
  } finally {
    fs.rmSync(fx.base, { recursive: true, force: true });
  }
});

test("validateWorkspaceRootCandidate rejects unsafe or non-existent paths", () => {
  const fx = makeTempFixture();
  try {
    const driveRoot = process.platform === "win32" ? "C:\\" : "/";
    const winRoot = process.platform === "win32" ? "D:\\" : "/";
    const opts = { dataDir: fx.dataDir, userHome: fx.fakeHome, requireExistingDir: true };

    assert.equal(validateWorkspaceRootCandidate(driveRoot, opts).ok, false);
    assert.equal(validateWorkspaceRootCandidate(winRoot, opts).ok, false);
    if (process.platform === "win32") {
      assert.equal(
        validateWorkspaceRootCandidate("C:\\Windows", { ...opts, requireExistingDir: false }).ok,
        false,
      );
      assert.equal(
        validateWorkspaceRootCandidate("\\\\?\\C:\\temp\\foo", { ...opts, requireExistingDir: false }).ok,
        false,
      );
    }
    assert.equal(validateWorkspaceRootCandidate(fx.sshDir, opts).ok, false);
    assert.equal(validateWorkspaceRootCandidate(fx.dataDir, opts).ok, false);
    assert.equal(
      validateWorkspaceRootCandidate(path.join(fx.base, "does-not-exist"), opts).ok,
      false,
    );
    assert.equal(
      validateWorkspaceRootCandidate("relative/path", { ...opts, requireExistingDir: false }).ok,
      false,
    );
    assert.equal(
      validateWorkspaceRootCandidate(`${fx.projB}::$DATA`, { ...opts, requireExistingDir: false }).ok,
      false,
    );
  } finally {
    fs.rmSync(fx.base, { recursive: true, force: true });
  }
});

test("removeAllowedRoot removes target and refuses removing last root", () => {
  const fx = makeTempFixture();
  try {
    ensureAllowedRoot(fx.projB, { dataDir: fx.dataDir, userHome: fx.fakeHome });
    const rem1 = removeAllowedRoot(fx.projB, { dataDir: fx.dataDir });
    assert.equal(rem1.ok, true);
    assert.equal(rem1.removed, true);
    assert.equal(rem1.allowedRoots.length, 1);

    const remLast = removeAllowedRoot(fx.projA, { dataDir: fx.dataDir });
    assert.equal(remLast.ok, false);
    assert.equal(remLast.removed, false);

    const check = readToolEngineRoots({ dataDir: fx.dataDir });
    assert.equal(check.allowedRoots.length, 1);
  } finally {
    fs.rmSync(fx.base, { recursive: true, force: true });
  }
});
