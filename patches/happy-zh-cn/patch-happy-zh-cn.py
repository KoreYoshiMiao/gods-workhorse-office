#!/usr/bin/env python3
"""Happy Desktop 简体中文补丁（非侵入 / 换哈希免疫 / 可还原）

原理
----
1. Windows 自动发现 `%LOCALAPPDATA%\\Programs\\happy-desktop\\resources\\app.asar`；
   macOS 自动发现 `/Applications/Happy.app/Contents/Resources/app.asar` 与
   `~/Applications/Happy.app/Contents/Resources/app.asar`；
2. 把本目录的 `happy-zh-cn.js` 作为新文件写入 ASAR 的 `dist/renderer/`；
3. 在 `dist/renderer/index.html` 的 `</head>` 前注入一条：

       <script defer src="./happy-zh-cn.js"></script>

   因为只依赖固定的入口 HTML，上游 `assets/index-<hash>.js` 升级改名后补丁依然生效；
4. 重建 Chromium Pickle ASAR 头，重算每个文件的 SHA256 block integrity；
5. 回读校验：目标 HTML 注入点、JS 内容哈希、`node --check` 语法；
6. 首次写入前保存 `app.asar.orig.bak`，`--restore` 一键还原。

用法
----
    python patch-happy-zh-cn.py
    python patch-happy-zh-cn.py --dry-run
    python patch-happy-zh-cn.py --status
    python patch-happy-zh-cn.py --restore
    python patch-happy-zh-cn.py --asar <app.asar 路径>
    python patch-happy-zh-cn.py --resign   # macOS：打补丁/还原后自动 ad-hoc 重签名

依赖：Python 3.9+、Node.js 18+（仅用于语法校验）。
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

HERE = Path(__file__).resolve().parent
SCRIPT_FILE = HERE / "happy-zh-cn.js"
TARGET_HTML = "dist/renderer/index.html"
TARGET_JS = "dist/renderer/happy-zh-cn.js"
SCRIPT_TAG = '<script defer src="./happy-zh-cn.js"></script>'
BACKUP_SUFFIX = ".orig.bak"
DEFAULT_BLOCK_SIZE = 4 * 1024 * 1024


class PatchError(RuntimeError):
    pass


# --------------------------------------------------------------------------- #
# ASAR
# --------------------------------------------------------------------------- #
def read_asar(path: Path):
    raw = path.read_bytes()
    if len(raw) < 16:
        raise PatchError(f"文件过小，不是有效 ASAR：{path}")
    if struct.unpack_from("<I", raw, 0)[0] != 4:
        raise PatchError("ASAR 头首字段异常（应为 4）")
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
    for name, meta in node.get("files", {}).items():
        rel = f"{prefix}/{name}" if prefix else name
        if "files" in meta:
            yield from iter_entries(meta, rel)
        else:
            yield rel, meta


def packed_entries(header):
    items = []
    for rel, meta in iter_entries(header):
        if meta.get("unpacked") or "link" in meta or "offset" not in meta:
            continue
        items.append((int(meta["offset"]), rel, meta))
    items.sort(key=lambda row: row[0])
    return items


def compute_integrity(data: bytes, block_size: int = DEFAULT_BLOCK_SIZE) -> dict:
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
    header_bytes = json.dumps(header, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    pad = (4 - len(header_bytes) % 4) % 4
    padded = header_bytes + b"\x00" * pad
    header_payload = 4 + len(padded)
    header_size = 4 + header_payload
    prefix = struct.pack("<IIII", 4, header_size, header_payload, len(header_bytes))
    return prefix + padded + b"".join(blobs)


def dir_node(header, rel_dir: str):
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


def get_meta(header, rel: str):
    node = header
    for part in [p for p in rel.split("/") if p]:
        child = node.get("files", {}).get(part)
        if child is None:
            return None
        node = child
    return node


def file_bytes(header, base: int, raw: bytes, rel: str):
    meta = get_meta(header, rel)
    if meta is None:
        return None
    if meta.get("unpacked"):
        raise PatchError(f"{rel} 是 unpacked 文件，当前补丁不支持就地修改该布局")
    offset = int(meta["offset"])
    return raw[base + offset : base + offset + int(meta["size"])]


def assert_layout(header, base: int, total: int):
    cursor = 0
    for offset, rel, meta in packed_entries(header):
        if offset != cursor:
            raise PatchError(f"ASAR 布局不连续：{rel} offset={offset} 期望 {cursor}")
        cursor += int(meta["size"])
    if total != base + cursor:
        raise PatchError(f"ASAR 文件长度不匹配：{total} != {base} + {cursor}")


# --------------------------------------------------------------------------- #
# 补丁
# --------------------------------------------------------------------------- #
def resolve_asar(explicit):
    if explicit:
        path = Path(explicit).expanduser()
        if not path.exists():
            raise PatchError(f"--asar 指定的文件不存在：{path}")
        return path

    candidates = []
    if sys.platform == "darwin":
        candidates.append(Path("/Applications/Happy.app/Contents/Resources/app.asar"))
        candidates.append(Path.home() / "Applications/Happy.app/Contents/Resources/app.asar")
    else:
        local = os.environ.get("LOCALAPPDATA")
        if local:
            candidates.append(
                Path(local) / "Programs" / "happy-desktop" / "resources" / "app.asar"
            )
        home = Path(os.environ.get("USERPROFILE") or Path.home())
        candidates.append(
            home / "AppData" / "Local" / "Programs" / "happy-desktop" / "resources" / "app.asar"
        )
        candidates.append(home / "Programs" / "happy-desktop" / "resources" / "app.asar")

    for path in candidates:
        if path.is_file():
            return path
    raise PatchError(
        "未找到 Happy Desktop 的 app.asar。请确认已安装，或用 --asar <路径> 指定。"
    )


def inject_script(html: str) -> tuple[str, int]:
    if SCRIPT_TAG in html:
        return html, 0
    if "</head>" not in html.lower():
        raise PatchError("index.html 中没有 </head>，无法注入补丁脚本")
    # 保留原缩进：在第一个 </head> 前插入一行
    pattern = re.compile(r"([ \t]*)</head>", re.IGNORECASE)
    match = pattern.search(html)
    if not match:
        raise PatchError("index.html 中没有 </head>，无法注入补丁脚本")
    indent = match.group(1)
    injection = f"{indent}{SCRIPT_TAG}\n{indent}</head>"
    patched = html[: match.start()] + injection + html[match.end() :]
    return patched, 1


def node_check(source: str, label: str) -> None:
    tmpdir = Path(tempfile.mkdtemp(prefix="happy-zh-check-"))
    try:
        probe = tmpdir / "probe.mjs"
        probe.write_text(source, encoding="utf-8")
        proc = subprocess.run(
            ["node", "--check", str(probe)], stdout=subprocess.PIPE, stderr=subprocess.PIPE
        )
        if proc.returncode != 0:
            raise PatchError(
                f"{label} 语法校验失败：\n" + proc.stderr.decode("utf-8", "replace")[:4000]
            )
    finally:
        shutil.rmtree(tmpdir, ignore_errors=True)


def build_patched_bytes(asar: Path, script_js: str) -> tuple[bytes, dict]:
    header, base, raw = read_asar(asar)
    meta = get_meta(header, TARGET_HTML)
    if meta is None:
        raise PatchError(f"ASAR 内缺少 {TARGET_HTML}，上游结构可能已变化")
    html = file_bytes(header, base, raw, TARGET_HTML).decode("utf-8")
    new_html, injected = inject_script(html)
    html_bytes = new_html.encode("utf-8")
    js_bytes = script_js.encode("utf-8")

    has_integrity = any("integrity" in m for m in map(lambda x: x[1], iter_entries(header)))
    block = DEFAULT_BLOCK_SIZE
    if isinstance(meta.get("integrity"), dict):
        block = int(meta["integrity"].get("blockSize", DEFAULT_BLOCK_SIZE))

    overrides = {TARGET_HTML: html_bytes}
    exists = get_meta(header, TARGET_JS) is not None
    if exists:
        overrides[TARGET_JS] = js_bytes

    blobs = []
    cursor = 0
    for offset, rel, entry in packed_entries(header):
        data = overrides.get(rel)
        if data is None:
            data = raw[base + offset : base + offset + int(entry["size"])]
        entry["size"] = len(data)
        entry["offset"] = str(cursor)
        if "integrity" in entry:
            entry["integrity"] = compute_integrity(
                data, int(entry["integrity"].get("blockSize", DEFAULT_BLOCK_SIZE))
            )
        blobs.append(data)
        cursor += len(data)

    if not exists:
        node = dir_node(header, "dist/renderer")["files"]
        entry = {"size": len(js_bytes), "offset": str(cursor)}
        if has_integrity:
            entry["integrity"] = compute_integrity(js_bytes, block)
        node["happy-zh-cn.js"] = entry
        blobs.append(js_bytes)
        cursor += len(js_bytes)

    new_bytes = build_asar(header, blobs)
    info = {
        "injected": injected,
        "html_bytes": len(html_bytes),
        "js_bytes": len(js_bytes),
        "files": len(blobs),
        "data_bytes": cursor,
    }
    return new_bytes, info


def verify_bytes(new_bytes: bytes, expected_js: str) -> None:
    """独立回读：布局、注入点、内容哈希、JS 语法。"""
    tmpdir = Path(tempfile.mkdtemp(prefix="happy-zh-verify-"))
    try:
        probe = tmpdir / "app.asar"
        probe.write_bytes(new_bytes)
        header, base, raw = read_asar(probe)
        assert_layout(header, base, len(new_bytes))

        html = file_bytes(header, base, raw, TARGET_HTML).decode("utf-8")
        if html.count(SCRIPT_TAG) != 1:
            raise PatchError("回读的 index.html 中补丁脚本数量不为 1")
        if "</head>" not in html.lower():
            raise PatchError("回读的 index.html 结构异常")

        js_bytes = file_bytes(header, base, raw, TARGET_JS)
        if js_bytes is None:
            raise PatchError(f"回读的 ASAR 缺少 {TARGET_JS}")
        if js_bytes != expected_js.encode("utf-8"):
            raise PatchError("回读的 happy-zh-cn.js 与源文件不一致")

        entry = get_meta(header, TARGET_JS)
        if "integrity" in entry:
            expected = compute_integrity(js_bytes, int(entry["integrity"].get("blockSize", DEFAULT_BLOCK_SIZE)))
            if entry["integrity"].get("hash") != expected["hash"]:
                raise PatchError("happy-zh-cn.js 的 SHA256 integrity 校验失败")

        node_check(js_bytes.decode("utf-8"), "happy-zh-cn.js")
    finally:
        shutil.rmtree(tmpdir, ignore_errors=True)


def electron_binary_candidates(asar: Path) -> list[Path]:
    """返回可能承载 Electron fuse 的主可执行文件（Windows 或 macOS）。"""
    contents = asar.parent.parent
    candidates = []

    macos_dir = contents / "MacOS"
    if macos_dir.is_dir():
        candidates.extend(
            path for path in sorted(macos_dir.iterdir()) if path.is_file()
        )

    exe = contents / "Happy.exe"
    if exe.is_file():
        candidates.append(exe)
    return candidates


def has_electron_asar_integrity_fuse(asar: Path) -> bool:
    """检测 Happy 主可执行文件是否开启 EnableEmbeddedAsarIntegrityValidation。"""
    sentinel = b"dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX"
    for exe in electron_binary_candidates(asar):
        try:
            blob = exe.read_bytes()
        except OSError:
            continue
        idx = blob.find(sentinel)
        if idx < 0:
            continue
        # Sentinel(32) + version(1) + length(1) + fuses[4] = EnableEmbeddedAsarIntegrityValidation
        fuse_pos = idx + len(sentinel) + 2 + 4
        if fuse_pos < len(blob) and blob[fuse_pos] == ord("1"):
            return True
    return False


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
    if not args.dry_run and has_electron_asar_integrity_fuse(asar):
        raise PatchError(
            "检测到当前 Happy 可执行文件（Windows: Happy.exe；macOS: Contents/MacOS）"
            "开启了 Electron ASAR 完整性校验（EnableEmbeddedAsarIntegrityValidation），"
            "直接修改 app.asar 会导致客户端拒绝启动。已安全中止，未修改任何文件。"
        )
    if not SCRIPT_FILE.is_file():
        raise PatchError(f"缺少补丁脚本：{SCRIPT_FILE}")
    source = SCRIPT_FILE.read_text(encoding="utf-8")
    print(f"[1/5] 目标 ASAR：{asar}")
    print(f"      注入脚本：{SCRIPT_FILE.name}（{len(source.encode('utf-8')):,} 字节）")

    print("[2/5] 构建新 ASAR（写脚本 + 注入 index.html + 重算 integrity）…")
    new_bytes, info = build_patched_bytes(asar, source)
    print(
        f"      文件 {info['files']} 个，数据区 {info['data_bytes']:,} 字节，"
        f"本次注入 {info['injected']} 处"
    )

    print("[3/5] 回读校验…")
    verify_bytes(new_bytes, source)

    if args.dry_run:
        print("[dry-run] 校验通过，未写入磁盘。")
        return 0

    backup = asar.with_name(asar.name + BACKUP_SUFFIX)
    if not backup.exists():
        shutil.copy2(asar, backup)
        print(f"[4/5] 已保存原版备份：{backup.name}（{backup.stat().st_size:,} 字节）")
    else:
        print(f"[4/5] 复用已有原版备份：{backup.name}")

    print("[5/5] 原子写入…")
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
        f"  重启 Happy Desktop 后生效；还原：python {Path(__file__).name} --restore"
    )
    maybe_resign_macos(asar, args.resign)
    return 0


def status(args) -> int:
    asar = resolve_asar(args.asar)
    header, base, raw = read_asar(asar)
    meta = get_meta(header, TARGET_HTML)
    if meta is None:
        raise PatchError(f"ASAR 内缺少 {TARGET_HTML}")
    html = file_bytes(header, base, raw, TARGET_HTML).decode("utf-8")
    js_meta = get_meta(header, TARGET_JS)
    backup = asar.with_name(asar.name + BACKUP_SUFFIX)
    print(f"ASAR       : {asar}")
    print(f"index.html : {'已注入' if SCRIPT_TAG in html else '未注入'}")
    print(f"补丁脚本   : {'存在' if js_meta else '不存在'}"
          + (f"（{int(js_meta['size']):,} 字节）" if js_meta else ""))
    print(f"原版备份   : {backup if backup.exists() else '不存在'}")
    return 0


def restore(args) -> int:
    asar = resolve_asar(args.asar)
    backup = asar.with_name(asar.name + BACKUP_SUFFIX)
    if not backup.exists():
        raise PatchError(f"未找到原版备份：{backup}\n（只有打过一次补丁才会有备份）")
    read_asar(backup)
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


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="为 Happy Desktop 注入简体中文运行时补丁。")
    parser.add_argument("--asar", help="指定 app.asar 路径（默认自动发现 Windows/macOS 安装目录）")
    parser.add_argument("--restore", action="store_true", help="从 app.asar.orig.bak 还原")
    parser.add_argument("--status", action="store_true", help="查看补丁状态")
    parser.add_argument("--dry-run", action="store_true", help="只校验，不写盘")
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
