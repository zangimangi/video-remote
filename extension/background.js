/* Video Remote - background service worker: code, offscreen host mgmt, relay,
   target-tab selection and command ACK/NAK forwarding */
'use strict';
importScripts('lib/logic.js');
var L = self.VRLogic;
var target = null; // {tabId, hasVideo, playing, title, url, updatedAt} | null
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

function persistTarget() {
  if (!target) return chrome.storage.local.remove('vr-target');
  return chrome.storage.local.set({
    'vr-target': {
      tabId: target.tabId, title: target.title || '', url: target.url || '',
      playing: !!target.playing, hasVideo: true
    }
  });
}

/* Resolve the target tab: memory first, then the storage copy (SW restart),
   verifying the tab still exists. Returns a tabId or null. */
function resolveTargetTabId() {
  if (target && target.tabId != null) {
    return chrome.tabs.get(target.tabId).then(function () { return target.tabId; })
      .catch(function () { target = null; return persistTarget().then(function () { return null; }); });
  }
  return chrome.storage.local.get(['vr-target']).then(function (r) {
    var t = r['vr-target'];
    if (!t || t.tabId == null) return null;
    return chrome.tabs.get(t.tabId).then(function () {
      target = {
        tabId: t.tabId, hasVideo: true, playing: !!t.playing,
        title: t.title || '', url: t.url || '', updatedAt: Date.now()
      };
      return t.tabId;
    }).catch(function () {
      return chrome.storage.local.remove('vr-target').then(function () { return null; });
    });
  });
}

function sendAck(ack) {
  chrome.runtime.sendMessage({ kind: 'vr-to-peer', payload: ack }, function () { void chrome.runtime.lastError; });
}

function forwardCommand(payload) {
  var cmdMsg = {
    kind: 'vr-command', command: payload.command, time: payload.time, delta: payload.delta,
    volume: payload.volume, rate: payload.rate, url: payload.url, id: payload.id
  };
  function nak(reason) {
    sendAck({ type: 'ack', ok: false, command: payload.command, reason: reason });
  }
  resolveTargetTabId().then(function (tabId) {
    if (tabId == null) { nak('no-target'); return; }
    chrome.tabs.sendMessage(tabId, cmdMsg).then(function (res) {
      if (res && typeof res.ok === 'boolean') {
        sendAck({ type: 'ack', ok: res.ok, command: payload.command, reason: res.reason || '' });
      } else {
        sendAck({ type: 'ack', ok: true, command: payload.command, reason: '' });
      }
    }).catch(function () {
      /* Tabs open before the extension loaded have no content script:
         inject it and retry once before reporting failure. */
      chrome.scripting.executeScript({
        target: { tabId: tabId }, files: ['lib/logic.js', 'content.js']
      }).then(function () {
        return chrome.tabs.sendMessage(tabId, cmdMsg);
      }).then(function (res) {
        if (res && typeof res.ok === 'boolean') {
          sendAck({ type: 'ack', ok: res.ok, command: payload.command, reason: res.reason || '' });
        } else {
          sendAck({ type: 'ack', ok: true, command: payload.command, reason: '' });
        }
      }).catch(function () { nak('send-failed'); });
    });
  });
}

chrome.runtime.onInstalled.addListener(start);
chrome.runtime.onStartup.addListener(start);

chrome.tabs.onRemoved.addListener(function (tabId) {
  var cleared = L.clearTargetOnRemoved(target, tabId);
  if (cleared !== target) { target = cleared; persistTarget(); }
});

chrome.runtime.onMessage.addListener(function (msg, sender) {
  if (!msg) return;
  if (msg.kind === 'vr-state' && sender.tab) {
    var prevTabId = target ? target.tabId : null;
    var prevInfo = target ? (target.title + '|' + target.url + '|' + target.playing) : '';
    target = L.selectTarget(target, { tabId: sender.tab.id, state: msg.payload.state }, Date.now());
    if (target && (target.tabId !== prevTabId ||
        (target.title + '|' + target.url + '|' + target.playing) !== prevInfo)) {
      persistTarget();
    }
    if (L.shouldRelayState(target, sender.tab.id)) {
      chrome.runtime.sendMessage({ kind: 'vr-to-peer', payload: msg.payload }, function () { void chrome.runtime.lastError; });
    }
  }
  if (msg.kind === 'vr-from-peer' && msg.payload && msg.payload.type === 'command') {
    forwardCommand(msg.payload);
  }
  if (msg.kind === 'vr-status') {
    chrome.storage.local.set({ 'vr-peer-status': msg.peerStatus, 'vr-remote-connected': !!msg.remoteConnected });
  }
  if (msg.kind === 'vr-popup-init') start();
});
