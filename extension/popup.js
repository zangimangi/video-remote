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

/* Which attempt won (v0.5.5: YouTube is the 'f' key -- trusted CDP
   input via chrome.debugger first, synthetic key events as the
   fallback; generic sites use their own button / the video). */
var FS_VIA = {
  'debugger-key-f': 'キー操作（f）で成功',
  'debugger-key-f-exit': 'キー操作（f）で全画面を終了',
  'key-f': 'キー操作（f）で成功',
  'key-f-exit': 'キー操作（f）で全画面を終了',
  'site-button': 'ページの全画面ボタンで成功',
  'video': '動画の全画面で成功',
  'exit-button': '全画面を終了',
  'exit': '全画面を終了'
};
var FS_REASONS = {
  'fullscreen-denied': '全画面が許可されませんでした',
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
    /* Last fullscreen attempt (diagnostics): which attempt
       succeeded / why it failed, recorded by the background
       (v0.5.5: site-native fullscreen only). */
    var fsEl = document.getElementById('fsresult');
    if (fsEl) {
      var fs = r['vr-last-fullscreen'];
      if (!fs) fsEl.textContent = '';
      else if (fs.ok) fsEl.textContent = '全画面: ' + (FS_VIA[fs.via] || 'サイト側の全画面で成功');
      else fsEl.textContent = '全画面: 失敗（' + (FS_REASONS[fs.reason] || fs.reason || '不明な理由') + '）';
    }
  });
}
render();
setInterval(render, 1500);
chrome.storage.onChanged.addListener(render);
