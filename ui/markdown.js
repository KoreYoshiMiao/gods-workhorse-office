/**
 * markdown.js — 轻量、零依赖、安全转义的 Markdown 渲染器
 */

const MENTION_INLINE_RE =
  /[@＠](?:codex|claude-code|claude|cc|克劳德|dsh|deepseek|大肥鱼|agy|antigravity|anti-gravity|反重力|gemini_web|网页gemini|哈基米|gemini|muse-ops|muse|小缪)(?![A-Za-z0-9_-])/gi;

export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function escapeAttr(value) {
  return escapeHtml(value);
}

function sanitizeHttpUrl(raw) {
  const text = String(raw || "").trim();
  if (!/^https?:\/\//i.test(text)) return null;
  try {
    const parsed = new URL(text);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.href;
  } catch {
    return null;
  }
}

function formatInline(rawText) {
  const placeholders = [];
  const hold = (html) => {
    const token = `\u0000H${placeholders.length}\u0000`;
    placeholders.push(html);
    return token;
  };

  let text = String(rawText ?? "");

  // 1. 行内代码优先保护，避免内部符号被格式化
  text = text.replace(/`([^`\r\n]+?)`/g, (_, code) =>
    hold(`<code>${escapeHtml(code)}</code>`)
  );

  // 2. Markdown 链接 [label](https://...)
  text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/gi, (full, label, href) => {
    const safeUrl = sanitizeHttpUrl(href);
    if (!safeUrl) return full;
    return hold(
      `<a href="${escapeAttr(safeUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>`
    );
  });

  // 3. 裸露 HTTP(S) URL
  text = text.replace(/https?:\/\/[^\s<>"'`]+/gi, (rawUrl) => {
    const trailing = rawUrl.match(/[),.;:!?]+$/)?.[0] || "";
    const core = trailing ? rawUrl.slice(0, -trailing.length) : rawUrl;
    const safeUrl = sanitizeHttpUrl(core);
    if (!safeUrl) return rawUrl;
    return (
      hold(
        `<a href="${escapeAttr(safeUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(core)}</a>`
      ) + escapeHtml(trailing)
    );
  });

  // 4. 转义剩余文本并应用行内排版与 @ 提及高亮
  let html = escapeHtml(text);
  html = html.replace(/\*\*([^*\r\n]+?)\*\*/g, "<strong>$1</strong>");
  html = html.replace(/__([^_\r\n]+?)__/g, "<strong>$1</strong>");
  html = html.replace(/(^|[\s(])\*([^*\r\n]+?)\*(?=[\s).,!?:;]|$)/g, "$1<em>$2</em>");
  html = html.replace(MENTION_INLINE_RE, (match) => `<span class="mention">${match}</span>`);

  // 5. 还原占位片段
  return html.replace(/\u0000H(\d+)\u0000/g, (_, idx) => placeholders[Number(idx)] || "");
}

function renderCodeBlock(lang, lines) {
  const label = escapeHtml((lang || "text").trim() || "text");
  const body = escapeHtml(lines.join("\n"));
  return (
    `<div class="code-block">` +
    `<div class="code-head"><span>${label}</span>` +
    `<button class="code-copy" type="button">复制</button></div>` +
    `<pre><code>${body}</code></pre>` +
    `</div>`
  );
}

function renderBlocks(text) {
  const lines = String(text ?? "").replace(/\r\n/g, "\n").split("\n");
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block
    const fence = trimmed.match(/^```([\w.+#-]*)/);
    if (fence) {
      const lang = fence[1] || "code";
      const codeLines = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      out.push(renderCodeBlock(lang, codeLines));
      continue;
    }

    // Horizontal rule
    if (/^(?:---+|===+|\*\*\*+)$/.test(trimmed)) {
      out.push("<hr />");
      i += 1;
      continue;
    }

    // Headings (# .. ####)
    const heading = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (heading) {
      const level = heading[1].length;
      out.push(`<h${level}>${formatInline(heading[2])}</h${level}>`);
      i += 1;
      continue;
    }

    // Blockquote
    if (trimmed.startsWith(">")) {
      const quoteLines = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ""));
        i += 1;
      }
      out.push(`<blockquote>${quoteLines.map(formatInline).join("<br />")}</blockquote>`);
      continue;
    }

    // Unordered list
    if (/^[-*+]\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        items.push(`<li>${formatInline(lines[i].trim().replace(/^[-*+]\s+/, ""))}</li>`);
        i += 1;
      }
      out.push(`<ul>${items.join("")}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(`<li>${formatInline(lines[i].trim().replace(/^\d+\.\s+/, ""))}</li>`);
        i += 1;
      }
      out.push(`<ol>${items.join("")}</ol>`);
      continue;
    }

    // Paragraph
    const paraLines = [];
    while (i < lines.length) {
      const next = lines[i];
      const nextTrim = next.trim();
      if (
        !nextTrim ||
        nextTrim.startsWith("```") ||
        /^(#{1,4})\s+/.test(nextTrim) ||
        nextTrim.startsWith(">") ||
        /^[-*+]\s+/.test(nextTrim) ||
        /^\d+\.\s+/.test(nextTrim) ||
        /^(?:---+|===+|\*\*\*+)$/.test(nextTrim)
      ) {
        break;
      }
      paraLines.push(formatInline(next));
      i += 1;
    }
    out.push(`<p>${paraLines.join("<br />")}</p>`);
  }

  return out.join("");
}

export function renderMarkdown(raw) {
  const text = String(raw ?? "");
  if (!text.trim()) return "";
  return renderBlocks(text);
}
