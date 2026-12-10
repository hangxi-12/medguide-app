#!/usr/bin/env python3
"""从 version.json 生成站点里所有版本号与数据标签。

唯一版本源：version.json（version / rev / dataTag）。
生成位置：
  1. app.js   VERSION
  2. app.js   CDN_PRIMARY / CDN_FALLBACK 的 @dataTag
  3. index.html  styles.css?v=rev
  4. index.html  quick-dose.js?v=rev
  5. index.html  app.js?v=rev
  6. sw.js    CACHE_NAME
  7. sw.js    CORE 里 styles.css / quick-dose.js / app.js 的 query
另外把 sw.js 的 DRUG_IMAGES 截到构建期固定 40 条（原来 1472 条只用前 40）。

用法：
  python tools/build.py            # 生成
  python tools/build.py --check    # 只检查仓库是否与 version.json 一致
  python tools/build.py --show     # 打印当前版本
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
VERSION_FILE = ROOT / "version.json"
APP_FILE = ROOT / "app.js"
QUICK_FILE = ROOT / "quick-dose.js"
INDEX_FILE = ROOT / "index.html"
SW_FILE = ROOT / "sw.js"

VERSION_RE = re.compile(r"^v\d+\.\d+\.\d+$")
DATA_TAG_RE = re.compile(r"^data-v[A-Za-z0-9._-]+$")
APP_BLOCK_RE = re.compile(
    r"  // @build:start.*?// @build:end", re.DOTALL
)
SW_IMAGES_RE = re.compile(r"const DRUG_IMAGES = \[.*?\];", re.DOTALL)
SW_IMAGE_ENTRY_RE = re.compile(r'"\./assets/drug-images/[^"]+\.webp"')
APP_URL_RE = re.compile(r'(?P<prefix>\./app\.js\?v=)(?P<rev>\d+)')
QUICK_URL_RE = re.compile(r'(?P<prefix>\./quick-dose\.js\?v=)(?P<rev>\d+)')
CSS_URL_RE = re.compile(r'(?P<prefix>\./styles\.css\?v=)(?P<rev>\d+)')
CACHE_RE = re.compile(r'(?P<prefix>const CACHE_NAME = "medguide-pages-v)(?P<rev>\d+)(?P<suffix>";)')
SW_CONCAT_RE = re.compile(r"CORE\.concat\(DRUG_IMAGES\.slice\(0, 40\)\)")
SW_CONCAT_PLAIN = "CORE.concat(DRUG_IMAGES)"
DRUG_IMAGE_LIMIT = 40
# 历史遗留：v1.31.3 的 rev=91 对应线上已在用的 medguide-pages-v96。
# 保持 +5 偏移，后续 rev 92 → v97，只增不减，避免复用旧 CACHE_NAME。
CACHE_REV_OFFSET = 5


def fail(message: str) -> "NoReturn":
    print("[build] ERROR: " + message, file=sys.stderr)
    raise SystemExit(1)


def read_text(path: Path) -> str:
    return path.read_text(encoding="utf-8", newline="")


def detect_eol(text: str) -> str:
    return "\r\n" if "\r\n" in text else "\n"


def load_version() -> dict:
    if not VERSION_FILE.exists():
        fail("version.json 不存在")
    try:
        data = json.loads(VERSION_FILE.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        fail("version.json 不是合法 JSON：" + str(exc))
    if not isinstance(data, dict) or set(data) != {"version", "rev", "dataTag"}:
        fail("version.json 只能且必须包含 version、rev、dataTag 三个字段")
    version = data["version"]
    rev = data["rev"]
    data_tag = data["dataTag"]
    if not isinstance(version, str) or not VERSION_RE.match(version):
        fail("version 必须形如 v1.31.4，当前：" + repr(version))
    if not isinstance(rev, int) or not 1 <= rev <= 999999:
        fail("rev 必须是 1–999999 的整数，当前：" + repr(rev))
    if not isinstance(data_tag, str) or not DATA_TAG_RE.match(data_tag):
        fail("dataTag 必须形如 data-v1.25.0，当前：" + repr(data_tag))
    return {"version": version, "rev": rev, "dataTag": data_tag}


def app_block(version: dict, eol: str) -> str:
    tag = version["dataTag"]
    return eol.join(
        [
            "  // @build:start —— 以下版本与数据标签由 tools/build.py 从 version.json 生成，禁止手改。",
            "  var CDN_PRIMARY =",
            f'    "https://fastly.jsdelivr.net/gh/hangxi-12/medguide-app@{tag}/";',
            "  var CDN_FALLBACK =",
            f'    "https://cdn.jsdelivr.net/gh/hangxi-12/medguide-app@{tag}/";',
            f'  var VERSION = "{version["version"]}";',
            f'  var REV = "{version["rev"]}";',
            "  // @build:end",
        ]
    )


def generate(version: dict) -> dict[str, str]:
    app_text = read_text(APP_FILE)
    quick_text = read_text(QUICK_FILE)
    index_text = read_text(INDEX_FILE)
    sw_text = read_text(SW_FILE)

    app_eol = detect_eol(app_text)
    if len(APP_BLOCK_RE.findall(app_text)) != 1:
        fail("app.js 里 @build:start / @build:end 标记必须各出现一次")
    new_app = APP_BLOCK_RE.sub(lambda _m: app_block(version, app_eol), app_text)
    if new_app.count('var VERSION = "') != 1 or new_app.count('var REV = "') != 1:
        fail("app.js 里 VERSION / REV 必须各只有一处（可能在生成区块外被手写）")

    index_eol = detect_eol(index_text)
    new_index, app_hits = APP_URL_RE.subn(
        lambda m: m.group("prefix") + str(version["rev"]), index_text
    )
    new_index, quick_hits = QUICK_URL_RE.subn(
        lambda m: m.group("prefix") + str(version["rev"]), new_index
    )
    new_index, css_hits = CSS_URL_RE.subn(
        lambda m: m.group("prefix") + str(version["rev"]), new_index
    )
    if (app_hits, quick_hits, css_hits) != (1, 1, 1):
        fail(
            "index.html 里 app.js?v= / quick-dose.js?v= / styles.css?v= 必须各一处，实际 "
            f"{app_hits} / {quick_hits} / {css_hits}"
        )

    sw_eol = detect_eol(sw_text)
    cache_rev = version["rev"] + CACHE_REV_OFFSET
    new_sw, cache_hits = CACHE_RE.subn(
        lambda m: m.group("prefix") + str(cache_rev) + m.group("suffix"),
        sw_text,
    )
    if cache_hits != 1:
        fail(f"sw.js 里 CACHE_NAME 必须一处，实际 {cache_hits}")
    new_sw, sw_css_hits = CSS_URL_RE.subn(
        lambda m: m.group("prefix") + str(version["rev"]), new_sw
    )
    new_sw, sw_app_hits = APP_URL_RE.subn(
        lambda m: m.group("prefix") + str(version["rev"]), new_sw
    )
    new_sw, sw_quick_hits = QUICK_URL_RE.subn(
        lambda m: m.group("prefix") + str(version["rev"]), new_sw
    )
    if (sw_css_hits, sw_app_hits, sw_quick_hits) != (1, 1, 1):
        fail(
            "sw.js CORE 里 styles.css?v= / app.js?v= / quick-dose.js?v= 必须各一处，实际 "
            f"{sw_css_hits} / {sw_app_hits} / {sw_quick_hits}"
        )

    image_match = SW_IMAGES_RE.search(new_sw)
    if not image_match:
        fail("sw.js 里找不到 DRUG_IMAGES 数组")
    entries = SW_IMAGE_ENTRY_RE.findall(image_match.group(0))
    if len(entries) < DRUG_IMAGE_LIMIT:
        fail(f"sw.js DRUG_IMAGES 只有 {len(entries)} 条，少于 {DRUG_IMAGE_LIMIT}")
    if len(entries) != len(set(entries)):
        fail("sw.js DRUG_IMAGES 有重复项")
    keep = entries[:DRUG_IMAGE_LIMIT]
    images_block = SW_IMAGES_RE.sub(
        lambda _m: eol_join(
            ["const DRUG_IMAGES = ["]
            + [f"  {item}," for item in keep]
            + ["];"],
            sw_eol,
        ),
        new_sw,
        count=1,
    )
    new_sw = SW_CONCAT_RE.sub(SW_CONCAT_PLAIN, images_block)
    if "DRUG_IMAGES.slice(0, 40)" in new_sw:
        fail("sw.js 里仍残留 DRUG_IMAGES.slice(0, 40)")
    if len(SW_IMAGE_ENTRY_RE.findall(SW_IMAGES_RE.search(new_sw).group(0))) != DRUG_IMAGE_LIMIT:
        fail("sw.js DRUG_IMAGES 生成后不是 40 条")

    return {
        "quick-dose.js": quick_text,
        "app.js": new_app,
        "index.html": new_index,
        "sw.js": new_sw,
    }


def eol_join(lines: list[str], eol: str) -> str:
    return eol.join(lines)


def syntax_check(contents: dict[str, str]) -> None:
    node = os.environ.get("NODE_BIN", "node")
    with tempfile.TemporaryDirectory(prefix="medguide-build-") as tmp:
        for name in ("quick-dose.js", "app.js", "sw.js"):
            path = Path(tmp) / name
            path.write_text(contents[name], encoding="utf-8", newline="")
            result = subprocess.run(
                [node, "--check", str(path)],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
            )
            if result.returncode != 0:
                fail(f"{name} 语法检查失败：\n{result.stdout}{result.stderr}")


def write_atomic(path: Path, text: str) -> None:
    tmp = path.with_name(path.name + ".build-tmp")
    tmp.write_text(text, encoding="utf-8", newline="")
    os.replace(tmp, path)


def main() -> None:
    parser = argparse.ArgumentParser(description="从 version.json 生成站点版本号")
    parser.add_argument("--check", action="store_true", help="只检查，不写文件")
    parser.add_argument("--show", action="store_true", help="打印当前版本")
    args = parser.parse_args()

    version = load_version()
    if args.show:
        print(
            f'{version["version"]} rev={version["rev"]} dataTag={version["dataTag"]}'
        )
        return

    contents = generate(version)
    if args.check:
        stale = []
        for name, expected in contents.items():
            actual = read_text(ROOT / name)
            if actual != expected:
                stale.append(name)
        if stale:
            fail("以下文件与 version.json 不一致，请运行 python tools/build.py：" + "、".join(stale))
        print(
            f'[build] OK {version["version"]} rev={version["rev"]} '
            f'dataTag={version["dataTag"]}；sw 预缓存图片 40 条'
        )
        return

    syntax_check(contents)
    backups = {name: read_text(ROOT / name) for name in contents}
    try:
        for name, text in contents.items():
            write_atomic(ROOT / name, text)
    except Exception:
        for name, text in backups.items():
            write_atomic(ROOT / name, text)
        raise
    print(
        f'[build] 已生成 {version["version"]} rev={version["rev"]} '
        f'dataTag={version["dataTag"]}；sw 预缓存图片 40 条'
    )


if __name__ == "__main__":
    main()
