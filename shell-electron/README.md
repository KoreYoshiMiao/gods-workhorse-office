# AgentHub Mesh Electron Shell

Unified macOS/Windows desktop shell for **Gods Workhorse Office**. It wraps the
existing Hub UI and hosts Happy, Muse4AI, and Gemini in persistent Chromium
views inside one native window.

## Development

```powershell
cd shell-electron
npm install
npm start
```

`npm start` launches Electron against the repository root. The shell probes the
loopback services first and only starts the ones that are not already running.
Hub: `127.0.0.1:47880`, Gemini bridge: `127.0.0.1:8085`, Muse quota guard:
`127.0.0.1:47822`.

Syntax validation without installing Electron:

```powershell
npm run check
```

The check task recursively runs `node --check` over every `.cjs`/`.js` file in
this directory, excluding build output and `node_modules`.

## Packaging

```powershell
npm run build:mac
npm run build:win
```

macOS builds target `dmg` and `zip` for both `arm64` and `x64`. With
`mac.identity` set to `null`, electron-builder uses ad-hoc signing when no
Apple Developer certificate is present. Windows builds a portable executable.

On an unsigned macOS build, first-run Gatekeeper quarantine can be cleared with:

```bash
xattr -cr "/Applications/Gods Workhorse Office.app"
```

## Runtime Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `AGENTHUB_HAPPY_URL` | `https://app.happy.engineering` | Happy page URL |
| `AGENTHUB_MUSE_URL` | `https://muse.meta.ai` | Muse page URL |
| `AGENTHUB_GEMINI_URL` | `https://gemini.google.com/app` | Gemini page URL |
| `AGENTHUB_SKIP_SERVICES` | unset | Set to `1` to skip auto-starting local services |
| `AGENTHUB_FORCE_SYSTEM_NODE` | unset | Set to `1` to use `node` instead of Electron's embedded Node |

The embedded services run through `process.execPath` with
`ELECTRON_RUN_AS_NODE=1`, so a packaged macOS app does not require a separate
Node.js installation. Proxy variables are removed for the bridge and quota
guard, and loopback hosts are added to `NO_PROXY`.

## Embedded Views

- **Happy**: `persist:happy`; injects `patches/happy-zh-cn/happy-zh-cn.js` after
  each main-frame load.
- **Muse4AI**: `persist:muse`; created by `modules/muse4ai-slot.cjs`, which can
  be replaced by a Phase 2 source-level module through its documented plugin
  hooks.
- **Gemini**: `persist:gemini`; a clean Chrome User-Agent is applied and a
  small page shim connects the bundled `content.js` automation to the local
  WebSocket bridge through `preload-gemini.cjs`.

Each embedded tab is wrapped by a 38 px browser bar with back, forward, reload,
address, system-browser, and pop-out controls.

## Muse4AI Phase 2 Interface

`createMuse4AiSlot({ repoRoot, getViewport, plugin, logger })` returns a stable
slot object with `ensureView()`, `load()`, `setTheme()`, `setViewport()`,
`setVisible()`, and `dispose()`. A Phase 2 integration can pass a `plugin`
object implementing any of:

```js
{
  createView({ partition, config, getViewport }),
  afterCreate({ view, config }),
  load({ view, config }),
  setTheme({ view, theme }),
  setViewport({ view, viewport }),
  dispose({ view })
}
```

Unimplemented hooks fall back to the Phase 1 Chromium view behavior.
