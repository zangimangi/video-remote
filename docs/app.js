/* Video Remote - remote client v0.5.7 */
(function () {
  'use strict';
  var L = window.VRLogic;
  var STORE_KEY = 'video-remote-v1';
  var $ = function (id) { return document.getElementById(id); };

  var peer = null, conn = null, state = null, seeking = false, volDragging = false, reconnectTimer = null;

  /* ---------- install / PWA ---------- */
  var standalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  var deferredInstall = null;
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault(); deferredInstall = e;
    if (!standalone) $('installBtn').hidden = false;
  });
  if (standalone) {
    $('installArea').style.display = 'none';
  } else {
    var isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
    if (isIOS) $('iosInstallHint').hidden = false;
  }
  $('installBtn').addEventListener('click', function () {
    if (deferredInstall) { deferredInstall.prompt(); deferredInstall = null; $('installBtn').hidden = true; }
  });

  /* ---------- connect ---------- */
  try {
    var saved = JSON.parse(localStorage.getItem(STORE_KEY) || '{}');
    if (saved.code) $('codeInput').value = saved.code;
  } catch (e) {}

  function savePrefs() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({ code: L.normalizeCode($('codeInput').value) }));
    } catch (e) {}
  }

  /* QR / shared link: ?c=CODE (or ?code=CODE) pre-fills the code and
     auto-connects below; the parameter is then removed from history. */
  var urlCode = L.codeFromUrl(location.search);
  if (urlCode) {
    $('codeInput').value = urlCode;
    try { history.replaceState(null, '', location.pathname); } catch (e) {}
  }

  $('codeInput').addEventListener('input', function () {
    $('codeInput').value = L.normalizeCode($('codeInput').value);
  });

  function setConnectStatus(text, cls) {
    $('connectStatus').textContent = text;
    $('ledConnect').className = 'led' + (cls ? ' ' + cls : '');
  }

  function connect() {
    var code = L.normalizeCode($('codeInput').value);
    if (!L.isValidCode(code)) { setConnectStatus('コードは6文字です'); return; }
    savePrefs();
    disconnect(true);
    setConnectStatus('接続中…', 'wait');
    peer = new Peer();
    peer.on('open', function () {
      conn = peer.connect(L.peerIdForCode(code), { reliable: true });
      conn.on('open', function () {
        setConnectStatus('接続済み', 'on');
        showRemote(true);
      });
      conn.on('data', function (data) {
        if (!data) return;
        if (data.type === 'state') render(data);
        else if (data.type === 'tabs') renderChannels(data.tabs || []);
        else if (data.type === 'ack') handleAck(data);
      });
      conn.on('close', function () { onConnLost(); });
      conn.on('error', function () { onConnLost(); });
    });
    peer.on('error', function (err) {
      if (err && err.type === 'peer-unavailable') { setConnectStatus('ホストが見つかりません（Macで動画ページを開いてください）'); showRemote(false); }
      else setConnectStatus('接続エラー: ' + (err && err.type ? err.type : 'unknown'));
    });
  }

  function onConnLost() {
    $('connText').textContent = '切断されました';
    $('ledRemote').className = 'led wait';
    setLcdState('切断');
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(function () { if (peer && !peer.destroyed) connect(); }, 3000);
  }

  function disconnect(silent) {
    clearTimeout(reconnectTimer);
    if (conn) { try { conn.close(); } catch (e) {} conn = null; }
    if (peer) { try { peer.destroy(); } catch (e) {} peer = null; }
    if (!silent) { showRemote(false); setConnectStatus('未接続'); }
  }

  function showRemote(show) {
    $('connectView').hidden = show;
    $('remoteView').hidden = !show;
    document.body.classList.toggle('remote-active', show);
    if (show) { $('connText').textContent = '接続中'; $('ledRemote').className = 'led on'; }
  }

  $('connectBtn').addEventListener('click', connect);
  $('disconnectBtn').addEventListener('click', function () { disconnect(false); });

  /* ---------- command feedback (v0.5.0) ----------
     Four states are kept apart: not sent / sent, waiting / executed
     on the Mac / failed. A press reacts locally at once (CSS sink);
     the button stays "pending" until the ACK arrives, blinks once on
     success, and turns warning-colored + toast + vibration on
     failure. No ACK within 1s counts as a failure. */
  var ACK_REASONS = {
    'no-video': '動画がありません', 'no-target': '対象タブがありません',
    'no-tab': 'タブがありません',
    'send-failed': '送信に失敗しました', 'unknown-command': '不明なコマンドです',
    'no-candidate': '候補がありません', 'no-next': '次の動画がありません',
    'bad-arg': '引数が不正です',
    'no-skip-button': 'スキップできる広告ではありません',
    'fullscreen-denied': '全画面が許可されませんでした。Mac側で一度ページをクリックすると効く場合があります'
  };
  var pending = {}; // command -> {el, timer}
  var toastTimer = null;

  function vibrateFail() {
    try { if (navigator.vibrate) navigator.vibrate([30, 50, 30]); } catch (e) {}
  }

  function showToast(text, ms) {
    var el = $('toast');
    el.textContent = text;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.hidden = true; }, ms || 2600);
  }

  function resolvePending(command, ok) {
    var p = pending[command];
    if (!p) return;
    delete pending[command];
    clearTimeout(p.timer);
    if (!p.el) return;
    p.el.classList.remove('pending');
    if (ok) {
      p.el.classList.remove('done');
      void p.el.offsetWidth; // restart the blink animation
      p.el.classList.add('done');
      setTimeout(function () { p.el.classList.remove('done'); }, 200);
    } else {
      p.el.classList.add('failed');
      setTimeout(function () { p.el.classList.remove('failed'); }, 1600);
    }
  }

  function failCommand(command, reasonText, toastMs) {
    resolvePending(command, false);
    vibrateFail();
    showToast(reasonText, toastMs);
  }

  function handleAck(ack) {
    if (ack.ok) { resolvePending(ack.command, true); return; }
    if ((ack.command === 'navStart' || ack.command === 'navMove') && ack.reason === 'no-candidate') {
      setHighlightUI(false);
    }
    /* Fullscreen denial gets the full guidance as the message
       itself (longer toast), not the generic wrapper. */
    if (ack.reason === 'fullscreen-denied') {
      failCommand(ack.command, ACK_REASONS['fullscreen-denied'], 4200);
      return;
    }
    failCommand(ack.command,
      'Mac側で実行できませんでした' + (ACK_REASONS[ack.reason] ? '（' + ACK_REASONS[ack.reason] + '）' : ''));
  }

  function send(obj, el) {
    if (!(conn && conn.open)) {
      if (el) { el.classList.add('failed'); setTimeout(function () { el.classList.remove('failed'); }, 1600); }
      vibrateFail();
      showToast('Macに接続していません');
      return;
    }
    conn.send(Object.assign({ type: 'command' }, obj));
    var cmd = obj.command;
    if (pending[cmd]) { clearTimeout(pending[cmd].timer); if (pending[cmd].el) pending[cmd].el.classList.remove('pending'); }
    var entry = { el: el || null, timer: null };
    if (entry.el) entry.el.classList.add('pending');
    entry.timer = setTimeout(function () {
      failCommand(cmd, 'Mac側に届きませんでした');
    }, 1000);
    pending[cmd] = entry;
  }

  /* ---------- channels: tab favicons as icon buttons (v0.5.3) ----------
     One non-scrolling row of icon-only buttons (no CH numbers, no
     titles, no CH+/- rocker). Only known video services are shown;
     generic video tabs appear only as a fallback when no service
     tab is open (L.displayChannels). Buttons that do not fit the
     row are clipped by CSS overflow, never wrapped or scrolled. */
  var lastChannelKey = '';
  function renderChannels(list) {
    var shown = L.displayChannels(list);
    var key = shown.map(function (c) { return c.tabId + ':' + (c.active ? 1 : 0) + ':' + (c.favIconUrl || ''); }).join('|');
    var ul = $('channelList');
    $('channelEmpty').hidden = shown.length > 0;
    if (key === lastChannelKey) return;
    lastChannelKey = key;
    ul.textContent = '';
    shown.forEach(function (ch) {
      var btn = document.createElement('button');
      btn.className = 'channel' + (ch.active ? ' active' : '');
      btn.setAttribute('role', 'option');
      btn.setAttribute('aria-selected', ch.active ? 'true' : 'false');
      btn.setAttribute('aria-label', ch.serviceName || L.cleanTitle(ch.title || '') || 'チャンネル');
      /* favicon, or a brand-colored initial placeholder (never a
         blank white box when the favicon fails to load). */
      var brand = L.brandFor(ch.serviceId, ch.serviceName);
      var ph = document.createElement('span');
      ph.className = 'ch-placeholder';
      ph.style.background = brand.color;
      ph.textContent = brand.initial;
      btn.appendChild(ph);
      if (ch.favIconUrl) {
        var img = document.createElement('img');
        img.className = 'ch-icon';
        img.alt = '';
        img.addEventListener('load', function () { img.hidden = false; ph.hidden = true; });
        img.addEventListener('error', function () { img.hidden = true; });
        img.src = ch.favIconUrl;
        img.hidden = true;
        btn.insertBefore(img, ph);
      }
      btn.addEventListener('click', function () {
        /* Switching channels drops any highlight on the old tab. */
        setHighlightUI(false);
        send({ command: 'switchTab', tabId: ch.tabId }, btn);
      });
      ul.appendChild(btn);
    });
  }

  /* ---------- LCD: the single place for state ---------- */
  function setLcdState(text) { $('lcdState').textContent = text; }

  function fadeLcd() {
    [$('nowTitle'), document.querySelector('.lcd-meta')].forEach(function (el) {
      if (!el) return;
      el.classList.remove('fade');
      void el.offsetWidth;
      el.classList.add('fade');
    });
  }

  var lastTitle = null;
  function render(data) {
    state = data.state;
    var s = state;
    var title = L.cleanTitle(s.title || '') || '—';
    if (title !== lastTitle) { fadeLcd(); lastTitle = title; }
    $('nowTitle').textContent = title;
    $('lcdTime').textContent = L.formatTime(s.currentTime) + ' / ' + L.formatTime(s.duration);
    $('lcdRate').textContent = (s.playbackRate || 1) + 'x';
    if (s.navActive) setLcdState('選択中: ' + (L.cleanTitle(s.navTitle || '') || '—'));
    /* No video yet, but a known service's pre-playback screen
       (v0.5.5, e.g. a profile picker): the pad still works there,
       so say so instead of looking disconnected. */
    else if (!s.hasVideo && s.serviceId) {
      var svc = L.serviceById(s.serviceId);
      setLcdState((svc ? svc.name : 'サービス') + '：再生前の画面（十字で選択できます）');
    }
    else if (!s.hasVideo) setLcdState('動画なし');
    else if (s.adPlaying) setLcdState(s.adSkippable ? '広告再生中（スキップ可）' : '広告再生中');
    else if (s.buffering) setLcdState('バッファリング中');
    else setLcdState(s.playing ? '再生中' : '一時停止');

    /* Center icon always matches the playback state -- even while
       a highlight is up (v0.5.4: the center button's DISPLAY never
       switches to "select"; only its action does). Cross-faded
       by CSS. */
    var showPlay = !s.playing;
    $('iconPlay').classList.toggle('show', showPlay);
    $('iconPause').classList.toggle('show', !showPlay);

    if (!seeking) {
      setSliderFill($('seekBar'), s.duration ? (s.currentTime / s.duration) * 100 : 0);
      $('seekBar').max = Math.floor(s.duration || 0);
      $('seekBar').value = Math.floor(s.currentTime || 0);
      $('curTime').textContent = L.formatTime(s.currentTime);
    }
    $('durTime').textContent = L.formatTime(s.duration);
    if (!volDragging) {
      var volPct = Math.round((s.muted ? 0 : (s.volume || 0)) * 100);
      $('volSlider').value = volPct;
      setSliderFill($('volSlider'), volPct);
    }
    $('fsBtn').classList.toggle('toggled', !!s.fullscreen);
    $('fsBtn').setAttribute('aria-pressed', s.fullscreen ? 'true' : 'false');
    $('muteBtn').classList.toggle('toggled', !!s.muted);
    $('muteBtn').setAttribute('aria-pressed', s.muted ? 'true' : 'false');
    $('muteX').hidden = !s.muted;
    if (typeof s.navActive === 'boolean') setHighlightUI(s.navActive);
    /* Ad skip exists only while a skippable ad is up. When it is
       hidden the rate button takes the whole low row (no empty slot
       where the removed selection-mode button used to be). */
    $('skipAdBtn').hidden = !s.adSkippable;
    $('lowGrid').classList.toggle('single', !s.adSkippable);
    $('rateLabel').textContent = '速度 ' + (s.playbackRate || 1) + 'x';
    if (data.tabs) renderChannels(data.tabs);
  }

  /* ---------- sliders: fill, 28px thumb, bubble ---------- */
  function setSliderFill(input, pct) {
    pct = Math.max(0, Math.min(100, pct || 0));
    input.style.setProperty('--p', pct + '%');
  }
  function placeBubble(input, bubble, text) {
    var min = parseFloat(input.min) || 0, max = parseFloat(input.max) || 0;
    var val = parseFloat(input.value) || 0;
    var pct = max > min ? (val - min) / (max - min) : 0;
    bubble.style.left = 'calc(' + (pct * 100) + '% + ' + (14 - pct * 28) + 'px)';
    bubble.textContent = text;
  }

  var seekBubbleTimer = null;
  $('seekBar').addEventListener('pointerdown', function () { seeking = true; });
  $('seekBar').addEventListener('input', function () {
    /* While dragging, the time readout follows the drag position and
       is NOT overwritten by state updates from the Mac. */
    var v = parseFloat($('seekBar').value);
    setSliderFill($('seekBar'), $('seekBar').max > 0 ? (v / $('seekBar').max) * 100 : 0);
    $('curTime').textContent = L.formatTime(v);
    var b = $('seekBubble');
    b.hidden = false;
    placeBubble($('seekBar'), b, L.formatTime(v));
    clearTimeout(seekBubbleTimer);
  });
  $('seekBar').addEventListener('change', function () {
    send({ command: 'seekTo', time: parseFloat($('seekBar').value) }, $('seekBar'));
    seeking = false;
    seekBubbleTimer = setTimeout(function () { $('seekBubble').hidden = true; }, 500);
  });
  $('seekBar').addEventListener('pointercancel', function () { seeking = false; });

  function applyVolume(pct, el) {
    pct = Math.max(0, Math.min(100, Math.round(pct)));
    $('volSlider').value = pct;
    setSliderFill($('volSlider'), pct);
    var b = $('volBubble');
    b.hidden = false;
    placeBubble($('volSlider'), b, String(pct));
    send({ command: 'setVolume', volume: pct / 100 }, el || $('volSlider'));
  }
  var volBubbleTimer = null;
  $('volSlider').addEventListener('pointerdown', function () { volDragging = true; });
  $('volSlider').addEventListener('input', function () {
    var pct = parseInt($('volSlider').value, 10);
    setSliderFill($('volSlider'), pct);
    var b = $('volBubble');
    b.hidden = false;
    placeBubble($('volSlider'), b, String(pct));
    send({ command: 'setVolume', volume: pct / 100 }, $('volSlider'));
  });
  function volDone() {
    volDragging = false;
    clearTimeout(volBubbleTimer);
    volBubbleTimer = setTimeout(function () { $('volBubble').hidden = true; }, 500);
  }
  $('volSlider').addEventListener('change', volDone);
  $('volSlider').addEventListener('pointercancel', volDone);
  /* Micro-adjust by tapping the slider's end caps (-/+5). */
  $('volDownCap').addEventListener('click', function () { applyVolume(parseInt($('volSlider').value, 10) - 5); });
  $('volUpCap').addEventListener('click', function () { applyVolume(parseInt($('volSlider').value, 10) + 5); });

  /* ---------- controls ----------
     Pad: one circular unit. There is NO selection-mode toggle
     (removed in v0.5.1): the ring ALWAYS moves the candidate
     highlight on the Mac page. The content script starts the
     highlight and applies the pressed direction in a single
     navMove, so the first press already moves -- no mode to enter.
     The center button's ACTION follows the highlight: while a
     highlight is up it selects, otherwise it toggles playback.
     Its DISPLAY never changes (v0.5.4): the pad does not change
     color, and the center always shows the play/pause icon for
     the current playback state. The ring directions carry a
     single "◀" glyph each, rotated per direction (v0.5.5).
     "A highlight is up" is shown only on the LCD (選択中: ...) and
     by the highlight frame on the Mac page itself. The -/+10s
     keys sit OUTSIDE the pad as half-moon shapes, with long-press
     repeat, and always seek. */
  var hl = false; // a candidate highlight is up on the Mac page
  function setHighlightUI(on) {
    /* Display is intentionally untouched (v0.5.4); this only tracks
       the state that decides what the center button DOES. */
    hl = !!on;
  }

  function padMove(dir, el) {
    /* First press raises the highlight: short vibration marks the
       moment it appears (state.navActive confirms it right after). */
    if (!hl) { try { if (navigator.vibrate) navigator.vibrate(15); } catch (e) {} }
    send({ command: 'navMove', dir: dir }, el);
  }

  $('goBackBtn').addEventListener('click', function () {
    /* Going back drops the highlight (the Mac side ends it too). */
    setHighlightUI(false);
    send({ command: 'goBack' }, $('goBackBtn'));
  });
  $('skipAdBtn').addEventListener('click', function () { send({ command: 'skipAd' }, $('skipAdBtn')); });

  $('toggleBtn').addEventListener('click', function () {
    if (hl) { send({ command: 'navSelect' }, $('toggleBtn')); return; }
    /* Flip the icon locally at once; the next state update confirms
       or corrects it. The icon must never contradict the tap. */
    if (state) {
      var nowPlaying = !state.playing;
      $('iconPlay').classList.toggle('show', !nowPlaying);
      $('iconPause').classList.toggle('show', nowPlaying);
    }
    send({ command: 'toggle' }, $('toggleBtn'));
  });

  $('upBtn').addEventListener('click', function () { padMove('up', $('upBtn')); });
  $('downBtn').addEventListener('click', function () { padMove('down', $('downBtn')); });
  $('leftBtn').addEventListener('click', function () { padMove('left', $('leftBtn')); });
  $('rightBtn').addEventListener('click', function () { padMove('right', $('rightBtn')); });

  /* Half-moon seek keys: fire once on press, then repeat from 400ms
     every 100ms while held. Pointer events only (click suppressed)
     so a hold never double-fires. */
  function bindRepeat(el, fire) {
    var t1 = null, t2 = null;
    function stop() {
      clearTimeout(t1); clearInterval(t2); t1 = t2 = null;
      el.classList.remove('pending');
    }
    el.addEventListener('pointerdown', function (e) {
      e.preventDefault();
      el.setPointerCapture && e.pointerId != null && el.setPointerCapture(e.pointerId);
      fire();
      el.classList.add('pending');
      t1 = setTimeout(function () { t2 = setInterval(fire, 100); }, 400);
    });
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(function (ev) {
      el.addEventListener(ev, stop);
    });
    el.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); }, true);
  }
  bindRepeat($('backBtn'), function () { send({ command: 'seekBy', delta: -10 }, $('backBtn')); });
  bindRepeat($('fwdBtn'), function () { send({ command: 'seekBy', delta: 10 }, $('fwdBtn')); });

  $('nextBtn').addEventListener('click', function () { send({ command: 'next' }, $('nextBtn')); });
  $('muteBtn').addEventListener('click', function () { send({ command: 'toggleMute' }, $('muteBtn')); });
  $('fsBtn').addEventListener('click', function () { send({ command: 'toggleFullscreen' }, $('fsBtn')); });
  $('rateBtn').addEventListener('click', function () {
    var next = L.nextRate(state ? state.playbackRate : 1);
    $('rateLabel').textContent = '速度 ' + next + 'x';
    send({ command: 'setRate', rate: next }, $('rateBtn'));
  });

  /* ---------- QR scan (in-app camera) ---------- */
  var scanStream = null, scanTimer = null, scanDetector = null;
  var jsqrWaiters = null;

  function loadJsQR(cb) {
    if (window.jsQR) { cb(true); return; }
    if (jsqrWaiters) { jsqrWaiters.push(cb); return; }
    jsqrWaiters = [cb];
    var s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js';
    function done(ok) {
      var w = jsqrWaiters; jsqrWaiters = null;
      if (w) w.forEach(function (f) { f(ok); });
    }
    s.onload = function () { done(!!window.jsQR); };
    s.onerror = function () { done(false); };
    document.head.appendChild(s);
  }

  function stopScan() {
    clearInterval(scanTimer); scanTimer = null;
    scanDetector = null;
    if (scanStream) {
      scanStream.getTracks().forEach(function (t) { t.stop(); });
      scanStream = null;
    }
    $('qrVideo').srcObject = null;
    $('qrModal').hidden = true;
  }

  function onScanValue(value) {
    var code = L.extractCodeFromText(value);
    if (!code) return;
    stopScan();
    $('codeInput').value = code;
    connect();
  }

  function scanTick() {
    var video = $('qrVideo');
    if (!video.videoWidth) return;
    if (scanDetector) {
      scanDetector.detect(video).then(function (codes) {
        if (codes && codes.length && codes[0].rawValue) onScanValue(codes[0].rawValue);
      }).catch(function () {});
      return;
    }
    if (!window.jsQR) return;
    var canvas = $('qrCanvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    var ctx = canvas.getContext('2d');
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    var img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    var res = window.jsQR(img.data, img.width, img.height);
    if (res && res.data) onScanValue(res.data);
  }

  function openScan() {
    $('qrModal').hidden = false;
    $('qrScanStatus').textContent = '';
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      $('qrScanStatus').textContent = 'このブラウザではカメラを使えません';
      return;
    }
    navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false })
      .then(function (stream) {
        scanStream = stream;
        var video = $('qrVideo');
        video.srcObject = stream;
        function start() {
          if ('BarcodeDetector' in window) {
            try { scanDetector = new window.BarcodeDetector({ formats: ['qr_code'] }); }
            catch (e) { scanDetector = null; }
          }
          if (!scanDetector) {
            loadJsQR(function (ok) {
              if (!ok) $('qrScanStatus').textContent = 'スキャナの読み込みに失敗しました';
            });
          }
          clearInterval(scanTimer);
          scanTimer = setInterval(scanTick, 250);
        }
        if (video.readyState >= 2) start();
        else video.addEventListener('loadeddata', function h() {
          video.removeEventListener('loadeddata', h);
          start();
        });
      })
      .catch(function () {
        $('qrScanStatus').textContent = 'カメラの使用が許可されませんでした';
      });
  }

  $('qrScanBtn').addEventListener('click', openScan);
  $('qrCancelBtn').addEventListener('click', stopScan);

  /* Opened from a QR code / shared link: connect right away. */
  if (urlCode) connect();
})();
