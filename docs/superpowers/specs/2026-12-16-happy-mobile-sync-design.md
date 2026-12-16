# AgentHub Mesh v0.1.4 — Zero-Token Happy Mobile Command Room Sync Design

**Date:** 2026-12-16  
**Base Version:** v0.1.3 (`daef985`)  
**Target Version:** v0.1.4  
**Scope:** Windows Lite (`shell-win/`) + Electron 45 All-in-One (`shell-electron/`, Windows + macOS)

---

## 1. Problem & Goal
Users running Happy Mobile App (`happy://direct?...` via `happy-agent` Tailcat `mobile_connector`) cannot see or interact with rooms and messages in God's Workhorse Office (`127.0.0.1:47880`).

**Goal:** Synchronize all Command Room rooms, message history, live 5-engine states, and interactive `@mention` dispatching between Hub (`47880`) and Happy Mobile App **with strictly zero extra LLM token consumption**, zero upstream Happy modifications, and zero extra npm dependencies.

## 2. Hard Invariants
1. **Strictly 0 extra LLM tokens**:
   - Never call `POST /v0/agents/:id/send` or mirror messages through a Happy Bot/Session.
   - Never auto-inject `agenthub-office` into Happy's global `mcp.toml` (which would bloat every Happy conversation's system prompt with MCP tool schemas).
   - Only use `happy-agent`'s local REST / Artifact / KV / SSE endpoints.
   - Mobile `@mention` commands dispatch directly via Hub's `dispatchRoomMessage()` — strict `@` routing, zero broadcast.
2. **Zero external dependencies**: Pure Node 22+ built-ins (`node:http`, `node:crypto`, `node:fs`, `node:os`, `node:path`).
3. **Dual-edition parity**: Everything lives inside `hub/`, shared identically by Windows Lite (`<270KB`) and Electron 45 (Windows + macOS).
4. **Silent graceful degradation**: If `happy-agent` is absent or stopped, Hub starts normally and retries gently in the background.
5. **Security & privacy**: Never log or expose `~/.happy/agent/token`, private keys, or Tailcat addresses; `hub/data/happy-sync.json` lives under `hub/data/` (excluded from Git and privacy scans).

## 3. Architecture

```text
Hub (127.0.0.1:47880: RoomStore + EventHub + CospanWatcher)
   ↕  hub/lib/happy-sync.mjs (Node http over local pipe/socket, 0 LLM tokens)
   ↕  POST/PATCH /v0/artifacts  |  PUT /v0/artifacts/:id/api/v1/kv/entry
   ↕  GET /v0/artifacts/:id/api/v1/kv/events?prefix=cmd/  (SSE)
Local happy-agent daemon (Win: \\.\pipe\happy-agent-<sha256> | macOS/Linux: ~/.happy/agent/server.sock)
   ↕  Existing Happy Direct Mobile Tailcat tunnel (24781)
Happy Mobile App → Artifacts → 「🧭 牛马办公室 · 总指挥室」
```

### 3.1 Daemon Discovery (`hub/lib/happy-sync.mjs`)
- Resolve Happy home: `process.env.HAPPY_HOME_DIR` (expanding `~`) or `~/.happy`.
- `agentDir = path.join(happyHome, "agent")`, `tokenPath = path.join(agentDir, "token")`.
- Socket path (exact upstream `localAgentSocketPath` parity):
  - Windows: `\\.\pipe\happy-agent-${sha256(path.win32.resolve(agentDir).toLowerCase())}`
  - macOS/Linux: `path.join(agentDir, "server.sock")`
- Disabled cleanly when `AGENTHUB_HAPPY_SYNC` is `0` / `false` / `off`.

### 3.2 Artifact & KV Schema
- Artifact: `type: "html"`, `title: "🧭 牛马办公室 · 总指挥室"`, `summary: "牛马办公室实时群聊与多引擎 @ 派单看板（零额外 Token 消耗）"`, entry `index.html` loaded from `hub/lib/happy-mobile-artifact.html`.
- Local state file: `hub/data/happy-sync.json` storing `{ artifactId, htmlHash, updatedAt }`. On reconnect, verify via `GET /v0/artifacts/:id` (fallback: search `GET /v0/artifacts?type=html&limit=50` by title before creating) and `PATCH` with `If-Match` if `htmlHash` changed (preserving KV store).
- KV keys (each value kept safely under 180 KiB, well below Happy's 256 KiB limit):
  - `state/agents`: `{ commander, activeAgents, timestamp }`
  - `rooms/index`: `{ rooms: [{ id, name, cwd, members, messageCount, lastMessageAt, updatedAt }], updatedAt }`
  - `rooms/<roomId>/messages`: `{ roomId, roomName, totalCount, truncated, messages: [...latest bounded messages] }`
  - `cmd/<cmdId>` (written by phone, consumed by Hub via SSE `prefix=cmd/`):
    - `send`: `{ id, action: "send", roomId, content, replyToId?, createdAt, status: "queued" }`
    - `create_room`: `{ id, action: "create_room", name, cwd?, members?, createdAt, status: "queued" }`
    - Hub updates `cmd/<cmdId>` status to `"processing"` → `"done"` / `"error"` (deduplicated by `cmdId`, ignoring already-handled entries).

### 3.3 Mobile Artifact UI (`hub/lib/happy-mobile-artifact.html`)
- Self-contained HTML/CSS/JS using only `/api/v1/style.css` and `/api/v1/client.js` (`window.happy`), zero external CDNs.
- Light/dark native theming via `--happy-*` CSS custom properties and `env(safe-area-inset-*)`.
- Room switcher drawer + "+ 新建房间" modal, live 5-engine status strip, full room message timeline (safe text escaping + basic code/inline markdown rendering, quote-reply, status badges), quick `@` mention buttons (`@codex`, `@dsh`, `@反重力`, `@哈基米`, `@小缪`), and composer sending directly through `happy.kv.set("cmd/...")`.

### 3.4 Hub Integration
- `hub/lib/events.mjs`: add lightweight `addListener(fn)` / `removeListener(fn)` on `EventHub` so `agent_state`, `room_list`, and `room_message` (including `cospan-watcher.mjs` mirrors and `/mcp` dispatches) automatically notify `HappySyncBridge`.
- `hub/server.mjs`: instantiate, start, and gracefully stop `HappySyncBridge`; surface non-secret `happySync` status in `GET /api/health`.

## 4. Verification Plan
- `npm run check` (including `hub/lib/happy-sync.mjs`) and `shell-electron` `npm run check`.
- Automated Node unit/integration test (`hub/test/happy-sync.test.mjs`) spinning up a real Unix/Windows-pipe mock `happy-agent` HTTP+SSE server verifying:
  - Artifact creation & idempotent reuse / HTML hash upgrade via `PATCH` + `If-Match`;
  - Real-time push of rooms, messages, and agent states to KV;
  - Two-way SSE `cmd/*` consumption (`send` + `create_room`) with deduplication;
  - Zero calls to `/v0/agents` or `/send` (proving zero LLM inference);
  - Graceful degradation when daemon is offline.
- Pre-push privacy scan: `powershell -ExecutionPolicy Bypass -File scripts/scan-privacy.ps1`.
