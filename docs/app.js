/* Video Remote - remote client v0.1.0 */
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
  try {
    var saved = JSON.parse(localStorage.getItem(STORE_KEY) || '{}');
    if (saved.code) $('codeInput').value = saved.code;
  } catch (e) {}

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
    localStorage.setItem(STORE_KEY, JSON.stringify({ code: code }));
    disconnect(true);
    setConnectStatus('接続中…', 'wait');
    peer = new Peer();
    peer.on('open', function () {
      conn = peer.connect(L.peerIdForCode(code), { reliable: true });
      conn.on('open', function () {
        setConnectStatus('接続済み', 'on');
        showRemote(true);
      });
      conn.on('data', function (data) { if (data && data.type === 'state') render(data); });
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

  function send(obj) { if (conn && conn.open) conn.send(Object.assign({ type: 'command' }, obj)); }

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
  $('toggleBtn').addEventListener('click', function () { send({ command: 'toggle' }); });
  $('backBtn').addEventListener('click', function () { send({ command: 'seekBy', delta: -10 }); });
  $('fwdBtn').addEventListener('click', function () { send({ command: 'seekBy', delta: 10 }); });
  $('nextBtn').addEventListener('click', function () { send({ command: 'next' }); });
  $('muteBtn').addEventListener('click', function () { send({ command: 'toggleMute' }); });
  $('fsBtn').addEventListener('click', function () { send({ command: 'toggleFullscreen' }); });

  function stepVolume(dir) {
    var cur = state ? (state.volume || 0) : parseInt($('volSlider').value, 10) / 100;
    send({ command: 'setVolume', volume: Math.round(L.clampVolume(cur + dir * 0.1) * 100) / 100 });
  }
  $('volUpBtn').addEventListener('click', function () { stepVolume(1); });
  $('volDownBtn').addEventListener('click', function () { stepVolume(-1); });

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

  /* ---------- tabs ---------- */
  function switchTab(name) {
    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (t) {
      t.classList.toggle('active', t.dataset.tab === name);
    });
    $('pageRemote').hidden = name !== 'Remote';
    $('pageCandidates').hidden = name !== 'Candidates';
    $('pageUrl').hidden = name !== 'Url';
  }
  Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (t) {
    t.addEventListener('click', function () { switchTab(t.dataset.tab); });
  });
})();
