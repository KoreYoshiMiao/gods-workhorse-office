#!/usr/bin/env python3
"""Muse4AI 简体中文补丁（可复现 / 可还原 / 不打包上游文件）

原理
----
Muse4AI 的渲染层把界面文案放在 `dist/renderer/assets/index-<hash>.js` 里的一个
单表达式字典中：

    Object.assign(Object.create(null),{ "<原文>": "<译文>", ... })

本脚本不会复制、分发任何上游 `index.js` / `app.asar`，而是在本机按需：

1. 自动发现最新版本 `%LOCALAPPDATA%\\Programs\\Muse4AI\\app-*\\resources\\app.asar`；
   macOS 自动发现 `/Applications/Muse4AI.app/Contents/Resources/app.asar` 与
   `~/Applications/Muse4AI.app/Contents/Resources/app.asar`；
2. 在 ASAR 内动态定位 `dist/renderer/assets/index-*.js`，并用「括号 + 字符串状态机」
   精确截取该表达式（不依赖固定字节偏移，版本小升级后依然可用）；
3. 用 `zh-cn.json` 的 `{ 原文: 中文 }` 覆盖字典值，逐条做 `{var}` 占位符安全校验；
4. 把语言切换项 `{id:`en`,label:`English`}` 改为 `{id:`en`,label:`简体中文`}`；
5. `node --check` 校验语法，按 Chromium Pickle 规范重建 ASAR 头并重算 SHA256
   block integrity；
6. 首次写入前保存 `app.asar.orig.bak`，`--restore` 可一键还原。

用法
----
    python patch-zh-cn.py                 # 自动发现并打补丁
    python patch-zh-cn.py --dry-run       # 只检查，不写盘
    python patch-zh-cn.py --status        # 查看当前补丁状态
    python patch-zh-cn.py --restore       # 还原官方原版
    python patch-zh-cn.py --asar <app.asar 路径>
    python patch-zh-cn.py --resign        # macOS：打补丁/还原后自动 ad-hoc 重签名

依赖：Python 3.9+、Node.js（用于语法校验与字典求值）。
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shlex
import shutil
import struct
import subprocess
import sys
import tempfile
from pathlib import Path

DICT_FILE = Path(__file__).resolve().with_name("zh-cn.json")
THEME_SCRIPT_FILE = Path(__file__).resolve().with_name("muse-theme-sync.js")
THEME_TARGET_HTML = "dist/renderer/index.html"
THEME_TARGET_JS = "dist/renderer/muse-theme-sync.js"
THEME_TARGET_MAIN = "dist/main/main.cjs"
THEME_SCRIPT_TAG = '<script defer src="./muse-theme-sync.js"></script>'
BACKUP_SUFFIX = ".orig.bak"
MARKER = "Object.assign(Object.create(null),"
LANG_LABEL_RE = re.compile(
    r"(\{\s*id\s*:\s*[`\"']en[`\"']\s*,\s*label\s*:\s*[`\"'])English([`\"']\s*\})"
)
VAR_RE = re.compile(r"\{(\w+)(?:\|[^{}|]*\|[^{}|]*)?\}")
DEFAULT_BLOCK_SIZE = 4 * 1024 * 1024

# Node.js 小程序：从 stdin 读表达式，求值后以 JSON 输出（保持键顺序）。
NODE_EVAL = r"""
let src = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => { src += chunk; });
process.stdin.on("end", () => {
  try {
    const value = new Function("return (" + src + ")")();
    process.stdout.write(JSON.stringify(value));
  } catch (err) {
    process.stderr.write(String((err && err.stack) || err));
    process.exit(1);
  }
});
"""


class PatchError(RuntimeError):
    pass


# --------------------------------------------------------------------------- #
# ASAR 读取 / 重建
# --------------------------------------------------------------------------- #
def read_asar(path: Path):
    """解析 ASAR：返回 (header, base_offset, raw_bytes)。"""
    raw = path.read_bytes()
    if len(raw) < 16:
        raise PatchError(f"文件过小，不是有效 ASAR：{path}")
    size_probe = struct.unpack_from("<I", raw, 0)[0]
    if size_probe != 4:
        raise PatchError(f"ASAR 头校验失败（首字段应为 4，实际 {size_probe}）")
    header_size = struct.unpack_from("<I", raw, 4)[0]
    if header_size <= 0 or 8 + header_size > len(raw):
        raise PatchError(f"ASAR 头长度异常：{header_size}")
    header_pickle = raw[8 : 8 + header_size]
    payload_size, str_size = struct.unpack_from("<II", header_pickle, 0)
    if payload_size < 4 or 8 + str_size > len(header_pickle):
        raise PatchError("ASAR 头 Pickle 结构异常")
    header = json.loads(header_pickle[8 : 8 + str_size].decode("utf-8"))
    if not isinstance(header, dict) or "files" not in header:
        raise PatchError("ASAR 头缺少 files 树")
    return header, 8 + header_size, raw


def iter_entries(node, prefix=""):
    """深度遍历 ASAR 头，产出 (相对路径, 元数据)。"""
    for name, meta in node.get("files", {}).items():
        rel = f"{prefix}/{name}" if prefix else name
        if "files" in meta:
            yield from iter_entries(meta, rel)
        else:
            yield rel, meta


def packed_entries(header):
    """按数据区偏移排序的「已打包」文件条目。"""
    items = []
    for rel, meta in iter_entries(header):
        if meta.get("unpacked") or "link" in meta or "offset" not in meta:
            continue
        items.append((int(meta["offset"]), rel, meta))
    items.sort(key=lambda row: row[0])
    return items


def compute_integrity(data: bytes, block_size: int = DEFAULT_BLOCK_SIZE) -> dict:
    """按 Chromium/Electron 规则计算 ASAR 文件完整性块。"""
    return {
        "algorithm": "SHA256",
        "hash": hashlib.sha256(data).hexdigest(),
        "blockSize": block_size,
        "blocks": [
            hashlib.sha256(data[off : off + block_size]).hexdigest()
            for off in range(0, max(len(data), 1), block_size)
        ],
    }


def build_asar(header, blobs: list) -> bytes:
    """把文件数据按顺序拼回 Chromium Pickle 打包的 ASAR。

    头部长度变化时数据区会整体前移/后移，所有 offset 已在调用处按新布局重算。
    """
    header_bytes = json.dumps(header, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    pad = (4 - len(header_bytes) % 4) % 4
    padded = header_bytes + b"\x00" * pad
    header_payload = 4 + len(padded)
    header_size = 4 + header_payload
    prefix = struct.pack("<IIII", 4, header_size, header_payload, len(header_bytes))
    return prefix + padded + b"".join(blobs)


def entry_lookup(header):
    return dict(iter_entries(header))


def ensure_dir(header, rel_dir: str):
    node = header
    for part in [p for p in rel_dir.split("/") if p]:
        files = node.setdefault("files", {})
        child = files.get(part)
        if child is None:
            child = {"files": {}}
            files[part] = child
        elif "files" not in child:
            raise PatchError(f"路径冲突：{part} 已是文件，无法作为目录写入")
        node = child
    return node


# --------------------------------------------------------------------------- #
# JS 表达式定位
# --------------------------------------------------------------------------- #
def find_balanced_end(src: str, start: int) -> int:
    """从 `Object.assign` 起点扫描，返回整个调用表达式的结束下标（开区间）。

    状态机同时处理单引号 / 双引号 / 模板字符串与反斜杠转义，避免被译文里的
    括号或引号带偏。
    """
    open_paren = src.find("(", start)
    if open_paren < 0:
        raise PatchError("字典表达式缺少左括号")
    depth = 0
    quote = None
    i = open_paren
    length = len(src)
    while i < length:
        ch = src[i]
        if quote:
            if ch == "\\":
                i += 2
                continue
            if ch == quote:
                quote = None
            i += 1
            continue
        if ch in "\"'`":
            quote = ch
        elif ch in "([{":
            depth += 1
        elif ch in ")]}":
            depth -= 1
            if depth == 0:
                return i + 1
        i += 1
    raise PatchError("字典表达式括号不闭合，可能上游结构已变化")


def extract_expression(js: str) -> tuple[int, int, str]:
    """定位 `Object.assign(Object.create(null),{...})` 表达式。"""
    start = js.find(MARKER)
    if start < 0:
        raise PatchError(f"未找到字典标记：{MARKER}")
    end = find_balanced_end(js, start)
    expr = js[start:end]
    if not expr.startswith(MARKER):
        raise PatchError("字典表达式起始标记不匹配")
    return start, end, expr


def node_eval_object(expr: str) -> dict:
    """用 Node 求值字典表达式，返回普通 dict（保持键顺序）。"""
    proc = subprocess.run(
        ["node", "-e", NODE_EVAL],
        input=expr.encode("utf-8"),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    if proc.returncode != 0:
        raise PatchError(
            "无法在 Node 中求值字典表达式（可能含模板插值或外部引用）：\n"
            + proc.stderr.decode("utf-8", "replace")[:2000]
        )
    try:
        data = json.loads(proc.stdout.decode("utf-8"))
    except json.JSONDecodeError as exc:  # pragma: no cover - 防御性
        raise PatchError(f"Node 输出不是合法 JSON：{exc}") from exc
    if not isinstance(data, dict):
        raise PatchError("字典表达式不是对象字面量")
    return data


def node_check(source: str, label: str) -> str:
    """用 `node --check` 校验 JS 语法；先按 ESM，再按脚本模式重试。"""
    tmpdir = Path(tempfile.mkdtemp(prefix="muse-zh-check-"))
    try:
        for suffix in (".mjs", ".js"):
            probe = tmpdir / f"probe{suffix}"
            probe.write_text(source, encoding="utf-8")
            proc = subprocess.run(
                ["node", "--check", str(probe)],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
            )
            if proc.returncode == 0:
                return suffix
            last = proc.stderr.decode("utf-8", "replace")
        raise PatchError(f"{label} 语法校验失败：\n{last[:4000]}")
    finally:
        shutil.rmtree(tmpdir, ignore_errors=True)


# --------------------------------------------------------------------------- #
# 补丁流程
# --------------------------------------------------------------------------- #
def load_dictionary() -> dict:
    if not DICT_FILE.exists():
        raise PatchError(f"缺少词典：{DICT_FILE}")
    data = json.loads(DICT_FILE.read_text(encoding="utf-8"))
    if not isinstance(data, dict) or len(data) < 1000:
        raise PatchError(f"词典内容异常（{len(data)} 条），拒绝打补丁")
    return data


def translate(original: dict, dictionary: dict, force: bool):
    """按原文键翻译；返回 (新字典, 统计)。"""
    translated = {}
    stats = {"translated": 0, "missing": 0, "mismatched": 0}
    problems = []
    for key, value in original.items():
        zh = dictionary.get(key)
        if not isinstance(zh, str) or not zh.strip():
            translated[key] = value
            stats["missing"] += 1
            continue
        src_vars = set(VAR_RE.findall(key))
        val_vars = set(VAR_RE.findall(value)) if isinstance(value, str) else set()
        zh_vars = set(VAR_RE.findall(zh))
        if zh_vars != src_vars or zh_vars != val_vars:
            stats["mismatched"] += 1
            if len(problems) < 20:
                problems.append(
                    f"  {key!r} -> {zh!r}  期望 {sorted(src_vars)}，实际 {sorted(zh_vars)}"
                )
            continue
        translated[key] = zh
        stats["translated"] += 1
    if problems:
        message = (
            f"{stats['mismatched']} 条译文的占位符与原文不一致，已跳过（保留原值）：\n"
            + "\n".join(problems)
        )
        if not force:
            raise PatchError(message + "\n如确认无碍，可加 --force 忽略。")
        print("[WARN] " + message, file=sys.stderr)
    return translated, stats


def patch_js(js: str, dictionary: dict, force: bool):
    """返回 (新 JS 文本, 统计)。"""
    start, end, expr = extract_expression(js)
    if "${" in expr:
        raise PatchError("字典表达式中含模板插值 ${...}，请人工确认后再打补丁")
    original = node_eval_object(expr)
    translated, stats = translate(original, dictionary, force)
    new_expr = MARKER + json.dumps(translated, ensure_ascii=False, separators=(",", ":")) + ")"
    patched = js[:start] + new_expr + js[end:]
    patched, label_hits = LANG_LABEL_RE.subn(r"\1简体中文\2", patched)
    stats["lang_label"] = label_hits
    stats["entries"] = len(translated)
    node_check(patched, "补丁后的 index-*.js")
    return patched, stats


def find_target_js(header: dict, raw: bytes, base: int):
    """在 ASAR 中寻找含字典标记的 dist/renderer/assets/index-*.js。"""
    candidates = []
    for rel, meta in iter_entries(header):
        if meta.get("unpacked") or "link" in meta:
            continue
        if not re.fullmatch(r"dist/renderer/assets/index-[^/]+\.js", rel):
            continue
        if "offset" in meta:
            start = base + int(meta["offset"])
            data = raw[start : start + int(meta["size"])]
        else:
            continue
        if MARKER.encode() in data:
            candidates.append((rel, data))
    if not candidates:
        raise PatchError("ASAR 内未找到含字典标记的 dist/renderer/assets/index-*.js")
    if len(candidates) > 1:
        raise PatchError(
            "发现多个候选渲染包，无法确定目标：\n" + "\n".join(f"  - {rel}" for rel, _ in candidates)
        )
    rel, data = candidates[0]
    return rel, data.decode("utf-8")


def resolve_asar(explicit: str | None) -> Path:
    if explicit:
        path = Path(explicit).expanduser()
        if not path.exists():
            raise PatchError(f"--asar 指定的文件不存在：{path}")
        return path

    if sys.platform == "darwin":
        mac_candidates = [
            Path("/Applications/Muse4AI.app/Contents/Resources/app.asar"),
            Path.home() / "Applications/Muse4AI.app/Contents/Resources/app.asar",
        ]
        for path in mac_candidates:
            if path.is_file():
                return path
        raise PatchError(
            "未找到 Muse4AI 的 app.asar。请先安装 Muse4AI，或用 --asar <路径> 指定。"
        )

    local_appdata = os.environ.get("LOCALAPPDATA")
    roots = []
    if local_appdata:
        roots.append(Path(local_appdata) / "Programs" / "Muse4AI")
    home = Path(os.environ.get("USERPROFILE") or Path.home())
    roots.append(home / "AppData" / "Local" / "Programs" / "Muse4AI")
    roots.append(home / "Programs" / "Muse4AI")

    found = []
    for root in roots:
        if not root.is_dir():
            continue
        for asar in root.glob("app-*/resources/app.asar"):
            found.append(asar)
    if not found:
        raise PatchError(
            "未找到 Muse4AI 的 app.asar。请先安装 Muse4AI，或用 --asar <路径> 指定。"
        )

    def version_key(path: Path):
        name = path.parent.parent.name  # app-x.y.z
        numbers = [int(n) for n in re.findall(r"\d+", name)]
        return (numbers, path.stat().st_mtime)

    found.sort(key=version_key)
    return found[-1]


def find_macos_app_bundle(asar: Path) -> Path | None:
    """从 Contents/Resources/app.asar 反推所属的 .app 包。"""
    try:
        probe = asar.resolve()
    except OSError:
        probe = asar
    for parent in probe.parents:
        if parent.suffix == ".app":
            return parent
    return None


def maybe_resign_macos(asar: Path, auto_resign: bool) -> None:
    """macOS 修改 app.asar 后提示（或执行）ad-hoc 重签名。"""
    if sys.platform != "darwin":
        return

    app = find_macos_app_bundle(asar)
    if app is None:
        print(
            "[Gatekeeper] 修改 app.asar 会破坏原签名；如客户端无法启动，请执行：\n"
            "  codesign --force --deep --sign - <AppPath>"
        )
        return

    command = ["codesign", "--force", "--deep", "--sign", "-", str(app)]
    print(
        "[Gatekeeper] 修改 app.asar 会破坏原签名；如客户端无法启动，请执行：\n"
        f"  codesign --force --deep --sign - {shlex.quote(str(app))}"
    )
    if not auto_resign:
        return

    print("[Gatekeeper] 正在执行 ad-hoc 重签名…")
    try:
        proc = subprocess.run(
            command,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
    except OSError as exc:
        print(f"[Gatekeeper] 无法调用 codesign：{exc}", file=sys.stderr)
        return
    if proc.returncode != 0:
        detail = proc.stderr.decode("utf-8", "replace").strip()
        print(
            f"[Gatekeeper] codesign 失败（退出码 {proc.returncode}）：{detail[:2000]}",
            file=sys.stderr,
        )
        return
    print("[Gatekeeper] 已重新签名完成。")


def apply_patch(args) -> int:
    asar = resolve_asar(args.asar)
    print(f"[1/6] 目标 ASAR：{asar}")
    header, base, raw = read_asar(asar)
    entries = entry_lookup(header)
    rel, js = find_target_js(header, raw, base)
    print(f"      渲染包：{rel}")

    print("[2/6] 载入词典并翻译…")
    dictionary = load_dictionary()
    patched, stats = patch_js(js, dictionary, args.force)
    print(
        f"      条目 {stats['entries']}，命中译文 {stats['translated']}，"
        f"保留原值 {stats['missing']}，占位符跳过 {stats['mismatched']}，"
        f"语言标签 {stats['lang_label']} 处"
    )
    if stats["translated"] < stats["entries"] * 0.8:
        raise PatchError("译文命中率低于 80%，上游文案可能已大幅改动，请更新 zh-cn.json")

    if args.dry_run:
        print("[dry-run] 校验通过，未写入磁盘。")
        return 0

    # 备份只在第一次打补丁时创建，保证 .orig.bak 永远是官方原版。
    backup = asar.with_name(asar.name + BACKUP_SUFFIX)
    if not backup.exists():
        shutil.copy2(asar, backup)
        print(f"[3/6] 已保存原版备份：{backup.name}（{backup.stat().st_size:,} 字节）")
    else:
        print(f"[3/6] 复用已有原版备份：{backup.name}")

    target_meta = entries[rel]
    if target_meta.get("unpacked"):
        unpacked_path = asar.with_name(asar.name + ".unpacked") / rel
        unpacked_path.parent.mkdir(parents=True, exist_ok=True)
        unpacked_path.write_bytes(patched.encode("utf-8"))
        target_meta["size"] = len(patched.encode("utf-8"))
        if "integrity" in target_meta:
            block = int(target_meta["integrity"].get("blockSize", DEFAULT_BLOCK_SIZE))
            target_meta["integrity"] = compute_integrity(patched.encode("utf-8"), block)
        print("      目标为 unpacked 文件，已就地重写并更新头部完整性。")

    # 同步注入 AgentHub 主题联动脚本（若 muse-theme-sync.js 存在）
    theme_js_bytes = THEME_SCRIPT_FILE.read_bytes() if THEME_SCRIPT_FILE.is_file() else None
    new_html_bytes = None
    new_main_bytes = None
    if theme_js_bytes is not None and THEME_TARGET_HTML in entries:
        html_meta = entries[THEME_TARGET_HTML]
        if not html_meta.get("unpacked") and "offset" in html_meta:
            h_off = base + int(html_meta["offset"])
            html_src = raw[h_off : h_off + int(html_meta["size"])].decode("utf-8")
            if "http://127.0.0.1:47880" not in html_src:
                html_src = html_src.replace(
                    "connect-src 'self'",
                    "connect-src 'self' http://127.0.0.1:47880",
                    1,
                )
            if THEME_SCRIPT_TAG not in html_src and "</head>" in html_src:
                html_src = html_src.replace("</head>", f"    {THEME_SCRIPT_TAG}\n  </head>", 1)
            new_html_bytes = html_src.encode("utf-8")
    if theme_js_bytes is not None and THEME_TARGET_MAIN in entries:
        main_meta = entries[THEME_TARGET_MAIN]
        if not main_meta.get("unpacked") and "offset" in main_meta:
            m_off = base + int(main_meta["offset"])
            main_src = raw[m_off : m_off + int(main_meta["size"])].decode("utf-8")
            if "connect-src 'self' http://127.0.0.1:47880" not in main_src:
                main_src = main_src.replace(
                    "connect-src 'self'",
                    "connect-src 'self' http://127.0.0.1:47880",
                    1,
                )
            new_main_bytes = main_src.encode("utf-8")

    # 重排数据区
    new_blob = patched.encode("utf-8")
    blobs = []
    cursor = 0
    replaced = False
    theme_js_exists = THEME_TARGET_JS in entries
    has_integrity = any("integrity" in m for _, m in iter_entries(header))
    for offset, rel_path, meta in packed_entries(header):
        if rel_path == rel:
            data = new_blob
            meta["size"] = len(data)
            replaced = True
        elif new_html_bytes is not None and rel_path == THEME_TARGET_HTML:
            data = new_html_bytes
            meta["size"] = len(data)
        elif new_main_bytes is not None and rel_path == THEME_TARGET_MAIN:
            data = new_main_bytes
            meta["size"] = len(data)
        elif theme_js_bytes is not None and rel_path == THEME_TARGET_JS:
            data = theme_js_bytes
            meta["size"] = len(data)
        else:
            data = raw[base + offset : base + offset + int(meta["size"])]
        meta["offset"] = str(cursor)
        if "integrity" in meta:
            block = int(meta["integrity"].get("blockSize", DEFAULT_BLOCK_SIZE))
            meta["integrity"] = compute_integrity(data, block)
        blobs.append(data)
        cursor += len(data)
    if theme_js_bytes is not None and not theme_js_exists:
        renderer_node = ensure_dir(header, "dist/renderer")["files"]
        t_entry = {"size": len(theme_js_bytes), "offset": str(cursor)}
        if has_integrity:
            t_entry["integrity"] = compute_integrity(theme_js_bytes, DEFAULT_BLOCK_SIZE)
        renderer_node["muse-theme-sync.js"] = t_entry
        blobs.append(theme_js_bytes)
        cursor += len(theme_js_bytes)
    if not replaced and not target_meta.get("unpacked"):
        raise PatchError("重建时未命中目标文件，已中止")

    print("[4/6] 重建 ASAR 头与 SHA256 block integrity…")
    new_bytes = build_asar(header, blobs)

    print("[5/6] 回读校验…")
    probe_dir = Path(tempfile.mkdtemp(prefix="muse-zh-verify-"))
    try:
        probe = probe_dir / "app.asar"
        probe.write_bytes(new_bytes)
        v_header, v_base, v_raw = read_asar(probe)
        v_rel, v_js = find_target_js(v_header, v_raw, v_base)
        if "简体中文" not in v_js and not target_meta.get("unpacked"):
            raise PatchError("回读的 ASAR 中未找到简体中文标签，写入可能失败")
        node_check(v_js, "回读的 index-*.js")
    finally:
        shutil.rmtree(probe_dir, ignore_errors=True)

    print("[6/6] 原子写入…")
    tmp_path = asar.with_name(asar.name + f".tmp-{os.getpid()}")
    try:
        tmp_path.write_bytes(new_bytes)
        os.replace(tmp_path, asar)
    finally:
        if tmp_path.exists():
            tmp_path.unlink()

    print(
        f"完成：{asar}\n"
        f"  备份：{backup}\n"
        f"  条目：{len(header.get('files', {}))} 个顶级节点，数据区 {sum(len(b) for b in blobs):,} 字节\n"
        f"  还原：python {Path(__file__).name} --restore"
    )
    maybe_resign_macos(asar, args.resign)
    return 0


def restore(args) -> int:
    asar = resolve_asar(args.asar)
    backup = asar.with_name(asar.name + BACKUP_SUFFIX)
    if not backup.exists():
        raise PatchError(f"未找到原版备份：{backup}\n（只有打过一次补丁才会有备份）")
    read_asar(backup)  # 校验备份本身可解析
    tmp_path = asar.with_name(asar.name + f".restore-{os.getpid()}")
    try:
        shutil.copy2(backup, tmp_path)
        os.replace(tmp_path, asar)
    finally:
        if tmp_path.exists():
            tmp_path.unlink()
    print(f"已还原官方原版：{asar}\n  来源：{backup}")
    maybe_resign_macos(asar, args.resign)
    return 0


def status(args) -> int:
    asar = resolve_asar(args.asar)
    backup = asar.with_name(asar.name + BACKUP_SUFFIX)
    header, base, raw = read_asar(asar)
    rel, js = find_target_js(header, raw, base)
    patched = "简体中文" in js
    print(f"ASAR        : {asar}")
    print(f"渲染包      : {rel}")
    print(f"当前状态    : {'已打简体中文补丁' if patched else '官方原版（未打补丁）'}")
    print(f"原版备份    : {backup if backup.exists() else '不存在'}")
    if backup.exists():
        print(f"备份大小    : {backup.stat().st_size:,} 字节")
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="为 Muse4AI 注入简体中文词典（可逆、可复现）。",
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument("--asar", help="指定 app.asar 路径（默认自动发现 Windows/macOS 安装目录）")
    parser.add_argument("--restore", action="store_true", help="从 app.asar.orig.bak 还原官方原版")
    parser.add_argument("--status", action="store_true", help="查看当前补丁状态")
    parser.add_argument("--dry-run", action="store_true", help="只校验，不写盘")
    parser.add_argument("--force", action="store_true", help="忽略占位符校验告警")
    parser.add_argument(
        "--resign",
        action="store_true",
        help="macOS：打完补丁或还原后自动执行 ad-hoc codesign 重签名",
    )
    return parser


def main(argv=None) -> int:
    args = build_parser().parse_args(argv)
    try:
        if args.restore:
            return restore(args)
        if args.status:
            return status(args)
        return apply_patch(args)
    except PatchError as exc:
        print(f"[错误] {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
