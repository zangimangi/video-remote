'use strict';
/* Background service-worker tests with stubbed chrome APIs (Node vm).
   Covers the v0.4.0 channel model: open tabs as channels, switchTab
   pinning + foregrounding, CH+- stepping, pinned target routing. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const EXT = path.join(__dirname, '..', 'extension');
const tick = (ms) => new Promise((r) => setTimeout(r, ms || 30));

function makeEnv(opts) {
  opts = opts || {};
  const store = {};
  const sent = [];        // runtime.sendMessage payloads
  const tabMessages = []; // chrome.tabs.sendMessage calls
  const tabUpdates = [];  // chrome.tabs.update calls
  const winUpdates = [];  // chrome.windows.update calls
  const winState = { state: opts.windowState || 'normal' };
  const listeners = { message: null, removed: null };
  const tabs = [
    { id: 11, windowId: 1, title: 'YT Video - YouTube', url: 'https://www.youtube.com/watch?v=1', favIconUrl: 'yt.ico', lastAccessed: 300 },
    { id: 12, windowId: 1, title: 'Netflix', url: 'https://www.netflix.com/watch/2', favIconUrl: '', lastAccessed: 200 },
    { id: 13, windowId: 2, title: 'Clip page', url: 'https://videos.example.net/play/9', favIconUrl: '', lastAccessed: 100 }
  ];
  const chrome = {
    storage: {
      local: {
        get: (keys) => Promise.resolve(Object.fromEntries((keys || []).map((k) => [k, store[k]]))),
        set: (obj) => { Object.assign(store, obj); return Promise.resolve(); },
        remove: (key) => { delete store[key]; return Promise.resolve(); }
      }
    },
    runtime: {
      onInstalled: { addListener: () => {} },
      onStartup: { addListener: () => {} },
      onMessage: { addListener: (fn) => { listeners.message = fn; } },
      sendMessage: (msg, cb) => { sent.push(msg); if (cb) cb(); },
      getContexts: () => Promise.resolve([{}]),
      lastError: null
    },
    tabs: {
      query: (q) => {
        if (q && q.windowType === 'app') {
          return Promise.resolve(opts.noAppTabs ? [] : tabs.filter((t) => t.windowId === 2));
        }
        return Promise.resolve(tabs.slice());
      },
      get: (id) => {
        const t = tabs.find((x) => x.id === id);
        return t ? Promise.resolve(t) : Promise.reject(new Error('no tab'));
      },
      sendMessage: (id, msg) => {
        tabMessages.push({ tabId: id, msg });
        if (opts.contentThrows) return Promise.reject(new Error('no content script'));
        const r = typeof opts.contentResult === 'function' ? opts.contentResult(msg)
          : (opts.contentResult || { ok: true, command: msg.command, reason: '' });
        return Promise.resolve(r);
      },
      update: (id, props) => { tabUpdates.push({ tabId: id, props }); return Promise.resolve({}); },
      onRemoved: { addListener: (fn) => { listeners.removed = fn; } },
      onCreated: { addListener: () => {} },
      onUpdated: { addListener: () => {} },
      onActivated: { addListener: () => {} }
    },
    windows: {
      get: (id) => Promise.resolve({ type: id === 2 ? 'app' : 'normal', state: winState.state }),
      update: (id, props) => {
        winUpdates.push({ windowId: id, props });
        if (opts.winUpdateFails) return Promise.reject(new Error('windows.update failed'));
        if (props && props.state) winState.state = props.state;
        return Promise.resolve({});
      }
    },
    scripting: { executeScript: () => Promise.resolve([]) },
    offscreen: { createDocument: () => Promise.resolve() }
  };
  const sandbox = { console, setTimeout, clearTimeout, Promise, chrome, URL };
  sandbox.self = sandbox;
  sandbox.importScripts = (file) => {
    vm.runInContext(fs.readFileSync(path.join(EXT, file), 'utf8'), ctx, { filename: file });
  };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(EXT, 'background.js'), 'utf8'), ctx, { filename: 'background.js' });
  return { store, sent, tabMessages, tabUpdates, winUpdates, winState, listeners, tabs, chrome };
}

function stateMsg(env, tabId, state) {
  const tab = env.tabs.find((t) => t.id === tabId);
  env.listeners.message(
    { kind: 'vr-state', payload: { type: 'state', state } },
    { tab: { id: tab.id, windowId: tab.windowId, url: tab.url } });
}
function peerCmd(env, payload) {
  env.listeners.message({ kind: 'vr-from-peer', payload: Object.assign({ type: 'command' }, payload) }, {});
}
/* Objects built inside the vm realm have different prototypes; compare
   them through a JSON round-trip. */
const plain = (x) => JSON.parse(JSON.stringify(x));

function peerPayloads(env, type) {
  return env.sent.filter((m) => m.kind === 'vr-to-peer' && m.payload && m.payload.type === type)
    .map((m) => m.payload);
}

const YT_STATE = { title: 'YT Video', url: 'https://www.youtube.com/watch?v=1', site: 'youtube', hasVideo: true, playing: true, currentTime: 5, duration: 100, volume: 1, muted: false, playbackRate: 1 };
const CLIP_STATE = { title: 'Clip page', url: 'https://videos.example.net/play/9', site: 'generic', hasVideo: true, playing: false, currentTime: 0, duration: 60, volume: 1, muted: false, playbackRate: 1 };
const NF_STATE = { title: 'Netflix', url: 'https://www.netflix.com/watch/2', site: 'generic', hasVideo: true, playing: false, currentTime: 0, duration: 60, volume: 1, muted: false, playbackRate: 1 };

test('channel list: state relay carries open-tab channels; video report adds a channel', async () => {
  const env = makeEnv();
  stateMsg(env, 11, YT_STATE);
  await tick(50);
  const states = peerPayloads(env, 'state');
  assert.strictEqual(states.length, 1);
  // YouTube (service+video) and Netflix (service) are channels; the clip
  // tab has not reported a video yet, so it is not a channel yet.
  assert.deepStrictEqual(plain(states[0].tabs.map((c) => c.tabId)), [11, 12]);
  assert.strictEqual(states[0].tabs[0].serviceName, 'YouTube');
  assert.strictEqual(states[0].tabs[0].active, true);
  assert.strictEqual(states[0].tabs[0].playing, true);

  stateMsg(env, 13, CLIP_STATE); // app-window tab reports a video
  await tick(400); // broadcastTabs is debounced
  const tabMsgs = peerPayloads(env, 'tabs');
  assert.ok(tabMsgs.length >= 1);
  const last = tabMsgs[tabMsgs.length - 1];
  assert.deepStrictEqual(plain(last.tabs.map((c) => c.tabId)), [11, 12, 13]);
  assert.strictEqual(last.tabs[2].serviceName, 'videos.example.net');
});

test('switchTab: foregrounds the tab, pins it, and routes commands to it', async () => {
  const env = makeEnv();
  stateMsg(env, 11, YT_STATE);
  await tick(50);
  peerCmd(env, { command: 'switchTab', tabId: 12 });
  await tick(50);
  // (field-wise: the recorded objects were created inside the vm realm)
  assert.strictEqual(env.winUpdates.length, 1);
  assert.strictEqual(env.winUpdates[0].windowId, 1);
  assert.strictEqual(env.winUpdates[0].props.focused, true);
  assert.strictEqual(env.tabUpdates.length, 1);
  assert.strictEqual(env.tabUpdates[0].tabId, 12);
  assert.strictEqual(env.tabUpdates[0].props.active, true);
  assert.strictEqual(env.store['vr-pinned-tab'], 12);
  const acks = peerPayloads(env, 'ack');
  assert.ok(acks.some((a) => a.command === 'switchTab' && a.ok));

  // a playing report from the old tab must not steal the pinned target
  stateMsg(env, 11, YT_STATE);
  await tick(50);
  peerCmd(env, { command: 'toggle' });
  await tick(50);
  const toggles = env.tabMessages.filter((m) => m.msg && m.msg.command === 'toggle');
  assert.strictEqual(toggles.length, 1);
  assert.strictEqual(toggles[0].tabId, 12);
  // leaving the old channel sent it a navEnd (highlight cleanup, v0.5.1)
  assert.ok(env.tabMessages.some((m) => m.tabId === 11 && m.msg && m.msg.command === 'navEnd'));

  // state from the pinned tab is relayed, with itself active in the list
  stateMsg(env, 12, NF_STATE);
  await tick(50);
  const states = peerPayloads(env, 'state');
  const lastState = states[states.length - 1];
  assert.strictEqual(lastState.state.title, 'Netflix');
  assert.strictEqual(lastState.tabs.find((c) => c.tabId === 12).active, true);
});

test('switchTab to a missing tab -> NAK no-tab', async () => {
  const env = makeEnv();
  peerCmd(env, { command: 'switchTab', tabId: 999 });
  await tick(50);
  const acks = peerPayloads(env, 'ack');
  assert.ok(acks.some((a) => a.command === 'switchTab' && !a.ok && a.reason === 'no-tab'));
});

test('channelNext / channelPrev: step through channels with wrap-around', async () => {
  const env = makeEnv();
  stateMsg(env, 11, YT_STATE);
  stateMsg(env, 13, CLIP_STATE);
  await tick(50);
  // channels are [11, 12, 13]; target is 11 -> next is 12
  peerCmd(env, { command: 'channelNext' });
  await tick(50);
  assert.strictEqual(env.store['vr-pinned-tab'], 12);
  // prev from 12 -> 11
  peerCmd(env, { command: 'channelPrev' });
  await tick(50);
  assert.strictEqual(env.store['vr-pinned-tab'], 11);
  // prev from 11 wraps -> 13 (app-window tab included)
  peerCmd(env, { command: 'channelPrev' });
  await tick(50);
  assert.strictEqual(env.store['vr-pinned-tab'], 13);
  assert.ok(env.winUpdates.some((u) => u.windowId === 2 && u.props.focused));
  const acks = peerPayloads(env, 'ack');
  assert.ok(acks.some((a) => a.command === 'channelNext' && a.ok));
  assert.ok(acks.some((a) => a.command === 'channelPrev' && a.ok));
});

test('closing the pinned tab clears the pin and the target', async () => {
  const env = makeEnv();
  stateMsg(env, 11, YT_STATE);
  await tick(50);
  peerCmd(env, { command: 'switchTab', tabId: 12 });
  await tick(50);
  assert.strictEqual(env.store['vr-pinned-tab'], 12);
  env.listeners.removed(12);
  await tick(50);
  assert.strictEqual(env.store['vr-pinned-tab'], undefined);
  assert.strictEqual(env.store['vr-target'], undefined);
});

/* ---------- v0.5.4 fullscreen: site-native only, via content ---------- */

function fsStateUpdates(env) {
  return env.winUpdates.filter((u) => u.props && u.props.state);
}
function fsContentCalls(env) {
  return env.tabMessages.filter((m) => m.msg && m.msg.command === 'toggleFullscreen');
}

test('toggleFullscreen: delivered to content; ACK ok; winning attempt recorded; window never touched', async () => {
  const env = makeEnv({
    contentResult: {
      ok: true, command: 'toggleFullscreen', reason: '', via: 'yt-button',
      attempts: [{ step: 'yt-button', ok: true }]
    }
  });
  stateMsg(env, 11, YT_STATE);
  await tick(50);
  peerCmd(env, { command: 'toggleFullscreen' });
  await tick(50);
  assert.strictEqual(fsContentCalls(env).length, 1);
  assert.strictEqual(fsContentCalls(env)[0].tabId, 11);
  // the v0.5.2 window toggle is abolished: no window state updates
  assert.strictEqual(fsStateUpdates(env).length, 0);
  const acks = peerPayloads(env, 'ack');
  assert.ok(acks.some((a) => a.command === 'toggleFullscreen' && a.ok));
  const rec = env.store['vr-last-fullscreen'];
  assert.ok(rec, 'fullscreen result must be recorded for the popup');
  assert.strictEqual(rec.ok, true);
  assert.strictEqual(rec.via, 'yt-button');
  assert.deepStrictEqual(plain(rec.attempts), [{ step: 'yt-button', ok: true }]);
});

test('toggleFullscreen: content denied -> NAK fullscreen-denied, attempts recorded', async () => {
  const env = makeEnv({
    contentResult: {
      ok: false, command: 'toggleFullscreen', reason: 'fullscreen-denied', via: '',
      attempts: [
        { step: 'yt-button', ok: false }, { step: 'player', ok: false },
        { step: 'video', ok: false }, { step: 'key-f', ok: false }
      ]
    }
  });
  stateMsg(env, 11, YT_STATE);
  await tick(50);
  peerCmd(env, { command: 'toggleFullscreen' });
  await tick(50);
  const acks = peerPayloads(env, 'ack');
  assert.ok(acks.some((a) => a.command === 'toggleFullscreen' && !a.ok && a.reason === 'fullscreen-denied'));
  const rec = env.store['vr-last-fullscreen'];
  assert.strictEqual(rec.ok, false);
  assert.strictEqual(rec.reason, 'fullscreen-denied');
  assert.strictEqual(rec.attempts.length, 4);
  assert.strictEqual(fsStateUpdates(env).length, 0); // still no window fallback
});

test('toggleFullscreen: delivery failure -> NAK send-failed, recorded', async () => {
  const env = makeEnv({ contentThrows: true });
  stateMsg(env, 11, YT_STATE);
  await tick(50);
  peerCmd(env, { command: 'toggleFullscreen' });
  await tick(50);
  const acks = peerPayloads(env, 'ack');
  assert.ok(acks.some((a) => a.command === 'toggleFullscreen' && !a.ok && a.reason === 'send-failed'));
  const rec = env.store['vr-last-fullscreen'];
  assert.strictEqual(rec.ok, false);
  assert.strictEqual(rec.reason, 'send-failed');
});

test('toggleFullscreen: no target -> NAK no-target, recorded', async () => {
  const env = makeEnv({ noAppTabs: true });
  peerCmd(env, { command: 'toggleFullscreen' });
  await tick(50);
  const acks = peerPayloads(env, 'ack');
  assert.ok(acks.some((a) => a.command === 'toggleFullscreen' && !a.ok && a.reason === 'no-target'));
  assert.strictEqual(env.store['vr-last-fullscreen'].reason, 'no-target');
});

test('state relay: fullscreen comes from the page state only (window state ignored, v0.5.4)', async () => {
  const env = makeEnv({ windowState: 'fullscreen' }); // window IS fullscreen...
  stateMsg(env, 11, Object.assign({}, YT_STATE, { fullscreen: false })); // ...but the page is not
  await tick(50);
  const states = peerPayloads(env, 'state');
  assert.strictEqual(states.length, 1);
  assert.strictEqual(states[0].state.fullscreen, false);

  const env2 = makeEnv({ windowState: 'normal' });
  stateMsg(env2, 11, Object.assign({}, YT_STATE, { fullscreen: true }));
  await tick(50);
  const states2 = peerPayloads(env2, 'state');
  assert.strictEqual(states2.length, 1);
  assert.strictEqual(states2[0].state.fullscreen, true);
});
