#!/usr/bin/env python3
"""整棵回滚：git checkout <good> -- . 的等价安全版，并自动 bump 新 rev / CACHE_NAME。

硬约束：
  - 只接受干净工作区与 main 分支；
  - 回滚整棵树（git read-tree --reset），不挑文件；
  - 回滚后 rev 必须比当前和目标的 rev 都大，CACHE_NAME 随 build.py 一起换新；
  - 改了主数据却没换 dataTag 的树，build/manifest 校验不通过就不发。

用法：
  python tools/rollback.py --to v1.31.3 --dry-run
  python tools/rollback.py --to v1.31.3 --reason "线上白屏"
"""

from __future__ import annotations

import argparse
import json
import shutil
import sys
import tempfile
from pathlib import Path

import release as rel

ROOT = rel.ROOT


def version_at(ref: str) -> dict:
    result = rel.git("show", f"{ref}:version.json", check=False, quiet=True)
    if result.returncode != 0:
        rel.fail(f"{ref} 里没有 version.json，不能作为回滚点（先用 tools/release.py 发过版）")
    try:
        data = json.loads(result.stdout)
    except json.JSONDecodeError:
        rel.fail(f"{ref}:version.json 不是合法 JSON")
    if set(data) != {"version", "rev", "dataTag"}:
        rel.fail(f"{ref}:version.json 字段不完整")
    return data


def plan(current: dict, target: dict) -> dict:
    new_rev = max(current["rev"], target["rev"]) + 1
    higher = max(
        (current["version"], target["version"]),
        key=rel.semver_tuple,
    )
    return {
        "version": rel.bump_patch(higher),
        "rev": new_rev,
        "dataTag": target["dataTag"],
    }


def dry_run(ref: str, new: dict) -> None:
    rel.log(f"[rollback] dry-run：在临时 worktree 里还原 {ref} 并构建")
    temp = Path(tempfile.mkdtemp(prefix="medguide-rollback-"))
    worktree = temp / "tree"
    added = False
    try:
        rel.git("worktree", "add", "--detach", str(worktree), ref, quiet=True)
        added = True
        if not (worktree / "tools" / "build.py").exists():
            shutil.copytree(ROOT / "tools", worktree / "tools")
            rel.log("  目标版本没有 tools/，已从当前仓库临时注入（仅演练）")
        (worktree / "version.json").write_text(
            json.dumps(new, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
            newline="\n",
        )
        rel.run(
            [sys.executable, str(worktree / "tools" / "build.py")],
            cwd=worktree,
        )
        rel.run(
            [sys.executable, str(worktree / "tools" / "build.py"), "--check"],
            cwd=worktree,
        )
        rel.run(["node", "--check", str(worktree / "app.js")], cwd=worktree)
        rel.run(["node", "--check", str(worktree / "sw.js")], cwd=worktree)
        manifest = worktree / "data" / "image-manifest.sha256"
        if manifest.exists():
            rel.run(
                [sys.executable, str(worktree / "tools" / "image_manifest.py"), "--check"],
                cwd=worktree,
            )
        else:
            rel.log("  [警告] 目标版本没有图片哈希清单，跳过 S4（仅演练）")
        rel.log(
            f"[rollback] dry-run 通过：{new['version']} rev={new['rev']} "
            f"dataTag={new['dataTag']}"
        )
    finally:
        if added:
            rel.git("worktree", "remove", "--force", str(worktree), check=False, quiet=True)
        shutil.rmtree(temp, ignore_errors=True)


def restore_head() -> None:
    rel.git("read-tree", "-u", "--reset", "HEAD", check=False, quiet=True)
    rel.git("checkout", "--", ".", check=False, quiet=True)


def main() -> None:
    parser = argparse.ArgumentParser(description="整棵回滚到某个版本")
    parser.add_argument("--to", required=True, help="目标 commit / tag")
    parser.add_argument("--reason", default="", help="回滚原因，写进提交信息")
    parser.add_argument("--dry-run", action="store_true", help="只在临时 worktree 演练")
    parser.add_argument("--yes", action="store_true", help="跳过交互确认")
    args = parser.parse_args()

    current = rel.s1_preflight()
    target = version_at(args.to)
    new = plan(current, target)
    rel.log(
        f"[rollback] 目标 {args.to}：{target['version']} rev={target['rev']} → "
        f"新发 {new['version']} rev={new['rev']} dataTag={new['dataTag']}"
    )
    if args.dry_run:
        dry_run(args.to, new)
        return

    if not args.yes:
        print(
            "即将整棵树回滚并用新 rev 重新发版。确认请输入 ROLLBACK：",
            end="",
            flush=True,
        )
        if input().strip() != "ROLLBACK":
            rel.fail("用户取消")

    ref_commit = rel.git("rev-parse", args.to, quiet=True).stdout.strip()
    try:
        rel.log("[rollback] 整棵恢复目标树")
        rel.git("read-tree", "-u", "--reset", ref_commit)
        if not (ROOT / "tools" / "build.py").exists():
            rel.fail(
                "目标树没有 tools/build.py，无法自动 bump 新 rev；"
                "请选一个带发版工具的版本，或按旧流程手工回滚"
            )
        rel.write_version(new)
        rel.run([sys.executable, str(ROOT / "tools" / "build.py")])
        rel.run([sys.executable, str(ROOT / "tools" / "build.py"), "--check"])
        rel.run(["node", "--check", str(ROOT / "app.js")])
        rel.run(["node", "--check", str(ROOT / "sw.js")])
        rel.run([sys.executable, str(ROOT / "tools" / "image_manifest.py"), "--check"])
    except SystemExit:
        restore_head()
        rel.fail("回滚构建失败，已恢复到回滚前的 HEAD")
    except Exception as exc:
        restore_head()
        rel.fail("回滚异常，已恢复：" + repr(exc))

    rel.git("add", "-A")
    if rel.git("diff", "--cached", "--quiet", check=False).returncode == 0:
        rel.fail("回滚后没有任何改动")
    message = (
        f"rollback: {new['version']} (rev {new['rev']})\n\n"
        f"- back to {args.to} ({target['version']})\n"
        f"- dataTag: {new['dataTag']}\n"
        f"- reason: {args.reason or '未填写'}\n"
    )
    rel.git(
        "-c",
        "user.name=hangxi-12",
        "-c",
        "user.email=hangxi-12@users.noreply.github.com",
        "commit",
        "-m",
        message,
    )
    commit = rel.git("rev-parse", "HEAD", quiet=True).stdout.strip()
    rel.log(f"[rollback] 提交 {commit[:7]}")
    rel.s6_push()
    rel.s7_pages(new)
    rel.s8_head()
    rel.s9_screenshot(new)
    rel.s10_tag(new)
    rel.log(
        f"[rollback] 完成：{new['version']} rev={new['rev']} "
        f"commit={commit[:7]} {rel.SITE}/"
    )


if __name__ == "__main__":
    main()
