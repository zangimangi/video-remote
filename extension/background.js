/* Video Remote - background service worker: code, offscreen host mgmt, relay */
'use strict';
importScripts('lib/logic.js');
var L = self.VRLogic;
var targetTabId = null;
var creatingOffscreen = null;

function ensureCode() {
  return chrome.storage.local.get(['vr-code']).then(function (r) {
    if (r['vr-code']) return r['vr-code'];
    var code = L.generateCode();
    return chrome.storage.local.set({ 'vr-code': code }).then(function () { return code; });
  });
}

function ensureOffscreen() {
  if (creatingOffscreen) return creatingOffscreen;
  creatingOffscreen = chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] })
    .then(function (ctx) {
      if (ctx.length) return;
      return chrome.offscreen.createDocument({
        url: 'offscreen.html', reasons: ['WEB_RTC'], justification: 'PeerJS host for Video Remote'
      });
    })
    .catch(function (e) { console.warn('offscreen:', e && e.message); })
    .finally(function () { creatingOffscreen = null; });
  return creatingOffscreen;
}

function start() {
  ensureCode().then(function (code) {
    return ensureOffscreen().then(function () {
      chrome.runtime.sendMessage({ kind: 'vr-peer-init', peerId: L.peerIdForCode(code) }, function () { void chrome.runtime.lastError; });
    });
  });
}

chrome.runtime.onInstalled.addListener(start);
chrome.runtime.onStartup.addListener(start);

chrome.runtime.onMessage.addListener(function (msg, sender) {
  if (!msg) return;
  if (msg.kind === 'vr-state' && sender.tab) {
    targetTabId = sender.tab.id;
    chrome.storage.local.set({ 'vr-target': { tabId: targetTabId, title: msg.payload.state.title || '', url: msg.payload.state.url || '' } });
    chrome.runtime.sendMessage({ kind: 'vr-to-peer', payload: msg.payload }, function () { void chrome.runtime.lastError; });
  }
  if (msg.kind === 'vr-from-peer' && msg.payload && msg.payload.type === 'command') {
    if (targetTabId != null) {
      chrome.tabs.sendMessage(targetTabId, { kind: 'vr-command', command: msg.payload.command, time: msg.payload.time, delta: msg.payload.delta, volume: msg.payload.volume, rate: msg.payload.rate, url: msg.payload.url, id: msg.payload.id }, function () { void chrome.runtime.lastError; });
    }
  }
  if (msg.kind === 'vr-status') {
    chrome.storage.local.set({ 'vr-peer-status': msg.peerStatus, 'vr-remote-connected': !!msg.remoteConnected });
  }
  if (msg.kind === 'vr-popup-init') start();
});
