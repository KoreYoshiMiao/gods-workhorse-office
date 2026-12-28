/**
 * boards-panel.js — 4 列看板抽屉（Boards × Squad 编制）
 *
 * 纯原生 ES Module，零依赖，可被 Node 直接 import 做静态检查（不触碰 window/document）。
 * 安全约定：全部节点通过 createElement + textContent 构建，绝不用 innerHTML 拼接用户输入。
 *
 * 用法：
 *   const boards = createBoardsController({
 *     api,                       // createApiClient() 返回的 (path, options) => Promise<any>
 *     getLang: () => "zh" | "en",
 *     getDefaultCwd: () => "D:\\repo",
 *     onOpenRoom: (roomId) => void,
 *     onOpenDiff: (roomId) => void,
 *     onToast: (message, kind) => void,
 *   });
 *   boards.open(); boards.close(); boards.refresh(); boards.handleSseEvent("room_list", data); boards.isOpen();
 */

/* --------------------------------------------------------------------------
   Constants (mirror hub/lib/boards.mjs — keep in sync)
   -------------------------------------------------------------------------- */

export const BOARD_COLUMNS = Object.freeze(["todo", "doing", "review", "done"]);

export const BOARD_ENGINES = Object.freeze(["dsh", "codex", "claude", "gemini_web", "agy", "muse-ops"]);

export const SQUAD_OPTIONS = Object.freeze([
  { id: "solo", engine: "dsh" },
  { id: "dev-squad", engine: "codex" },
  { id: "review-squad", engine: "claude" },
  { id: "research-squad", engine: "gemini_web" },
]);

/* --------------------------------------------------------------------------
   i18n
   -------------------------------------------------------------------------- */

const STRINGS = {
  zh: {
    title: "任务看板",
    boardSelect: "看板",
    newCard: "+ 新建卡片",
    refresh: "刷新",
    close: "关闭",
    loading: "正在加载看板…",
    loadFailed: "加载看板失败",
    emptyBoard: "暂无卡片，点「+ 新建卡片」开始派活。",
    createTitle: "新建卡片",
    fieldTitle: "标题",
    fieldTitlePlaceholder: "例如：重构登录页",
    fieldDescription: "任务描述",
    fieldDescriptionPlaceholder: "要做什么、验收标准、相关文件…",
    fieldCwd: "工作目录",
    fieldCwdPlaceholder: "默认使用当前工作区目录",
    fieldEngine: "目标引擎",
    fieldSquad: "编制小队",
    fieldWorktree: "创建独立 Git Worktree 隔离分支",
    createSubmit: "创建卡片",
    createCancel: "取消",
    createBusy: "创建中…",
    createOk: "卡片已创建",
    createFailed: "创建卡片失败",
    titleRequired: "请填写卡片标题",
    col_todo: "待办",
    col_doing: "进行中",
    col_review: "待验收",
    col_done: "完成",
    status_working: "进行中",
    status_needsYou: "待你处理",
    status_stopped: "已停止",
    status_error: "出错",
    squad_solo: "单兵直派",
    squad_dev: "开发小队",
    squad_review: "审查小队",
    squad_research: "调研小队",
    start: "开始执行",
    remove: "删除",
    openRoom: "进入房间",
    openRoomDone: "查看房间",
    toReview: "移至待验收",
    diffReview: "Diff 审阅",
    complete: "完成",
    worktreeTag: "Worktree",
    errorPrefix: "错误",
    actionFailed: "操作失败",
    deleteOk: "卡片已删除",
    deleteFailed: "删除卡片失败",
    moveOk: "已更新卡片",
    moveFailed: "更新卡片失败",
    noRoom: "卡片尚未绑定房间",
    confirmDelete: "确定删除这张卡片？",
    createdRoom: "已创建房间",
    startFailed: "开始执行失败",
    cancel: "取消",
    confirm: "确定",
    roomLabel: "房间",
    emptyHint: "列内暂无卡片"
  },
  en: {
    title: "Task Board",
    boardSelect: "Board",
    newCard: "+ New card",
    refresh: "Refresh",
    close: "Close",
    loading: "Loading boards…",
    loadFailed: "Failed to load boards",
    emptyBoard: "No cards yet. Click \"+ New card\" to dispatch work.",
    createTitle: "New card",
    fieldTitle: "Title",
    fieldTitlePlaceholder: "e.g. Refactor the login page",
    fieldDescription: "Description",
    fieldDescriptionPlaceholder: "What to do, acceptance criteria, related files…",
    fieldCwd: "Working directory",
    fieldCwdPlaceholder: "Defaults to the current workspace folder",
    fieldEngine: "Target engine",
    fieldSquad: "Squad preset",
    fieldWorktree: "Create an isolated Git worktree branch",
    createSubmit: "Create card",
    createCancel: "Cancel",
    createBusy: "Creating…",
    createOk: "Card created",
    createFailed: "Failed to create card",
    titleRequired: "Please enter a card title",
    col_todo: "To do",
    col_doing: "Doing",
    col_review: "Review",
    col_done: "Done",
    status_working: "Working",
    status_needsYou: "Needs you",
    status_stopped: "Stopped",
    status_error: "Error",
    squad_solo: "Solo",
    squad_dev: "Dev squad",
    squad_review: "Review squad",
    squad_research: "Research squad",
    start: "Start",
    remove: "Delete",
    openRoom: "Open room",
    openRoomDone: "View room",
    toReview: "Move to review",
    diffReview: "Diff review",
    complete: "Complete",
    worktreeTag: "Worktree",
    errorPrefix: "Error",
    actionFailed: "Action failed",
    deleteOk: "Card deleted",
    deleteFailed: "Failed to delete card",
    moveOk: "Card updated",
    moveFailed: "Failed to update card",
    noRoom: "This card has no room yet",
    confirmDelete: "Delete this card?",
    createdRoom: "Room created",
    startFailed: "Failed to start",
    cancel: "Cancel",
    confirm: "Confirm",
    roomLabel: "Room",
    emptyHint: "No cards in this column"
  }
};

const SQUAD_LABEL_KEYS = {
  solo: "squad_solo",
  "dev-squad": "squad_dev",
  "review-squad": "squad_review",
  "research-squad": "squad_research"
};

const COLUMN_LABEL_KEYS = {
  todo: "col_todo",
  doing: "col_doing",
  review: "col_review",
  done: "col_done"
};

const STATUS_KEYS = {
  working: "status_working",
  needsYou: "status_needsYou",
  stopped: "status_stopped",
  error: "status_error"
};

function pickStrings(lang) {
  return String(lang ?? "").toLowerCase().startsWith("en") ? STRINGS.en : STRINGS.zh;
}

/* --------------------------------------------------------------------------
   Small pure helpers
   -------------------------------------------------------------------------- */

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function el(tag, doc, className = null, text = null) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== null && text !== undefined) node.textContent = String(text);
  return node;
}

function btn(doc, className, label, onClick, dataset = {}) {
  const node = el("button", doc, className, label);
  node.type = "button";
  for (const [key, value] of Object.entries(dataset)) node.dataset[key] = String(value);
  if (typeof onClick === "function") node.addEventListener("click", onClick);
  return node;
}

function normalizeColumn(value) {
  const column = String(value ?? "").trim().toLowerCase();
  return BOARD_COLUMNS.includes(column) ? column : "todo";
}

function normalizeStatus(value) {
  const status = String(value ?? "").trim();
  return Object.prototype.hasOwnProperty.call(STATUS_KEYS, status) ? status : null;
}

/** 从各种响应形状里提取看板数组（容忍直接数组 / { boards } / { data: { boards } }）。 */
function extractBoards(payload) {
  if (Array.isArray(payload)) return payload.filter(isPlainObject);
  if (!isPlainObject(payload)) return [];
  const candidates = [payload.boards, payload.data?.boards, payload.items];
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) return candidate.filter(isPlainObject);
  }
  return [];
}

/** 从各种响应形状里提取卡片数组。 */
function extractCards(payload) {
  if (Array.isArray(payload)) return payload.filter(isPlainObject);
  if (!isPlainObject(payload)) return [];
  const candidates = [payload.cards, payload.data?.cards, payload.items];
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) return candidate.filter(isPlainObject);
  }
  // 单张卡片对象
  if (payload.card && isPlainObject(payload.card)) return [payload.card];
  if (payload.id) return [payload];
  return [];
}

/** 从建卡响应里取卡片对象。 */
/** 从建房间响应里取 roomId。 */
function extractRoomId(payload) {
  if (!isPlainObject(payload)) return null;
  const candidates = [payload.roomId, payload.room?.id, payload.data?.roomId, payload.data?.room?.id, payload.id];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
  }
  return null;
}

/* --------------------------------------------------------------------------
   Controller
   -------------------------------------------------------------------------- */

/**
 * 创建看板控制器。
 * @returns {{ open: () => void, close: () => void, refresh: () => Promise<void>, handleSseEvent: (event: string, data?: any) => void, isOpen: () => boolean }}
 */
export function createBoardsController({
  api,
  getLang,
  getDefaultCwd,
  onOpenRoom,
  onOpenDiff,
  onToast
} = {}) {
  const state = {
    open: false,
    loading: false,
    loaded: false,
    busyCardId: null,
    formOpen: false,
    confirmDeleteId: null,
    boards: [],
    boardId: null,
    cards: [],
    draft: {
      title: "",
      description: "",
      cwd: "",
      engine: "codex",
      squadPreset: "dev-squad",
      useWorktree: true
    },
    host: null,
    body: null,
    refs: {}
  };

  const getLangSafe = typeof getLang === "function" ? getLang : () => "zh";
  const strings = () => pickStrings(getLangSafe());
  const defaultCwd = () => {
    if (typeof getDefaultCwd !== "function") return "";
    try {
      const value = getDefaultCwd();
      return typeof value === "string" ? value : "";
    } catch {
      return "";
    }
  };
  const toast = (message, kind = "info") => {
    if (typeof onToast === "function") {
      try {
        onToast(message, kind);
      } catch {
        // 通知回调异常不影响看板主流程
      }
    }
  };
  const call = async (path, options) => {
    if (typeof api !== "function") throw new Error("api unavailable");
    return api(path, options);
  };

  function currentBoard() {
    return state.boards.find((board) => board.id === state.boardId) || null;
  }

  function cardsForColumn(column) {
    return state.cards.filter((card) => normalizeColumn(card.column) === column);
  }

  /* ------------------------------ data ------------------------------ */

  async function loadCards(boardId) {
    const board = state.boards.find((item) => item.id === boardId);
    try {
      const payload = await call(`/api/boards/${encodeURIComponent(boardId)}/cards`);
      state.cards = extractCards(payload);
      if (board) board.cards = state.cards;
    } catch {
      // 列表接口缺失时退回到看板对象自带的 cards
      state.cards = board ? asArray(board.cards) : [];
    }
    return state.cards;
  }

  async function refresh() {
    if (state.loading) return;
    state.loading = true;
    try {
      const payload = await call("/api/boards");
      const boards = extractBoards(payload);
      state.boards = boards;
      if (!boards.length) {
        state.boardId = null;
        state.cards = [];
      } else {
        if (!state.boardId || !boards.some((board) => board.id === state.boardId)) {
          state.boardId = boards[0].id;
        }
        await loadCards(state.boardId);
      }
      state.loaded = true;
      renderAll();
    } catch (error) {
      state.loaded = true;
      renderAll();
      if (state.open) toast(`${strings().loadFailed}: ${error?.message || error}`, "error");
    } finally {
      state.loading = false;
    }
  }

  /* ------------------------------ actions --------------------------- */

  async function handleCreateCard() {
    const s = strings();
    const draft = state.draft;
    const title = String(draft.title ?? "").trim();
    if (!title) {
      toast(s.titleRequired, "warn");
      return;
    }
    const boardId = state.boardId;
    if (!boardId) {
      toast(s.createFailed, "error");
      return;
    }
    const body = {
      title,
      description: String(draft.description ?? "").trim(),
      cwd: String(draft.cwd ?? "").trim() || defaultCwd(),
      engine: draft.engine,
      squadPreset: draft.squadPreset,
      useWorktree: draft.useWorktree === true
    };
    try {
      await call(`/api/boards/${encodeURIComponent(boardId)}/cards`, { method: "POST", body });
      state.formOpen = false;
      state.draft = {
        title: "",
        description: "",
        cwd: defaultCwd(),
        engine: "codex",
        squadPreset: "dev-squad",
        useWorktree: true
      };
      toast(s.createOk, "ok");
      await loadCards(boardId);
      renderAll();
    } catch (error) {
      toast(`${s.createFailed}: ${error?.message || error}`, "error");
    }
  }

  async function handleMoveCard(cardId, column, extraPatch = null) {
    const s = strings();
    const boardId = state.boardId;
    if (!boardId) return;
    state.busyCardId = cardId;
    renderAll();
    try {
      const body = { column, ...(isPlainObject(extraPatch) ? extraPatch : {}) };
      await call(
        `/api/boards/${encodeURIComponent(boardId)}/cards/${encodeURIComponent(cardId)}/move`,
        { method: "POST", body }
      );
      toast(s.moveOk, "ok");
      await loadCards(boardId);
    } catch (error) {
      toast(`${s.moveFailed}: ${error?.message || error}`, "error");
    } finally {
      state.busyCardId = null;
      renderAll();
    }
  }

  async function handleDeleteCard(cardId) {
    const s = strings();
    const boardId = state.boardId;
    if (!boardId) return;
    state.busyCardId = cardId;
    renderAll();
    try {
      await call(`/api/boards/${encodeURIComponent(boardId)}/cards/${encodeURIComponent(cardId)}`, {
        method: "DELETE"
      });
      state.confirmDeleteId = null;
      toast(s.deleteOk, "ok");
      await loadCards(boardId);
    } catch (error) {
      toast(`${s.deleteFailed}: ${error?.message || error}`, "error");
    } finally {
      state.busyCardId = null;
      renderAll();
    }
  }

  /**
   * 开始执行：统一走服务端状态机，直接把卡片移到 doing
   * （POST /api/boards/:boardId/cards/:cardId/move，body 只有 { column: "doing" }）。
   *
   * 前端不再直接 POST /api/rooms：由服务端原子完成
   *   1) 创建房间（含可选隔离 Git Worktree）
   *   2) 写入 card.roomId / card.worktreeBranch
   *   3) 自动派发带 [Board context] 的首条消息
   * 并以卡片已绑定的 roomId 作为幂等闸门，杜绝重复建房。
   */
  async function handleStartCard(card) {
    const s = strings();
    const boardId = state.boardId;
    if (!boardId || !card) return;
    state.busyCardId = card.id;
    renderAll();
    try {
      await call(
        `/api/boards/${encodeURIComponent(boardId)}/cards/${encodeURIComponent(card.id)}/move`,
        { method: "POST", body: { column: "doing" } }
      );
      toast(s.moveOk, "ok");
      await loadCards(boardId);
    } catch (error) {
      toast(`${s.startFailed}: ${error?.message || error}`, "error");
    } finally {
      state.busyCardId = null;
      renderAll();
    }
  }

  function handleOpenRoom(card) {
    const s = strings();
    const roomId = typeof card?.roomId === "string" && card.roomId ? card.roomId : null;
    if (!roomId) {
      toast(s.noRoom, "warn");
      return;
    }
    if (typeof onOpenRoom === "function") {
      try {
        onOpenRoom(roomId);
      } catch (error) {
        toast(`${s.actionFailed}: ${error?.message || error}`, "error");
      }
    }
    close();
  }

  function handleOpenDiff(card) {
    const s = strings();
    const roomId = typeof card?.roomId === "string" && card.roomId ? card.roomId : null;
    if (!roomId) {
      toast(s.noRoom, "warn");
      return;
    }
    if (typeof onOpenDiff === "function") {
      try {
        onOpenDiff(roomId);
      } catch (error) {
        toast(`${s.actionFailed}: ${error?.message || error}`, "error");
      }
    }
  }

  /* ------------------------------ mount ----------------------------- */

  function ensureMount(doc) {
    if (state.host && state.host.isConnected !== false) return;
    const s = strings();
    const host = el("div", doc, "bp-overlay");
    host.addEventListener("click", (event) => {
      if (event?.target === host) close();
    });

    const sheet = el("div", doc, "bp-sheet");
    sheet.setAttribute("role", "dialog");
    sheet.setAttribute("aria-modal", "true");

    /* --- header --- */
    const head = el("div", doc, "bp-head");
    const titleWrap = el("div", doc, "bp-head-title");
    titleWrap.appendChild(el("strong", doc, "bp-title", s.title));

    const boardSelect = el("select", doc, "bp-board-select");
    boardSelect.setAttribute("aria-label", s.boardSelect);
    boardSelect.addEventListener("change", () => {
      state.boardId = boardSelect.value;
      state.confirmDeleteId = null;
      state.cards = [];
      renderAll();
      void loadCards(state.boardId).then(() => renderAll());
    });
    titleWrap.appendChild(boardSelect);

    const actions = el("div", doc, "bp-head-actions");
    const newBtn = btn(doc, "bp-btn bp-btn-primary bp-new-card", s.newCard, () => {
      state.formOpen = !state.formOpen;
      if (state.formOpen) state.draft.cwd = state.draft.cwd || defaultCwd();
      renderAll();
    });
    const refreshBtn = btn(doc, "bp-btn bp-btn-ghost bp-refresh", s.refresh, () => {
      void refresh();
    });
    const closeBtn = btn(doc, "bp-btn bp-btn-ghost bp-close", "×", () => close());
    closeBtn.setAttribute("aria-label", s.close);
    closeBtn.title = s.close;
    actions.appendChild(newBtn);
    actions.appendChild(refreshBtn);
    actions.appendChild(closeBtn);

    head.appendChild(titleWrap);
    head.appendChild(actions);

    /* --- body --- */
    const body = el("div", doc, "bp-body");

    sheet.appendChild(head);
    sheet.appendChild(body);
    host.appendChild(sheet);
    (doc.body || doc.documentElement || doc).appendChild(host);

    state.host = host;
    state.body = body;
    state.refs = { boardSelect, newBtn, refreshBtn, closeBtn, sheet };
  }

  function unmount() {
    if (state.host && typeof state.host.remove === "function") state.host.remove();
    state.host = null;
    state.body = null;
    state.refs = {};
  }

  /* ------------------------------ render ---------------------------- */

  function renderHeader() {
    const s = strings();
    const refs = state.refs;
    if (refs.newBtn) {
      refs.newBtn.textContent = s.newCard;
      refs.newBtn.setAttribute("aria-expanded", state.formOpen ? "true" : "false");
    }
    if (refs.refreshBtn) refs.refreshBtn.textContent = s.refresh;
    if (refs.closeBtn) {
      refs.closeBtn.setAttribute("aria-label", s.close);
      refs.closeBtn.title = s.close;
    }
    if (refs.boardSelect) {
      const select = refs.boardSelect;
      // 清空既有选项（全部是自建节点）
      while (select.firstChild) select.removeChild(select.firstChild);
      for (const board of state.boards) {
        const option = el("option", select.ownerDocument || document, null, String(board.name ?? board.id ?? ""));
        option.value = String(board.id ?? "");
        if (board.id === state.boardId) option.selected = true;
        select.appendChild(option);
      }
      select.value = state.boardId ?? "";
      select.setAttribute("aria-label", s.boardSelect);
    }
  }

  function renderCreateForm(doc) {
    const s = strings();
    const form = el("div", doc, "bp-form");
    form.setAttribute("aria-label", s.createTitle);

    const field = (labelText, control, className = "bp-field") => {
      const wrap = el("div", doc, className);
      const label = el("label", doc, "bp-field-label", labelText);
      wrap.appendChild(label);
      wrap.appendChild(control);
      return wrap;
    };

    const titleInput = el("input", doc, "bp-input");
    titleInput.type = "text";
    titleInput.placeholder = s.fieldTitlePlaceholder;
    titleInput.value = state.draft.title;
    titleInput.addEventListener("input", (event) => {
      state.draft.title = String(event?.target?.value ?? "");
    });

    const descInput = el("textarea", doc, "bp-textarea");
    descInput.rows = 3;
    descInput.placeholder = s.fieldDescriptionPlaceholder;
    descInput.value = state.draft.description;
    descInput.addEventListener("input", (event) => {
      state.draft.description = String(event?.target?.value ?? "");
    });

    const cwdInput = el("input", doc, "bp-input");
    cwdInput.type = "text";
    cwdInput.placeholder = s.fieldCwdPlaceholder;
    cwdInput.value = state.draft.cwd || defaultCwd();
    cwdInput.addEventListener("input", (event) => {
      state.draft.cwd = String(event?.target?.value ?? "");
    });

    const engineSelect = el("select", doc, "bp-select");
    for (const engine of BOARD_ENGINES) {
      const option = el("option", doc, null, engine);
      option.value = engine;
      if (engine === state.draft.engine) option.selected = true;
      engineSelect.appendChild(option);
    }
    engineSelect.value = state.draft.engine;
    engineSelect.addEventListener("change", () => {
      state.draft.engine = String(engineSelect.value ?? "");
    });

    const squadSelect = el("select", doc, "bp-select");
    for (const squad of SQUAD_OPTIONS) {
      const option = el("option", doc, null, s[SQUAD_LABEL_KEYS[squad.id]] || squad.id);
      option.value = squad.id;
      if (squad.id === state.draft.squadPreset) option.selected = true;
      squadSelect.appendChild(option);
    }
    squadSelect.value = state.draft.squadPreset;
    squadSelect.addEventListener("change", () => {
      state.draft.squadPreset = String(squadSelect.value ?? "");
    });

    const worktreeWrap = el("label", doc, "bp-check");
    const worktreeInput = el("input", doc, "bp-checkbox");
    worktreeInput.type = "checkbox";
    worktreeInput.checked = state.draft.useWorktree === true;
    worktreeInput.addEventListener("change", () => {
      state.draft.useWorktree = Boolean(worktreeInput.checked);
    });
    worktreeWrap.appendChild(worktreeInput);
    worktreeWrap.appendChild(el("span", doc, null, s.fieldWorktree));

    const grid = el("div", doc, "bp-form-grid");
    grid.appendChild(field(s.fieldTitle, titleInput));
    grid.appendChild(field(s.fieldCwd, cwdInput));
    grid.appendChild(field(s.fieldEngine, engineSelect));
    grid.appendChild(field(s.fieldSquad, squadSelect));
    form.appendChild(grid);
    form.appendChild(field(s.fieldDescription, descInput));
    form.appendChild(worktreeWrap);

    const actions = el("div", doc, "bp-form-actions");
    actions.appendChild(
      btn(doc, "bp-btn bp-btn-primary bp-create-submit", s.createSubmit, (event) => {
        event?.preventDefault?.();
        void handleCreateCard();
      })
    );
    actions.appendChild(
      btn(doc, "bp-btn bp-btn-ghost bp-create-cancel", s.createCancel, () => {
        state.formOpen = false;
        renderAll();
      })
    );
    form.appendChild(actions);
    return form;
  }

  function renderCard(doc, card) {
    const s = strings();
    const node = el("div", doc, "bp-card");
    node.dataset.cardId = String(card.id ?? "");
    node.dataset.column = normalizeColumn(card.column);

    const titleRow = el("div", doc, "bp-card-title-row");
    titleRow.appendChild(el("strong", doc, "bp-card-title", String(card.title ?? s.title)));
    node.appendChild(titleRow);

    if (card.description) {
      const desc = el("div", doc, "bp-card-desc", String(card.description));
      node.appendChild(desc);
    }

    const tags = el("div", doc, "bp-tags");
    const status = normalizeStatus(card.status);
    if (status) {
      const badge = el("span", doc, `bp-status bp-status--${status}`, s[STATUS_KEYS[status]] || status);
      badge.dataset.status = status;
      tags.appendChild(badge);
    }
    if (card.squadPreset) {
      const squadKey = SQUAD_LABEL_KEYS[card.squadPreset];
      const squadLabel = squadKey ? s[squadKey] : String(card.squadPreset);
      const squadTag = el("span", doc, "bp-tag bp-tag-squad", squadLabel);
      squadTag.dataset.squad = String(card.squadPreset);
      tags.appendChild(squadTag);
    }
    if (card.engine) {
      const engineTag = el("span", doc, "bp-tag bp-tag-engine", String(card.engine));
      tags.appendChild(engineTag);
    }
    if (card.useWorktree === true || card.worktreeBranch) {
      const branch = card.worktreeBranch ? ` ${String(card.worktreeBranch)}` : "";
      const wtTag = el("span", doc, "bp-tag bp-tag-worktree", `🌿 ${s.worktreeTag}${branch}`);
      wtTag.title = String(card.worktreeBranch || s.worktreeTag);
      tags.appendChild(wtTag);
    }
    if (tags.childNodes.length > 0) node.appendChild(tags);

    if (status === "error" && card.error) {
      const err = el("div", doc, "bp-card-error", `${s.errorPrefix}: ${String(card.error)}`);
      node.appendChild(err);
    }

    const actions = el("div", doc, "bp-card-actions");
    const busy = state.busyCardId === card.id;
    const disabled = busy;

    const actionBtn = (className, label, onClick, variant = "bp-btn bp-btn-ghost") => {
      const b = btn(doc, `${variant} bp-card-btn ${className}`, label, (event) => {
        event?.preventDefault?.();
        event?.stopPropagation?.();
        onClick();
      });
      b.disabled = disabled;
      return b;
    };

    const column = normalizeColumn(card.column);
    if (column === "todo") {
      actions.appendChild(actionBtn("bp-start", s.start, () => void handleStartCard(card), "bp-btn bp-btn-primary"));
      actions.appendChild(actionBtn("bp-delete", s.remove, () => {
        state.confirmDeleteId = card.id;
        renderAll();
      }));
    } else if (column === "doing") {
      actions.appendChild(actionBtn("bp-open-room", s.openRoom, () => handleOpenRoom(card)));
      actions.appendChild(actionBtn("bp-to-review", s.toReview, () => void handleMoveCard(card.id, "review")));
    } else if (column === "review") {
      actions.appendChild(actionBtn("bp-open-room", s.openRoom, () => handleOpenRoom(card)));
      actions.appendChild(actionBtn("bp-diff", s.diffReview, () => handleOpenDiff(card)));
      actions.appendChild(actionBtn("bp-complete", s.complete, () => void handleMoveCard(card.id, "done")));
    } else {
      actions.appendChild(actionBtn("bp-open-room", s.openRoomDone, () => handleOpenRoom(card)));
      actions.appendChild(actionBtn("bp-delete", s.remove, () => {
        state.confirmDeleteId = card.id;
        renderAll();
      }));
    }
    node.appendChild(actions);

    if (state.confirmDeleteId === card.id) {
      const confirm = el("div", doc, "bp-confirm");
      confirm.appendChild(el("span", doc, "bp-confirm-text", s.confirmDelete));
      const confirmActions = el("div", doc, "bp-confirm-actions");
      confirmActions.appendChild(
        btn(doc, "bp-btn bp-btn-danger bp-confirm-yes", s.confirm, () => void handleDeleteCard(card.id))
      );
      confirmActions.appendChild(
        btn(doc, "bp-btn bp-btn-ghost bp-confirm-no", s.cancel, () => {
          state.confirmDeleteId = null;
          renderAll();
        })
      );
      confirm.appendChild(confirmActions);
      node.appendChild(confirm);
    }

    return node;
  }

  function renderColumns(doc) {
    const s = strings();
    const grid = el("div", doc, "bp-columns");
    for (const column of BOARD_COLUMNS) {
      const col = el("div", doc, `bp-column bp-column--${column}`);
      col.dataset.column = column;

      const head = el("div", doc, "bp-column-head");
      head.appendChild(el("span", doc, "bp-column-title", s[COLUMN_LABEL_KEYS[column]] || column));
      const count = cardsForColumn(column).length;
      head.appendChild(el("span", doc, "bp-count", String(count)));
      col.appendChild(head);

      const list = el("div", doc, "bp-cards");
      const cards = cardsForColumn(column);
      if (cards.length === 0) {
        list.appendChild(el("div", doc, "bp-empty", s.emptyHint));
      } else {
        for (const card of cards) list.appendChild(renderCard(doc, card));
      }
      col.appendChild(list);
      grid.appendChild(col);
    }
    return grid;
  }

  function renderAll() {
    if (typeof document === "undefined") return;
    const doc = document;
    ensureMount(doc);
    const s = strings();
    renderHeader();
    if (!state.body) return;

    while (state.body.firstChild) state.body.removeChild(state.body.firstChild);

    if (state.formOpen) state.body.appendChild(renderCreateForm(doc));

    if (!state.loaded && state.loading) {
      state.body.appendChild(el("div", doc, "bp-empty bp-loading", s.loading));
      return;
    }

    if (!state.boards.length) {
      state.body.appendChild(el("div", doc, "bp-empty bp-no-boards", s.emptyBoard));
      return;
    }

    if (state.cards.length === 0) {
      // 仍然渲染 4 列骨架，保持列语义可见
      state.body.appendChild(renderColumns(doc));
      return;
    }

    state.body.appendChild(renderColumns(doc));
  }

  /* ------------------------------ public ---------------------------- */

  function open() {
    state.open = true;
    state.formOpen = false;
    state.confirmDeleteId = null;
    if (state.draft.cwd === "") state.draft.cwd = defaultCwd();
    if (typeof document !== "undefined") {
      ensureMount(document);
      renderAll();
    }
    void refresh();
  }

  function close() {
    state.open = false;
    unmount();
  }

  function handleSseEvent(event, data) {
    const name = String(event ?? "");
    if (!name) return;
    const relevant =
      name === "board_update" ||
      name === "board_updated" ||
      name === "boards_updated" ||
      name === "room_list" ||
      name === "room_message" ||
      name === "approval_center";
    if (!relevant) return;
    if (!state.open) return;
    void refresh();
  }

  function isOpen() {
    return state.open;
  }

  return { open, close, refresh, handleSseEvent, isOpen };
}

export default {
  BOARD_COLUMNS,
  BOARD_ENGINES,
  SQUAD_OPTIONS,
  createBoardsController
};
