/* Video Remote - content script: target <video> control, state report, site adapters */
(function () {
  'use strict';
  var L = window.VRLogic;
  var lastSent = '';
  var lastCandidates = [];

  function isYouTube() { return /(^|\.)youtube\.com$/.test(location.hostname); }
  function site() { return isYouTube() ? 'youtube' : 'generic'; }

  function pickVideo() {
    var vids = Array.prototype.slice.call(document.querySelectorAll('video'));
    if (!vids.length) return null;
    var playing = vids.filter(function (v) { return !v.paused && !v.ended; });
    var pool = playing.length ? playing : vids;
    pool.sort(function (a, b) {
      var ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
      return (rb.width * rb.height) - (ra.width * ra.height);
    });
    return pool[0];
  }

  function getState() {
    var v = pickVideo();
    var base = {
      title: document.title || '', url: location.href, site: site(),
      hasVideo: !!v, playing: false, currentTime: 0, duration: 0,
      volume: 1, muted: false, playbackRate: 1,
      navActive: navActive,
      navTitle: (navActive && navItems[navIndex]) ? navItems[navIndex].title : '',
      adPlaying: false, adSkippable: false
    };
    var ad = adState();
    base.adPlaying = ad.adPlaying;
    base.adSkippable = ad.adSkippable;
    if (!v) return base;
    base.playing = !v.paused && !v.ended;
    base.currentTime = v.currentTime || 0;
    base.duration = isFinite(v.duration) ? v.duration : 0;
    base.volume = v.volume; base.muted = v.muted; base.playbackRate = v.playbackRate || 1;
    return base;
  }

  /* ---------- YouTube adapter ---------- */
  function ytCandidates() {
    var items = [], nodes;
    var playlist = document.querySelectorAll('ytd-playlist-panel-video-renderer');
    if (playlist.length) nodes = playlist;
    else nodes = document.querySelectorAll('ytd-compact-video-renderer, ytd-video-renderer, ytd-rich-item-renderer');
    Array.prototype.forEach.call(nodes, function (n) {
      var a = n.querySelector('a#thumbnail, a.yt-simple-endpoint[href*="/watch"], a[href*="/shorts/"]');
      if (!a) return;
      var href = a.href || '';
      var titleEl = n.querySelector('#video-title, h3, [id="video-title"]');
      var title = (titleEl && (titleEl.textContent || titleEl.getAttribute('title')) || '').trim();
      if (!title) return;
      var img = n.querySelector('img');
      var durEl = n.querySelector('ytd-thumbnail-overlay-time-status-renderer, .yt-badge-shape__text, span.ytd-thumbnail-overlay-time-status-renderer');
      var isShort = href.indexOf('/shorts/') !== -1;
      items.push({
        id: href, title: title,
        thumb: img ? (img.src || '') : '',
        durationText: durEl ? durEl.textContent.trim() : '',
        url: href, kind: isShort ? 'short' : 'video'
      });
    });
    return L.dedupeCandidates(items, 20);
  }

  function ytPlaylistNext() {
    var items = document.querySelectorAll('ytd-playlist-panel-video-renderer');
    if (!items.length) return false;
    var idx = -1;
    Array.prototype.forEach.call(items, function (el, i) {
      if (el.hasAttribute('selected')) idx = i;
    });
    if (idx < 0 || idx + 1 >= items.length) return false;
    var a = items[idx + 1].querySelector('a#thumbnail, a.yt-simple-endpoint[href*="/watch"], a[href]');
    if (!a) return false;
    a.click();
    return true;
  }

  /* Fallback order: player next button -> playlist next item -> first
     related candidate. Returns true when a click / navigation happened. */
  function ytNext() {
    var btn = document.querySelector('.ytp-next-button');
    if (btn) { btn.click(); return true; }
    if (ytPlaylistNext()) return true;
    if (lastCandidates.length) { location.href = lastCandidates[0].url; return true; }
    return false;
  }

  /* ---------- Ad skip (v0.3.0) ----------
     Only clicks the page's own visible skip button (no DRM bypass). */
  function findSkipButton() {
    var yt = document.querySelector(
      '.ytp-skip-ad-button, .ytp-skip-ad-button-modern, .ytp-ad-skip-button, .ytp-ad-skip-button-modern');
    if (yt) return yt;
    var els = Array.prototype.slice.call(
      document.querySelectorAll('button, a, [role="button"]'), 0, 300);
    var desc = els.map(function (el) {
      return { ariaLabel: el.getAttribute('aria-label') || '', title: el.title || '', text: el.textContent || '' };
    });
    var idx = L.findSkipIndex(desc);
    if (idx < 0) return null;
    var el = els[idx];
    var r = el.getBoundingClientRect();
    return (r.width > 0 && r.height > 0) ? el : null;
  }

  function adState() {
    var player = document.querySelector('.html5-video-player');
    var playing = !!((player && player.classList.contains('ad-showing')) ||
      document.querySelector('.ytp-ad-player-overlay, .ad-interrupting'));
    var skip = findSkipButton();
    return { adPlaying: playing || !!skip, adSkippable: !!skip };
  }

  /* ---------- Generic adapter ---------- */
  function genericCandidates() {
    var items = [];
    Array.prototype.forEach.call(document.querySelectorAll('a'), function (a) {
      var img = a.querySelector('img');
      if (!img) return;
      if (!L.isVideoLikeHref(a.href, location.hostname)) return;
      var near = a.closest('article, li, div');
      var title = (img.alt || a.getAttribute('aria-label') || a.title ||
        (near ? (near.querySelector('h1,h2,h3,h4,p') || {}).textContent : '') || '').trim();
      if (!title) return;
      items.push({ id: a.href, title: title.slice(0, 120), thumb: img.src || '', durationText: '', url: a.href, kind: 'video' });
    });
    return L.dedupeCandidates(items, 20);
  }

  function genericNext() {
    var els = Array.prototype.slice.call(document.querySelectorAll('button, a'));
    var desc = els.map(function (el) {
      return { ariaLabel: el.getAttribute('aria-label') || '', title: el.title || '', text: el.textContent || '' };
    });
    var idx = L.findNextIndex(desc);
    if (idx >= 0) { els[idx].click(); return true; }
    return false;
  }

  function getCandidates() {
    try { return isYouTube() ? ytCandidates() : genericCandidates(); }
    catch (e) { return []; }
  }

  /* ---------- Selection mode (spatial nav, v0.3.0) ----------
     Same targets as the candidate adapters, but keeping the DOM elements:
     YouTube -> renderer elements (click their thumbnail link);
     generic  -> the video <a> elements themselves. */
  var navActive = false;
  var navItems = []; // {el, link, title}
  var navIndex = -1;
  var NAV_HL_CLASS = 'vr-nav-highlight';

  function ensureNavStyle() {
    if (document.getElementById('vr-nav-style')) return;
    var st = document.createElement('style');
    st.id = 'vr-nav-style';
    st.textContent = '.' + NAV_HL_CLASS + '{outline:4px solid #ffd23f !important;outline-offset:2px;' +
      'box-shadow:0 0 0 6px rgba(255,210,63,.35),0 0 24px rgba(255,210,63,.55) !important;border-radius:6px !important;}';
    (document.head || document.documentElement).appendChild(st);
  }

  function collectNavItems() {
    var items = [];
    if (isYouTube()) {
      var playlist = document.querySelectorAll('ytd-playlist-panel-video-renderer');
      var nodes = playlist.length ? playlist
        : document.querySelectorAll('ytd-compact-video-renderer, ytd-video-renderer, ytd-rich-item-renderer');
      Array.prototype.forEach.call(nodes, function (n) {
        var a = n.querySelector('a#thumbnail, a.yt-simple-endpoint[href*="/watch"], a[href*="/shorts/"]');
        if (!a || !a.href) return;
        var titleEl = n.querySelector('#video-title, h3, [id="video-title"]');
        var title = (titleEl && (titleEl.textContent || titleEl.getAttribute('title')) || '').trim();
        items.push({ el: n, link: a, title: title || a.href });
      });
    } else {
      var seen = {};
      Array.prototype.forEach.call(document.querySelectorAll('a'), function (a) {
        var img = a.querySelector('img');
        if (!img) return;
        if (!L.isVideoLikeHref(a.href, location.hostname)) return;
        if (!a.href || seen[a.href]) return;
        var near = a.closest('article, li, div');
        var title = (img.alt || a.getAttribute('aria-label') || a.title ||
          (near ? (near.querySelector('h1,h2,h3,h4,p') || {}).textContent : '') || '').trim();
        if (!title) return;
        seen[a.href] = true;
        items.push({ el: a, link: a, title: title.slice(0, 120) });
      });
    }
    return items.filter(function (it) {
      var r = it.el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    }).slice(0, 40);
  }

  function navClearHighlight() {
    navItems.forEach(function (it) { it.el.classList.remove(NAV_HL_CLASS); });
  }

  function navApplyHighlight() {
    ensureNavStyle();
    navClearHighlight();
    var it = navItems[navIndex];
    if (!it) return;
    it.el.classList.add(NAV_HL_CLASS);
    if (it.el.scrollIntoView) it.el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function navEndInternal() {
    navClearHighlight();
    navActive = false;
    navItems = [];
    navIndex = -1;
  }

  function navStartInternal() {
    navEndInternal();
    var items = collectNavItems();
    if (!items.length) return false;
    navItems = items;
    navActive = true;
    navIndex = 0;
    navApplyHighlight();
    return true;
  }

  function sendState(force) {
    var payload = { type: 'state', state: getState(), candidates: getCandidates() };
    lastCandidates = payload.candidates;
    var key = JSON.stringify([payload.state, payload.candidates.map(function (c) { return c.id; })]);
    var now = Date.now();
    if (!force && key === lastSent && now - (sendState._t || 0) < 1000) return;
    if (!force && now - (sendState._t || 0) < 250 && key === lastSent) return;
    lastSent = key; sendState._t = now;
    chrome.runtime.sendMessage({ kind: 'vr-state', payload: payload }, function () { void chrome.runtime.lastError; });
  }

  var VIDEO_COMMANDS = ['play', 'pause', 'toggle', 'seekTo', 'seekBy', 'setVolume', 'toggleMute', 'setRate'];

  /* Returns a result the background forwards to the phone as an ACK/NAK:
     {ok:true, command} or {ok:false, command, reason}. */
  function execCommand(msg) {
    var v = pickVideo();
    var cmd = msg.command;
    function ok() { return { ok: true, command: cmd, reason: '' }; }
    function ng(reason) { return { ok: false, command: cmd, reason: reason }; }
    if (VIDEO_COMMANDS.indexOf(cmd) >= 0 && !v) return ng('no-video');
    var result;
    switch (cmd) {
      case 'play': { var p = v.play(); if (p && p.catch) p.catch(function () {}); result = ok(); break; }
      case 'pause': v.pause(); result = ok(); break;
      case 'toggle': if (v.paused) { var tp = v.play(); if (tp && tp.catch) tp.catch(function () {}); } else v.pause(); result = ok(); break;
      case 'seekTo': if (isFinite(msg.time)) { v.currentTime = Math.max(0, msg.time); result = ok(); } else result = ng('bad-arg'); break;
      case 'seekBy': if (isFinite(msg.delta)) { v.currentTime = Math.max(0, (v.currentTime || 0) + msg.delta); result = ok(); } else result = ng('bad-arg'); break;
      case 'setVolume': v.volume = L.clampVolume(msg.volume); if (v.volume > 0) v.muted = false; result = ok(); break;
      case 'toggleMute': v.muted = !v.muted; result = ok(); break;
      case 'setRate': if (isFinite(msg.rate)) { v.playbackRate = msg.rate; result = ok(); } else result = ng('bad-arg'); break;
      case 'toggleFullscreen':
        if (document.fullscreenElement) document.exitFullscreen();
        else if (document.documentElement.requestFullscreen) document.documentElement.requestFullscreen();
        result = ok();
        break;
      case 'openUrl':
        if (L.isSafeOpenUrl(msg.url)) { location.href = msg.url; result = ok(); }
        else result = ng('bad-url');
        break;
      case 'selectCandidate': {
        var c = lastCandidates.filter(function (x) { return x.id === msg.id; })[0];
        if (c && L.isSafeOpenUrl(c.url)) { location.href = c.url; result = ok(); }
        else result = ng('no-candidate');
        break;
      }
      case 'next': {
        var moved = isYouTube() ? ytNext() : (genericNext() || (lastCandidates.length && (location.href = lastCandidates[0].url)));
        result = moved ? ok() : ng('no-next');
        break;
      }
      case 'goBack':
        history.back();
        result = ok();
        break;
      case 'skipAd': {
        var skipBtn = findSkipButton();
        if (skipBtn) { skipBtn.click(); result = ok(); }
        else result = ng('no-skip-button');
        break;
      }
      case 'navStart':
        result = navStartInternal() ? ok() : ng('no-candidate');
        break;
      case 'navMove': {
        if (!L.isNavDirection(msg.dir)) { result = ng('bad-arg'); break; }
        if (!navActive && !navStartInternal()) { result = ng('no-candidate'); break; }
        var rects = navItems.map(function (it) {
          var r = it.el.getBoundingClientRect();
          return { left: r.left, top: r.top, width: r.width, height: r.height };
        });
        var nextIdx = L.navMoveIndex(rects, navIndex, msg.dir);
        if (nextIdx >= 0) navIndex = nextIdx;
        navApplyHighlight();
        result = ok();
        break;
      }
      case 'navSelect': {
        var sel = (navActive && navItems[navIndex]) ? navItems[navIndex] : null;
        if (!sel) { result = ng('no-candidate'); break; }
        navEndInternal();
        sel.link.click();
        result = ok();
        break;
      }
      case 'navEnd':
        navEndInternal();
        result = ok();
        break;
      default: result = ng('unknown-command');
    }
    if (result.ok) setTimeout(function () { sendState(true); }, 150);
    return result;
  }

  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (msg && msg.kind === 'vr-command') {
      sendResponse(execCommand(msg));
    }
  });

  setInterval(function () { sendState(false); }, 1000);
  ['play', 'pause', 'timeupdate', 'volumechange', 'ratechange', 'loadedmetadata'].forEach(function (ev) {
    document.addEventListener(ev, function () { sendState(false); }, true);
  });
  sendState(true);
})();
