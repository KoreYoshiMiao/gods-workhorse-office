/**
 * diff-drawer.js — Git Diff 审查抽屉（浏览器 ESM，可被 Node 直接 import 做静态检查）
 *
 * 用法：
 *   const drawer = createDiffDrawer({
 *     container: document.getElementById("diff-drawer-host"),
 *     api,                       // createApiClient() 返回的 (path, options) => Promise<any>
 *     getActiveRoom: () => room, // { id, name, cwd }
 *     getLang: () => "zh" | "en",
 *     onInsertReviewPrompt: (text, meta) => void,
 *     onToast: (message, kind) => void,
 *   });
 *   drawer.open(); drawer.close(); drawer.toggle(); drawer.refresh(); drawer.setLang("en");
 */

import { escapeHtml } from "./markdown.js";

const DIFF_VIEW_MAX_CHARS = 200_000;
const REVIEW_DIFF_MAX_CHARS = 12_000;

const STRINGS = {
  zh: {
    title: "Git Diff 审查",
    refresh: "刷新",
    close: "关闭",
    detached: "游离 HEAD",
    noRepo: "当前房间目录不是 Git 仓库",
    noRoom: "没有选中的房间",
    noCwd: "房间未配置工作目录",
    clean: "工作区干净，没有待审查改动",
    loading: "加载中…",
    loadFailed: "加载失败",
    selectFile: "选择左侧文件查看 diff",
    staged: "已暂存",
    unstaged: "未暂存",
    untracked: "未跟踪",
    binary: "二进制文件，不展示文本 diff",
    truncated: "diff 已截断（仅展示前 {n} 字节）",
    emptyDiff: "没有可展示的 diff 内容",
    review: "引用给引擎复审",
    reviewHint: "把该文件 diff 引用给引擎复审",
    commitPlaceholder: "提交信息（必填，<=500 字符）",
    commit: "一键 Commit",
    committing: "提交中…",
    commitEmpty: "请先填写提交信息",
    commitSuccess: (hash) => `已提交 ${hash}`,
    commitFailed: "提交失败",
    filesCount: (n) => `${n} 个文件`,
    ahead: "领先",
    behind: "落后",
    refReview: (alias, file) => `${alias} 请复审 ${file} 的改动：`,
    reviewSent: "已插入复审提示词",
    reviewUnavailable: "当前环境不支持插入复审提示词",
    fileLoadFailed: "diff 加载失败",
  },
  en: {
    title: "Git Diff Review",
    refresh: "Refresh",
    close: "Close",
    detached: "Detached HEAD",
    noRepo: "This room folder is not a Git repository",
    noRoom: "No active room",
    noCwd: "Room has no working directory",
    clean: "Working tree is clean",
    loading: "Loading…",
    loadFailed: "Failed to load",
    selectFile: "Select a file on the left to view its diff",
    staged: "Staged",
    unstaged: "Unstaged",
    untracked: "Untracked",
    binary: "Binary file — no text diff",
    truncated: "Diff truncated (showing first {n} bytes)",
    emptyDiff: "No diff to display",
    review: "Send to engine for review",
    reviewHint: "Reference this file diff for engine review",
    commitPlaceholder: "Commit message (required, <=500 chars)",
    commit: "Commit all",
    committing: "Committing…",
    commitEmpty: "Enter a commit message first",
    commitSuccess: (hash) => `Committed ${hash}`,
    commitFailed: "Commit failed",
    filesCount: (n) => `${n} file${n === 1 ? "" : "s"}`,
    ahead: "ahead",
    behind: "behind",
    refReview: (alias, file) => `${alias} please review the changes in ${file}:`,
    reviewSent: "Review prompt inserted",
    reviewUnavailable: "Review prompt insertion is unavailable",
    fileLoadFailed: "Failed to load diff",
  },
};

function pickStrings(lang) {
  return String(lang || "").toLowerCase().startsWith("zh") ? STRINGS.zh : STRINGS.en;
}

function badgeLetter(file) {
  if (file.untracked) return "U";
  if (file.indexStatus === "A" || file.workTreeStatus === "A") return "A";
  if (file.indexStatus === "D" || file.workTreeStatus === "D") return "D";
  if (file.indexStatus === "M" || file.workTreeStatus === "M") return "M";
  if (file.indexStatus === "R" || file.workTreeStatus === "R") return "R";
  return "M";
}

function el(tag, doc, className = null, text = null) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== null && text !== undefined) node.textContent = String(text);
  return node;
}

function button(doc, className, label, onClick, attrs = {}) {
  const node = el("button", doc, className, label);
  node.type = "button";
  if (attrs.title) node.title = attrs.title;
  if (attrs.dataset) {
    for (const [k, v] of Object.entries(attrs.dataset)) node.dataset[k] = String(v);
  }
  if (typeof onClick === "function") node.addEventListener("click", onClick);
  return node;
}

/** 生成带 title 提示的安全 innerHTML 容器 */
function safeSpan(doc, className, text, title = null) {
  const node = el("span", doc, className);
  node.innerHTML = escapeHtml(text);
  if (title) {
    node.setAttribute("title", title);
  }
  return node;
}

function classifyDiffLine(line) {
  if (/^@@/.test(line)) return "diff-line diff-line--hunk";
  if (/^(diff --git|index |--- |\+\+\+ |new file mode|deleted file mode|similarity index|rename from|rename to|old mode|new mode)/.test(line)) {
    return "diff-line diff-line--meta";
  }
  if (line.startsWith("+")) return "diff-line diff-line--add";
  if (line.startsWith("-")) return "diff-line diff-line--del";
  return "diff-line diff-line--ctx";
}

function renderDiffLines(doc, diffText, box) {
  const source = String(diffText ?? "");
  const clipped = source.length > DIFF_VIEW_MAX_CHARS ? source.slice(0, DIFF_VIEW_MAX_CHARS) : source;
  const lines = clipped.replace(/\r\n/g, "\n").split("\n");
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  const frag = doc.createDocumentFragment();
  for (const line of lines) {
    const row = doc.createElement("div");
    row.className = classifyDiffLine(line);
    row.textContent = line.length ? line : " ";
    frag.appendChild(row);
  }
  box.appendChild(frag);
}

export function createDiffDrawer({
  container,
  api,
  getActiveRoom,
  getLang,
  onInsertReviewPrompt,
  onToast,
  onClose,
} = {}) {
  if (!container || typeof container.appendChild !== "function" || !container.ownerDocument) {
    throw new Error("createDiffDrawer: container must be a valid DOM element");
  }
  if (typeof api !== "function") {
    throw new Error("createDiffDrawer: api must be a function");
  }

  const doc = container.ownerDocument;
  let lang = typeof getLang === "function" ? getLang() : "zh";
  let isOpenFlag = false;
  let status = null;
  let statusError = null;
  let loading = false;
  let activePath = null;
  let activeStaged = false;
  let activeDiff = null;
  let diffLoading = false;
  let diffError = null;
  let commitMessage = "";
  let committing = false;
  let requestSeq = 0;

  function t() {
    return pickStrings(lang);
  }

  function notify(message, kind = "info") {
    if (typeof onToast === "function") onToast(message, kind);
  }

  function room() {
    try {
      return typeof getActiveRoom === "function" ? getActiveRoom() : null;
    } catch {
      return null;
    }
  }

  // ---- data loading -------------------------------------------------------

  async function loadStatus() {
    const tNow = t();
    const r = room();
    if (!r || !r.id) {
      status = null;
      statusError = tNow.noRoom;
      render();
      return;
    }
    if (!r.cwd) {
      status = null;
      statusError = tNow.noCwd;
      render();
      return;
    }
    loading = true;
    statusError = null;
    render();
    const seq = ++requestSeq;
    try {
      const data = await api(`/api/rooms/${encodeURIComponent(r.id)}/git/status`);
      if (seq !== requestSeq) return;
      status = data || null;
      statusError = null;
      if (!status?.isGitRepo) {
        activePath = null;
        activeDiff = null;
      } else if (activePath && !status.files?.some((f) => f.path === activePath)) {
        activePath = null;
        activeDiff = null;
      }
    } catch (err) {
      if (seq !== requestSeq) return;
      statusError = err?.message || t().loadFailed;
      status = null;
    } finally {
      loading = false;
      render();
    }
  }

  async function loadDiff(filePath, staged) {
    const r = room();
    if (!r || !r.id || !filePath) return;
    diffLoading = true;
    diffError = null;
    activeDiff = null;
    render();
    try {
      const params = new URLSearchParams();
      params.set("path", filePath);
      params.set("staged", staged ? "1" : "0");
      const data = await api(`/api/rooms/${encodeURIComponent(r.id)}/git/diff?${params.toString()}`);
      activeDiff = data || null;
    } catch (err) {
      activeDiff = null;
      diffError = err?.message || t().fileLoadFailed;
    } finally {
      diffLoading = false;
      render();
    }
  }

  async function commit() {
    const r = room();
    const tNow = t();
    if (!r || !r.id) {
      notify(tNow.noRoom, "error");
      return;
    }
    const message = String(commitMessage || "").trim();
    if (!message) {
      notify(tNow.commitEmpty, "error");
      return;
    }
    committing = true;
    render();
    try {
      const data = await api(`/api/rooms/${encodeURIComponent(r.id)}/git/commit`, {
        method: "POST",
        body: { message },
      });
      if (data && data.ok === false) {
        notify(data.error || tNow.commitFailed, "error");
      } else if (data && data.commitHash) {
        notify(tNow.commitSuccess(data.commitHash), "success");
        commitMessage = "";
        activeDiff = null;
        await loadStatus();
      } else {
        notify(tNow.commitFailed, "error");
      }
    } catch (err) {
      notify(err?.message || tNow.commitFailed, "error");
    } finally {
      committing = false;
      render();
    }
  }

  async function refresh() {
    await loadStatus();
    if (isOpenFlag && activePath && status?.isGitRepo) {
      await loadDiff(activePath, activeStaged);
    }
  }

  // ---- review prompt ------------------------------------------------------

  function buildPromptForActive() {
    const r = room();
    const tNow = t();
    const alias = "@" + "codex";
    const file = activePath || "";
    const branch = status?.branch || "";
    const diffText = activeDiff?.binary ? "" : String(activeDiff?.diff || "");
    const header = tNow.refReview(alias, file);
    const meta = [
      r?.name ? `room: ${r.name}` : null,
      branch ? `branch: ${branch}` : null,
      file ? `file: ${file}` : null,
    ].filter(Boolean);
    return `${header}\n${meta.join("\n")}\n\`\`\`diff\n${diffText.slice(0, REVIEW_DIFF_MAX_CHARS)}\n\`\`\``;
  }

  function handleReview() {
    if (!activePath) return;
    const text = buildPromptForActive();
    if (typeof onInsertReviewPrompt === "function") {
      onInsertReviewPrompt(text, { path: activePath, staged: activeStaged, branch: status?.branch || "" });
      notify(t().reviewSent, "success");
    } else {
      notify(t().reviewUnavailable, "error");
    }
  }

  // ---- rendering ----------------------------------------------------------

  function renderEmptyState(message) {
    const box = el("div", doc, "diff-empty");
    box.appendChild(el("span", doc, "diff-empty-text", message));
    return box;
  }

  function renderHead(root) {
    const tNow = t();
    const head = el("div", doc, "diff-drawer-head");
    const title = el("div", doc, "diff-drawer-title", tNow.title);
    head.appendChild(title);

    const r = room();
    if (r && r.name) {
      head.appendChild(safeSpan(doc, "diff-drawer-room", r.name));
    }

    if (status?.isGitRepo) {
      const pill = safeSpan(doc, "diff-branch-pill", status.branch || tNow.detached, status.branch || null);
      pill.setAttribute("data-branch", status.branch || "");
      head.appendChild(pill);
      if (status.ahead > 0) {
        head.appendChild(el("span", doc, "diff-ahead-pill", `${tNow.ahead} ${status.ahead}`));
      }
      if (status.behind > 0) {
        head.appendChild(el("span", doc, "diff-behind-pill", `${tNow.behind} ${status.behind}`));
      }
    }

    head.appendChild(el("span", doc, "diff-drawer-spacer"));

    head.appendChild(
      button(doc, "diff-drawer-btn", tNow.refresh, () => {
        void refresh();
      })
    );
    head.appendChild(button(doc, "diff-drawer-btn diff-drawer-close", tNow.close, () => close()));
    root.appendChild(head);
  }

  function renderFileList() {
    const tNow = t();
    const list = el("div", doc, "diff-file-list");
    const files = Array.isArray(status?.files) ? status.files : [];

    list.appendChild(el("div", doc, "diff-file-list-caption", tNow.filesCount(files.length)));

    if (files.length === 0) {
      list.appendChild(el("div", doc, "diff-empty", tNow.clean));
      return list;
    }

    for (const file of files) {
      const letter = badgeLetter(file);
      const item = el("button", doc, "diff-file-item");
      item.type = "button";
      if (file.path === activePath) item.classList.add("is-active");
      item.dataset.path = file.path;
      item.setAttribute("data-path", file.path);

      item.appendChild(safeSpan(doc, `diff-badge is-${letter}`, letter));
      item.appendChild(safeSpan(doc, "diff-file-path", file.path, file.path));

      if (file.untracked) {
        item.appendChild(el("span", doc, "diff-file-tag", tNow.untracked));
      } else if (file.staged && file.workTreeStatus === " ") {
        item.appendChild(el("span", doc, "diff-file-tag", tNow.staged));
      }

      const stats = el("span", doc, "diff-file-stats");
      stats.appendChild(el("span", doc, "diff-stat-add", `+${file.insertions ?? 0}`));
      stats.appendChild(el("span", doc, "diff-stat-del", `-${file.deletions ?? 0}`));
      item.appendChild(stats);

      item.addEventListener("click", () => {
        activePath = file.path;
        activeStaged = Boolean(file.staged && file.workTreeStatus === " ");
        activeDiff = null;
        diffError = null;
        void loadDiff(activePath, activeStaged);
      });

      list.appendChild(item);
    }
    return list;
  }

  function renderViewer() {
    const tNow = t();
    const viewer = el("div", doc, "diff-viewer");

    if (!activePath) {
      viewer.appendChild(renderEmptyState(tNow.selectFile));
      return viewer;
    }

    const header = el("div", doc, "diff-viewer-head");
    header.appendChild(safeSpan(doc, "diff-viewer-path", activePath, activePath));
    const toggle = button(
      doc,
      "diff-staged-toggle" + (activeStaged ? " is-active" : ""),
      activeStaged ? tNow.staged : tNow.unstaged,
      () => {
        activeStaged = !activeStaged;
        activeDiff = null;
        diffError = null;
        void loadDiff(activePath, activeStaged);
      }
    );
    header.appendChild(toggle);

    const reviewBtn = button(doc, "diff-review-btn", tNow.review, () => handleReview(), {
      title: tNow.reviewHint,
    });
    reviewBtn.disabled = diffLoading;
    header.appendChild(reviewBtn);
    viewer.appendChild(header);

    if (diffLoading) {
      viewer.appendChild(renderEmptyState(tNow.loading));
      return viewer;
    }
    if (diffError) {
      viewer.appendChild(renderEmptyState(`${tNow.fileLoadFailed}: ${diffError}`));
      return viewer;
    }
    if (!activeDiff) {
      viewer.appendChild(renderEmptyState(tNow.emptyDiff));
      return viewer;
    }
    if (activeDiff.binary) {
      viewer.appendChild(renderEmptyState(tNow.binary));
      return viewer;
    }

    const diffText = String(activeDiff.diff || "");
    if (!diffText.trim()) {
      viewer.appendChild(renderEmptyState(tNow.emptyDiff));
      return viewer;
    }

    if (activeDiff.truncated) {
      const bytes = typeof TextEncoder !== "undefined" ? new TextEncoder().encode(diffText).length : diffText.length;
      viewer.appendChild(el("div", doc, "diff-truncated", tNow.truncated.replace("{n}", String(bytes))));
    }

    const pre = el("pre", doc, "diff-code");
    renderDiffLines(doc, diffText, pre);
    viewer.appendChild(pre);
    return viewer;
  }

  function renderCommitBar(root) {
    const tNow = t();
    const bar = el("div", doc, "diff-commit-bar");
    const input = doc.createElement("input");
    input.type = "text";
    input.className = "diff-commit-input";
    input.placeholder = tNow.commitPlaceholder;
    input.value = commitMessage;
    input.maxLength = 500;

    const commitBtn = button(
      doc,
      "diff-commit-btn",
      committing ? tNow.committing : tNow.commit,
      () => {
        void commit();
      }
    );
    commitBtn.disabled = committing || !String(commitMessage).trim();
    input.addEventListener("input", () => {
      commitMessage = input.value;
      commitBtn.disabled = committing || !String(commitMessage).trim();
    });

    bar.appendChild(input);
    bar.appendChild(commitBtn);
    root.appendChild(bar);
  }

  function render() {
    const tNow = t();
    container.textContent = "";
    if (!isOpenFlag) return;

    const root = el("div", doc, "diff-drawer");
    root.setAttribute("role", "region");
    root.setAttribute("aria-label", tNow.title);

    renderHead(root);

    if (loading) {
      root.appendChild(renderEmptyState(tNow.loading));
      container.appendChild(root);
      return;
    }
    if (statusError && !status) {
      root.appendChild(renderEmptyState(statusError));
      container.appendChild(root);
      return;
    }
    if (!status || !status.isGitRepo) {
      root.appendChild(renderEmptyState(statusError || tNow.noRepo));
      container.appendChild(root);
      return;
    }

    const body = el("div", doc, "diff-drawer-body");

    const left = el("div", doc, "diff-drawer-side");
    left.appendChild(renderFileList());
    body.appendChild(left);

    const right = el("div", doc, "diff-drawer-main");
    right.appendChild(renderViewer());
    body.appendChild(right);

    root.appendChild(body);
    renderCommitBar(root);
    container.appendChild(root);
  }

  // ---- public API ---------------------------------------------------------

  function openDrawer() {
    if (isOpenFlag) return;
    isOpenFlag = true;
    render();
    void loadStatus();
  }

  function close() {
    if (!isOpenFlag) return;
    isOpenFlag = false;
    render();
    if (typeof onClose === "function") onClose();
  }

  function toggle() {
    if (isOpenFlag) close();
    else openDrawer();
  }

  function isOpen() {
    return isOpenFlag;
  }

  function setLang(next) {
    lang = next === "en" ? "en" : "zh";
    if (isOpenFlag) render();
  }

  return {
    open: openDrawer,
    close,
    toggle,
    isOpen,
    refresh,
    setLang,
  };
}

export default { createDiffDrawer };
