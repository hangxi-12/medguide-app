#!/usr/bin/env python3
"""一条命令发版：检查 → 构建 → 提交 → 推送 → 等 Pages → 全量 HEAD → 截图 → 打 tag。

用法：
  python tools/release.py                 # patch +1、rev +1，正式发版
  python tools/release.py --dry-run       # 只做到构建与哈希校验，不改仓库
  python tools/release.py --verify-only   # 已推送但没走完时，从线上校验继续

固定步骤（任一步失败即中止，不询问）：
  S1 前置检查  S2 数据一致性  S3 原子构建  S4 图片哈希  S5 提交
  S6 push      S7 等 Pages    S8 全量 HEAD  S9 抽样截图  S10 打 tag
"""

from __future__ import annotations

import argparse
import concurrent.futures
import http.client
import json
import os
import re
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
VERSION_FILE = ROOT / "version.json"
SITE = "https://hangxi-12.github.io/medguide-app"
SITE_HOST = urllib.parse.urlparse(SITE).netloc
SITE_PATH = urllib.parse.urlparse(SITE).path.rstrip("/")
PAGES_TIMEOUT = 300
HEAD_WORKERS = 8
SCREENSHOT_DIR = ROOT.parent / "用药说明-发布截图"
_TLS = threading.local()


def log(message: str) -> None:
    print(message, flush=True)


def fail(message: str) -> "NoReturn":
    print("[release] ABORT: " + message, file=sys.stderr, flush=True)
    raise SystemExit(1)


def redact(text: str) -> str:
    text = re.sub(r"gho_[A-Za-z0-9]+", "***", text)
    text = re.sub(r"ghp_[A-Za-z0-9]+", "***", text)
    text = re.sub(r"https://[^@\s/]+@", "https://***@", text)
    return text


def git(*args: str, check: bool = True, timeout: int = 120, quiet: bool = False) -> subprocess.CompletedProcess:
    return run(["git", *args], check=check, timeout=timeout, quiet=quiet)


def run(
    args: list[str],
    check: bool = True,
    timeout: int | None = None,
    cwd: Path = ROOT,
    quiet: bool = False,
) -> subprocess.CompletedProcess:
    result = subprocess.run(
        args,
        cwd=str(cwd),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
    )
    if result.stdout and not quiet:
        print(redact(result.stdout.rstrip()), flush=True)
    if result.stderr and not quiet:
        print(redact(result.stderr.rstrip()), file=sys.stderr, flush=True)
    if check and result.returncode != 0:
        fail(f"命令失败（{result.returncode}）：{' '.join(args)}")
    return result


def load_version(path: Path = VERSION_FILE) -> dict:
    data = json.loads(path.read_text(encoding="utf-8"))
    if set(data) != {"version", "rev", "dataTag"}:
        fail("version.json 必须且只能有 version / rev / dataTag")
    return data


def semver_tuple(version: str) -> tuple[int, int, int]:
    match = re.fullmatch(r"v(\d+)\.(\d+)\.(\d+)", version)
    if not match:
        fail("版本号不合法：" + version)
    return tuple(int(part) for part in match.groups())


def bump_patch(version: str) -> str:
    major, minor, patch = semver_tuple(version)
    return f"v{major}.{minor}.{patch + 1}"


def write_version(data: dict) -> None:
    VERSION_FILE.write_text(
        json.dumps(data, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
        newline="\n",
    )


def check_data_consistency() -> None:
    code = (
        "import json,glob,os;"
        "d=json.load(open('data/drug-images.json',encoding='utf-8'))['records'];"
        "f=glob.glob('assets/drug-images/*.webp');"
        "z=[p for p in f if os.path.getsize(p)==0];"
        "b=[r['image'] for r in d if not os.path.exists(r['image'])];"
        "print(len(d),len(f),len(z),len(b));"
        "assert len(d)==len(f) and not z and not b"
    )
    run([sys.executable, "-c", code], timeout=120)


def s1_preflight() -> dict:
    log("[S1] 前置检查")
    branch = git("rev-parse", "--abbrev-ref", "HEAD", quiet=True).stdout.strip()
    if branch != "main":
        fail(f"必须在 main 分支发版，当前 {branch}")
    log(f"  分支 {branch}")
    status = git("status", "--porcelain", quiet=True).stdout.strip()
    if status:
        fail("工作区不干净，先提交或还原：\n" + status)
    if git("remote", "get-url", "origin", check=False, quiet=True).returncode != 0:
        fail("没有 origin 远程")
    log("  工作区干净，origin 可用")
    version = load_version()
    log(
        f"  当前 {version['version']} rev={version['rev']} "
        f"dataTag={version['dataTag']}"
    )

    tags = [
        tag
        for tag in git("tag", "--sort=-creatordate", "--list", "v*", quiet=True).stdout.split()
        if re.fullmatch(r"v\d+\.\d+\.\d+", tag)
    ]
    if tags:
        last = tags[0]
        old = git("show", f"{last}:version.json", check=False, quiet=True)
        if old.returncode == 0:
            try:
                old_version = json.loads(old.stdout)
            except json.JSONDecodeError:
                old_version = None
            if old_version and old_version.get("dataTag") == version["dataTag"]:
                changed = git(
                    "diff", "--name-only", last, "--", "data", "assets/drug-images"
                ).stdout.strip()
                if changed:
                    fail(
                        f"主数据相对 {last} 有改动，但 dataTag 仍是 "
                        f"{version['dataTag']}；先换 dataTag 再发版"
                    )
        log(f"  上一个 tag：{last}")
    else:
        log("  尚无 release tag（首次发版）")
    return version


def s2_data(version: dict) -> None:
    log("[S2] 数据一致性（清单 / 图片 / 空文件 / 缺图）")
    check_data_consistency()


def s3_build(current: dict, args: argparse.Namespace) -> dict:
    log("[S3] 原子构建")
    if args.version and args.rev:
        new_version = args.version
        new_rev = args.rev
    else:
        new_version = bump_patch(current["version"])
        new_rev = current["rev"] + 1
    if semver_tuple(new_version) <= semver_tuple(current["version"]):
        fail(f"新版本 {new_version} 必须大于当前 {current['version']}")
    if new_rev <= current["rev"]:
        fail(f"新 rev {new_rev} 必须大于当前 {current['rev']}")
    new = {
        "version": new_version,
        "rev": new_rev,
        "dataTag": current["dataTag"],
    }
    log(f"  {current['version']} rev={current['rev']} → {new_version} rev={new_rev}")

    backups = {
        path: path.read_bytes()
        for path in (VERSION_FILE, ROOT / "app.js", ROOT / "index.html", ROOT / "sw.js")
    }
    try:
        write_version(new)
        run([sys.executable, str(ROOT / "tools" / "build.py")])
        run([sys.executable, str(ROOT / "tools" / "build.py"), "--check"])
        run(["node", "--check", str(ROOT / "app.js")])
        run(["node", "--check", str(ROOT / "sw.js")])
    except SystemExit:
        for path, content in backups.items():
            path.write_bytes(content)
        fail("构建失败，已还原 version.json / app.js / index.html / sw.js")
    except Exception as exc:
        for path, content in backups.items():
            path.write_bytes(content)
        fail("构建异常，已还原：" + repr(exc))
    log("  构建完成，语法检查通过")
    return new


def s4_manifest(version: dict) -> None:
    log("[S4] 图片哈希")
    run([sys.executable, str(ROOT / "tools" / "image_manifest.py"), "--check"])


def s5_commit(new: dict) -> str:
    log("[S5] 提交")
    git("add", "-A")
    if git("diff", "--cached", "--quiet", check=False).returncode == 0:
        fail("构建后没有产生任何改动")
    message = (
        f"release: {new['version']} (rev {new['rev']})\n\n"
        f"- dataTag: {new['dataTag']}\n"
        "- generated by tools/release.py\n"
    )
    git(
        "-c",
        "user.name=hangxi-12",
        "-c",
        "user.email=hangxi-12@users.noreply.github.com",
        "commit",
        "-m",
        message,
    )
    commit = git("rev-parse", "HEAD").stdout.strip()
    log(f"  提交 {commit[:7]}")
    return commit


def s6_push() -> None:
    log("[S6] push")
    result = git("push", "origin", "main", check=False, timeout=240)
    if result.returncode != 0:
        fail("commit 已生成但 push 失败；检查网络后运行 git push origin main")


def fetch_json(url: str) -> dict | None:
    request = urllib.request.Request(
        url,
        headers={
            "Cache-Control": "no-cache",
            "Pragma": "no-cache",
            "User-Agent": "medguide-release/1.0",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=15) as response:
            return json.loads(response.read().decode("utf-8"))
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError):
        return None


def s7_pages(version: dict) -> None:
    log("[S7] 等 Pages 部署（轮询 version.json）")
    started = time.time()
    while time.time() - started < PAGES_TIMEOUT:
        url = f"{SITE}/version.json?cb={int(time.time() * 1000)}"
        data = fetch_json(url)
        if data and data.get("version") == version["version"] and data.get("rev") == version["rev"]:
            log(f"  已上线，用时 {time.time() - started:.0f}s")
            return
        time.sleep(5)
    fail(f"{PAGES_TIMEOUT}s 内线上 version.json 未变成 {version['version']} rev={version['rev']}")


def head_one(path: str) -> tuple[str, int | None, str]:
    url_path = SITE_PATH + "/" + urllib.parse.quote(path, safe="/")
    last_error = ""
    for attempt in range(3):
        connection = getattr(_TLS, "connection", None)
        try:
            if connection is None:
                connection = http.client.HTTPSConnection(SITE_HOST, timeout=15)
                _TLS.connection = connection
            connection.request(
                "HEAD", url_path, headers={"User-Agent": "medguide-release/1.0"}
            )
            response = connection.getresponse()
            response.read()
            if response.status == 404:
                return path, 404, "404"
            if response.status == 200:
                return path, 200, ""
            last_error = f"HTTP {response.status}"
        except Exception as exc:
            last_error = f"{type(exc).__name__}: {exc}"
            try:
                if connection is not None:
                    connection.close()
            except Exception:
                pass
            _TLS.connection = None
        time.sleep(0.4 + attempt)
    return path, None, last_error


def s8_head() -> None:
    log("[S8] 全量 HEAD 校验")
    files = [
        item
        for item in git("ls-files", "-z", quiet=True).stdout.split("\0")
        if item and not item.startswith(".git")
    ]
    log(f"  仓库文件 {len(files)} 个")
    failures: list[str] = []
    done = 0
    started = time.time()
    with concurrent.futures.ThreadPoolExecutor(max_workers=HEAD_WORKERS) as pool:
        for path, status, error in pool.map(head_one, files):
            done += 1
            if done % 250 == 0:
                log(f"  已检查 {done}/{len(files)}")
            if status != 200:
                failures.append(f"{path} → {status or error}")
    if failures:
        for item in failures[:20]:
            print("  " + item, file=sys.stderr)
        fail(f"{len(failures)} 个文件 HEAD 不是 200")
    log(f"  全部 200，用时 {time.time() - started:.0f}s")


def s9_screenshot(version: dict) -> None:
    log("[S9] 抽样截图")
    SCREENSHOT_DIR.mkdir(parents=True, exist_ok=True)
    result = subprocess.run(
        [
            "node",
            str(ROOT / "tools" / "screenshot.mjs"),
            "--base",
            SITE + "/",
            "--out",
            str(SCREENSHOT_DIR),
            "--version",
            version["version"],
        ],
        cwd=str(ROOT),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=180,
    )
    if result.stdout:
        print(result.stdout.rstrip(), flush=True)
    if result.stderr:
        print(result.stderr.rstrip(), file=sys.stderr, flush=True)
    if result.returncode != 0:
        log("  [警告] 截图失败，不影响发布，可稍后单独重跑")
        return
    log(f"  截图目录 {SCREENSHOT_DIR}")


def s10_tag(version: dict) -> None:
    log("[S10] 打 tag")
    tag = version["version"]
    exists = git("tag", "--list", tag).stdout.strip()
    if exists:
        log(f"  tag {tag} 已存在，跳过")
        return
    git("-c", "user.name=hangxi-12", "-c", "user.email=hangxi-12@users.noreply.github.com", "tag", "-a", tag, "-m", f"release {tag} rev {version['rev']}")
    result = git("push", "origin", f"refs/tags/{tag}", check=False, timeout=120)
    if result.returncode != 0:
        log(f"  [警告] tag {tag} 已打但未推送；网络恢复后运行 git push origin {tag}")
        return
    log(f"  tag {tag} 已推送")


def main() -> None:
    parser = argparse.ArgumentParser(description="用药说明站点发版")
    parser.add_argument("--dry-run", action="store_true", help="只构建和校验，不提交")
    parser.add_argument("--verify-only", action="store_true", help="从线上校验继续 S7–S10")
    parser.add_argument("--version", help="指定版本号，如 v1.31.4")
    parser.add_argument("--rev", type=int, help="指定 rev")
    args = parser.parse_args()

    if args.verify_only:
        version = load_version()
        s7_pages(version)
        s8_head()
        s9_screenshot(version)
        s10_tag(version)
        log(f"[release] 校验完成：{version['version']} rev={version['rev']}")
        return

    current = s1_preflight()
    s2_data(current)
    new = s3_build(current, args)
    try:
        s4_manifest(new)
    finally:
        if args.dry_run:
            log("[dry-run] 还原工作区")
            git("checkout", "--", "app.js", "index.html", "sw.js", "version.json")
            log("[dry-run] 已还原")

    if args.dry_run:
        log("[dry-run] 构建与校验通过，不提交")
        return

    commit = s5_commit(new)
    s6_push()
    s7_pages(new)
    s8_head()
    s9_screenshot(new)
    s10_tag(new)
    log(
        f"[release] 完成：{new['version']} rev={new['rev']} "
        f"commit={commit[:7]} {SITE}/"
    )


if __name__ == "__main__":
    main()
