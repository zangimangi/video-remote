/* Video Remote - remote client v0.3.0 */
(function () {
  'use strict';
  var L = window.VRLogic;
  var STORE_KEY = 'video-remote-v1';
  var $ = function (id) { return document.getElementById(id); };

  var peer = null, conn = null, state = null, seeking = false, reconnectTimer = null;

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
  var channelId = null;
  try {
    var saved = JSON.parse(localStorage.getItem(STORE_KEY) || '{}');
    if (saved.code) $('codeInput').value = saved.code;
    if (saved.channel && L.serviceById(saved.channel)) channelId = saved.channel;
  } catch (e) {}

  function savePrefs() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({
        code: L.normalizeCode($('codeInput').value), channel: channelId
      }));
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
    localStorage.setItem(STORE_KEY, JSON.stringify({ code: code, channel: channelId }));
    disconnect(true);
    setConnectStatus('接続中…', 'wait');
    peer = new Peer();
    peer.on('open', function () {
      conn = peer.connect(L.peerIdForCode(code), { reliable: true });
      conn.on('open', function () {
        setConnectStatus('接続済み', 'on');
        showRemote(true);
        /* Restore the saved channel on (re)connect. */
        if (channelId) conn.send({ type: 'command', command: 'setChannel', service: channelId });
      });
      conn.on('data', function (data) {
        if (!data) return;
        if (data.type === 'state') render(data);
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
    if (show) { $('connText').textContent = '接続中'; $('ledRemote').className = 'led on'; }
  }

  $('connectBtn').addEventListener('click', connect);
  $('disconnectBtn').addEventListener('click', function () { disconnect(false); });

  /* ---------- command ACK/NAK feedback ---------- */
  var ackTimer = null;
  var ACK_REASONS = {
    'no-video': '動画がありません', 'no-target': '対象タブがありません',
    'send-failed': '送信に失敗しました', 'unknown-command': '不明なコマンドです',
    'no-candidate': '候補がありません', 'no-next': '次の動画がありません',
    'bad-url': 'URLが不正です', 'bad-arg': '引数が不正です'
  };

  function showCmdStatus(text) {
    var el = $('cmdStatus');
    if (!el) return;
    if (text) { el.textContent = text; el.hidden = false; }
    else el.hidden = true;
  }

  function handleAck(ack) {
    clearTimeout(ackTimer); ackTimer = null;
    if (ack.ok) { showCmdStatus(''); return; }
    if (ack.reason === 'no-channel-tab') {
      var svc = channelId ? L.serviceById(channelId) : null;
      showCmdStatus((svc ? svc.name : '選択中サービス') + 'のタブが開かれていません');
      return;
    }
    if (ack.reason === 'no-skip-button') { showCmdStatus('スキップできる広告ではありません'); return; }
    showCmdStatus('Mac側で実行できませんでした' + (ACK_REASONS[ack.reason] ? '（' + ACK_REASONS[ack.reason] + '）' : ''));
  }

  function send(obj) {
    if (!(conn && conn.open)) return;
    conn.send(Object.assign({ type: 'command' }, obj));
    clearTimeout(ackTimer);
    ackTimer = setTimeout(function () { showCmdStatus('Mac側に届きませんでした'); }, 2000);
  }

  /* ---------- render state ---------- */
  function render(data) {
    state = data.state;
    var s = state;
    $('nowTitle').textContent = s.title || '—';
    $('lcdSite').textContent = s.site === 'youtube' ? 'YouTube' : 'Web';
    $('lcdState').textContent = !s.hasVideo ? '動画なし' : (s.playing ? '再生中 ' + (s.playbackRate || 1) + 'x' : '一時停止');
    $('iconPlay').hidden = !!s.playing;
    $('iconPause').hidden = !s.playing;
    if (!seeking) {
      $('seekBar').max = Math.floor(s.duration || 0);
      $('seekBar').value = Math.floor(s.currentTime || 0);
    }
    $('curTime').textContent = L.formatTime(s.currentTime);
    $('durTime').textContent = L.formatTime(s.duration);
    if (document.activeElement !== $('volSlider')) {
      $('volSlider').value = Math.round((s.muted ? 0 : (s.volume || 0)) * 100);
      $('volVal').textContent = Math.round((s.volume || 0) * 100);
    }
    $('muteLabel').textContent = s.muted ? '消音中' : '消音';
    $('muteX').hidden = !s.muted;
    if (typeof s.navActive === 'boolean') setNavModeUI(s.navActive);
    if (s.navActive) $('lcdState').textContent = '選択中: ' + (s.navTitle || '');
    $('skipAdBtn').hidden = !s.adSkippable;
    Array.prototype.forEach.call($('speedBtns').children, function (b) {
      b.classList.toggle('active', Math.abs(parseFloat(b.dataset.rate) - (s.playbackRate || 1)) < 0.01);
    });
    renderCandidates(data.candidates || []);
  }

  function renderCandidates(list) {
    var ul = $('candidateList');
    ul.textContent = '';
    $('candidateEmpty').hidden = list.length > 0;
    list.forEach(function (c) {
      var li = document.createElement('li');
      var img = document.createElement('img'); img.src = c.thumb || ''; img.alt = '';
      var wrap = document.createElement('div');
      var t = document.createElement('div'); t.className = 'c-title'; t.textContent = c.title;
      var d = document.createElement('div'); d.className = 'c-dur';
      d.textContent = (c.kind === 'short' ? 'Shorts ' : '') + (c.durationText || '');
      wrap.appendChild(t); wrap.appendChild(d);
      li.appendChild(img); li.appendChild(wrap);
      li.addEventListener('click', function () { send({ command: 'selectCandidate', id: c.id }); switchTab('Remote'); });
      ul.appendChild(li);
    });
  }

  /* ---------- controls ---------- */
  /* Selection mode (v0.3.0): while ON, the cross keys move the highlight
     on the Mac page instead of volume / seek. The Mac state (navActive)
     is the source of truth; setNavModeUI also runs from render(). */
  var navMode = false;
  var crossLabels = {
    volUpBtn: ['音量＋', '上へ'], volDownBtn: ['音量−', '下へ'],
    backBtn: ['-10秒', '左へ'], fwdBtn: ['+10秒', '右へ']
  };
  function setNavModeUI(on) {
    navMode = !!on;
    $('navModeBtn').classList.toggle('active', navMode);
    $('navModeBtn').setAttribute('aria-pressed', navMode ? 'true' : 'false');
    $('navModeLabel').textContent = navMode ? '選択中…' : '選択モード';
    document.querySelector('.cross').classList.toggle('nav-mode', navMode);
    Object.keys(crossLabels).forEach(function (id) {
      var span = document.querySelector('#' + id + ' span');
      if (span) span.textContent = crossLabels[id][navMode ? 1 : 0];
    });
  }

  $('navModeBtn').addEventListener('click', function () {
    if (navMode) { send({ command: 'navEnd' }); setNavModeUI(false); }
    else { send({ command: 'navStart' }); setNavModeUI(true); }
  });
  $('goBackBtn').addEventListener('click', function () { send({ command: 'goBack' }); });
  $('skipAdBtn').addEventListener('click', function () { send({ command: 'skipAd' }); });

  $('toggleBtn').addEventListener('click', function () {
    if (navMode) send({ command: 'navSelect' });
    else send({ command: 'toggle' });
  });
  $('backBtn').addEventListener('click', function () {
    if (navMode) send({ command: 'navMove', dir: 'left' });
    else send({ command: 'seekBy', delta: -10 });
  });
  $('fwdBtn').addEventListener('click', function () {
    if (navMode) send({ command: 'navMove', dir: 'right' });
    else send({ command: 'seekBy', delta: 10 });
  });
  $('nextBtn').addEventListener('click', function () { send({ command: 'next' }); });
  $('muteBtn').addEventListener('click', function () { send({ command: 'toggleMute' }); });
  $('fsBtn').addEventListener('click', function () { send({ command: 'toggleFullscreen' }); });

  function stepVolume(dir) {
    var cur = state ? (state.volume || 0) : parseInt($('volSlider').value, 10) / 100;
    send({ command: 'setVolume', volume: Math.round(L.clampVolume(cur + dir * 0.1) * 100) / 100 });
  }
  $('volUpBtn').addEventListener('click', function () {
    if (navMode) send({ command: 'navMove', dir: 'up' });
    else stepVolume(1);
  });
  $('volDownBtn').addEventListener('click', function () {
    if (navMode) send({ command: 'navMove', dir: 'down' });
    else stepVolume(-1);
  });

  $('volSlider').addEventListener('input', function () {
    $('volVal').textContent = $('volSlider').value;
    send({ command: 'setVolume', volume: parseInt($('volSlider').value, 10) / 100 });
  });

  $('seekBar').addEventListener('pointerdown', function () { seeking = true; });
  $('seekBar').addEventListener('input', function () { $('curTime').textContent = L.formatTime(parseFloat($('seekBar').value)); });
  $('seekBar').addEventListener('change', function () {
    send({ command: 'seekTo', time: parseFloat($('seekBar').value) });
    seeking = false;
  });

  $('speedBtns').addEventListener('click', function (e) {
    var b = e.target.closest('button[data-rate]');
    if (b) send({ command: 'setRate', rate: parseFloat(b.dataset.rate) });
  });

  $('openUrlBtn').addEventListener('click', function () {
    var url = $('urlInput').value.trim();
    if (!url) return;
    if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
    if (L.isSafeOpenUrl(url)) { send({ command: 'openUrl', url: url }); switchTab('Remote'); }
  });

  /* ---------- service home buttons + channel selection (v0.3.0) ----------
     Tapping a service selects it as the channel AND opens its home on the
     Mac. Tapping the selected service again (or 指定なし) clears the
     channel; while a channel is set, only that service's tabs respond. */
  function setChannelUI() {
    Array.prototype.forEach.call(document.querySelectorAll('.svc-btn'), function (b) {
      b.classList.toggle('active', b.dataset.service === channelId);
    });
    $('noChannelBtn').classList.toggle('active', !channelId);
    var svc = channelId ? L.serviceById(channelId) : null;
    $('channelStatus').textContent = 'チャンネル: ' + (svc ? svc.name : '指定なし');
  }

  L.SERVICES.forEach(function (svc) {
    var b = document.createElement('button');
    b.className = 'svc-btn';
    b.dataset.service = svc.id;
    var img = document.createElement('img');
    img.src = L.serviceFaviconUrl(svc);
    img.alt = '';
    img.loading = 'lazy';
    img.addEventListener('error', function () { img.hidden = true; });
    var name = document.createElement('span');
    name.className = 'svc-name';
    name.textContent = svc.name;
    b.appendChild(img);
    b.appendChild(name);
    b.addEventListener('click', function () {
      if (channelId === svc.id) {
        channelId = null;
        send({ command: 'setChannel', service: null });
        setChannelUI(); savePrefs();
        return;
      }
      channelId = svc.id;
      send({ command: 'setChannel', service: svc.id });
      send({ command: 'openUrl', url: svc.url });
      setChannelUI(); savePrefs();
      switchTab('Remote');
    });
    $('serviceGrid').appendChild(b);
  });

  $('noChannelBtn').addEventListener('click', function () {
    if (!channelId) return;
    channelId = null;
    send({ command: 'setChannel', service: null });
    setChannelUI(); savePrefs();
  });
  setChannelUI();

  /* ---------- tabs ---------- */
  function switchTab(name) {
    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (t) {
      t.classList.toggle('active', t.dataset.tab === name);
    });
    $('pageRemote').hidden = name !== 'Remote';
    $('pageCandidates').hidden = name !== 'Candidates';
    $('pageUrl').hidden = name !== 'Url';
    $('pageServices').hidden = name !== 'Services';
  }
  Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (t) {
    t.addEventListener('click', function () { switchTab(t.dataset.tab); });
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
