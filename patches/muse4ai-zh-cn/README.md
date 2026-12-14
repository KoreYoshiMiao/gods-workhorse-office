# Muse4AI 简体中文补丁（v0.1）

给 **Muse4AI 桌面端** 注入 2,386 条高质量简体中文界面文案。补丁完全在**本机按需生成**：

- 仓库里**只有词典与脚本**，不分发任何上游 `index.js`、`app.asar`、`app.asar.new`；
- 每次打补丁都从你已安装的官方 `resources/app.asar` 现场提取字典并替换；
- 打补丁前自动保存 `app.asar.orig.bak`，一条命令即可还原。

## 适用环境

| 项目 | 说明 |
| :--- | :--- |
| 系统 | Windows 10 / 11 |
| 应用 | Muse4AI 桌面端（`app-2.1.0-beta.3` 实测通过；小版本升级通常无需改动词典） |
| 依赖 | Python 3.9+、Node.js 18+ |

## 快速开始

```powershell
# 自动发现最新版本并打补丁
python .\patch-zh-cn.py

# 先看看会发生什么，不写盘
python .\patch-zh-cn.py --dry-run

# 查看当前状态（是否已打、备份是否存在）
python .\patch-zh-cn.py --status

# 还原官方原版
python .\patch-zh-cn.py --restore
```

补丁完成后**完全退出并重新启动 Muse4AI** 即可看到中文界面。

### 手动指定路径

安装在非默认目录、或想对副本做验证时：

```powershell
python .\patch-zh-cn.py --asar "D:\MyApps\Muse4AI\app-2.1.0-beta.3\resources\app.asar"
```

`--restore` 与 `--status` 同样接受 `--asar`。默认路径为
`%LOCALAPPDATA%\Programs\Muse4AI\app-*\resources\app.asar`（自动取版本号最新的一份）。

## 脚本做了什么

1. **定位**：按版本号排序挑选最新的 `app-*` 安装目录；
2. **动态提取**：读取 ASAR → 找到 `dist/renderer/assets/index-*.js` → 用「括号 + 引号状态机」截取
   `Object.assign(Object.create(null),{ … })` 字典表达式，**不依赖固定字节偏移**，所以上游重新打包、
   文件哈希名变化后依然可用；
3. **翻译**：用 [`zh-cn.json`](./zh-cn.json) 的 `{ 原文: 中文 }` 替换字典值，逐条比对 `{var}`
   占位符；不一致的条目会跳过并告警（可加 `--force` 忽略）；
4. **语言菜单**：把 `{id:`en`,label:`English`}` 改为 `{id:`en`,label:`简体中文`}`；
5. **校验**：把补丁后的 JS 写进临时文件跑 `node --check`，失败即中止、原文件不动；
6. **重建**：按 Chromium Pickle 规范写回 ASAR 头，按文件重算 `SHA256` block integrity；
7. **备份与还原**：首次写入前保存 `app.asar.orig.bak`（同一目录），`--restore` 原子还原；
8. **回读验证**：写完立刻重新解析 ASAR、取出目标 JS 再做一次语法检查，通过才落盘。

## 词典说明

`zh-cn.json` 共 **2,386** 条，键是上游界面原文，值是简体中文。包括导航、命令面板、设置、
任务与配额提示、生图/生视频对话框、错误与空状态等，并显式包含：

```json
"Studio": "工作台"
```

若要补充或修正译文：

1. 编辑 `zh-cn.json`，**保留原文中的 `{变量名}`**（例如 `{alias}`、`{value|error|errors}`）；
2. `python .\patch-zh-cn.py --dry-run` 确认占位符校验通过；
3. 重新执行补丁脚本。若之前打过补丁，脚本会直接用新译文重建，不会污染 `.orig.bak`。

## 回退与排错

| 现象 | 处理 |
| :--- | :--- |
| 提示「未找到 Muse4AI 的 app.asar」 | 确认已安装桌面端；或用 `--asar` 指定路径 |
| 提示「未找到字典标记」 | 上游渲染层结构大改，请提交 Issue 并附版本号 |
| 提示「译文命中率低于 80%」 | 上游文案大幅改动，需要更新 `zh-cn.json` |
| 应用白屏 / 启动异常 | `python .\patch-zh-cn.py --restore`，或手动把 `app.asar.orig.bak` 改名为 `app.asar` |
| 想回到英文 | 先 `--restore`，再在应用设置里把语言切回 English |

> 提示：Muse4AI 自动更新会覆盖 `app.asar`。更新后重新运行一次本脚本即可；原版备份仍在同一目录。

## 安全与隐私

- 全程只写本机 `app.asar` 与同目录备份，不联网、不上传任何数据；
- 不读取账号、密钥、聊天内容，只处理渲染层字典表达式；
- 仓库内的脚本与词典不含任何个人路径、用户名、Token。
