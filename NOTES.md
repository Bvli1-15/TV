# 说明

这是 [tvbox-web](https://github.com/silverbullet-liang/tvbox-web) 的修改版，给 iPhone 主屏幕用。许可证是 AGPL-3.0，原作者的版权声明和 `LICENSE` 要保留。

网址：`https://<用户名>.github.io/TV/`，在 Safari 里“添加到主屏幕”后打开，没有网址栏。

## 改了什么

| 内容 | 位置 |
|---|---|
| 手势：两侧长按 3 秒 2 倍速，下滑锁 2 倍，上滑锁 3 倍，再长按一次解锁；左侧上下滑亮度，右侧上下滑音量 | `gesture.js`，开头有可调的数字 |
| 主屏幕全屏、顶部时间栏留位 | `tools/add-before-body-end.html` 和 `tools/update.py` 里的 `HEAD_META` |
| 缓冲：先存 120 秒（原版 40 秒），上限 300 秒 | `tools/add-before-body-end.html` |
| 图标 | `icon-180.png`（主屏幕）、`icon-512.png` |
| 改过的字 | `tools/texts.json` |

## 改东西的时候

**不要直接改 `index.html`**，它每次更新都会从原版重新生成，直接改的会丢。

- 改字：在 `tools/texts.json` 里加一条 `["原来的字", "新的字"]`。全文替换，太短的字容易误伤，尽量写长一点。
- 改手势：改 `gesture.js`。
- 改样式：改 `tools/add-before-body-end.html`。

改完 `tools/` 里的东西推上去，会自动重新生成、测试、上线。

## 自动更新

`.github/workflows/update.yml` 每天北京时间 05:17 左右运行：拿原项目最新版 → `tools/update.py` 加上改动 → `tools/check.js` 用浏览器测 → 上线。中间任何一步失败，线上保持旧版。

- 手动更新：仓库的 Actions → 自动更新 → Run workflow。
- 连续 60 天没有改动，GitHub 会停掉定时任务，到同一个页面重新开启。
- 更新后有问题：退回上一个提交，再看是哪一步要改。

## 已知限制

- iPhone 不让网页改音量大小。m3u8 片源多半只能静音和恢复，大小按侧边键。
- 网页改不了手机屏幕亮度，左侧滑的是画面明暗。
