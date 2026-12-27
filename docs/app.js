/* Video Remote - remote client v0.5.0 */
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
    'fullscreen-denied': '全画面が許可されませんでした',
    'fullscreen-failed': '全画面の切替に失敗しました'
  };
  var pending = {}; // command -> {el, timer}
  var toastTimer = null;

  function vibrateFail() {
    try { if (navigator.vibrate) navigator.vibrate([30, 50, 30]); } catch (e) {}
  }

  function showToast(text) {
    var el = $('toast');
    el.textContent = text;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.hidden = true; }, 2600);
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

  function failCommand(command, reasonText) {
    resolvePending(command, false);
    vibrateFail();
    showToast(reasonText);
  }

  function handleAck(ack) {
    if (ack.ok) { resolvePending(ack.command, true); return; }
    if ((ack.command === 'navStart' || ack.command === 'navMove') && ack.reason === 'no-candidate') {
      setNavModeUI(false);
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

  /* ---------- channels: open tabs as horizontal chips (v0.5.0) ---------- */
  var lastChannelKey = '';
  function renderChannels(list) {
    var key = list.map(function (c) { return c.tabId + ':' + (c.active ? 1 : 0) + ':' + c.title; }).join('|');
    var ul = $('channelList');
    $('channelEmpty').hidden = list.length > 0;
    if (key === lastChannelKey) return;
    lastChannelKey = key;
    ul.textContent = '';
    list.forEach(function (ch, i) {
      var btn = document.createElement('button');
      btn.className = 'channel' + (ch.active ? ' active' : '');
      btn.setAttribute('role', 'option');
      btn.setAttribute('aria-selected', ch.active ? 'true' : 'false');
      var num = document.createElement('span');
      num.className = 'ch-num';
      num.textContent = 'CH' + (i + 1);
      btn.appendChild(num);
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
      var title = document.createElement('span');
      title.className = 'ch-title';
      title.textContent = L.cleanTitle(ch.title || '');
      btn.appendChild(title);
      if (ch.playing) {
        var pl = document.createElement('span');
        pl.className = 'ch-playing';
        pl.textContent = '▶';
        btn.appendChild(pl);
      }
      btn.addEventListener('click', function () { send({ command: 'switchTab', tabId: ch.tabId }, btn); });
      ul.appendChild(btn);
    });
    var activeEl = ul.querySelector('.channel.active');
    if (activeEl && activeEl.scrollIntoView) {
      try { activeEl.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (e) {}
    }
  }

  $('chPrevBtn').addEventListener('click', function () { send({ command: 'channelPrev' }, $('chPrevBtn')); });
  $('chNextBtn').addEventListener('click', function () { send({ command: 'channelNext' }, $('chNextBtn')); });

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
    else if (!s.hasVideo) setLcdState('動画なし');
    else if (s.adPlaying) setLcdState(s.adSkippable ? '広告再生中（スキップ可）' : '広告再生中');
    else if (s.buffering) setLcdState('バッファリング中');
    else setLcdState(s.playing ? '再生中' : '一時停止');

    /* Center icon always matches the playback state (nav mode shows
       the select check instead). Cross-faded by CSS. */
    var showPlay = !s.playing;
    $('iconPlay').classList.toggle('show', !navMode && showPlay);
    $('iconPause').classList.toggle('show', !navMode && !showPlay);
    $('iconOk').classList.toggle('show', navMode);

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
    if (typeof s.navActive === 'boolean') setNavModeUI(s.navActive);
    /* Ad skip exists only while a skippable ad is up. */
    $('skipAdBtn').hidden = !s.adSkippable;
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
     Pad: one circular unit (ring = move, center = play/pause in
     normal mode and "select" in selection mode). The -/+10s keys sit
     OUTSIDE the pad as half-moon shapes, with long-press repeat.
     Normal mode: pad up/down enters selection mode; left/right on
     the ring appear only in selection mode (seek lives on the
     half-moon keys, so no meaning is ever duplicated). */
  var navMode = false;
  function setNavModeUI(on) {
    navMode = !!on;
    $('padBox').classList.toggle('nav-mode', navMode);
    $('navModeBtn').classList.toggle('selected', navMode);
    $('navModeBtn').setAttribute('aria-pressed', navMode ? 'true' : 'false');
    $('navModeLabel').textContent = navMode ? '選択中…' : '選択モード';
    $('leftBtn').hidden = !navMode;
    $('rightBtn').hidden = !navMode;
    $('toggleBtn').setAttribute('aria-label', navMode ? '決定' : '再生／一時停止');
    if (state) {
      $('iconPlay').classList.toggle('show', navMode ? false : !state.playing);
      $('iconPause').classList.toggle('show', navMode ? false : !!state.playing);
    }
    $('iconOk').classList.toggle('show', navMode);
  }

  function enterNavMode(fromEl) {
    send({ command: 'navStart' }, fromEl);
    setNavModeUI(true);
    try { if (navigator.vibrate) navigator.vibrate(15); } catch (e) {}
  }

  $('navModeBtn').addEventListener('click', function () {
    if (navMode) { send({ command: 'navEnd' }, $('navModeBtn')); setNavModeUI(false); }
    else enterNavMode($('navModeBtn'));
  });
  $('goBackBtn').addEventListener('click', function () { send({ command: 'goBack' }, $('goBackBtn')); });
  $('skipAdBtn').addEventListener('click', function () { send({ command: 'skipAd' }, $('skipAdBtn')); });

  $('toggleBtn').addEventListener('click', function () {
    if (navMode) { send({ command: 'navSelect' }, $('toggleBtn')); return; }
    /* Flip the icon locally at once; the next state update confirms
       or corrects it. The icon must never contradict the tap. */
    if (state) {
      var nowPlaying = !state.playing;
      $('iconPlay').classList.toggle('show', !nowPlaying);
      $('iconPause').classList.toggle('show', nowPlaying);
    }
    send({ command: 'toggle' }, $('toggleBtn'));
  });

  $('upBtn').addEventListener('click', function () {
    if (navMode) send({ command: 'navMove', dir: 'up' }, $('upBtn'));
    else enterNavMode($('upBtn'));
  });
  $('downBtn').addEventListener('click', function () {
    if (navMode) send({ command: 'navMove', dir: 'down' }, $('downBtn'));
    else enterNavMode($('downBtn'));
  });
  $('leftBtn').addEventListener('click', function () { send({ command: 'navMove', dir: 'left' }, $('leftBtn')); });
  $('rightBtn').addEventListener('click', function () { send({ command: 'navMove', dir: 'right' }, $('rightBtn')); });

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
  bindRepeat($('backBtn'), function () {
    if (navMode) send({ command: 'navMove', dir: 'left' }, $('backBtn'));
    else send({ command: 'seekBy', delta: -10 }, $('backBtn'));
  });
  bindRepeat($('fwdBtn'), function () {
    if (navMode) send({ command: 'navMove', dir: 'right' }, $('fwdBtn'));
    else send({ command: 'seekBy', delta: 10 }, $('fwdBtn'));
  });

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
