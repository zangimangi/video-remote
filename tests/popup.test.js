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
