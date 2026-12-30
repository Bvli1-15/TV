# 说明

这是 [tvbox-web](https://github.com/silverbullet-liang/tvbox-web) 的修改版，给 iPhone 主屏幕用。许可证是 AGPL-3.0，原作者的版权声明和 `LICENSE` 要保留。

网址：`https://<用户名>.github.io/TV/`，在 Safari 里“添加到主屏幕”后打开，没有网址栏。

## 改了什么

| 内容 | 位置 |
|---|---|
| 全屏暂停时点空白处只看画面，再点一下按钮回来，连点两下继续放 | `tools/add-before-body-end.html` 的 `clean()` |
| 手势：两侧长按 1 秒 2 倍速，下滑锁 2 倍，上滑锁 3 倍，再长按一次解锁；左侧上下滑亮度；左右滑调进度，中间小框先显示那一刻的画面（另开一个静音的 hls.js，最低画质，松手才跳）；控制栏的倍速数字跟着变。设置里的“手势控制”管这些手势的开关（原版那个开关是空的） | `gesture.js`，开头有可调的数字 |
| 主屏幕全屏、让开顶部时间栏（iOS 26 会少算一截高度，底下空一条） | `tools/add-before-body-end.html` 和 `tools/update.py` 里的 `HEAD_META` |
| 缓冲：先存 120 秒（原版 40 秒），上限 300 秒 | `tools/add-before-body-end.html` |
| 零件本地化：hls.js、mdui、iconify 和用到的 lucide 图标（ISC 许可）放进仓库，不从国外网站加载 | `tools/update.py` 里的 `LIBS`、`ICONS`，生成到 `vendor/` |
| 存进手机：打开不等网络，有新版在后台下载，**下次打开才换上** | `tools/sw.js`，生成根目录的 `sw.js` |
| 跳广告：看播放列表，认出硬拼进去的广告段，放到就跳过（有“撤销”）。拿不准就不跳。归“自动跳过广告”开关管 | `adbreaks.js`，开头 `RULE` 是判断标准 |
| 跳广告的模型和运行库也存了一份，原项目没了也能下 | `models/`、`vendor/ort/` |
| 首页历史记录铺开，一排三部，最多 60 部 | 样式在 `tools/add-before-body-end.html`，数量在 `tools/update.py` |
| 首页只留历史记录（热门推荐、为你推荐、收藏都不显示） | `tools/update.py` 里改两处，`tools/add-before-body-end.html` 里藏掉 |
| 配色：浅色是白底、浅灰、深灰（没有纯黑，零饱和），深色是阴天的灰。**封面保持原色，不要加滤镜** | `tools/palette.css` |
| 右上角只留收藏 | `tools/add-before-body-end.html` |
| 外观与语言里换桌面图标、首页背景、收藏背景（后两个共用一个图库）：换过的都留着，长按删除。图只存在手机里；导出备份时一起带上 | `personal.js`，样式在 `tools/add-before-body-end.html` |
| 换图标的走法：iPhone 只在“添加到主屏幕”时读图标，所以带着图和观看记录跳到 Safari（都在网址 # 后面），重新添加，新图标第一次打开时把记录放回去 | `personal.js`；开头换图标那几行在 `tools/update.py` 的 `HEAD_META` |
| 提前存 2 分钟，不听 iPhone 的喊停（它只让存 10～30 秒），但刚打开、换集、跳进度后的头 3 秒听它的；卡在跳转中两秒会自己再挪一下；加载画面只在真卡住一秒以上才弹 | `tools/add-before-body-end.html` 里的 `pauseBuffering`、`startLoading` |
| 竖屏点一下画面只叫出按钮，连点两下才暂停（跟横屏一样） | `tools/add-before-body-end.html` 里的 `isLandscape` |
| 一起看：私密房间、同步播放、聊天。换掉了原版按影片分的公开房间（不建房间就不连服务器），只留它的聊天界面 | `together.js`，样式在 `tools/add-before-body-end.html`；测试是 `tools/check-room.js`（两个浏览器当两个人，设 `TV_SERVERS=ws://…` 可以连本地服务器） |
| 一起看的入口：首页右上角收藏旁边（`#tvGate`）、播放页片名旁边（`#tvDoor`）；不放片也能先建房间 | `together.js` |
| 横屏聊天：全屏时左边放片、右边聊天，不退全屏。方向锁开着时画面是网页自己转的，键盘仍从手机窄边出来，打字时聊天栏换成贴着键盘的一条、消息浮在画面上；方向锁关着就真的横过来，键盘也是横的 | `together.js` 的 `applyFsLayout` 那一段 |
| 聊天排版：朋友的名字在头像下面，时间在气泡旁边，自己的气泡里一个对号是发出去、两个是看过了；连着说的算一段，隔五分钟另起 | `together.js` 的 `wtRenderMessages`，样式在 `tools/add-before-body-end.html` |
| 一起看的规矩：钥匙只在邀请链接的 # 后面；经过公共服务器的内容全部加密；谁都能控制；一个人卡住，另一个等，最多 25 秒；播放器因为网速慢自己停下的不算人按的暂停 | `together.js` 开头的数字可调 |
| 修原版的毛病：mp4 这类整段的影片，拖完进度会被拽回上次的位置 | `tools/update.py` 里的“续播” |
| 收藏页跟历史记录一样排：封面、片名、一行小字，左上角留着心 | `tools/update.py` 里的“收藏卡片” |
| 首页没有记录时空着；搜索框压到 44 | `tools/add-before-body-end.html` |
| 原来的图标 | `icon-180.png`（主屏幕）、`icon-512.png` |
| 改过的字（左上角标题 A Shelf of Evenings） | `tools/texts.json` |
| 标题字体 Inter 900（OFL 许可） | `tools/update.py` 里的 `TITLE_FONT`，样式在 `tools/add-before-body-end.html` |
| 主屏幕图标下面的名字 Evenings、时间栏跟页面同色（不写 status-bar-style，用 theme-color） | `tools/update.py` 里的 `HEAD_META`，改了要重新添加图标才生效 |

## 已经定住

用户要求（2026-12-27）：网页停在原项目 v3.5.5 这一版，**不跟原项目的界面和功能更新**，每天只同步片源名单。

- 定住的那份原版：`tools/original/index.html`。片源名单单独放在 `tools/original/sources.json`。
- `models/`、`legal/`、`LICENSE` 也停在同一版。

## 改东西的时候

**不要直接改 `index.html`、`sw.js` 和 `vendor/`**，它们是生成的，直接改的会丢。也不要改 `tools/original/index.html`。

- 改字：在 `tools/texts.json` 里加一条 `["原来的字", "新的字"]`。全文替换，太短的字容易误伤，尽量写长一点。
- 改手势：改 `gesture.js`。
- 改样式：改 `tools/add-before-body-end.html`。

改完跑 `python3 tools/update.py` 重新生成，再跑 `node tools/check.js`。推上去以后也会自动重新生成、测试、上线。用户的手机要重开两次才换上新版。

## 每天同步片源

`.github/workflows/update.yml` 每天北京时间 05:17 左右运行：`tools/sources.py` 从原项目拿片源名单和检测结果 → 有变化就重新生成 → `tools/check.js` 用浏览器测 → 上线。

- 名单只当数据读，逐条核对格式；能搜的少于 5 个、格式变了、原项目没了，都保留旧名单，只在运行记录里留一条提醒。
- 手动同步：仓库的 Actions → 每天同步片源 → Run workflow。
- 连续 60 天没有改动，GitHub 会停掉定时任务，到同一个页面重新开启。

## 想换成原项目的新版时

只有用户明确说要才做：`git clone` 原项目 → `python3 tools/update.py <原项目目录>`。它会换掉定住的那份，再加上所有改动；对不上就停下，旧的不动。只想要某一个功能或修复，就单独搬过来，不用整个换。

## 已知限制

- 换图标用到的 `x-safari-https://` 是苹果没写进文档的办法，哪天失效了，弹窗里还有“复制网址”可用。
- 底下空一条（iOS 26，WebKit 301108/313800）：整页比屏幕高出 1 点、并且一直保持，它才给足高度（刚好一样高不行，撤掉就缩回去）。放开滚动在 `HEAD_META`，撑高在 `settle()`；撑不开时加 `tv-short`，首页背景图渐变成那一条的颜色。那一条只能填 html 的底色，画不了图。
- iPhone 不让网页改音量大小，音量手势试过没用，已经删掉。大小按侧边键。
- 网页改不了手机屏幕亮度，左侧滑的是画面明暗。
