// Tests for services/desktop-agent-bridge/bridge.mjs — fully offline, temp dirs + mock driverRunner.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  DEFAULT_RECEIPTS_DIR,
  GEMINI_LAUNCH_ARGS,
  getDesktopBridgeStatus,
  ensureDesktopAppReady,
  dispatchToDesktopAgent,
  pruneOldReceipts,
} from "../../services/desktop-agent-bridge/bridge.mjs";

function makeTempDir(prefix = "desktop-bridge-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function runningStatus(target, overrides = {}) {
  return { ok: true, target, running: true, mode: "uia", hwnd: 1234, inputFound: true, uiaActive: true, ...overrides };
}

/** Extract taskId + receiptPath from an injected prompt text. */
function parseInjected(text) {
  const taskMatch = text.match(/taskId=(dt_[a-z0-9_]+)/i);
  const pathMatch =
    text.match(/filePath="([^"]+\.receipt\.json)"/) ||
    text.match(/((?:[A-Za-z]:\\|\/)[^\s"]+\.receipt\.json)/);
  return {
    taskId: taskMatch ? taskMatch[1] : null,
    receiptPath: pathMatch ? pathMatch[1] : null,
  };
}

function makeReceipt(taskId, overrides = {}) {
  return {
    taskId,
    status: "done",
    summary: "all good",
    filesChanged: ["a.txt"],
    nextSteps: ["verify"],
    ...overrides,
  };
}

test("DEFAULT_RECEIPTS_DIR points at ~/.agenthub-mesh/receipts", () => {
  assert.equal(DEFAULT_RECEIPTS_DIR, path.join(os.homedir(), ".agenthub-mesh", "receipts"));
});

test("receipt JSON is parsed when injected; half-written JSON is tolerated then retried", async () => {
  const dir = makeTempDir();
  let injected = "";
  let calls = 0;

  const driverRunner = async (action, target, promptFile) => {
    calls += 1;
    if (action === "status") return runningStatus(target);
    if (action === "inject") {
      injected = await fsp.readFile(promptFile, "utf8");
      const { taskId, receiptPath } = parseInjected(injected);
      // First write half JSON, then after a delay write complete JSON.
      await fsp.writeFile(receiptPath, '{"taskId":"' + taskId + '","status":"do', "utf8");
      setTimeout(() => {
        fsp.writeFile(receiptPath, JSON.stringify(makeReceipt(taskId)), "utf8");
      }, 120);
      return { ok: true, target, mode: "uia", injected: true };
    }
    throw new Error("unexpected action " + action);
  };

  const res = await dispatchToDesktopAgent({
    target: "gemini",
    prompt: "do the thing",
    receiptsDir: dir,
    driverRunner,
    timeoutMs: 8000,
    pollIntervalMs: 40,
  });

  assert.equal(res.ok, true);
  assert.equal(res.status, "done");
  assert.equal(res.target, "gemini");
  assert.equal(res.mode, "uia");
  assert.equal(res.summary, "all good");
  assert.deepEqual(res.filesChanged, ["a.txt"]);
  assert.deepEqual(res.nextSteps, ["verify"]);
  assert.equal(res.receiptPath, path.join(dir, `${res.taskId}.receipt.json`));
  assert.ok(res.durationMs >= 0);
  assert.ok(String(res.taskId).startsWith("dt_gemini_"));
  // status + inject only once each (polling does not re-inject).
  assert.equal(calls, 2);
  // injected prompt carries the receipt path and protocol fields.
  assert.ok(injected.includes(res.taskId));
  assert.ok(injected.includes(res.receiptPath));
  assert.ok(injected.includes("write_file"));
});

test("long prompt (> maxInlineChars) is written to .prompt.md and inject text points at it", async () => {
  const dir = makeTempDir();
  const longPrompt = "L".repeat(1200);
  let injected = "";

  const driverRunner = async (action, target, promptFile) => {
    if (action === "status") return runningStatus(target);
    if (action === "inject") {
      injected = await fsp.readFile(promptFile, "utf8");
      const { taskId, receiptPath } = parseInjected(injected);
      await fsp.writeFile(receiptPath, JSON.stringify(makeReceipt(taskId)), "utf8");
      return { ok: true, target, mode: "uia", injected: true };
    }
    throw new Error("unexpected action " + action);
  };

  const res = await dispatchToDesktopAgent({
    target: "muse",
    prompt: longPrompt,
    receiptsDir: dir,
    driverRunner,
    museOfflineChecker: () => false,
    timeoutMs: 5000,
    pollIntervalMs: 30,
  });

  assert.equal(res.ok, true);
  const promptFile = path.join(dir, `${res.taskId}.prompt.md`);
  assert.ok(fs.existsSync(promptFile), "prompt file should exist");
  assert.equal(fs.readFileSync(promptFile, "utf8"), longPrompt);
  assert.ok(injected.includes(promptFile), "inject text should reference prompt file path");
  assert.ok(!injected.includes("L".repeat(200)), "inject text must not inline the full long prompt");
  assert.equal(res.taskId, parseInjected(injected).taskId);
});

test("same target is strictly serialized", async () => {
  const dir = makeTempDir();
  // Count how many gemini dispatches have been injected but not yet settled
  // (their receipt has been read back), by counting injects and settles.
  let inFlight = 0;
  let maxInFlight = 0;
  const injectOrder = [];

  const runner = async (action, target, promptFile) => {
    if (action === "status") return runningStatus(target);
    if (action === "inject") {
      if (target === "gemini") {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        injectOrder.push(Date.now());
      }
      const text = await fsp.readFile(promptFile, "utf8");
      const { taskId, receiptPath } = parseInjected(text);
      setTimeout(() => {
        // Receipt appears AFTER this inject; the dispatch settles shortly after.
        fsp.writeFile(receiptPath, JSON.stringify(makeReceipt(taskId)), "utf8");
      }, 80);
      return { ok: true, target, mode: "uia", injected: true };
    }
    throw new Error("unexpected");
  };

  const done = (p) => p.then((r) => { inFlight -= 1; return r; });

  const p1 = done(dispatchToDesktopAgent({ target: "gemini", prompt: "first", receiptsDir: dir, driverRunner: runner, timeoutMs: 5000, pollIntervalMs: 20 }));
  const p2 = done(dispatchToDesktopAgent({ target: "gemini", prompt: "second", receiptsDir: dir, driverRunner: runner, timeoutMs: 5000, pollIntervalMs: 20 }));
  const p3 = dispatchToDesktopAgent({ target: "muse", prompt: "muse work", receiptsDir: dir, driverRunner: runner, museOfflineChecker: () => false, timeoutMs: 5000, pollIntervalMs: 20 });

  const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  assert.equal(r3.ok, true);
  assert.equal(injectOrder.length, 2, "both gemini dispatches inject once each");
  // Strict serialization: the second gemini inject happens only after the first settled.
  assert.equal(maxInFlight, 1, "gemini dispatches must not overlap");
});

test("same target waits for the first dispatch to release before calling driverRunner again", async () => {
  const dir = makeTempDir();
  const calls = [];
  let firstSettled = false;

  const runner = async (action, target, promptFile) => {
    if (action === "status") return runningStatus(target);
    if (action === "inject") {
      calls.push(action);
      const text = await fsp.readFile(promptFile, "utf8");
      const { taskId, receiptPath } = parseInjected(text);
      if (calls.length === 1) {
        setTimeout(() => {
          firstSettled = true;
          fsp.writeFile(receiptPath, JSON.stringify(makeReceipt(taskId)), "utf8");
        }, 100);
      } else {
        // Second dispatch must only arrive after the first one finished.
        assert.equal(firstSettled, true, "second inject must wait for first to complete");
        await fsp.writeFile(receiptPath, JSON.stringify(makeReceipt(taskId)), "utf8");
      }
      return { ok: true, target, mode: "uia", injected: true };
    }
    throw new Error("unexpected");
  };

  const [ra, rb] = await Promise.all([
    dispatchToDesktopAgent({ target: "gemini", prompt: "A", receiptsDir: dir, driverRunner: runner, timeoutMs: 4000, pollIntervalMs: 20 }),
    dispatchToDesktopAgent({ target: "gemini", prompt: "B", receiptsDir: dir, driverRunner: runner, timeoutMs: 4000, pollIntervalMs: 20 }),
  ]);
  assert.equal(ra.ok, true);
  assert.equal(rb.ok, true);
  assert.equal(calls.length, 2);
});

test("different targets can overlap in time", async () => {
  const dir = makeTempDir();
  const started = [];
  let concurrent = 0;
  let maxConcurrent = 0;

  const runner = async (action, target, promptFile) => {
    if (action === "status") return runningStatus(target);
    if (action === "inject") {
      concurrent += 1;
      maxConcurrent = Math.max(maxConcurrent, concurrent);
      started.push(target);
      const text = await fsp.readFile(promptFile, "utf8");
      const { taskId, receiptPath } = parseInjected(text);
      setTimeout(() => {
        concurrent -= 1;
        fsp.writeFile(receiptPath, JSON.stringify(makeReceipt(taskId)), "utf8");
      }, 120);
      return { ok: true, target, mode: "uia", injected: true };
    }
    throw new Error("unexpected");
  };

  const pGem = dispatchToDesktopAgent({ target: "gemini", prompt: "g", receiptsDir: dir, driverRunner: runner, timeoutMs: 5000, pollIntervalMs: 20 });
  const pMuse = dispatchToDesktopAgent({ target: "muse", prompt: "m", receiptsDir: dir, driverRunner: runner, museOfflineChecker: () => false, timeoutMs: 5000, pollIntervalMs: 20 });
  const [rg, rm] = await Promise.all([pGem, pMuse]);
  assert.equal(rg.ok, true);
  assert.equal(rm.ok, true);
  assert.equal(maxConcurrent, 2, "gemini and muse should overlap");
  assert.deepEqual(started.sort(), ["gemini", "muse"]);
});

test("timeout returns timedOut + fallbackSuggested", async () => {
  const dir = makeTempDir();
  const runner = async (action, target) => {
    if (action === "status") return runningStatus(target);
    if (action === "inject") return { ok: true, target, mode: "uia", injected: true }; // never writes receipt
    throw new Error("unexpected");
  };

  const res = await dispatchToDesktopAgent({
    target: "gemini",
    prompt: "will time out",
    receiptsDir: dir,
    driverRunner: runner,
    timeoutMs: 150,
    pollIntervalMs: 25,
  });

  assert.equal(res.ok, false);
  assert.equal(res.timedOut, true);
  assert.equal(res.fallbackSuggested, true);
  assert.equal(res.target, "gemini");
  assert.ok(res.taskId.startsWith("dt_gemini_"));
  assert.equal(res.receiptPath, path.join(dir, `${res.taskId}.receipt.json`));
  assert.match(res.error, /timed out/i);
});

test("driverRunner reports running:false -> clear fallback signal", async () => {
  const dir = makeTempDir();
  const runner = async (action, target) => {
    if (action === "status") return { ok: true, target, running: false, mode: "unavailable" };
    throw new Error("inject should not be called");
  };
  const res = await dispatchToDesktopAgent({
    target: "gemini",
    prompt: "x",
    receiptsDir: dir,
    driverRunner: runner,
    autoLaunch: false,
  });
  assert.equal(res.ok, false);
  assert.equal(res.running, false);
  assert.equal(res.fallbackSuggested, true);
  assert.ok(res.error);
});

test("autoLaunch launches offline app and dispatches once ready", async () => {
  const dir = makeTempDir();
  let launchedCount = 0;
  let statusCalls = 0;
  const runner = async (action, target, promptFile) => {
    if (action === "status") {
      statusCalls += 1;
      if (statusCalls === 1) return { ok: true, target, running: false, mode: "unavailable" };
      return runningStatus(target, { uiaActive: true, inputFound: true });
    }
    if (action === "inject") {
      const text = await fsp.readFile(promptFile, "utf8");
      const { taskId, receiptPath } = parseInjected(text);
      await fsp.writeFile(receiptPath, JSON.stringify(makeReceipt(taskId, { summary: "after launch" })), "utf8");
      return { ok: true, target, mode: "uia", injected: true };
    }
    throw new Error(`unexpected action: ${action}`);
  };
  const res = await dispatchToDesktopAgent({
    target: "gemini",
    prompt: "hello",
    receiptsDir: dir,
    driverRunner: runner,
    launcher: async () => {
      launchedCount += 1;
      return { ok: true, launched: true };
    },
    autoLaunch: true,
    launchWaitMs: 2000,
    pollIntervalMs: 20,
    timeoutMs: 2000,
  });
  assert.equal(launchedCount, 1);
  assert.equal(res.ok, true);
  assert.equal(res.summary, "after launch");
});

test("muse offline tray triggers wake action before inject", async () => {
  const dir = makeTempDir();
  const actions = [];
  let offline = true;
  const runner = async (action, target, promptFile) => {
    actions.push(action);
    if (action === "status") return runningStatus(target, { inputFound: true });
    if (action === "wake") {
      offline = false;
      return { ok: true, target, woke: true };
    }
    if (action === "inject") {
      const text = await fsp.readFile(promptFile, "utf8");
      const { taskId, receiptPath } = parseInjected(text);
      await fsp.writeFile(receiptPath, JSON.stringify(makeReceipt(taskId, { summary: "after wake" })), "utf8");
      return { ok: true, target, mode: "uia", injected: true };
    }
    throw new Error(`unexpected action: ${action}`);
  };
  const res = await dispatchToDesktopAgent({
    target: "muse",
    prompt: "wake me",
    receiptsDir: dir,
    driverRunner: runner,
    museOfflineChecker: () => offline,
    pollIntervalMs: 20,
    timeoutMs: 2000,
  });
  assert.ok(actions.includes("wake"), `expected wake in ${JSON.stringify(actions)}`);
  assert.equal(res.ok, true);
  assert.equal(res.summary, "after wake");
});

test("autoLaunch:false skips launcher and returns fallbackSuggested", async () => {
  const dir = makeTempDir();
  let launchedCount = 0;
  const runner = async (action, target) => {
    if (action === "status") return { ok: true, target, running: false, mode: "unavailable" };
    throw new Error("should not inject");
  };
  const res = await dispatchToDesktopAgent({
    target: "muse",
    prompt: "x",
    receiptsDir: dir,
    driverRunner: runner,
    launcher: async () => {
      launchedCount += 1;
      return { ok: true, launched: true };
    },
    autoLaunch: false,
  });
  assert.equal(launchedCount, 0);
  assert.equal(res.ok, false);
  assert.equal(res.fallbackSuggested, true);
});

test("driverRunner status ok:false (error) -> fallback signal", async () => {
  const dir = makeTempDir();
  const runner = async (action, target) => {
    if (action === "status") return { ok: false, target, running: true, error: "boom" };
    throw new Error("inject should not be called");
  };
  const res = await dispatchToDesktopAgent({
    target: "muse",
    prompt: "x",
    receiptsDir: dir,
    driverRunner: runner,
  });
  assert.equal(res.ok, false);
  assert.equal(res.fallbackSuggested, true);
  assert.match(res.error, /boom/);
});

test("inject failure returns fallback signal", async () => {
  const dir = makeTempDir();
  const runner = async (action, target) => {
    if (action === "status") return runningStatus(target);
    if (action === "inject") return { ok: false, target, mode: "uia", injected: false, error: "window gone" };
    throw new Error("unexpected");
  };
  const res = await dispatchToDesktopAgent({
    target: "gemini",
    prompt: "x",
    receiptsDir: dir,
    driverRunner: runner,
  });
  assert.equal(res.ok, false);
  assert.equal(res.fallbackSuggested, true);
  assert.match(res.error, /window gone/);
});

test("receipt status error yields ok:false with status error", async () => {
  const dir = makeTempDir();
  const runner = async (action, target, promptFile) => {
    if (action === "status") return runningStatus(target);
    if (action === "inject") {
      const text = await fsp.readFile(promptFile, "utf8");
      const { taskId, receiptPath } = parseInjected(text);
      await fsp.writeFile(receiptPath, JSON.stringify(makeReceipt(taskId, { status: "error", summary: "failed" })), "utf8");
      return { ok: true, target, mode: "uia", injected: true };
    }
    throw new Error("unexpected");
  };
  const res = await dispatchToDesktopAgent({
    target: "gemini",
    prompt: "x",
    receiptsDir: dir,
    driverRunner: runner,
    timeoutMs: 3000,
    pollIntervalMs: 20,
  });
  assert.equal(res.ok, false);
  assert.equal(res.status, "error");
  assert.equal(res.summary, "failed");
});

test("pruneOldReceipts deletes >7 day receipts/prompts/inject and keeps fresh + unrelated files", async () => {
  const dir = makeTempDir();
  const oldDate = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
  const freshDate = new Date();

  const oldFiles = [
    "dt_gemini_1.receipt.json",
    "dt_gemini_1.prompt.md",
    "dt_gemini_1.inject.txt",
  ];
  const freshFiles = [
    "dt_gemini_2.receipt.json",
    "dt_gemini_2.prompt.md",
    "dt_gemini_2.inject.txt",
  ];
  const unrelatedOld = "notes.txt";

  for (const f of [...oldFiles, ...freshFiles, unrelatedOld]) {
    fs.writeFileSync(path.join(dir, f), "x", "utf8");
  }
  for (const f of oldFiles) fs.utimesSync(path.join(dir, f), oldDate, oldDate);
  fs.utimesSync(path.join(dir, unrelatedOld), oldDate, oldDate);

  const res = pruneOldReceipts(dir, 7);
  assert.equal(res.removed.length, 3);

  for (const f of oldFiles) assert.equal(fs.existsSync(path.join(dir, f)), false, `${f} should be deleted`);
  for (const f of freshFiles) assert.equal(fs.existsSync(path.join(dir, f)), true, `${f} should be kept`);
  assert.equal(fs.existsSync(path.join(dir, unrelatedOld)), true, "unrelated old file should be kept");
});

test("getDesktopBridgeStatus aggregates targets", async () => {
  const runner = async (action, target) => {
    assert.equal(action, "status");
    if (target === "gemini") return { ok: true, target, running: true, mode: "uia" };
    return { ok: true, target, running: false, mode: "unavailable" };
  };
  const status = await getDesktopBridgeStatus({ driverRunner: runner });
  assert.equal(status.gemini.running, true);
  assert.equal(status.muse.running, false);
});

test("getDesktopBridgeStatus handles runner throw", async () => {
  const runner = async () => {
    throw new Error("driver crashed");
  };
  const status = await getDesktopBridgeStatus({ targets: ["gemini"], driverRunner: runner });
  assert.equal(status.gemini.ok, false);
  assert.equal(status.gemini.running, false);
  assert.match(status.gemini.error, /driver crashed/);
});

test("dispatchToDesktopAgent passes newChat option by default for gemini and explicitly false when overridden", async () => {
  const dir = makeTempDir();
  const injectOptions = [];

  const runner = async (action, target, promptFile, options) => {
    if (action === "status") return runningStatus(target);
    if (action === "inject") {
      injectOptions.push(options);
      const text = await fsp.readFile(promptFile, "utf8");
      const { taskId, receiptPath } = parseInjected(text);
      await fsp.writeFile(receiptPath, JSON.stringify(makeReceipt(taskId)), "utf8");
      return { ok: true, target, mode: "uia", injected: true };
    }
    throw new Error("unexpected action " + action);
  };

  const defaultRes = await dispatchToDesktopAgent({
    target: "gemini",
    prompt: "default new chat",
    receiptsDir: dir,
    driverRunner: runner,
    timeoutMs: 3000,
    pollIntervalMs: 20,
  });
  assert.equal(defaultRes.ok, true);
  assert.deepEqual(injectOptions[0], { newChat: true, model: "", taskMode: "task" });

  const noNewChatRes = await dispatchToDesktopAgent({
    target: "gemini",
    prompt: "explicit false",
    receiptsDir: dir,
    driverRunner: runner,
    newChat: false,
    timeoutMs: 3000,
    pollIntervalMs: 20,
  });
  assert.equal(noNewChatRes.ok, true);
  assert.deepEqual(injectOptions[1], { newChat: false, model: "", taskMode: "task" });

  const emptyTaskModeRes = await dispatchToDesktopAgent({
    target: "gemini",
    prompt: "explicit empty taskMode",
    receiptsDir: dir,
    driverRunner: runner,
    taskMode: "",
    timeoutMs: 3000,
    pollIntervalMs: 20,
  });
  assert.equal(emptyTaskModeRes.ok, true);
  assert.deepEqual(injectOptions[2], { newChat: true, model: "", taskMode: "" });
});

test("dispatchToDesktopAgent forwards model and taskMode options to driverRunner", async () => {
  const dir = makeTempDir();
  let seenOptions = null;

  const runner = async (action, target, promptFile, options) => {
    if (action === "status") return runningStatus(target);
    if (action === "inject") {
      seenOptions = options;
      const text = await fsp.readFile(promptFile, "utf8");
      const { taskId, receiptPath } = parseInjected(text);
      await fsp.writeFile(receiptPath, JSON.stringify(makeReceipt(taskId)), "utf8");
      return { ok: true, target, mode: "uia", injected: true };
    }
    throw new Error("unexpected action " + action);
  };

  const res = await dispatchToDesktopAgent({
    target: "gemini",
    prompt: "with options",
    receiptsDir: dir,
    driverRunner: runner,
    model: "2.5 Pro",
    taskMode: "task",
    timeoutMs: 3000,
    pollIntervalMs: 20,
  });
  assert.equal(res.ok, true);
  assert.deepEqual(seenOptions, { newChat: true, model: "2.5 Pro", taskMode: "task" });
});

test("muse with inboxTaskId uses office_complete_inbox, runs onTaskCreated before inject, and accepts inboxTaskId receipt", async () => {
  const dir = makeTempDir();
  const events = [];
  let injectedText = "";
  let createdReceiptPath = "";
  const inboxTaskId = "ib_muse_test_001";

  const driverRunner = async (action, target, promptFile) => {
    events.push(action);
    if (action === "status") return runningStatus(target);
    if (action === "inject") {
      injectedText = await fsp.readFile(promptFile, "utf8");
      await fsp.writeFile(
        createdReceiptPath,
        JSON.stringify({
          taskId: inboxTaskId,
          status: "done",
          summary: "rooms=15",
          filesChanged: [],
          nextSteps: [],
        }),
        "utf8"
      );
      return { ok: true, target, mode: "uia-paste", injected: true };
    }
    throw new Error("unexpected action " + action);
  };

  const res = await dispatchToDesktopAgent({
    target: "muse",
    prompt: "查房间总数",
    receiptsDir: dir,
    driverRunner,
    museOfflineChecker: () => false,
    inboxTaskId,
    onTaskCreated: async ({ receiptPath }) => {
      events.push("onTaskCreated");
      createdReceiptPath = receiptPath;
    },
    timeoutMs: 3000,
    pollIntervalMs: 20,
  });

  assert.equal(res.ok, true);
  assert.equal(res.summary, "rooms=15");
  assert.ok(injectedText.includes("office_complete_inbox"));
  assert.ok(injectedText.includes(inboxTaskId));
  assert.ok(!injectedText.includes("必须执行的回执协议"));
  assert.ok(events.indexOf("onTaskCreated") >= 0);
  assert.ok(events.indexOf("onTaskCreated") < events.indexOf("inject"));
});

test("gemini auto-archives downloaded image (.png) to picturesDir, skips .crdownload and avoids overwrite", async () => {
  const dir = makeTempDir();
  const downloadsDir = makeTempDir();
  const picturesDir = makeTempDir();

  // Pre-existing file in downloadsDir must be ignored; same-named file in picturesDir must not be overwritten.
  fs.writeFileSync(path.join(downloadsDir, "old.png"), "old-bytes", "utf8");
  fs.writeFileSync(path.join(picturesDir, "hero.png"), "existing-hero", "utf8");

  const actions = [];
  const driverRunner = async (action, target, promptFile) => {
    actions.push(action);
    if (action === "status") return runningStatus(target);
    if (action === "inject") {
      const text = await fsp.readFile(promptFile, "utf8");
      const { taskId, receiptPath } = parseInjected(text);
      await fsp.writeFile(
        receiptPath,
        JSON.stringify(makeReceipt(taskId, { summary: "已生成海报图片" })),
        "utf8"
      );
      return { ok: true, target, mode: "uia", injected: true };
    }
    if (action === "download_media") {
      assert.equal(target, "gemini");
      // Simulate Chrome .crdownload first, then completed .png
      const tmpPart = path.join(downloadsDir, "hero.png.crdownload");
      fs.writeFileSync(tmpPart, "partial", "utf8");
      setTimeout(() => {
        try { fs.unlinkSync(tmpPart); } catch {}
        fs.writeFileSync(path.join(downloadsDir, "hero.png"), "new-png-content", "utf8");
      }, 40);
      return { ok: true, clicked: true, buttonName: "下载原尺寸", error: "" };
    }
    throw new Error("unexpected action " + action);
  };

  const res = await dispatchToDesktopAgent({
    target: "gemini",
    prompt: "帮我生成一张产品宣传海报",
    receiptsDir: dir,
    downloadsDir,
    picturesDir,
    downloadTimeoutMs: 2000,
    driverRunner,
    timeoutMs: 3000,
    pollIntervalMs: 20,
  });

  assert.equal(res.ok, true);
  assert.ok(actions.includes("download_media"));
  assert.equal(res.mediaPaths.length, 1);
  assert.ok(path.isAbsolute(res.mediaPaths[0]));
  assert.ok(res.mediaPaths[0].startsWith(path.resolve(picturesDir)));
  assert.notEqual(path.basename(res.mediaPaths[0]), "hero.png", "collision should append timestamp");
  assert.match(path.basename(res.mediaPaths[0]), /^hero_\d+\.png$/);
  assert.equal(fs.readFileSync(res.mediaPaths[0], "utf8"), "new-png-content");
  assert.equal(fs.readFileSync(path.join(picturesDir, "hero.png"), "utf8"), "existing-hero");
  assert.equal(fs.existsSync(path.join(downloadsDir, "hero.png")), false, "moved out of downloadsDir");
  assert.equal(fs.existsSync(path.join(downloadsDir, "old.png")), true, "pre-existing file untouched");
  assert.ok(res.summary.includes("[已自动落盘 Gemini 媒体]"));
  assert.ok(res.summary.includes(res.mediaPaths[0]));
});

test("gemini auto-archives downloaded video (.mp4) when downloadMedia: true is set", async () => {
  const dir = makeTempDir();
  const downloadsDir = makeTempDir();
  const picturesDir = path.join(makeTempDir(), "nested", "gemini");

  const driverRunner = async (action, target, promptFile) => {
    if (action === "status") return runningStatus(target);
    if (action === "inject") {
      const text = await fsp.readFile(promptFile, "utf8");
      const { taskId, receiptPath } = parseInjected(text);
      await fsp.writeFile(
        receiptPath,
        JSON.stringify(makeReceipt(taskId, { summary: "done" })),
        "utf8"
      );
      return { ok: true, target, mode: "uia", injected: true };
    }
    if (action === "download_media") {
      setTimeout(() => {
        fs.writeFileSync(path.join(downloadsDir, "clip.mp4"), "mp4-binary-data", "utf8");
      }, 30);
      return { ok: true, clicked: true, buttonName: "Download video", error: "" };
    }
    throw new Error("unexpected action " + action);
  };

  const res = await dispatchToDesktopAgent({
    target: "gemini",
    prompt: "export output",
    downloadMedia: true,
    receiptsDir: dir,
    downloadsDir,
    picturesDir,
    downloadTimeoutMs: 2000,
    driverRunner,
    timeoutMs: 3000,
    pollIntervalMs: 20,
  });

  assert.equal(res.ok, true);
  assert.equal(res.mediaPaths.length, 1);
  assert.equal(path.basename(res.mediaPaths[0]), "clip.mp4");
  assert.equal(fs.readFileSync(res.mediaPaths[0], "utf8"), "mp4-binary-data");
  assert.equal(fs.existsSync(path.join(downloadsDir, "clip.mp4")), false);
  assert.ok(res.summary.includes("[已自动落盘 Gemini 媒体]"));
  assert.ok(res.summary.includes(res.mediaPaths[0]));
});

test("gemini media archive is a graceful no-op when no download button is found or not triggered", async () => {
  const dir = makeTempDir();
  const downloadsDir = makeTempDir();
  const picturesDir = makeTempDir();

  // Case 1: triggered by prompt, but driver reports clicked: false (no download button)
  let downloadCalls = 0;
  const noBtnRunner = async (action, target, promptFile) => {
    if (action === "status") return runningStatus(target);
    if (action === "inject") {
      const text = await fsp.readFile(promptFile, "utf8");
      const { taskId, receiptPath } = parseInjected(text);
      await fsp.writeFile(
        receiptPath,
        JSON.stringify(makeReceipt(taskId, { summary: "已生成图片但按钮不可见" })),
        "utf8"
      );
      return { ok: true, target, mode: "uia", injected: true };
    }
    if (action === "download_media") {
      downloadCalls += 1;
      return { ok: true, clicked: false, buttonName: "", error: "no download button found" };
    }
    throw new Error("unexpected action " + action);
  };

  const resNoBtn = await dispatchToDesktopAgent({
    target: "gemini",
    prompt: "画一张小猫插画",
    receiptsDir: dir,
    downloadsDir,
    picturesDir,
    downloadTimeoutMs: 500,
    driverRunner: noBtnRunner,
    timeoutMs: 3000,
    pollIntervalMs: 20,
  });

  assert.equal(resNoBtn.ok, true);
  assert.equal(downloadCalls, 1);
  assert.deepEqual(resNoBtn.mediaPaths, []);
  assert.equal(resNoBtn.summary.includes("[已自动落盘 Gemini 媒体]"), false);

  // Case 2: normal text task does not trigger download_media at all
  const plainRunner = async (action, target, promptFile) => {
    if (action === "status") return runningStatus(target);
    if (action === "inject") {
      const text = await fsp.readFile(promptFile, "utf8");
      const { taskId, receiptPath } = parseInjected(text);
      await fsp.writeFile(
        receiptPath,
        JSON.stringify(makeReceipt(taskId, { summary: "plain answer" })),
        "utf8"
      );
      return { ok: true, target, mode: "uia", injected: true };
    }
    throw new Error("should not call " + action);
  };

  const resPlain = await dispatchToDesktopAgent({
    target: "gemini",
    prompt: "总结今天的会议纪要",
    receiptsDir: dir,
    downloadsDir,
    picturesDir,
    downloadTimeoutMs: 500,
    driverRunner: plainRunner,
    timeoutMs: 3000,
    pollIntervalMs: 20,
  });

  assert.equal(resPlain.ok, true);
  assert.deepEqual(resPlain.mediaPaths, []);
  assert.equal(resPlain.summary, "plain answer");
});

test("ensureDesktopAppReady waits for gemini uiaActive and inputFound after wake", async () => {
  const calls = [];
  let statusCount = 0;
  const driverRunner = async (action, target) => {
    calls.push(`${action}:${target}`);
    if (action === "status") {
      statusCount += 1;
      // First call (pre-wake) and second call (immediately post-wake) still report UIA inactive.
      if (statusCount <= 2) {
        return runningStatus(target, { uiaActive: false, inputFound: false, mode: "fallback-paste" });
      }
      return runningStatus(target, { uiaActive: true, inputFound: true, mode: "uia" });
    }
    if (action === "wake") {
      return { ok: true, target, woke: true, hwnd: 1234 };
    }
    throw new Error("unexpected action " + action);
  };

  const res = await ensureDesktopAppReady({
    target: "gemini",
    autoLaunch: false,
    launchWaitMs: 2000,
    pollIntervalMs: 10,
    driverRunner,
  });

  assert.equal(res.ok, true);
  assert.equal(res.woke, true);
  assert.equal(res.status.uiaActive, true);
  assert.equal(res.status.inputFound, true);
  assert.equal(statusCount, 3);
  assert.deepEqual(calls, ["status:gemini", "wake:gemini", "status:gemini", "status:gemini"]);
});

test("getDesktopBridgeStatus probes multiple targets concurrently", async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  const driverRunner = async (action, target) => {
    assert.equal(action, "status");
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((r) => setTimeout(r, 40));
    inFlight -= 1;
    return runningStatus(target);
  };

  const res = await getDesktopBridgeStatus({ targets: ["gemini", "muse"], driverRunner });
  assert.equal(res.gemini.ok, true);
  assert.equal(res.muse.ok, true);
  assert.equal(maxInFlight, 2);
});

test("ensureDesktopAppReady auto-relaunches gemini with accessibility when uiaActive stays false after wake", async () => {
  let relaunchCalls = 0;
  let relaunched = false;
  const driverRunner = async (action, target) => {
    if (action === "status") {
      if (!relaunched) {
        return runningStatus(target, { uiaActive: false, inputFound: false, mode: "fallback-paste", generating: false });
      }
      return runningStatus(target, { uiaActive: true, inputFound: true, mode: "uia", generating: false });
    }
    if (action === "wake") {
      return { ok: true, target, woke: true, hwnd: 1234 };
    }
    throw new Error("unexpected action " + action);
  };

  const res = await ensureDesktopAppReady({
    target: "gemini",
    autoLaunch: true,
    launchWaitMs: 300,
    pollIntervalMs: 10,
    driverRunner,
    relauncher: async () => {
      relaunchCalls += 1;
      relaunched = true;
      return { ok: true, launched: true };
    },
  });

  assert.equal(res.ok, true);
  assert.equal(relaunchCalls, 1);
  assert.equal(res.launched, true);
  assert.equal(res.status.uiaActive, true);
  assert.equal(res.status.inputFound, true);
});

test("concurrent gemini and muse dispatches serialize inject via global UIA lock while polling stays parallel", async () => {
  const dir = makeTempDir();
  let injectInFlight = 0;
  let maxInjectInFlight = 0;
  const injectOrder = [];

  const driverRunner = async (action, target, promptFile) => {
    if (action === "status") return runningStatus(target);
    if (action === "inject") {
      injectInFlight += 1;
      maxInjectInFlight = Math.max(maxInjectInFlight, injectInFlight);
      injectOrder.push(`start:${target}`);
      const text = await fsp.readFile(promptFile, "utf8");
      const { taskId, receiptPath } = parseInjected(text);
      await new Promise((r) => setTimeout(r, 60));
      injectOrder.push(`end:${target}`);
      injectInFlight -= 1;
      // Write receipts later so both polls run concurrently after releasing the lock.
      setTimeout(() => {
        fs.writeFileSync(receiptPath, JSON.stringify(makeReceipt(taskId, { summary: `${target} done` })), "utf8");
      }, 80);
      return { ok: true, target, mode: "uia", injected: true };
    }
    throw new Error("unexpected action " + action);
  };

  const [g, m] = await Promise.all([
    dispatchToDesktopAgent({
      target: "gemini",
      prompt: "task g",
      receiptsDir: dir,
      driverRunner,
      timeoutMs: 3000,
      pollIntervalMs: 15,
    }),
    dispatchToDesktopAgent({
      target: "muse",
      prompt: "task m",
      receiptsDir: dir,
      driverRunner,
      museOfflineChecker: () => false,
      timeoutMs: 3000,
      pollIntervalMs: 15,
    }),
  ]);

  assert.equal(g.ok, true);
  assert.equal(m.ok, true);
  assert.equal(maxInjectInFlight, 1, "global UIA lock must serialize inject across targets");
  assert.equal(injectOrder.length, 4);
  assert.equal(injectOrder[0].startsWith("start:"), true);
  assert.equal(injectOrder[1].replace("end:", ""), injectOrder[0].replace("start:", ""));
});

test("GEMINI_LAUNCH_ARGS includes accessibility and anti-occlusion flags", () => {
  assert.ok(Array.isArray(GEMINI_LAUNCH_ARGS));
  assert.ok(GEMINI_LAUNCH_ARGS.includes("--force-renderer-accessibility"));
  assert.ok(GEMINI_LAUNCH_ARGS.includes("--disable-features=CalculateNativeWinOcclusion"));
  assert.ok(GEMINI_LAUNCH_ARGS.includes("--disable-backgrounding-occluded-windows"));
});

test("muse dispatch with inboxTaskId advertises remote MCP tools and avoids misleading local-file ban", async () => {
  const dir = makeTempDir();
  let injectedText = "";
  let createdReceiptPath = "";
  const inboxTaskId = "ib_muse_caps_001";

  const driverRunner = async (action, target, promptFile) => {
    if (action === "status") return runningStatus(target);
    if (action === "inject") {
      injectedText = await fsp.readFile(promptFile, "utf8");
      await fsp.writeFile(
        createdReceiptPath,
        JSON.stringify({
          taskId: inboxTaskId,
          status: "done",
          summary: "caps checked",
          filesChanged: [],
          nextSteps: [],
        }),
        "utf8"
      );
      return { ok: true, target, mode: "uia-paste", injected: true };
    }
    throw new Error("unexpected action " + action);
  };

  const res = await dispatchToDesktopAgent({
    target: "muse",
    prompt: "检查仓库并修改代码",
    receiptsDir: dir,
    driverRunner,
    museOfflineChecker: () => false,
    inboxTaskId,
    onTaskCreated: async ({ receiptPath }) => {
      createdReceiptPath = receiptPath;
    },
    timeoutMs: 3000,
    pollIntervalMs: 20,
  });

  assert.equal(res.ok, true);
  assert.ok(injectedText.includes("办公室远程 MCP 网关"));
  assert.ok(injectedText.includes("edit_file"));
  assert.ok(injectedText.includes("run_shell"));
  assert.ok(injectedText.includes("office_complete_inbox"));
  assert.equal(injectedText.includes("不要写本地文件"), false);
});

test("ensureDesktopAppReady wakes newly launched gemini after consecutive running+uiaActive:false polls", async () => {
  const calls = [];
  let statusCount = 0;
  let wakeCalls = 0;
  let launchCalls = 0;

  const driverRunner = async (action, target) => {
    calls.push(`${action}:${target}`);
    if (action === "status") {
      statusCount += 1;
      if (statusCount === 1) {
        return { ok: true, target, running: false, mode: "unavailable" };
      }
      if (wakeCalls === 0) {
        return runningStatus(target, { uiaActive: false, inputFound: false, mode: "fallback-paste" });
      }
      return runningStatus(target, { uiaActive: true, inputFound: true, mode: "uia" });
    }
    if (action === "wake") {
      wakeCalls += 1;
      return { ok: true, target, woke: true, hwnd: 1234 };
    }
    throw new Error("unexpected action " + action);
  };

  const res = await ensureDesktopAppReady({
    target: "gemini",
    autoLaunch: true,
    launchWaitMs: 2000,
    pollIntervalMs: 10,
    driverRunner,
    launcher: () => {
      launchCalls += 1;
      return { ok: true, launched: true };
    },
  });

  assert.equal(res.ok, true);
  assert.equal(res.launched, true);
  assert.equal(res.woke, true);
  assert.equal(launchCalls, 1);
  assert.equal(wakeCalls, 1);
  assert.equal(res.status.uiaActive, true);
  assert.equal(res.status.inputFound, true);
  assert.deepEqual(calls, [
    "status:gemini",
    "status:gemini",
    "status:gemini",
    "status:gemini",
    "wake:gemini",
    "status:gemini",
  ]);
});

test("ensureDesktopAppReady wakes hidden gemini window even when cached uiaActive is true", async () => {
  const calls = [];
  let hidden = true;
  const driverRunner = async (action, target) => {
    calls.push(`${action}:${target}`);
    if (action === "status") {
      return runningStatus(target, { hidden, minimized: false, uiaActive: true, inputFound: true });
    }
    if (action === "wake") {
      hidden = false;
      return { ok: true, target, woke: true, hwnd: 1234 };
    }
    throw new Error("unexpected action " + action);
  };

  const res = await ensureDesktopAppReady({
    target: "gemini",
    autoLaunch: false,
    launchWaitMs: 1000,
    pollIntervalMs: 10,
    driverRunner,
  });

  assert.equal(res.ok, true);
  assert.equal(res.woke, true);
  assert.equal(res.status.hidden, false);
  assert.deepEqual(calls, ["status:gemini", "wake:gemini", "status:gemini"]);
});

test("timeout result marks injected:true alongside timedOut:true", async () => {
  const dir = makeTempDir();
  const driverRunner = async (action, target) => {
    if (action === "status") return runningStatus(target);
    if (action === "inject") return { ok: true, target, mode: "uia", injected: true };
    throw new Error("unexpected action " + action);
  };

  const res = await dispatchToDesktopAgent({
    target: "gemini",
    prompt: "slow task",
    receiptsDir: dir,
    driverRunner,
    timeoutMs: 80,
    pollIntervalMs: 20,
    extendWhileGenerating: false,
  });

  assert.equal(res.ok, false);
  assert.equal(res.injected, true);
  assert.equal(res.timedOut, true);
  assert.equal(res.fallbackSuggested, true);
});

test("extendWhileGenerating extends deadline when status reports generating:true", async () => {
  const dir = makeTempDir();
  let statusChecks = 0;
  let injectedTaskId = "";
  let injectedReceipt = "";

  const driverRunner = async (action, target, promptFile) => {
    if (action === "status") {
      statusChecks += 1;
      return runningStatus(target, { generating: statusChecks >= 2 });
    }
    if (action === "inject") {
      const text = await fsp.readFile(promptFile, "utf8");
      const parsed = parseInjected(text);
      injectedTaskId = parsed.taskId;
      injectedReceipt = parsed.receiptPath;
      setTimeout(() => {
        fsp.writeFile(injectedReceipt, JSON.stringify(makeReceipt(injectedTaskId, { summary: "finished in grace" })), "utf8");
      }, 170);
      return { ok: true, target, mode: "uia", injected: true };
    }
    throw new Error("unexpected action " + action);
  };

  const res = await dispatchToDesktopAgent({
    target: "gemini",
    prompt: "grace task",
    receiptsDir: dir,
    driverRunner,
    timeoutMs: 90,
    extendWhileGenerating: true,
    maxTimeoutMs: 600,
    pollIntervalMs: 25,
  });

  assert.equal(res.ok, true);
  assert.equal(res.summary, "finished in grace");
  assert.ok(statusChecks >= 2, "should probe status when initial deadline expires");
});
