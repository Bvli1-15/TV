// SPDX-License-Identifier: AGPL-3.0-or-later
// 手势：两侧长按 1 秒 2 倍速，下滑锁定 2 倍、上滑锁定 3 倍；左侧上下滑亮度；
// 左右滑调进度，中间的小框先给你看那一刻的画面
/* global Hls, videoEl, hlsInst, playerCurM3u8, vidSpeed:writable, seekLockUntil:writable, resumeCancel, _lpEnd, effGesture, progressFill, timeDisplay, fmtTime */
(() => {
  'use strict';

  // ===== 可以自己改的地方 =====
  const HOLD_MS = 1000;   // 按多久触发倍速（毫秒），1000 = 1 秒
  const HOLD_RATE = 2;    // 按住时的倍速，下滑锁定的也是它
  const UP_RATE = 3;      // 按住后上滑的倍速
  const LOCK_PX = 40;     // 触发后滑多远算锁定
  const EDGE = 0.3;       // 左右各占画面宽度的多少算“两侧”
  const SCRUB_MAX = 900;  // 左右滑过整个画面，最多快进或后退多少秒
  const MAIN_SECONDS = 180; // 短于这个时长的视频不拦截滑动，避免影响刷信息流
  // TVBox Web 的全屏用哪种：true = 网页全屏（有手势，留着网址栏）；false = 系统全屏（没有网址栏，也没有手势）
  const WEB_FULLSCREEN = true;
  // ============================

  // 网页自带手势、又装了脚本时，只让先启动的那个生效
  if (window.__edge2x || document.documentElement.hasAttribute('data-edge2x-on')) return;
  window.__edge2x = true;
  document.documentElement.setAttribute('data-edge2x-on', '1');

  const MOVE = 14; // 手指抖动在这个范围内不算滑动

  /* ---------- TVBox Web 专用 ---------- */
  // 它自带网页全屏，但在 iPhone 上会同时把视频送进系统播放器，盖住自己的全屏。
  // 只去掉“送进系统播放器”这一下，全屏按钮、选集、字幕都还是网站自己的。
  const TVBOX = !!(document.getElementById('playerOverlay') && document.getElementById('videoEl') &&
    document.getElementById('btnFullscreen'));
  if (TVBOX) {
    const s = document.createElement('script');
    s.textContent = (WEB_FULLSCREEN ? 'HTMLVideoElement.prototype.webkitEnterFullscreen=function(){};' +
      'HTMLVideoElement.prototype.webkitEnterFullScreen=function(){};' : '');
    document.documentElement.appendChild(s);
    s.remove();
  }

  /* ---------- 小工具 ---------- */
  const playing = v => !v.paused && !v.ended && v.readyState > 1;
  const isMain = v => !v.muted && !(v.duration < MAIN_SECONDS);
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

  function el(css, text) {
    const d = document.createElement('div');
    d.style.cssText = 'all:initial;box-sizing:border-box;white-space:nowrap;pointer-events:none;-webkit-user-select:none;user-select:none;' +
      'font-family:-apple-system,sans-serif;' + css;
    if (text) d.textContent = text;
    return d;
  }

  // 有些网站的横屏是把播放器转 90° 做的，这里算出画面实际转了多少
  function geometry(v) {
    let angle = 0;
    for (let n = v; n instanceof Element; n = n.parentElement || (n.getRootNode() || {}).host) {
      const t = getComputedStyle(n).transform;
      if (t && t !== 'none') {
        const m = new DOMMatrixReadOnly(t);
        angle += Math.atan2(m.b, m.a);
      }
    }
    const r = v.getBoundingClientRect();
    const cos = Math.cos(angle), sin = Math.sin(angle);
    const side = Math.abs(sin) > 0.7;
    return {
      cos, sin, angle,
      cx: r.left + r.width / 2, cy: r.top + r.height / 2,
      w: side ? r.height : r.width, h: side ? r.width : r.height
    };
  }
  // 屏幕坐标 → 画面自己的坐标（左上角为 0,0）
  function toLocal(g, x, y) {
    const dx = x - g.cx, dy = y - g.cy;
    return { x: dx * g.cos + dy * g.sin + g.w / 2, y: -dx * g.sin + dy * g.cos + g.h / 2 };
  }

  // 提示放在画面顶部中间；popover 能进浏览器顶层，不会被网站盖住
  function showTip(node, g) {
    const up = g.h / 2 - 30;
    node.style.left = g.cx + g.sin * up + 'px';
    node.style.top = Math.max(g.cy - g.cos * up, 30) + 'px';
    node.style.transform = 'translate(-50%,-50%) rotate(' + g.angle + 'rad)';
    document.documentElement.appendChild(node);
    if (!node.showPopover) return;
    try {
      node.setAttribute('popover', 'manual');
      node.showPopover();
    } catch (_) {
      node.removeAttribute('popover');
    }
  }
  const TIP = 'position:fixed;inset:auto;margin:0;border:0;overflow:visible;z-index:2147483647;' +
    'background:rgba(0,0,0,.65);color:#fff;white-space:nowrap;text-align:center;';

  /* ---------- 倍速 ---------- */
  let hold = null;
  let lock = null; // 松手后保持的倍速
  let pill = null;

  function keepRate() {
    if (hold && hold.v.playbackRate !== hold.rate && hold.fights++ < 8) {
      hold.v.playbackRate = hold.rate;
    }
  }

  function startHold(v, base, g) {
    endHold(true);
    if (lock && lock.v === v) base = lock.base;
    lock = null;
    hold = { v, base, rate: HOLD_RATE, zone: '', fights: 0 };
    v.addEventListener('ratechange', keepRate);
    v.playbackRate = hold.rate;
    pill = el(TIP + 'padding:6px 16px;border-radius:16px;font-size:15px;font-weight:600;', hold.rate + 'X');
    showTip(pill, g);
  }

  // 等待触发时的进度条，走满才变成 2X
  const HINT_MS = 600;
  let hint = null;
  function showHint(g) {
    hideHint();
    hint = el(TIP + 'padding:7px 14px 9px;border-radius:14px;');
    const bar = el('display:block;width:90px;height:4px;margin:7px auto 0;border-radius:2px;background:rgba(255,255,255,.3);overflow:hidden;');
    const fill = el('display:block;height:4px;width:0;background:#fff;transition:width ' + (HOLD_MS - HINT_MS) + 'ms linear;');
    bar.appendChild(fill);
    hint.append(el('display:block;color:#fff;font-size:13px;text-align:center;', '继续按住'), bar);
    showTip(hint, g);
    fill.getBoundingClientRect();
    fill.style.width = '100%';
  }
  function hideHint() {
    if (hint) { hint.remove(); hint = null; }
  }

  // dy：触发后竖直滑了多少，向下为正
  function updateHold(dy) {
    if (!hold) return;
    hold.zone = dy <= -LOCK_PX ? 'up' : dy >= LOCK_PX ? 'down' : '';
    const rate = hold.zone === 'up' ? UP_RATE : HOLD_RATE;
    if (rate !== hold.rate) {
      hold.rate = rate;
      hold.fights = 0;
      hold.v.playbackRate = rate;
    }
    pill.textContent = rate + 'X';
    // 滑到锁定位置时标签变白底，表示现在松手就会锁住
    pill.style.background = hold.zone ? '#fff' : 'rgba(0,0,0,.65)';
    pill.style.color = hold.zone ? '#000' : '#fff';
  }

  function endHold(cancelled) {
    if (!hold) return;
    const { v, base, rate, zone } = hold;
    v.removeEventListener('ratechange', keepRate);
    hold = null;
    const keep = zone && !cancelled;
    const next = keep ? rate : base;
    lock = keep ? { v, base, rate, since: Date.now() } : null;
    v.playbackRate = next;
    // 告诉网站现在是几倍，它换集、恢复速度时才不会改回去
    if (TVBOX) try { vidSpeed = next; } catch (_) {}
    // 网站自己也有长按逻辑时，防止它松手后又把速度改掉
    setTimeout(() => { if (!hold) v.playbackRate = next; }, 60);
    if (pill) { pill.remove(); pill = null; }
  }

  // 换集、重新加载后网站会把速度重置成 1，锁定时补回去
  for (const type of ['loadeddata', 'playing']) {
    document.addEventListener(type, e => {
      if (lock && !hold && e.target === lock.v && lock.v.playbackRate === 1) lock.v.playbackRate = lock.rate;
    }, true);
  }
  // 控制栏上的“1x”和倍速菜单，跟着实际速度走
  if (TVBOX) {
    document.addEventListener('ratechange', e => {
      if (e.target !== videoEl) return;
      const rate = videoEl.playbackRate;
      const label = document.querySelector('#btnSpeed span');
      if (label) label.textContent = rate + 'x';
      document.querySelectorAll('.speed-item').forEach(n => n.classList.toggle('active', parseFloat(n.dataset.speed) === rate));
    }, true);
  }
  // 在网站菜单里另选了倍速，就听网站的，解除锁定
  document.addEventListener('ratechange', e => {
    if (lock && !hold && e.target === lock.v && lock.v.readyState > 1 &&
        Date.now() - lock.since > 400 && lock.v.playbackRate !== lock.rate) lock = null;
  }, true);

  /* ---------- 左侧竖滑调亮度 ---------- */
  let light = 1; // 1 = 原画面
  let hud = null, hudText, hudBar, hudFill, hudTimer = 0;

  function showHud(g, text, part) {
    clearTimeout(hudTimer);
    if (!hud) {
      hud = el(TIP + 'padding:8px 16px 10px;border-radius:12px;');
      hudText = el('display:block;color:#fff;font-size:14px;text-align:center;');
      hudBar = el('display:block;width:140px;height:4px;margin:8px auto 0;border-radius:2px;background:rgba(255,255,255,.3);overflow:hidden;');
      hudFill = el('display:block;height:4px;width:0;background:#fff;');
      hudBar.appendChild(hudFill);
      hud.append(hudText, hudBar);
    }
    hudText.textContent = text;
    hudBar.style.display = part === null ? 'none' : 'block';
    if (part !== null) hudFill.style.width = part * 100 + '%';
    if (!hud.isConnected) showTip(hud, g);
  }
  function hideHud(ms) {
    clearTimeout(hudTimer);
    hudTimer = setTimeout(() => { if (hud) hud.remove(); }, ms);
  }

  function applyLight(v) {
    if (light === 1) v.style.removeProperty('filter');
    else v.style.setProperty('filter', 'brightness(' + light + ')', 'important');
  }

  function slide(v, from, dy, g) {
    const d = -dy / (g.h * 0.7); // 滑过画面高度的七成 = 100%
    light = Math.round(clamp(from + d, 0.1, 1.5) * 100) / 100;
    applyLight(v);
    showHud(g, '亮度 ' + Math.round(light * 100) + '%', light / 1.5);
  }

  /* ---------- 左右滑调进度 ---------- */
  // 小框里是另一个静音的小播放器，只下载要看的那一小段，用最低画质；正片照常放，松手才跳过去
  let peek = null, peekIdle = 0;

  function clock(sec) {
    const s = Math.round(Math.abs(sec)), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
    return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s % 60).padStart(2, '0');
  }

  function closePeek() {
    clearTimeout(peekIdle);
    if (!peek) return;
    clearTimeout(peek.timer);
    if (peek.hls) peek.hls.destroy();
    else { peek.video.removeAttribute('src'); peek.video.load(); }
    peek.box.remove();
    peek = null;
  }

  function openPeek(v, g) {
    clearTimeout(peekIdle);
    const main = TVBOX ? hlsInst : null;
    const key = main ? main.url : v.currentSrc;
    if (peek && peek.key !== key) closePeek();
    if (!peek) {
      const box = el(TIP + 'padding:6px 6px 8px;border-radius:14px;background:rgba(18,18,18,.82);');
      const frame = el('display:block;position:relative;overflow:hidden;border-radius:9px;background:#000;');
      const fill = 'position:absolute;left:0;top:0;width:100%;height:100%;object-fit:contain;transition:opacity .12s;';
      const video = document.createElement('video'), still = document.createElement('canvas');
      video.muted = video.defaultMuted = true;
      video.playsInline = true;
      video.setAttribute('playsinline', '');
      video.disableRemotePlayback = true;
      video.preload = 'auto';
      video.style.cssText = still.style.cssText = fill;
      frame.append(video, still);
      const time = el('display:block;margin-top:7px;color:#fff;font-size:17px;font-weight:600;line-height:1.2;text-align:center;font-variant-numeric:tabular-nums;');
      const diff = el('display:block;margin-top:2px;color:rgba(255,255,255,.65);font-size:12px;line-height:1.2;text-align:center;font-variant-numeric:tabular-nums;');
      box.append(frame, time, diff);
      const me = peek = { key, box, frame, video, still, time, diff, hls: null, want: v.currentTime, asked: -1, askedAt: 0, timer: 0, ready: false };
      video.addEventListener('loadedmetadata', () => { if (peek === me) look(true); });
      // 有的 iPhone 要先放一下才肯画出画面；静音，放一下就停
      video.addEventListener('loadeddata', () => {
        const go = video.play();
        if (go) go.then(() => video.pause(), () => {});
      }, { once: true });
      video.addEventListener('seeked', () => { if (peek === me) { me.ready = true; still.style.opacity = '0'; video.style.opacity = '1'; } });
      const fail = () => { if (peek === me) frame.style.display = 'none'; }; // 拿不到画面就只显示时间
      if (main) {
        const h = me.hls = new Hls({
          autoStartLoad: false, startLevel: 0, testBandwidth: false, enableWorker: true,
          maxBufferLength: 2, maxMaxBufferLength: 4, backBufferLength: 0, fragLoadingMaxRetry: 1
        });
        h.on(Hls.Events.MANIFEST_PARSED, () => { h.autoLevelCapping = 0; h.startLoad(me.want); });
        h.on(Hls.Events.ERROR, (_, d) => { if (d.fatal) fail(); });
        h.loadSource(key);
        h.attachMedia(video);
      } else if (key && !(TVBOX && playerCurM3u8 && /^blob:/.test(key))) {
        video.addEventListener('error', fail);
        video.src = key;
      } else fail();
    }
    const ratio = v.videoWidth && v.videoHeight ? v.videoWidth / v.videoHeight : 16 / 9;
    const w = Math.round(Math.min(g.w * 0.44, 300, g.h * 0.52 * ratio));
    peek.frame.style.width = w + 'px';
    peek.frame.style.height = Math.round(w / ratio) + 'px';
    if (!peek.ready) { // 新画面没到之前，先放着现在这一帧
      try {
        peek.still.width = w * 2;
        peek.still.height = Math.round(w / ratio) * 2;
        peek.still.getContext('2d').drawImage(v, 0, 0, peek.still.width, peek.still.height);
      } catch (_) {}
    }
    if (!peek.box.isConnected) showTip(peek.box, g);
    peek.box.style.left = g.cx + 'px';
    peek.box.style.top = g.cy + 'px';
    peek.box.style.transform = 'translate(-50%,-50%) rotate(' + g.angle + 'rad)';
    peek.box.style.opacity = '1';
  }

  // 手指一直在动时隔一会儿才取一次画面；上一张还没到，就先等它
  function look(now) {
    const p = peek, v = p.video;
    clearTimeout(p.timer);
    p.timer = 0;
    if (!v.readyState) return; // 片子信息到了会再来一次
    const wait = now ? 0 : v.seeking && Date.now() - p.askedAt < 1500 ? 200 : Math.max(0, 180 - (Date.now() - p.askedAt));
    if (wait) { p.timer = setTimeout(() => { if (peek === p) look(); }, wait); return; }
    if (Math.abs(p.want - p.asked) < 0.4) return;
    p.asked = p.want;
    p.askedAt = Date.now();
    if (p.ready) v.style.opacity = '.45';
    v.currentTime = p.want;
  }

  function scrub(p, dx) {
    const total = p.v.duration, part = dx / p.g.w;
    // 滑一点点就细调，滑得越远跳得越快
    const move = Math.sign(part) * Math.pow(Math.abs(part), 1.5) * clamp(total / 4, 60, SCRUB_MAX);
    p.to = clamp(p.from + move, 0, Math.max(0, total - 3));
    const d = Math.round(p.to - p.from);
    peek.want = p.to;
    peek.time.textContent = clock(p.to) + ' / ' + clock(total);
    peek.diff.textContent = d ? (d > 0 ? '快进 ' : '后退 ') + clock(d) : '松手不变';
    if (!peek.timer) look();
  }

  function endScrub(p) {
    if (peek) {
      clearTimeout(peek.timer);
      peek.timer = 0;
      peek.box.style.opacity = '0'; // 留着不拆，30 秒内再滑不用重新加载
      clearTimeout(peekIdle);
      peekIdle = setTimeout(closePeek, 30000);
    }
    if (!p || Math.abs(p.to - p.from) < 1) return;
    if (TVBOX) try {
      resumeCancel();
      seekLockUntil = Date.now() + 800;
      // 暂停时网站不会自己刷新进度条和时间
      progressFill.style.width = p.to / p.v.duration * 100 + '%';
      timeDisplay.textContent = fmtTime(p.to) + ' / ' + fmtTime(p.v.duration);
    } catch (_) {}
    p.v.currentTime = p.to;
  }

  /* ---------- 手势 ---------- */
  let press = null;

  function videoAt(x, y, path) {
    const roots = new Set([document]);
    for (const n of path) if (n instanceof ShadowRoot) roots.add(n);
    for (const root of roots) {
      for (const v of root.querySelectorAll('video')) {
        const r = v.getBoundingClientRect();
        if (r.width >= 90 && r.height >= 90 &&
            x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return v;
      }
    }
    return null;
  }

  const CONTROL = 'button,a,input,select,textarea,[role=button],[role=slider],' +
    '[class*=progress],[class*=control-bar],[class*=controlbar]' +
    (TVBOX ? ',.video-controls,.ps-modal,.fs-ep-modal' : '');

  function cancelPress() {
    if (press) { clearTimeout(press.timer); clearTimeout(press.hintTimer); }
    hideHint();
    press = null;
  }
  // 跟设置里的“手势控制”走；播放器面板里那个只管当前这部片
  function enabled() {
    if (!TVBOX) return true;
    try { return effGesture(); } catch (_) { return true; }
  }

  // 关掉时，锁着的倍速和调暗的画面都还原，不然没有手势可以调回来
  if (TVBOX) document.addEventListener('click', e => {
    if (!(e.target instanceof Element) || !e.target.closest('#swGesture,#psSwGesture') || enabled()) return;
    abort();
    if (lock) {
      const { v, base } = lock;
      lock = null;
      v.playbackRate = base;
      try { vidSpeed = base; } catch (_) {}
    }
    light = 1;
    applyLight(videoEl);
  });

  function abort() {
    if (press && press.scrub) endScrub(null);
    cancelPress();
    endHold(true);
    hideHud(0);
  }

  addEventListener('touchstart', e => {
    if (e.touches.length > 1) { abort(); return; }
    cancelPress();
    if (!enabled()) return;
    const path = e.composedPath();
    const t = e.touches[0];
    const v = videoAt(t.clientX, t.clientY, path);
    if (!v || !v.readyState) return;

    const target = path[0];
    if (target instanceof Element && target !== v && target.closest(CONTROL) &&
        !(TVBOX && target.closest('#centerPlay'))) return; // 中间的大播放键上也能起手滑，点它照旧归网站
    if (TVBOX && !(target instanceof Element && target.closest('#videoWrap'))) return; // 上面盖着弹窗时不响应

    const g = geometry(v);
    const at = toLocal(g, t.clientX, t.clientY);
    const fx = at.x / g.w, fy = at.y / g.h;
    if (fy < 0.12 || fy > 0.8) return;      // 避开顶栏和进度条
    if (!playing(v) || (fx > EDGE && fx < 1 - EDGE)) { // 中间和暂停时，只管左右滑，别的都还给网站
      if (!isMain(v)) return;
      press = { v, g, target, blocked: false, at, held: false, moved: false, waiting: false, slide: false, scrub: false, timer: 0, hintTimer: 0 };
      return;
    }

    // 拦住 iOS 的放大镜、选字和页面滚动
    const blocked = isMain(v) && e.cancelable;
    if (blocked) e.preventDefault();
    // TVBox Web 自己有“长按 0.5 秒 2 倍速”，两侧交给这里的 3 秒规则
    if (blocked && TVBOX) e.stopImmediatePropagation();

    const base = v.playbackRate || 1;
    const me = press = {
      v, g, target, blocked, at, x: t.clientX, y: t.clientY,
      held: false, moved: false, waiting: false, slide: false, scrub: false, from: 1, timer: 0, hintTimer: 0
    };
    if (HOLD_MS > HINT_MS * 2) {
      me.hintTimer = setTimeout(() => {
        if (press !== me || !playing(v)) return;
        me.waiting = true;
        showHint(g);
      }, HINT_MS);
    }
    me.timer = setTimeout(() => {
      hideHint();
      if (press !== me || !playing(v)) return;
      me.held = true;
      me.at = me.last || me.at;
      startHold(v, base, g);
    }, HOLD_MS);
  }, { capture: true, passive: false });

  addEventListener('touchmove', e => {
    if (!press) return;
    const p = press, t = e.touches[0];
    const now = toLocal(p.g, t.clientX, t.clientY);
    p.last = now;
    if (!p.held && !p.moved) {
      const dx = now.x - p.at.x, dy = now.y - p.at.y;
      // 已经按了一会儿，手指难免会挪，放宽一些
      if (Math.hypot(dx, dy) <= (p.waiting ? MOVE * 2 : MOVE)) return;
      p.moved = true;
      clearTimeout(p.timer);
      clearTimeout(p.hintTimer);
      hideHint();
      if (p.blocked && p.at.x < p.g.w / 2 && Math.abs(dy) > Math.abs(dx)) {
        p.from = light;
        p.slide = true;
        p.at = now; // 从这里开始算，避免数值跳一下
      } else if (Math.abs(dx) > Math.abs(dy) * 1.2 && p.v.duration > 0 && p.v.duration < Infinity) {
        p.scrub = true;
        p.from = p.to = p.v.currentTime;
        p.at = now;
        if (TVBOX) try { _lpEnd(); } catch (_) {} // 停掉网站自己的长按计时
        openPeek(p.v, p.g);
      }
    }
    if (!p.held && !p.slide && !p.scrub) return;
    if (e.cancelable) e.preventDefault();
    e.stopImmediatePropagation(); // 别让网站同时把它当成拖进度
    if (p.held) updateHold(now.y - p.at.y);
    else if (p.scrub) scrub(p, now.x - p.at.x);
    else slide(p.v, p.from, now.y - p.at.y, p.g);
  }, { capture: true, passive: false });

  addEventListener('touchend', e => {
    if (!press) return;
    const p = press;
    cancelPress();
    if (p.held || p.slide || p.scrub) {
      if (e.cancelable) e.preventDefault();
      if (p.held) endHold();
      else if (p.scrub) endScrub(p);
      else hideHud(500);
      return;
    }
    // 前面拦了默认行为，这里把正常的“点一下”还给网站
    if (p.blocked && !p.moved && !p.waiting) {
      setTimeout(() => {
        if (e.defaultPrevented) return;
        p.target.dispatchEvent(new MouseEvent('click', {
          bubbles: true, cancelable: true, composed: true, view: window,
          clientX: p.x, clientY: p.y
        }));
      }, 0);
    }
  }, { capture: true, passive: false });

  addEventListener('touchcancel', abort, true);
  addEventListener('pagehide', abort);
  // 换集、换片、关掉播放器时，小框里的那份也收走
  document.addEventListener('emptied', e => { if (peek && e.target !== peek.video) closePeek(); }, true);
  document.addEventListener('visibilitychange', () => { if (document.hidden) abort(); });
  addEventListener('contextmenu', e => {
    if (hold || (press && press.blocked)) e.preventDefault();
  }, true);

  /* ---------- 让视频留在页面里播放，别一播放就跳进系统播放器 ---------- */
  function prep(v) {
    if (!v.hasAttribute('playsinline')) v.setAttribute('playsinline', '');
    v.style.setProperty('-webkit-touch-callout', 'none');
    v.style.setProperty('-webkit-user-select', 'none');
  }
  const scan = () => document.querySelectorAll('video').forEach(prep);
  scan();
  let queued = false;
  new MutationObserver(() => {
    if (queued) return;
    queued = true;
    setTimeout(() => { queued = false; scan(); }, 300);
  }).observe(document.documentElement, { childList: true, subtree: true });
  document.addEventListener('playing', e => {
    const v = e.target;
    if (!(v instanceof HTMLVideoElement)) return;
    prep(v);
    if (light !== 1 && isMain(v)) applyLight(v); // 换集后沿用刚才的亮度
  }, true);
})();
