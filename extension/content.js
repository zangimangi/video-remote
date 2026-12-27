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
    var svc = L.serviceForUrl(location.href);
    var base = {
      title: document.title || '', url: location.href, site: site(),
      /* Known-service id for this page (v0.5.5): lets the phone tell
         a pre-playback service screen (hasVideo=false, e.g. a profile
         picker) apart from a page with nothing to operate. */
      serviceId: svc ? svc.id : null,
      hasVideo: !!v, playing: false, buffering: false, currentTime: 0, duration: 0,
      volume: 1, muted: false, playbackRate: 1,
      navActive: navActive,
      navTitle: (navActive && navItems[navIndex]) ? navItems[navIndex].title : '',
      adPlaying: false, adSkippable: false,
      fullscreen: !!document.fullscreenElement
    };
    var ad = adState();
    base.adPlaying = ad.adPlaying;
    base.adSkippable = ad.adSkippable;
    if (!v) return base;
    base.playing = !v.paused && !v.ended;
    /* Buffering (v0.5.0): wants to play but does not have enough data
       yet, or is in the middle of a seek. Shown on the remote's LCD. */
    base.buffering = base.playing && (v.readyState < 3 || v.seeking);
    base.currentTime = v.currentTime || 0;
    base.duration = isFinite(v.duration) ? v.duration : 0;
    base.volume = v.volume; base.muted = v.muted; base.playbackRate = v.playbackRate || 1;
    return base;
  }

  /* ---------- Unified video-item extraction (v0.4.0) ----------
     One collector feeds BOTH the state candidate list and selection
     mode, so the two can never disagree. (v0.3.0 had separate paths:
     the nav path missed YouTube's lockup markup entirely, and dropped
     every item whose rect was 0 -- e.g. inside a collapsed playlist
     panel -- which produced bogus "no-candidate" NAKs on pages where
     the candidate list was non-empty.)
     Fallback chain (YouTube): playlist panel renderers -> compact /
     video / rich renderers -> lockup view models -> any /watch?v=
     or /shorts/ anchor. Generic: video-like anchors with an <img>.
     Items are kept even when off-screen or inside a hidden container;
     selection mode scrolls the highlighted item into view. */
  function ytLinkIn(root) {
    return root.querySelector(
      'a#thumbnail, a.yt-simple-endpoint[href*="/watch"], a.yt-lockup-view-model__content-image,' +
      ' a[href*="/watch?v="], a[href*="/shorts/"]');
  }

  function ytTitleIn(root, link) {
    var el = root.querySelector('#video-title, .yt-lockup-metadata-view-model__title, h3, [id="video-title"]');
    var t = el ? (el.textContent || el.getAttribute('title') || '').trim() : '';
    if (!t && link) t = (link.getAttribute('title') || link.getAttribute('aria-label') || '').trim();
    if (!t) {
      var img = root.querySelector('img');
      if (img) t = (img.alt || '').trim();
    }
    return t;
  }

  function ytItemFromNode(n) {
    var a = ytLinkIn(n);
    if (!a || !a.href) return null;
    var img = n.querySelector('img');
    var durEl = n.querySelector('ytd-thumbnail-overlay-time-status-renderer, .yt-badge-shape__text, span.ytd-thumbnail-overlay-time-status-renderer');
    return {
      el: n, link: a, url: a.href,
      title: ytTitleIn(n, a),
      thumb: img ? (img.src || '') : '',
      durationText: durEl ? durEl.textContent.trim() : '',
      kind: a.href.indexOf('/shorts/') !== -1 ? 'short' : 'video'
    };
  }

  function collectVideoItems() {
    var raw = [];
    if (isYouTube()) {
      Array.prototype.forEach.call(
        document.querySelectorAll('ytd-playlist-panel-video-renderer'), function (n) {
          var it = ytItemFromNode(n); if (it) raw.push(it);
        });
      Array.prototype.forEach.call(
        document.querySelectorAll('ytd-compact-video-renderer, ytd-video-renderer, ytd-rich-item-renderer, yt-lockup-view-model'),
        function (n) {
          var it = ytItemFromNode(n); if (it) raw.push(it);
        });
      /* Anchor fallback: any watch/shorts link not captured above. */
      Array.prototype.forEach.call(
        document.querySelectorAll('a[href*="/watch?v="], a[href*="/shorts/"]'), function (a) {
          if (!a.href) return;
          var host = a.closest('ytd-playlist-panel-video-renderer, ytd-compact-video-renderer, ytd-video-renderer, ytd-rich-item-renderer, yt-lockup-view-model') || a;
          raw.push({
            el: host, link: a, url: a.href, title: ytTitleIn(host, a),
            thumb: '', durationText: '',
            kind: a.href.indexOf('/shorts/') !== -1 ? 'short' : 'video'
          });
        });
    } else {
      Array.prototype.forEach.call(document.querySelectorAll('a'), function (a) {
        var img = a.querySelector('img');
        if (!img || !a.href) return;
        if (!L.isVideoLikeHref(a.href, location.hostname)) return;
        var near = a.closest('article, li, div');
        var title = (img.alt || a.getAttribute('aria-label') || a.title ||
          (near ? (near.querySelector('h1,h2,h3,h4,p') || {}).textContent : '') || '').trim();
        raw.push({
          el: a, link: a, url: a.href, title: title.slice(0, 120),
          thumb: img.src || '', durationText: '', kind: 'video'
        });
      });
    }
    var seen = {}, out = [];
    raw.forEach(function (it) {
      if (!it.url || seen[it.url]) return;
      seen[it.url] = true;
      out.push(it);
    });
    return out.slice(0, 40);
  }

  function getCandidates() {
    try {
      var items = collectVideoItems().map(function (it) {
        return {
          id: it.url, title: it.title || it.url, thumb: it.thumb || '',
          durationText: it.durationText || '', url: it.url, kind: it.kind || 'video'
        };
      });
      return L.dedupeCandidates(items, 20);
    } catch (e) { return []; }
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
  function genericNext() {
    var els = Array.prototype.slice.call(document.querySelectorAll('button, a'));
    var desc = els.map(function (el) {
      return { ariaLabel: el.getAttribute('aria-label') || '', title: el.title || '', text: el.textContent || '' };
    });
    var idx = L.findNextIndex(desc);
    if (idx >= 0) { els[idx].click(); return true; }
    return false;
  }

  /* ---------- Highlight navigation (spatial nav, always on) ----------
     There is no mode toggle (v0.5.1): a navMove with no highlight
     up starts the highlight AND moves in the pressed direction in
     one step. Targets come from collectVideoItems() -- the same
     unified extraction as the candidate list -- keeping the DOM
     elements: YouTube -> renderer elements (click their thumbnail
     link); generic -> the video <a> elements themselves. Items are
     NOT filtered by visibility: the highlight scrolls them into
     view. The highlight clears on select, on goBack, when the tab
     is hidden (channel switch / target change), and after 30s
     without a nav operation. */
  var navActive = false;
  var navItems = []; // {el, link, title}
  var navIndex = -1;
  var NAV_HL_CLASS = 'vr-nav-highlight';
  var NAV_IDLE_MS = 30000;
  var navIdleTimer = null;

  function navArmIdleTimer() {
    clearTimeout(navIdleTimer);
    navIdleTimer = setTimeout(function () {
      if (!navActive) return;
      navEndInternal();
      sendState(true);
    }, NAV_IDLE_MS);
  }

  function ensureNavStyle() {
    if (document.getElementById('vr-nav-style')) return;
    var st = document.createElement('style');
    st.id = 'vr-nav-style';
    st.textContent = '.' + NAV_HL_CLASS + '{outline:4px solid #ffd23f !important;outline-offset:2px;' +
      'box-shadow:0 0 0 6px rgba(255,210,63,.35),0 0 24px rgba(255,210,63,.55) !important;border-radius:6px !important;}';
    (document.head || document.documentElement).appendChild(st);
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
    clearTimeout(navIdleTimer);
    navIdleTimer = null;
    navClearHighlight();
    navActive = false;
    navItems = [];
    navIndex = -1;
  }

  /* ---------- Generic clickable fallback (v0.5.5) ----------
     Pre-playback screens (e.g. a Netflix profile picker) have no
     <video> and no video candidates, so the highlight would have
     nothing to land on. When -- and only when -- collectVideoItems()
     finds nothing, fall back to the page's main clickable elements
     (profiles, cards, buttons). Deliberately generic, no per-site
     selectors: a[href] / button / [role=button] / [role=link] /
     [tabindex] / button inputs, filtered to visible elements of a
     meaningful size, innermost only (a wrapper that contains
     another candidate is dropped so one card is one stop). */
  function clickableTitle(el) {
    var t = (el.getAttribute('aria-label') || '').trim();
    if (!t) {
      var img = el.querySelector ? el.querySelector('img') : null;
      t = ((img && img.alt) || el.getAttribute('title') || '').trim();
    }
    if (!t) t = (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    return t;
  }

  function collectClickableItems() {
    var els = Array.prototype.slice.call(document.querySelectorAll(
      'a[href], button, [role="button"], [role="link"], [tabindex], input[type="button"], input[type="submit"]'));
    var picked = [];
    els.forEach(function (el) {
      if (el.disabled) return;
      var r = el.getBoundingClientRect();
      if (r.width < 24 || r.height < 24) return;
      /* A near-fullscreen element is a container, not a target. */
      if (r.width * r.height > window.innerWidth * window.innerHeight * 0.6) return;
      var cs = window.getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return;
      picked.push(el);
    });
    var out = [];
    picked.forEach(function (el) {
      var wraps = picked.some(function (other) { return other !== el && el.contains(other); });
      if (wraps) return;
      out.push({
        el: el, link: el, url: el.href || location.href,
        title: clickableTitle(el), thumb: '', durationText: '', kind: 'ui'
      });
    });
    return out.slice(0, 40);
  }

  function navStartInternal() {
    navEndInternal();
    var found = collectVideoItems();
    if (!found.length) found = collectClickableItems();
    var items = found.map(function (it) {
      return { el: it.el, link: it.link, title: it.title || it.url };
    });
    if (!items.length) return false;
    navItems = items;
    navActive = true;
    /* Start on the first item that actually has a size (a hidden item,
       e.g. in a collapsed panel, cannot show the highlight). */
    navIndex = 0;
    for (var i = 0; i < navItems.length; i++) {
      var r = navItems[i].el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) { navIndex = i; break; }
    }
    navApplyHighlight();
    navArmIdleTimer();
    return true;
  }

  function sendState(force) {
    /* Candidates are internal now (selection mode + next fallback);
       the phone no longer renders a candidate list (v0.4.0). */
    lastCandidates = getCandidates();
    var payload = { type: 'state', state: getState() };
    var key = JSON.stringify(payload.state);
    var now = Date.now();
    if (!force && key === lastSent && now - (sendState._t || 0) < 1000) return;
    if (!force && now - (sendState._t || 0) < 250 && key === lastSent) return;
    lastSent = key; sendState._t = now;
    chrome.runtime.sendMessage({ kind: 'vr-state', payload: payload }, function () { void chrome.runtime.lastError; });
  }

  var VIDEO_COMMANDS = ['play', 'pause', 'toggle', 'seekTo', 'seekBy', 'setVolume', 'toggleMute', 'setRate'];

  /* Site-native fullscreen (v0.5.4; YouTube route replaced in
     v0.5.5). The user's decision: the remote's fullscreen button
     must produce the SITE's own fullscreen (on YouTube, the
     player's fullscreen), never a window fullscreen -- the v0.5.2
     window-first path (chrome.windows.update) is gone.
     requestFullscreen() needs transient activation (a recent user
     gesture on the page itself); a remote command is not a gesture,
     so requests can be rejected with NotAllowedError. Outcomes are
     judged by the real state (fullscreenchange /
     document.fullscreenElement), never assumed:
       YouTube (v0.5.5): the 'f' keyboard shortcut IS the toggle --
         nothing else is tried on the content side. The background
         first sends the same 'f' as trusted CDP input via
         chrome.debugger (which carries activation); this synthetic
         dispatch is only the fallback for when that route is
         unavailable or did not flip the state.
       Generic: the site's own fullscreen button (if any) -> video
         requestFullscreen.
     Already in element fullscreen (generic): the same button
     toggles out (button re-click, else document.exitFullscreen()).
     Every attempt is recorded in result.attempts and the winning
     step in result.via, which the background stores as diagnostics
     (vr-last-fullscreen). Total failure is reason 'fullscreen-denied'. */
  function fsWaitForEnter(timeoutMs) {
    return new Promise(function (resolve) {
      if (document.fullscreenElement) { resolve(true); return; }
      var done = false;
      function finish(v) {
        if (done) return; done = true;
        document.removeEventListener('fullscreenchange', onCh);
        resolve(v);
      }
      function onCh() { if (document.fullscreenElement) finish(true); }
      document.addEventListener('fullscreenchange', onCh);
      setTimeout(function () { finish(!!document.fullscreenElement); }, timeoutMs);
    });
  }

  function fsWaitForExit(timeoutMs) {
    return new Promise(function (resolve) {
      if (!document.fullscreenElement) { resolve(true); return; }
      var done = false;
      function finish(v) {
        if (done) return; done = true;
        document.removeEventListener('fullscreenchange', onCh);
        resolve(v);
      }
      function onCh() { if (!document.fullscreenElement) finish(true); }
      document.addEventListener('fullscreenchange', onCh);
      setTimeout(function () { finish(!document.fullscreenElement); }, timeoutMs);
    });
  }

  function fsTryRequest(el) {
    if (!el || typeof el.requestFullscreen !== 'function') return Promise.resolve(false);
    var p;
    try { p = el.requestFullscreen(); } catch (e) { return Promise.resolve(false); }
    return Promise.resolve(p).then(
      function () { return !!document.fullscreenElement; },
      function () { return false; });
  }

  function fsClickAndWait(btn, entering) {
    try { btn.click(); } catch (e) { /* judged by state below */ }
    return entering ? fsWaitForEnter(700) : fsWaitForExit(700);
  }

  /* Best-effort: a visible button whose label says fullscreen. */
  function findSiteFullscreenButton() {
    var els = Array.prototype.slice.call(
      document.querySelectorAll('button, a, [role="button"]'), 0, 300);
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      var label = ((el.getAttribute('aria-label') || '') + ' ' +
        (el.title || '') + ' ' + (el.textContent || '')).toLowerCase();
      if (!/fullscreen|full screen|全画面/.test(label)) continue;
      var r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) return el;
    }
    return null;
  }

  /* Dispatch the 'f' key the way a real key press looks to page
     handlers: keydown -> keypress -> keyup with key / code /
     keyCode / which set, targeted at the player element (the
     events bubble up to the document, where YouTube's shortcut
     handler lives). */
  function fsSendKeyF() {
    var target = document.querySelector('.html5-video-player') ||
      document.activeElement || document.body || document.documentElement;
    if (!target || typeof target.dispatchEvent !== 'function') target = document;
    var base = {
      key: 'f', code: 'KeyF', keyCode: 70, which: 70,
      bubbles: true, cancelable: true, composed: true
    };
    try {
      target.dispatchEvent(new KeyboardEvent('keydown', base));
      target.dispatchEvent(new KeyboardEvent('keypress',
        Object.assign({}, base, { charCode: 102 })));
      target.dispatchEvent(new KeyboardEvent('keyup', base));
    } catch (e) { /* judged by state in the caller */ }
  }

  function toggleFullscreenInternal() {
    var attempts = [];
    function note(step, ok) { attempts.push({ step: step, ok: !!ok }); }
    function done(ok, via) {
      return {
        ok: ok, command: 'toggleFullscreen',
        reason: ok ? '' : 'fullscreen-denied',
        via: via || '', attempts: attempts
      };
    }
    var v = pickVideo();

    /* YouTube (v0.5.5): 'f' is the fullscreen toggle, for entering
       AND leaving. Nothing else is tried on the content side. */
    if (isYouTube()) {
      var ytEntering = !document.fullscreenElement;
      fsSendKeyF();
      var ytWait = ytEntering ? fsWaitForEnter(800) : fsWaitForExit(800);
      return ytWait.then(function (ok) {
        note('key-f', ok);
        return done(ok, ok ? (ytEntering ? 'key-f' : 'key-f-exit') : '');
      });
    }

    /* Exit path: element fullscreen is already up on the page. */
    if (document.fullscreenElement) {
      var exitBtn = document.querySelector('.ytp-fullscreen-button') || findSiteFullscreenButton();
      var chain = Promise.resolve(false);
      if (exitBtn) {
        chain = fsClickAndWait(exitBtn, false).then(function (exited) {
          note('button', exited);
          return exited;
        });
      }
      return chain.then(function (exited) {
        if (exited) return done(true, 'exit-button');
        if (typeof document.exitFullscreen !== 'function') return done(false, '');
        var p;
        try { p = document.exitFullscreen(); } catch (e) { p = null; }
        return Promise.resolve(p).then(
          function () { return !document.fullscreenElement; },
          function () { return false; }
        ).then(function (ok) {
          note('exitFullscreen', ok);
          return done(ok, ok ? 'exit' : '');
        });
      });
    }

    /* Generic sites: the site's own fullscreen button first, then
       the video element itself. */
    var siteBtn = findSiteFullscreenButton();
    var gFirst = siteBtn ? fsClickAndWait(siteBtn, true).then(function (ok) {
      note('site-button', ok);
      return ok;
    }) : Promise.resolve(false);
    return gFirst.then(function (ok1) {
      if (ok1) return done(true, 'site-button');
      return fsTryRequest(v).then(function (ok2) {
        note('video', ok2);
        return done(ok2, ok2 ? 'video' : '');
      });
    });
  }

  /* Returns a result the background forwards to the phone as an ACK/NAK:
     {ok:true, command} or {ok:false, command, reason}. toggleFullscreen
     returns a Promise of a result instead (see above). */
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
        return toggleFullscreenInternal();
      case 'next': {
        var moved = isYouTube() ? ytNext() : (genericNext() || (lastCandidates.length && (location.href = lastCandidates[0].url)));
        result = moved ? ok() : ng('no-next');
        break;
      }
      case 'goBack':
        navEndInternal();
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
        navArmIdleTimer();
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
      /* State query (v0.5.5): the background's debugger fullscreen
         route reads the page's real fullscreen state before/after
         sending the trusted 'f' key, to judge the flip. */
      if (msg.command === 'queryState') {
        sendResponse({ ok: true, command: 'queryState', reason: '', state: getState() });
        return;
      }
      var r = execCommand(msg);
      if (r && typeof r.then === 'function') {
        r.then(function (res) { sendResponse(res); });
        return true; /* async response */
      }
      sendResponse(r);
    }
  });

  setInterval(function () { sendState(false); }, 1000);
  ['play', 'pause', 'timeupdate', 'volumechange', 'ratechange', 'loadedmetadata'].forEach(function (ev) {
    document.addEventListener(ev, function () { sendState(false); }, true);
  });
  document.addEventListener('fullscreenchange', function () { sendState(true); });
  /* The highlight belongs to the tab being watched: when this tab
     goes to the background (channel switch on the remote, target
     change, manual tab switch), drop it so it is not still up when
     the viewer comes back. */
  document.addEventListener('visibilitychange', function () {
    if (document.hidden && navActive) { navEndInternal(); sendState(true); }
  });
  sendState(true);
})();
