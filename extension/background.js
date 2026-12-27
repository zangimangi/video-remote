/* Video Remote - background service worker: code, offscreen host mgmt, relay,
   target-tab selection, channel (open tab) list + switching, ACK/NAK forwarding */
'use strict';
importScripts('lib/logic.js');
var L = self.VRLogic;
var target = null; // {tabId, hasVideo, playing, title, url, updatedAt} | null
var creatingOffscreen = null;

/* Channels (v0.4.0): a "channel" is an open tab -- a known video
   service's tab, or any tab whose page reported a <video>. The phone
   lists them (CH1, CH2, ...) and switchTab pins one as the target.
   The v0.3.0 fixed-service channel (setChannel) is gone. */
var pinnedTabId = null; // storage 'vr-pinned-tab'
var pinLoaded = null;
var tabStates = {}; // tabId -> {hasVideo, playing, title, url}

function loadPin() {
  if (!pinLoaded) {
    pinLoaded = chrome.storage.local.get(['vr-pinned-tab']).then(function (r) {
      pinnedTabId = (r['vr-pinned-tab'] != null) ? r['vr-pinned-tab'] : null;
      return pinnedTabId;
    });
  }
  return pinLoaded;
}

function persistPin() {
  if (pinnedTabId == null) return chrome.storage.local.remove('vr-pinned-tab');
  return chrome.storage.local.set({ 'vr-pinned-tab': pinnedTabId });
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
  loadPin();
  chrome.storage.local.remove('vr-channel'); // legacy v0.3.0 channel selection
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
      playing: !!target.playing, hasVideo: !!target.hasVideo
    }
  });
}

/* ---------- channel list ---------- */
function buildChannels() {
  return chrome.tabs.query({}).then(function (tabs) {
    var plain = (tabs || []).map(function (t) {
      return { id: t.id, title: t.title || '', url: t.url || '', favIconUrl: t.favIconUrl || '' };
    });
    return L.buildChannelList(plain, tabStates, target ? target.tabId : null);
  }).catch(function () { return []; });
}

var tabsTimer = null;
function broadcastTabs() {
  if (tabsTimer) return;
  tabsTimer = setTimeout(function () {
    tabsTimer = null;
    buildChannels().then(function (list) {
      chrome.runtime.sendMessage({ kind: 'vr-to-peer', payload: { type: 'tabs', tabs: list } }, function () { void chrome.runtime.lastError; });
    });
  }, 250);
}

function relayState(payload) {
  buildChannels().then(function (list) {
    /* fullscreen (v0.5.4): the page's own element fullscreen state
       (document.fullscreenElement, reported by content) is the only
       source. Window state is never merged in -- the remote's
       fullscreen is the site's fullscreen, not a window state. */
    var out = { type: 'state', state: payload.state, tabs: list };
    chrome.runtime.sendMessage({ kind: 'vr-to-peer', payload: out }, function () { void chrome.runtime.lastError; });
  });
}

/* Resolve the target tab: a pinned tab (chosen via switchTab) wins;
   otherwise memory first, then the storage copy (SW restart),
   verifying the tab still exists. Returns a tabId or null. */
function resolveTargetTabId() {
  if (pinnedTabId != null) {
    return chrome.tabs.get(pinnedTabId).then(function () { return pinnedTabId; })
      .catch(function () {
        pinnedTabId = null;
        return persistPin().then(function () { return resolveTargetTabId(); });
      });
  }
  if (target && target.tabId != null) {
    return chrome.tabs.get(target.tabId).then(function () { return target.tabId; })
      .catch(function () { target = null; return persistTarget().then(function () { return null; }); });
  }
  return chrome.storage.local.get(['vr-target']).then(function (r) {
    var t = r['vr-target'];
    if (!t || t.tabId == null) return null;
    return chrome.tabs.get(t.tabId).then(function () {
      target = {
        tabId: t.tabId, hasVideo: !!t.hasVideo, playing: !!t.playing,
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

/* switchTab / CH+- : bring the tab to the front and pin it as the
   operation target until another channel is chosen or it closes. */
function switchToTab(tabId, ackCommand) {
  function nak(reason) {
    sendAck({ type: 'ack', ok: false, command: ackCommand, reason: reason });
  }
  if (tabId == null) { nak('no-tab'); return; }
  /* Leaving a channel drops its candidate highlight (v0.5.1):
     best-effort navEnd to the tab being left. The content side also
     clears it on visibilitychange, so this is belt and braces. */
  var prevTabId = (pinnedTabId != null) ? pinnedTabId : (target ? target.tabId : null);
  if (prevTabId != null && prevTabId !== tabId) {
    deliverCommand(prevTabId, { kind: 'vr-command', command: 'navEnd' }).then(function () {}, function () {});
  }
  chrome.tabs.get(tabId).then(function (tab) {
    return windowTypeFor(tab).then(function (wt) {
      pinnedTabId = tabId;
      persistPin();
      var st = tabStates[tabId] || {};
      target = {
        tabId: tabId, hasVideo: !!st.hasVideo, playing: !!st.playing,
        title: tab.title || st.title || '', url: tab.url || st.url || '',
        updatedAt: Date.now(), windowType: wt, pinned: true
      };
      persistTarget();
      if (tab.windowId != null) {
        chrome.windows.update(tab.windowId, { focused: true }).catch(function () {});
      }
      chrome.tabs.update(tabId, { active: true }).catch(function () {});
      sendAck({ type: 'ack', ok: true, command: ackCommand, reason: '' });
      broadcastTabs();
    });
  }).catch(function () { nak('no-tab'); });
}

function channelStep(dir, ackCommand) {
  buildChannels().then(function (list) {
    var idx = L.nextChannelIndex(list, target ? target.tabId : null, dir);
    if (idx < 0) {
      sendAck({ type: 'ack', ok: false, command: ackCommand, reason: 'no-tab' });
      return;
    }
    switchToTab(list[idx].tabId, ackCommand);
  });
}

/* Last-resort delivery for videos playing in an app window whose page
   never reported state (content script missing there): take the most
   recently used app-window tab and deliver with the inject-retry path. */
function findAppWindowTab() {
  return chrome.tabs.query({ windowType: 'app' }).then(function (tabs) {
    var cands = (tabs || []).filter(function (t) { return t.url && /^https?:/.test(t.url); });
    cands.sort(function (a, b) { return (b.lastAccessed || 0) - (a.lastAccessed || 0); });
    return cands.length ? cands[0] : null;
  }).catch(function () { return null; });
}

function cmdMessage(payload) {
  return {
    kind: 'vr-command', command: payload.command, time: payload.time, delta: payload.delta,
    volume: payload.volume, rate: payload.rate, dir: payload.dir
  };
}

/* Deliver a command to a tab. Resolves with the content script's
   result object, {ok:true,...} when the tab answered without one, or
   null when delivery failed even after the inject-retry. */
function deliverCommand(tabId, cmdMsg) {
  function norm(res) {
    if (res && typeof res.ok === 'boolean') return res;
    return { ok: true, command: cmdMsg.command, reason: '' };
  }
  return chrome.tabs.sendMessage(tabId, cmdMsg).then(norm).catch(function () {
    /* Tabs open before the extension loaded have no content script:
       inject it and retry once before reporting failure. This also
       covers app-window tabs, which are ordinary tabs for scripting. */
    return chrome.scripting.executeScript({
      target: { tabId: tabId }, files: ['lib/logic.js', 'content.js']
    }).then(function () {
      return chrome.tabs.sendMessage(tabId, cmdMsg);
    }).then(norm).catch(function () { return null; });
  });
}

/* Resolve which tab a command goes to: the resolved target, else the
   last-resort app-window tab. Resolves with a tabId or null. */
function resolveDeliveryTabId() {
  return loadPin().then(function () {
    return resolveTargetTabId().then(function (tabId) {
      if (tabId != null) return tabId;
      return findAppWindowTab().then(function (tab) {
        if (!tab) return null;
        target = {
          tabId: tab.id, hasVideo: true, playing: false,
          title: tab.title || '', url: tab.url || '', updatedAt: Date.now(), windowType: 'app'
        };
        persistTarget();
        return tab.id;
      });
    });
  });
}

function forwardCommand(payload) {
  var cmdMsg = cmdMessage(payload);
  function nak(reason) {
    sendAck({ type: 'ack', ok: false, command: payload.command, reason: reason });
  }
  resolveDeliveryTabId().then(function (tabId) {
    if (tabId == null) { nak('no-target'); return; }
    deliverCommand(tabId, cmdMsg).then(function (res) {
      if (!res) { nak('send-failed'); return; }
      sendAck({ type: 'ack', ok: res.ok, command: payload.command, reason: res.reason || '' });
    });
  });
}

/* Fullscreen (v0.5.4): site-native only. The command drives the
   PAGE's own fullscreen (see content.js). The v0.5.2 window toggle
   via chrome.windows.update is abolished: the user decided
   fullscreen means the site's fullscreen display. There is no
   window fallback; when every page-side attempt fails the phone
   gets a NAK 'fullscreen-denied' with guidance.
   YouTube (v0.5.5): the toggle is the 'f' key. A synthetic key
   event from a content script is untrusted and carries no user
   activation, which matches the real-machine symptom (fullscreen
   denied unless the page was clicked recently). So the FIRST
   route sends the same 'f' as trusted input through
   chrome.debugger (CDP Input.dispatchKeyEvent), attached only to
   the target tab and detached immediately after the key is sent.
   The flip is verified against the page's real fullscreen state
   (queryState before/after); if the debugger route is unavailable
   or does not flip the state, the content script's synthetic 'f'
   is the fallback.
   Every outcome is recorded to storage 'vr-last-fullscreen' (the
   popup shows it) and logged to the background console, and an
   ACK/NAK is always returned -- never silence. */
function recordFullscreenResult(result) {
  result.at = Date.now();
  try { console.log('[VideoRemote] fullscreen:', JSON.stringify(result)); } catch (e) {}
  chrome.storage.local.set({ 'vr-last-fullscreen': result });
}

function debuggerAvailable() {
  return !!(chrome.debugger && chrome.debugger.attach &&
    chrome.debugger.sendCommand && chrome.debugger.detach);
}

/* Attach the debugger to the tab, send 'f' keyDown/keyUp as CDP
   input, and ALWAYS detach right away (also on failure). The
   browser shows its "debugging this browser" bar only while
   attached. Resolves true when the input was sent. */
function debuggerSendKeyF(tabId) {
  if (!debuggerAvailable()) return Promise.resolve(false);
  var target = { tabId: tabId };
  var ev = { key: 'f', code: 'KeyF', windowsVirtualKeyCode: 70, nativeVirtualKeyCode: 70 };
  function detach() {
    return chrome.debugger.detach(target).catch(function () {});
  }
  return chrome.debugger.attach(target, '1.3').then(function () {
    return chrome.debugger.sendCommand(target, 'Input.dispatchKeyEvent',
      Object.assign({ type: 'keyDown' }, ev))
      .then(function () {
        return chrome.debugger.sendCommand(target, 'Input.dispatchKeyEvent',
          Object.assign({ type: 'keyUp' }, ev));
      })
      .then(function () { return detach(); })
      .then(function () { return true; }, function () { return detach().then(function () { return false; }); });
  }).catch(function () { return false; });
}

/* The page's real fullscreen state via the content script, or null
   when it cannot be read. */
function queryTabFullscreen(tabId) {
  return deliverCommand(tabId, { kind: 'vr-command', command: 'queryState' }).then(function (res) {
    if (res && res.state && typeof res.state.fullscreen === 'boolean') return res.state.fullscreen;
    return null;
  });
}

function waitForFsFlip(tabId, before, tries) {
  return new Promise(function (resolve) { setTimeout(resolve, 200); }).then(function () {
    return queryTabFullscreen(tabId).then(function (now) {
      if (now !== null && now !== before) return true;
      if (tries >= 3) return false;
      return waitForFsFlip(tabId, before, tries + 1);
    });
  });
}

/* Deliver toggleFullscreen to the content script and finish the
   command (record + ACK/NAK). priorAttempts are prepended to the
   recorded attempts (e.g. a failed debugger attempt on YouTube). */
function deliverFsToContent(tabId, ack, priorAttempts) {
  deliverCommand(tabId, { kind: 'vr-command', command: 'toggleFullscreen' }).then(function (res) {
    if (!res) {
      recordFullscreenResult({ ok: false, via: null, reason: 'send-failed', attempts: priorAttempts });
      ack(false, 'send-failed');
      return;
    }
    var attempts = priorAttempts.concat(res.attempts || []);
    if (res.ok) {
      recordFullscreenResult({ ok: true, via: res.via || '', reason: '', attempts: attempts });
      ack(true);
      return;
    }
    var reason = res.reason || 'fullscreen-denied';
    recordFullscreenResult({ ok: false, via: res.via || null, reason: reason, attempts: attempts });
    ack(false, reason);
  });
}

function handleYouTubeFullscreen(tabId, ack) {
  queryTabFullscreen(tabId).then(function (before) {
    if (before === null || !debuggerAvailable()) {
      /* State unreadable or no debugger: straight to the content
         script's synthetic 'f'. */
      deliverFsToContent(tabId, ack, []);
      return;
    }
    debuggerSendKeyF(tabId).then(function (sent) {
      if (!sent) {
        deliverFsToContent(tabId, ack, [{ step: 'debugger-key-f', ok: false }]);
        return;
      }
      waitForFsFlip(tabId, before, 0).then(function (flipped) {
        if (flipped) {
          recordFullscreenResult({
            ok: true, via: before ? 'debugger-key-f-exit' : 'debugger-key-f',
            reason: '', attempts: [{ step: 'debugger-key-f', ok: true }]
          });
          ack(true);
          return;
        }
        deliverFsToContent(tabId, ack, [{ step: 'debugger-key-f', ok: false }]);
      });
    });
  });
}

function handleFullscreenCommand(payload) {
  function ack(ok, reason) {
    sendAck({ type: 'ack', ok: ok, command: 'toggleFullscreen', reason: reason || '' });
  }
  resolveDeliveryTabId().then(function (tabId) {
    if (tabId == null) {
      recordFullscreenResult({ ok: false, via: null, reason: 'no-target', attempts: [] });
      ack(false, 'no-target');
      return;
    }
    chrome.tabs.get(tabId).then(function (tab) {
      var svc = L.serviceForUrl((tab && tab.url) || '');
      if (svc && svc.id === 'youtube') { handleYouTubeFullscreen(tabId, ack); return; }
      deliverFsToContent(tabId, ack, []);
    }).catch(function () { deliverFsToContent(tabId, ack, []); });
  });
}

chrome.runtime.onInstalled.addListener(start);
chrome.runtime.onStartup.addListener(start);

chrome.tabs.onRemoved.addListener(function (tabId) {
  delete tabStates[tabId];
  if (pinnedTabId === tabId) { pinnedTabId = null; persistPin(); }
  var cleared = L.clearTargetOnRemoved(target, tabId);
  if (cleared !== target) { target = cleared; persistTarget(); }
  broadcastTabs();
});
chrome.tabs.onCreated.addListener(broadcastTabs);
chrome.tabs.onUpdated.addListener(broadcastTabs);
chrome.tabs.onActivated.addListener(broadcastTabs);

chrome.runtime.onMessage.addListener(function (msg, sender) {
  if (!msg) return;
  if (msg.kind === 'vr-state' && sender.tab) {
    loadPin();
    var tab = sender.tab;
    var st = msg.payload.state || {};
    tabStates[tab.id] = {
      hasVideo: !!st.hasVideo, playing: !!st.playing,
      title: st.title || '', url: st.url || tab.url || ''
    };
    windowTypeFor(tab).then(function (wt) {
      if (pinnedTabId != null) {
        /* Pinned channel: only the pinned tab drives the target and
           the relayed state; other tabs just refresh the list. */
        if (tab.id === pinnedTabId) {
          target = {
            tabId: tab.id, hasVideo: !!st.hasVideo, playing: !!st.playing,
            title: st.title || '', url: st.url || '', updatedAt: Date.now(),
            windowType: wt, pinned: true
          };
          relayState(msg.payload);
        } else {
          broadcastTabs();
        }
        return;
      }
      var prevTabId = target ? target.tabId : null;
      var prevInfo = target ? (target.title + '|' + target.url + '|' + target.playing) : '';
      target = L.selectTarget(target, { tabId: tab.id, state: st, windowType: wt }, Date.now());
      if ((target && (target.tabId !== prevTabId ||
          (target.title + '|' + target.url + '|' + target.playing) !== prevInfo)) ||
          (!target && prevTabId != null)) {
        persistTarget();
      }
      if (L.shouldRelayState(target, tab.id)) {
        relayState(msg.payload);
      } else {
        broadcastTabs();
      }
    });
  }
  if (msg.kind === 'vr-from-peer' && msg.payload && msg.payload.type === 'command') {
    var cmd = msg.payload.command;
    if (cmd === 'switchTab') switchToTab(msg.payload.tabId, 'switchTab');
    else if (cmd === 'channelNext') channelStep(1, 'channelNext');
    else if (cmd === 'channelPrev') channelStep(-1, 'channelPrev');
    else if (cmd === 'toggleFullscreen') handleFullscreenCommand(msg.payload);
    else forwardCommand(msg.payload);
  }
  if (msg.kind === 'vr-status') {
    chrome.storage.local.set({ 'vr-peer-status': msg.peerStatus, 'vr-remote-connected': !!msg.remoteConnected });
  }
  if (msg.kind === 'vr-popup-init') start();
});
