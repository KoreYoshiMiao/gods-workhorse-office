# AgentHub Mesh v0.2 Roadmap — Open-Source AI Desktop Pet (`crosspet`) & Agent HUD Integration

## 1. Background & Goal

In **v0.1**, `agenthub-mesh` ships with:
- Five animated community mascot characters in the Command Room & bottom status bar (`DSH 大肥鱼`, `Gemini 哈基米`, `Codex 白龙女`, `Antigravity 反重力`, `Muse 小缪`) with live CSS state animations (`idle` / `thinking` / `working` / `blocked`). Source code is MIT-licensed; fan-art sprites under `assets/mascots/` are clearly attributed to `savanna0425/llm-pet`, `lokicorvus/crosspet`, and original artists **ZipZipPipe** / **上善 (上善无形)** under **Non-Commercial / CC BY-NC-SA 4.0** terms (see `THIRD_PARTY_NOTICES.md`).
- A real-time Server-Sent Events stream at **`GET http://127.0.0.1:47880/api/events`** (and snapshot endpoint **`GET /api/state`**) broadcasting live commander and active-engine states.
- Reserved UI & Plugin Hub extension slots for **Desktop Pet Linkage** and **Agent HUD**.

In **v0.2**, we will turn those reserved extension slots into one-click optional plugins for:
1. **Cross-AI Desktop Pet (`lokicorvus/crosspet`)**: automatically switch and animate the desktop pet to match whoever is currently commanding or executing work in `agenthub-mesh`.
2. **Agent HUD Embedded Module**: optionally embed quota, balance, active session, and rate-limit telemetry directly inside the `agenthub-mesh` workbench top bar or collapsible drawer.

---

## 2. Research Findings: `lokicorvus/crosspet`

- **Repository**: [github.com/lokicorvus/crosspet](https://github.com/lokicorvus/crosspet)
- **What it does**: A cross-platform desktop mascot that dynamically switches characters and plays state-aware animations (thinking, reading, writing code, running commands, waiting for approval) based on whichever AI coding assistant is active (`codex`, `deepseek`, `antigravity`, `gemini`, `claude`, etc.).
- **Tech Stack**: Native desktop host (WebView2 on Windows, Swift on macOS) + lightweight integration hook scripts (e.g., `tools/integrate.py` / `claude-hooks`).
- **Licensing & Compliance Boundary (CRITICAL)**:
  - **Source code**: MIT License.
  - **Character artwork & portraits (`characters/`)**: **CC BY-NC-SA 4.0** (Attribution-NonCommercial-ShareAlike).
  - **Compliance rule for `agenthub-mesh`**: We never bundle `crosspet`'s third-party binaries or installers. Source code in `agenthub-mesh` stays MIT-licensed, while the community fan-art sprites and derivative banners/screenshots containing those characters (`assets/mascots/`, `assets/icon.*`, `docs/images/`, `docs/screenshots/`) are explicitly disclosed under **Non-Commercial / CC BY-NC-SA 4.0** with full artist attribution (`THIRD_PARTY_NOTICES.md`, `assets/mascots/LICENSE.md`). In v0.2, we will provide an optional MIT-licensed **bridge adapter** connecting to a user's locally installed `crosspet`.

---

## 3. Shared Event Protocol (Already Live in v0.1)

Both `crosspet` and `Agent HUD` can consume the exact same loopback SSE stream exposed by `hub/server.mjs`:

```http
GET http://127.0.0.1:47880/api/events
Accept: text/event-stream
```

Event payload (`event: agent_state`):

```json
{
  "type": "agent_state",
  "commander": "agy",
  "activeAgents": [
    { "id": "codex", "state": "working", "taskSummary": "实现 Win32 贴合壳" },
    { "id": "agy", "state": "idle", "taskSummary": "" },
    { "id": "dsh", "state": "thinking", "taskSummary": "生成双端汉化补丁" },
    { "id": "gemini_web", "state": "idle", "taskSummary": "" },
    { "id": "muse-ops", "state": "blocked", "taskSummary": "周额度已达 95% 熔断保护" }
  ],
  "timestamp": "2026-12-14T04:00:00.000Z"
}
```

### Engine-to-Pet Character Mapping (v0.2 `crosspet-bridge`)

| `agenthub-mesh` Engine ID | Mascot Concept | Target `crosspet` Persona / State |
|---|---|---|
| `dsh` | 大肥鱼 (DeepSeek Whale/Fish) | `deepseek` (`idle` / `thinking` / `working`) |
| `gemini_web` | 哈基米 (Starlight Cat) | `gemini` (`idle` / `thinking` / `working` / `cooldown`) |
| `codex` | 白龙女 (White Dragon) | `codex` (`idle` / `thinking` / `working`) |
| `agy` | 反重力 (Starlight Cat-Ear) | `antigravity` (`idle` / `thinking` / `working`) |
| `muse-ops` | 小缪 (Meta Muse) | Custom sprite or fallback (`blocked` shows shield pose) |

### Switching Priority Rule
1. If any single engine enters `working` or `thinking`, activate that engine's pet immediately.
2. If multiple engines run in parallel (e.g., 2x Codex + 1x DSH via `cospan`), highlight the most recently updated worker or show a mini multi-pet formation toggle.
3. When all engines return to `idle`, switch back to the current `commander` mascot in calm breathing/sleeping idle state.
4. When `muse-ops` hits `blocked` (95% weekly quota fuse), show a gentle shield badge instead of triggering noisy alerts.

---

## 3.5 "上帝的牛马办公室" Overseer-with-Whip & Group-Chat Pet Choreography (v0.2)

- **Concept**: Embracing the playful **"上帝的牛马办公室" (God's Workhorse Office)** metaphor:
  - The human user sits on the **God / Operator** side.
  - The currently selected Lead (`总指挥` / `commander`) acts as the **Overseer (`监工`)** — visually holding a tiny cartoon whip or baton inside the unified desktop pet stage and Command Room.
  - Whenever an engine is `@mentioned` and enters `thinking` / `working`, the Overseer pet interacts directly with that worker's chibi mascot inside the group chat & desktop pet overlay (e.g., pointing/cracking a playful comic whip cue, dispatching the target teammate to their desk while unmentioned teammates keep snoozing or sipping tea).
- **Implementation Notes**:
  - Reuse `GET /api/events` (`commander` + `activeAgents`) to drive paired **Overseer + Active Worker** animation states rather than single-mascot swaps.
  - Support lightweight pet-to-pet comic emotes / speech bubbles right inside the Command Room timeline and optional `crosspet` desktop layer.

### First-Run Cartoon Speech-Bubble Onboarding Tour (v0.2)

- **Goal**: For users installing manually (without an AI Agent walking them through `DEPLOY_FOR_AGENT.md`), provide an interactive, dismissible **cartoon speech-bubble onboarding wizard** led by our 5 mascots:
  1. **Step 1 — Account & CLI Binding** (`Codex` / `DSH` / `Antigravity` login & `cospan doctor` check)
  2. **Step 2 — Chrome Extension & Gemini Login** (loading `extensions/gemini-browser-mcp-enhanced` and checking `127.0.0.1:8086/health`)
  3. **Step 3 — Muse 95% Quota Guard & Happy Config** (verifying `127.0.0.1:47822/quota` and `happy.toml`)
  4. **Step 4 — First Room & `@mention` Dispatch** (binding a `cwd` and sending the first strict `@` task)
- **Why v0.2**: In v0.1, `DEPLOY_FOR_AGENT.md` + `系统体检` cover agent-assisted onboarding cleanly without bloating the initial release; v0.2 pairs this interactive mascot tour with the unified pet interaction system.

---

## 4. Agent HUD Embedding Plan (v0.2)

- **Why wait until v0.2**: v0.1 stays laser-focused on zero-dependency fast startup and does not bundle external HUD installers.
- **v0.1 Readiness**:
  - Top bar & Plugin Hub already reserve the `agent-hud-slot` extension point.
  - `GET /api/health` and `GET /api/events` already expose live bridge health, Muse weekly quota percentage, Gemini cooldown timers, and active engine states.
- **v0.2 Deliverable**:
  - Detect local **Agent HUD** service/socket if installed on the user's machine.
  - Offer two optional display modes inside `agenthub-mesh`:
    1. **Compact Header Strip**: inline quota rings / remaining percentage bars next to the Command Room header.
    2. **Docked Telemetry Drawer**: expandable side panel showing per-provider quotas, active session counts, and recent token burn without leaving the single `AgentHub Mesh` window.
  - Strictly optional — users who do not install Agent HUD keep the clean minimal v0.1 layout with zero extra background overhead.

---

## 5. WorkBuddy Credit Integration via DSH (v0.2)

- **Goal**: Bring **WorkBuddy** credit / quota pools into `agenthub-mesh` as an additional low-cost compute route by bridging through **DeepSeek Harness (`dsh`)** provider/profile routing.
- **Planned Approach**:
  - Add a guided `workbuddy-via-dsh` provider template & toggle inside `⚙️ 插件与部署库`, allowing users to route `@dsh` (or an optional `@workbuddy` alias) through their local WorkBuddy-backed `dsh` profile without storing plaintext credentials in Git.
  - Surface remaining WorkBuddy credits alongside Muse 95% weekly guard and Agent HUD telemetry in the bottom status bar and `GET /api/health`.
