// SPDX-License-Identifier: AGPL-3.0-or-later
// 手势：两侧长按 3 秒 2 倍速，下滑锁定 2 倍、上滑锁定 3 倍；左侧上下滑亮度，右侧上下滑音量
(() => {
  'use strict';

  // ===== 可以自己改的地方 =====
  const HOLD_MS = 3000;   // 按多久触发倍速（毫秒），3000 = 3 秒
  const HOLD_RATE = 2;    // 按住时的倍速，下滑锁定的也是它
  const UP_RATE = 3;      // 按住后上滑的倍速
  const LOCK_PX = 40;     // 触发后滑多远算锁定
  const EDGE = 0.3;       // 左右各占画面宽度的多少算“两侧”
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
  // 完整版自己占着音频通道，轻量版没有
  const TV_AUDIO = TVBOX && !!document.getElementById('btnWatchTogether');
  // 这个函数在网页自己的环境里运行：一个视频只能接一次音频，网站已经接了，音量就加在它那条线上
  /* global videoEl, _mediaAudio, _mediaAudioCtx, mediaAudio */
  function tvboxAudio() {
    const d = document.documentElement;
    let gain = null, src = null, dead = false;
    document.addEventListener('edge2x-audio', () => {
      const want = d.getAttribute('data-edge2x-vol');
      d.removeAttribute('data-edge2x-vol');
      d.removeAttribute('data-edge2x-ok');
      try {
        const url = videoEl.currentSrc || '';
        if (!url.startsWith('blob:') && !(_mediaAudio && !/\.m3u8/i.test(url))) return;
        if (!_mediaAudioCtx) _mediaAudioCtx = new AudioContext();
        if (_mediaAudioCtx.state !== 'running') _mediaAudioCtx.resume().catch(() => {});
        if (want === null || _mediaAudioCtx.state !== 'running') return;
        const a = mediaAudio();
        if (!a || a.src.mediaElement !== videoEl) return;
        if (dead) return;
        if (src !== a.src) {
          gain = a.ctx.createGain();
          a.src.disconnect(a.ctx.destination);
          a.src.connect(gain);
          gain.connect(a.ctx.destination);
          src = a.src;
          // 10 秒都没信号，说明声音不走这条线，改用静音开关
          const probe = a.ctx.createAnalyser(), data = new Float32Array(probe.fftSize);
          src.connect(probe);
          let n = 0;
          const timer = setInterval(() => {
            if (videoEl.paused || videoEl.muted) return;
            probe.getFloatTimeDomainData(data);
            if (data.some(x => x !== 0)) { dead = false; clearInterval(timer); }
            else if (++n === 40) { dead = true; gain.gain.value = 1; d.setAttribute('data-edge2x-dead', '1'); }
          }, 250);
        }
        gain.gain.value = +want;
        d.setAttribute('data-edge2x-ok', '1');
      } catch (_) {}
    });
  }
  // 不带参数 = 只唤醒音频；带参数 = 设音量，返回是否成功
  function tvAudio(x) {
    const d = document.documentElement;
    if (x !== undefined) d.setAttribute('data-edge2x-vol', x);
    document.dispatchEvent(new Event('edge2x-audio'));
    const ok = d.hasAttribute('data-edge2x-ok');
    d.removeAttribute('data-edge2x-ok');
    return ok;
  }
  if (TVBOX) {
    const s = document.createElement('script');
    s.textContent = (WEB_FULLSCREEN ? 'HTMLVideoElement.prototype.webkitEnterFullscreen=function(){};' +
      'HTMLVideoElement.prototype.webkitEnterFullScreen=function(){};' : '') +
      '(' + tvboxAudio + ')();';
    document.documentElement.appendChild(s);
    s.remove();
  }

  /* ---------- 小工具 ---------- */
  const playing = v => !v.paused && !v.ended && v.readyState > 1;
  const silenced = new WeakSet(); // 被你滑成静音的视频，还要能滑回来
  const isMain = v => (!v.muted || silenced.has(v)) && !(v.duration < MAIN_SECONDS);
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
  // 在网站菜单里另选了倍速，就听网站的，解除锁定
  document.addEventListener('ratechange', e => {
    if (lock && !hold && e.target === lock.v && lock.v.readyState > 1 &&
        Date.now() - lock.since > 400 && lock.v.playbackRate !== lock.rate) lock = null;
  }, true);

  /* ---------- 音量 ---------- */
  // iPhone / iPad 上 video.volume 会假装改成功，随后弹回 1，所以直接按系统判断。
  // 能安全接入 Web Audio 的片源用增益调，其余只能静音 / 取消静音
  const canVolume = !(/iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (/Mac/.test(navigator.platform) && navigator.maxTouchPoints > 1));
  // 记住上次的音量，刷新、换片后沿用；低于 10% 不沿用，免得下次以为没声音
  const VOL_KEY = 'edge2x-volume';
  let vol = 1;
  try {
    const x = parseFloat(localStorage.getItem(VOL_KEY));
    if (x >= 0.1 && x <= 2) vol = x;
  } catch (_) {}
  const saveVol = () => { try { localStorage.setItem(VOL_KEY, vol); } catch (_) {} };
  // 耳朵对音量不是线性的，平方一下，滑起来才听得出变化
  const toGain = x => x <= 1 ? x * x : x;
  const gains = new WeakMap();
  let actx = null;
  let restored = false;

  // 跨域又没授权的片源接进来会彻底没声音，所以只碰确定安全的
  const tappable = v => {
    const s = v.currentSrc || '';
    return s.startsWith('blob:') || (!!s && v.crossOrigin !== null && !/\.m3u8/i.test(s));
  };

  // iOS 要求在手指操作里启动音频处理
  function prepareAudio(v) {
    if (TV_AUDIO) {
      if (canVolume || !v) return;
      tvAudio();
      if (vol !== 1 && !restored) setTimeout(() => { restored = restored || tvAudio(toGain(vol)); }, 200);
      return;
    }
    if (vol !== 1 && v && tappable(v)) setTimeout(() => gainOf(v), 200);
    if (!canVolume && !actx && v && tappable(v)) {
      try { actx = new AudioContext(); } catch (_) {}
    }
    if (actx && actx.state !== 'running') actx.resume().catch(() => {});
  }

  function gainOf(v) {
    const old = gains.get(v);
    if (old) return old.dead ? null : old.gain;
    if (!actx || actx.state !== 'running' || !tappable(v)) return null;
    try {
      const src = actx.createMediaElementSource(v);
      const gain = actx.createGain(), probe = actx.createAnalyser();
      gain.gain.value = toGain(vol);
      src.connect(gain);
      gain.connect(actx.destination);
      src.connect(probe);
      const rec = { gain, dead: false };
      gains.set(v, rec);
      // 有些片源接上了但声音不走这里，10 秒没信号就改用静音开关
      const data = new Float32Array(probe.fftSize);
      let n = 0;
      const timer = setInterval(() => {
        if (v.paused || v.muted) return;
        probe.getFloatTimeDomainData(data);
        if (data.some(x => x !== 0)) { rec.dead = false; clearInterval(timer); }
        else if (++n === 40) { rec.dead = true; gain.gain.value = 1; }
      }, 250);
      return gain;
    } catch (_) {
      gains.set(v, { dead: true });
      return null;
    }
  }

  /* ---------- 亮度 / 音量竖滑 ---------- */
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

  function beginSlide(v, left) {
    if (left) return { kind: 'light', from: light };
    if (canVolume) return { kind: 'vol', from: v.muted ? 0 : v.volume, max: 1, set: x => { v.volume = x; } };
    if (TV_AUDIO) {
      if (tvAudio(toGain(vol))) {
        restored = true;
        return { kind: 'vol', from: v.muted ? 0 : vol, max: 2, set: x => { vol = x; tvAudio(toGain(x)); } };
      }
      const dead = document.documentElement.hasAttribute('data-edge2x-dead');
      return { kind: tappable(v) && !dead ? 'wait' : 'mute' };
    }
    const gain = gainOf(v);
    if (gain) return { kind: 'vol', from: v.muted ? 0 : vol, max: 2, set: x => { vol = x; gain.gain.value = toGain(x); } };
    if (tappable(v) && !gains.has(v)) return { kind: 'wait' };
    return { kind: 'mute' };
  }

  function slide(v, s, dy, g) {
    const d = -dy / (g.h * 0.7); // 滑过画面高度的七成 = 100%
    if (s.kind === 'light') {
      light = Math.round(clamp(s.from + d, 0.1, 1.5) * 100) / 100;
      applyLight(v);
      showHud(g, '亮度 ' + Math.round(light * 100) + '%', light / 1.5);
    } else if (s.kind === 'vol') {
      const x = clamp(s.from + d, 0, s.max);
      s.set(x);
      if (x > 0 && v.muted) v.muted = false;
      showHud(g, '音量 ' + Math.round(x * 100) + '%', x / s.max);
    } else if (s.kind === 'wait') {
      showHud(g, '松手再滑一次就能调音量', null);
    } else {
      s.mute = dy > 0;
      showHud(g, s.mute ? '松手静音' : '松手开声音', null);
    }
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
  function abort() {
    cancelPress();
    endHold(true);
    hideHud(0);
  }

  addEventListener('touchstart', e => {
    if (e.touches.length > 1) { abort(); return; }
    cancelPress();
    const path = e.composedPath();
    const t = e.touches[0];
    const v = videoAt(t.clientX, t.clientY, path);
    if (!v || !playing(v)) return;

    const target = path[0];
    if (target instanceof Element && target !== v && target.closest(CONTROL)) return;
    if (TVBOX && !(target instanceof Element && target.closest('#videoWrap'))) return; // 上面盖着弹窗时不响应

    const g = geometry(v);
    const at = toLocal(g, t.clientX, t.clientY);
    const fx = at.x / g.w, fy = at.y / g.h;
    if (fx > EDGE && fx < 1 - EDGE) return; // 中间不管
    if (fy < 0.12 || fy > 0.8) return;      // 避开顶栏和进度条

    // 拦住 iOS 的放大镜、选字和页面滚动
    const blocked = isMain(v) && e.cancelable;
    if (blocked) e.preventDefault();
    // TVBox Web 自己有“长按 0.5 秒 2 倍速”，两侧交给这里的 3 秒规则
    if (blocked && TVBOX) e.stopImmediatePropagation();

    const base = v.playbackRate || 1;
    const me = press = {
      v, g, target, blocked, at, x: t.clientX, y: t.clientY,
      held: false, moved: false, waiting: false, slide: null, timer: 0, hintTimer: 0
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
      if (p.blocked && Math.abs(dy) > Math.abs(dx)) {
        p.slide = beginSlide(p.v, p.at.x < p.g.w / 2);
        p.at = now; // 从这里开始算，避免数值跳一下
      }
    }
    if (!p.held && !p.slide) return;
    if (e.cancelable) e.preventDefault();
    e.stopImmediatePropagation(); // 别让网站同时把它当成拖进度
    if (p.held) updateHold(now.y - p.at.y);
    else slide(p.v, p.slide, now.y - p.at.y, p.g);
  }, { capture: true, passive: false });

  addEventListener('touchend', e => {
    const c = e.changedTouches[0];
    prepareAudio(press ? press.v : c && videoAt(c.clientX, c.clientY, e.composedPath()));
    if (!press) return;
    const p = press;
    cancelPress();
    if (p.held || p.slide) {
      if (e.cancelable) e.preventDefault();
      if (p.held) endHold();
      else {
        if (p.slide.kind === 'mute') {
          if (p.slide.mute) silenced.add(p.v);
          p.v.muted = p.slide.mute;
        }
        if (p.slide.kind === 'vol' && !canVolume) saveVol();
        hideHud(500);
      }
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
