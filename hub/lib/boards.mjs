/**
 * boards.mjs — 4 列自动化状态机看板 + 编制小队（Boards × Legion squads）
 *
 * 零外部依赖，纯 Node ESM（仅使用 node:fs / node:path / node:crypto）。
 * 设计参考：Alma 的 Boards 4 列状态机（todo → doing → review → done）
 * 与 Legion 的编制小队（Standing Orders 常设指令）。
 *
 * 核心约定：
 *   - BOARD_COLUMNS 为看板列顺序的唯一事实来源。
 *   - SQUAD_PRESETS 全部使用「纯引擎 ID」（不带 @ 前缀）。
 *   - buildBoardDispatchPrompt() 对正文 / Standing Orders / [Board context] 中
 *     一切可能触发 Hub 严格 @mention 路由器的 @ 字符统一替换为全角 ＠，
 *     确保只有调用方传入的 mentionPrefix 能唤醒目标引擎。
 *   - createBoardStore() 以「临时文件 + rename」原子落盘，空文件自动建默认看板。
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

/* --------------------------------------------------------------------------
   Constants
   -------------------------------------------------------------------------- */

export const BOARD_COLUMNS = Object.freeze(["todo", "doing", "review", "done"]);

export const BOARD_STATUSES = Object.freeze(["working", "needsYou", "stopped", "error"]);

export const SQUAD_IDS = Object.freeze(["solo", "dev-squad", "review-squad", "research-squad"]);

export const BOARD_ENGINES = Object.freeze([
  "dsh",
  "codex",
  "claude",
  "gemini_web",
  "agy",
  "muse-ops",
]);

const COLUMN_SET = new Set(BOARD_COLUMNS);
const SQUAD_SET = new Set(SQUAD_IDS);

export const DEFAULT_BOARD_ID = "default";
export const DEFAULT_BOARD_NAME = "默认看板";

/** [Board context] 最多列出多少张「其他未完成卡片」。 */
const BOARD_CONTEXT_MAX_CARDS = 8;

const STORE_VERSION = 1;

/**
 * 编制小队预设。
 * engine 字段一律是纯引擎 ID（不带 @），前端/派单层自行补 mention 前缀。
 */
export const SQUAD_PRESETS = Object.freeze([
  Object.freeze({
    id: "solo",
    name: "单兵直派",
    nameEn: "Solo",
    engine: "dsh",
    description: "单兵直派，不做额外约束，按卡片描述直接执行。",
    descriptionEn: "Direct single-agent dispatch with no extra constraints.",
    standingOrders: Object.freeze([]),
  }),
  Object.freeze({
    id: "dev-squad",
    name: "开发小队",
    nameEn: "Dev Squad",
    engine: "codex",
    description: "以开发交付为目标：隔离分支、测试门禁、禁止直推主干。",
    descriptionEn: "Delivery-oriented squad: isolated branches, test gates, no direct pushes to main.",
    standingOrders: Object.freeze([
      "优先在独立 Git Worktree 分支上开展工作，不污染主工作区。",
      "严禁直推 main 分支，所有改动必须经由分支 + 审阅合入。",
      "完工前必须运行测试门禁，并在交付说明里写明执行命令与结果。",
    ]),
  }),
  Object.freeze({
    id: "review-squad",
    name: "审查小队",
    nameEn: "Review Squad",
    engine: "claude",
    description: "只读审阅：按 P0/P1/P2 输出风险与精确位置，不直接改业务代码。",
    descriptionEn: "Read-only review: P0/P1/P2 risks with exact locations, no business code edits.",
    standingOrders: Object.freeze([
      "只读审阅，不直接修改业务代码；需要修复时只给出建议与补丁思路。",
      "按 P0 / P1 / P2 分级输出风险，并给出精确位置（文件:行号）。",
      "结论必须可复核：引用证据，区分「已确认」与「待验证」。",
    ]),
  }),
  Object.freeze({
    id: "research-squad",
    name: "调研与内容小队",
    nameEn: "Research & Content Squad",
    engine: "gemini_web",
    description: "一手来源核验 + 引用标注，输出可追溯的调研与内容。",
    descriptionEn: "Primary-source verification with citations and explicit uncertainties.",
    standingOrders: Object.freeze([
      "优先使用一手来源核验事实，并标明引用链接。",
      "明确标注不确定项与推断边界，不把推测写成结论。",
      "区分「已核验事实」与「待核实线索」，必要时给出反证方向。",
    ]),
  }),
]);

/** 以 id 查编制预设（未知 id 返回 null）。 */
export function getSquadPreset(squadId) {
  const id = cleanText(squadId, 64);
  return SQUAD_PRESETS.find((squad) => squad.id === id) || null;
}

/* --------------------------------------------------------------------------
   Small helpers
   -------------------------------------------------------------------------- */

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function nowIso() {
  return new Date().toISOString();
}

function randomId(prefix) {
  return `${prefix}-${crypto.randomBytes(5).toString("hex")}`;
}

function cleanText(value, maxLen = 2000) {
  if (typeof value !== "string") return "";
  const text = value.replace(/\r\n/g, "\n").replace(/\u0000/g, "").trim();
  if (!text) return "";
  return text.length > maxLen ? text.slice(0, maxLen) : text;
}

function cleanOptionalText(value, maxLen = 2000) {
  if (value === null || value === undefined) return "";
  if (typeof value !== "string") return "";
  return cleanText(value, maxLen);
}

function normalizeColumn(value, fallback = "todo") {
  const column = String(value ?? "").trim().toLowerCase();
  return COLUMN_SET.has(column) ? column : fallback;
}

function normalizeEngine(value) {
  const engine = String(value ?? "").replace(/^[@＠]/, "").trim().toLowerCase();
  return BOARD_ENGINES.includes(engine) ? engine : "";
}

function normalizeSquad(value) {
  const squad = String(value ?? "").replace(/^[@＠]/, "").trim().toLowerCase();
  return SQUAD_SET.has(squad) ? squad : "solo";
}

function normalizeStatus(value, fallback = "idle") {
  const status = String(value ?? "").trim();
  if (!status) return fallback;
  return BOARD_STATUSES.includes(status) ? status : fallback;
}

/**
 * 把文本里一切 @ 字符替换为全角 ＠。
 * 用于隔离派单正文，避免触发 Hub 的严格 @mention 路由器。
 */
export function escapeMentions(value) {
  if (typeof value !== "string") return "";
  return value.replace(/@/g, "＠");
}

/* --------------------------------------------------------------------------
   Prompt builder
   -------------------------------------------------------------------------- */

function buildStandingOrdersBlock(squad) {
  const orders = Array.isArray(squad?.standingOrders) ? squad.standingOrders.filter(Boolean) : [];
  if (orders.length === 0) return "";
  const lines = orders.map((order, index) => `${index + 1}. ${escapeMentions(String(order))}`);
  return `\n\n[Standing Orders · ${squad.name}]\n${lines.join("\n")}`;
}

/**
 * 生成看板派单提示词。
 *
 * - 开头是调用方传入的唯一目标提及（mentionPrefix），其后紧跟卡片标题与描述。
 * - 依据 card.squadPreset 附带对应编制小队的 Standing Orders。
 * - 结尾追加 `\n\n---\n[Board context]`，列出看板名、卡片 id/列，
 *   以及最多 8 张其他未完成卡片的标题与列。
 * - 描述 / Standing Orders / [Board context] 内所有 @ 均替换为全角 ＠。
 *
 * @param {{ id?: string, name?: string, cards?: Array<object> } | null} board
 * @param {{ id?: string, title?: string, description?: string, squadPreset?: string, column?: string }} card
 * @param {{ mentionPrefix?: string }} [options]
 * @returns {string}
 */
export function buildBoardDispatchPrompt(board, card, { mentionPrefix } = {}) {
  const mention = String(mentionPrefix ?? "").trim();
  const safeCard = isPlainObject(card) ? card : {};
  const safeBoard = isPlainObject(board) ? board : {};

  const title = escapeMentions(cleanOptionalText(safeCard.title, 300));
  const description = escapeMentions(cleanOptionalText(safeCard.description, 8000));
  const squad = getSquadPreset(safeCard.squadPreset);

  const parts = [];
  if (mention) parts.push(mention);
  if (title) parts.push(`## ${title}`);
  if (description) parts.push(description);
  if (squad) parts.push(buildStandingOrdersBlock(squad).replace(/^\n+/, "").trimEnd());

  const cardColumn = normalizeColumn(safeCard.column, "todo");
  const cardId = cleanOptionalText(safeCard.id, 120) || "(new)";

  const contextLines = [
    "[Board context]",
    `- 看板: ${escapeMentions(cleanOptionalText(safeBoard.name, 120) || "未命名看板")}`,
    `- 卡片: ${escapeMentions(cardId)} · 列: ${cardColumn}`,
  ];

  const others = (Array.isArray(safeBoard.cards) ? safeBoard.cards : [])
    .filter((item) => isPlainObject(item))
    .filter((item) => item.id !== safeCard.id)
    .filter((item) => normalizeColumn(item.column, "todo") !== "done")
    .slice(0, BOARD_CONTEXT_MAX_CARDS);

  if (others.length > 0) {
    contextLines.push("- 其他未完成卡片:");
    for (const item of others) {
      const itemTitle = escapeMentions(cleanOptionalText(item.title, 200) || "(无标题)");
      const itemColumn = normalizeColumn(item.column, "todo");
      contextLines.push(`  - ${itemTitle} · ${itemColumn}`);
    }
  } else {
    contextLines.push("- 其他未完成卡片: （无）");
  }

  parts.push(`\n\n---\n${contextLines.join("\n")}`);

  return parts.join("\n\n").trim();
}

/* --------------------------------------------------------------------------
   Normalization
   -------------------------------------------------------------------------- */

function normalizeCard(raw) {
  const card = isPlainObject(raw) ? raw : {};
  const createdAt = typeof card.createdAt === "string" && card.createdAt ? card.createdAt : nowIso();
  const updatedAt = typeof card.updatedAt === "string" && card.updatedAt ? card.updatedAt : createdAt;
  return {
    id: cleanText(card.id, 120) || randomId("card"),
    title: cleanOptionalText(card.title, 300),
    description: cleanOptionalText(card.description, 8000),
    cwd: cleanOptionalText(card.cwd, 1000),
    engine: normalizeEngine(card.engine),
    squadPreset: normalizeSquad(card.squadPreset),
    useWorktree: card.useWorktree === true,
    column: normalizeColumn(card.column, "todo"),
    status: normalizeStatus(card.status, "idle"),
    error: cleanOptionalText(card.error, 2000),
    roomId: cleanOptionalText(card.roomId, 120) || null,
    worktreeBranch: cleanOptionalText(card.worktreeBranch, 300) || null,
    createdAt,
    updatedAt,
    dispatchedAt: typeof card.dispatchedAt === "string" && card.dispatchedAt ? card.dispatchedAt : null,
    settledAt: typeof card.settledAt === "string" && card.settledAt ? card.settledAt : null,
  };
}

function normalizeBoard(raw, fallbackId = null) {
  const board = isPlainObject(raw) ? raw : {};
  const cards = Array.isArray(board.cards) ? board.cards.filter(isPlainObject).map(normalizeCard) : [];
  return {
    id: cleanText(board.id, 120) || fallbackId || randomId("board"),
    name: cleanOptionalText(board.name, 120) || DEFAULT_BOARD_NAME,
    cwd: cleanOptionalText(board.cwd, 1000),
    cards,
    createdAt: typeof board.createdAt === "string" && board.createdAt ? board.createdAt : nowIso(),
    updatedAt: typeof board.updatedAt === "string" && board.updatedAt ? board.updatedAt : nowIso(),
  };
}

function makeDefaultBoard() {
  const now = nowIso();
  return {
    id: DEFAULT_BOARD_ID,
    name: DEFAULT_BOARD_NAME,
    cwd: "",
    cards: [],
    createdAt: now,
    updatedAt: now,
  };
}

function normalizeStore(raw) {
  const store = isPlainObject(raw) ? raw : {};
  const boards = Array.isArray(store.boards) ? store.boards.filter(isPlainObject).map((b) => normalizeBoard(b)) : [];
  if (boards.length === 0) boards.push(makeDefaultBoard());
  return {
    version: STORE_VERSION,
    boards,
  };
}

/* --------------------------------------------------------------------------
   Persistence
   -------------------------------------------------------------------------- */

function resolveDefaultDataFile() {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "data", "boards.json");
}

function readStoreSync(filePath) {
  try {
    const text = fs.readFileSync(filePath, "utf8");
    if (!text.trim()) return normalizeStore(null);
    return normalizeStore(JSON.parse(text));
  } catch {
    // 不存在 / 损坏 / 读到半截 JSON：退回默认看板，下次写回时自愈。
    return normalizeStore(null);
  }
}

function writeStoreAtomic(filePath, store) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}-${crypto
    .randomBytes(2)
    .toString("hex")}`;
  const payload = `${JSON.stringify(store, null, 2)}\n`;
  try {
    fs.writeFileSync(tmpPath, payload, "utf8");
    try {
      fs.renameSync(tmpPath, filePath);
    } catch {
      // Windows 上 rename 覆盖偶尔被占用进程短暂拒绝：退化为 copy 后清理 tmp。
      try {
        fs.copyFileSync(tmpPath, filePath);
      } finally {
        try {
          fs.rmSync(tmpPath, { force: true });
        } catch {
          // ignore cleanup failure
        }
      }
    }
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // ignore cleanup failure
    }
    throw err;
  }
}

/* --------------------------------------------------------------------------
   Board store
   -------------------------------------------------------------------------- */

class BoardError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.name = "BoardError";
    this.statusCode = statusCode;
  }
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

/**
 * 创建看板存储。
 *
 * @param {{ filePath?: string }} [options]
 * @returns {{
 *   listBoards: () => Array<object>,
 *   getBoard: (boardId: string) => object | null,
 *   createBoard: (input: { name?: string, cwd?: string }) => object,
 *   listCards: (boardId: string) => Array<object>,
 *   getCard: (boardId: string, cardId: string) => object | null,
 *   findCardByRoomId: (roomId: string) => { board: object, card: object } | null,
 *   createCard: (boardId: string, input: object) => object,
 *   updateCard: (boardId: string, cardId: string, patch: object) => object | null,
 *   moveCard: (boardId: string, cardId: string, targetColumn: string, extraPatch?: object) => object | null,
 *   deleteCard: (boardId: string, cardId: string) => boolean,
 *   onRoomDispatchStarted: (roomId: string) => object | null,
 *   onRoomDispatchSettled: (roomId: string, result?: object) => object | null,
 * }}
 */
export function createBoardStore({ filePath } = {}) {
  const resolvedPath = filePath ? path.resolve(String(filePath)) : resolveDefaultDataFile();
  let store = readStoreSync(resolvedPath);

  const saveNow = () => {
    writeStoreAtomic(resolvedPath, store);
  };

  const persist = () => {
    try {
      saveNow();
    } catch (err) {
      console.error("[boards] persist failed:", err?.message || err);
    }
  };

  function findBoardRef(boardId) {
    const id = String(boardId ?? "").trim();
    if (!id) return null;
    return store.boards.find((board) => board.id === id) || null;
  }

  function requireBoard(boardId) {
    const board = findBoardRef(boardId);
    if (!board) throw new BoardError(404, "看板不存在");
    return board;
  }

  function findCardRef(board, cardId) {
    const id = String(cardId ?? "").trim();
    if (!id) return null;
    return board.cards.find((card) => card.id === id) || null;
  }

  function requireCard(boardId, cardId) {
    const board = requireBoard(boardId);
    const card = findCardRef(board, cardId);
    if (!card) throw new BoardError(404, "卡片不存在");
    return { board, card };
  }

  /* ---------------------------- boards ---------------------------- */

  function listBoards() {
    return store.boards.map((board) => clone(board));
  }

  function getBoard(boardId) {
    const board = findBoardRef(boardId);
    return board ? clone(board) : null;
  }

  function createBoard({ name, cwd } = {}) {
    const board = {
      id: randomId("board"),
      name: cleanOptionalText(name, 120) || "新看板",
      cwd: cleanOptionalText(cwd, 1000),
      cards: [],
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
    store.boards.push(board);
    persist();
    return clone(board);
  }

  /* ---------------------------- cards ----------------------------- */

  function listCards(boardId) {
    const board = findBoardRef(boardId);
    if (!board) return [];
    return clone(board.cards);
  }

  function getCard(boardId, cardId) {
    const board = findBoardRef(boardId);
    if (!board) return null;
    const card = findCardRef(board, cardId);
    return card ? clone(card) : null;
  }

  function findCardByRoomId(roomId) {
    const id = String(roomId ?? "").trim();
    if (!id) return null;
    for (const board of store.boards) {
      const card = board.cards.find((item) => item.roomId === id);
      if (card) return { board: clone(board), card: clone(card) };
    }
    return null;
  }

  function createCard(boardId, input = {}) {
    const board = requireBoard(boardId);
    const source = isPlainObject(input) ? input : {};
    const card = normalizeCard({
      id: randomId("card"),
      title: cleanOptionalText(source.title, 300),
      description: cleanOptionalText(source.description, 8000),
      cwd: cleanOptionalText(source.cwd, 1000),
      engine: normalizeEngine(source.engine),
      squadPreset: normalizeSquad(source.squadPreset),
      useWorktree: source.useWorktree === true,
      column: normalizeColumn(source.column, "todo"),
      status: "idle",
      error: "",
      roomId: cleanOptionalText(source.roomId, 120) || null,
      worktreeBranch: cleanOptionalText(source.worktreeBranch, 300) || null,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    });
    board.cards.push(card);
    board.updatedAt = nowIso();
    persist();
    return clone(card);
  }

  function updateCard(boardId, cardId, patch = {}) {
    const { board, card } = requireCard(boardId, cardId);
    const source = isPlainObject(patch) ? patch : {};
    const next = { ...card };
    if (Object.prototype.hasOwnProperty.call(source, "title")) {
      next.title = cleanOptionalText(source.title, 300);
    }
    if (Object.prototype.hasOwnProperty.call(source, "description")) {
      next.description = cleanOptionalText(source.description, 8000);
    }
    if (Object.prototype.hasOwnProperty.call(source, "cwd")) {
      next.cwd = cleanOptionalText(source.cwd, 1000);
    }
    if (Object.prototype.hasOwnProperty.call(source, "engine")) {
      next.engine = normalizeEngine(source.engine);
    }
    if (Object.prototype.hasOwnProperty.call(source, "squadPreset")) {
      next.squadPreset = normalizeSquad(source.squadPreset);
    }
    if (Object.prototype.hasOwnProperty.call(source, "useWorktree")) {
      next.useWorktree = source.useWorktree === true;
    }
    if (Object.prototype.hasOwnProperty.call(source, "column")) {
      next.column = normalizeColumn(source.column, next.column);
    }
    if (Object.prototype.hasOwnProperty.call(source, "status")) {
      next.status = normalizeStatus(source.status, next.status);
    }
    if (Object.prototype.hasOwnProperty.call(source, "error")) {
      next.error = cleanOptionalText(source.error, 2000);
    }
    if (Object.prototype.hasOwnProperty.call(source, "roomId")) {
      next.roomId = cleanOptionalText(source.roomId, 120) || null;
    }
    if (Object.prototype.hasOwnProperty.call(source, "worktreeBranch")) {
      next.worktreeBranch = cleanOptionalText(source.worktreeBranch, 300) || null;
    }
    if (Object.prototype.hasOwnProperty.call(source, "dispatchedAt")) {
      next.dispatchedAt = typeof source.dispatchedAt === "string" && source.dispatchedAt ? source.dispatchedAt : null;
    }
    if (Object.prototype.hasOwnProperty.call(source, "settledAt")) {
      next.settledAt = typeof source.settledAt === "string" && source.settledAt ? source.settledAt : null;
    }
    next.updatedAt = nowIso();
    Object.assign(card, next);
    board.updatedAt = next.updatedAt;
    persist();
    return clone(card);
  }

  function moveCard(boardId, cardId, targetColumn, extraPatch = {}) {
    const { board, card } = requireCard(boardId, cardId);
    const column = String(targetColumn ?? "").trim().toLowerCase();
    if (!COLUMN_SET.has(column)) throw new BoardError(400, "目标列不合法");
    const source = isPlainObject(extraPatch) ? extraPatch : {};
    const next = { ...card, column };
    if (Object.prototype.hasOwnProperty.call(source, "status")) {
      next.status = normalizeStatus(source.status, next.status);
    }
    if (Object.prototype.hasOwnProperty.call(source, "error")) {
      next.error = cleanOptionalText(source.error, 2000);
    }
    if (Object.prototype.hasOwnProperty.call(source, "roomId")) {
      next.roomId = cleanOptionalText(source.roomId, 120) || null;
    }
    if (Object.prototype.hasOwnProperty.call(source, "worktreeBranch")) {
      next.worktreeBranch = cleanOptionalText(source.worktreeBranch, 300) || null;
    }
    if (Object.prototype.hasOwnProperty.call(source, "dispatchedAt")) {
      next.dispatchedAt = typeof source.dispatchedAt === "string" && source.dispatchedAt ? source.dispatchedAt : null;
    }
    if (Object.prototype.hasOwnProperty.call(source, "settledAt")) {
      next.settledAt = typeof source.settledAt === "string" && source.settledAt ? source.settledAt : null;
    }
    next.updatedAt = nowIso();
    Object.assign(card, next);
    board.updatedAt = next.updatedAt;
    persist();
    return clone(card);
  }

  function deleteCard(boardId, cardId) {
    const board = requireBoard(boardId);
    const index = board.cards.findIndex((card) => card.id === cardId);
    if (index < 0) return false;
    board.cards.splice(index, 1);
    board.updatedAt = nowIso();
    persist();
    return true;
  }

  /* ------------------------ room dispatch hooks ------------------- */

  function onRoomDispatchStarted(roomId) {
    const id = String(roomId ?? "").trim();
    if (!id) return null;
    const board = store.boards.find((item) => item.cards.some((card) => card.roomId === id));
    if (!board) return null;
    const card = board.cards.find((item) => item.roomId === id);
    if (!card) return null;
    const now = nowIso();
    card.status = "working";
    card.error = "";
    card.dispatchedAt = now;
    card.updatedAt = now;
    board.updatedAt = now;
    persist();
    return clone(card);
  }

  /**
   * 房间派发结算：
   * - 卡片在 doing 列时：
   *     · needsApproval 为真 → status = "needsYou"（留在 doing）
   *     · 否则 ok 为真     → 自动滑到 review 列，status = "stopped"
   *     · 否则失败         → 留在 doing，status = "error"，写入 error
   * - 卡片不在 doing 列时：只更新状态字段（needsYou / error / stopped），不挪列。
   */
  function onRoomDispatchSettled(roomId, { ok, needsApproval, error } = {}) {
    const id = String(roomId ?? "").trim();
    if (!id) return null;
    const board = store.boards.find((item) => item.cards.some((card) => card.roomId === id));
    if (!board) return null;
    const card = board.cards.find((item) => item.roomId === id);
    if (!card) return null;
    const now = nowIso();
    const inDoing = card.column === "doing";
    const succeeded = ok === true;
    const needsUser = needsApproval === true;

    if (needsUser) {
      card.status = "needsYou";
      if (inDoing) card.column = "doing";
      card.error = "";
    } else if (succeeded) {
      card.status = "stopped";
      card.error = "";
      if (inDoing) card.column = "review";
    } else {
      card.status = "error";
      card.error = cleanOptionalText(error, 2000) || "派发失败";
      if (inDoing) card.column = "doing";
    }

    card.settledAt = now;
    card.updatedAt = now;
    board.updatedAt = now;
    persist();
    return clone(card);
  }

  return {
    listBoards,
    getBoard,
    createBoard,
    listCards,
    getCard,
    findCardByRoomId,
    createCard,
    updateCard,
    moveCard,
    deleteCard,
    onRoomDispatchStarted,
    onRoomDispatchSettled,
  };
}

export default {
  BOARD_COLUMNS,
  BOARD_STATUSES,
  BOARD_ENGINES,
  SQUAD_IDS,
  SQUAD_PRESETS,
  getSquadPreset,
  escapeMentions,
  buildBoardDispatchPrompt,
  createBoardStore,
};
