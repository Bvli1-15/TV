#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
"""把原项目的新版合并进来：python3 tools/update.py <原项目目录>

每次都从原版重新加上我们的改动。任何一步对不上就报错退出，仓库里的旧版保持不动。
"""
import json
import re
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TOOLS = ROOT / "tools"
ORIGIN = "https://github.com/silverbullet-liang/tvbox-web"

# 手势依赖原网页里的这些东西，少一个就说明原版结构变了
NEEDED = [
    'id="playerOverlay"', 'id="videoEl"', 'id="videoWrap"', 'id="btnFullscreen"',
    'id="btnWatchTogether"', "webkitEnterFullscreen", "function mediaAudio(",
    "var _mediaAudio=", "fs-mode",
]
COPY_FILES = ["LICENSE", "models/digits.int8.json", "models/index.json", "status/status.json"]
COPY_DIRS = ["legal"]

HEAD_META = """<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="apple-mobile-web-app-title" content="TV">
<link rel="apple-touch-icon" sizes="180x180" href="icon-180.png">"""

SOURCE_LINK = (
    '<a class="st-item" href="#" id="forkSource" target="_blank" rel="noopener noreferrer">'
    '<div class="left"><iconify-icon icon="lucide:github"></iconify-icon><div>'
    '<div class="t">本修改版源码</div><div class="s">gesture.js 与修改后的 index.html</div></div></div>'
    '<iconify-icon icon="lucide:external-link" style="font-size:20px;color:var(--on-sf-v)"></iconify-icon></a>'
)


def die(message):
    sys.exit("合并停止，旧版保持不动：" + message)


def once(text, pattern, replacement, what):
    """只允许恰好匹配一处，避免改错地方。"""
    found = re.findall(pattern, text)
    if len(found) != 1:
        die(f"{what} 应该有 1 处，实际 {len(found)} 处")
    return re.sub(pattern, lambda m: replacement(m), text, count=1)


def build(html):
    for item in NEEDED:
        if item not in html:
            die(f"原版里找不到 {item}")

    html = once(html, r"  SPDX-License-Identifier: AGPL-3\.0-or-later\n-->",
                lambda m: m[0][:-3] + "\n  本文件是修改版（2026-12-27 起）：加入 gesture.js 手势、主屏幕全屏支持、顶部安全区样式和新图标。\n"
                          f"  原项目：{ORIGIN}\n-->", "版权声明")
    html = once(html, r'<meta name="viewport" content="([^"]*)">',
                lambda m: f'<meta name="viewport" content="{m[1]}, viewport-fit=cover">\n{HEAD_META}', "viewport")
    html = once(html, r'<link rel="icon"[^>]*>',
                lambda m: '<link rel="icon" type="image/png" href="icon-512.png">', "网页图标")
    html = once(html, r'\n( *)<a class="st-item" href="https://github\.com/silverbullet-liang/tvbox-web"',
                lambda m: "\n" + m[1] + SOURCE_LINK + m[0], "源码链接")

    for old, new in json.loads((TOOLS / "texts.json").read_text("utf8")):
        if old in html:
            html = html.replace(old, new)
        else:
            print(f"提醒：原版里已经没有「{old}」，这条改字跳过")

    end = html.rindex("</body>")
    return html[:end] + (TOOLS / "add-before-body-end.html").read_text("utf8") + html[end:]


def main():
    if len(sys.argv) != 2:
        die("用法 python3 tools/update.py <原项目目录>")
    src = Path(sys.argv[1])
    html = build((src / "index.html").read_text("utf8"))
    for name in COPY_FILES + COPY_DIRS:
        if not (src / name).exists():
            die(f"原项目里找不到 {name}")

    # 全部检查通过后才开始写文件
    for name in COPY_FILES:
        (ROOT / name).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(src / name, ROOT / name)
    for name in COPY_DIRS:
        shutil.rmtree(ROOT / name, ignore_errors=True)
        shutil.copytree(src / name, ROOT / name)
    (ROOT / "index.html").write_text(html, "utf8")
    print("合并完成")


if __name__ == "__main__":
    main()
