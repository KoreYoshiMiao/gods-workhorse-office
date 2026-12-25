# Third-Party Notices & Upstream Acknowledgments

**God's Workhorse Office / 上帝的牛马办公室** (`agenthub-mesh`) does **not** bundle proprietary installers, upstream `.exe`/`.zip` releases, or extracted upstream `app.asar` binaries. Below we list the MIT-licensed upstream projects, the optional AGPL-licensed external tool engine, the Windows WebView2 runtime SDK, and the community artwork attributions separately:

1. **cospan** — Cross-harness agent orchestration CLI & MCP server
   - Repository: https://github.com/keli-wen/cospan
   - License: MIT
   - Usage: Installed directly by users (or via the Plugin Hub); invoked for local multi-engine dispatch (`codex`, `claude`, `dsh`, `agy`).

2. **GemBridge** — Local HTTPS/MCP task gateway for cloud AI web clients
   - Repository: https://github.com/mingzi206-gh/GemBridge
   - License: MIT
   - Usage: Installed directly by users (or via the Plugin Hub); bridges cloud clients to local workspaces.

3. **gemini-browser-mcp** — Chrome extension bridging MCP to Gemini Web
   - Repository: https://github.com/Walkoud/gemini-browser-mcp
   - Author: Walkoud
   - License: MIT
   - Usage: `extensions/gemini-browser-mcp-enhanced/` is derived from Walkoud's MIT-licensed Chrome extension and enhanced (v1.2.1) to capture generated images via the user's existing browser session without extracting cookies and add MV3 `chrome.alarms` keepalive. Original MIT license terms apply to derived files.

4. **Muse4AI** — Local desktop client & API/MCP wrapper for Meta Muse
   - Repository: https://github.com/andrew-babo/muse4ai
   - License: MIT
   - Usage: Installed directly by users from upstream releases. `patches/muse4ai-zh-cn/` contains only our community Simplified Chinese translation dictionary and reproducible local patch script; no upstream `app.asar` or compiled JS bundle is redistributed.

5. **Happy** — Multi-agent desktop/mobile harness
   - Repository: https://github.com/slopus/happy
   - License: MIT
   - Usage: Installed directly by users from upstream releases. `patches/happy-zh-cn/` contains only our non-invasive DOM Simplified Chinese overlay dictionary and local patch script; no upstream `app.asar` is redistributed.

6. **Microsoft Edge WebView2 SDK** (Windows shell runtime)
   - Downloaded dynamically during local Windows shell compilation (`shell-win/build-shell.ps1`) under Microsoft WebView2 SDK license terms; not committed into Git.

7. **Community AI Mascot Artwork (`assets/mascots/`, `assets/icon.*`, `docs/images/`, `docs/screenshots/`)** — **Non-Commercial / CC BY-NC-SA 4.0**
   - Source repositories: [savanna0425/llm-pet](https://github.com/savanna0425/llm-pet) and [lokicorvus/crosspet](https://github.com/lokicorvus/crosspet)
   - Original character artists & attribution: **ZipZipPipe** (Bilibili), **上善 / 上善无形** (`CC BY-NC-SA 4.0`, DeepSeek whale-maid concept), plus **CrossPet** & **llm-pet** community sprite contributors.
   - Scope & License: While all source code of `agenthub-mesh` is licensed under the MIT License, the community mascot illustrations and derivative icons/banners/screenshots containing these characters (`assets/mascots/`, `assets/icon.*`, `docs/images/` excluding `wechat-group-qr.png`, and `docs/screenshots/`) are fan-art assets subject to attribution and **non-commercial use only** (`CC BY-NC-SA 4.0`; see `assets/mascots/NOTICE-LLM-PET.md` and `assets/mascots/LICENSE.md`). They are unaffiliated with OpenAI, Anthropic, Google, DeepSeek, or Meta Muse.

8. **gemini-local-master-hub** — Optional external stdio subprocess tool engine
   - Repository: https://github.com/441777523/gemini-local-master-hub
   - License: AGPL-3.0-only
   - Usage: This is an **optional** external tool engine that users install on demand and independently into `services/local-tool-engine/`, then run as a **stdio subprocess** managed by `hub/lib/managed-tool-engine.mjs`. This MIT-licensed repository **does not include, copy, or redistribute any AGPL source code or binaries** from `gemini-local-master-hub`; the directory is user-supplied, git-ignored, and any use of it is governed solely by the upstream AGPL-3.0-only terms. If you install it, review that license before distributing anything that bundles it.
