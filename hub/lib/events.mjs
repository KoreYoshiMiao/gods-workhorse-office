/**
 * Canonical live agent state + Server-Sent Events transport.
 *
 * The stream is intentionally tiny and dependency-free so the v0.1 UI, the
 * future desktop-pet bridge, and Agent HUD can all consume the same protocol.
 */

export const ENGINE_IDS = Object.freeze([
  "codex",
  "claude",
  "agy",
  "dsh",
  "gemini_web",
  "muse-ops",
]);

export const AGENT_STATES = Object.freeze(["idle", "thinking", "working", "blocked"]);
const STATE_SET = new Set(AGENT_STATES);
const SUMMARY_LIMIT = 180;

function nowIso() {
  return new Date().toISOString();
}

function cleanSummary(value) {
  const text = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  return text.length > SUMMARY_LIMIT ? `${text.slice(0, SUMMARY_LIMIT - 1)}…` : text;
}

export class EventHub {
  constructor({
    engines = ENGINE_IDS,
    commander = "agy",
    heartbeatMs = 15_000,
  } = {}) {
    this.engines = [...engines];
    this.commander = engines.includes(commander) ? commander : engines[0] || "agy";
    this.theme = "light";
    this.timestamp = nowIso();
    this.clients = new Set();
    this.listeners = new Set();
    this.agents = new Map(
      this.engines.map((id) => [id, { id, state: "idle", taskSummary: "" }])
    );

    this.heartbeatMs = heartbeatMs;
    this.heartbeatTimer = setInterval(() => this.heartbeat(), heartbeatMs);
    this.heartbeatTimer.unref?.();
  }

  snapshot() {
    return {
      type: "agent_state",
      commander: this.commander,
      theme: this.theme,
      activeAgents: this.engines.map((id) => ({ ...this.agents.get(id) })),
      timestamp: this.timestamp,
    };
  }

  setTheme(theme) {
    const next = theme === "dark" ? "dark" : "light";
    if (this.theme === next) return false;
    this.theme = next;
    this.timestamp = nowIso();
    this.broadcastEvent("theme", { type: "theme", theme: this.theme, timestamp: this.timestamp });
    this.broadcast();
    return true;
  }

  getAgent(id) {
    const agent = this.agents.get(id);
    return agent ? { ...agent } : null;
  }

  setCommander(commander) {
    if (!this.engines.includes(commander)) {
      throw new Error(`Unknown commander: ${commander}`);
    }
    if (this.commander === commander) return false;
    this.commander = commander;
    this.timestamp = nowIso();
    this.broadcast();
    return true;
  }

  setAgentState(id, state, taskSummary = "") {
    const agent = this.agents.get(id);
    if (!agent) throw new Error(`Unknown engine: ${id}`);
    if (!STATE_SET.has(state)) throw new Error(`Invalid agent state: ${state}`);

    const summary = cleanSummary(taskSummary);
    if (agent.state === state && agent.taskSummary === summary) return false;

    agent.state = state;
    agent.taskSummary = summary;
    this.timestamp = nowIso();
    this.broadcast();
    return true;
  }

  attach(req, res) {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
      "Access-Control-Allow-Origin": "*",
    });
    res.flushHeaders?.();

    const client = { res };
    this.clients.add(client);

    this.writeRaw(res, "retry: 3000\n\n");
    this.writeEvent(res, "agent_state", this.snapshot());
    this.writeEvent(res, "theme", { type: "theme", theme: this.theme, timestamp: this.timestamp });

    const detach = () => {
      this.clients.delete(client);
    };
    req.on("close", detach);
    req.on("aborted", detach);
    res.on("close", detach);
    return client;
  }

  broadcast() {
    const payload = this.snapshot();
    this.broadcastEvent("agent_state", payload);
  }

  addListener(fn) {
    if (typeof fn !== "function") return () => {};
    this.listeners.add(fn);
    return () => this.removeListener(fn);
  }

  removeListener(fn) {
    this.listeners.delete(fn);
  }

  notifyListeners(event, payload) {
    for (const fn of [...this.listeners]) {
      try {
        fn(event, payload);
      } catch {
        // Internal listeners must never break the SSE broadcast path.
      }
    }
  }

  broadcastEvent(event, payload) {
    // Background consumers (Happy Mobile sync, watchers) must see every event
    // even when no browser SSE client is attached.
    this.notifyListeners(event, payload);
    for (const client of [...this.clients]) {
      const ok = this.writeEvent(client.res, event, payload);
      if (!ok) this.clients.delete(client);
    }
  }

  heartbeat() {
    for (const client of [...this.clients]) {
      const ok = this.writeRaw(client.res, ": keepalive\n\n");
      if (!ok) this.clients.delete(client);
    }
  }

  writeEvent(res, event, payload) {
    return this.writeRaw(res, `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
  }

  writeRaw(res, chunk) {
    if (!res || res.writableEnded || res.destroyed) return false;
    try {
      res.write(chunk);
      return true;
    } catch {
      return false;
    }
  }

  close() {
    clearInterval(this.heartbeatTimer);
    for (const client of [...this.clients]) {
      try {
        client.res.end();
      } catch {
        // Ignore already-closed streams.
      }
    }
    this.clients.clear();
    this.listeners.clear();
  }
}
