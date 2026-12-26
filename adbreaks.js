// SPDX-License-Identifier: AGPL-3.0-or-later
// 按播放列表认出硬拼进去的广告，放到那里就跳过。
// 广告是拼接的，前后有“接缝”（EXT-X-DISCONTINUITY），文件名、目录、加密方式也常和正片对不上。
// 拿不准就当正片，宁可漏跳，不要误跳。
(() => {
  'use strict';

  const RULE = {
    filmMin: 600,     // 全片短于 10 分钟的不判断
    adMin: 3,         // 一段广告最短、最长多少秒
    adMax: 120,
    adShare: 0.1,     // 判成广告的加起来超过全片一成，说明判错了，全部作废
    adTotal: 480,
    mainShare: 0.8    // 正片至少要占八成，否则分不清谁是正片
  };

  const sum = list => list.reduce((n, f) => n + f.duration, 0);
  const clean = url => String(url || '').split(/[?#]/)[0];

  function commonPrefix(list) {
    let p = list[0] || '';
    for (const s of list) while (!s.startsWith(p)) p = p.slice(0, -1);
    return p;
  }
  // 结尾的数字：正片一般一路往上数
  const numberOf = url => {
    const m = clean(url).match(/(\d{1,9})\.\w+$/);
    return m ? parseInt(m[1], 10) : NaN;
  };

  // fragments：hls.js 的分片（用到 cc、url、duration、encrypted）。返回 [{first, last}]，是分片的下标
  function findAds(fragments) {
    const total = sum(fragments);
    if (total < RULE.filmMin) return [];

    const groups = [];
    fragments.forEach((f, i) => {
      const g = groups[groups.length - 1];
      if (g && g.cc === f.cc) { g.last = i; g.list.push(f); }
      else groups.push({ cc: f.cc, first: i, last: i, list: [f] });
    });
    if (groups.length < 2) return [];
    for (const g of groups) {
      g.time = sum(g.list);
      g.beat = g.list.map(f => f.duration.toFixed(2)).join();
    }

    // 最长的一段一定是正片，拿它的文件名当样子
    const main = groups.reduce((a, b) => b.time > a.time ? b : a);
    const urls = main.list.map(f => clean(f.url));
    const dir = urls[0].slice(0, urls[0].lastIndexOf('/') + 1);
    const prefix = commonPrefix(urls).replace(/\d+$/, '');
    const named = main.list.length >= 5 && prefix.length > dir.length + 1; // 文件名有固定开头
    const locked = main.list.every(f => f.encrypted);
    const short = g => g !== main && g.time >= RULE.adMin && g.time <= RULE.adMax;

    const beats = {};
    for (const g of groups) if (short(g) && g.list.length >= 3) beats[g.beat] = (beats[g.beat] || 0) + 1;

    const ads = groups.filter((g, i) => {
      if (!short(g)) return false;
      const all = test => g.list.every(test);
      // 1. 放在别的目录或别的网站
      if (all(f => !clean(f.url).startsWith(dir)) && urls.every(u => u.startsWith(dir))) return true;
      // 2. 文件名开头跟正片不一样
      if (named && all(f => !clean(f.url).startsWith(prefix))) return true;
      // 3. 正片加密、这段没加密
      if (locked && all(f => !f.encrypted)) return true;
      // 4. 前后两段的编号正好接得上，这段是插进来的
      const before = groups[i - 1], after = groups[i + 1];
      if (before && after) {
        const a = numberOf(before.list[before.list.length - 1].url), b = numberOf(after.list[0].url), n = numberOf(g.list[0].url);
        if (b === a + 1 && !(n > a && n < b)) return true;
      }
      // 5. 每一片的时长一模一样的短段，在片子里出现了不止一次
      return beats[g.beat] >= 2;
    });

    const adTime = ads.reduce((n, g) => n + g.time, 0);
    if (adTime > total * RULE.adShare || adTime > RULE.adTotal || total - adTime < total * RULE.mainShare) return [];
    return ads.map(g => ({ first: g.first, last: g.last }));
  }

  if (typeof module !== 'undefined') { module.exports = findAds; return; }

  /* ---------- 接到播放器上 ---------- */
  /* global hlsInst, videoEl, playerSettings, playerEp, adS, adShowUndo */
  const known = new WeakMap(); // 每份播放列表只判断一次

  function currentAds() {
    if (!hlsInst || !hlsInst.levels) return null;
    const level = hlsInst.levels[hlsInst.currentLevel >= 0 ? hlsInst.currentLevel : hlsInst.loadLevel];
    const details = level && level.details;
    if (!details || details.live) return null;
    if (!known.has(details)) {
      let ads = [];
      try { ads = findAds(details.fragments); } catch (_) {}
      known.set(details, ads);
    }
    return { ads: known.get(details), fragments: details.fragments };
  }

  function tick() {
    if (!playerSettings.adSkip || videoEl.paused || videoEl.seeking || adS.disabledEp === playerEp) return;
    const now = currentAds();
    if (!now || !now.ads.length) return;
    const t = videoEl.currentTime;
    for (const ad of now.ads) {
      const from = now.fragments[ad.first].start;
      const last = now.fragments[ad.last];
      const to = last.start + last.duration;
      if (t < from - 0.05 || t >= to - 0.3) continue;
      // 用网站自己的“已跳过广告 / 撤销”提示，点撤销会回到这里、这一集不再跳
      adS.lastFrom = Math.max(from, 0.01);
      const dur = videoEl.duration || Infinity;
      videoEl.currentTime = Math.min(to + 0.05, dur - 0.5);
      adShowUndo(from, to);
      return;
    }
  }
  setInterval(() => { try { tick(); } catch (_) {} }, 120);
  window.findAds = findAds;
  window.currentAds = currentAds;
})();
