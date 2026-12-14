/*
 * Happy Desktop 简体中文补丁（渲染层运行时注入）
 * ---------------------------------------------------------------------
 * 设计原则
 *  1. 非侵入：不改动上游任何 JS/CSS 产物，只在渲染页尾部追加本脚本；
 *  2. 只认词表：文本节点/属性必须与词表精确命中（或命中少量数字短语规则）
 *     才翻译，超过 60 字符的正文、代码、输入框一律原样保留；
 *  3. 动态跟随：MutationObserver 监听 React 局部重渲染，新出现的按钮、
 *     菜单、toast 会被增量翻译，已翻译内容不会重复处理；
 *  4. 可关闭：window.__happyZhCn.disable() / enable()。
 *
 * 维护：只需改 DICT（英文原文 -> 简体中文），无需重新构建上游包。
 */
(function () {
  "use strict";

  if (window.__happyZhCn && window.__happyZhCn.version) return;

  /* ------------------------------------------------------------------ *
   * 1. 词表（英文界面原文 -> 简体中文）
   * ------------------------------------------------------------------ */
  var DICT = {
    /* 通用 / 导航 */
    "General": "通用",
    "Appearance": "外观",
    "Theme": "主题",
    "System": "跟随系统",
    "Dark": "深色",
    "Light": "浅色",
    "Midnight": "午夜黑",
    "Custom": "自定义",
    "Mobile access": "移动端访问",
    "Voice": "语音",
    "Browser": "浏览器",
    "SERVER": "服务端",
    "System monitor": "系统监控",
    "AGENTS": "智能体",
    "Instructions": "系统指令",
    "Inference": "推理配置",
    "Secrets": "密钥管理",
    "ADVANCED": "高级",
    "File tiers": "文件分层",
    "Dev tools": "开发者工具",
    "Theme switch in status bar": "状态栏显示主题切换",
    "Scrollbars": "滚动条",
    "Always visible": "始终显示",
    "Shimmer active titles": "活跃标题微光效果",
    "Animated avatars": "动态头像",
    "Group tool calls": "合并工具调用",
    "Hide projects": "隐藏项目",
    "Keep awake": "防休眠",
    "Keep computer awake": "保持电脑唤醒",
    "Keep-awake switch in status bar": "状态栏显示防休眠开关",
    "While an agent is working": "当 Agent 正在工作时",
    "New thread": "新建对话",
    "Activity": "活动动态",
    "Artifacts": "产物文件",
    "BOTS": "机器人",
    "RECENT": "最近对话",
    "Message Happy...": "给 Happy 发消息…",
    "Appearance, behavior and new-session defaults": "外观、行为与新会话默认项",
    "Language": "语言",
    "Settings": "设置",
    "Preferences": "偏好设置",
    "Advanced": "高级",
    "About": "关于",
    "Version": "版本",
    "Account": "账户",
    "Profile": "个人资料",
    "Sign in": "登录",
    "Sign out": "退出登录",
    "Sign up": "注册",
    "Sign In": "登录",
    "Sign Out": "退出登录",
    "Log in": "登录",
    "Log out": "退出登录",
    "Email": "邮箱",
    "Password": "密码",
    "Username": "用户名",
    "Avatar": "头像",
    "Notifications": "通知",
    "Usage": "用量",
    "Billing": "账单",
    "Plan": "套餐",
    "Plans": "套餐",
    "Upgrade": "升级",
    "Manage": "管理",
    "Members": "成员",
    "Invite": "邀请",
    "Security": "安全",
    "Privacy": "隐私",
    "Data": "数据",
    "Storage": "存储",
    "Cache": "缓存",
    "Logs": "日志",
    "Debug": "调试",
    "Developer": "开发者",
    "Experimental": "实验性功能",
    "Update": "更新",
    "Updates": "更新",
    "Check for updates": "检查更新",
    "Checking for updates": "正在检查更新",
    "Update available": "有可用更新",
    "You're up to date": "已是最新版本",
    "Download": "下载",
    "Install": "安装",
    "Uninstall": "卸载",
    "Reload": "重新加载",
    "Restart": "重启",
    "Quit": "退出",
    "Close": "关闭",
    "Save": "保存",
    "Saving": "正在保存",
    "Saved": "已保存",
    "Delete": "删除",
    "Remove": "移除",
    "Edit": "编辑",
    "Rename": "重命名",
    "Duplicate": "创建副本",
    "Copy": "复制",
    "Copied": "已复制",
    "Copy code": "复制代码",
    "Cut": "剪切",
    "Paste": "粘贴",
    "Undo": "撤销",
    "Redo": "重做",
    "Select all": "全选",
    "Search": "搜索",
    "Search…": "搜索…",
    "Search...": "搜索…",
    "Filter": "筛选",
    "Filters": "筛选",
    "Sort": "排序",
    "Sort by": "排序方式",
    "Refresh": "刷新",
    "Retry": "重试",
    "Try again": "重试",
    "Cancel": "取消",
    "Confirm": "确认",
    "OK": "确定",
    "Done": "完成",
    "Continue": "继续",
    "Back": "返回",
    "Next": "下一步",
    "Previous": "上一步",
    "Finish": "完成",
    "Skip": "跳过",
    "Enable": "启用",
    "Disable": "禁用",
    "Enabled": "已启用",
    "Disabled": "已禁用",
    "On": "开",
    "Off": "关",
    "Auto": "自动",
    "Automatic": "自动",
    "Manual": "手动",
    "Default": "默认",
    "Custom": "自定义",
    "Reset": "重置",
    "Reset to default": "恢复默认",
    "Apply": "应用",
    "Add": "添加",
    "Create": "创建",
    "New": "新建",
    "Open": "打开",
    "Open folder": "打开文件夹",
    "Open in editor": "在编辑器中打开",
    "Close all": "全部关闭",
    "Loading": "加载中",
    "Loading…": "加载中…",
    "Loading...": "加载中…",
    "Please wait": "请稍候",
    "Error": "错误",
    "Warning": "警告",
    "Success": "成功",
    "Failed": "失败",
    "Something went wrong": "出错了",
    "Not found": "未找到",
    "No results": "没有结果",
    "No results found": "未找到结果",
    "Empty": "空",
    "Untitled": "未命名",
    "All": "全部",
    "None": "无",
    "Unknown": "未知",
    "Hide": "隐藏",
    "Show": "显示",
    "Yes": "是",
    "No": "否",

    /* 会话 / 对话 */
    "Chat": "对话",
    "Chats": "对话",
    "New Chat": "新建对话",
    "New chat": "新建对话",
    "New Session": "新建会话",
    "New session": "新建会话",
    "Session": "会话",
    "Sessions": "会话",
    "Conversation": "对话",
    "Conversations": "对话",
    "Message": "消息",
    "Messages": "消息",
    "History": "历史记录",
    "Recent": "最近",
    "Recents": "最近",
    "Favorites": "收藏",
    "Archive": "归档",
    "Archived": "已归档",
    "Pin": "置顶",
    "Unpin": "取消置顶",
    "Star": "星标",
    "Unstar": "取消星标",
    "Search chats": "搜索对话",
    "Search messages": "搜索消息",
    "No chats yet": "还没有对话",
    "Start a new chat": "开始新对话",
    "See all": "查看全部",
    "Show more": "展开更多",
    "Show less": "收起",
    "Expand": "展开",
    "Collapse": "收起",
    "Details": "详情",
    "Info": "信息",
    "More": "更多",
    "Less": "收起",
    "Status": "状态",

    /* 工作区 / 文件 */
    "Workspace": "工作区",
    "Workspaces": "工作区",
    "Project": "项目",
    "Projects": "项目",
    "File": "文件",
    "Files": "文件",
    "Folder": "文件夹",
    "Folders": "文件夹",
    "Path": "路径",
    "Directory": "目录",
    "Working directory": "工作目录",
    "Terminal": "终端",
    "Shell": "命令行",
    "Command": "命令",
    "Commands": "命令",
    "Run": "运行",
    "Running": "运行中",
    "Stop": "停止",
    "Stopped": "已停止",
    "Start": "启动",
    "Started": "已启动",
    "Pause": "暂停",
    "Resume": "继续",
    "Connect": "连接",
    "Disconnect": "断开连接",
    "Connected": "已连接",
    "Disconnected": "已断开",
    "Online": "在线",
    "Offline": "离线",
    "Idle": "空闲",
    "Busy": "忙碌",
    "Ready": "就绪",
    "Full screen": "全屏",
    "Exit full screen": "退出全屏",
    "Zoom in": "放大",
    "Zoom out": "缩小",
    "Reset zoom": "重置缩放",

    /* 模型 / 权限 / 工具 */
    "Provider": "服务商",
    "Providers": "服务商",
    "Model": "模型",
    "Models": "模型",
    "Default model": "默认模型",
    "Select model": "选择模型",
    "Effort": "思考强度",
    "Reasoning": "推理",
    "Reasoning effort": "推理强度",
    "Thinking": "思考中",
    "Permission": "权限",
    "Permissions": "权限",
    "Permission mode": "权限模式",
    "Approval": "审批",
    "Approve": "批准",
    "Approved": "已批准",
    "Reject": "拒绝",
    "Rejected": "已拒绝",
    "Allow": "允许",
    "Allow once": "允许一次",
    "Allow always": "始终允许",
    "Deny": "拒绝",
    "Ask": "询问",
    "Always ask": "始终询问",
    "Never ask": "从不询问",
    "Auto approve": "自动批准",
    "MCP Server": "MCP 服务器",
    "MCP Servers": "MCP 服务器",
    "Server": "服务器",
    "Servers": "服务器",
    "Tools": "工具",
    "Tool calls": "工具调用",
    "Plugins": "插件",
    "Extensions": "扩展",
    "Integrations": "集成",
    "API Key": "API 密钥",
    "API Keys": "API 密钥",
    "Temperature": "温度",
    "Max tokens": "最大 Token 数",
    "Context": "上下文",
    "System prompt": "系统提示词",
    "Prompt": "提示词",
    "Streaming": "流式输出",

    /* 输入区 */
    "Send": "发送",
    "Send message": "发送消息",
    "Stop generating": "停止生成",
    "Regenerate": "重新生成",
    "Retry with…": "重试方式…",
    "Edit message": "编辑消息",
    "Delete message": "删除消息",
    "Attach file": "添加文件",
    "Attach image": "添加图片",
    "Voice input": "语音输入",
    "Type a message…": "输入消息…",
    "Type a message...": "输入消息…",
    "Ask anything…": "问点什么…",
    "Ask anything...": "问点什么…",
    "Add context": "添加上下文",
    "New line": "换行",
    "Enter to send": "Enter 发送",
    "Shift+Enter for new line": "Shift+Enter 换行",
    "Queued": "已排队",
    "Queue": "队列",
    "Queued messages": "排队中的消息",

    /* Git */
    "Git": "Git",
    "Branch": "分支",
    "Branches": "分支",
    "Commit": "提交",
    "Commits": "提交",
    "Push": "推送",
    "Pull": "拉取",
    "Merge": "合并",
    "Stage": "暂存",
    "Unstage": "取消暂存",
    "Changes": "更改",
    "Staged": "已暂存",
    "Unstaged": "未暂存",
    "Diff": "差异",
    "Diff view": "差异视图",
    "Files changed": "更改的文件",
    "No changes": "没有更改",
    "Conflict": "冲突",
    "Conflicts": "冲突",
    "Checkout": "检出",
    "Rebase": "变基",
    "Stash": "贮藏",
    "Clone": "克隆",
    "Repository": "仓库",
    "Repositories": "仓库",
    "Remote": "远程",
    "Pull requests": "拉取请求",
    "Issues": "议题",
    "Draft": "草稿",
    "Drafts": "草稿",
    "Review": "审查",
    "Reviews": "审查",
    "Request changes": "请求修改",
    "Comment": "评论",
    "Comments": "评论",
    "Line": "行",
    "Lines": "行",
    "Wrap": "自动换行",
    "Word wrap": "自动换行",
    "Line numbers": "行号",

    /* 用量 / 配额 / 订阅 */
    "Tokens": "Token",
    "Token usage": "Token 用量",
    "Cost": "费用",
    "Spending": "支出",
    "Budget": "预算",
    "Remaining": "剩余",
    "Used": "已用",
    "Total": "总计",
    "Today": "今天",
    "Yesterday": "昨天",
    "This week": "本周",
    "Last 7 days": "最近 7 天",
    "Older": "更早",
    "Rate limit": "速率限制",
    "Rate limited": "已限流",
    "Quota": "额度",
    "Quota exceeded": "额度已用尽",
    "Reset in": "距离重置",
    "Free": "免费",
    "Pro": "专业版",
    "Team": "团队版",
    "Enterprise": "企业版",
    "Invoice": "发票",
    "Invoices": "发票",
    "Payment": "支付",
    "Payment method": "支付方式",
    "Cancel subscription": "取消订阅",

    /* 任务 / 活动 */
    "Task": "任务",
    "Tasks": "任务",
    "Todo": "待办",
    "Todos": "待办",
    "Activity": "活动",
    "Timeline": "时间线",
    "Output": "输出",
    "Result": "结果",
    "Results": "结果",
    "Plan mode": "计划模式",
    "Build": "构建",
    "Build mode": "构建模式",
    "Review mode": "审查模式",
    "Subagent": "子代理",
    "Subagents": "子代理",
    "Agent": "智能体",
    "Agents": "智能体",
    "Machine": "设备",
    "Machines": "设备",
    "Device": "设备",
    "Devices": "设备",
    "Pair device": "配对新设备",
    "Scan QR code": "扫描二维码",
    "QR code": "二维码",
    "Link": "链接",
    "Unlink": "取消关联",
    "Sync": "同步",
    "Synced": "已同步",
    "Syncing": "正在同步",
    "Backup": "备份",
    "Restore": "恢复",
    "Export": "导出",
    "Import": "导入",
    "Share": "分享",
    "Shared": "已分享",

    /* 外观 / 系统 */
    "Dark": "深色",
    "Light": "浅色",
    "System": "跟随系统",
    "Font size": "字号",
    "Font": "字体",
    "Text size": "文字大小",
    "Compact": "紧凑",
    "Comfortable": "舒适",
    "Spacious": "宽松",
    "Sidebar": "侧边栏",
    "Panel": "面板",
    "Layout": "布局",
    "View": "视图",
    "Menu": "菜单",
    "Shortcuts": "快捷键",
    "Keyboard shortcuts": "键盘快捷键",
    "Accessibility": "无障碍",

    /* 账户安全 / 网络 */
    "Two-factor authentication": "双重验证",
    "Change password": "修改密码",
    "Delete account": "删除账户",
    "Sign out of all devices": "退出所有设备",
    "Session expired": "会话已过期",
    "Unauthorized": "未授权",
    "Forbidden": "禁止访问",
    "Permission denied": "权限不足",
    "Network error": "网络错误",
    "Connection error": "连接错误",
    "Timeout": "超时",
    "Timed out": "已超时",
    "Reconnect": "重新连接",
    "Reconnecting": "正在重连",
    "Bridge": "桥接",
    "Offline mode": "离线模式"
  };

  /* ------------------------------------------------------------------ *
   * 2. 数字短语（仅整段精确匹配时生效，避免误伤正文）
   * ------------------------------------------------------------------ */
  var PATTERNS = [
    [/^(\d[\d,]*)\s+messages?$/i, "$1 条消息"],
    [/^(\d[\d,]*)\s+files?$/i, "$1 个文件"],
    [/^(\d[\d,]*)\s+changes?$/i, "$1 处更改"],
    [/^(\d[\d,]*)\s+(?:results?|matches?)$/i, "$1 个结果"],
    [/^(\d[\d,]*)\s+tokens?$/i, "$1 Token"],
    [/^(\d[\d,]*)\s+sessions?$/i, "$1 个会话"],
    [/^(\d[\d,]*)\s+tasks?$/i, "$1 个任务"],
    [/^(\d[\d,]*)\s+days?\s+ago$/i, "$1 天前"],
    [/^(\d[\d,]*)\s+hours?\s+ago$/i, "$1 小时前"],
    [/^(\d[\d,]*)\s+minutes?\s+ago$/i, "$1 分钟前"],
    [/^just now$/i, "刚刚"]
  ];

  /* 大小写不敏感索引：仅在短标签且无句读时兜底（如 title-case 变体）。 */
  var LOWER = Object.create(null);
  Object.keys(DICT).forEach(function (key) {
    var value = DICT[key];
    if (key.length <= 40 && !/[.!?。！？:;]/.test(key)) {
      var low = key.toLowerCase();
      if (!(low in LOWER)) LOWER[low] = value;
    }
  });

  /* ------------------------------------------------------------------ *
   * 3. 跳过规则
   * ------------------------------------------------------------------ */
  var SKIP_SELECTOR = [
    "code",
    "pre",
    "script",
    "style",
    "textarea",
    ".xterm",
    ".xterm-helper-textarea",
    ".monaco-editor",
    ".cm-editor",
    "[contenteditable]",
    '[contenteditable="true"]',
    '[contenteditable="plaintext-only"]',
    "[translate=no]",
    '[data-happy-zh-skip]',
    'input[type="text"]',
    'input[type="search"]',
    'input[type="email"]',
    'input[type="password"]',
    'input[type="number"]',
    'input[type="url"]'
  ].join(",");

  var ATTRS = ["aria-label", "placeholder", "title"];
  var MAX_PROSE = 60; // 未命中词表的正文，超过该长度一律不碰
  var MAX_TEXT = 300; // 整段超长文本直接放弃（防御性上限）

  /* ------------------------------------------------------------------ *
   * 4. 翻译核心
   * ------------------------------------------------------------------ */
  function lookup(core) {
    if (!core) return null;
    if (Object.prototype.hasOwnProperty.call(DICT, core)) return DICT[core];
    if (core.length > MAX_PROSE) return null;

    for (var i = 0; i < PATTERNS.length; i += 1) {
      if (PATTERNS[i][0].test(core)) return core.replace(PATTERNS[i][0], PATTERNS[i][1]);
    }

    if (core.length <= 40 && !/[.!?。！？:;]/.test(core)) {
      var low = core.toLowerCase();
      if (low !== core && Object.prototype.hasOwnProperty.call(LOWER, low)) {
        return LOWER[low];
      }
    }
    return null;
  }

  function preserveWhitespace(raw, translated) {
    var lead = /^\s*/.exec(raw)[0];
    var trail = /\s*$/.exec(raw)[0];
    return lead + translated + trail;
  }

  function translateText(node) {
    var raw = node.nodeValue;
    if (!raw) return;
    var core = raw.trim();
    if (!core || core.length > MAX_TEXT) return;
    var translated = lookup(core);
    if (!translated || translated === core) return;
    node.nodeValue = preserveWhitespace(raw, translated);
  }

  function isSkipped(el) {
    if (el.closest) return Boolean(el.closest(SKIP_SELECTOR));
    return false;
  }

  function translateAttributes(el) {
    for (var i = 0; i < ATTRS.length; i += 1) {
      var name = ATTRS[i];
      var value = el.getAttribute && el.getAttribute(name);
      if (!value || value.length > 160) continue;
      var core = value.trim();
      var translated = lookup(core);
      if (translated && translated !== core) {
        el.setAttribute(name, preserveWhitespace(value, translated));
      }
    }
  }

  function walk(root) {
    if (!root) return;
    if (root.nodeType === 3) {
      translateText(root);
      return;
    }
    if (root.nodeType !== 1) return;
    if (isSkipped(root)) return;

    translateAttributes(root);

    var tag = root.tagName;
    if (tag === "TEXTAREA" || tag === "INPUT") return;

    var children = root.childNodes;
    for (var i = 0; i < children.length; i += 1) {
      var child = children[i];
      if (child.nodeType === 3) translateText(child);
      else if (child.nodeType === 1 && !isSkipped(child)) walk(child);
    }
  }

  /* ------------------------------------------------------------------ *
   * 5. 调度 / 观察
   * ------------------------------------------------------------------ */
  var enabled = true;
  var observer = null;
  var timer = null;
  var queue = new Set();

  function flush() {
    timer = null;
    if (!enabled) return;
    var batch = Array.prototype.slice.call(queue);
    queue.clear();
    if (!batch.length) return;

    // 处理期间断开观察，避免写入自身触发死循环。
    if (observer) observer.disconnect();
    try {
      for (var i = 0; i < batch.length; i += 1) {
        var node = batch[i];
        if (!node) continue;
        if (node.nodeType === 3) {
          if (node.isConnected) translateText(node);
        } else if (node.nodeType === 1 && node.isConnected) {
          walk(node);
        }
      }
    } finally {
      if (enabled && observer) observe();
    }
  }

  function schedule() {
    if (!enabled || timer) return;
    timer = window.setTimeout(flush, 40);
  }

  function observe() {
    if (!document.documentElement) return;
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ATTRS
    });
  }

  function onMutations(records) {
    for (var i = 0; i < records.length; i += 1) {
      var record = records[i];
      if (record.type === "characterData") {
        queue.add(record.target);
      } else if (record.type === "attributes") {
        queue.add(record.target);
      } else {
        for (var j = 0; j < record.addedNodes.length; j += 1) {
          var added = record.addedNodes[j];
          if (added.nodeType === 3) queue.add(added);
          else if (added.nodeType === 1 && !isSkipped(added)) queue.add(added);
        }
      }
    }
    schedule();
  }

  function rescan() {
    if (!enabled) return;
    if (observer) observer.disconnect();
    try {
      walk(document.body || document.documentElement);
    } finally {
      if (enabled && observer) observe();
    }
  }

  function enable() {
    if (enabled) return;
    enabled = true;
    if (!observer) observer = new MutationObserver(onMutations);
    observe();
    rescan();
  }

  function disable() {
    enabled = false;
    queue.clear();
    if (timer) {
      window.clearTimeout(timer);
      timer = null;
    }
    if (observer) observer.disconnect();
  }

  /* ------------------------------------------------------------------ *
   * 5.5 AgentHub Mesh 主题联动（跟随主控制台浅色 / 深色）
   * ------------------------------------------------------------------ */
  function applyAgentHubTheme(theme) {
    var dark = theme === "dark";
    try {
      var targets = [document.documentElement, document.body];
      var scopes = document.querySelectorAll(".happy-theme-scope");
      for (var i = 0; i < scopes.length; i += 1) targets.push(scopes[i]);
      for (var j = 0; j < targets.length; j += 1) {
        var el = targets[j];
        if (!el || !el.classList) continue;
        el.classList.remove("happy-theme-light", "happy-theme-dark", "happy-theme-midnight", "dark", "light");
        el.classList.add(dark ? "happy-theme-dark" : "happy-theme-light");
        el.setAttribute("data-agenthub-theme", dark ? "dark" : "light");
      }
      if (document.documentElement) {
        document.documentElement.style.colorScheme = dark ? "dark" : "light";
      }
    } catch (e) {}
  }

  function startAgentHubThemeSync() {
    var lastTheme = null;
    var apply = function (t) {
      if (t !== "dark" && t !== "light") return;
      if (lastTheme === t) return;
      lastTheme = t;
      applyAgentHubTheme(t);
    };
    try {
      fetch("http://127.0.0.1:47880/api/theme")
        .then(function (r) { return r.json(); })
        .then(function (d) { if (d && d.theme) apply(d.theme); })
        .catch(function () {});
    } catch (e) {}
    try {
      if (typeof EventSource !== "undefined") {
        var es = new EventSource("http://127.0.0.1:47880/api/events");
        es.addEventListener("theme", function (ev) {
          try {
            var data = JSON.parse(ev.data);
            if (data && data.theme) apply(data.theme);
          } catch (e) {}
        });
        es.addEventListener("agent_state", function (ev) {
          try {
            var data = JSON.parse(ev.data);
            if (data && data.theme) apply(data.theme);
          } catch (e) {}
        });
      }
    } catch (e) {}
  }

  /* ------------------------------------------------------------------ *
   * 6. 启动
   * ------------------------------------------------------------------ */
  function boot() {
    observer = new MutationObserver(onMutations);
    observe();
    rescan();
    startAgentHubThemeSync();
    window.__happyZhCn = {
      version: "0.1.0",
      dict: DICT,
      enable: enable,
      disable: disable,
      rescan: rescan
    };
    if (window.console && console.debug) {
      console.debug("[Happy zh-CN] 简体中文补丁已启用，词条 " + Object.keys(DICT).length);
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot, { once: true });
  } else {
    boot();
  }
})();
