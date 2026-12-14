# Happy Desktop 简体中文补丁（v0.1）

给 **Happy Desktop** 的渲染层加一份**运行时简体中文词表**。补丁不改上游任何
`assets/index-<hash>.js`，只在 `dist/renderer/index.html` 里追加一行外部脚本引用，
因此 Happy 升级、打包哈希变化后**无需重新适配**，重跑一次即可。

## 适用环境

| 项目 | 说明 |
| :--- | :--- |
| 系统 | Windows 10 / 11 |
| 应用 | Happy Desktop（`happy-desktop`，2026.12.x 实测通过） |
| 依赖 | Python 3.9+、Node.js 18+ |

## 快速开始

```powershell
# 1. 先干跑，确认注入点与校验都通过（不写盘）
python .\patch-happy-zh-cn.py --dry-run

# 2. 正式打补丁（首次会生成 app.asar.orig.bak）
python .\patch-happy-zh-cn.py

# 3. 完全退出并重启 Happy Desktop 即生效
```

常用参数：

```powershell
python .\patch-happy-zh-cn.py --status      # 查看是否已注入、备份是否存在
python .\patch-happy-zh-cn.py --restore     # 还原官方原版
python .\patch-happy-zh-cn.py --asar "D:\Apps\happy-desktop\resources\app.asar"
```

默认路径：`%LOCALAPPDATA%\Programs\happy-desktop\resources\app.asar`。

## 脚本做了什么

1. 解析 ASAR 头，定位 `dist/renderer/index.html`；
2. 把 [`happy-zh-cn.js`](./happy-zh-cn.js) 写入 `dist/renderer/happy-zh-cn.js`；
3. 在 `</head>` 前注入：

   ```html
   <script defer src="./happy-zh-cn.js"></script>
   ```

4. 按 Chromium Pickle 规范重建 ASAR 头，重算每个文件的 SHA256 block integrity；
5. 回读校验：布局连续、注入点唯一、脚本内容逐字节一致、`integrity.hash` 匹配、
   `node --check` 语法通过；
6. 首次写入前保存 `app.asar.orig.bak`，写入采用临时文件 + 原子替换。

## 翻译策略（为什么不会弄坏聊天内容）

`happy-zh-cn.js` 是一个 `MutationObserver` + 精确词表：

- **只翻精确命中的界面文案**（约 400 条：新建会话、设置、服务商、模型、思考强度、
  权限、MCP 服务器、批准/拒绝、发送、复制、差异、文件、终端、搜索、历史、账户、
  登录/登出、外观、主题、通用、用量、账单、通知、重新加载、重启等）；
- 只处理 **文本节点** 与 `aria-label` / `placeholder` / `title` 三个属性；
- 严格跳过：`CODE`、`PRE`、`SCRIPT`、`STYLE`、`TEXTAREA`、`INPUT[type=text]`、
  `[contenteditable]`、`.xterm`、`.monaco-editor`、`.cm-editor`、`[translate=no]`；
- **超过 60 字符且不在词表里的正文一律不碰**（用户/助手的长消息、代码块天然免疫）；
- 数字短语仅整段匹配（`3 messages` → `3 条消息`、`2 days ago` → `2 天前`）；
- 已翻译成中文的文本不会再次命中词表，观察器自身写入时也会暂停，**不会死循环**；
- 新增按钮/菜单/toast 由观察器增量翻译，React 重渲染不会掉回英文。

运行时也可手动控制：

```js
window.__happyZhCn.disable(); // 临时关闭
window.__happyZhCn.enable();  // 重新开启
window.__happyZhCn.rescan();  // 手动全量重扫
```

## 维护词表

1. 编辑 `happy-zh-cn.js` 顶部的 `DICT`（英文原文 → 简体中文）；
2. `node --check .\happy-zh-cn.js`；
3. 重新执行 `python .\patch-happy-zh-cn.py`（会更新 ASAR 内的脚本，**不会**覆盖原版备份）；
4. 重启 Happy Desktop。

> 词表只放**界面短标签**。不要把整句说明、聊天示例或代码片段加进去。

## 回退与排错

| 现象 | 处理 |
| :--- | :--- |
| 提示「开启了 Electron ASAR 完整性校验」 | 新版官方预编译 `Happy.exe` 内置了 `EnableEmbeddedAsarIntegrityValidation` 校验，修改 `app.asar` 会拒绝启动；脚本已自动安全跳过，建议使用开源版源码构建（关闭 fuse）或通过「插件与部署库 → Happy 快捷配置」中文面板管理配置 |
| 提示「未找到 Happy Desktop 的 app.asar」 | 确认安装路径，或用 `--asar` 指定 |
| 启动后无变化 | 确认完全退出应用（含托盘）再启动；`--status` 复查注入状态 |
| 界面异常 | `python .\patch-happy-zh-cn.py --restore` 还原后重启 |
| 应用自动更新后失效 | 重新运行一次补丁脚本即可（备份仍保留） |
| 想临时看英文 | 控制台执行 `window.__happyZhCn.disable()` |

> 备份文件位于 `resources\app.asar.orig.bak`，只在首次打补丁时创建，始终是官方原版。

## 安全与隐私

- 只读写本机 `app.asar` 与同目录备份，不联网、不上传；
- 词表与脚本不含任何个人路径、用户名、Token；
- 不采集、不记录聊天内容，翻译只发生在浏览器渲染层。
