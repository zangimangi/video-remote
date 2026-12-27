/* Video Remote - background service worker: code, offscreen host mgmt, relay,
   target-tab selection and command ACK/NAK forwarding */
'use strict';
importScripts('lib/logic.js');
var L = self.VRLogic;
var target = null; // {tabId, hasVideo, playing, title, url, updatedAt} | null
var creatingOffscreen = null;

/* Channel selection (v0.3.0): when set, only tabs of that service are
   targeted / relayed. Persisted in storage as 'vr-channel'. */
var channelId = null;
var channelLoaded = null;
function loadChannel() {
  if (!channelLoaded) {
    channelLoaded = chrome.storage.local.get(['vr-channel']).then(function (r) {
      var svc = r['vr-channel'] ? L.serviceById(r['vr-channel']) : null;
      channelId = svc ? svc.id : null;
      return channelId;
    });
  }
  return channelLoaded;
}

/* Tab window types are informational only: app-window tabs
   (windowType 'app', from "install as app") are treated exactly like
   normal tabs everywhere in target selection and delivery. */
var windowTypeCache = {};
function windowTypeFor(tab) {
  if (!tab || tab.windowId == null) return Promise.resolve('normal');
  if (windowTypeCache[tab.windowId]) return Promise.resolve(windowTypeCache[tab.windowId]);
  return chrome.windows.get(tab.windowId).then(function (w) {
    windowTypeCache[tab.windowId] = w.type || 'normal';
    return windowTypeCache[tab.windowId];
  }).catch(function () { return 'normal'; });
}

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
  loadChannel();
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
    if (channelId && !L.targetMatchesChannel(target, channelId)) {
      target = null;
      return persistTarget().then(function () { return resolveTargetTabId(); });
    }
    return chrome.tabs.get(target.tabId).then(function () { return target.tabId; })
      .catch(function () { target = null; return persistTarget().then(function () { return null; }); });
  }
  return chrome.storage.local.get(['vr-target']).then(function (r) {
    var t = r['vr-target'];
    if (!t || t.tabId == null) return null;
    if (channelId && !L.targetMatchesChannel(t, channelId)) return null;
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

function handleSetChannel(payload) {
  var svc = payload.service ? L.serviceById(payload.service) : null;
  channelId = svc ? svc.id : null;
  channelLoaded = Promise.resolve(channelId);
  var p = channelId
    ? chrome.storage.local.set({ 'vr-channel': channelId })
    : chrome.storage.local.remove('vr-channel');
  p.then(function () {
    if (target && !L.targetMatchesChannel(target, channelId)) {
      target = null;
      persistTarget();
    }
    sendAck({ type: 'ack', ok: true, command: 'setChannel', reason: '' });
  });
}

/* Last-resort delivery for videos playing in an app window whose page
   never reported state (content script missing there): take the most
   recently used app-window tab and deliver with the inject-retry path. */
function findAppWindowTab() {
  return chrome.tabs.query({ windowType: 'app' }).then(function (tabs) {
    var cands = (tabs || []).filter(function (t) { return t.url && /^https?:/.test(t.url); });
    if (channelId) {
      var svc = L.serviceById(channelId);
      cands = cands.filter(function (t) { return L.urlMatchesService(t.url, svc); });
    }
    cands.sort(function (a, b) { return (b.lastAccessed || 0) - (a.lastAccessed || 0); });
    return cands.length ? cands[0] : null;
  }).catch(function () { return null; });
}

function forwardCommand(payload) {
  var cmdMsg = {
    kind: 'vr-command', command: payload.command, time: payload.time, delta: payload.delta,
    volume: payload.volume, rate: payload.rate, url: payload.url, id: payload.id,
    dir: payload.dir
  };
  function nak(reason) {
    sendAck({ type: 'ack', ok: false, command: payload.command, reason: reason });
  }
  function deliver(tabId) {
    chrome.tabs.sendMessage(tabId, cmdMsg).then(function (res) {
      if (res && typeof res.ok === 'boolean') {
        sendAck({ type: 'ack', ok: res.ok, command: payload.command, reason: res.reason || '' });
      } else {
        sendAck({ type: 'ack', ok: true, command: payload.command, reason: '' });
      }
    }).catch(function () {
      /* Tabs open before the extension loaded have no content script:
         inject it and retry once before reporting failure. This also
         covers app-window tabs, which are ordinary tabs for scripting. */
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
  }
  loadChannel().then(function () {
    resolveTargetTabId().then(function (tabId) {
      if (tabId != null) { deliver(tabId); return; }
      findAppWindowTab().then(function (tab) {
        if (!tab) { nak(channelId ? 'no-channel-tab' : 'no-target'); return; }
        target = {
          tabId: tab.id, hasVideo: true, playing: false,
          title: tab.title || '', url: tab.url || '', updatedAt: Date.now(), windowType: 'app'
        };
        persistTarget();
        deliver(tab.id);
      });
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
    loadChannel();
    var tab = sender.tab;
    windowTypeFor(tab).then(function (wt) {
      var prevTabId = target ? target.tabId : null;
      var prevInfo = target ? (target.title + '|' + target.url + '|' + target.playing) : '';
      target = L.selectTarget(target, { tabId: tab.id, state: msg.payload.state, windowType: wt }, Date.now(), channelId);
      if ((target && (target.tabId !== prevTabId ||
          (target.title + '|' + target.url + '|' + target.playing) !== prevInfo)) ||
          (!target && prevTabId != null)) {
        persistTarget();
      }
      if (L.shouldRelayState(target, tab.id)) {
        chrome.runtime.sendMessage({ kind: 'vr-to-peer', payload: msg.payload }, function () { void chrome.runtime.lastError; });
      }
    });
  }
  if (msg.kind === 'vr-from-peer' && msg.payload && msg.payload.type === 'command') {
    if (msg.payload.command === 'setChannel') handleSetChannel(msg.payload);
    else forwardCommand(msg.payload);
  }
  if (msg.kind === 'vr-status') {
    chrome.storage.local.set({ 'vr-peer-status': msg.peerStatus, 'vr-remote-connected': !!msg.remoteConnected });
  }
  if (msg.kind === 'vr-popup-init') start();
});
