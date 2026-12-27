'use strict';
chrome.runtime.sendMessage({ kind: 'vr-popup-init' }, function () { void chrome.runtime.lastError; });
function render() {
  chrome.storage.local.get(['vr-code', 'vr-peer-status', 'vr-remote-connected', 'vr-target'], function (r) {
    document.getElementById('code').textContent = r['vr-code'] || '------';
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
  });
}
render();
setInterval(render, 1500);
chrome.storage.onChanged.addListener(render);
