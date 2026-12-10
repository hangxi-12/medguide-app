#!/usr/bin/env python3
"""药盒图与清单的内容指纹。

发版前用 --check 确认图片/清单没有在未换 dataTag 的情况下被改动。
数据批次确实要改图时，先换 version.json 的 dataTag，再运行 --write 更新本文件。

用法：
  python tools/image_manifest.py --write
  python tools/image_manifest.py --check
"""

from __future__ import annotations

import argparse
import hashlib
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MANIFEST = ROOT / "data" / "image-manifest.sha256"
IMAGES_DIR = ROOT / "assets" / "drug-images"
IMAGE_INDEX = ROOT / "data" / "drug-images.json"


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def collect() -> list[tuple[str, str]]:
    if not IMAGE_INDEX.exists():
        raise SystemExit("[manifest] ERROR: data/drug-images.json 不存在")
    files = [IMAGE_INDEX] + sorted(IMAGES_DIR.glob("*.webp"))
    rows: list[tuple[str, str]] = []
    empty: list[str] = []
    for path in files:
        if path.stat().st_size == 0:
            empty.append(str(path.relative_to(ROOT)).replace("\\", "/"))
            continue
        rows.append((sha256(path), str(path.relative_to(ROOT)).replace("\\", "/")))
    if empty:
        raise SystemExit("[manifest] ERROR: 空文件：" + "、".join(empty))
    rows.sort(key=lambda item: item[1])
    return rows


def render(rows: list[tuple[str, str]]) -> str:
    return "\n".join(f"{digest}  {path}" for digest, path in rows) + "\n"


def read_manifest() -> list[tuple[str, str]]:
    if not MANIFEST.exists():
        raise SystemExit(
            "[manifest] ERROR: data/image-manifest.sha256 不存在，先运行 "
            "python tools/image_manifest.py --write 并提交"
        )
    rows = []
    for line in MANIFEST.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        parts = line.split("  ", 1)
        if len(parts) != 2:
            raise SystemExit("[manifest] ERROR: 清单行格式错误：" + line[:80])
        rows.append((parts[0], parts[1]))
    return rows


def main() -> None:
    parser = argparse.ArgumentParser(description="药盒图内容指纹")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--write", action="store_true")
    group.add_argument("--check", action="store_true")
    args = parser.parse_args()

    rows = collect()
    if args.write:
        MANIFEST.write_text(render(rows), encoding="utf-8", newline="\n")
        print(f"[manifest] 已写入 {MANIFEST.relative_to(ROOT)}，共 {len(rows)} 个文件")
        return

    expected = read_manifest()
    if expected == rows:
        print(f"[manifest] OK，{len(rows)} 个文件与清单一致")
        return
    old = dict(expected)
    new = dict(rows)
    changed = sorted(path for path in set(old) | set(new) if old.get(path) != new.get(path))
    print(
        f"[manifest] ERROR: 图片/清单内容与 data/image-manifest.sha256 不一致，"
        f"变更 {len(changed)} 个；前 5 个：",
        file=sys.stderr,
    )
    for path in changed[:5]:
        print("  " + path, file=sys.stderr)
    print(
        "[manifest] 如果这是有意改数据：先换 version.json 的 dataTag，"
        "再运行 python tools/image_manifest.py --write",
        file=sys.stderr,
    )
    raise SystemExit(1)


if __name__ == "__main__":
    main()
