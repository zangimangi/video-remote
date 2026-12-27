'use strict';
/* Mock tests for the phone-side remote UI (docs/app.js) in headless
   Chromium (playwright-core), with PeerJS replaced by a stub.
   Covers v0.5.1: no selection-mode button, the pad always navigates,
   the center button follows the highlight state. */
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');

let pw = null;
try { pw = require('playwright-core'); } catch (e) {
  try { pw = require('/tmp/pwcheck/node_modules/playwright-core'); } catch (e2) { pw = null; }
}

const DOCS = path.join(__dirname, '..', 'docs');
const ORIGIN = 'https://remote.test/';

const PEER_STUB = `
  window.__sent = [];
  window.Peer = function () { this._h = {}; this.destroyed = false; };
  window.Peer.prototype.on = function (ev, fn) {
    this._h[ev] = fn;
    if (ev === 'open') setTimeout(function () { fn('stub-id'); }, 0);
  };
  window.Peer.prototype.connect = function () {
    var conn = { open: true, _h: {},
      on: function (ev, fn) {
        this._h[ev] = fn;
        if (ev === 'open') setTimeout(function () { fn(); }, 0);
      },
      send: function (o) { window.__sent.push(o); },
      close: function () {} };
    window.__conn = conn;
    return conn;
  };
  window.Peer.prototype.destroy = function () { this.destroyed = true; };
`;

const BASE_STATE = {
  title: 'Test Video', url: 'https://www.youtube.com/watch?v=x', site: 'youtube',
  hasVideo: true, playing: true, buffering: false, currentTime: 10, duration: 100,
  volume: 0.5, muted: false, playbackRate: 1,
  navActive: false, navTitle: '', adPlaying: false, adSkippable: false, fullscreen: false
};

async function loadRemote(page) {
  await page.route('**/*', (route) => {
    const u = route.request().url();
    if (u.indexOf('peerjs') !== -1) {
      route.fulfill({ status: 200, contentType: 'text/javascript', body: PEER_STUB });
      return;
    }
    if (u.startsWith(ORIGIN)) {
      const name = u.slice(ORIGIN.length).split('?')[0] || 'index.html';
      const file = path.join(DOCS, name);
      if (fs.existsSync(file)) {
        const type = name.endsWith('.css') ? 'text/css' : name.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8';
        route.fulfill({ status: 200, contentType: type, body: fs.readFileSync(file) });
        return;
      }
    }
    route.fulfill({ status: 200, contentType: 'text/plain', body: '' });
  });
  await page.goto(ORIGIN, { waitUntil: 'load' });
  await page.fill('#codeInput', 'ABC234');
  await page.click('#connectBtn');
  await page.waitForSelector('#remoteView:not([hidden])', { timeout: 5000 });
}

function pushState(page, overrides) {
  return page.evaluate((st) => {
    window.__conn._h.data({ type: 'state', state: st, tabs: [] });
  }, Object.assign({}, BASE_STATE, overrides));
}
function ack(page, command) {
  return page.evaluate((c) => {
    window.__conn._h.data({ type: 'ack', ok: true, command: c, reason: '' });
  }, command);
}
function sentCommands(page) {
  return page.evaluate(() => window.__sent.map((o) => o.command + (o.dir ? ':' + o.dir : '')));
}

if (!pw) {
  test('remote mock tests (playwright-core unavailable)', { skip: true }, () => {});
} else {
  let browser = null;
  test.before(async () => {
    try { browser = await pw.chromium.launch(); } catch (e) { browser = null; }
  });
  test.after(async () => { if (browser) await browser.close(); });

  test('v0.5.1: no mode button; first direction press navigates; center follows highlight', async (t) => {
    if (!browser) { t.skip('chromium launch failed'); return; }
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await loadRemote(page);

    /* The selection-mode toggle is gone; all four ring directions
       are always visible. */
    assert.strictEqual(await page.evaluate(() => document.getElementById('navModeBtn')), null);
    assert.strictEqual(await page.isVisible('#leftBtn'), true);
    assert.strictEqual(await page.isVisible('#rightBtn'), true);
    assert.strictEqual(await page.isVisible('#upBtn'), true);
    assert.strictEqual(await page.isVisible('#downBtn'), true);

    await pushState(page, {});
    /* playing -> center shows pause */
    assert.strictEqual(await page.evaluate(() => document.getElementById('iconPause').classList.contains('show')), true);
    assert.strictEqual(await page.getAttribute('#toggleBtn', 'aria-label'), '再生／一時停止');

    /* First direction press: a single navMove, no navStart, no mode. */
    await page.click('#rightBtn');
    assert.deepStrictEqual(await sentCommands(page), ['navMove:right']);
    await ack(page, 'navMove');

    /* The Mac reports the highlight up: pad takes the highlight
       color and the center becomes "select". */
    await pushState(page, { navActive: true, navTitle: 'Video 2' });
    assert.strictEqual(await page.evaluate(() => document.getElementById('padBox').classList.contains('highlight')), true);
    assert.strictEqual(await page.evaluate(() => document.getElementById('iconOk').classList.contains('show')), true);
    assert.strictEqual(await page.getAttribute('#toggleBtn', 'aria-label'), '決定');
    assert.strictEqual(await page.textContent('#lcdState'), '選択中: Video 2');

    /* Center now selects. */
    await page.click('#toggleBtn');
    assert.deepStrictEqual(await sentCommands(page), ['navMove:right', 'navSelect']);
    await ack(page, 'navSelect');

    /* After the select, the Mac reports no highlight (paused):
       the center is play/pause again and shows play. */
    await pushState(page, { navActive: false, navTitle: '', playing: false });
    assert.strictEqual(await page.evaluate(() => document.getElementById('padBox').classList.contains('highlight')), false);
    assert.strictEqual(await page.getAttribute('#toggleBtn', 'aria-label'), '再生／一時停止');
    assert.strictEqual(await page.evaluate(() => document.getElementById('iconPlay').classList.contains('show')), true);

    /* Center toggles playback again. */
    await page.click('#toggleBtn');
    assert.deepStrictEqual(await sentCommands(page), ['navMove:right', 'navSelect', 'toggle']);
    await ack(page, 'toggle');
    await page.close();
  });
}
