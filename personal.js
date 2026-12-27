// SPDX-License-Identifier: AGPL-3.0-or-later
// 外观与语言里的“桌面图标”“首页背景”“收藏背景”：从相册选图，换过的都留着，长按删除。
// 图片只存在这台手机里（IndexedDB），不上传。
//
// iPhone 只在“添加到主屏幕”那一刻读图标，网页改不了已经在桌面上的那个。所以换图标是：
// 主屏幕网页 → 带着图和观看记录跳到 Safari（都放在网址 # 后面，不经过网络）→ 重新添加 → 新图标第一次打开时把记录放回去。
(function () {
  'use strict';
  const HOLD_MS = 600;       // 按多久算长按
  const ICON_SIZE = 180;
  const URL_BUDGET = 120000; // 网址里最多带多少个字
  const root = document.documentElement;
  const standalone = navigator.standalone === true || matchMedia('(display-mode:standalone)').matches;
  const hashValue = k => (new RegExp('[#&]' + k + '=([\\w-]+)').exec(location.hash) || [])[1];

  /* ---------- 存图 ---------- */
  const open = () => new Promise((ok, no) => {
    const r = indexedDB.open('tv-personal', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('pics', { keyPath: 'id' });
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error);
  });
  const db = async (mode, run) => {
    const base = await open();
    try {
      return await new Promise((ok, no) => {
        const t = base.transaction('pics', mode), r = run(t.objectStore('pics'));
        t.oncomplete = () => ok(r && r.result);
        t.onerror = t.onabort = () => no(t.error);
      });
    } finally { base.close(); }
  };
  const all = async kind => (await db('readonly', s => s.getAll())).filter(p => !kind || p.kind === kind).sort((a, b) => b.id - a.id);
  const save = pic => db('readwrite', s => s.put(pic));
  const drop = id => db('readwrite', s => s.delete(id));
  const chosen = kind => { try { return +localStorage.getItem('tv_' + kind) || 0; } catch (e) { return 0; } };
  const choose = (kind, id) => { try { localStorage.setItem('tv_' + kind, id); } catch (e) {} };

  /* ---------- 相册里的图 → 裁好的小图 ---------- */
  async function shrink(file, w, h, quality) {
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      const c = document.createElement('canvas'), g = c.getContext('2d');
      const k = Math.max(w / img.naturalWidth, h / img.naturalHeight), dw = img.naturalWidth * k, dh = img.naturalHeight * k;
      c.width = w; c.height = h;
      g.fillStyle = '#D3D4D7'; g.fillRect(0, 0, w, h);
      g.imageSmoothingQuality = 'high';
      g.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
      const data = c.toDataURL('image/jpeg', quality);
      const dot = document.createElement('canvas'), d = dot.getContext('2d');
      dot.width = dot.height = 16;
      d.drawImage(c, 0, 0, 16, 16);
      const px = d.getImageData(0, 0, 16, 16).data;
      let sum = 0;
      for (let i = 0; i < px.length; i += 4) sum += px[i] * .299 + px[i + 1] * .587 + px[i + 2] * .114;
      return { data, dark: sum / 256 < 128 }; // 图暗就用浅色的字
    } finally { URL.revokeObjectURL(url); }
  }

  /* ---------- 首页背景 ---------- */
  // 看图定薄纱：字本来就看得清的地方不盖，图是什么颜色就是什么颜色；太花、太不亮不暗的地方才盖一点。
  // 顺便算出盖好以后最上面和最下面一截的颜色，给时间栏和收边用
  async function edges(pic) {
    const img = new Image(), c = document.createElement('canvas'), g = c.getContext('2d');
    img.src = pic.data;
    await img.decode();
    c.width = 8; c.height = 40;
    g.drawImage(img, 0, 0, 8, 40);
    const tone = pic.dark ? 0 : 255;
    const cells = (y, h) => { const d = g.getImageData(0, y, 8, h).data; return Array.from({ length: 8 * h }, (_, i) => [d[i * 4], d[i * 4 + 1], d[i * 4 + 2]]); };
    // 这一段里最碍事的那些格子有多亮（浅色字怕亮，深色字怕暗）
    const worst = (y, h) => {
      const l = cells(y, h).map(v => (v[0] * .299 + v[1] * .587 + v[2] * .114) / 255).sort((a, b) => a - b);
      return l[Math.floor(l.length * (pic.dark ? .85 : .15))];
    };
    const need = (y, h, most) => {
      const w = worst(y, h), over = pic.dark ? w - .3 : .72 - w;
      return Math.max(0, Math.min(most, over * 1.2));
    };
    const a = [need(0, 6, .6), need(6, 28, .36), need(35, 5, .6)].map(v => +v.toFixed(2));
    const mean = (y, h, alpha) => {
      const all = cells(y, h);
      return '#' + [0, 1, 2].map(k => Math.round(all.reduce((t, v) => t + v[k], 0) / all.length * (1 - alpha) + tone * alpha).toString(16).padStart(2, '0')).join('');
    };
    const rgba = v => `rgba(${tone},${tone},${tone},${v})`;
    return {
      head: mean(0, 2, a[0]), foot: mean(37, 3, a[2]), dark: !!pic.dark,
      veil: `linear-gradient(${rgba(a[0])},${rgba(a[1])} 28%,${rgba(a[1])} 70%,${rgba(a[2])})`,
      soft: !pic.dark && worst(0, 40) > .82 // 几乎是白纸：字用平时的深灰，不用黑
    };
  }
  // 首页和收藏各用各的，图放在同一个图库里
  const SCENES = { bg: 'html.tv-has-bg.tv-has-bg', fav: 'html.tv-has-bg.tv-fav' };
  const sheet = document.head.appendChild(document.createElement('style'));
  const favPage = document.getElementById('allFavOverlay');
  const looks = {};
  async function showBackground() {
    const list = await all('bg');
    let css = '';
    for (const scene in SCENES) {
      const pic = list.find(p => p.id === chosen(scene));
      looks[scene] = pic ? await edges(pic) : null;
      if (pic) css += `${SCENES[scene]}{--tv-pic:url(${pic.data});--tv-h:${Math.max(screen.height, innerHeight)}px}\n`;
    }
    if (looks.bg) try { localStorage.setItem('tv_edge', JSON.stringify(looks.bg)); } catch (e) {}
    // 画在最底层的画布上，这样 iOS 26 底下多出来的那条空白也能铺到
    sheet.textContent = css;
    paint();
  }
  // 看现在停在哪一页，换上那一页的图
  function paint() {
    const fav = favPage.classList.contains('show');
    const look = looks[fav ? 'fav' : 'bg'];
    if (look) {
      for (const k of ['head', 'foot', 'veil']) root.style.setProperty('--tv-' + k, look[k]);
      root.dataset.head = look.head; // 时间栏的颜色
    }
    root.classList.toggle('tv-has-bg', !!look);
    root.classList.toggle('tv-bg-dark', !!look && look.dark);
    root.classList.toggle('tv-bg-soft', !!look && look.soft);
    root.classList.toggle('tv-fav', fav && !!look);
    onHome();
  }
  const onHome = () => root.classList.toggle('tv-home', favPage.classList.contains('show') || document.getElementById('pageHome').classList.contains('active'));
  const turn = switchPage;
  switchPage = function (page) { turn(page); onHome(); };
  onHome();
  // 开着收藏页时点底下的首页、搜索、设置，先把收藏收起来，不然像没反应
  document.querySelector('mdui-navigation-bar').addEventListener('click', e => { if (e.target.closest('mdui-navigation-bar-item')) closeAllFav(); });
  new MutationObserver(paint).observe(favPage, { attributes: true, attributeFilter: ['class'] });

  /* ---------- 把记录带到新图标里 ---------- */
  const b64 = bytes => { let s = ''; for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192)); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
  const unb64 = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  const pack = async o => b64(await gzipCompress(new TextEncoder().encode(JSON.stringify(o))));
  const unpack = async s => JSON.parse(new TextDecoder().decode(await gzipDecompress(unb64(s))));
  const BIG = /^tvbox_(full_index|idx_|asr|subs|adm|src_status)|^tvbox\.adm/; // 能重新生成的大块，不带
  const CORE = ['tvbox_history', 'tvbox_favorites', 'tvbox_sources', 'tvbox_player_settings', 'tvbox_legal_agree', 'tvbox_no_welcome', 'tvbox_hist_limit'];

  async function moveLink(pic) {
    const every = collectProjectLocalStorage(), some = {}, core = {};
    for (const k in every) if (!BIG.test(k)) some[k] = every[k];
    for (const k of CORE) if (k in every) core[k] = every[k];
    const icons = (await all('icon')).sort((a, b) => (pic && b.id === pic.id) - (pic && a.id === pic.id));
    const base = { id: Date.now(), icon: pic ? pic.id : 0 };
    let move = '', full = false;
    // 先试全带上，太长就少带几张旧图标，再不行只带要紧的
    for (const [ls, n] of [[some, 99], [some, 8], [some, 3], [some, 1], [core, 1], [core, 0]]) {
      const text = await pack(Object.assign({ ls, icons: icons.slice(0, n) }, base));
      if (text.length <= URL_BUDGET) { move = text; full = ls === some; break; }
    }
    const icon = pic ? 'icon=' + b64(unb64(pic.data.split(',')[1])) + '&' : '';
    return { url: location.origin + location.pathname.replace(/[^/]*$/, '') + 'index#' + icon + (move ? 'move=' + move : 'go=1'), moved: !!move, full };
  }

  async function takeOver() {
    const move = hashValue('move');
    if (!standalone || !move) return false;
    let got;
    try { got = await unpack(move); } catch (e) { return false; }
    let done = '';
    try { done = localStorage.getItem('tv_moved') || ''; } catch (e) {}
    if (done === String(got.id)) { window.history.replaceState(null, '', location.pathname); return false; }
    restoreLocalStorage(got.ls);
    for (const p of got.icons || []) await save(p);
    choose('icon', got.icon);
    localStorage.setItem('tv_moved', got.id);
    window.history.replaceState(null, '', location.pathname);
    location.reload();
    return true;
  }

  /* ---------- 备份文件里也带上图片 ---------- */
  const collect = collectBackupPayload, decrypt = decryptBackup, restore = importAllData;
  let last = null;
  collectBackupPayload = async function (f) {
    const p = await collect(f);
    try { p.pictures = { list: await all(), bg: chosen('bg'), fav: chosen('fav'), icon: chosen('icon') }; } catch (e) {}
    return p;
  };
  decryptBackup = async function (a, b) { return (last = await decrypt(a, b)); };
  importAllData = async function (a, b, c) {
    const r = await restore(a, b, c), got = last && last.pictures;
    if (r.ok && got) {
      for (const p of got.list) if (/^data:image\/jpeg;base64,[\w+/=]+$/.test(p.data)) await save(p);
      choose('bg', got.bg); choose('fav', got.fav || 0); choose('icon', got.icon);
      await draw(); await showBackground();
    }
    return r;
  };

  /* ---------- 设置里的三排图 ---------- */
  const section = document.getElementById('uiFontOptions').closest('.st-card');
  const rows = {
    icon: { name: '桌面图标', mark: 'app-window', none: 'icon-180.png' },
    bg: { name: '首页背景', mark: 'image', none: '' },
    fav: { name: '收藏背景', mark: 'heart', none: '' }
  };
  const store = kind => kind === 'icon' ? 'icon' : 'bg'; // 首页和收藏共用一个图库
  const top = section.firstElementChild;
  for (const kind in rows) {
    const r = rows[kind], box = document.createElement('div');
    box.className = 'st-item tv-pics';
    box.innerHTML = `<div class="left"><iconify-icon icon="lucide:${r.mark}"></iconify-icon><div><div class="t">${r.name}</div></div></div><div class="tv-row" id="tv-${kind}"></div><input type="file" accept="image/*" hidden>`;
    section.insertBefore(box, top);
    r.row = box.querySelector('.tv-row');
    r.input = box.querySelector('input');
    r.input.addEventListener('change', () => add(kind, r.input.files[0]));
  }

  async function add(kind, file) {
    rows[kind].input.value = '';
    if (!file) return;
    try {
      const tall = Math.max(screen.height, screen.width), wide = Math.min(screen.height, screen.width);
      const pic = kind === 'icon' ? await shrink(file, ICON_SIZE, ICON_SIZE, .86) : await shrink(file, wide * 2, tall * 2, .8);
      pic.id = Date.now(); pic.kind = store(kind);
      await save(pic);
      await pick(kind, pic);
    } catch (e) { toast('这张图打不开，换一张试试'); }
  }

  async function pick(kind, pic) {
    if (kind === 'icon') { await draw(); return changeIcon(pic); }
    choose(kind, pic ? pic.id : 0);
    await draw(); await showBackground();
    toast(rows[kind].name + (pic ? '换好了' : '去掉了'));
  }

  async function remove(kind, pic) {
    if (!await wtConfirm('删掉这张', kind === 'icon' ? '只是从这里拿掉，桌面上的图标不受影响。' : '首页和收藏共用这些图。删掉以后，正在用它的那一页会变回没有背景。', '删除')) return;
    await drop(pic.id);
    for (const k in rows) if (store(k) === pic.kind && chosen(k) === pic.id) choose(k, 0);
    await draw(); await showBackground();
  }

  function press(node, tap, hold) {
    let timer = 0, held = false, x = 0, y = 0;
    const stop = () => clearTimeout(timer);
    node.addEventListener('pointerdown', e => {
      held = false; x = e.clientX; y = e.clientY; stop();
      if (hold) timer = setTimeout(() => { held = true; hold(); }, HOLD_MS);
    });
    node.addEventListener('pointermove', e => { if (Math.hypot(e.clientX - x, e.clientY - y) > 10) stop(); });
    for (const t of ['pointerup', 'pointercancel', 'pointerleave']) node.addEventListener(t, stop);
    node.addEventListener('contextmenu', e => e.preventDefault());
    node.addEventListener('click', () => { stop(); if (!held) tap(); held = false; });
  }

  async function draw() {
    for (const kind in rows) {
      const { row, none, input } = rows[kind], now = chosen(kind), list = await all(store(kind));
      const tile = (cls, label, image) => {
        const n = document.createElement('button');
        n.type = 'button'; n.className = 'tv-tile ' + cls; n.setAttribute('aria-label', label);
        if (image) n.style.backgroundImage = `url("${image}")`;
        return n;
      };
      const plus = tile('add', '从相册选一张');
      plus.innerHTML = '<iconify-icon icon="lucide:plus"></iconify-icon>';
      press(plus, () => input.click());
      const plain = tile(now ? '' : 'on', kind === 'icon' ? '原来的图标' : '不用背景', none);
      if (!none) plain.innerHTML = '<iconify-icon icon="lucide:ban"></iconify-icon>';
      press(plain, () => pick(kind, null));
      row.replaceChildren(plus, plain, ...list.map(p => {
        const n = tile(p.id === now ? 'on' : '', '换上这张', p.data);
        press(n, () => pick(kind, p), () => remove(kind, p));
        return n;
      }));
    }
  }

  /* ---------- 换桌面图标 ---------- */
  function panel(html) {
    const n = document.createElement('div');
    n.className = 'tv-panel';
    n.innerHTML = '<div class="tv-card">' + html + '</div>';
    n.addEventListener('click', e => { if (e.target === n || e.target.closest('[data-close]')) n.remove(); });
    document.body.appendChild(n);
    return n;
  }
  const STEPS = '<li>点 Safari 的分享按钮；底栏上没有，就先点 <b>···</b></li><li>往下找「添加到主屏幕」</li><li>点右上角「添加」</li>';

  function setIcon(pic) {
    const link = document.querySelector('link[rel="apple-touch-icon"]');
    link.href = pic ? pic.data : 'icon-180.png';
  }

  async function changeIcon(pic) {
    const image = pic ? pic.data : 'icon-180.png';
    if (!standalone) {
      choose('icon', pic ? pic.id : 0);
      setIcon(pic); draw();
      return panel(`<img src="${image}" alt=""><h3>图标备好了</h3><ol>${STEPS}</ol><button type="button" class="tv-go" data-close>知道了</button>`);
    }
    const n = panel(`<img src="${image}" alt=""><h3>去 Safari 换上</h3><p>iPhone 只在「添加到主屏幕」的时候认图标，所以要重新添加一次。观看记录、收藏和片源会一起带过去。</p><p><b>旧图标先别删</b>，等新图标打开、看到记录都在，再删旧的。</p><a class="tv-go wait">准备中…</a><button type="button" class="tv-copy" hidden>没反应？复制网址，粘贴到 Safari</button><button type="button" class="tv-copy" data-close>先不换</button>`);
    const go = n.querySelector('.tv-go'), copy = n.querySelector('.tv-copy');
    try {
      const { url, moved, full } = await moveLink(pic);
      if (!full) n.querySelector('p').textContent = moved ? 'iPhone 只在「添加到主屏幕」的时候认图标，所以要重新添加一次。观看记录、收藏和片源会一起带过去，播放进度太多，带不走。' : 'iPhone 只在「添加到主屏幕」的时候认图标，所以要重新添加一次。记录太多，带不过去：请先到「备份与记录」里导出，再到新图标里导入。';
      go.href = 'x-safari-' + url;
      go.textContent = '打开 Safari';
      go.classList.remove('wait');
      go.addEventListener('click', () => { choose('icon', pic ? pic.id : 0); draw(); });
      copy.hidden = false;
      copy.addEventListener('click', () => navigator.clipboard.writeText(url).then(() => { choose('icon', pic ? pic.id : 0); draw(); toast('复制好了，去 Safari 粘贴打开'); }, () => toast('没能复制')));
    } catch (e) { go.textContent = '没准备好，关掉再试一次'; }
  }

  /* 从主屏幕网页跳过来的：图标已经在网页开头换好了，这里只告诉怎么添加 */
  function guide() {
    if (standalone || !(hashValue('icon') || hashValue('move') || hashValue('go'))) return;
    const image = document.querySelector('link[rel="apple-touch-icon"]').href;
    panel(`<img src="${image}" alt=""><h3>添加这个图标</h3><ol>${STEPS}<li>从新图标打开，看到记录都在，再删旧图标</li></ol><button type="button" class="tv-go" data-close>知道了</button>`).classList.add('top');
  }

  takeOver().then(moving => {
    if (moving) return;
    guide();
    showBackground().catch(() => {});
    draw().catch(() => {});
  });
})();
