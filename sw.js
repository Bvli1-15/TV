// SPDX-License-Identifier: AGPL-3.0-or-later
// 由 tools/update.py 生成，不要直接改根目录的 sw.js，改 tools/sw.js
// 把网页本身存在手机里：打开时直接用存好的，不等网络；有新版在后台整套下载，下次打开换上。
const VERSION = '5fe3868f9763';
const FILES = [
  "./",
  "gesture.js",
  "adbreaks.js",
  "personal.js",
  "together.js",
  "icon-180.png",
  "icon-512.png",
  "models/digits.int8.json",
  "vendor/hls.min.js",
  "vendor/iconify-icon.min.js",
  "vendor/icons.js",
  "vendor/mdui.css",
  "vendor/mdui.global.js",
  "vendor/mqtt.min.js",
  "vendor/palette.css",
  "vendor/title-font.woff2"
];
const APP = 'tv-app-' + VERSION;
const FONT = 'tv-font';

self.addEventListener('install', e => {
  // 有一个下载失败就整套不要，继续用旧的
  e.waitUntil(caches.open(APP).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(names =>
    Promise.all(names.filter(n => n.startsWith('tv-app-') && n !== APP).map(n => caches.delete(n)))));
});

const ROOT = new URL('./', self.location).href;
const KNOWN = new Set(FILES.map(f => new URL(f, self.location).href));

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = req.url.split(/[?#]/)[0];

  if (req.mode === 'navigate' && (url === ROOT || url === ROOT + 'index.html')) {
    e.respondWith(caches.open(APP).then(c => c.match(ROOT)).then(r => r || fetch(req)));
  } else if (KNOWN.has(url)) {
    e.respondWith(caches.open(APP).then(c => c.match(url)).then(r => r || fetch(req)));
  } else if (url.startsWith('https://cdn.jsdelivr.net/npm/misans-webfont@')) {
    // 用 cors 方式取，才看得出是不是真的成功，失败的不存
    e.respondWith(caches.open(FONT).then(c => c.match(req.url).then(hit => hit ||
      fetch(req.url, { mode: 'cors', credentials: 'omit' }).then(r => {
        if (r.ok) c.put(req.url, r.clone());
        return r;
      }))));
  }
  // 其余的（搜索、海报、视频）一律不插手
});
