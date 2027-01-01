'use strict';
/* Mock tests for the phone-side remote UI (docs/app.js) in headless
   Chromium (playwright-core), with PeerJS replaced by a stub.
   Covers v0.5.1: no selection-mode button, the pad always navigates.
   Covers v0.5.4: no highlight color change on the pad, and the
   center button always displays play/pause -- only its ACTION
   becomes "select" while a highlight is up.
   Covers v0.5.5: the ring directions carry a single "◀" glyph each,
   rotated per direction; the LCD names pre-playback service screens.
   Covers v0.5.6: press feedback is shadow-only -- no button moves
   in :active or .pending (the old shared scale/translate transform
   overrode the pad/center centering transforms and made them jump
   toward the bottom-right, seen as an afterimage).
   Covers v0.5.7: the LCD has fixed geometry -- its box, the time
   column's left edge, the rate's center and the state column's
   right edge are identical in every state (the old space-between
   flex let a long state text wrap and grow the LCD, and let the
   columns drift with digit/wording changes). */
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

  test('v0.5.4: center display is always play/pause, action follows highlight', async (t) => {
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

    /* v0.5.4: no "select" (check) icon anywhere -- the center never
       switches its display. (Direction glyphs are text "◀" spans
       since v0.5.5, not svg; see the glyph test below.) */
    assert.strictEqual(await page.evaluate(() => document.querySelectorAll('#padBox svg').length), 2); // center play+pause only
    assert.strictEqual(await page.evaluate(() => document.querySelectorAll('#padBox .pad-dir svg').length), 0);
    assert.strictEqual(await page.evaluate(() => document.getElementById('iconOk')), null);

    await pushState(page, {});
    /* playing -> center shows pause */
    assert.strictEqual(await page.evaluate(() => document.getElementById('iconPause').classList.contains('show')), true);
    assert.strictEqual(await page.getAttribute('#toggleBtn', 'aria-label'), '再生／一時停止');

    /* First direction press: a single navMove, no navStart, no mode. */
    await page.click('#rightBtn');
    assert.deepStrictEqual(await sentCommands(page), ['navMove:right']);
    await ack(page, 'navMove');

    /* The Mac reports the highlight up: the pad does NOT change
       (no highlight class, no color swap), the center STILL shows
       the pause icon and keeps its play/pause label -- only the
       LCD shows 選択中 and the center's ACTION becomes select. */
    await pushState(page, { navActive: true, navTitle: 'Video 2' });
    assert.strictEqual(await page.evaluate(() => document.getElementById('padBox').classList.contains('highlight')), false);
    assert.strictEqual(await page.evaluate(() => document.getElementById('iconPause').classList.contains('show')), true);
    assert.strictEqual(await page.evaluate(() => document.getElementById('iconPlay').classList.contains('show')), false);
    assert.strictEqual(await page.getAttribute('#toggleBtn', 'aria-label'), '再生／一時停止');
    assert.strictEqual(await page.textContent('#lcdState'), '選択中: Video 2');

    /* Center now selects (action), despite showing pause. */
    await page.click('#toggleBtn');
    assert.deepStrictEqual(await sentCommands(page), ['navMove:right', 'navSelect']);
    await ack(page, 'navSelect');

    /* After the select, the Mac reports no highlight (paused):
       the center shows play again. */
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

  test('v0.5.5: pad directions show one "◀" glyph each, rotated to point their way', async (t) => {
    if (!browser) { t.skip('chromium launch failed'); return; }
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await loadRemote(page);
    const arrows = await page.evaluate(() => {
      function angleOf(el) {
        const tr = getComputedStyle(el).transform;
        if (!tr || tr === 'none') return 0;
        const m = tr.match(/matrix\(([^)]+)\)/);
        if (!m) return null;
        const parts = m[1].split(',').map(Number);
        return Math.round(Math.atan2(parts[1], parts[0]) * 180 / Math.PI);
      }
      const out = {};
      ['up', 'down', 'left', 'right'].forEach((d) => {
        const span = document.querySelector('#padBox .arrow-' + d);
        out[d] = span ? { text: span.textContent, angle: angleOf(span) } : null;
      });
      return out;
    });
    /* One glyph kind only, everywhere the same character. */
    for (const d of ['up', 'down', 'left', 'right']) {
      assert.ok(arrows[d], 'missing arrow for ' + d);
      assert.strictEqual(arrows[d].text, '◀', d + ' glyph');
    }
    /* "◀" points left at 0deg: left=0, right=180, up=90, down=-90. */
    assert.strictEqual(arrows.left.angle, 0);
    assert.strictEqual(Math.abs(arrows.right.angle), 180);
    assert.strictEqual(arrows.up.angle, 90);
    assert.strictEqual(arrows.down.angle, -90);
    await page.close();
  });

  test('v0.5.5: LCD names a pre-playback service screen instead of looking disconnected', async (t) => {
    if (!browser) { t.skip('chromium launch failed'); return; }
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await loadRemote(page);
    /* Netflix profile picker: no video, but a known service. */
    await pushState(page, {
      title: 'Netflix', url: 'https://www.netflix.com/browse', site: 'generic',
      serviceId: 'netflix', hasVideo: false, playing: false, currentTime: 0, duration: 0
    });
    const lcd = await page.textContent('#lcdState');
    assert.ok(lcd.indexOf('Netflix') !== -1 && lcd.indexOf('再生前') !== -1, 'lcd: ' + lcd);
    /* A highlight on that screen still reads as a selection. */
    await pushState(page, {
      title: 'Netflix', url: 'https://www.netflix.com/browse', site: 'generic',
      serviceId: 'netflix', hasVideo: false, playing: false, currentTime: 0, duration: 0,
      navActive: true, navTitle: 'Hanako'
    });
    assert.strictEqual(await page.textContent('#lcdState'), '選択中: Hanako');
    /* A page with neither video nor service keeps the plain label. */
    await pushState(page, {
      title: 'Plain', url: 'https://example.com/', site: 'generic',
      serviceId: null, hasVideo: false, playing: false, currentTime: 0, duration: 0,
      navActive: false, navTitle: ''
    });
    assert.strictEqual(await page.textContent('#lcdState'), '動画なし');
    await page.close();
  });

  test('v0.5.3: channels are icon-only buttons, services only, no rocker, no scroll', async (t) => {
    if (!browser) { t.skip('chromium launch failed'); return; }
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await loadRemote(page);

    /* The CH rocker is gone. */
    assert.strictEqual(await page.evaluate(() => document.getElementById('chPrevBtn')), null);
    assert.strictEqual(await page.evaluate(() => document.getElementById('chNextBtn')), null);

    function pushTabs(tabs) {
      return page.evaluate((tb) => { window.__conn._h.data({ type: 'tabs', tabs: tb }); }, tabs);
    }
    function chan(tabId, serviceId, serviceName, active) {
      return { tabId, title: serviceName + ' title', serviceId, serviceName, favIconUrl: '', active: !!active, playing: false };
    }

    /* Mixed list: only the known services are displayed. */
    await pushTabs([
      chan(11, 'youtube', 'YouTube', true),
      chan(12, null, 'videos.example.net', false),
      chan(13, 'netflix', 'Netflix', false)
    ]);
    let info = await page.evaluate(() => {
      const btns = Array.from(document.querySelectorAll('#channelList .channel'));
      return {
        count: btns.length,
        withTextParts: btns.filter((b) => b.querySelector('.ch-num, .ch-title, .ch-texts')).length,
        labels: btns.map((b) => b.getAttribute('aria-label')),
        activeCount: btns.filter((b) => b.classList.contains('active')).length,
        overflowX: getComputedStyle(document.getElementById('channelList')).overflowX,
        overflowY: getComputedStyle(document.getElementById('channelList')).overflowY
      };
    });
    assert.strictEqual(info.count, 2);
    assert.strictEqual(info.withTextParts, 0);
    assert.deepStrictEqual(info.labels, ['YouTube', 'Netflix']);
    assert.strictEqual(info.activeCount, 1);
    assert.strictEqual(info.overflowX, 'hidden');

    /* Tapping an icon switches the tab. */
    await page.click('#channelList .channel:nth-child(2)');
    const sent = await page.evaluate(() => window.__sent.filter((o) => o.command === 'switchTab'));
    assert.strictEqual(sent.length, 1);
    assert.strictEqual(sent[0].tabId, 13);
    await ack(page, 'switchTab');

    /* Fallback: with no service tabs, generic video tabs are shown. */
    await pushTabs([chan(21, null, 'videos.example.net', false), chan(22, null, 'media.example.org', true)]);
    info = await page.evaluate(() => {
      const btns = Array.from(document.querySelectorAll('#channelList .channel'));
      return { count: btns.length, labels: btns.map((b) => b.getAttribute('aria-label')) };
    });
    assert.strictEqual(info.count, 2);
    assert.deepStrictEqual(info.labels, ['videos.example.net', 'media.example.org']);

    /* Many channels (10): single row, overflow clipped, no wrap,
       no horizontal scrolling of the row, layout height unchanged. */
    const many = [];
    const svc = [['youtube', 'YouTube'], ['netflix', 'Netflix'], ['primevideo', 'Prime Video'], ['disneyplus', 'Disney+'],
      ['unext', 'U-NEXT'], ['abema', 'ABEMA'], ['tver', 'TVer'], ['hulu', 'Hulu'], ['youtube', 'YouTube'], ['netflix', 'Netflix']];
    svc.forEach((s, i) => many.push(chan(100 + i, s[0], s[1], i === 0)));
    await pushTabs(many);
    const clip = await page.evaluate(() => {
      const list = document.getElementById('channelList');
      const btns = Array.from(list.querySelectorAll('.channel'));
      const tops = new Set(btns.map((b) => b.offsetTop));
      const listRect = list.getBoundingClientRect();
      const lastRect = btns[btns.length - 1].getBoundingClientRect();
      return {
        count: btns.length, rows: tops.size,
        lastBeyond: lastRect.right > listRect.right + 1,
        overflowX: getComputedStyle(list).overflowX,
        bodyBg: getComputedStyle(document.body).backgroundColor,
        htmlBg: getComputedStyle(document.documentElement).backgroundColor
      };
    });
    assert.strictEqual(clip.count, 10);
    assert.strictEqual(clip.rows, 1); // never wraps to a second row
    assert.strictEqual(clip.lastBeyond, true); // excess is clipped, not shrunk/wrapped
    assert.strictEqual(clip.overflowX, 'hidden'); // no scrolling
    /* Page background is the single unified dark color. */
    assert.strictEqual(clip.bodyBg, 'rgb(20, 21, 26)');
    assert.strictEqual(clip.htmlBg, 'rgb(20, 21, 26)');
    await page.close();
  });

  test('v0.5.7: LCD geometry is fixed across every state', async (t) => {
    if (!browser) { t.skip('chromium launch failed'); return; }
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await loadRemote(page);

    async function measure() {
      return page.evaluate(() => {
        function box(sel) { const r = document.querySelector(sel).getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }
        const lcd = box('#lcdBox'), time = box('#lcdTime'), rate = box('#lcdRate'), state = box('#lcdState');
        return {
          lcd, metaH: box('.lcd-meta').h, titleH: box('#nowTitle').h,
          timeX: time.x, rateCx: rate.x + rate.w / 2, stateRight: state.x + state.w,
          docScrollW: document.documentElement.scrollWidth
        };
      });
    }
    function near(a, b, label) { assert.ok(Math.abs(a - b) <= 0.6, label + ': ' + a + ' vs ' + b); }

    const LONG = '【冷却】ファンファンへのプレッシャーをかけるな！とても長いタイトルがここに入ります追加のテキストです';
    const cases = [
      ['short title, playing', {}],
      ['long title', { title: LONG }],
      ['empty title', { title: '' }],
      ['time digits grow', { currentTime: 600, duration: 2675 }],
      ['time hours', { currentTime: 3723, duration: 36000 }],
      ['rate 1.25', { playbackRate: 1.25 }],
      ['rate 0.5', { playbackRate: 0.5 }],
      ['paused', { playing: false }],
      ['buffering', { buffering: true }],
      ['ad skippable', { adPlaying: true, adSkippable: true }],
      ['selecting short', { navActive: true, navTitle: 'Video 2' }],
      ['selecting long', { navActive: true, navTitle: LONG }],
      ['pre-playback service', { title: 'Netflix', site: 'generic', serviceId: 'netflix', hasVideo: false, playing: false, currentTime: 0, duration: 0 }],
      ['no video, no service', { title: 'Plain', site: 'generic', serviceId: null, hasVideo: false, playing: false, currentTime: 0, duration: 0 }]
    ];
    let base = null;
    for (const [label, overrides] of cases) {
      await pushState(page, overrides);
      const m = await measure();
      if (!base) { base = m; continue; }
      near(m.lcd.x, base.lcd.x, label + ' lcd.x');
      near(m.lcd.y, base.lcd.y, label + ' lcd.y');
      near(m.lcd.w, base.lcd.w, label + ' lcd.w');
      near(m.lcd.h, base.lcd.h, label + ' lcd.h');
      near(m.metaH, base.metaH, label + ' meta height');
      near(m.titleH, base.titleH, label + ' title height');
      near(m.timeX, base.timeX, label + ' time left edge');
      near(m.rateCx, base.rateCx, label + ' rate center');
      near(m.stateRight, base.stateRight, label + ' state right edge');
      assert.strictEqual(m.docScrollW, 390, label + ': page must not gain horizontal scroll');
    }
    /* The long selecting state is cut with an ellipsis on one line,
       not wrapped: the state text still starts with 選択中 and the
       title element stays exactly one line tall. */
    await pushState(page, { navActive: true, navTitle: LONG });
    const sel = await page.evaluate(() => {
      const title = document.getElementById('nowTitle');
      return {
        state: document.getElementById('lcdState').textContent,
        titleH: title.getBoundingClientRect().height,
        lineH: parseFloat(getComputedStyle(title).lineHeight)
      };
    });
    assert.ok(sel.state.indexOf('選択中: ') === 0, 'state: ' + sel.state);
    assert.ok(sel.titleH <= sel.lineH + 0.6, 'title must be one line: ' + sel.titleH + ' vs lh ' + sel.lineH);
    await page.close();
  });

  test('v0.5.6: pressing a button never moves it (shadow-only sink)', async (t) => {
    if (!browser) { t.skip('chromium launch failed'); return; }
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await loadRemote(page);
    await pushState(page, { adPlaying: true, adSkippable: true });
    await page.evaluate(() => {
      window.__conn._h.data({ type: 'tabs', tabs: [
        { tabId: 11, title: 'YouTube title', serviceId: 'youtube', serviceName: 'YouTube', favIconUrl: '', active: true, playing: true }
      ] });
    });

    async function measure(sel) {
      return page.evaluate((s) => {
        const el = document.querySelector(s);
        const r = el.getBoundingClientRect();
        const out = {
          cx: r.left + r.width / 2, cy: r.top + r.height / 2,
          w: r.width, h: r.height, transform: getComputedStyle(el).transform
        };
        const arrow = el.querySelector('.pad-arrow');
        if (arrow) out.arrow = getComputedStyle(arrow).transform;
        return out;
      }, sel);
    }
    function assertSameSpot(sel, base, other, label) {
      assert.ok(Math.abs(other.cx - base.cx) <= 0.6, sel + ' ' + label + ' cx moved: ' + base.cx + ' -> ' + other.cx);
      assert.ok(Math.abs(other.cy - base.cy) <= 0.6, sel + ' ' + label + ' cy moved: ' + base.cy + ' -> ' + other.cy);
      assert.ok(Math.abs(other.w - base.w) <= 0.6, sel + ' ' + label + ' width changed: ' + base.w + ' -> ' + other.w);
      assert.ok(Math.abs(other.h - base.h) <= 0.6, sel + ' ' + label + ' height changed: ' + base.h + ' -> ' + other.h);
      assert.strictEqual(other.transform, base.transform, sel + ' ' + label + ' transform changed');
      if (base.arrow !== undefined) assert.strictEqual(other.arrow, base.arrow, sel + ' ' + label + ' arrow rotated/moved');
    }

    const targets = ['#disconnectBtn', '#backBtn', '#fwdBtn', '#upBtn', '#downBtn', '#leftBtn', '#rightBtn',
      '#toggleBtn', '#goBackBtn', '#muteBtn', '#fsBtn', '#nextBtn', '#rateBtn', '#skipAdBtn', '#channelList .channel'];
    for (const sel of targets) {
      const base = await measure(sel);
      /* :active -- real mouse press, released outside the element
         so no click action fires. */
      const box = await page.evaluate((s) => {
        const r = document.querySelector(s).getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }, sel);
      await page.mouse.move(box.x, box.y);
      await page.mouse.down();
      await page.waitForTimeout(260); /* past the 90ms press transition */
      const act = await measure(sel);
      await page.mouse.move(4, 4);
      await page.mouse.up();
      await page.waitForTimeout(200);
      assertSameSpot(sel, base, act, ':active');
      /* .pending -- the ACK-wait state must not move the button either. */
      await page.evaluate((s) => document.querySelector(s).classList.add('pending'), sel);
      await page.waitForTimeout(260);
      const pen = await measure(sel);
      await page.evaluate((s) => document.querySelector(s).classList.remove('pending'), sel);
      assertSameSpot(sel, base, pen, '.pending');
    }
    await page.close();
  });
}
