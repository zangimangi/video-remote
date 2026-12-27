/* Video Remote shared pure logic (UMD: browser global VRLogic / Node require) */
(function (global) {
  'use strict';

  var CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I
  var CODE_LENGTH = 6;
  var PEER_PREFIX = 'vremote-';
  var VIDEO_HREF_HINTS = ['watch', 'video', 'episode', 'play', 'movie', 'title', 'detail'];
  var NEXT_HINTS = ['next', '次へ', '次のエピソード', '次の話', 'next episode'];

  function generateCode(rand) {
    var r = typeof rand === 'function' ? rand : Math.random;
    var out = '';
    for (var i = 0; i < CODE_LENGTH; i++) {
      out += CODE_ALPHABET[Math.floor(r() * CODE_ALPHABET.length)];
    }
    return out;
  }

  function normalizeCode(input) {
    return String(input || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, CODE_LENGTH);
  }

  function isValidCode(input) {
    var c = normalizeCode(input);
    if (c.length !== CODE_LENGTH) return false;
    for (var i = 0; i < c.length; i++) {
      if (CODE_ALPHABET.indexOf(c[i]) === -1) return false;
    }
    return true;
  }

  function peerIdForCode(code) {
    return PEER_PREFIX + normalizeCode(code).toLowerCase();
  }

  function isVideoLikeHref(href, pageHost) {
    if (!href) return false;
    var u;
    try { u = new URL(href, 'https://' + (pageHost || 'example.invalid') + '/'); } catch (e) { return false; }
    if (pageHost && u.hostname !== pageHost) return false;
    var path = (u.pathname + u.search).toLowerCase();
    return VIDEO_HREF_HINTS.some(function (h) { return path.indexOf(h) !== -1; });
  }

  function dedupeCandidates(list, limit) {
    var seen = {}, out = [];
    (list || []).forEach(function (c) {
      if (!c || !c.url || seen[c.url]) return;
      if (!c.title) return;
      seen[c.url] = true;
      out.push(c);
    });
    return out.slice(0, limit || 20);
  }

  /* descriptors: [{ariaLabel, title, text}] -> index or -1 */
  function findNextIndex(descriptors) {
    for (var i = 0; i < (descriptors || []).length; i++) {
      var d = descriptors[i] || {};
      var hay = ((d.ariaLabel || '') + ' ' + (d.title || '') + ' ' + (d.text || '')).toLowerCase();
      for (var j = 0; j < NEXT_HINTS.length; j++) {
        if (hay.indexOf(NEXT_HINTS[j].toLowerCase()) !== -1) return i;
      }
    }
    return -1;
  }

  var SKIP_HINTS = ['skip ad', 'skip ads', '広告をスキップ', 'スキップ', 'skip'];

  /* descriptors: [{ariaLabel, title, text}] -> index or -1 (ad skip button) */
  function findSkipIndex(descriptors) {
    for (var i = 0; i < (descriptors || []).length; i++) {
      var d = descriptors[i] || {};
      var hay = ((d.ariaLabel || '') + ' ' + (d.title || '') + ' ' + (d.text || '')).toLowerCase();
      for (var j = 0; j < SKIP_HINTS.length; j++) {
        if (hay.indexOf(SKIP_HINTS[j].toLowerCase()) !== -1) return i;
      }
    }
    return -1;
  }

  function formatTime(sec) {
    if (!isFinite(sec) || sec == null || sec < 0) sec = 0;
    sec = Math.floor(sec);
    var h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    var mm = h > 0 ? String(m).padStart(2, '0') : String(m);
    return (h > 0 ? h + ':' : '') + mm + ':' + String(s).padStart(2, '0');
  }

  function clampVolume(v) {
    v = Number(v);
    if (!isFinite(v)) return 1;
    return Math.min(1, Math.max(0, v));
  }

  var REMOTE_ORIGIN = 'https://zangimangi.github.io/video-remote/';

  function connectUrlForCode(code) {
    return REMOTE_ORIGIN + '?c=' + normalizeCode(code);
  }

  /* Accepts a full URL or a '?...' search string; returns a valid code or ''. */
  function codeFromUrl(input) {
    var s = String(input || '');
    var qi = s.indexOf('?');
    if (qi < 0) {
      if (s.indexOf('://') >= 0 || s.indexOf('=') < 0) return '';
      qi = -1; // bare query string without '?'
    }
    var q = s.slice(qi + 1);
    var hash = q.indexOf('#');
    if (hash >= 0) q = q.slice(0, hash);
    var pairs = q.split('&');
    for (var i = 0; i < pairs.length; i++) {
      var eq = pairs[i].indexOf('=');
      if (eq < 0) continue;
      var key = pairs[i].slice(0, eq);
      if (key !== 'c' && key !== 'code') continue;
      var val = '';
      try { val = decodeURIComponent(pairs[i].slice(eq + 1)); } catch (e) { val = pairs[i].slice(eq + 1); }
      if (isValidCode(val)) return normalizeCode(val);
    }
    return '';
  }

  /* QR scan result: a connect URL, or a bare code. Returns a valid code or ''. */
  function extractCodeFromText(text) {
    var t = String(text || '').trim();
    if (!t) return '';
    var fromUrl = codeFromUrl(t);
    if (fromUrl) return fromUrl;
    var c = normalizeCode(t);
    return isValidCode(c) ? c : '';
  }

  /* ---- Target-tab selection ----
     current:  {tabId, hasVideo, playing, title, url, updatedAt} | null
     incoming: {tabId, state:{hasVideo, playing, title, url}}
     A tab with a video: a playing tab beats a paused one; among equals
     the latest reporter wins.
     A tab WITHOUT a video (v0.5.5): only a known-service tab may become
     the target -- e.g. a Netflix profile-select screen before playback
     starts, so the highlight nav and select work there. It never steals
     the target from a tab that has a video; among video-less service
     tabs the latest reporter wins. A non-service tab without a video
     never becomes / steals the target. */
  function selectTarget(current, incoming, now, channelId) {
    if (!incoming || incoming.tabId == null || !incoming.state) return current || null;
    var st = incoming.state;
    var hasVideo = !!st.hasVideo;
    if (!hasVideo && !serviceForUrl(st.url || '')) return current || null;
    var desc = {
      tabId: incoming.tabId, hasVideo: hasVideo, playing: hasVideo && !!st.playing,
      title: st.title || '', url: st.url || '', updatedAt: now || 0,
      windowType: incoming.windowType || (current && current.tabId === incoming.tabId ? current.windowType : 'normal')
    };
    /* Channel filter (v0.3.0): with a channel selected, only tabs of that
       service may become / stay the target. App-window tabs (windowType
       'app') are treated exactly like normal tabs. */
    if (channelId) {
      if (!targetMatchesChannel(desc, channelId)) {
        return (current && targetMatchesChannel(current, channelId)) ? current : null;
      }
      if (current && !targetMatchesChannel(current, channelId)) current = null;
    }
    if (!current) return desc;
    if (current.tabId === incoming.tabId) return desc;
    if (!desc.hasVideo) {
      /* Pre-playback service tab: never steals from a video tab. */
      return current.hasVideo ? current : desc;
    }
    if (!current.hasVideo) return desc;
    if (current.playing && !desc.playing) return current;
    return desc;
  }

  function clearTargetOnRemoved(current, removedTabId) {
    if (current && current.tabId === removedTabId) return null;
    return current || null;
  }

  /* Relay a state to the phone only when it comes from the target tab.
     (selectTarget runs first, so a hasVideo state with no target becomes it.) */
  function shouldRelayState(current, senderTabId) {
    return !!current && current.tabId === senderTabId;
  }

  function isSafeOpenUrl(url) {
    try {
      var u = new URL(String(url || ''));
      return u.protocol === 'http:' || u.protocol === 'https:';
    } catch (e) { return false; }
  }

  /* ---- Services (v0.3.0): home buttons + channel selection ----
     domain is used for the favicon lookup; url is the service top page.
     matchers: [{host, path?}] — host matches the hostname itself or any
     subdomain of it; path (optional) must be a pathname prefix. Prime Video
     also lives under amazon.co.jp / amazon.com /gp/video. */
  var SERVICES = [
    { id: 'youtube', name: 'YouTube', domain: 'youtube.com', url: 'https://www.youtube.com/', matchers: [{ host: 'youtube.com' }] },
    { id: 'netflix', name: 'Netflix', domain: 'netflix.com', url: 'https://www.netflix.com/', matchers: [{ host: 'netflix.com' }] },
    { id: 'primevideo', name: 'Prime Video', domain: 'primevideo.com', url: 'https://www.primevideo.com/', matchers: [{ host: 'primevideo.com' }, { host: 'amazon.co.jp', path: '/gp/video' }, { host: 'amazon.com', path: '/gp/video' }] },
    { id: 'disneyplus', name: 'Disney+', domain: 'disneyplus.com', url: 'https://www.disneyplus.com/', matchers: [{ host: 'disneyplus.com' }] },
    { id: 'unext', name: 'U-NEXT', domain: 'video.unext.jp', url: 'https://video.unext.jp/', matchers: [{ host: 'video.unext.jp' }] },
    { id: 'abema', name: 'ABEMA', domain: 'abema.tv', url: 'https://abema.tv/', matchers: [{ host: 'abema.tv' }] },
    { id: 'tver', name: 'TVer', domain: 'tver.jp', url: 'https://tver.jp/', matchers: [{ host: 'tver.jp' }] },
    { id: 'hulu', name: 'Hulu', domain: 'hulu.jp', url: 'https://www.hulu.jp/', matchers: [{ host: 'hulu.jp' }] }
  ];

  function serviceById(id) {
    for (var i = 0; i < SERVICES.length; i++) {
      if (SERVICES[i].id === id) return SERVICES[i];
    }
    return null;
  }

  function serviceFaviconUrl(service) {
    if (!service || !service.domain) return '';
    return 'https://www.google.com/s2/favicons?domain=' + encodeURIComponent(service.domain) + '&sz=128';
  }

  function hostMatches(hostname, host) {
    return hostname === host || hostname.slice(-(host.length + 1)) === '.' + host;
  }

  function urlMatchesService(url, service) {
    if (!url || !service || !service.matchers) return false;
    var u;
    try { u = new URL(String(url)); } catch (e) { return false; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    for (var i = 0; i < service.matchers.length; i++) {
      var m = service.matchers[i];
      if (!hostMatches(u.hostname, m.host)) continue;
      if (m.path && u.pathname.indexOf(m.path) !== 0) continue;
      return true;
    }
    return false;
  }

  function serviceForUrl(url) {
    for (var i = 0; i < SERVICES.length; i++) {
      if (urlMatchesService(url, SERVICES[i])) return SERVICES[i];
    }
    return null;
  }

  /* A target descriptor matches the channel when no channel is set, or
     when its URL belongs to the channel's service. */
  function targetMatchesChannel(desc, channelId) {
    if (!channelId) return true;
    var svc = serviceById(channelId);
    if (!svc) return true;
    return !!desc && urlMatchesService(desc.url, svc);
  }

  /* ---- Spatial navigation for selection mode (v0.3.0) ----
     rects: [{left, top, width, height} ...] (getBoundingClientRect-shaped)
     or [{cx, cy} ...]. Returns the index of the nearest candidate in the
     given direction from `current`, or -1 when there is none. With no valid
     current position, returns the first candidate (0). Direction is judged
     by center distance: primary-axis distance + 2x cross-axis distance. */
  var NAV_DIRECTIONS = ['up', 'down', 'left', 'right'];

  function isNavDirection(dir) { return NAV_DIRECTIONS.indexOf(dir) >= 0; }

  function rectCenter(r) {
    if (!r) return { x: 0, y: 0 };
    if (typeof r.cx === 'number' && typeof r.cy === 'number') return { x: r.cx, y: r.cy };
    return {
      x: (r.left || 0) + (r.width || 0) / 2,
      y: (r.top || 0) + (r.height || 0) / 2
    };
  }

  function navMoveIndex(rects, current, dir) {
    if (!rects || !rects.length || !isNavDirection(dir)) return -1;
    if (current == null || current < 0 || current >= rects.length) return 0;
    var c = rectCenter(rects[current]);
    var best = -1, bestScore = Infinity;
    for (var i = 0; i < rects.length; i++) {
      if (i === current) continue;
      var o = rectCenter(rects[i]);
      var dx = o.x - c.x, dy = o.y - c.y;
      var primary, cross;
      if (dir === 'right') { primary = dx; cross = Math.abs(dy); }
      else if (dir === 'left') { primary = -dx; cross = Math.abs(dy); }
      else if (dir === 'down') { primary = dy; cross = Math.abs(dx); }
      else { primary = -dy; cross = Math.abs(dx); } // up
      if (primary <= 0) continue;
      var score = primary + cross * 2;
      if (score < bestScore) { bestScore = score; best = i; }
    }
    return best;
  }

  var NAV_COMMANDS = ['navStart', 'navMove', 'navSelect', 'navEnd'];

  /* ---- Title cleanup (v0.5.0) ----
     Strip a leading "(<number>)" notification-count prefix, e.g.
     "(3) Some Video - YouTube" -> "Some Video - YouTube". Repeated
     prefixes are stripped too. */
  function cleanTitle(title) {
    var t = String(title == null ? '' : title);
    var prev;
    do {
      prev = t;
      t = t.replace(/^\(\d+\)\s*/, '');
    } while (t !== prev);
    return t;
  }

  /* ---- Brand placeholders (v0.5.0) ----
     When a channel favicon cannot be loaded, the remote shows the
     service initial on its brand color instead of a blank white box. */
  var BRAND_COLORS = {
    youtube: '#ff0033', netflix: '#e50914', primevideo: '#00a8e1',
    disneyplus: '#113ccf', unext: '#e60012', abema: '#00ba7c',
    tver: '#00a0e9', hulu: '#1ce783'
  };

  function brandFor(serviceId, serviceName) {
    var name = String(serviceName || '');
    return {
      initial: name ? name.charAt(0).toUpperCase() : '?',
      color: (serviceId && BRAND_COLORS[serviceId]) || '#4a4e59'
    };
  }

  /* ---- Playback-rate cycle (v0.5.0) ----
     The rate control is a single cycling button:
     1 -> 1.25 -> 1.5 -> 2 -> 0.5 -> 0.75 -> 1 ... */
  var RATE_CYCLE = [1, 1.25, 1.5, 2, 0.5, 0.75];

  function nextRate(current) {
    var cur = Number(current) || 1;
    for (var i = 0; i < RATE_CYCLE.length; i++) {
      if (Math.abs(RATE_CYCLE[i] - cur) < 0.01) {
        return RATE_CYCLE[(i + 1) % RATE_CYCLE.length];
      }
    }
    return 1;
  }

  /* ---- Channel list (v0.4.0): open tabs as channels ----
     tabs: [{id, title, url, favIconUrl}] (chrome.tabs-shaped, plain data)
     tabStates: {tabId: {hasVideo, playing, title}} from content reports.
     A tab becomes a channel when its URL belongs to a known service
     (SERVICES matchers) or its page has reported a <video>. Order follows
     the input order (window / tab order). */
  function buildChannelList(tabs, tabStates, targetTabId) {
    var out = [];
    (tabs || []).forEach(function (t) {
      if (!t || t.id == null || !t.url || !/^https?:/.test(t.url)) return;
      var svc = serviceForUrl(t.url);
      var st = (tabStates || {})[t.id];
      if (!svc && !(st && st.hasVideo)) return;
      var host = '';
      try { host = new URL(t.url).hostname; } catch (e) { host = ''; }
      out.push({
        tabId: t.id,
        title: cleanTitle(t.title || (st && st.title) || t.url),
        url: t.url,
        serviceId: svc ? svc.id : null,
        serviceName: svc ? svc.name : host,
        favIconUrl: t.favIconUrl || '',
        active: t.id === targetTabId,
        playing: !!(st && st.playing)
      });
    });
    return out;
  }

  /* ---- Channel display filter (v0.5.3) ----
     The remote's channel row shows icon buttons for known video
     services only. When no service tab is among the channels, fall
     back to the full list (generic video tabs) so the row still
     offers the open video tabs. Order is preserved. */
  function displayChannels(list) {
    var all = list || [];
    var svc = all.filter(function (c) { return !!(c && c.serviceId); });
    return svc.length ? svc : all.slice();
  }

  /* Index of the next/previous channel in the list, wrapping around.
     When the current tab is not in the list, +1 starts at the first
     channel and -1 at the last. -1 when the list is empty. */
  function nextChannelIndex(list, currentTabId, dir) {
    if (!list || !list.length) return -1;
    var idx = -1;
    for (var i = 0; i < list.length; i++) {
      if (list[i].tabId === currentTabId) { idx = i; break; }
    }
    if (idx < 0) return dir < 0 ? list.length - 1 : 0;
    var n = list.length;
    return (((idx + (dir < 0 ? -1 : 1)) % n) + n) % n;
  }

  var api = {
    CODE_ALPHABET: CODE_ALPHABET, CODE_LENGTH: CODE_LENGTH, PEER_PREFIX: PEER_PREFIX,
    generateCode: generateCode, normalizeCode: normalizeCode, isValidCode: isValidCode,
    peerIdForCode: peerIdForCode, isVideoLikeHref: isVideoLikeHref,
    dedupeCandidates: dedupeCandidates, findNextIndex: findNextIndex, findSkipIndex: findSkipIndex,
    formatTime: formatTime, clampVolume: clampVolume, isSafeOpenUrl: isSafeOpenUrl,
    REMOTE_ORIGIN: REMOTE_ORIGIN, connectUrlForCode: connectUrlForCode,
    codeFromUrl: codeFromUrl, extractCodeFromText: extractCodeFromText,
    selectTarget: selectTarget, clearTargetOnRemoved: clearTargetOnRemoved,
    shouldRelayState: shouldRelayState,
    SERVICES: SERVICES, serviceById: serviceById, serviceFaviconUrl: serviceFaviconUrl,
    urlMatchesService: urlMatchesService, serviceForUrl: serviceForUrl,
    targetMatchesChannel: targetMatchesChannel,
    NAV_DIRECTIONS: NAV_DIRECTIONS, isNavDirection: isNavDirection,
    navMoveIndex: navMoveIndex, NAV_COMMANDS: NAV_COMMANDS,
    buildChannelList: buildChannelList, displayChannels: displayChannels, nextChannelIndex: nextChannelIndex,
    cleanTitle: cleanTitle, BRAND_COLORS: BRAND_COLORS, brandFor: brandFor,
    RATE_CYCLE: RATE_CYCLE, nextRate: nextRate
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.VRLogic = api;
})(typeof window !== 'undefined' ? window : globalThis);
