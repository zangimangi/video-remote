'use strict';
/* Mock-page tests for extension/content.js in headless Chromium
   (playwright-core). Skipped when playwright-core is not installed. */
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

let pw = null;
try { pw = require('playwright-core'); } catch (e) {
  try { pw = require('/tmp/pwcheck/node_modules/playwright-core'); } catch (e2) { pw = null; }
}

const EXT = path.join(__dirname, '..', 'extension');
const CHROME_STUB = `
  window.__states = [];
  window.__listener = null;
  window.chrome = { runtime: {
    onMessage: { addListener: function (fn) { window.__listener = fn; } },
    sendMessage: function (msg, cb) { window.__states.push(msg); if (cb) cb(); },
    lastError: null
  } };
`;

async function loadContent(page, url, html) {
  await page.route('**/*', (route) => {
    const u = route.request().url();
    if (u === url || u.startsWith(url.split('?')[0])) {
      route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: '<meta charset="utf-8">' + html });
    } else {
      route.fulfill({ status: 200, contentType: 'text/plain', body: '' });
    }
  });
  await page.goto(url, { waitUntil: 'load' });
  await page.evaluate(CHROME_STUB);
  await page.addScriptTag({ path: path.join(EXT, 'lib', 'logic.js') });
  await page.addScriptTag({ path: path.join(EXT, 'content.js') });
  await page.waitForFunction(() => !!window.__listener);
}

function cmd(page, msg) {
  return page.evaluate((m) => new Promise((resolve) => {
    window.__listener(Object.assign({ kind: 'vr-command' }, m), {}, resolve);
  }), msg);
}

if (!pw) {
  test('content mock tests (playwright-core unavailable)', { skip: true }, () => {});
} else {
  let browser = null;
  test.before(async () => {
    try { browser = await pw.chromium.launch(); } catch (e) { browser = null; }
  });
  test.after(async () => { if (browser) await browser.close(); });

  function pageOrSkip(t) {
    if (!browser) { t.skip('chromium launch failed'); return null; }
    return browser.newPage();
  }

  test('next: clicks .ytp-next-button when present', async (t) => {
    const page = await pageOrSkip(t); if (!page) return;
    await loadContent(page, 'https://www.youtube.com/watch?v=main', `
      <video></video>
      <button class="ytp-next-button" onclick="window.__clicks.push('nextbtn')">Next</button>
      <script>window.__clicks = [];</script>`);
    const res = await cmd(page, { command: 'next' });
    assert.strictEqual(res.ok, true);
    assert.deepStrictEqual(await page.evaluate(() => window.__clicks), ['nextbtn']);
    await page.close();
  });

  test('next: falls back to the playlist next item', async (t) => {
    const page = await pageOrSkip(t); if (!page) return;
    await loadContent(page, 'https://www.youtube.com/watch?v=p1&list=PL1', `
      <video></video>
      <ytd-playlist-panel-video-renderer selected>
        <a id="thumbnail" href="/watch?v=p1"><span id="video-title">P1</span></a>
      </ytd-playlist-panel-video-renderer>
      <ytd-playlist-panel-video-renderer>
        <a id="thumbnail" href="/watch?v=p2" onclick="window.__clicks.push('p2');event.preventDefault()"><span id="video-title">P2</span></a>
      </ytd-playlist-panel-video-renderer>
      <script>window.__clicks = [];</script>`);
    const res = await cmd(page, { command: 'next' });
    assert.strictEqual(res.ok, true);
    assert.deepStrictEqual(await page.evaluate(() => window.__clicks), ['p2']);
    await page.close();
  });

  test('next: falls back to the first related candidate (navigation)', async (t) => {
    const page = await pageOrSkip(t); if (!page) return;
    await loadContent(page, 'https://www.youtube.com/watch?v=main2', `
      <video></video>
      <ytd-compact-video-renderer>
        <a id="thumbnail" href="/watch?v=rel1"><img src=""><span id="video-title">Related 1</span></a>
      </ytd-compact-video-renderer>`);
    await page.evaluate(() => {
      window.__listener({ kind: 'vr-command', command: 'next' }, {}, () => {});
    }).catch(() => {});
    await page.waitForURL(/v=rel1/, { timeout: 5000 });
    assert.ok(page.url().includes('v=rel1'));
    await page.close();
  });

  test('nav mode: highlight moves spatially, select clicks, skipAd clicks', async (t) => {
    const page = await pageOrSkip(t); if (!page) return;
    let links = '';
    for (let i = 1; i <= 9; i++) links += `<a href="/watch/${i}"><img alt="Video ${i}"></a>`;
    await loadContent(page, 'https://example.com/movie', `
      <style>a{display:block;width:100px;height:80px}img{width:100px;height:80px}</style>
      <div style="display:grid;grid-template-columns:repeat(3,110px);gap:10px">${links}</div>
      <button id="skipbtn">広告をスキップ</button>
      <script>
        window.__clicks = [];
        document.querySelectorAll('a').forEach(a => a.addEventListener('click', e => {
          e.preventDefault(); window.__clicks.push(a.getAttribute('href'));
        }));
        document.getElementById('skipbtn').addEventListener('click', () => window.__clicks.push('skip'));
      </script>`);

    // state reports the ad as skippable
    const adOk = await page.evaluate(() =>
      window.__states.some(m => m.payload && m.payload.state && m.payload.state.adSkippable));
    assert.ok(adOk, 'expected a state with adSkippable=true');

    let res = await cmd(page, { command: 'navStart' });
    assert.strictEqual(res.ok, true);
    const hl = () => page.evaluate(() => {
      const el = document.querySelector('.vr-nav-highlight');
      return el ? el.getAttribute('href') : null;
    });
    assert.strictEqual(await hl(), '/watch/1');
    res = await cmd(page, { command: 'navMove', dir: 'right' });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(await hl(), '/watch/2');
    res = await cmd(page, { command: 'navMove', dir: 'down' });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(await hl(), '/watch/5');
    await page.waitForFunction(() => {
      const s = window.__states[window.__states.length - 1];
      return s && s.payload && s.payload.state.navActive && s.payload.state.navTitle === 'Video 5';
    }, null, { timeout: 5000 });

    res = await cmd(page, { command: 'navSelect' });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(await hl(), null);
    assert.ok((await page.evaluate(() => window.__clicks)).includes('/watch/5'));

    res = await cmd(page, { command: 'skipAd' });
    assert.strictEqual(res.ok, true);
    assert.ok((await page.evaluate(() => window.__clicks)).includes('skip'));
    await page.close();
  });

  test('nav/skip on a page without candidates or skip button -> NAK reasons', async (t) => {
    const page = await pageOrSkip(t); if (!page) return;
    await loadContent(page, 'https://example.com/plain', '<p>hello</p>');
    let res = await cmd(page, { command: 'navStart' });
    assert.deepStrictEqual([res.ok, res.reason], [false, 'no-candidate']);
    res = await cmd(page, { command: 'skipAd' });
    assert.deepStrictEqual([res.ok, res.reason], [false, 'no-skip-button']);
    await page.evaluate(() => history.pushState({}, '', '#frag'));
    res = await cmd(page, { command: 'goBack' });
    assert.strictEqual(res.ok, true);
    await page.close();
  });
}
