#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
"""重新生成网页。

python3 tools/update.py                  平时用：从定住的原版（tools/original/）加上我们的改动
python3 tools/update.py <原项目目录>      想换成原项目新版时才用：换掉定住的那份，再重新生成

任何一步对不上就报错退出，旧的保持不动。
"""
import hashlib
import io
import json
import re
import shutil
import sys
import tarfile
import urllib.request
from pathlib import Path

import sources

ROOT = Path(__file__).resolve().parent.parent
TOOLS = ROOT / "tools"
ORIGINAL = TOOLS / "original" / "index.html"
ORIGIN = "https://github.com/silverbullet-liang/tvbox-web"

# 手势依赖原网页里的这些东西，少一个就说明原版结构变了
NEEDED = [
    'id="playerOverlay"', 'id="videoEl"', 'id="videoWrap"', 'id="btnFullscreen"',
    'id="btnWatchTogether"', "webkitEnterFullscreen", "function mediaAudio(",
    "var _mediaAudio=", "fs-mode", "function applyFsLayout(){", "function clearFsLayout(){", "function switchPage(page){", "function openAllFav(){", 'id="btnFavTop"', 'id="contentArea"',
    'id="btnSpeed"', "vidSpeed=1", "speed-item",
    "function collectBackupPayload(", "function decryptBackup(", "function importAllData(",
    "function collectProjectLocalStorage(", "function restoreLocalStorage(", "function gzipCompress(",
    "function wtConfirm(", 'id="uiFontOptions"', 'id="pageHome"', "player-open",
    "hlsInst=null", "function adShowUndo(from,to){", "adS.disabledEp",
]
COPY_FILES = ["LICENSE", "status/status.json"]
COPY_DIRS = ["legal", "models"]

# 原版从国外网站加载的零件，改成放在自己仓库里。版本号跟着原版走
JSDELIVR = r"https://cdn\.jsdelivr\.net/npm/"
LIBS = [
    # npm 包名, 包里的文件, 放到哪里, 原版里的标签（第 1 组是版本号）, 换成的标签
    ("hls.js", "dist/hls.min.js", "vendor/hls.min.js",
     r'<script src="' + JSDELIVR + r'hls\.js@([\d.]+)/dist/hls\.min\.js"[^>]*></script>',
     '<script src="vendor/hls.min.js"></script>'),
    ("mdui", "mdui.css", "vendor/mdui.css",
     r'<link rel="stylesheet" href="' + JSDELIVR + r'mdui@([\d.]+)/mdui\.css"[^>]*>',
     '<link rel="stylesheet" href="vendor/mdui.css">'),
    ("mdui", "mdui.global.js", "vendor/mdui.global.js",
     r'<script defer src="' + JSDELIVR + r'mdui@([\d.]+)/mdui\.global\.js"[^>]*></script>',
     '<script defer src="vendor/mdui.global.js"></script>'),
    ("iconify-icon", "dist/iconify-icon.min.js", "vendor/iconify-icon.min.js",
     r'<script src="https://code\.iconify\.design/iconify-icon/([\d.]+)/iconify-icon\.min\.js"></script>',
     '<script src="vendor/icons.js"></script>\n<script src="vendor/iconify-icon.min.js"></script>'),
]
ICONS = ("@iconify-json/lucide", "1.2.169")
# 左上角标题的字体：Inter 最粗的一档（OFL 许可）
CHAT = ("mqtt", "5.18.1")  # 一起看用的消息组件，together.js 按需加载
TITLE_FONT = ("@fontsource/inter", "6.0.0", "files/inter-latin-900-normal.woff2")

HEAD_META = """<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<!-- 不写 status-bar-style：这样时间栏跟着页面颜色走，字自动变黑变白。添加图标那一刻才读，改了要重新添加 -->
<meta name="theme-color" content="#FFFFFF" media="(prefers-color-scheme:light)">
<meta name="theme-color" content="#151619" media="(prefers-color-scheme:dark)">
<meta name="apple-mobile-web-app-title" content="Evenings">
<link rel="apple-touch-icon" sizes="180x180" href="icon-180.png">
<script>
/* 换桌面图标：图放在网址 # 后面带过来，要赶在 Safari 读图标之前换上（见 personal.js） */
(function(){var m=/[#&]icon=([\\w-]+)/.exec(location.hash);if(m)document.querySelector('link[rel="apple-touch-icon"]').href="data:image/jpeg;base64,"+m[1].replace(/-/g,"+").replace(/_/g,"/");
/* 从 …/index 打开是为了绕开 Safari 里存着的旧版；打开后换回正常网址，图标记住的才是它 */
if(/\\/index$/.test(location.pathname))history.replaceState(null,"",location.pathname.slice(0,-5)+location.search+location.hash);})();
/* 首页有背景图时，图读出来之前先用它的颜色垫着，免得白一下 */
(function(){try{var e=JSON.parse(localStorage.getItem("tv_edge")),r=document.documentElement;
if(+localStorage.getItem("tv_bg")&&e){r.classList.add("tv-has-bg","tv-home");if(e.dark)r.classList.add("tv-bg-dark");if(e.soft)r.classList.add("tv-bg-soft");r.dataset.head=e.head;["head","foot","veil"].forEach(function(k){if(e[k])r.style.setProperty("--tv-"+k,e[k]);});}}catch(x){}})();
</script>
<style>
/* iOS 26 的主屏幕网页，内容比屏幕矮就少给一截（正好是时间栏的高度），底下空一条，什么都画不上去。
   整页要比屏幕高出 1 点它才给足，刚好一样高没用（2026-12-27 在用户手机上录屏对出来的），撤掉又会缩回去。
   所以一直撑着，见 add-before-body-end.html 里的 settle()。原版锁死了整页滚动，锁着撑不开，这里放开 */
@media (display-mode:standalone){html:not(.tv-short){min-height:min(calc(100lvh + 1px),calc(100% + env(safe-area-inset-top,0px)*1.02));overflow:hidden auto!important;overscroll-behavior:none}}
</style>"""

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


def npm(package, version):
    """下载一个 npm 包，返回 {包内路径: 内容}。"""
    url = f"https://registry.npmjs.org/{package}/-/{package.split('/')[-1]}-{version}.tgz"
    with urllib.request.urlopen(url, timeout=120) as response:
        data = response.read()
    files = {}
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as tar:
        for member in tar.getmembers():
            if member.isfile():
                files[member.name.split("/", 1)[1]] = tar.extractfile(member).read()
    return files


def pick_icons(html, data):
    """从整套图标里挑出网页用到的，省得每次去国外网站取。"""
    icons, aliases = data["icons"], data.get("aliases", {})
    names = set(re.findall(r"lucide:([a-z0-9-]+)", html))
    # 有些图标名是拼出来的，凡是引号里正好是图标名的都带上
    names |= {n for n in re.findall(r"""["'`]([a-z][a-z0-9-]{1,40})["'`]""", html) if n in icons or n in aliases}
    out = {"prefix": "lucide", "icons": {}, "aliases": {},
           "width": data.get("width", 24), "height": data.get("height", 24)}
    for name in sorted(names):
        while name in aliases:
            out["aliases"][name] = aliases[name]
            name = aliases[name]["parent"]
        if name in icons:
            out["icons"][name] = icons[name]
        else:
            print(f"提醒：图标 {name} 不在图标包里")
    return "window.IconifyPreload=[" + json.dumps(out, ensure_ascii=False, separators=(",", ":"), sort_keys=True) + "];\n"


def localize(html):
    """把国外的零件换成本地文件，返回 (新网页, {路径: 内容})。"""
    files, packages = {}, {}
    for package, inside, target, pattern, tag in LIBS:
        found = re.findall(pattern, html)
        if len(found) != 1:
            die(f"原版加载 {package} 的写法变了")
        key = (package, found[0])
        packages.setdefault(key, None)
        packages[key] = packages[key] or npm(*key)
        if inside not in packages[key]:
            die(f"{package} {found[0]} 里没有 {inside}")
        files[target] = packages[key][inside]
        html = once(html, pattern, lambda m, t=tag: t, package)

    packages[ICONS] = npm(*ICONS)
    files["vendor/icons.js"] = pick_icons(html + "".join((ROOT / js).read_text("utf8") for js in ("personal.js", "together.js")), json.loads(packages[ICONS]["icons.json"])).encode("utf8")
    files["vendor/palette.css"] = (TOOLS / "palette.css").read_bytes()
    html = once(html, r"</head>", lambda m: '<link rel="stylesheet" href="vendor/palette.css">\n</head>', "网页开头")
    files["vendor/mqtt.min.js"] = packages.setdefault(CHAT, npm(*CHAT))["dist/mqtt.min.js"]
    font = packages[TITLE_FONT[:2]] = npm(*TITLE_FONT[:2])
    files["vendor/title-font.woff2"] = font[TITLE_FONT[2]]
    for (package, version), content in packages.items():
        for name, data in content.items():
            if re.fullmatch(r"(?i)licen[sc]e(\.\w+)?", name):
                files[f"vendor/licenses/{package.split('/')[-1]}.txt"] = data

    # 跳广告模型版的运行库（ONNX Runtime，MIT 许可）和模型：先用自己仓库里的，没有再去别处
    base = JSDELIVR + r"onnxruntime-web@([\d.]+)/dist/"
    found = re.findall('"' + base + r'ort\.min\.js"', html)
    if len(found) != 1:
        die("原版加载 onnxruntime-web 的写法变了")
    ort = npm("onnxruntime-web", found[0])
    files["vendor/ort/ort.min.js"] = ort["dist/ort.min.js"]
    files["vendor/ort/ort-wasm.wasm"] = ort["dist/ort-wasm.wasm"]
    files["vendor/licenses/onnxruntime-web.txt"] = (TOOLS / "onnxruntime-LICENSE.txt").read_bytes()
    html = once(html, '"' + base + r'ort\.min\.js"', lambda m: '"vendor/ort/ort.min.js"', "ort")
    html = once(html, 'wasmPaths="' + base + '"', lambda m: 'wasmPaths=new URL("vendor/ort/",document.baseURI).href', "ort wasm")
    html = once(html, r"const AD_MODEL_BASES=\[\n", lambda m: m[0] + '  ["local","./"],\n', "模型列表地址")
    html = once(html, r"const AD_DL_BASES=\[\n", lambda m: m[0] + '  ["local","./",""],\n', "模型下载地址")

    # 字体不影响使用，投屏脚本 iPhone 用不上：都改成不挡着网页打开
    html = once(html, r'<link rel="stylesheet" (href="' + JSDELIVR + r'misans-webfont@[^"]+")>',
                lambda m: f'<link rel="stylesheet" {m[1]} media="print" onload="this.media=\'all\'">', "字体")
    html = once(html, r'<script (src="https://www\.gstatic\.com/cv/js/sender/[^"]+")></script>',
                lambda m: f"<script async {m[1]}></script>", "投屏脚本")
    left = re.findall(r'<script src="https?://[^"]+"', html)
    if left:
        die(f"还有会挡住打开的国外脚本：{left}")
    return html, files


def service_worker():
    files = ["./", "gesture.js", "adbreaks.js", "personal.js", "together.js", "icon-180.png", "icon-512.png", "models/digits.int8.json"]
    files += sorted(p.relative_to(ROOT).as_posix() for p in (ROOT / "vendor").glob("*.*"))
    digest = hashlib.sha256((TOOLS / "sw.js").read_bytes())
    for name in files:
        digest.update(name.encode() + b"\0" + (ROOT / ("index.html" if name == "./" else name)).read_bytes())
    return ((TOOLS / "sw.js").read_text("utf8").replace("__VERSION__", digest.hexdigest()[:12])
            .replace("__FILES__", json.dumps(files, indent=2)))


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

    # 首页只留历史记录：不去取推荐，收藏从右上角的心进
    html = once(html, r"async function loadHomeFeed\(force\)\{", lambda m: m[0] + "return;", "首页推荐")
    html = once(html, r"if\(!hasHistory&&!hasFav\)\{", lambda m: "if(!hasHistory){", "首页空白提示")

    html = once(html, r"const HOME_PREVIEW_COUNT=\d+;", lambda m: "const HOME_PREVIEW_COUNT=60;", "首页显示多少部")

    # 原版的毛病：整段的影片（mp4 等）每次拖完进度都会再“从上次的位置继续”一遍，把人拽回去。只该在刚打开时做一次
    html = once(html, r"videoEl\.oncanplay=canPlay;", lambda m: "videoEl.oncanplay=()=>{videoEl.oncanplay=null;canPlay();};", "续播")

    # 收藏页用历史记录那种小卡片，左上角的心留着
    html = once(html, r'favorites\.forEach\(it=>grid\.appendChild\(createCard\(it,"lg"\)\)\);', lambda m: (
        'favorites.forEach(it=>{const card=createCard(it,"sm"),heart=document.createElement("button");'
        'heart.className="heart-btn active";heart.setAttribute("aria-label","取消收藏");heart.innerHTML=iconTag("heart",16);'
        'heart.addEventListener("click",e=>toggleFav(it,e));'
        'card.querySelector(".card-img").appendChild(heart);grid.appendChild(card);});'), "收藏卡片")

    for old, new in json.loads((TOOLS / "texts.json").read_text("utf8")):
        if old in html:
            html = html.replace(old, new)
        else:
            print(f"提醒：原版里已经没有「{old}」，这条改字跳过")

    html, files = localize(html)
    end = html.rindex("</body>")
    html = html[:end] + (TOOLS / "add-before-body-end.html").read_text("utf8") + html[end:]
    return html, files


def main():
    if len(sys.argv) > 2:
        die("用法 python3 tools/update.py [原项目目录]")
    src = Path(sys.argv[1]) if len(sys.argv) == 2 else None
    original = (src / "index.html" if src else ORIGINAL).read_text("utf8")
    try:
        names = sources.read(original) if src else json.loads(sources.LIST.read_text("utf8"))
        html, files = build(sources.put(original, names))
    except ValueError as error:
        die(str(error))
    for name in COPY_FILES + COPY_DIRS if src else []:
        if not (src / name).exists():
            die(f"原项目里找不到 {name}")

    # 全部检查通过后才开始写文件
    if src:
        ORIGINAL.write_text(original, "utf8")
        sources.save(names)
        for name in COPY_FILES:
            (ROOT / name).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(src / name, ROOT / name)
        for name in COPY_DIRS:
            shutil.rmtree(ROOT / name, ignore_errors=True)
            shutil.copytree(src / name, ROOT / name)
    shutil.rmtree(ROOT / "vendor", ignore_errors=True)
    for name, data in files.items():
        (ROOT / name).parent.mkdir(parents=True, exist_ok=True)
        (ROOT / name).write_bytes(data)
    (ROOT / "index.html").write_text(html, "utf8")
    (ROOT / "sw.js").write_text(service_worker(), "utf8")
    print("合并完成")


if __name__ == "__main__":
    main()
