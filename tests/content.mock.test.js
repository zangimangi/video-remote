'use strict';
/* Mock-page tests for extension/content.js in headless Chromium
   (playwright-core). Skipped when playwright-core is not installed. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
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

  test('navMove as the FIRST press: starts the highlight and moves in one step (v0.5.1)', async (t) => {
    const page = await pageOrSkip(t); if (!page) return;
    let links = '';
    for (let i = 1; i <= 9; i++) links += `<a href="/watch/${i}"><img alt="Video ${i}"></a>`;
    await loadContent(page, 'https://example.com/grid', `
      <style>a{display:block;width:100px;height:80px}img{width:100px;height:80px}</style>
      <div style="display:grid;grid-template-columns:repeat(3,110px);gap:10px">${links}</div>
      <script>
        document.querySelectorAll('a').forEach(a => a.addEventListener('click', e => e.preventDefault()));
      </script>`);
    const hl = () => page.evaluate(() => {
      const el = document.querySelector('.vr-nav-highlight');
      return el ? el.getAttribute('href') : null;
    });
    assert.strictEqual(await hl(), null);
    /* No navStart first: a single navMove must raise the highlight
       (starting on the first item) AND move right to the 2nd item. */
    let res = await cmd(page, { command: 'navMove', dir: 'right' });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(await hl(), '/watch/2');
    await page.waitForFunction(() => {
      const s = window.__states[window.__states.length - 1];
      return s && s.payload && s.payload.state.navActive && s.payload.state.navTitle === 'Video 2';
    }, null, { timeout: 5000 });
    /* goBack drops the highlight (push a same-document history
       entry first so back() stays on this page). */
    await page.evaluate(() => history.pushState({}, '', '#frag'));
    res = await cmd(page, { command: 'goBack' });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(await hl(), null);
    await page.close();
  });

  test('youtube lockup markup: nav finds candidates (regression: no-candidate bug)', async (t) => {
    const page = await pageOrSkip(t); if (!page) return;
    let items = '';
    for (let i = 1; i <= 4; i++) {
      items += `<ytd-compact-video-renderer>
        <yt-lockup-view-model>
          <a class="yt-lockup-view-model__content-image" href="/watch?v=lk${i}"><img src="" alt=""></a>
          <div class="yt-lockup-metadata-view-model">
            <a class="yt-lockup-metadata-view-model__title-link" href="/watch?v=lk${i}">
              <span class="yt-lockup-metadata-view-model__title">Lockup Video ${i}</span></a>
          </div>
        </yt-lockup-view-model>
      </ytd-compact-video-renderer>`;
    }
    await loadContent(page, 'https://www.youtube.com/watch?v=mainA', `
      <video></video><div id="related">${items}</div>
      <script>
        window.__clicks = [];
        document.querySelectorAll('a').forEach(a => a.addEventListener('click', e => {
          e.preventDefault(); window.__clicks.push(a.getAttribute('href'));
        }));
      </script>`);
    let res = await cmd(page, { command: 'navStart' });
    assert.strictEqual(res.ok, true, 'navStart must succeed on lockup markup');
    await page.waitForFunction(() => {
      const s = window.__states[window.__states.length - 1];
      return s && s.payload && s.payload.state.navActive && s.payload.state.navTitle === 'Lockup Video 1';
    }, null, { timeout: 5000 });
    res = await cmd(page, { command: 'navMove', dir: 'down' });
    assert.strictEqual(res.ok, true);
    res = await cmd(page, { command: 'navSelect' });
    assert.strictEqual(res.ok, true);
    const clicks = await page.evaluate(() => window.__clicks);
    assert.ok(clicks.some(h => h.includes('v=lk')), 'expected a lockup link click, got ' + JSON.stringify(clicks));
    await page.close();
  });

  test('youtube collapsed playlist panel: nav uses related videos (regression)', async (t) => {
    const page = await pageOrSkip(t); if (!page) return;
    let rel = '', pl = '';
    for (let i = 1; i <= 3; i++) {
      rel += `<ytd-compact-video-renderer>
        <a id="thumbnail" href="/watch?v=rel${i}"><img src=""></a>
        <span id="video-title">Related ${i}</span>
      </ytd-compact-video-renderer>`;
    }
    for (let i = 1; i <= 2; i++) {
      pl += `<ytd-playlist-panel-video-renderer>
        <a id="thumbnail" href="/watch?v=pl${i}"><img src=""></a>
        <span id="video-title">Playlist ${i}</span>
      </ytd-playlist-panel-video-renderer>`;
    }
    await loadContent(page, 'https://www.youtube.com/watch?v=mainB&list=PLx', `
      <video></video>
      <div id="playlist" style="display:none">${pl}</div>
      <div id="related">${rel}</div>
      <script>
        window.__clicks = [];
        document.querySelectorAll('a').forEach(a => a.addEventListener('click', e => {
          e.preventDefault(); window.__clicks.push(a.getAttribute('href'));
        }));
      </script>`);
    const res = await cmd(page, { command: 'navStart' });
    assert.strictEqual(res.ok, true, 'navStart must succeed despite the hidden playlist panel');
    // the highlight starts on the first *sized* item: a related video, not a hidden playlist item
    await page.waitForFunction(() => {
      const s = window.__states[window.__states.length - 1];
      return s && s.payload && s.payload.state.navActive && s.payload.state.navTitle === 'Related 1';
    }, null, { timeout: 5000 });
    const res2 = await cmd(page, { command: 'navSelect' });
    assert.strictEqual(res2.ok, true);
    assert.ok((await page.evaluate(() => window.__clicks)).includes('/watch?v=rel1'));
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

  /* ---------- v0.5.4/v0.5.5: site-native fullscreen ----------
     document.fullscreenElement is faked with a defineProperty stub
     so the mock page can play the role of the site's own fullscreen
     machinery (button clicks / requestFullscreen that "work"). */

  const FS_STUB = `
    window.__fsEl = null;
    Object.defineProperty(document, 'fullscreenElement', {
      configurable: true, get: function () { return window.__fsEl; }
    });
    window.__enterFs = function (el) {
      window.__fsEl = el;
      document.dispatchEvent(new Event('fullscreenchange'));
    };
  `;

  /* ---------- v0.5.5: YouTube fullscreen is the 'f' key ----------
     The mock page plays YouTube: a keydown handler on the document
     toggles the (stubbed) fullscreen when it receives 'f', exactly
     like the real player's shortcut. The content side must send
     keydown -> keypress -> keyup with key/code/keyCode set, and
     judge the result by document.fullscreenElement. */

  const YT_F_PAGE = `
      <div class="html5-video-player">
        <video></video>
        <button class="ytp-fullscreen-button">全画面</button>
      </div>
      <script>
        ${FS_STUB}
        window.__keys = [];
        var player = document.querySelector('.html5-video-player');
        ['keydown', 'keypress', 'keyup'].forEach(function (type) {
          document.addEventListener(type, function (e) {
            window.__keys.push({ type: e.type, key: e.key, code: e.code, keyCode: e.keyCode, trusted: e.isTrusted });
            if (type === 'keydown' && e.key === 'f') {
              if (window.__fsEl) {
                window.__fsEl = null;
                document.dispatchEvent(new Event('fullscreenchange'));
              } else {
                window.__enterFs(player);
              }
            }
          });
        });
      </script>`;

  test('toggleFullscreen (YouTube, v0.5.5): the f key toggles fullscreen on and off', async (t) => {
    const page = await pageOrSkip(t); if (!page) return;
    await loadContent(page, 'https://www.youtube.com/watch?v=fs1', YT_F_PAGE);
    let res = await cmd(page, { command: 'toggleFullscreen' });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.via, 'key-f');
    assert.deepStrictEqual(res.attempts, [{ step: 'key-f', ok: true }]);
    assert.strictEqual(await page.evaluate(() => !!document.fullscreenElement), true);
    /* The full key sequence arrived, with the properties YouTube's
       handler reads. (isTrusted is false for synthetic events --
       that is exactly why the background tries the trusted CDP
       route first; see background.test.js.) */
    const keys = await page.evaluate(() => window.__keys);
    assert.deepStrictEqual(keys.map((k) => k.type), ['keydown', 'keypress', 'keyup']);
    assert.deepStrictEqual(keys.map((k) => k.key), ['f', 'f', 'f']);
    assert.deepStrictEqual(keys.map((k) => k.code), ['KeyF', 'KeyF', 'KeyF']);
    assert.deepStrictEqual(keys.map((k) => k.keyCode), [70, 70, 70]);
    assert.deepStrictEqual(keys.map((k) => k.trusted), [false, false, false]);

    /* Second press: f toggles back out. */
    res = await cmd(page, { command: 'toggleFullscreen' });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.via, 'key-f-exit');
    assert.strictEqual(await page.evaluate(() => !!document.fullscreenElement), false);
    await page.close();
  });

  test('toggleFullscreen (YouTube, v0.5.5): f does nothing -> NAK fullscreen-denied, no other route tried', async (t) => {
    const page = await pageOrSkip(t); if (!page) return;
    await loadContent(page, 'https://www.youtube.com/watch?v=fs3', `
      <div class="html5-video-player">
        <video></video>
        <button class="ytp-fullscreen-button">全画面</button>
      </div>
      <script>
        ${FS_STUB}
        window.__fsCalls = [];
        document.querySelector('.html5-video-player').requestFullscreen = function () {
          window.__fsCalls.push('player'); return Promise.resolve();
        };
        document.querySelector('video').requestFullscreen = function () {
          window.__fsCalls.push('video'); return Promise.resolve();
        };
        document.querySelector('.ytp-fullscreen-button').addEventListener('click', function () {
          window.__fsCalls.push('yt-button');
        });
      </script>`);
    const res = await cmd(page, { command: 'toggleFullscreen' });
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.reason, 'fullscreen-denied');
    assert.deepStrictEqual(res.attempts, [{ step: 'key-f', ok: false }]);
    /* The v0.5.4 routes (button / player / video) are NOT tried any more. */
    assert.deepStrictEqual(await page.evaluate(() => window.__fsCalls), []);
    await page.close();
  });

  test('toggleFullscreen (generic): video requestFullscreen rejection -> NAK fullscreen-denied', async (t) => {
    const page = await pageOrSkip(t); if (!page) return;
    await loadContent(page, 'https://example.com/watch', `
      <video></video>
      <script>
        ${FS_STUB}
        document.querySelector('video').requestFullscreen = function () {
          return Promise.reject(new DOMException('gesture required', 'NotAllowedError'));
        };
      </script>`);
    const res = await cmd(page, { command: 'toggleFullscreen' });
    assert.deepStrictEqual([res.ok, res.reason], [false, 'fullscreen-denied']);
    assert.deepStrictEqual(res.attempts, [{ step: 'video', ok: false }]);
    await page.close();
  });

  /* ---------- v0.5.5: pre-playback service screens (Netflix profile picker) ----------
     A multi-page loader: the chrome stub + logic + content are
     re-injected on every navigation (addInitScript), so a profile
     click that navigates to a watch page keeps the content script,
     like the real extension. */
  async function loadSite(page, pages, startUrl) {
    await page.route('**/*', (route) => {
      const u = route.request().url();
      for (const key of Object.keys(pages)) {
        if (u === key) {
          route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: '<meta charset="utf-8">' + pages[key] });
          return;
        }
      }
      route.fulfill({ status: 200, contentType: 'text/plain', body: '' });
    });
    await page.addInitScript(CHROME_STUB);
    await page.addInitScript({ path: path.join(EXT, 'lib', 'logic.js') });
    await page.addInitScript({ path: path.join(EXT, 'content.js') });
    await page.goto(startUrl, { waitUntil: 'load' });
    await page.waitForFunction(() => !!window.__listener);
  }

  const PROFILE_PAGE = `
      <style>
        .profile{display:inline-block;width:130px;height:170px;margin:10px;background:#333;color:#fff;text-align:center;vertical-align:top}
        .profile img{width:130px;height:130px;display:block}
        .pname{display:block;padding-top:8px}
      </style>
      <h1>誰が視聴しますか？</h1>
      <div id="profiles">
        <div class="profile" role="button" tabindex="0" data-name="Taro"><img alt=""><span class="pname">Taro</span></div>
        <div class="profile" role="button" tabindex="0" data-name="Hanako"><img alt=""><span class="pname">Hanako</span></div>
        <div class="profile" role="button" tabindex="0" data-name="Kids"><img alt=""><span class="pname">Kids</span></div>
      </div>
      <script>
        window.__clicks = [];
        document.querySelectorAll('.profile').forEach(function (el) {
          el.addEventListener('click', function () { window.__clicks.push(el.getAttribute('data-name')); });
        });
      </script>`;

  function lastState(page) {
    return page.evaluate(() => {
      const s = window.__states[window.__states.length - 1];
      return s && s.payload ? s.payload.state : null;
    });
  }

  test('profile picker (no <video>): state reports the service; highlight + select work via the clickable fallback', async (t) => {
    const page = await pageOrSkip(t); if (!page) return;
    await loadSite(page, { 'https://www.netflix.com/browse': PROFILE_PAGE }, 'https://www.netflix.com/browse');
    await page.waitForFunction(() => {
      const s = window.__states[window.__states.length - 1];
      return s && s.payload && s.payload.state.serviceId === 'netflix';
    }, null, { timeout: 5000 });
    const st = await lastState(page);
    assert.strictEqual(st.hasVideo, false);
    assert.strictEqual(st.serviceId, 'netflix');

    const hlName = () => page.evaluate(() => {
      const el = document.querySelector('.vr-nav-highlight');
      return el ? el.getAttribute('data-name') : null;
    });
    /* First press: highlight starts on the first profile AND moves right. */
    let res = await cmd(page, { command: 'navMove', dir: 'right' });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(await hlName(), 'Hanako');
    await page.waitForFunction(() => {
      const s = window.__states[window.__states.length - 1];
      return s && s.payload && s.payload.state.navActive && s.payload.state.navTitle.indexOf('Hanako') !== -1;
    }, null, { timeout: 5000 });

    res = await cmd(page, { command: 'navSelect' });
    assert.strictEqual(res.ok, true);
    assert.deepStrictEqual(await page.evaluate(() => window.__clicks), ['Hanako']);
    assert.strictEqual(await hlName(), null);

    /* Playback commands on a video-less screen are still honest NAKs. */
    res = await cmd(page, { command: 'toggle' });
    assert.deepStrictEqual([res.ok, res.reason], [false, 'no-video']);
    await page.close();
  });

  test('profile select navigates within the same tab: video control takes over on the watch page', async (t) => {
    const page = await pageOrSkip(t); if (!page) return;
    const watchLinks = [1, 2, 3].map((i) =>
      `<a href="/watch/${i}"><img alt="Episode ${i}"></a>`).join('');
    const pages = {
      'https://www.netflix.com/browse': PROFILE_PAGE.replace(
        "window.__clicks.push(el.getAttribute('data-name'));",
        "window.__clicks.push(el.getAttribute('data-name')); if (el.getAttribute('data-name') === 'Taro') location.href = '/watch/9001';"),
      'https://www.netflix.com/watch/9001': `
        <style>a{display:inline-block;width:100px;height:80px}img{width:100px;height:80px}</style>
        <video></video>
        <div>${watchLinks}</div>
        <script>
          document.querySelectorAll('a').forEach(a => a.addEventListener('click', e => e.preventDefault()));
        </script>`
    };
    await loadSite(page, pages, 'https://www.netflix.com/browse');
    let res = await cmd(page, { command: 'navStart' });
    assert.strictEqual(res.ok, true);
    res = await cmd(page, { command: 'navSelect' }); // Taro -> navigates
    assert.strictEqual(res.ok, true);
    await page.waitForURL(/\/watch\/9001/, { timeout: 5000 });
    await page.waitForFunction(() => !!window.__listener);
    /* The watch page reports a video: the same tab is now a video target. */
    await page.waitForFunction(() => {
      const s = window.__states[window.__states.length - 1];
      return s && s.payload && s.payload.state.hasVideo === true;
    }, null, { timeout: 5000 });
    res = await cmd(page, { command: 'toggle' });
    assert.strictEqual(res.ok, true);
    /* Highlight nav on the watch page uses the video candidates again. */
    res = await cmd(page, { command: 'navMove', dir: 'right' });
    assert.strictEqual(res.ok, true);
    const hl = await page.evaluate(() => {
      const el = document.querySelector('.vr-nav-highlight');
      return el ? el.getAttribute('href') : null;
    });
    assert.strictEqual(hl, '/watch/2');
    await page.close();
  });

  test('toggleFullscreen: already in element fullscreen -> exits via exitFullscreen', async (t) => {
    const page = await pageOrSkip(t); if (!page) return;
    await loadContent(page, 'https://example.com/watch', `
      <video></video>
      <script>
        ${FS_STUB}
        window.__fsEl = document.querySelector('video');
        document.exitFullscreen = function () {
          window.__fsEl = null;
          document.dispatchEvent(new Event('fullscreenchange'));
          return Promise.resolve();
        };
      </script>`);
    const res = await cmd(page, { command: 'toggleFullscreen' });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.via, 'exit');
    assert.strictEqual(await page.evaluate(() => document.fullscreenElement), null);
    await page.close();
  });
}
