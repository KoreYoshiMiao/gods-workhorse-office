#!/usr/bin/env node
/**
 * Zero-dependency stdio-to-HTTP Streamable MCP proxy.
 * Uses built-in Node.js fetch + readline (Node 20+).
 * Reads auth tokens dynamically from the environment, HKCU\Environment on Windows,
 * or the macOS Keychain for MUSE4AI_KEY.
 */

import readline from 'node:readline';
import { execFileSync } from 'node:child_process';

function parseArgs(argv) {
  const opts = {
    url: '',
    tokenEnv: '',
    headers: {},
    allowTools: null,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--url') {
      opts.url = argv[++i] ?? '';
    } else if (arg.startsWith('--url=')) {
      opts.url = arg.slice('--url='.length);
    } else if (arg === '--token-env') {
      opts.tokenEnv = argv[++i] ?? '';
    } else if (arg.startsWith('--token-env=')) {
      opts.tokenEnv = arg.slice('--token-env='.length);
    } else if (arg === '--header') {
      addHeader(opts.headers, argv[++i] ?? '');
    } else if (arg.startsWith('--header=')) {
      addHeader(opts.headers, arg.slice('--header='.length));
    } else if (arg === '--allow-tools') {
      opts.allowTools = parseAllowTools(argv[++i] ?? '');
    } else if (arg.startsWith('--allow-tools=')) {
      opts.allowTools = parseAllowTools(arg.slice('--allow-tools='.length));
    } else if (arg === '--help' || arg === '-h') {
      process.stderr.write(
        'Usage: node proxy.mjs --url <http://...> [--token-env <ENV>] [--header Key:Value]... [--allow-tools t1,t2]\n'
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (!opts.url) {
    throw new Error('Missing required --url <http://...> argument');
  }
  return opts;
}

function addHeader(target, raw) {
  const idx = raw.indexOf(':');
  if (idx <= 0) {
    throw new Error(`Invalid --header value (expected Key:Value): ${raw}`);
  }
  const key = raw.slice(0, idx).trim();
  const value = raw.slice(idx + 1).trim();
  if (!key) {
    throw new Error(`Empty header name in --header: ${raw}`);
  }
  target[key] = value;
}

function parseAllowTools(raw) {
  return new Set(
    raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  );
}

function resolveTokenFromEnvOrRegistry(envName) {
  if (!envName) return '';
  const fromProcess = process.env[envName];
  if (typeof fromProcess === 'string' && fromProcess.trim()) {
    return fromProcess.trim();
  }
  if (process.platform === 'win32') {
    try {
      const out = execFileSync(
        'reg.exe',
        ['query', 'HKCU\\Environment', '/v', envName],
        { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }
      );
      const escaped = envName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(`^\\s*${escaped}\\s+REG_(?:SZ|EXPAND_SZ)\\s+(.*)$`, 'im');
      const match = out.match(re);
      if (match && match[1]) {
        return match[1].trim();
      }
    } catch {
      // Ignore missing registry key or query error; caller handles an empty token.
    }
  }

  if (process.platform === 'darwin' && envName === 'MUSE4AI_KEY') {
    try {
      const out = execFileSync(
        'security',
        ['find-generic-password', '-s', 'muse4ai', '-a', 'MUSE4AI_KEY', '-w'],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 4000 }
      );
      const token = out.trim();
      if (token) return token;
    } catch {
      // Ignore missing/locked Keychain item or unavailable security CLI.
    }
  }
  return '';
}

function writeJsonLine(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function filterMessage(msg, reqMethod, allowTools) {
  if (!msg || typeof msg !== 'object' || !allowTools) return msg;
  if (reqMethod === 'tools/list' && msg.result && Array.isArray(msg.result.tools)) {
    return {
      ...msg,
      result: {
        ...msg.result,
        tools: msg.result.tools.filter((tool) => tool && allowTools.has(tool.name)),
      },
    };
  }
  return msg;
}

function hasId(msg) {
  return Boolean(
    msg &&
      typeof msg === 'object' &&
      Object.prototype.hasOwnProperty.call(msg, 'id') &&
      msg.id !== undefined &&
      msg.id !== null
  );
}

async function consumeSseStream(res, reqMethod, isNotification, allowTools) {
  if (!res.body) return;
  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let dataLines = [];

  const flushEvent = () => {
    if (dataLines.length === 0) return;
    const payload = dataLines.join('\n').trim();
    dataLines = [];
    if (!payload || payload === '[DONE]') return;
    try {
      const parsed = JSON.parse(payload);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          const filtered = filterMessage(item, reqMethod, allowTools);
          if (!isNotification || hasId(filtered)) {
            writeJsonLine(filtered);
          }
        }
      } else {
        const filtered = filterMessage(parsed, reqMethod, allowTools);
        if (!isNotification || hasId(filtered)) {
          writeJsonLine(filtered);
        }
      }
    } catch (err) {
      process.stderr.write(`[mcp-stdio-proxy] Invalid JSON in SSE event: ${err.message}\n`);
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let newlineIdx;
    while ((newlineIdx = buffer.indexOf('\n')) !== -1) {
      let line = buffer.slice(0, newlineIdx);
      buffer = buffer.slice(newlineIdx + 1);
      if (line.endsWith('\r')) line = line.slice(0, -1);
      if (line === '') {
        flushEvent();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.startsWith('data: ') ? line.slice(6) : line.slice(5));
      }
    }
  }

  buffer += decoder.decode();
  if (buffer) {
    for (let line of buffer.split(/\r?\n/)) {
      if (line === '') {
        flushEvent();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.startsWith('data: ') ? line.slice(6) : line.slice(5));
      }
    }
  }
  flushEvent();
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`[mcp-stdio-proxy] ${err.message}\n`);
    process.exit(2);
  }

  const token = resolveTokenFromEnvOrRegistry(opts.tokenEnv);
  if (opts.tokenEnv && !token) {
    process.stderr.write(`[mcp-stdio-proxy] Warning: env var ${opts.tokenEnv} is unset or empty\n`);
  }

  let sessionId = '';
  let initBarrier = Promise.resolve();
  let stdinClosed = false;
  let pending = 0;

  const maybeExit = () => {
    if (stdinClosed && pending === 0) {
      process.exit(0);
    }
  };

  const handleRawLine = async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;

    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch (err) {
      process.stderr.write(`[mcp-stdio-proxy] Invalid JSON-RPC line: ${err.message}\n`);
      return;
    }

    const reqHasId = hasId(msg);
    const reqMethod = msg && typeof msg === 'object' ? msg.method : undefined;
    const isNotification = !Array.isArray(msg) && !reqHasId;

    // Strict anti-recursion / allowlist enforcement on tools/call.
    if (
      opts.allowTools &&
      msg &&
      typeof msg === 'object' &&
      !Array.isArray(msg) &&
      reqMethod === 'tools/call'
    ) {
      const toolName = msg.params && typeof msg.params === 'object' ? msg.params.name : '';
      if (!opts.allowTools.has(toolName)) {
        if (reqHasId) {
          writeJsonLine({
            jsonrpc: '2.0',
            id: msg.id,
            error: {
              code: -32602,
              message: `Tool "${String(toolName || '')}" is blocked by --allow-tools policy`,
            },
          });
        }
        return;
      }
    }

    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...opts.headers,
    };
    if (token && !Object.keys(headers).some((k) => k.toLowerCase() === 'authorization')) {
      headers.Authorization = `Bearer ${token}`;
    }
    if (sessionId) {
      headers['Mcp-Session-Id'] = sessionId;
    }

    let res;
    try {
      res = await fetch(opts.url, {
        method: 'POST',
        headers,
        body: JSON.stringify(msg),
      });
    } catch (err) {
      if (reqHasId) {
        writeJsonLine({
          jsonrpc: '2.0',
          id: msg.id,
          error: {
            code: -32000,
            message: `Upstream connection error: ${err.message}`,
          },
        });
      }
      return;
    }

    const nextSessionId = res.headers.get('mcp-session-id');
    if (nextSessionId) {
      sessionId = nextSessionId;
    }

    if (res.status === 202 || res.status === 204) {
      try {
        await res.body?.cancel();
      } catch {
        // Ignore cancellation errors.
      }
      return;
    }

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('text/event-stream')) {
      await consumeSseStream(res, reqMethod, isNotification, opts.allowTools);
      return;
    }

    const bodyText = await res.text();
    if (!bodyText.trim()) {
      if (!res.ok && reqHasId) {
        writeJsonLine({
          jsonrpc: '2.0',
          id: msg.id,
          error: {
            code: -32000,
            message: `Upstream HTTP ${res.status}`,
          },
        });
      }
      return;
    }

    let parsed;
    try {
      parsed = JSON.parse(bodyText);
    } catch {
      if (reqHasId) {
        writeJsonLine({
          jsonrpc: '2.0',
          id: msg.id,
          error: {
            code: -32000,
            message: `Upstream HTTP ${res.status}: ${bodyText.slice(0, 300)}`,
          },
        });
      }
      return;
    }

    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        const filtered = filterMessage(item, reqMethod, opts.allowTools);
        if (!isNotification || hasId(filtered)) {
          writeJsonLine(filtered);
        }
      }
    } else {
      const filtered = filterMessage(parsed, reqMethod, opts.allowTools);
      if (!isNotification || hasId(filtered)) {
        writeJsonLine(filtered);
      }
    }
  };

  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    pending++;
    let isInitOrNotifyInit = false;
    try {
      const peek = JSON.parse(trimmed);
      isInitOrNotifyInit =
        peek &&
        typeof peek === 'object' &&
        (peek.method === 'initialize' || peek.method === 'notifications/initialized');
    } catch {
      // Handled inside handleRawLine.
    }

    const run = initBarrier.then(() => handleRawLine(trimmed));
    if (isInitOrNotifyInit) {
      initBarrier = run.catch(() => {});
    }

    run
      .catch((err) => {
        process.stderr.write(`[mcp-stdio-proxy] Unhandled error: ${err.message}\n`);
      })
      .finally(() => {
        pending--;
        maybeExit();
      });
  });

  rl.on('close', () => {
    stdinClosed = true;
    maybeExit();
  });
}

main().catch((err) => {
  process.stderr.write(`[mcp-stdio-proxy] Fatal: ${err.message}\n`);
  process.exit(1);
});
