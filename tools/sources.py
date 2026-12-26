#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
"""只从原项目同步片源名单和检测结果：python3 tools/sources.py <原项目目录>

网页本身已经定住（tools/original/index.html），不跟着原项目变。
名单是别人写的，所以只当数据读：一条条核对，不合规矩的不要；整份看着不对就保留旧名单，不报错。
"""
import json
import re
import shutil
import sys
from pathlib import Path

TOOLS = Path(__file__).resolve().parent
ROOT = TOOLS.parent
LIST = TOOLS / "original" / "sources.json"
CATS = {"general", "sport", "short", "home"}
FLAGS = {"enabled", "search", "cors", "homeOnly", "jsonp"}
AT_LEAST = 5  # 能搜的片源少于这个数，就当原项目出了问题


def block(html):
    """网页里 const DEFAULT_SOURCES=[ … ]; 那一段的起止位置。"""
    found = re.findall(r"const DEFAULT_SOURCES=\[", html)
    if len(found) != 1:
        raise ValueError(f"片源名单应该有 1 份，实际 {len(found)} 份")
    start = html.index(found[0])
    return start, html.index("\n];", start) + 3


def read(html):
    start, end = block(html)
    text = html[start + len("const DEFAULT_SOURCES="):end - 1]
    # 引号里的原样留着，引号外的去掉注释、给键名补上引号
    pieces = re.split(r'("(?:[^"\\]|\\.)*"|/\*.*?\*/|//[^\n]*)', text, flags=re.S)
    text = "".join(p if p.startswith('"') else "" if p.startswith(("/*", "//"))
                   else re.sub(r"([A-Za-z_]\w*)(\s*:)", r'"\1"\2', p) for p in pieces)
    out, seen = [], set()
    for item in json.loads(re.sub(r",(\s*[\]}])", r"\1", text)):
        good = clean(item)
        if good and good["key"] not in seen:
            seen.add(good["key"])
            out.append(good)
        else:
            print(f"跳过一条不合规矩的片源：{str(item)[:80]}")
    if sum(1 for s in out if s["search"] and s["enabled"]) < AT_LEAST:
        raise ValueError("能搜的片源太少")
    return out


def clean(item):
    if not isinstance(item, dict) or item.get("type", 1) != 1:
        return None
    key, name, api = (item.get(k) for k in ("key", "name", "api"))
    if not (isinstance(key, str) and re.fullmatch(r"\w{1,40}", key, re.A)):
        return None
    if not (isinstance(name, str) and re.fullmatch(r"[^<>&\"'`\\\x00-\x1f]{1,40}", name)):
        return None
    if not (isinstance(api, str) and re.fullmatch(r"https?://[\w.\-:/%?=&]{4,300}", api, re.A)):
        return None
    cat = item.get("cat")
    out = {"key": key, "cat": cat if isinstance(cat, str) and cat in CATS else "general", "name": name, "api": api, "type": 1,
           "enabled": True, "search": True, "cors": False}
    out.update({k: v for k, v in item.items() if k in FLAGS and isinstance(v, bool)})
    return out


def put(html, sources):
    start, end = block(html)
    rows = ",\n".join("  " + json.dumps(s, ensure_ascii=False) for s in sources)
    return html[:start] + "const DEFAULT_SOURCES=[\n" + rows + "\n];" + html[end:]


def save(sources):
    LIST.write_text("[\n" + ",\n".join("  " + json.dumps(s, ensure_ascii=False) for s in sources) + "\n]\n", "utf8")


def main():
    src = Path(sys.argv[1])
    try:
        new, old = read((src / "index.html").read_text("utf8")), json.loads(LIST.read_text("utf8"))
    except (OSError, ValueError) as error:
        print(f"::warning::片源名单这次没同步，继续用旧的：{error}")
    else:
        if new != old:
            before, after = {s["key"]: s for s in old}, {s["key"]: s for s in new}
            for title, keys, book in (("新增", after.keys() - before.keys(), after), ("去掉", before.keys() - after.keys(), before),
                                      ("改了", {k for k in after.keys() & before.keys() if after[k] != before[k]}, after)):
                if keys:
                    print(title + "：" + "、".join(book[k]["name"] for k in sorted(keys)))
            save(new)
        else:
            print("片源名单没有变化")
    try:
        status = src / "status" / "status.json"
        if not isinstance(json.loads(status.read_text("utf8")), dict):
            raise ValueError("格式不对")
        shutil.copyfile(status, ROOT / "status" / "status.json")
    except (OSError, ValueError) as error:
        print(f"::warning::片源检测结果这次没同步：{error}")


if __name__ == "__main__":
    main()
