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
     A tab without a video never becomes / steals the target. A playing tab
     beats a paused one; among equals the latest reporter wins. */
  function selectTarget(current, incoming, now) {
    if (!incoming || incoming.tabId == null || !incoming.state) return current || null;
    var st = incoming.state;
    if (!st.hasVideo) return current || null;
    var desc = {
      tabId: incoming.tabId, hasVideo: true, playing: !!st.playing,
      title: st.title || '', url: st.url || '', updatedAt: now || 0
    };
    if (!current || !current.hasVideo) return desc;
    if (current.tabId === incoming.tabId) return desc;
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

  var api = {
    CODE_ALPHABET: CODE_ALPHABET, CODE_LENGTH: CODE_LENGTH, PEER_PREFIX: PEER_PREFIX,
    generateCode: generateCode, normalizeCode: normalizeCode, isValidCode: isValidCode,
    peerIdForCode: peerIdForCode, isVideoLikeHref: isVideoLikeHref,
    dedupeCandidates: dedupeCandidates, findNextIndex: findNextIndex,
    formatTime: formatTime, clampVolume: clampVolume, isSafeOpenUrl: isSafeOpenUrl,
    REMOTE_ORIGIN: REMOTE_ORIGIN, connectUrlForCode: connectUrlForCode,
    codeFromUrl: codeFromUrl, extractCodeFromText: extractCodeFromText,
    selectTarget: selectTarget, clearTargetOnRemoved: clearTargetOnRemoved,
    shouldRelayState: shouldRelayState
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.VRLogic = api;
})(typeof window !== 'undefined' ? window : globalThis);
