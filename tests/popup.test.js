'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const EXT = path.join(__dirname, '..', 'extension');

test('popup: QR code is drawn on the canvas for the stored code', () => {
  const fillRectCalls = [];
  const ctx2d = {
    fillStyle: '',
    fillRect(x, y, w, h) { fillRectCalls.push([x, y, w, h, this.fillStyle]); }
  };
  const canvas = { width: 176, height: 176, getContext: () => ctx2d };
  const els = {
    code: { textContent: '' },
    qr: canvas,
    dot: { className: '' },
    status: { textContent: '' },
    remote: { textContent: '' },
    target: { textContent: '' }
  };
  const sandbox = {
    console,
    setInterval: () => 0,
    clearInterval: () => {},
    document: { getElementById: (id) => els[id] || null },
    chrome: {
      runtime: { sendMessage: (msg, cb) => { if (cb) cb(); }, lastError: null },
      storage: {
        local: {
          get: (keys, cb) => cb({
            'vr-code': 'ABC234', 'vr-peer-status': 'waiting',
            'vr-remote-connected': false, 'vr-target': null
          })
        },
        onChanged: { addListener: () => {} }
      }
    }
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  for (const f of ['lib/logic.js', 'lib/qrcode.js', 'popup.js']) {
    vm.runInContext(fs.readFileSync(path.join(EXT, f), 'utf8'), sandbox, { filename: f });
  }
  assert.strictEqual(els.code.textContent, 'ABC234');
  assert.ok(fillRectCalls.length > 100, 'expected many QR module fills, got ' + fillRectCalls.length);
  assert.deepStrictEqual(fillRectCalls[0].slice(0, 4), [0, 0, 176, 176]); // white background
  assert.strictEqual(fillRectCalls[0][4], '#ffffff');
  assert.ok(fillRectCalls.some(c => c[4] === '#000000'), 'expected black QR modules');
});

function popupWithFsResult(fsResult) {
  const els = {
    code: { textContent: '' },
    qr: { width: 176, height: 176, getContext: () => ({ fillStyle: '', fillRect: () => {} }) },
    dot: { className: '' },
    status: { textContent: '' },
    remote: { textContent: '' },
    target: { textContent: '' },
    fsresult: { textContent: '' }
  };
  const sandbox = {
    console,
    setInterval: () => 0,
    clearInterval: () => {},
    document: { getElementById: (id) => els[id] || null },
    chrome: {
      runtime: { sendMessage: (msg, cb) => { if (cb) cb(); }, lastError: null },
      storage: {
        local: {
          get: (keys, cb) => cb({
            'vr-code': 'ABC234', 'vr-peer-status': 'waiting',
            'vr-remote-connected': false, 'vr-target': null,
            'vr-last-fullscreen': fsResult
          })
        },
        onChanged: { addListener: () => {} }
      }
    }
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  for (const f of ['lib/logic.js', 'lib/qrcode.js', 'popup.js']) {
    vm.runInContext(fs.readFileSync(path.join(EXT, f), 'utf8'), sandbox, { filename: f });
  }
  return els;
}

test('popup: last fullscreen result (debugger key-f success) is shown (v0.5.5)', () => {
  const els = popupWithFsResult({ ok: true, via: 'debugger-key-f', attempts: [{ step: 'debugger-key-f', ok: true }], at: 1 });
  assert.strictEqual(els.fsresult.textContent, '全画面: キー操作（f）で成功');
});

test('popup: last fullscreen result (key-f exit) is shown (v0.5.5)', () => {
  const els = popupWithFsResult({ ok: true, via: 'key-f-exit', attempts: [{ step: 'key-f', ok: true }], at: 1 });
  assert.strictEqual(els.fsresult.textContent, '全画面: キー操作（f）で全画面を終了');
});

test('popup: last fullscreen result (denied) shows the reason (v0.5.4)', () => {
  const els = popupWithFsResult({ ok: false, via: null, reason: 'fullscreen-denied', attempts: [{ step: 'key-f', ok: false }], at: 1 });
  assert.ok(els.fsresult.textContent.indexOf('全画面: 失敗') === 0, els.fsresult.textContent);
  assert.ok(els.fsresult.textContent.indexOf('全画面が許可されませんでした') >= 0, els.fsresult.textContent);
});
