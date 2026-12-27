/**
 * approval-center.js — 统一审批与自动化中心（v0.2 P2C）
 *
 * 纯 ES Module，零依赖，可被 Node 直接 import 做静态检查（不触碰 window/document）。
 *
 * 入口：
 *   const center = createApprovalCenterPanel({ api, openModal, closeModal, onSelectRoom, onToast, getLang, getRooms });
 *   center.open(); center.close(); center.refresh(); center.applySnapshot(snapshot);
 *   center.getPendingCount(); center.isOpen();
 */
const STRINGS = {
  zh: {
    title: "审批与自动化中心",
    close: "关闭",
    refresh: "刷新",
    tabPending: "待处理",
    tabAutomation: "定时自动化",
    tabHistory: "已处理历史",
    tabPendingBadge: "待处理",
    searchPlaceholder: "搜索审批 / 自动化…",
    emptyPending: "暂无待处理事项",
    emptyAutomation: "暂无定时自动化任务",
    emptyHistory: "暂无已处理记录",
    emptySearch: "没有匹配的结果",
    loading: "加载中…",
    loadFailed: "加载失败",
    status: "状态",
    pending: "待处理",
    done: "已完成",
    dismissed: "已跳过",
    rejected: "已拒绝",
    systemLabel: "系统",
    quotaLabel: "额度扣减",
    enabled: "已启用",
    paused: "已暂停",
    every: (n) => `每 ${n} 分钟`,
    everyHours: (n) => `每 ${n} 小时`,
    everyDays: (n) => `每 ${n} 天`,
    manualOnly: "仅手动触发",
    runNow: "立即运行",
    running: "运行中…",
    runOk: "已触发运行",
    approve: "批准",
    skip: "跳过",
    reject: "拒绝",
    jumpRoom: "跳至房间",
    complete: "标记完成",
    redispatch: "重派到房间",
    alertsTitle: "系统 / 额度告警",
    approvalsTitle: "待审批项",
    inboxTitle: "桌面收件箱积压",
    customTitle: "自定义定时任务",
    builtinTitle: "内置定时任务",
    newAuto: "+ 新建定时任务",
    create: "创建",
    cancel: "取消",
    autoName: "任务名称",
    autoNamePlaceholder: "例如：晨间汇总",
    autoInterval: "间隔（分钟）",
    autoPrompt: "任务内容",
    autoPromptPlaceholder: "到点要执行什么？",
    autoCreateOk: "已创建定时任务",
    autoCreateFailed: "创建失败",
    autoDelete: "删除",
    autoDeleteConfirm: "确定删除该定时任务？",
    autoDeleted: "已删除定时任务",
    autoDeleteFailed: "删除失败",
    autoRunFailed: "运行失败",
    autoPatchFailed: "更新失败",
    decideFailed: "操作失败",
    inboxActionFailed: "操作失败",
    decided: "已处理",
    noRoom: "未关联房间",
    back: "返回",
    confirmTitle: "确认",
    confirmCancel: "取消"
  },
  en: {
    title: "Approvals & Automation Center",
    close: "Close",
    refresh: "Refresh",
    tabPending: "Pending",
    tabAutomation: "Scheduled",
    tabHistory: "History",
    tabPendingBadge: "Pending",
    searchPlaceholder: "Search approvals / automations…",
    emptyPending: "Nothing pending",
    emptyAutomation: "No scheduled automations",
    emptyHistory: "No history yet",
    emptySearch: "No matching results",
    loading: "Loading…",
    loadFailed: "Failed to load",
    status: "Status",
    pending: "pending",
    done: "done",
    dismissed: "dismissed",
    rejected: "rejected",
    systemLabel: "system",
    quotaLabel: "quota",
    enabled: "Enabled",
    paused: "Paused",
    every: (n) => `Every ${n}m`,
    everyHours: (n) => `Every ${n}h`,
    everyDays: (n) => `Every ${n}d`,
    manualOnly: "Manual only",
    runNow: "Run now",
    running: "Running…",
    runOk: "Run triggered",
    approve: "Approve",
    skip: "Skip",
    reject: "Reject",
    jumpRoom: "Open room",
    complete: "Complete",
    redispatch: "Redispatch",
    alertsTitle: "System / quota alerts",
    approvalsTitle: "Approvals",
    inboxTitle: "Desktop inbox backlog",
    customTitle: "Custom scheduled tasks",
    builtinTitle: "Built-in scheduled tasks",
    newAuto: "+ New scheduled task",
    create: "Create",
    cancel: "Cancel",
    autoName: "Name",
    autoNamePlaceholder: "e.g. Morning digest",
    autoInterval: "Interval (minutes)",
    autoPrompt: "Prompt",
    autoPromptPlaceholder: "What should run when due?",
    autoCreateOk: "Scheduled task created",
    autoCreateFailed: "Create failed",
    autoDelete: "Delete",
    autoDeleteConfirm: "Delete this scheduled task?",
    autoDeleted: "Scheduled task deleted",
    autoDeleteFailed: "Delete failed",
    autoRunFailed: "Run failed",
    autoPatchFailed: "Update failed",
    decideFailed: "Action failed",
    inboxActionFailed: "Action failed",
    decided: "Done",
    noRoom: "No room linked",
    back: "Back",
    confirmTitle: "Confirm",
    confirmCancel: "Cancel"
  }
};

function pickStrings(lang) {
  return String(lang ?? "").toLowerCase().startsWith("en") ? STRINGS.en : STRINGS.zh;
}

function countArray(value) {
  return Array.isArray(value) ? value.length : 0;
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

/** 告警数组归并：数组按原样保留，纯数字当作条数（负值/非有限数归零）。 */
function asAlertArray(value) {
  if (Array.isArray(value)) return value;
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return Array.from({ length: Math.trunc(value) }, (_, i) => ({ id: `alert-${i}` }));
  }
  return [];
}

/* --------------------------------------------------------------------------
   Pure helpers
   -------------------------------------------------------------------------- */

/**
 * 计算待处理角标总数：待审批 + 桌面收件箱积压 + 未读系统/额度告警。
 * 容忍缺失/畸形输入，永不抛错。
 */
export function computeAttentionCount(snapshot) {
  const snap = snapshot && typeof snapshot === "object" ? snapshot : {};
  const approvals = countArray(snap.approvals ?? snap.pendingApprovals ?? snap.approvalItems);
  const inbox = countArray(snap.inbox ?? snap.inboxItems ?? snap.desktopInbox);
  const alertsSource = snap.alerts ?? snap.systemAlerts ?? snap.alarmItems ?? [];
  let alerts = 0;
  if (Array.isArray(alertsSource)) {
    alerts = alertsSource.filter((item) => {
      if (!item || typeof item !== "object") return false;
      if (item.acknowledged === true || item.dismissed === true || item.resolved === true) return false;
      const status = String(item.status ?? "").toLowerCase();
      if (status === "resolved" || status === "dismissed" || status === "acknowledged") return false;
      return true;
    }).length;
  } else if (typeof alertsSource === "number" && Number.isFinite(alertsSource)) {
    alerts = Math.max(0, Math.trunc(alertsSource));
  }
  return approvals + inbox + alerts;
}

function itemMatchesQuery(item, queryLower) {
  if (!queryLower) return true;
  const haystack = [
    item?.title,
    item?.name,
    item?.label,
    item?.summary,
    item?.description,
    item?.prompt,
    item?.message,
    item?.roomId,
    item?.roomName,
    item?.id,
    item?.source,
    item?.kind,
    item?.status,
    item?.engine,
    item?.tool,
    ...(Array.isArray(item?.tags) ? item.tags : [])
  ]
    .filter((v) => v !== null && v !== undefined)
    .join("\n")
    .toLowerCase();
  return haystack.includes(queryLower);
}

/**
 * 按 tab（pending / history）及关键词过滤。
 * - history：状态为已处理（done/approved/rejected/skipped/dismissed/archived）或带 resolved/handled 标记
 * - pending：其余未处理项
 * - 未知 tab 按 pending 处理
 * - 关键词：对 title/name/summary/id/roomId 等字段做不区分大小写的包含匹配
 */
export function filterApprovalItems(items, { tab = "pending", query = "" } = {}) {
  const list = asArray(items).filter((item) => item && typeof item === "object");
  const queryLower = String(query ?? "").trim().toLowerCase();
  const historyStatuses = new Set([
    "done",
    "approved",
    "rejected",
    "skipped",
    "dismissed",
    "archived",
    "completed",
    "handled",
    "resolved",
    "decided"
  ]);
  const isHistory = (item) => {
    if (item.resolved === true || item.handled === true) return true;
    const status = String(item.status ?? "").toLowerCase();
    if (historyStatuses.has(status)) return true;
    if (item.decidedAt || item.resolvedAt || item.handledAt) return true;
    return false;
  };
  const wantHistory = String(tab ?? "pending").toLowerCase() === "history";
  return list.filter((item) => {
    if (isHistory(item) !== wantHistory) return false;
    return itemMatchesQuery(item, queryLower);
  });
}

/**
 * 把自动化调度信息格式化为可读文案。
 * - 支持 auto.intervalMinutes / auto.everyMinutes / auto.schedule.intervalMinutes / auto.interval
 * - 小于 60 分钟 -> 每 N 分钟 / Every Nm
 * - 整小时 -> 每 N 小时 / Every Nh
 * - 整日 -> 每 N 天 / Every Nd
 * - 无有效间隔 -> 仅手动触发 / Manual only
 */
export function formatAutomationSchedule(auto, lang = "zh") {
  const strings = pickStrings(lang);
  const a = auto && typeof auto === "object" ? auto : {};
  const schedule = a.schedule && typeof a.schedule === "object" ? a.schedule : {};
  let minutes = Number(
    a.intervalMinutes ??
      a.everyMinutes ??
      a.interval ??
      schedule.intervalMinutes ??
      schedule.everyMinutes ??
      a.minutes ??
      NaN
  );
  if (!Number.isFinite(minutes) || minutes <= 0) {
    const cron = String(a.cron ?? schedule.cron ?? "").trim();
    if (!cron) return strings.manualOnly;
    return `cron ${cron}`;
  }
  minutes = Math.round(minutes);
  if (minutes < 60) return strings.every(minutes);
  if (minutes % 1440 === 0) return strings.everyDays(minutes / 1440);
  if (minutes % 60 === 0) return strings.everyHours(minutes / 60);
  return strings.every(minutes);
}

/* --------------------------------------------------------------------------
   Rendering helpers
   -------------------------------------------------------------------------- */

function el(tag, doc, className = null, text = null) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== null && text !== undefined) node.textContent = String(text);
  return node;
}

function btn(doc, className, label, onClick, dataset = {}) {
  const node = el("button", doc, className, label);
  node.type = "button";
  for (const [k, v] of Object.entries(dataset)) node.dataset[k] = String(v);
  if (typeof onClick === "function") node.addEventListener("click", onClick);
  return node;
}

function statusLabel(status, strings) {
  const s = String(status ?? "").toLowerCase();
  if (s === "pending" || s === "" ) return strings.pending;
  if (s === "done" || s === "approved" || s === "completed") return strings.done;
  if (s === "dismissed" || s === "skipped") return strings.dismissed;
  if (s === "rejected") return strings.rejected;
  return status;
}

function kindLabel(kind, strings) {
  const k = String(kind ?? "").toLowerCase();
  if (k === "quota" || k === "quota_low") return strings.quotaLabel;
  return strings.systemLabel;
}

/* --------------------------------------------------------------------------
   Panel
   -------------------------------------------------------------------------- */

/**
 * 创建统一审批与自动化中心面板。
 * 返回 controller：{ open, close, refresh, applySnapshot, getPendingCount, isOpen }。
 * 在 Node（无 document）下调用任何方法都不抛错。
 */
export function createApprovalCenterPanel({
  api,
  openModal,
  closeModal,
  onSelectRoom,
  onToast,
  getLang,
  getRooms
} = {}) {
  const state = {
    open: false,
    tab: "pending",
    query: "",
    snapshot: { approvals: [], inbox: [], alerts: [], automations: [] },
    loaded: false,
    loading: false,
    running: null,
    confirmDelete: null,
    createOpen: false,
    createDraft: { name: "", intervalMinutes: "", prompt: "" },
    host: null,
    body: null
  };

  const getLangSafe = typeof getLang === "function" ? getLang : () => "zh";
  const strings = () => pickStrings(getLangSafe());
  const toast = (msg, kind = "info") => {
    if (typeof onToast === "function") onToast(msg, kind);
  };
  const call = async (path, options) => {
    if (typeof api !== "function") throw new Error("api unavailable");
    return api(path, options);
  };

  function ensureMount(doc) {
    if (state.host && state.host.isConnected !== false) return;
    const host = el("div", doc, "ac-overlay");
    const sheet = el("div", doc, "ac-sheet");
    const head = el("div", doc, "ac-head");
    const title = el("strong", doc, "ac-title", strings().title);
    const refreshBtn = btn(doc, "ac-icon-btn ac-refresh", "↻", () => {
      refresh().catch(() => {});
    });
    const closeBtn = btn(doc, "ac-icon-btn ac-close", "×", () => close());
    head.appendChild(title);
    head.appendChild(refreshBtn);
    head.appendChild(closeBtn);

    const tabs = el("div", doc, "ac-tabs");
    const search = el("input", doc, "ac-search");
    search.type = "search";
    search.placeholder = strings().searchPlaceholder;

    const list = el("div", doc, "ac-list");
    const body = el("div", doc, "ac-body");

    sheet.appendChild(head);
    sheet.appendChild(tabs);
    sheet.appendChild(search);
    sheet.appendChild(body);
    body.appendChild(list);
    host.appendChild(sheet);
    (doc.body || doc.documentElement || doc).appendChild(host);
    state.host = host;
    state.body = body;
  }

  function unmount() {
    if (state.host && typeof state.host.remove === "function") state.host.remove();
    state.host = null;
    state.body = null;
  }

  function renderTabs(doc, tabsEl) {
    if (!tabsEl) return;
    tabsEl.classList.add("ac-tabs");
    tabsEl.innerHTML = "";
    const s = strings();
    const entries = [
      ["pending", s.tabPending],
      ["automation", s.tabAutomation],
      ["history", s.tabHistory]
    ];
    for (const [id, label] of entries) {
      const tab = btn(doc, `ac-tab${state.tab === id ? " is-active" : ""}`, label, () => {
        state.tab = id;
        state.loaded = false;
        renderAll();
        if (id === "automation") {
          refresh().catch(() => {});
        }
      }, { tab: id });
      tabsEl.appendChild(tab);
    }
  }

  function renderAll() {
    if (typeof document === "undefined" || !state.host) return;
    const doc = document;
    const s = strings();
    ensureMount(doc);
    const headTitle = state.host.querySelector?.(".ac-title");
    if (headTitle) headTitle.textContent = s.title;
    const tabsEl = state.host.querySelector?.(".ac-tabs");
    renderTabs(doc, tabsEl);
    const body = state.body;
    if (!body) return;
    body.innerHTML = "";
    const searchEl = state.host.querySelector?.(".ac-search");
    if (searchEl) {
      searchEl.placeholder = s.searchPlaceholder;
      if (searchEl.value !== state.query) searchEl.value = state.query;
      if (!searchEl.__acBound) {
        searchEl.__acBound = true;
        searchEl.addEventListener("input", (e) => {
          state.query = String(e?.target?.value ?? "");
          renderAll();
        });
      }
    }
    if (state.tab === "pending") renderPending(doc, body);
    else if (state.tab === "automation") renderAutomation(doc, body);
    else renderHistory(doc, body);
  }

  function cardShell(doc, { alert = false } = {}) {
    const card = el("div", doc, `ac-card${alert ? " ac-card--alert" : ""}`);
    const head = el("div", doc, "ac-card-head");
    const meta = el("div", doc, "ac-card-meta");
    const actions = el("div", doc, "ac-card-actions");
    card.appendChild(head);
    card.appendChild(meta);
    card.appendChild(actions);
    return { card, head, meta, actions };
  }

  function renderPending(doc, body) {
    const s = strings();
    const snap = state.snapshot;
    const query = state.query;
    if (!state.loaded && !state.loading) {
      refresh().catch(() => {});
    }

    // 系统 / 额度告警
    const alerts = asArray(snap.alerts).filter((a) => a && typeof a === "object");
    if (alerts.length) {
      const group = el("div", doc, "ac-group");
      group.appendChild(el("div", doc, "ac-group-title", s.alertsTitle));
      const filtered = query
        ? alerts.filter((a) => itemMatchesQuery(a, query.toLowerCase()))
        : alerts;
      if (!filtered.length) group.appendChild(el("div", doc, "ac-empty", s.emptySearch));
      for (const alert of filtered) {
        const { card, head, meta, actions } = cardShell(doc, { alert: true });
        head.appendChild(el("strong", doc, null, alert.title || alert.name || s.alertsTitle));
        head.appendChild(el("span", doc, "ac-chip", kindLabel(alert.kind || alert.source, s)));
        meta.appendChild(
          el("span", doc, null, alert.message || alert.summary || alert.description || "")
        );
        actions.appendChild(
          btn(doc, "btn btn-ghost ac-card-btn", s.jumpRoom, () => {
            const roomId = alert.roomId;
            if (roomId && typeof onSelectRoom === "function") onSelectRoom(roomId);
          }, { room: alert.roomId || "" })
        );
        group.appendChild(card);
      }
      body.appendChild(group);
    }

    // 待审批项
    const approvals = filterApprovalItems(asArray(snap.approvals), { tab: "pending", query });
    const approvalsGroup = el("div", doc, "ac-group");
    approvalsGroup.appendChild(el("div", doc, "ac-group-title", s.approvalsTitle));
    if (!approvals.length) {
      approvalsGroup.appendChild(el("div", doc, "ac-empty", query ? s.emptySearch : s.emptyPending));
    }
    for (const item of approvals) {
      const { card, head, meta, actions } = cardShell(doc);
      head.appendChild(el("strong", doc, null, item.title || item.name || item.id || "approval"));
      head.appendChild(el("span", doc, "ac-chip", statusLabel(item.status, s)));
      meta.appendChild(el("span", doc, null, item.summary || item.description || item.prompt || ""));
      const roomId = item.roomId || item.room;
      if (roomId) {
        meta.appendChild(el("span", doc, "ac-room-ref", `${item.roomName || roomId}`));
      }

      const decide = async (decision) => {
        try {
          await call(`/api/approvals/${encodeURIComponent(item.id)}/decide`, {
            method: "POST",
            body: { decision }
          });
          toast(s.decided, "ok");
          await refresh();
        } catch (error) {
          toast(`${s.decideFailed}: ${error?.message || error}`, "error");
        }
      };

      actions.appendChild(btn(doc, "btn btn-primary ac-card-btn", s.approve, () => decide("approve")));
      actions.appendChild(btn(doc, "btn btn-ghost ac-card-btn", s.skip, () => decide("skip")));
      actions.appendChild(btn(doc, "btn btn-ghost ac-card-btn", s.reject, () => decide("reject")));
      if (roomId) {
        actions.appendChild(
          btn(doc, "btn btn-ghost ac-card-btn", s.jumpRoom, () => {
            if (typeof onSelectRoom === "function") onSelectRoom(roomId);
            close();
          })
        );
      }
      approvalsGroup.appendChild(card);
    }
    body.appendChild(approvalsGroup);

    // 桌面收件箱积压
    const inbox = query
      ? asArray(snap.inbox).filter(
          (i) => i && typeof i === "object" && itemMatchesQuery(i, query.toLowerCase())
        )
      : asArray(snap.inbox).filter((i) => i && typeof i === "object");
    if (inbox.length) {
      const group = el("div", doc, "ac-group");
      group.appendChild(el("div", doc, "ac-group-title", s.inboxTitle));
      for (const task of inbox) {
        const taskId = task.taskId || task.id || "";
        const { card, head, meta, actions } = cardShell(doc);
        head.appendChild(el("strong", doc, null, task.title || task.name || taskId));
        head.appendChild(el("span", doc, "ac-chip", statusLabel(task.status, s)));
        meta.appendChild(el("span", doc, null, task.summary || task.text || task.prompt || ""));
        if (task.roomId) meta.appendChild(el("span", doc, "ac-room-ref", task.roomName || task.roomId));

        const act = async (action) => {
          try {
            await call(`/api/approvals/inbox/${encodeURIComponent(taskId)}/action`, {
              method: "POST",
              body: { action }
            });
            toast(s.decided, "ok");
            await refresh();
          } catch (error) {
            toast(`${s.inboxActionFailed}: ${error?.message || error}`, "error");
          }
        };

        actions.appendChild(btn(doc, "btn btn-primary ac-card-btn", s.complete, () => act("complete")));
        actions.appendChild(btn(doc, "btn btn-ghost ac-card-btn", s.skip, () => act("skip")));
        actions.appendChild(btn(doc, "btn btn-ghost ac-card-btn", s.redispatch, () => act("redispatch")));
        if (task.roomId) {
          actions.appendChild(
            btn(doc, "btn btn-ghost ac-card-btn", s.jumpRoom, () => {
              if (typeof onSelectRoom === "function") onSelectRoom(task.roomId);
              close();
            })
          );
        }
        group.appendChild(card);
      }
      body.appendChild(group);
    }

    if (!alerts.length && !approvals.length && !inbox.length) {
      if (!body.querySelector?.(".ac-empty")) {
        body.appendChild(el("div", doc, "ac-empty", query ? s.emptySearch : s.emptyPending));
      }
    }
  }

  function renderAutomation(doc, body) {
    const s = strings();
    const autos = asArray(state.snapshot.automations).filter((a) => a && typeof a === "object");
    const query = state.query.toLowerCase();
    const filtered = query ? autos.filter((a) => itemMatchesQuery(a, query)) : autos;

    if (!state.loaded && !state.loading) {
      refresh().catch(() => {});
    }

    const createBar = el("div", doc, "ac-toolbar");
    createBar.appendChild(
      btn(doc, "btn btn-primary ac-new-auto", state.createOpen ? s.cancel : s.newAuto, () => {
        state.createOpen = !state.createOpen;
        renderAll();
      })
    );
    body.appendChild(createBar);

    if (state.createOpen) {
      const form = el("form", doc, "ac-auto-form");
      const nameInput = el("input", doc, "input");
      nameInput.type = "text";
      nameInput.placeholder = s.autoName;
      nameInput.value = state.createDraft.name;
      nameInput.addEventListener("input", (e) => {
        state.createDraft.name = String(e?.target?.value ?? "");
      });
      const intInput = el("input", doc, "input");
      intInput.type = "number";
      intInput.min = "1";
      intInput.placeholder = s.autoInterval;
      intInput.value = state.createDraft.intervalMinutes;
      intInput.addEventListener("input", (e) => {
        state.createDraft.intervalMinutes = String(e?.target?.value ?? "");
      });
      const promptInput = el("textarea", doc, "input ac-form-textarea");
      promptInput.placeholder = s.autoPrompt;
      promptInput.value = state.createDraft.prompt;
      promptInput.addEventListener("input", (e) => {
        state.createDraft.prompt = String(e?.target?.value ?? "");
      });
      form.appendChild(nameInput);
      form.appendChild(intInput);
      form.appendChild(promptInput);
      const actions = el("div", doc, "ac-card-actions");
      actions.appendChild(
        btn(doc, "btn btn-primary ac-create-submit", s.create, async (e) => {
          e?.preventDefault?.();
          const payload = {
            name: state.createDraft.name.trim(),
            intervalMinutes: Number(state.createDraft.intervalMinutes) || 30,
            prompt: state.createDraft.prompt.trim()
          };
          if (!payload.name) {
            toast(s.autoCreateFailed, "warn");
            return;
          }
          try {
            await call("/api/automations", { method: "POST", body: payload });
            toast(s.autoCreateOk, "ok");
            state.createDraft = { name: "", intervalMinutes: "", prompt: "" };
            state.createOpen = false;
            await refresh();
          } catch (error) {
            toast(`${s.autoCreateFailed}: ${error?.message || error}`, "error");
          }
        })
      );
      actions.appendChild(
        btn(doc, "btn btn-ghost", s.cancel, () => {
          state.createOpen = false;
          renderAll();
        })
      );
      form.appendChild(actions);
      body.appendChild(form);
    }

    if (!filtered.length) {
      body.appendChild(el("div", doc, "ac-empty", query ? s.emptySearch : s.emptyAutomation));
      return;
    }

    const builtin = filtered.filter((a) => a.builtin || a.custom === false);
    const custom = filtered.filter((a) => !(a.builtin || a.custom === false));

    const renderRow = (auto) => {
      const row = el("div", doc, "ac-auto-row");
      const head = el("div", doc, "ac-card-head");
      head.appendChild(el("strong", doc, null, auto.name || auto.title || auto.id || "automation"));
      head.appendChild(
        el("span", doc, "ac-chip ac-auto-schedule", formatAutomationSchedule(auto, getLangSafe()))
      );
      row.appendChild(head);

      const meta = el("div", doc, "ac-card-meta");
      meta.appendChild(el("span", doc, "ac-auto-status", auto.enabled === false ? s.paused : s.enabled));
      if (auto.lastRunAt) meta.appendChild(el("span", doc, null, `↻ ${auto.lastRunAt}`));
      row.appendChild(meta);

      const actions = el("div", doc, "ac-card-actions");
      const switchLabel = auto.enabled === false ? s.paused : s.enabled;
      actions.appendChild(
        btn(doc, `btn btn-ghost ac-auto-toggle${auto.enabled === false ? "" : " is-on"}`, switchLabel, async () => {
          try {
            await call(`/api/automations/${encodeURIComponent(auto.id)}`, {
              method: "PATCH",
              body: { enabled: auto.enabled === false }
            });
            await refresh();
          } catch (error) {
            toast(`${s.autoPatchFailed}: ${error?.message || error}`, "error");
          }
        }, { enabled: auto.enabled === false ? "false" : "true" })
      );
      actions.appendChild(
        btn(doc, "btn btn-ghost ac-auto-run", s.runNow, async () => {
          state.running = auto.id;
          try {
            await call(`/api/automations/${encodeURIComponent(auto.id)}/run`, { method: "POST" });
            toast(s.runOk, "ok");
          } catch (error) {
            toast(`${s.autoRunFailed}: ${error?.message || error}`, "error");
          } finally {
            state.running = null;
            await refresh();
          }
        }, { id: auto.id })
      );
      if (!(auto.builtin || auto.custom === false)) {
        actions.appendChild(
          btn(doc, "btn btn-ghost ac-auto-delete", s.autoDelete, async () => {
            if (state.confirmDelete !== auto.id) {
              state.confirmDelete = auto.id;
              await confirmAndDelete(auto.id);
            }
          }, { id: auto.id })
        );
      }
      row.appendChild(actions);
      return row;
    };

    if (builtin.length) {
      const group = el("div", doc, "ac-group");
      group.appendChild(el("div", doc, "ac-group-title", s.builtinTitle));
      builtin.forEach((auto) => group.appendChild(renderRow(auto)));
      body.appendChild(group);
    }
    if (custom.length) {
      const group = el("div", doc, "ac-group");
      group.appendChild(el("div", doc, "ac-group-title", s.customTitle));
      custom.forEach((auto) => group.appendChild(renderRow(auto)));
      body.appendChild(group);
    }
  }

  async function confirmAndDelete(id) {
    const s = strings();
    const doDelete = async () => {
      state.confirmDelete = null;
      try {
        await call(`/api/automations/${encodeURIComponent(id)}`, { method: "DELETE" });
        toast(s.autoDeleted, "ok");
        await refresh();
      } catch (error) {
        toast(`${s.autoDeleteFailed}: ${error?.message || error}`, "error");
      }
    };
    if (typeof openModal === "function" && typeof closeModal === "function") {
      openModal({
        title: s.autoDeleteConfirm,
        bodyHtml: "<p></p>",
        actions: [
          { label: s.cancel, className: "btn btn-ghost", onClick: () => closeModal() },
          { label: s.autoDelete, className: "btn btn-danger", onClick: async () => { try { await doDelete(); } finally { closeModal(); } } }
        ]
      });
      return;
    }
    // 无宿主模态框（含 Node 环境）时直接执行
    await doDelete();
  }

  function renderHistory(doc, body) {
    const s = strings();
    const items = filterApprovalItems(asArray(state.snapshot.history ?? state.snapshot.automations ?? []), {
      tab: "history",
      query: state.query
    });
    const allHistory = filterApprovalItems(
      [...asArray(state.snapshot.approvals), ...asArray(state.snapshot.history), ...asArray(state.snapshot.inbox)],
      { tab: "history", query: state.query }
    );
    const rows = allHistory.length ? allHistory : items;
    if (!rows.length) {
      body.appendChild(el("div", doc, "ac-empty", state.query ? s.emptySearch : s.emptyHistory));
      return;
    }
    for (const item of rows) {
      const { card, head, meta, actions } = cardShell(doc);
      head.appendChild(el("strong", doc, null, item.title || item.name || item.id || "item"));
      head.appendChild(el("span", doc, "ac-chip", statusLabel(item.status, s)));
      meta.appendChild(el("span", doc, null, item.summary || item.description || ""));
      const roomId = item.roomId || item.room;
      if (roomId) {
        actions.appendChild(
          btn(doc, "btn btn-ghost ac-card-btn", s.jumpRoom, () => {
            if (typeof onSelectRoom === "function") onSelectRoom(roomId);
            close();
          })
        );
      }
      body.appendChild(card);
    }
  }

  async function refresh() {
    if (typeof api !== "function") return state.snapshot;
    state.loading = true;
    try {
      const snap = await call("/api/approvals/snapshot");
      if (!snap || typeof snap !== "object") return state.snapshot;
      applySnapshot(snap);
      await loadAutomations();
      state.loaded = true;
      return state.snapshot;
    } catch (error) {
      state.loaded = true;
      if (state.open) toast(`${strings().loadFailed}: ${error?.message || error}`, "error");
      return state.snapshot;
    } finally {
      state.loading = false;
    }
  }

  async function loadAutomations() {
    try {
      const res = await call("/api/automations");
      const list = Array.isArray(res) ? res : res?.automations;
      if (Array.isArray(list)) {
        state.snapshot = { ...state.snapshot, automations: list };
      }
    } catch {
      /* 自动化接口缺失时保留现有列表 */
    }
  }

  function applySnapshot(snapshot) {
    const snap = snapshot && typeof snapshot === "object" ? snapshot : {};
    state.snapshot = {
      approvals: asArray(snap.approvals ?? snap.pendingApprovals),
      inbox: asArray(snap.inbox ?? snap.inboxItems ?? snap.desktopInbox),
      alerts: asAlertArray(snap.alerts ?? snap.systemAlerts ?? snap.alarmItems),
      history: asArray(snap.history ?? snap.resolvedApprovals),
      automations: asArray(snap.automations)
    };
    if (state.open) renderAll();
    return state.snapshot;
  }

  function open() {
    state.open = true;
    state.createOpen = false;
    state.tab = state.tab || "pending";
    if (typeof document !== "undefined") {
      ensureMount(document);
      renderAll();
    }
    refresh().catch(() => {});
  }

  function close() {
    state.open = false;
    unmount();
    if (typeof closeModal === "function") {
      try {
        closeModal();
      } catch {
        /* ignore */
      }
    }
  }

  function getPendingCount() {
    return computeAttentionCount(state.snapshot);
  }

  function isOpen() {
    return state.open;
  }

  return { open, close, refresh, applySnapshot, getPendingCount, isOpen };
}

export default {
  computeAttentionCount,
  filterApprovalItems,
  formatAutomationSchedule,
  createApprovalCenterPanel
};
