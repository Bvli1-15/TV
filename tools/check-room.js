// 开两个浏览器当两个人，测私密房间、同步播放和聊天。
// 平时连本地的假服务器（TV_SERVERS=ws://127.0.0.1:端口）；不设 TV_SERVERS 就连真的公共服务器。
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright-core');
const http = require('http'), fs = require('fs'), path = require('path');
const ROOT = path.resolve(__dirname, '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webm': 'video/webm', '.json': 'application/json', '.woff2': 'font/woff2' };
let failed = 0;
const expect = (name, got, want) => { const ok = got === want; if (!ok) failed++; console.log((ok ? '✓ ' : '✗ ') + name + (ok ? '' : `：应该是 ${want}，实际是 ${got}`)); };

(async () => {
  let slow = null; // 让某个人的影片卡住
  const server = http.createServer((q, r) => {
    const u = new URL(q.url, 'http://x');
    const file = path.join(ROOT, u.pathname === '/' ? 'index.html' : u.pathname);
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { r.writeHead(404); r.end(); return; }
    const size = fs.statSync(file).size, m = /bytes=(\d+)-(\d*)/.exec(q.headers.range || ''), a = m ? +m[1] : 0, b = m && m[2] ? +m[2] : size - 1;
    const go = () => {
      r.writeHead(m ? 206 : 200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Accept-Ranges': 'bytes', 'Content-Length': b - a + 1, ...(m && { 'Content-Range': `bytes ${a}-${b}/${size}` }) });
      fs.createReadStream(file, { start: a, end: b }).pipe(r);
    };
    if (slow && u.searchParams.get('who') === slow.who) slow.wait.then(go); else go();
  });
  await new Promise(ok => server.listen(0, '127.0.0.1', ok));
  const HOME = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch({ channel: process.env.CHANNEL || 'chrome', args: ['--autoplay-policy=no-user-gesture-required'] });

  const person = async who => {
    const c = await browser.newContext({ viewport: { width: 430, height: 932 }, hasTouch: true, isMobile: true, locale: 'zh-CN', serviceWorkers: 'block' });
    await c.addInitScript(servers => {
      if (servers) window.tvServers = servers.split(',');
      localStorage.setItem('tvbox_no_welcome', '1');
      for (const k of ['requestFullscreen', 'webkitRequestFullscreen']) try { Element.prototype[k] = undefined; } catch (e) {}
      Object.defineProperty(navigator, 'share', { value: async d => { window.shared = d.text; } });
    }, process.env.TV_SERVERS || '');
    const p = await c.newPage();
    p.on('pageerror', e => { failed++; console.log('✗ 网页报错', who, e.message); });
    p.who = who;
    return p;
  };
  const ready = async p => {
    await p.waitForTimeout(1500);
    await p.getByText('同意并继续').first().tap({ timeout: 4000 }).catch(() => {});
    await p.evaluate(who => {
      apiDetail = async (src, id) => ({ vod_play_from: '线路', vod_play_url: ['第1集', '第2集'].map((n, i) => n + '$' + location.origin + '/tools/test.webm?id=' + id + i + '&who=' + who).join('#') });
      videoEl.muted = true;
    }, p.who);
  };
  const film = (id, name) => ({ id, name });
  const open = (p, f) => p.evaluate(f => { const s = sources[0]; return openPlayer({ vod_id: f.id, vod_name: f.name, vod_pic: '', _source: s.name, _sourceKey: s.key, _api: s.api }); }, f);
  const at = p => p.evaluate(() => ({ t: videoEl.currentTime, paused: videoEl.paused, rate: videoEl.playbackRate, name: playerItem && playerItem.vod_name, ep: playerEp, ...tvRoom() }));
  const until = async (test, ms = 12000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await test()) return true; await new Promise(r => setTimeout(r, 150)); } return false; };
  const near = async (x, y, gap = 1.2) => { const [p, q] = await Promise.all([at(x), at(y)]); return Math.abs(p.t - q.t) < gap; };
  const SHOT = process.env.SHOT;
  const shot = async (p, n) => { if (SHOT) await p.screenshot({ path: `${SHOT}/r_${n}.png` }); };

  const A = await person('A'), B = await person('B');
  await A.goto(HOME, { waitUntil: 'domcontentloaded' }); await ready(A);
  expect('不建房间就不连任何服务器', await A.evaluate(() => tvRoom().room + '' + tvRoom().servers), 'null0');
  await open(A, film('1', '测试片'));
  await until(async () => !(await at(A)).paused && (await at(A)).t > 0.3);
  expect('放片也不会自动进公开房间', await A.evaluate(() => tvRoom().servers + '' + !!wtRoom), '0false');
  await A.tap('#tvDoor');
  await A.waitForTimeout(400); await shot(A, '1lobby');
  await A.fill('#tvMyName', '小林');
  await A.tap('#tvCreate');
  const text = await A.evaluate(() => window.shared);
  expect('邀请里有片名和链接', /《测试片》.*#room=[\w-]{22}$/.test(text), true);
  expect('连上服务器', await until(async () => (await at(A)).servers > 0, 25000), true);
  console.log('  连上了', (await at(A)).servers, '台');
  await shot(A, '2created');

  await B.goto(text.slice(text.indexOf('http')), { waitUntil: 'domcontentloaded' }); await ready(B);
  await B.waitForSelector('.tv-join', { timeout: 8000 });
  expect('网址里的钥匙用完就擦掉', await B.evaluate(() => location.hash), '');
  await shot(B, '3join');
  await B.fill('.tv-join input', '阿岚');
  await B.tap('.tv-join .tv-go');
  expect('朋友进来，自动放同一部', await until(async () => { const s = await at(B); return s.name === '测试片' && !s.paused && s.t > 0.5; }, 25000), true);
  expect('进度对上', await until(() => near(A, B)), true);
  expect('两边都看到 2 人', await until(async () => (await Promise.all([A, B].map(p => p.evaluate(() => Object.keys(wtOnline).length)))).join() === '2,2'), true);

  await B.fill('#wtInput', '开始啦！'); await B.tap('#wtSend');
  expect('聊天收到', await until(() => A.evaluate(() => wtMsgs.textContent.includes('开始啦！') && wtMsgs.textContent.includes('阿岚'))), true);
  await A.fill('#wtInput', '这段好好看'); await A.press('#wtInput', 'Enter');
  expect('回话收到', await until(() => B.evaluate(() => wtMsgs.textContent.includes('这段好好看'))), true);
  expect('已读', await until(() => A.evaluate(() => !!wtMsgs.querySelector('.mine .tv-tick[aria-label="已读"]'))), true);
  expect('朋友的名字在头像下面，时间跟气泡底边齐', await A.evaluate(() => { const r = wtMsgs.querySelector('.other.first.last'), q = s => r.querySelector(s).getBoundingClientRect(); return (q('.tv-who').top >= q('.wt-msg-avatar').bottom) + '' + (Math.abs(q('.wt-time').bottom - q('.wt-text').bottom) < 2) + !wtMsgs.querySelector('.mine .tv-who'); }), 'truetruetrue');
  await shot(A, '4chat'); await shot(B, '4chatB');

  await B.evaluate(() => videoEl.pause());
  expect('朋友暂停，我也停', await until(async () => (await at(A)).paused), true);
  await A.waitForTimeout(600);
  expect('停在同一帧附近', await near(A, B, 0.35), true);
  await A.evaluate(() => videoEl.play());
  expect('我点播放，朋友也播', await until(async () => !(await at(B)).paused), true);
  await A.waitForTimeout(800);
  await A.evaluate(() => { videoEl.currentTime = 60; });
  expect('我快进，朋友跟上', await until(async () => (await at(B)).t > 58), true);
  await B.waitForTimeout(500);
  await B.evaluate(() => { videoEl.currentTime = 20; });
  expect('朋友后退，我跟上', await until(async () => (await at(A)).t < 25), true);
  // 朋友一快进，我立刻往回拖：以最后动手的为准，不能被拉回去
  let kept = 0;
  for (let i = 0; i < 6; i++) {
    const [x, y] = i % 2 ? [A, B] : [B, A];
    await x.evaluate(() => { videoEl.currentTime = 150; });
    await until(async () => (await at(y)).t > 145);
    await y.waitForTimeout(i * 250);
    await y.evaluate(() => { videoEl.currentTime = 30; });
    if (await until(async () => (await at(x)).t < 50 && (await at(y)).t < 50, 8000)) kept++;
    await y.waitForTimeout(1500);
    if ((await at(x)).t > 100) kept--;
  }
  expect('抢着拖进度时，以最后动手的为准', kept, 6);
  await A.waitForTimeout(1500);
  expect('来回跳以后还是对得上', await near(A, B) && !(await at(A)).paused && !(await at(B)).paused, true);
  await A.evaluate(() => { videoEl.playbackRate = 2; });
  expect('倍速也一起', await until(async () => (await at(B)).rate === 2), true);
  await A.evaluate(() => { videoEl.playbackRate = 1; });
  await until(async () => (await at(B)).rate === 1);
  await A.waitForTimeout(3000);
  expect('倍速结束后对得上', await until(() => near(A, B, 1.5)), true);
  const rev = (await at(A)).shared.rev;
  await A.waitForTimeout(6000);
  expect('没人动时不会自己来回抢', (await at(A)).shared.rev === rev && (await at(B)).shared.rev === rev, true);
  expect('提示谁做了什么', await A.evaluate(() => wtMsgs.textContent.includes('阿岚 暂停了') && wtMsgs.textContent.includes('阿岚 跳到')), true);

  // 网速慢时播放器自己停下（没人按）：不能当成人按的暂停，不然两边一起停死
  await B.evaluate(() => { videoEl.currentTime = 90; });
  await until(async () => (await at(A)).t > 88);
  await A.evaluate(() => HTMLMediaElement.prototype.pause.call(videoEl));
  expect('播放器自己停下，不连累朋友', await until(async () => { const [a, b] = [await at(A), await at(B)]; return !a.paused && !b.paused && !a.shared.paused && a.t > 91; }, 8000), true);
  expect('自己接上后对得上', await until(() => near(A, B, 1.6)), true); // 差 1.5 秒以内本来就不拽
  // 点输入框：键盘要留得住
  const box = await A.evaluate(() => { const r = wtInput.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; });
  await A.evaluate(() => { window.lost = 0; wtInput.addEventListener('blur', () => lost++); });
  await A.touchscreen.tap(...box); await A.waitForTimeout(500);
  expect('点一下输入框，键盘不会被收走', await A.evaluate(() => (document.activeElement === wtInput) + '' + lost), 'true0');
  await A.keyboard.type('键盘在'); await A.tap('#wtSend'); await A.waitForTimeout(200);
  expect('点发送，键盘还在', await A.evaluate(() => (document.activeElement === wtInput) + wtInput.value + lost), 'true0');
  expect('朋友收到', await until(() => B.evaluate(() => wtMsgs.textContent.includes('键盘在'))), true);
  await A.evaluate(() => wtInput.blur());

  // 朋友那边换集时卡住：我这边等着，好了一起放
  let go; slow = { who: 'B', wait: new Promise(r => { go = r; }) };
  await A.evaluate(() => playEp(1));
  await until(async () => (await at(B)).ep === 1);
  expect('朋友卡住时我这边等着', await until(async () => { const s = await at(A); return s.ep === 1 && s.held && s.paused; }), true);
  const stop = (await at(A)).t; await A.waitForTimeout(2500);
  expect('等的时候不往前走', Math.abs((await at(A)).t - stop) < 0.3, true);
  slow = null; go();
  expect('朋友好了，一起放', await until(async () => { const [a, b] = [await at(A), await at(B)]; return !a.paused && !b.paused && a.t > stop + 0.5; }, 15000), true);
  expect('换集后进度对上', await until(() => near(A, B)), true);

  // 朋友换片
  await open(B, film('2', '另一部'));
  expect('朋友换片，我跟着换', await until(async () => { const s = await at(A); return s.name === '另一部' && !s.paused && s.t > 0.3; }, 20000), true);
  expect('换片后进度对上', await until(() => near(A, B)), true);
  expect('聊天记录还在', await A.evaluate(() => wtMsgs.textContent.includes('开始啦！')), true);

  // 全屏时消息浮在画面上
  await A.evaluate(() => document.getElementById('btnFullscreen').click()); await A.waitForTimeout(700);
  expect('全屏时聊天栏收起', await A.evaluate(() => isFs + '' + wtPanelOpen), 'truefalse');
  await B.fill('#wtInput', '看左上角'); await B.tap('#wtSend');
  expect('全屏时消息浮出来', await until(() => A.evaluate(() => tvFeed.textContent.includes('看左上角'))), true);
  await shot(A, '5full');
  await A.evaluate(() => wtTogglePanel()); await A.waitForTimeout(500);
  // 画面是转了 90 度的：手机的下边就是横屏的右边
  const seat = () => A.evaluate(() => { const v = videoWrap.getBoundingClientRect(), w = wtPanel.getBoundingClientRect(); return isFs + '' + (Math.abs(w.top - v.bottom) < 2) + (Math.abs(w.bottom - innerHeight) < 2) + Math.round(w.height) + (v.height > v.width * 0.9); });
  expect('全屏点聊天，还是横屏，聊天在右边', await seat(), 'truetruetrue300true');
  await shot(A, '5side');
  await A.evaluate(() => { let h = 0; const vv = visualViewport; Object.defineProperty(vv, 'height', { configurable: true, get: () => innerHeight - h }); window.keyboard = n => { h = n; vv.dispatchEvent(new Event('resize')); }; });
  const spot = await A.evaluate(() => { lost = 0; const r = wtInput.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; });
  await A.touchscreen.tap(...spot); await A.waitForTimeout(250); await A.evaluate(() => keyboard(380)); await A.waitForTimeout(400);
  expect('横屏打字：不退全屏，输入框贴着键盘', await A.evaluate(() => { const v = videoWrap.getBoundingClientRect(), w = wtPanel.getBoundingClientRect(); return isFs + '' + (document.activeElement === wtInput) + lost + (Math.abs(w.bottom - (innerHeight - 380)) < 2) + (Math.abs(w.top - v.bottom) < 2) + (v.top > -2); }), 'truetrue0truetruetrue');
  await A.keyboard.type('横着也能发'); await A.tap('#wtSend');
  expect('横屏发的，朋友收到', await until(() => B.evaluate(() => wtMsgs.textContent.includes('横着也能发'))), true);
  await A.waitForTimeout(500);
  await B.fill('#wtInput', '收到啦'); await B.tap('#wtSend');
  expect('打字时朋友的消息浮在画面上', await until(() => A.evaluate(() => tvFeed.textContent.includes('收到啦'))), true);
  await shot(A, '5strip');
  await A.evaluate(() => { wtInput.blur(); keyboard(0); }); await A.waitForTimeout(500);
  expect('收起键盘，聊天回到右边', await seat(), 'truetruetrue300true');
  // 关了方向锁，手机真的横过来
  await A.setViewportSize({ width: 932, height: 430 }); await A.waitForTimeout(500);
  const wide = () => A.evaluate(() => { const v = videoWrap.getBoundingClientRect(), w = wtPanel.getBoundingClientRect(); return isFs + '' + [v.left, v.top, v.right, v.bottom, w.left, w.top, w.right, w.bottom].map(Math.round); });
  expect('真的横过来，也是左片右聊', await wide(), 'true0,0,632,430,632,0,932,430');
  await shot(A, '5wide');
  await A.tap('#wtInput'); await A.waitForTimeout(250); await A.evaluate(() => keyboard(230)); await A.waitForTimeout(400);
  expect('横着的键盘上面，片和聊天都露着', await wide(), 'true0,0,632,200,632,0,932,200');
  await shot(A, '5widekeys');
  await A.evaluate(() => { wtInput.blur(); keyboard(0); }); await A.setViewportSize({ width: 430, height: 932 }); await A.waitForTimeout(500);
  await A.evaluate(() => exitFsMode()); await A.waitForTimeout(500);
  expect('退出全屏，变成上片下聊', await A.evaluate(() => { const v = videoWrap.getBoundingClientRect(), w = wtPanel.getBoundingClientRect(); return isFs + '' + (Math.abs(w.top - v.bottom) < 2) + (Math.abs(w.bottom - innerHeight) < 2); }), 'falsetruetrue');

  // 切后台：iPhone 自己暂停，不该连累朋友
  await A.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); videoEl.pause(); });
  await B.waitForTimeout(1500);
  expect('我切到别的 App，朋友不会被暂停', (await at(B)).paused, false);
  await A.evaluate(() => { delete document.hidden; document.dispatchEvent(new Event('visibilitychange')); });
  expect('回来自动跟上', await until(async () => !(await at(A)).paused && await near(A, B, 1.6)), true);

  // 看不懂：没有钥匙的人就算知道频道名，也只能拿到乱码
  const C = await person('C');
  await C.goto(HOME, { waitUntil: 'domcontentloaded' }); await ready(C);
  await C.evaluate(() => document.dispatchEvent(new Event('x')));
  const secret = (await at(A)).room;
  const wire = await C.evaluate(async secret => {
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('evenings:topic:' + secret)));
    const id = [...hash.subarray(0, 16)].map(b => b.toString(16).padStart(2, '0')).join('');
    await new Promise((ok, no) => { const s = document.createElement('script'); s.src = 'vendor/mqtt.min.js'; s.onload = ok; s.onerror = no; document.head.append(s); });
    const got = [];
    window.spy = got;
    (window.tvServers || ['wss://broker-cn.emqx.io:8084/mqtt', 'wss://broker.hivemq.com:8884/mqtt', 'wss://broker.emqx.io:8084/mqtt'])
      .forEach(u => { const c = window.mqtt.connect(u, { reconnectPeriod: 0, timerVariant: 'native' }); c.on('connect', () => c.subscribe('evenings/v1/' + id)); c.on('message', (t, m) => got.push(new TextDecoder().decode(m))); });
    return !!secret && !id.includes(secret);
  }, secret);
  await C.waitForTimeout(3000);
  await B.fill('#wtInput', 'secret-hello'); await B.tap('#wtSend');
  await until(() => C.evaluate(() => window.spy.length > 0));
  expect('服务器上只看得到乱码', wire && await C.evaluate(() => window.spy.length > 0 && !window.spy.join().match(/secret-hello|阿岚|另一部|chat/)), true);

  // 关掉播放器：还在房间里，能聊天，能再进去
  await A.evaluate(() => { closePlayer(); switchPage('home'); }); await A.waitForTimeout(600);
  expect('我退出播放，朋友照常放', (await at(B)).paused, false);
  await shot(A, '6home');
  await A.tap('#tvPill'); await A.waitForTimeout(400); await shot(A, '7away');
  await A.tap('#tvStrip');
  expect('点一下又回到朋友那里', await until(async () => { const s = await at(A); return s.name === '另一部' && !s.paused && await near(A, B); }, 20000), true);

  // 重开网页自动回到房间；离开后就断开
  await B.reload({ waitUntil: 'domcontentloaded' }); await ready(B);
  expect('重开网页，自动回到房间', await until(async () => (await at(B)).room === secret && (await at(B)).servers > 0, 20000), true);
  expect('聊天记录也在', await until(() => B.evaluate(() => { if (!wtPanelOpen) wtOpenPanel(); return wtMsgs.textContent.includes('这段好好看'); })), true);
  B.once('dialog', d => d.accept());
  await B.evaluate(() => { if (!wtPanelOpen) wtOpenPanel(); });
  await B.tap('#tvLeave'); await B.getByText('离开', { exact: true }).last().tap(); await B.waitForTimeout(1200);
  expect('离开后断开', await B.evaluate(() => tvRoom().room + '' + tvRoom().servers + localStorage.tv_room), 'null0undefined');
  expect('我这边看到他走了', await until(() => A.evaluate(() => { if (!wtPanelOpen) wtOpenPanel(); return wtMsgs.textContent.includes('阿岚 走了'); })), true);

  // 从首页直接一起看：先建房间，再挑片
  A.once('dialog', d => d.accept());
  await A.tap('#tvLeave'); await A.getByText('离开', { exact: true }).last().tap(); await A.waitForTimeout(1200);
  await A.evaluate(() => { if (wtPanelOpen) wtClosePanel(); closePlayer(); });
  await A.waitForTimeout(600); await shot(A, '8gate');
  await A.tap('#tvGate'); await A.waitForTimeout(400); await shot(A, '9gate_lobby');
  await A.tap('#tvCreate');
  const invite = await A.evaluate(() => window.shared);
  expect('没放片也能建房间、叫人', /#room=[\w-]{22}$/.test(invite) && !invite.includes('《'), true);
  expect('连上服务器（首页）', await until(async () => (await at(A)).servers > 0, 25000), true);
  await B.goto(invite.slice(invite.indexOf('http'))); // 网页本来就开着，只是换了链接
  await B.waitForSelector('.tv-join', { timeout: 8000 }); await B.tap('.tv-join .tv-go');
  expect('首页房间里看到 2 人', await until(async () => (await Promise.all([A, B].map(p => p.evaluate(() => Object.keys(wtOnline).length)))).join() === '2,2'), true);
  await A.fill('#wtInput', '看哪部？'); await A.tap('#wtSend');
  expect('没放片也能聊', await until(() => B.evaluate(() => wtMsgs.textContent.includes('看哪部？'))), true);
  await shot(A, '10gate_chat');
  await A.evaluate(() => wtClosePanel());
  await open(A, film('3', '第三部'));
  expect('挑好片，朋友那边一起放', await until(async () => { const s = await at(B); return s.name === '第三部' && !s.paused && s.t > 0.3; }, 25000), true);
  expect('进度对上（首页）', await until(() => near(A, B)), true);

  await browser.close(); server.close();
  if (failed) { console.log(`有 ${failed} 处没通过`); process.exit(1); }
  console.log('一起看全部通过');
})().catch(e => { console.log('检查出错', e); process.exit(1); });
