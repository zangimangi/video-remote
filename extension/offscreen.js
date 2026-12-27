/* Video Remote - offscreen PeerJS host */
(function () {
  'use strict';
  var peer = null, conn = null, lastState = null;

  function setStatus(peerStatus, remoteConnected) {
    /* NOTE: offscreen documents do not expose the storage API; persistence is
       delegated to background.js via the vr-status message below. */
    chrome.runtime.sendMessage({ kind: 'vr-status', peerStatus: peerStatus, remoteConnected: !!remoteConnected }, function () { void chrome.runtime.lastError; });
  }

  function init(peerId) {
    if (peer && peer.id === peerId && !peer.destroyed) return;
    if (peer) peer.destroy();
    setStatus('connecting', false);
    peer = new Peer(peerId);
    peer.on('open', function () { setStatus('waiting', !!(conn && conn.open)); });
    peer.on('connection', function (c) {
      conn = c;
      c.on('open', function () {
        setStatus('waiting', true);
        if (lastState) c.send(lastState);
      });
      c.on('data', function (data) {
        chrome.runtime.sendMessage({ kind: 'vr-from-peer', payload: data }, function () { void chrome.runtime.lastError; });
      });
      c.on('close', function () { if (conn === c) conn = null; setStatus('waiting', false); });
    });
    peer.on('error', function (err) {
      setStatus('error:' + (err && err.type ? err.type : 'unknown'), !!(conn && conn.open));
      if (err && err.type === 'unavailable-id') setTimeout(function () { init(peerId); }, 5000);
    });
    peer.on('disconnected', function () { try { peer.reconnect(); } catch (e) {} });
  }

  chrome.runtime.onMessage.addListener(function (msg) {
    if (!msg) return;
    if (msg.kind === 'vr-peer-init') init(msg.peerId);
    if (msg.kind === 'vr-to-peer') {
      if (msg.payload && msg.payload.type === 'state') lastState = msg.payload;
      if (conn && conn.open) conn.send(msg.payload);
    }
  });
})();
