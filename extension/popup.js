'use strict';
chrome.runtime.sendMessage({ kind: 'vr-popup-init' }, function () { void chrome.runtime.lastError; });
var L = window.VRLogic;
var qrDrawnFor = '';

function drawQr(code) {
  if (!code || code === '------' || qrDrawnFor === code) return;
  var canvas = document.getElementById('qr');
  if (!canvas || typeof qrcode === 'undefined') return;
  try {
    var qr = qrcode(0, 'M');
    qr.addData(L.connectUrlForCode(code));
    qr.make();
    var count = qr.getModuleCount();
    var size = canvas.width;
    var cell = size / count;
    var ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = '#000000';
    for (var r = 0; r < count; r++) {
      for (var c = 0; c < count; c++) {
        if (qr.isDark(r, c)) ctx.fillRect(Math.floor(c * cell), Math.floor(r * cell), Math.ceil(cell), Math.ceil(cell));
      }
    }
    qrDrawnFor = code;
  } catch (e) { /* QR is a convenience; the code text stays usable */ }
}

var FS_REASONS = {
  'fullscreen-failed': '切替に失敗',
  'fullscreen-app-failed': 'アプリウィンドウで失敗',
  'send-failed': '送信に失敗',
  'no-target': '対象タブがありません'
};

function render() {
  chrome.storage.local.get(['vr-code', 'vr-peer-status', 'vr-remote-connected', 'vr-target', 'vr-last-fullscreen'], function (r) {
    var code = r['vr-code'] || '------';
    document.getElementById('code').textContent = code;
    drawQr(code);
    var st = r['vr-peer-status'] || 'connecting';
    var dot = document.getElementById('dot');
    var label = document.getElementById('status');
    if (r['vr-remote-connected']) { dot.className = 'dot on'; label.textContent = '接続中'; }
    else if (st === 'waiting') { dot.className = 'dot wait'; label.textContent = '待機中'; }
    else if (st.indexOf('error') === 0) { dot.className = 'dot'; label.textContent = 'エラー (' + st.slice(6) + ')'; }
    else { dot.className = 'dot'; label.textContent = '起動中'; }
    document.getElementById('remote').textContent = r['vr-remote-connected'] ? 'リモコン接続済み' : '';
    var t = r['vr-target'];
    document.getElementById('target').textContent = t ? ('対象: ' + (t.title || t.url || '')) : '対象タブ: 未検出（動画ページを開いてください）';
    /* Last fullscreen attempt (v0.5.2 diagnostics): which path
       succeeded / why it failed, recorded by the background. */
    var fsEl = document.getElementById('fsresult');
    if (fsEl) {
      var fs = r['vr-last-fullscreen'];
      if (!fs) fsEl.textContent = '';
      else if (fs.ok) fsEl.textContent = '全画面: ' + (fs.via === 'window' ? 'ウィンドウ全画面で成功' : '動画の全画面で成功');
      else fsEl.textContent = '全画面: 失敗（' + (FS_REASONS[fs.reason] || fs.reason || '不明な理由') + (fs.windowError ? ': ' + fs.windowError : '') + '）';
    }
  });
}
render();
setInterval(render, 1500);
chrome.storage.onChanged.addListener(render);
