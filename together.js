// SPDX-License-Identifier: AGPL-3.0-or-later
// 和朋友一起看：私密房间 + 同步播放 + 聊天。
//
// 原版的“一起看”按影片分公开房间，消息不加密，放片就自动进。这里换掉它的底层，只留它的聊天界面：
// - 房间是一把 16 字节的随机钥匙，只写在邀请链接的 # 后面（浏览器不会把 # 后面的内容发给网站）。
// - 公共聊天服务器只负责转发：频道名由钥匙算出来，内容全部用 AES-GCM 加密，没有钥匙进不来也看不懂。
// - 同时连几台服务器，两边哪怕各断了一台也不会走散；重复收到的按编号丢掉。
// - 播放状态是共用的一份：谁都能改，改了就加一版，新的盖旧的。没有房主。
/* global mqtt, videoEl, videoWrap, playerOverlay, playerItem, playerSources, playerSrc, playerEp, playerSettings, sources, isFs,
   vidSpeed:writable, wtPendingShare:writable, wtSettings, wtProfile, wtIdentity, wtRoom, wtOnline, wtConnected:writable,
   wtPanelOpen:writable, wtLastSend:writable, wtSyncCool, openPlayer, playEp:writable, selSrc, enterFsMode:writable, exitFsMode,
   applyFsLayout, resumeCancel, toast, wtConfirm, fmtTime, showControls */
(function () {
  'use strict';
  const SERVERS = window.tvServers || [
    'wss://broker-cn.emqx.io:8084/mqtt',
    'wss://broker.hivemq.com:8884/mqtt',
    'wss://broker.emqx.io:8084/mqtt'
  ];
  const DRIFT = 1.5;        // 两边差多少秒以内不管
  const WAIT_AFTER = 1200;  // 卡住多久算“在加载”，让对方等等
  const WAIT_MAX = 25000;   // 最多等多久
  const REST = 12 * 3600e3; // 隔这么久没用，打开时不再自动回到房间

  const $ = id => document.getElementById(id);
  const root = document.documentElement;
  const now = () => performance.now();
  const store = (k, v) => { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch (e) {} };
  const load = k => { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } };
  const b64 = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const unb64 = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));

  let room = null;   // { secret, id, key }
  let clients = [];
  let seen = [];     // 收过的消息编号
  let outbox = Promise.resolve();
  let notes = [];    // 房间里的提示，如“小林 暂停了”，只在这台手机上

  /* ==================== 连接和加密 ==================== */
  const digest = async (label, secret) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('evenings:' + label + ':' + secret)));

  let lib = null;
  function getLib() {
    lib = lib || new Promise((ok, no) => {
      const s = document.createElement('script');
      s.src = 'vendor/mqtt.min.js';
      s.onload = () => ok(window.mqtt || mqtt);
      s.onerror = () => { lib = null; no(new Error('聊天组件没下载下来')); };
      document.head.appendChild(s);
    });
    return lib;
  }

  const topic = () => 'evenings/v1/' + room.id;

  async function connect() {
    if (!room || clients.length) return;
    const mine = room;
    wtSetStatus('connecting');
    let m;
    try { m = await getLib(); } catch (e) { wtSetStatus('failed'); return; }
    if (room !== mine || clients.length) return;
    clients = SERVERS.map(url => {
      const c = m.connect(url, {
        clientId: 'ev_' + b64(crypto.getRandomValues(new Uint8Array(9))), clean: true, keepalive: 30,
        connectTimeout: 10000, reconnectPeriod: 4000, protocolVersion: 4, timerVariant: 'native'
      });
      c.on('connect', () => {
        if (room !== mine) return;
        c.subscribe(topic(), { qos: 0 }, () => { if (room === mine) hello(); });
        online();
      });
      c.on('close', online);
      c.on('error', () => {});
      c.on('message', (_, payload) => { if (room === mine) receive(payload); });
      return c;
    });
  }
  function disconnect() {
    const old = clients;
    clients = [];
    old.forEach(c => { try { c.end(true); } catch (e) {} });
    wtConnected = false;
  }
  function online() {
    wtConnected = clients.some(c => c.connected);
    wtSetStatus(wtConnected ? 'connected' : 'connecting');
  }
  let helloTimer = 0;
  function hello() { // 连上（或重新连上）后：报个到，补消息，问问现在放到哪了
    clearTimeout(helloTimer);
    helloTimer = setTimeout(() => {
      if (!room) return;
      wtPublishPresence();
      wtSendSyncRequest();
      send({ type: 'state-ask' });
    }, 150);
  }

  function send(body) {
    if (!room || !wtRoom) return false;
    const mine = room, to = clients; // 离开时最后一句“走了”也要发得出去
    const full = Object.assign({}, body, { v: 1, room: room.id, senderId: wtIdentity.clientId, userId: wtIdentity.uid, nick: wtProfile.nick, ts: body.ts || Date.now() });
    outbox = outbox.then(async () => {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const box = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, mine.key, new TextEncoder().encode(JSON.stringify(full))));
      const out = new Uint8Array(12 + box.length);
      out.set(iv); out.set(box, 12);
      to.forEach(c => { if (c.connected) c.publish('evenings/v1/' + mine.id, out, { qos: 0 }); });
    }).catch(() => {});
    return wtConnected;
  }

  let inbox = Promise.resolve();
  function receive(payload) {
    if (payload.length < 30 || payload.length > 200000) return;
    const data = new Uint8Array(payload), tag = b64(data.subarray(0, 12));
    if (seen.includes(tag)) return;
    seen.push(tag);
    if (seen.length > 600) seen = seen.slice(-300);
    const mine = room;
    inbox = inbox.then(async () => {
      let p;
      try { p = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: data.subarray(0, 12) }, mine.key, data.subarray(12)))); } catch (e) { return; }
      if (mine !== room || !p || p.room !== room.id) return;
      if (p.senderId === wtIdentity.clientId && p.type !== 'presence') return;
      handle(p);
    }).catch(() => {});
  }

  function handle(p) {
    p.nick = String(p.nick || '朋友').slice(0, 16);
    const other = p.senderId !== wtIdentity.clientId;
    if (other && p.type === 'presence' && !wtOnline[p.userId]) {
      note(p.nick + ' 来了', p.userId);
      setTimeout(() => { if (room) wtPublishPresence(); }, 200); // 回个招呼，不然新来的要等十几秒才知道我在
    }
    if (other && p.type === 'presence-leave') note(p.nick + ' 走了', p.userId);
    if (p.type === 'state') return onState(p);
    if (p.type === 'state-ask') return answer();
    if (p.type === 'beat') return onBeat(p);
    if (p.type === 'hold') return onHold(p);
    if (other) store('tv_room_used', Date.now());
    const before = p.type === 'chat' ? unread() : 0;
    wtHandlePayload(p);
    if (p.type === 'sync-response') { if (wtPanelOpen) { wtMarkRead(); wtAckVisible(); } else wtUpdateBadge(); } // 断线时错过的，补到了也算看过
    if (p.type === 'chat' && (!wtPanelOpen || strips()) && typeof p.text === 'string' && (unread() > before || before >= 200)) float(p.nick, p.text.slice(0, 120));
  }
  const unread = () => wtRoom ? wtLoadChat(wtRoom.hash).messages.length : 0;

  /* ==================== 同步播放 ==================== */
  // shared：大家共用的播放状态。pos 是 at 那一刻的位置
  let shared = null;     // { film, paused, pos, at, rate, rev, by }
  let settling = 0;      // 正在换片或刚开始加载，这时的暂停、跳转都不算人按的
  const holds = {};      // 谁在加载：userId → { at, since }
  let holding = false, stuckAt = 0, beatAt = 0, fixedAt = 0, pauseTimer = 0, seekTimer = 0;
  let refused = false, triedAt = 0; // iPhone 不让自动播

  const filmNow = () => playerItem && playerOverlay.classList.contains('active') ? {
    k: String(playerItem._sourceKey || ''), id: String(playerItem.vod_id || ''), n: String(playerItem.vod_name || '').slice(0, 80),
    p: String(playerItem.vod_pic || '').slice(0, 400), from: String(playerSrc || ''), ep: playerEp,
    en: String(((playerSources[playerSrc] || [])[playerEp] || {}).name || '').slice(0, 60)
  } : null;
  const sameVod = (a, b) => !!a && !!b && a.k === b.k && a.id === b.id;
  const sameFilm = (a, b) => sameVod(a, b) && a.ep === b.ep && a.from === b.from;
  const together = () => !!shared && sameFilm(filmNow(), shared.film);
  const held = () => Object.keys(holds).length > 0;
  const expected = () => !shared ? 0 : shared.paused || held() || holding ? shared.pos : shared.pos + (now() - shared.at) / 1000 * shared.rate;
  const freeze = () => { if (shared) { shared.pos = expected(); shared.at = now(); } };

  function publish(change) {
    if (!room) return;
    const film = filmNow();
    if (!film) return;
    shared = Object.assign({ paused: videoEl.paused, rate: videoEl.playbackRate || 1 }, change, {
      film, pos: 'pos' in change ? change.pos : videoEl.currentTime || 0, at: now(),
      rev: (shared ? shared.rev : 0) + 1, by: wtIdentity.uid
    });
    beatAt = now();
    sendState();
    drawRoom();
  }
  function sendState(reply) {
    send({ type: 'state', reply: reply ? 1 : 0, film: shared.film, paused: shared.paused, pos: +expected().toFixed(2), rate: shared.rate, rev: shared.rev, by: shared.by });
  }
  function answer() { if (shared) setTimeout(() => { if (shared) sendState(true); }, 60 + Math.random() * 300); }

  const text = (v, n) => typeof v === 'string' && v.length <= n;
  function onState(p) {
    const f = p.film;
    if (!f || !text(f.k, 60) || !text(f.id, 60) || !text(f.n, 80) || !text(f.p, 400) || !text(f.from, 80) || !text(f.en, 60)) return;
    if (!Number.isInteger(f.ep) || f.ep < 0 || !(p.pos >= 0 && p.pos < 1e6) || !(p.rate >= 0.25 && p.rate <= 4) || !Number.isInteger(p.rev) || !text(p.by, 64)) return;
    if (shared && (p.rev < shared.rev || (p.rev === shared.rev && p.by <= shared.by))) return; // 旧的，或者撞在一起时让给另一边
    const old = shared, was = expected();
    shared = { film: { k: f.k, id: f.id, n: f.n, p: f.p, from: f.from, ep: f.ep, en: f.en }, paused: !!p.paused, pos: p.pos, at: now(), rate: p.rate, rev: p.rev, by: p.by };
    if (!p.reply && old) note(p.nick + ' ' + describe(old, was), p.userId);
    drawRoom();
    if (!filmNow()) { if (!old || !sameVod(old.film, shared.film)) invitePlay(p.nick); return; }
    if (together()) align();
    else if (!p.reply || !settling) follow();
  }
  function describe(old, was) {
    if (!sameVod(old.film, shared.film)) return '放了《' + shared.film.n + '》';
    if (!sameFilm(old.film, shared.film)) return '换到' + (shared.film.en || '第' + (shared.film.ep + 1) + '集');
    if (shared.paused !== old.paused) return shared.paused ? '暂停了' : '继续播放';
    if (shared.rate !== old.rate) return '调到 ' + shared.rate + ' 倍速';
    if (Math.abs(shared.pos - was) > DRIFT) return '跳到 ' + fmtTime(shared.pos);
    return '';
  }

  // 把自己的画面调到共用状态
  function align() {
    if (!together()) return;
    if (settling || seekTimer || videoEl.readyState < 1) return; // 加载好了会再来；自己正在拖进度时，不要被拉回去
    if (Math.abs(videoEl.playbackRate - shared.rate) > 0.01) { videoEl.playbackRate = shared.rate; vidSpeed = shared.rate; }
    const want = Math.min(expected(), Math.max(0, (videoEl.duration || 1e6) - 1));
    const stop = shared.paused || held();
    let near = stop && !held() ? 0.3 : DRIFT;
    if (!stop && videoEl.paused) for (let i = 0, b = videoEl.buffered; i < b.length; i++) if (want >= b.start(i) && want < b.end(i) - 2) near = 0.4; // 停着正要接上，那段又现成：对得准一点
    if (Math.abs(videoEl.currentTime - want) > near) { resumeCancel(); videoEl.currentTime = want; fixedAt = now(); }
    if (stop) { if (!videoEl.paused) { rough = now(); pauseNow(); } } else if (videoEl.paused) start();
  }
  function start() {
    triedAt = rough = now();
    const go = playNow();
    if (go) go.catch(e => { if (e && e.name === 'NotAllowedError' && !refused) { refused = true; note('点一下播放，就能跟上朋友'); } });
  }

  // 换到朋友在放的那部
  async function follow() {
    const f = shared.film, pos = Math.max(0.1, expected());
    settle();
    const mine = filmNow();
    wtPendingShare = pos;
    if (sameVod(mine, f) && playerSources[f.from] && playerSources[f.from][f.ep]) {
      if (playerSrc !== f.from) selSrc(f.from);
      playEp(f.ep);
      return;
    }
    const src = sources.find(s => s.key === f.k);
    if (!src) { settling = 0; note('这部片来自你没有的片源，没法一起放'); return; }
    await openPlayer({ vod_id: f.id, vod_name: f.n, vod_pic: f.p, _source: src.name, _sourceKey: src.key, _api: src.api },
      { playFrom: f.from, episodeIndex: f.ep, episodeName: f.en, position: pos });
  }
  function settle() { settling = now(); stuckAt = 0; }
  function settled() {
    if (!settling) return;
    settling = 0;
    if (!together()) { publish({ paused: false }); return; }
    if (shared.by === wtIdentity.uid && shared.fresh) publish({ paused: videoEl.paused }); // 我开的片：现在真正开始了
    else align();
  }

  // 自己换片、换集
  const playEpisode = playEp;
  playEp = function (...a) {
    if (room) settle();
    const r = playEpisode.apply(this, a);
    if (room && filmNow() && !together()) {
      publish({ paused: true, pos: Math.max(0, +wtPendingShare || 0) }); // 先告诉朋友是哪部，等我这边放出来再一起开始
      shared.fresh = true;
    }
    return r;
  };

  /* ---------- 自己按了什么 ---------- */
  const live = () => room && !settling && together() && videoEl.readyState > 0 && !videoEl.ended;
  // 网速慢的时候，播放器会自己停一下、自己又放起来，跟人按的一样发通知。
  // 当真的话，两边会一起停在半路再也不动。所以只认：页面上真的有人按了，或者一直放得好好的突然停（锁屏、耳机上按的）
  const playNow = videoEl.play.bind(videoEl), pauseNow = videoEl.pause.bind(videoEl);
  const asked = { play: 0, pause: 0 };
  let rough = 0;
  videoEl.play = () => { asked.play = now(); return playNow(); };
  videoEl.pause = () => { asked.pause = now(); pauseNow(); };
  for (const t of ['waiting', 'seeking', 'emptied']) videoEl.addEventListener(t, () => { rough = now(); });
  const pressed = what => now() - asked[what] < 700;
  const meant = what => pressed(what) || now() - rough > 3000;
  videoEl.addEventListener('play', () => {
    if (videoEl.paused) return; // 迟到的通知：这会儿已经又停了
    clearTimeout(pauseTimer); pauseTimer = 0;
    refused = false;
    if (!live() || !meant('play')) return;
    if (!shared.paused) { // 大家本来就在放，是我掉队了：跟上去，不改别人的
      if (held()) { for (const k in holds) delete holds[k]; shared.at = now(); }
      align();
    } else publish({ paused: false });
  });
  videoEl.addEventListener('pause', () => {
    if (!videoEl.paused) return;
    clearTimeout(pauseTimer); pauseTimer = 0;
    if (!meant('pause') || !live() || shared.paused || held()) return;
    // 切到别的 App 时 iPhone 会自己暂停，那不算；稍等一下再看
    const sure = pressed('pause');
    pauseTimer = setTimeout(() => { pauseTimer = 0; if (live() && videoEl.paused && !document.hidden && !shared.paused && !held() && (sure || !videoEl.seeking)) publish({ paused: true }); }, 250);
  });
  // 一跳就算数，不等加载完：不然这段时间里朋友那边来个消息，就会把人拉回原处
  videoEl.addEventListener('seeking', () => {
    if (!live() || Math.abs(videoEl.currentTime - expected()) <= (shared.paused ? 0.3 : DRIFT)) return;
    clearTimeout(seekTimer);
    seekTimer = setTimeout(() => { seekTimer = 0; if (live()) publish({ paused: shared.paused, rate: shared.rate }); }, 180);
  });
  videoEl.addEventListener('ratechange', () => {
    if (live() && Math.abs(videoEl.playbackRate - shared.rate) > 0.01) { freeze(); publish({ paused: shared.paused, rate: videoEl.playbackRate }); }
  });
  videoEl.addEventListener('emptied', () => { if (room && together()) settle(); }); // 换画质、换线路时会重新加载
  for (const t of ['playing', 'canplay']) videoEl.addEventListener(t, () => setTimeout(() => { if (settling && videoEl.readyState >= 3 && !videoEl.seeking) settled(); }, 120));

  /* ---------- 谁卡住了，另一个等等 ---------- */
  function onHold(p) {
    if (!shared || p.rev < shared.rev || !text(p.userId, 64)) return;
    if (p.on) {
      const old = holds[p.userId];
      if (!old) { freeze(); if (together()) note('等一下 ' + p.nick + '，还在加载', p.userId); }
      if (old && now() - old.since > WAIT_MAX) return;
      holds[p.userId] = { at: now(), since: old ? old.since : now() };
    } else if (holds[p.userId]) {
      delete holds[p.userId];
      if (!held() && p.pos >= 0) shared.pos = p.pos;
      shared.at = now();
    }
    align();
  }
  function onBeat(p) {
    if (!shared || p.rev !== shared.rev || p.userId !== shared.by || shared.paused || held() || holding || !(p.pos >= 0)) return;
    shared.pos = p.pos; shared.at = now();
    if (!live() || seekTimer || videoEl.paused || videoEl.seeking || now() - fixedAt < 8000) return;
    if (Math.abs(videoEl.currentTime - expected()) > DRIFT) { videoEl.currentTime = expected(); fixedAt = now(); }
  }

  setInterval(() => {
    if (!room || !shared) return;
    const t = now();
    for (const k in holds) if (t - holds[k].at > 8000 || t - holds[k].since > WAIT_MAX) { freeze(); delete holds[k]; shared.at = t; align(); }
    if (settling && t - settling > 45000) settling = 0;
    if (!together() || document.hidden) { if (holding) release(); return; }
    // 我这边放不动
    const alone = !Object.keys(wtOnline).some(k => k !== wtIdentity.uid);
    const stuck = !alone && !shared.paused && !held() && !videoEl.ended && videoEl.readyState < 3;
    if (stuck) {
      stuckAt = stuckAt || t;
      if (t - stuckAt > WAIT_AFTER && (!holding || t - holding > 3000)) {
        if (!holding) freeze();
        holding = t;
        send({ type: 'hold', on: 1, rev: shared.rev });
      }
    } else {
      stuckAt = 0;
      if (holding && videoEl.readyState >= 3 && !videoEl.seeking) release();
    }
    if (videoEl.readyState < 3 || held() || holding || settling) rough = t;
    // 说好在放，我却停着（或者反过来）：自己接上，别两边干等
    const stop = shared.paused || held();
    if (videoEl.paused !== stop && (stop || !refused) && !pauseTimer && live() && !videoEl.ended && t - triedAt > 1500 && !pressed('play') && !pressed('pause')) { triedAt = t; align(); }
    showWait(together() && !shared.paused && !videoEl.ended ? held() ? 'held' : stuckAt && t - stuckAt > 1400 ? 'stuck' : '' : '');
    if (shared.by === wtIdentity.uid && !shared.paused && !held() && !holding && !settling && !videoEl.paused && !videoEl.seeking && t - beatAt > 4000) {
      beatAt = t;
      shared.pos = videoEl.currentTime; shared.at = t;
      send({ type: 'beat', rev: shared.rev, pos: +videoEl.currentTime.toFixed(2) });
    }
  }, 500);
  // 在等什么，写在画面中间，不然黑着屏像坏了
  const waitTip = document.createElement('div');
  waitTip.className = 'tv-wait-tip'; waitTip.id = 'tvWait'; waitTip.style.display = 'none';
  videoWrap.appendChild(waitTip);
  function showWait(why) {
    const who = Object.keys(holds).map(k => (wtOnline[k] || {}).nick || '朋友')[0];
    waitTip.style.display = why ? '' : 'none';
    root.classList.toggle('tv-held', why === 'held');
    if (why) waitTip.textContent = why === 'held' ? '等 ' + who + ' 加载' : '加载中';
  }
  function release() {
    holding = false; stuckAt = 0;
    if (together() && videoEl.readyState >= 3) shared.pos = videoEl.currentTime;
    shared.at = now();
    send({ type: 'hold', on: 0, rev: shared.rev, pos: +shared.pos.toFixed(2) });
  }

  let hiddenAt = 0;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { hiddenAt = now(); return; }
    if (!room) return;
    if (now() - hiddenAt > 8000) { disconnect(); connect(); } // 后台待久了，旧连接多半已经断了
    else hello();
    setTimeout(() => { if (live()) align(); }, 600);
  });

  /* ==================== 房间 ==================== */
  async function enter(secret, isNew) {
    if (room) leave(true);
    const [id, key] = await Promise.all([digest('topic', secret), digest('key', secret)]);
    room = { secret, id: [...id.subarray(0, 16)].map(b => b.toString(16).padStart(2, '0')).join(''), key: await crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt', 'decrypt']) };
    shared = null; notes = []; settling = 0; holding = false;
    for (const k in holds) delete holds[k];
    store('tv_room', secret); store('tv_room_used', Date.now());
    wtSettings.background = true;
    joinRoom('room');
    root.classList.add('tv-in-room');
    if (isNew && filmNow()) publish({ paused: videoEl.paused });
    drawRoom();
  }
  function leave(quiet) {
    if (!room) return;
    leaveRoom(true);
    const old = clients;
    clients = [];
    outbox.then(() => setTimeout(() => old.forEach(c => { try { c.end(true); } catch (e) {} }), 1500));
    room = null; shared = null; notes = []; wtConnected = false; holding = false;
    if (!quiet) { store('tv_room', null); toast('已离开房间'); }
    root.classList.remove('tv-in-room');
    wtUpdateBadge();
    drawRoom();
  }
  const LINK = /[#&?]room=([\w-]{22})(?![\w-])/;
  const link = () => location.origin + location.pathname.replace(/[^/]*$/, '') + '#room=' + room.secret;
  function invite(secret) {
    const url = secret ? location.origin + location.pathname.replace(/[^/]*$/, '') + '#room=' + secret : link();
    const f = filmNow();
    const words = (f ? '来和我一起看《' + f.n + '》' : '来和我一起看电影') + '，用 Safari 打开：' + url;
    const copy = () => wtCopyText(words).then(ok => ok ? toast('邀请复制好了，发给朋友吧') : wtShowManualCopy(words));
    if (navigator.share) navigator.share({ text: words }).catch(e => { if (e && e.name !== 'AbortError') copy(); });
    else copy();
  }
  function create() {
    const secret = b64(crypto.getRandomValues(new Uint8Array(16)));
    takeName();
    enter(secret, true);
    invite(secret); // 要在手指点下去的这一刻弹出分享
  }

  // 收到邀请
  function ask(secret) {
    if (room && room.secret === secret) { openChat(); return; }
    const n = document.createElement('div');
    n.className = 'tv-panel tv-join';
    n.innerHTML = '<div class="tv-card"><h3>朋友叫你一起看</h3><p>进去以后，两边一起放、一起停，谁都能控制，还能聊天。</p>' + (room ? '<p>会先离开现在的房间。</p>' : '') +
      '<input class="tv-name" maxlength="16" placeholder="你叫什么" autocomplete="off"><button type="button" class="tv-go">进房间</button><button type="button" class="tv-copy">先不去</button></div>';
    const name = n.querySelector('input');
    name.value = myName();
    n.querySelector('.tv-copy').onclick = () => n.remove();
    n.querySelector('.tv-go').onclick = () => {
      if (name.value.trim()) wtSetNick(name.value);
      if (!filmNow()) { const go = videoEl.play(); if (go) go.catch(() => {}); videoEl.pause(); } // 趁这一下点击，让 iPhone 允许等会儿自动出声播放
      n.remove();
      wantPlay = true;
      enter(secret).then(() => { if (!wtPanelOpen) openChat(); });
    };
    document.body.appendChild(n);
  }
  let wantPlay = false;
  function invitePlay(nick) { // 我没在看片，房间里有人放了一部
    if (wantPlay) { wantPlay = false; follow(); return; }
    float(nick, '放了《' + shared.film.n + '》');
  }
  function fromText(t) {
    const m = LINK.exec(String(t || ''));
    if (m) ask(m[1]);
    return !!m;
  }

  const myName = () => /^匿名用户/.test(wtProfile.nick) ? '' : wtProfile.nick;
  function takeName() { const n = $('tvMyName'); if (n && n.value.trim()) wtSetNick(n.value); }

  /* ==================== 接到原版的聊天界面上 ==================== */
  const joinRoom = wtJoinRoom, leaveRoom = wtLeaveRoom;
  wtRoomKeyOf = () => 'room';
  wtRoomHash = () => room ? room.id : '';
  wtJoinRoom = () => { if (room) joinRoom('room'); };
  wtLeaveRoom = quiet => { if (room) leave(quiet); };
  wtEnsureWorker = () => true;
  wtConnect = connect;
  wtDisconnect = disconnect;
  wtReconnect = () => { disconnect(); connect(); };
  wtSub = wtUnsub = () => {};
  wtPublish = send;
  wtOnPlayerOpen = () => drawRoom();
  wtOnPlayerClose = () => { closeChat(); settling = 0; if (holding) release(); setTimeout(drawRoom, 0); };
  wtShare = () => { if (room) invite(); else openChat(); };
  wtRespondSync = p => {
    const t = Date.now();
    if (wtSyncCool[p.senderId] && t - wtSyncCool[p.senderId] < 3000) return;
    wtSyncCool[p.senderId] = t;
    const d = wtLoadChat(wtRoom.hash), have = new Set(Array.isArray(p.existingIds) ? p.existingIds : []), faces = {};
    const list = d.messages.filter(m => !have.has(m.msgId)).slice(-100).map(m => ({
      msgId: m.msgId, userId: m.userId, senderId: m.senderId, nick: m.nick, avatarType: m.avatarType, avatarSeed: m.avatarSeed, text: m.text, ts: m.ts, avatarData: m.avatarData
    }));
    list.reverse().forEach(m => { if (faces[m.userId]) delete m.avatarData; faces[m.userId] = 1; }); // 头像每人只带一份
    if (list.length || d.readIds.length) send({ type: 'sync-response', messages: list.reverse(), readIds: d.readIds.slice(-300) });
  };
  wtIdenticon = seed => { // 默认头像也用黑白灰
    let h = 2166136261;
    for (const c of String(seed || '-')) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
    let cells = '';
    for (let i = 0; i < 15; i++) if (h >> i & 1) { const x = i % 3, y = i / 3 | 0; cells += `<rect x="${x}" y="${y}" width="1" height="1"/><rect x="${4 - x}" y="${y}" width="1" height="1"/>`; }
    const dark = 70 + h % 70;
    return 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="-1 -1 7 7" shape-rendering="crispEdges"><rect x="-1" y="-1" width="7" height="7" fill="#DEDEDE"/><g fill="rgb(${dark},${dark},${dark})">${cells}</g></svg>`);
  };

  const panel = $('wtPanel'), msgs = $('wtMsgs'), input = $('wtInput');
  $('wtShare').title = '邀请朋友';
  $('wtShare').querySelector('span').textContent = '邀请';
  const quit = document.createElement('button');
  quit.className = 'wt-close'; quit.id = 'tvLeave'; quit.title = '离开房间';
  quit.innerHTML = '<iconify-icon icon="lucide:log-out"></iconify-icon>';
  $('wtClose').before(quit);
  const strip = document.createElement('button'); // 没在看片时，显示房间里在放什么
  strip.className = 'tv-strip'; strip.id = 'tvStrip'; strip.type = 'button';
  msgs.before(strip);

  const sayNow = () => {
    const t = input.value.trim().slice(0, 500);
    if (!t || !room) return;
    if (Date.now() - wtLastSend < 400) return;
    wtLastSend = Date.now();
    const m = { msgId: b64(crypto.getRandomValues(new Uint8Array(9))), userId: wtIdentity.uid, senderId: wtIdentity.clientId, nick: wtProfile.nick, avatarType: wtProfile.avatarType, avatarSeed: wtProfile.avatarSeed, text: t, ts: Date.now(), acked: false };
    if (wtProfile.avatarType === 'upload' && wtProfile.avatarData) m.avatarData = wtProfile.avatarData;
    if (!send(Object.assign({ type: 'chat' }, m))) { toast('还没连上，稍等一下再发'); return; }
    const d = wtLoadChat(room.id);
    d.messages.push(m);
    wtSaveChat(room.id, d);
    input.value = '';
    wtRenderMessages();
    if (strips()) float('我', t); // 横屏打字时看不到聊天栏，发出去的也浮一下
    msgs.scrollTop = msgs.scrollHeight;
  };
  // 原版的按钮在启动时就绑好了，要赶在它前面
  panel.addEventListener('click', e => {
    const hit = s => e.target.closest(s);
    const act = hit('#wtShare') ? () => invite() : hit('#wtSend') ? sayNow : hit('#wtClose') ? closeChat
      : hit('#tvLeave') ? async () => { if (await wtConfirm('离开房间', '离开后就不同步、收不到消息了。想再进来，要朋友重新发邀请。', '离开')) { leave(); } }
      : hit('#tvStrip') ? () => { if (shared) follow(); }
      : hit('#tvCreate') ? create : hit('#tvBack') ? () => { takeName(); enter(load('tv_room')); } : hit('#tvPaste') ? paste : null;
    if (act) { e.stopImmediatePropagation(); act(); }
  }, true);
  panel.addEventListener('keydown', e => { if (e.target === input && e.key === 'Enter' && !e.isComposing) { e.preventDefault(); e.stopImmediatePropagation(); sayNow(); } }, true);

  async function paste() {
    const box = $('tvLink');
    if (box && box.value.trim()) { if (!fromText(box.value)) toast('这不是邀请，要粘贴朋友发来的整段话'); return; }
    try { if (fromText(await navigator.clipboard.readText())) return; } catch (e) {}
    toast('先把朋友发来的邀请粘贴到框里');
  }
  wtRenderMessages = function () {
    if (!room) {
      if (msgs.querySelector('#tvCreate')) return;
      msgs.innerHTML = '<div class="tv-lobby"><h3>和朋友一起看</h3><p>建一个只有你们进得来的房间：一起放、一起停、一起快进，边看边聊。</p>' +
        '<input class="tv-name" id="tvMyName" maxlength="16" placeholder="你叫什么" autocomplete="off"><button type="button" class="tv-go" id="tvCreate">建房间，发邀请</button>' +
        (/^[\w-]{22}$/.test(load('tv_room')) ? '<button type="button" class="tv-go plain" id="tvBack">回到上次的房间</button>' : '') +
        '<div class="tv-or">收到了邀请</div><input class="tv-name" id="tvLink" placeholder="粘贴到这里" autocomplete="off"><button type="button" class="tv-go plain" id="tvPaste">进去</button></div>';
      $('tvMyName').value = myName();
      return;
    }
    const low = msgs.scrollTop + msgs.clientHeight >= msgs.scrollHeight - 60, top = msgs.scrollTop;
    const el = (tag, cls, words) => { const n = document.createElement(tag); n.className = cls; if (words !== undefined) n.textContent = words; return n; };
    const list = wtLoadChat(room.id).messages, faces = {};
    list.forEach(m => { if (m.avatarData) faces[m.userId] = m.avatarData; });
    const rows = list.map(m => ({ ts: m.ts, m })).concat(notes.map(n => ({ ts: n.ts, n }))).sort((a, b) => a.ts - b.ts);
    // 同一个人连着说的算一段：头像、名字只在开头，时间只在末尾；隔了五分钟就另起一段
    const joined = (a, b) => !!(a && b && a.m && b.m && a.m.userId === b.m.userId && b.ts - a.ts < 300000);
    msgs.replaceChildren(...rows.map(({ m, n }, i) => {
      if (n) return el('div', 'tv-note', n.text);
      const mine = m.userId === wtIdentity.uid, first = !joined(rows[i - 1], rows[i]), last = !joined(rows[i], rows[i + 1]);
      const row = el('div', 'wt-msg ' + (mine ? 'mine' : 'other') + (first ? ' first' : '') + (last ? ' last' : '')), face = el('div', 'tv-face'), img = el('img', 'wt-msg-avatar');
      img.alt = ''; img.draggable = false;
      img.src = wtAvatarSrc(Object.assign({}, m, { avatarData: m.avatarData || (m.avatarType === 'upload' ? faces[m.userId] : '') }));
      if (first) face.append(img);
      if (first && !mine) face.append(el('div', 'tv-who', m.nick));
      const said = el('div', 'wt-text', m.text);
      if (mine) { // 一个对号：发出去了；两个：对方看过了
        const tick = el('span', 'tv-tick');
        tick.setAttribute('role', 'img'); tick.setAttribute('aria-label', m.acked ? '已读' : '未读');
        tick.innerHTML = '<svg viewBox="0 0 ' + (m.acked ? 21 : 15) + ' 12" width="' + (m.acked ? 19 : 14) + '" height="11"><path d="M1.5 6.6 5 10.2 13 1.8"/>' + (m.acked ? '<path d="M9.6 9.1 10.6 10.2 18.8 1.8"/>' : '') + '</svg>';
        said.append(tick);
      }
      row.append(face, said);
      if (last) row.append(el('span', 'wt-time', wtFmtTime(m.ts)));
      return row;
    }));
    if (!rows.length) msgs.append(el('div', 'wt-empty', '房间建好了。点左下角“邀请”，把链接发给朋友'));
    msgs.scrollTop = low ? msgs.scrollHeight : top;
  };

  function drawRoom() {
    panel.classList.toggle('no-room', !room);
    const f = shared && shared.film, away = !!room && !!f && !filmNow();
    strip.style.display = away ? '' : 'none';
    if (away) strip.textContent = '在放《' + f.n + '》' + (f.en && f.en !== f.n ? ' ' + f.en : '') + ' · 点这里一起看';
    pill.style.display = room && !playerOverlay.classList.contains('active') ? '' : 'none';
    pill.lastChild.textContent = f ? '在放《' + f.n + '》' : '房间';
    if (wtPanelOpen) wtRenderMessages();
  }

  /* ---------- 竖屏：上面放片，下面聊天，键盘弹出来时让开 ---------- */
  const portrait = () => innerHeight > innerWidth;
  const keyName = () => portrait() ? 'tv_keys' : 'tv_keys_wide'; // 键盘上次有多高，横着竖着分开记
  let up = 0;
  function layout(guess) {
    if (!wtPanelOpen) return;
    const keys = +load(keyName()) || (portrait() ? 390 : 240);
    const vv = window.visualViewport, typing = guess || (askedKeys && Date.now() - askedKeys < 1200); // 键盘正在升起来，先按上次的高度占好位置
    up = vv ? Math.max(0, Math.round(innerHeight - vv.height - Math.max(0, vv.offsetTop))) : 0;
    if (up > 120) { if (up !== keys) store(keyName(), up); } else up = typing ? keys : 0;
    const top = playerOverlay.classList.contains('active') ? videoWrap.getBoundingClientRect().bottom : 0;
    root.classList.toggle('tv-chat-full', !top);
    root.style.setProperty('--chat-top', Math.round(top) + 'px');
    root.style.setProperty('--chat-bottom', up + 'px');
    root.classList.toggle('tv-typing', up > 0);
    if (isFs) applyFsLayout();
    if (up && vv && vv.offsetTop) scrollTo(0, 0);
    if (room) msgs.scrollTop = msgs.scrollHeight;
  }
  /* ---------- 横屏：左边放片，右边聊天 ----------
     手机关了方向锁：真的横过来，键盘也是横的，片和聊天都缩到键盘上面。
     开着方向锁：画面是网页自己转的，键盘还是从手机窄边出来，正好是聊天这一侧。
     打字时聊天栏换成贴着键盘的一条，字的方向跟键盘一致；片子留在横屏，新消息浮在画面上 */
  const SIDE = 300;
  const strips = () => isFs && wtPanelOpen && portrait() && up > 0;
  const fsLayout = applyFsLayout;
  let wasStrip = false;
  applyFsLayout = function () {
    fsLayout();
    const on = isFs && wtPanelOpen, st = playerOverlay.style, strip = strips();
    root.classList.toggle('tv-side', on);
    root.classList.toggle('tv-turned', on && portrait() && !strip);
    root.classList.toggle('tv-strip-in', strip);
    if (wasStrip && !strip) float();
    wasStrip = strip;
    if (!on) return;
    if (portrait()) {
      const bar = innerHeight - parseFloat(st.width), w = innerHeight - bar - (strip ? up + panel.offsetHeight : SIDE);
      st.width = w + 'px'; st.top = bar + w / 2 + 'px';
      root.style.setProperty('--side-w', SIDE + 'px');
      root.style.setProperty('--side-h', innerWidth + 'px');
    } else {
      const h = innerHeight - up;
      st.left = '0'; st.transform = 'translate(0,-50%)';
      st.width = innerWidth - panel.offsetWidth + 'px'; st.height = h + 'px'; st.top = h / 2 + 'px';
    }
  };
  wtApplyDockLayout = () => {}; // 原版会把聊天栏搬进播放器里，一搬键盘就掉
  const leaveFs = exitFsMode;
  exitFsMode = function (...a) {
    const r = leaveFs.apply(this, a);
    root.classList.remove('tv-side', 'tv-turned', 'tv-strip-in');
    if (wtPanelOpen) { root.classList.toggle('tv-chat', portrait()); layout(); }
    return r;
  };
  if (window.visualViewport) for (const t of ['resize', 'scroll']) visualViewport.addEventListener(t, () => layout());
  // 点输入框：iPhone 是手指抬起后才补一次“点击”。输入框要先挪到键盘上方，那次点击就会落空、键盘又被收走。
  // 所以自己接管：吃掉那次点击，挪好位置，再叫出键盘
  let down = null, askedKeys = 0;
  panel.addEventListener('touchstart', e => { const t = e.touches[0]; down = { x: t.clientX, y: t.clientY }; }, { passive: true });
  panel.addEventListener('touchend', e => {
    const t = e.changedTouches[0];
    if (!down || Math.hypot(t.clientX - down.x, t.clientY - down.y) > 12) return;
    if (e.target === input && document.activeElement !== input) {
      e.preventDefault();
      askedKeys = Date.now();
      layout(true);
      input.focus({ preventScroll: true });
    } else if (e.target.closest('#wtSend')) { e.preventDefault(); sayNow(); } // 发完键盘不收
  }, { passive: false });
  input.addEventListener('focus', () => { if (!askedKeys) askedKeys = Date.now(); layout(true);  setTimeout(layout, 1300); });
  input.addEventListener('blur', () => { askedKeys = 0; });
  panel.addEventListener('focusout', () => setTimeout(layout, 300)); // 晚一点再动，不然正要点的按钮会从手指下跑掉
  addEventListener('resize', () => setTimeout(() => {
    if (!wtPanelOpen) return;
    root.classList.toggle('tv-chat', portrait() && !isFs);
    if (!portrait() && !isFs && filmNow()) fullscreen(); // 聊着聊着把手机横过来
    layout();
  }, 80));

  function openChat() {
    if (!wtSettings.enabled) { toast('一起看关着，到设置里打开'); return; }
    wtPanelOpen = true;
    root.classList.toggle('tv-chat', portrait() && !isFs);
    panel.classList.add('open');
    if (!portrait() && !isFs && filmNow()) fullscreen();
    float();
    drawRoom();
    wtRenderMessages();
    layout();
    if (room) { wtMarkRead(); wtAckVisible(); wtPublishPresence(); }
    msgs.scrollTop = msgs.scrollHeight;
  }
  function closeChat() {
    if (document.activeElement && panel.contains(document.activeElement)) document.activeElement.blur();
    wtPanelOpen = false; up = 0;
    panel.classList.remove('open');
    root.classList.remove('tv-chat', 'tv-chat-full', 'tv-typing');
    $('wtOnlineList').style.display = 'none';
    if (isFs) applyFsLayout();
    wtUpdateBadge();
  }
  wtOpenPanel = openChat;
  wtClosePanel = closeChat;
  const fullscreen = enterFsMode;
  enterFsMode = function (...a) { if (wtPanelOpen && portrait()) closeChat(); return fullscreen.apply(this, a); };

  /* ---------- 画面角上浮出来的消息 ---------- */
  const feed = document.createElement('div');
  feed.className = 'tv-feed'; feed.id = 'tvFeed';
  videoWrap.appendChild(feed);
  const away = document.body.appendChild(document.createElement('div')); // 没在看片时，浮在首页下边
  away.className = 'tv-feed out';
  function float(nick, words) {
    if (words === undefined) { feed.replaceChildren(); away.replaceChildren(); return; }
    const n = document.createElement('div'), b = document.createElement('b');
    b.textContent = nick ? nick + (words ? '　' : '') : '';
    n.append(b, words);
    const box = playerOverlay.classList.contains('active') ? feed : away;
    box.append(n);
    while (box.children.length > 4) box.firstChild.remove();
    setTimeout(() => n.classList.add('gone'), 5500);
    setTimeout(() => n.remove(), 6100);
  }
  let lastNote = '';
  function note(words, who) {
    words = words.trim();
    if (!words || (who && words.split(' ').length < 2)) return;
    const t = Date.now();
    if (words === lastNote && t - (notes.length ? notes[notes.length - 1].ts : 0) < 3000) return;
    lastNote = words;
    notes.push({ ts: t, text: words });
    if (notes.length > 60) notes.shift();
    if (wtPanelOpen) wtRenderMessages();
    if (!wtPanelOpen || strips()) float('', words);
  }

  const pill = document.createElement('button');
  pill.type = 'button'; pill.className = 'tv-pill'; pill.id = 'tvPill'; pill.style.display = 'none';
  pill.innerHTML = '<iconify-icon icon="lucide:users-round"></iconify-icon><span></span>';
  pill.addEventListener('click', openChat);
  document.body.appendChild(pill);

  /* ---------- 设置和入口 ---------- */
  const rowOf = id => $(id).closest('.st-item');
  rowOf('swWtBackground').style.display = 'none';   // 在房间里就一直收消息
  rowOf('wtBrokerOptions').style.display = 'none';  // 几台服务器同时连，不用选
  const clip = $('wtClipboardJoin');
  clip.parentNode.addEventListener('click', e => { if (e.target.closest('#wtClipboardJoin')) { e.stopImmediatePropagation(); openChat(); } }, true);
  const search = handleSearchInput;
  handleSearchInput = function (raw) { if (fromText(raw)) { $('searchInput').value = ''; return true; } return search(raw); };
  document.addEventListener('paste', e => {
    const t = (e.clipboardData && e.clipboardData.getData('text')) || '';
    if (e.target.id === 'tvLink' || !LINK.test(t)) return;
    e.preventDefault(); e.stopImmediatePropagation();
    fromText(t);
  }, true);

  // 竖屏的控制栏放不下那么多按钮，“一起看”会被挤到外面，所以在片名旁边再放一个
  const fav = $('playerFav'), door = document.createElement('button');
  door.className = fav.className.replace(/\bactive\b/, '').trim();
  door.id = 'tvDoor'; door.title = '一起看';
  door.innerHTML = '<iconify-icon icon="lucide:users-round"></iconify-icon>';
  door.addEventListener('click', () => { if (wtPanelOpen) closeChat(); else openChat(); });
  fav.before(door);
  // 首页右上角，收藏旁边也有一个：不放片也能先建房间、叫人、聊天
  const heart = $('btnFavTop'), gate = document.createElement('mdui-button-icon');
  gate.id = 'tvGate'; gate.setAttribute('aria-label', '一起看');
  gate.innerHTML = '<iconify-icon icon="lucide:users-round"></iconify-icon>';
  gate.addEventListener('click', openChat);
  (heart.closest('mdui-tooltip') || heart).before(gate);
  const say = toast;
  toast = function (words, ...a) { if (room && /^已(跳转到|从)/.test(words)) return; return say(words, ...a); }; // 对进度时不用每次都报

  // 从邀请链接打开的
  function fromLink() {
    const m = LINK.exec(location.hash);
    if (!m) return false;
    window.history.replaceState(null, '', location.pathname + location.search);
    const wait = () => { const g = $('legalGate'); if (g && g.classList.contains('show')) setTimeout(wait, 300); else ask(m[1]); };
    setTimeout(wait, 900);
    return true;
  }
  addEventListener('hashchange', fromLink);
  drawRoom();
  const last = load('tv_room');
  const invited = fromLink();
  if (/^[\w-]{22}$/.test(last) && wtSettings.enabled) {
    if (!invited && Date.now() - (+load('tv_room_used') || 0) < REST) enter(last);
  }
  window.tvRoom = () => ({ room: room && room.secret, shared, expected: expected(), holding, held: held(), settling: !!settling, servers: clients.filter(c => c.connected).length });
})();
