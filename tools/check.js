// SPDX-License-Identifier: AGPL-3.0-or-later
// 用真浏览器模拟 iPhone，确认合并后的网页还能全屏、长按倍速、锁定和调亮度。
// 用法：node tools/check.js（需要 playwright-core 和 Chrome）
const { chromium } = require('playwright-core');
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.webm': 'video/webm', '.css': 'text/css', '.woff2': 'font/woff2', '.wasm': 'application/wasm' };

function expect(name, got, want) {
  if (got !== want) throw new Error(`${name}：应该是 ${want}，实际是 ${got}`);
  console.log(`✓ ${name}`);
}

(async () => {
  const server = http.createServer((req, res) => {
    let file = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]));
    if (file === ROOT + path.sep || file === path.join(ROOT, 'index')) file = path.join(ROOT, 'index.html'); // GitHub 上 /index 也能打开
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  }).listen(0, '127.0.0.1');
  await new Promise(done => server.on('listening', done));

  const browser = await chromium.launch({ channel: 'chrome', args: ['--autoplay-policy=no-user-gesture-required'] });
  try {
    const context = await browser.newContext({
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 Version/26.0 Mobile/15E148 Safari/604.1',
      viewport: { width: 430, height: 932 }, hasTouch: true, isMobile: true, locale: 'zh-CN'
    });
    const page = await context.newPage();
    const cdp0 = await context.newCDPSession(page);
    // 全程断开外部网站：网页自己必须能打开、能用
    await context.route(u => u.hostname !== '127.0.0.1', route => route.abort());
    // iPhone 没有网页元素全屏，只有系统播放器
    await page.addInitScript(() => {
      for (const k of ['requestFullscreen', 'webkitRequestFullscreen', 'webkitRequestFullScreen']) delete Element.prototype[k];
      window.systemPlayer = 0;
      HTMLVideoElement.prototype.webkitEnterFullscreen = () => { window.systemPlayer++; };
      HTMLVideoElement.prototype.webkitExitFullscreen = () => {};
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/index.html`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(3000);
    expect('零件都在本地', await page.evaluate(() =>
      [typeof Hls, !!customElements.get('mdui-button'), !!customElements.get('iconify-icon')].join()), 'function,true,true');
    expect('图标都画出来了', await page.evaluate(() => [...document.querySelectorAll('iconify-icon')]
      .filter(i => i.offsetParent && i.getAttribute('icon') && !i.shadowRoot.querySelector('svg,span'))
      .map(i => i.getAttribute('icon')).join()), '');
    for (const text of ['同意并继续', '知道了']) {
      await page.getByText(text).first().tap({ timeout: 5000 }).catch(() => {});
      await page.waitForTimeout(1200);
    }

    expect('标题和字体', await page.evaluate(() => [topTitle.textContent, document.fonts.check('900 27px "Title"'), topTitle.scrollWidth <= topTitle.clientWidth].join()), 'A Shelf of Evenings,true,true');
    expect('首页只有历史记录', await page.evaluate(() => {
      const keep = history;
      history = [{ vod_id: 1, vod_name: '测试', vod_pic: '', _source: 'x' }];
      favorites.push({ vod_id: 2, vod_name: '收藏', vod_pic: '', _source: 'x' });
      renderHome();
      const seen = [...document.querySelectorAll('#pageHome > *')].filter(n => n.offsetParent).map(n => n.id).join();
      history = Array.from({ length: 14 }, (_, i) => ({ vod_id: i + 1, vod_name: '很长很长的片名测试' + i, vod_pic: '', _source: 'x' }));
      renderHome();
      const rows = {};
      for (const n of historyList.children) {
        const top = Math.round(n.getBoundingClientRect().top);
        rows[top] = (rows[top] || 0) + 1;
      }
      const wide = historyList.scrollWidth > historyList.clientWidth;
      history = keep;
      favorites.pop();
      renderHome();
      return seen + ' ' + Object.values(rows).join('') + wide;
    }), 'historySection 33332false');
    await cdp0.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 59, bottom: 34 } });
    for (const [name, box] of [['search', '#pageSearch .search-bar'], ['settings', '#pageSettings .search-bar']]) {
      expect(`${name} 页紧挨着标题`, await page.evaluate(([n, sel]) => {
        contentArea.scrollTo({ top: 200, behavior: 'instant' });
        switchPage(n);
        return Math.abs(document.querySelector(sel).getBoundingClientRect().top - contentArea.getBoundingClientRect().top) <= 16;
      }, [name, box]), true);
    }
    expect('回顶部的箭头在正中', await page.evaluate(async () => {
      btnTop.style.display = 'flex';
      await new Promise(done => setTimeout(done, 300));
      const a = btnTop.getBoundingClientRect(), b = btnTop.firstElementChild.getBoundingClientRect();
      return Math.hypot(b.x + b.width / 2 - a.x - a.width / 2, b.y + b.height / 2 - a.y - a.height / 2) < 1.5;
    }), true);
    expect('搜索框是扁的', await page.evaluate(() => [document.querySelector('.search-field'), setSearch].map(n => {
      const page = n.closest('.page').id.slice(4).toLowerCase();
      switchPage(page);
      return n.offsetHeight;
    }).join()), '44,44');
    expect('首页没有记录时是空的', await page.evaluate(() => {
      switchPage('home');
      return history.length + [...document.querySelectorAll('#pageHome > *')].filter(n => n.offsetParent).map(n => n.id).join();
    }), '0');
    const paper = () => page.evaluate(() => [getComputedStyle(document.body).backgroundColor, getComputedStyle(document.body, '::before').backgroundColor === getComputedStyle(document.body).backgroundColor, [...document.querySelectorAll('meta[name="theme-color"]')].find(n => matchMedia(n.media).matches).content, document.querySelectorAll('meta[name*="status-bar"]').length].join(' '));
    expect('浅色是白底，时间栏同色', await paper(), 'rgb(255, 255, 255) true #FFFFFF 0');
    await page.emulateMedia({ colorScheme: 'dark' });
    expect('深色没变，时间栏同色', await paper(), 'rgb(21, 22, 25) true #151619 0');
    await page.emulateMedia({ colorScheme: 'light' });
    expect('封面是原来的颜色', await page.evaluate(() => ['card-img', 'card-img-wrap'].map(c => {
      const box = document.body.appendChild(document.createElement('div'));
      box.className = c;
      const f = getComputedStyle(box.appendChild(new Image())).filter;
      box.remove();
      return f;
    }).join()), 'none,none');
    expect('右上角只有收藏', await page.evaluate(() => !btnLang.offsetParent && !!btnFavTop.offsetParent), true);
    // 每个能看见的东西，字、底、边框都得是灰的（三个通道差不多）
    const colours = () => page.evaluate(() => {
      const found = new Set();
      const look = (n, where) => {
        const g = getComputedStyle(n), box = n.getBoundingClientRect();
        if (!box.width || !box.height || n.type === 'range') return; // 滑块底下藏着的原生控件，看不见
        for (const k of ['color', 'backgroundColor', 'borderTopColor', 'fill', 'stroke']) {
          const m = (g[k] || '').match(/[\d.]+/g);
          if (m && m.length >= 3 && m[3] !== '0' && Math.max(...m.slice(0, 3)) - Math.min(...m.slice(0, 3)) > 14) found.add(`${where}${n.tagName}.${n.className} ${k} ${g[k]}`);
        }
      };
      const walk = (root, where) => root.querySelectorAll('*').forEach(n => {
        look(n, where);
        if (n.shadowRoot) walk(n.shadowRoot, where + n.tagName + '>');
      });
      walk(document.body, '');
      return [...found].slice(0, 12).join(' | ');
    });
    for (const name of ['home', 'search', 'settings']) {
      await page.evaluate(n => switchPage(n), name);
      await page.waitForTimeout(400);
      expect(`${name} 页只有黑白灰`, await colours(), '');
    }
    for (const title of await page.evaluate(() => [...document.querySelectorAll('.set-nav:not([data-dialog])')].filter(n => n.offsetParent).map(n => n.dataset.title))) {
      await page.evaluate(n => document.querySelector(`.set-nav[data-title="${n}"]`).click(), title);
      await page.waitForTimeout(300);
      expect(`${title} 只有黑白灰`, await colours(), '');
      await page.evaluate(() => closeSettingsDetail());
    }
    await page.evaluate(() => switchPage('home'));
    await page.locator('#btnFavTop').tap();
    await page.waitForTimeout(500);
    expect('右上角的心打开收藏', await page.evaluate(() => {
      const open = isAllFavOpen() && allFavOverlay.getBoundingClientRect().height > 300;
      closeAllFav();
      return open;
    }), true);
    // 换首页背景和桌面图标：存得住，长按能删，带得到新图标里
    const HOME = page.url();
    await page.evaluate(() => { history = [{ vod_id: 1, vod_name: '测试', vod_pic: '', _source: 'x' }]; saveHist(); localStorage.setItem('tvbox_no_welcome', '1'); });
    const look = () => page.evaluate(() => { switchPage('settings'); document.querySelector('.set-nav[data-title="外观与语言"]').click(); });
    await look();
    const tiles = kind => page.locator(`#tv-${kind} .tv-tile`);
    for (const file of ['icon-512.png', 'icon-180.png']) {
      await page.locator('#tv-bg').locator('xpath=../input').setInputFiles(path.join(ROOT, file));
      await page.waitForTimeout(900);
    }
    expect('首页背景换过的都留着', await tiles('bg').count(), 4);
    expect('首页背景只在首页', await page.evaluate(() => ['home', 'search'].map(n => {
      switchPage(n);
      return getComputedStyle(document.documentElement).backgroundImage.includes('data:image/jpeg');
    }).join()), 'true,false');
    await look();
    await tiles('fav').nth(2).tap();
    await page.waitForTimeout(700);
    expect('收藏背景自己选，和首页共用图库', await page.evaluate(() => [localStorage.tv_fav !== '0', localStorage.tv_fav === localStorage.tv_bg, document.querySelectorAll('#tv-fav .tv-tile').length].join()), 'true,true,4');
    expect('收藏页有背景，关掉后不留痕迹', await page.evaluate(async () => {
      const wait = () => new Promise(done => setTimeout(done, 100));
      const paper = () => getComputedStyle(document.documentElement).backgroundImage.includes('data:image/jpeg') && getComputedStyle(allFavOverlay).backgroundColor === 'rgba(0, 0, 0, 0)';
      closeSettingsDetail(); switchPage('search');
      openAllFav(); await wait();
      const open = paper();
      closeAllFav(); await wait();
      return [open, getComputedStyle(document.documentElement).backgroundImage.includes('data:image/jpeg'), getComputedStyle(document.querySelector('.top-bar')).visibility].join();
    }), 'true,false,visible');
    expect('收藏页和历史记录一样排，心还在，点心取消收藏', await page.evaluate(async () => {
      const kept = favorites, make = (id, name) => ({ vod_id: id, vod_name: name, vod_remarks: 'HD中字', type_name: '剧情片', vod_pic: '', _source: 'x', _sourceKey: 'x' });
      favorites = [make(1, '一'), make(2, '二')];
      history = [make(3, '三')];
      switchPage('home'); renderHome(); openAllFav();
      const size = n => n.offsetWidth + 'x' + n.offsetHeight; // 不受打开动画影响
      const same = size(document.querySelector('#allFavGrid .card-sm')) === size(document.querySelector('#historyList .card-sm'));
      const extra = document.querySelectorAll('#allFavGrid :is(.card-tag, .card-badge, .card-source)').length;
      document.querySelector('#allFavGrid .heart-btn').click();
      const left = favorites.length + '' + document.querySelectorAll('#allFavGrid .card-sm').length + playerOverlay.classList.contains('active');
      favorites = kept; saveFav(); closeAllFav();
      return [same, extra, left].join();
    }), 'true,0,11false');
    await page.evaluate(() => { document.querySelectorAll('mdui-snackbar').forEach(n => { n.open = false; }); switchPage('home'); openAllFav(); }); // 提示条会挡住导航栏
    await page.waitForTimeout(800);
    const nav = await page.locator('mdui-navigation-bar').boundingBox();
    await page.touchscreen.tap(nav.width / 2, nav.y + 25);
    await page.waitForTimeout(400);
    expect('收藏页开着时点搜索能过去', await page.evaluate(() => currentPage + isAllFavOpen()), 'searchfalse');
    await look();
    const first = await tiles('bg').nth(2).boundingBox();
    await cdp0.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: first.x + 20, y: first.y + 20 }] });
    await page.waitForTimeout(900);
    await cdp0.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(500);
    await page.getByText('删除', { exact: true }).last().tap();
    await page.waitForTimeout(700);
    expect('长按删除，正在用的删掉就没有背景', await page.evaluate(() => {
      const left = document.querySelectorAll('#tv-bg .tv-tile').length;
      return left + ',' + document.documentElement.classList.contains('tv-has-bg') + localStorage.tv_fav;
    }), '3,false0');
    await page.locator('#tv-icon').locator('xpath=../input').setInputFiles(path.join(ROOT, 'icon-512.png'));
    await page.waitForTimeout(1200);
    const icon = await page.evaluate(() => {
      const box = document.querySelector('.tv-panel');
      const got = document.querySelector('link[rel="apple-touch-icon"]').href.slice(0, 23);
      box.remove();
      return got;
    });
    expect('在 Safari 里选图标直接换上', icon, 'data:image/jpeg;base64,');
    // 假装是主屏幕网页，再拿它给的网址当作新图标打开
    const app = async () => {
      const c = await browser.newContext({ viewport: { width: 430, height: 932 }, hasTouch: true, isMobile: true, locale: 'zh-CN', serviceWorkers: 'block' });
      await c.route(u => u.hostname !== '127.0.0.1', route => route.abort());
      await c.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }));
      return c.newPage();
    };
    const old = await app();
    await old.goto(HOME, { waitUntil: 'domcontentloaded' });
    await old.waitForTimeout(2000);
    await old.evaluate(() => { history = [{ vod_id: 1, vod_name: '测试', vod_pic: '', _source: 'x' }]; saveHist(); });
    await old.locator('#tv-icon').locator('xpath=../input').setInputFiles(path.join(ROOT, 'icon-512.png'));
    await old.waitForTimeout(1500);
    const link = await old.evaluate(() => document.querySelector('.tv-go').href);
    expect('打开 Safari 的网址', /^x-safari-http:.*index#icon=[\w-]+&move=[\w-]+$/.test(link), true);
    const fresh = await app();
    await fresh.goto(link.replace('x-safari-', ''), { waitUntil: 'domcontentloaded' });
    await fresh.waitForTimeout(4000);
    expect('新图标里记录和图标都在', await fresh.evaluate(() => [history.length, document.querySelectorAll('#tv-icon .tv-tile').length, location.pathname + location.hash].join()), '1,3,/');
    await old.context().close();
    await fresh.context().close();
    await page.evaluate(() => { closeSettingsDetail(); switchPage('home'); });
    await cdp0.send('Emulation.setSafeAreaInsetsOverride', { insets: {} });
    expect('加大缓冲', await page.evaluate(() => HLS_LOAD_CFG.maxBufferLength), 120);
    await page.evaluate(async () => {
      playerItem = { vod_name: '测试' };
      playerOverlay.classList.add('active');
      videoEl.src = URL.createObjectURL(await (await fetch('tools/test.webm')).blob());
      videoEl.play();
    });
    await page.waitForTimeout(1500);
    await page.evaluate(() => {
      document.getElementById('btnFullscreen').click();
      // 还盖在画面上的弹窗，测试时直接拿掉
      for (let i = 0; i < 6; i++) {
        let n = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
        while (n && n.parentElement && n.parentElement !== document.body) n = n.parentElement;
        if (n && n !== document.body && n !== document.documentElement && !n.contains(playerOverlay)) n.remove();
      }
    });
    await page.waitForTimeout(2600);
    expect('没有掉进系统播放器', await page.evaluate(() => window.systemPlayer), 0);
    expect('全屏时时间栏变黑', await page.evaluate(() => document.querySelector('meta[name="theme-color"]').content), '#000000');
    expect('画面铺满屏幕', await page.evaluate(() => {
      const r = videoEl.getBoundingClientRect();
      return [r.width, r.height].map(Math.round).join('x');
    }), '430x932');

    const cdp = await context.newCDPSession(page);
    const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    const rate = () => page.evaluate(() => videoEl.playbackRate);
    // 画面转了 90°：屏幕右边 = 画面上方
    const hold = async slide => {
      await touch('touchStart', 215, 850);
      await page.waitForTimeout(1300);
      for (let i = 1; i <= 8; i++) await touch('touchMove', 215 + slide * i / 8, 850);
      await page.waitForTimeout(100);
      const during = await rate();
      await touch('touchEnd');
      await page.waitForTimeout(300);
      return `${during} → ${await rate()}`;
    };
    expect('长按 2 倍，松手恢复', await hold(0), '2 → 1');
    expect('下滑锁定 2 倍', await hold(-80), '2 → 2');
    const label = () => page.evaluate(() => document.querySelector('#btnSpeed span').textContent + '/' + vidSpeed);
    expect('控制栏显示 2x', await label(), '2x/2');
    expect('上滑锁定 3 倍', await hold(80), '3 → 3');
    expect('控制栏显示 3x', await label(), '3x/3');
    expect('再长按一次解锁', await hold(0), '2 → 1');
    expect('控制栏显示 1x', await label(), '1x/1');

    await touch('touchStart', 300, 90);
    for (let i = 1; i <= 8; i++) await touch('touchMove', 300 - i * 12, 90);
    await touch('touchEnd');
    const before = await page.evaluate(() => videoEl.style.filter + videoEl.muted);
    await touch('touchStart', 300, 850);
    for (let i = 1; i <= 8; i++) await touch('touchMove', 300 - i * 12, 850);
    await touch('touchEnd');
    expect('右侧滑动什么都不动', await page.evaluate(() => videoEl.style.filter + videoEl.muted), before);

    // 设置里的“手势控制”：关掉就都不响应，锁着的倍速和亮度还原；再打开就恢复
    await page.evaluate(() => videoEl.play());
    await hold(-80);
    await touch('touchStart', 300, 90);
    for (let i = 1; i <= 8; i++) await touch('touchMove', 300 - i * 12, 90);
    await touch('touchEnd');
    const state = () => page.evaluate(() => [videoEl.playbackRate, vidSpeed, videoEl.style.filter || '原亮度'].join(' '));
    const busy = await state();
    await page.evaluate(() => { playerSettings.longPressSpeed = false; document.getElementById('swGesture').click(); });
    await page.waitForTimeout(400);
    expect('关掉手势控制，倍速和亮度还原', [/^2 2 brightness/.test(busy), await state()].join(), 'true,1 1 原亮度');
    const at0 = await page.evaluate(() => { videoEl.pause(); videoEl.currentTime = 20; return 20; });
    await page.waitForTimeout(300);
    await touch('touchStart', 215, 300);
    for (let i = 1; i <= 20; i++) await touch('touchMove', 215, 300 + i * 20);
    await touch('touchEnd');
    await page.waitForTimeout(500);
    await page.evaluate(() => { videoEl.play(); });
    await page.waitForTimeout(300);
    const off = await hold(0);
    expect('关着时长按、左右滑都没反应', [off, await page.evaluate(t => videoEl.currentTime - t < 6, at0)].join(), '1 → 1,true');
    await page.evaluate(() => { playerSettings.longPressSpeed = true; document.getElementById('swGesture').click(); });
    await page.waitForTimeout(400);
    expect('再打开又能用', await hold(0), '2 → 1');
    expect('再打开时亮度从原画面算起', await page.evaluate(() => videoEl.style.filter), '');
    await touch('touchStart', 300, 90);
    for (let i = 1; i <= 8; i++) await touch('touchMove', 300 - i * 12, 90);
    await touch('touchEnd');
    expect('开关下面的小字对得上', await page.evaluate(() => [swGesture, psSwGesture].every(n => n.parentNode.textContent.includes('左侧上下滑调亮度'))), true);

    // 加载画面：片子还在走时的误报不弹；真卡住超过一秒才弹，缓过来就收
    const veil = () => page.evaluate(() => playerLoading.classList.contains('show'));
    await page.evaluate(() => videoEl.play());
    await page.waitForTimeout(500);
    await page.evaluate(() => { window.flashed = 0; new MutationObserver(() => { if (playerLoading.classList.contains('show')) flashed++; }).observe(playerLoading, { attributes: true }); videoEl.dispatchEvent(new Event('stalled')); videoEl.dispatchEvent(new Event('waiting')); });
    await page.waitForTimeout(1800);
    expect('片子还在放就不弹加载', await page.evaluate(() => flashed), 0);
    await page.evaluate(() => { videoEl.pause(); Object.defineProperty(videoEl, 'readyState', { configurable: true, get: () => 2 }); videoEl.dispatchEvent(new Event('waiting')); });
    await page.waitForTimeout(700);
    const early = await veil();
    await page.waitForTimeout(1100);
    expect('真卡住过一会儿才弹', early + '' + await veil(), 'falsetrue');
    await page.evaluate(() => { delete videoEl.readyState; videoEl.dispatchEvent(new Event('canplay')); });
    expect('缓过来就收起', await veil(), false);
    expect('iPhone 喊停也继续存', await page.evaluate(async () => {
      // 假的下载器：刚开始听系统的停下，稳稳放了 3 秒后自己接着下，再喊停就不理
      const log = [], real = hlsInst, wait = ms => new Promise(ok => setTimeout(ok, ms));
      const h = hlsInst = Object.assign(Object.create(Hls.prototype), { started: true, networkControllers: [{ fragmentLoader: 1, stopLoad() { log.push('停'); }, startLoad() { log.push('下'); } }] });
      Object.defineProperty(h, 'media', { value: videoEl });
      videoEl.dispatchEvent(new Event('seeking'));
      h.pauseBuffering(); await wait(4500); h.pauseBuffering(); h.resumeBuffering();
      hlsInst = real;
      return log.join('') + ',' + HLS_LOAD_CFG.maxBufferLength;
    }), '停下,120');

    expect('卡在跳转中会自己脱身', await page.evaluate(async () => {
      const from = videoEl.currentTime;
      Object.defineProperty(videoEl, 'seeking', { configurable: true, get: () => true });
      await new Promise(ok => setTimeout(ok, 2700));
      delete videoEl.seeking;
      return Math.abs(videoEl.currentTime - from - 0.1) < 0.05;
    }), true);

    // 竖屏：点一下不暂停，只叫出或收起按钮；连点两下才暂停，左下角的按钮照旧
    await page.evaluate(() => { exitFsMode(); return videoEl.play(); });
    await page.waitForTimeout(2600);
    const spot = await page.evaluate(() => { const r = videoWrap.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height * 0.4]; });
    const poke = async wait => { await touch('touchStart', ...spot); await touch('touchEnd'); await page.waitForTimeout(wait); };
    const now = () => page.evaluate(() => (videoEl.paused ? '停' : '放') + videoWrap.classList.contains('show-controls'));
    const calm = await now();
    await poke(600);
    expect('竖屏点一下不暂停，出按钮', calm + await now(), '放false放true');
    await poke(600);
    expect('竖屏再点一下，按钮收起', await now(), '放false');
    await poke(80); await poke(600);
    expect('竖屏连点两下暂停', (await now())[0], '停');
    await poke(600);
    expect('竖屏暂停后点一下继续放', (await now())[0], '放');
    await page.evaluate(() => { showControls(); btnPlayPause.click(); });
    expect('竖屏暂停按钮照旧', (await now())[0], '停');
    await page.evaluate(() => { enterFsMode(); return videoEl.play(); });
    await page.waitForTimeout(500);

    // 全屏暂停：点空白处只剩画面，再点回来；点大播放键、连点两下都是继续放
    await page.evaluate(() => videoEl.pause());
    await page.waitForTimeout(400);
    const seen = () => page.evaluate(() => [document.getElementById('videoControls'), document.querySelector('.cp-badge'), document.getElementById('fsEpName')]
      .map(n => getComputedStyle(n).opacity).join('') + (videoEl.paused ? '停' : '放'));
    const tap = async (x, y, wait = 700) => { await touch('touchStart', x, y); await touch('touchEnd'); await page.waitForTimeout(wait); };
    expect('暂停时按钮都在', await seen(), '111停');
    await tap(330, 250);
    expect('点空白处只剩画面', await seen(), '000停');
    await tap(330, 250);
    expect('再点一下都回来', await seen(), '111停');
    await tap(215, 466, 900);
    expect('点大播放键还是播放', (await seen()).slice(-1), '放');
    await page.evaluate(() => videoEl.pause());
    await page.waitForTimeout(400);
    await tap(330, 250, 80);
    await tap(330, 250, 600);
    expect('连点两下继续放', (await seen()).slice(-1) + await page.evaluate(() => document.documentElement.classList.contains('tv-clean')), '放false');
    // 左右滑调进度：画面转了 90°，屏幕往下 = 画面往右
    await page.evaluate(() => { videoEl.pause(); videoEl.currentTime = 20; });
    await page.waitForTimeout(500);
    await touch('touchStart', 215, 300);
    for (let i = 1; i <= 20; i++) await touch('touchMove', 215, 300 + i * 20);
    await page.waitForTimeout(1200);
    const [there, box, still] = await page.evaluate(() => {
      const v = [...document.querySelectorAll('video')].find(n => n !== videoEl);
      return [v.currentTime, v.closest('[popover]').innerText.includes('快进') && v.muted, videoEl.currentTime];
    });
    expect('左右滑时小框先给看，正片不动', [there > 25, box, Math.round(still)].join(), 'true,true,20');
    await touch('touchEnd');
    await page.waitForTimeout(400);
    expect('松手跳到小框里那一刻，小框收起', await page.evaluate(t => {
      const v = [...document.querySelectorAll('video')].find(n => n !== videoEl);
      return [Math.abs(videoEl.currentTime - t) < 1, videoEl.paused, getComputedStyle(v.closest('[popover]')).opacity, timeDisplay.textContent.startsWith(fmtTime(videoEl.currentTime))].join();
    }, there), 'true,true,0,true');
    await page.evaluate(() => videoEl.play());

    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 59, bottom: 34 } });
    await page.evaluate(() => { applyFsLayout(); showControls(); });
    expect('全屏让开时间栏', await page.evaluate(() => {
      const r = playerOverlay.getBoundingClientRect(), b = document.getElementById('btnFullscreen').getBoundingClientRect();
      return [r.x, r.y, r.width, r.height].map(Math.round).join() + (b.top > 59 && b.bottom < 932 - 33);
    }), '0,59,430,873true');
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
    await page.evaluate(() => exitFsMode());
    expect('退出全屏恢复原样', await page.evaluate(() => playerOverlay.style.top + document.documentElement.classList.contains('tv-fs')), 'false');
    await page.evaluate(() => enterFsMode());

    expect('左侧滑动调亮度', await page.evaluate(() => /brightness\(0\.\d+\)/.test(videoEl.style.filter)), true);

    expect('认出拼进去的广告', await page.evaluate(() => {
      const make = groups => groups.flatMap(([name, from, n], cc) => Array.from({ length: n }, (_, i) =>
        ({ cc, duration: 4, encrypted: false, url: 'https://a.com/x/' + name + String(from + i).padStart(6, '0') + '.ts' })));
      const show = groups => findAds(make(groups)).map(a => a.first + '-' + a.last).join();
      return [show([['film', 0, 200], ['zz', 1, 5], ['film', 200, 600]]), show([['film', 0, 200], ['film', 200, 5], ['film', 205, 600]])].join('|');
    }), '200-204|');
    expect('跳广告模型从自己仓库下载、能运行', await page.evaluate(async () => {
      await admFetchIndex();
      const id = admIndex.models.find(m => m.frontend).id;
      await admDownload(id, 'fp32');
      const session = await admLoadSession(id, 'fp32');
      return admIndex._base + session.inputNames.length;
    }), './6');

    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    await page.waitForTimeout(500);
    server.closeAllConnections();
    await new Promise(done => server.close(done));
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 15000 });
    await page.waitForTimeout(1500);
    expect('断网也能打开', await page.evaluate(() =>
      [typeof Hls, !!customElements.get('mdui-button'), typeof enterFsMode, document.documentElement.hasAttribute('data-edge2x-on')].join()),
      'function,true,function,true');
    console.log('全部通过');
  } finally {
    await browser.close();
    server.close();
    server.closeAllConnections();
  }
})().catch(e => { console.error('检查没通过：' + e.message); process.exit(1); });
