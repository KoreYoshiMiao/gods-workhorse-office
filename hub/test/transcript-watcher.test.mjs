import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { RoomStore } from "../lib/rooms.mjs";
import { TranscriptWatcher } from "../lib/transcript-watcher.mjs";

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("TranscriptWatcher auto-creates a room for multi-agent sessions and ignores plain chats", async () => {
  const root = makeTempDir("agenthub-transcript-test-");
  try {
    const roomsFile = path.join(root, "rooms.json");
    const brainRoot = path.join(root, "brain");
    const roomStore = new RoomStore({ filePath: roomsFile, defaultCwd: root });
    roomStore.init();

    const events = [];
    const eventBus = {
      broadcastEvent(type, payload) {
        events.push({ type, payload });
      },
    };

    // Session 1: plain chat without multi-agent tool calls -> should NOT create a room
    const plainDir = path.join(brainRoot, "aaaa1111-plain", ".system_generated", "logs");
    fs.mkdirSync(plainDir, { recursive: true });
    fs.writeFileSync(
      path.join(plainDir, "transcript.jsonl"),
      [
        JSON.stringify({ role: "user", content: "今天天气怎么样？" }),
        JSON.stringify({ role: "assistant", content: "今天晴朗。" }),
      ].join("\n") + "\n",
      "utf8"
    );

    // Session 2: multi-agent session calling subagent + gemini_web -> MUST auto-create 1 room with 2 bubbles
    const multiDir = path.join(brainRoot, "bbbb2222-multi", ".system_generated", "logs");
    fs.mkdirSync(multiDir, { recursive: true });
    const multiFile = path.join(multiDir, "transcript.jsonl");
    fs.writeFileSync(
      multiFile,
      [
        JSON.stringify({ role: "user", content: "帮我并行审查牛马工作室 0.1.5 架构并问哈基米建议" }),
        JSON.stringify({
          type: "tool_call",
          id: "call-1",
          tool_name: "invoke_subagent",
          args: { Role: "架构审查员", Prompt: "检查 hub/server.mjs 路由" },
        }),
        JSON.stringify({
          type: "tool_call",
          id: "call-2",
          tool_name: "call_mcp_tool",
          args: { ServerName: "gemini_web", ToolName: "ask_gemini_web", Arguments: { prompt: "给出三点优化建议" } },
        }),
      ].join("\n") + "\n",
      "utf8"
    );

    const watcher = new TranscriptWatcher({
      roomStore,
      eventBus,
      brainRoot,
      fallbackCwd: root,
    });

    const beforeCount = roomStore.list().length;
    await watcher.scanOnce();
    // Second scan should be idempotent (no duplicate rooms or messages)
    await watcher.scanOnce();

    const rooms = roomStore.list();
    assert.equal(rooms.length, beforeCount + 1, "should create exactly 1 room for the multi-agent session");
    const created = rooms.find((r) => r.name.includes("bbbb2222"));
    assert.ok(created, "room name should include short conversation id");
    assert.match(created.name, /牛马工作室/);

    const msgs = roomStore.messages(created.id);
    assert.equal(msgs.length, 2, "should mirror both multi-agent dispatches without duplicates");
    assert.equal(msgs[0].engine, "agy");
    assert.equal(msgs[1].engine, "gemini_web");
    assert.equal(watcher.getStatus().roomsCreated, 1);
    assert.equal(watcher.getStatus().eventsMirrored, 2);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
