'use strict';
const test = require('node:test');
const assert = require('node:assert');
const L = require('../extension/lib/logic.js');

test('generateCode: 6 chars from alphabet, deterministic rand', () => {
  assert.strictEqual(L.generateCode(() => 0), 'AAAAAA');
  const c = L.generateCode();
  assert.strictEqual(c.length, 6);
  assert.ok(L.isValidCode(c));
});

test('normalize/isValid: rejects confusing chars and bad length', () => {
  assert.strictEqual(L.normalizeCode('ab-c23 4'), 'ABC234');
  assert.ok(L.isValidCode('ABC234'));
  assert.ok(!L.isValidCode('ABO123')); // contains O/1
  assert.ok(!L.isValidCode('ABC23'));
});

test('peerIdForCode', () => {
  assert.strictEqual(L.peerIdForCode('ABC234'), 'vremote-abc234');
});

test('isVideoLikeHref: same host + hint, rejects cross host / plain page', () => {
  assert.ok(L.isVideoLikeHref('https://example.com/watch?v=1', 'example.com'));
  assert.ok(L.isVideoLikeHref('https://example.com/episode/3', 'example.com'));
  assert.ok(!L.isVideoLikeHref('https://other.com/watch?v=1', 'example.com'));
  assert.ok(!L.isVideoLikeHref('https://example.com/about', 'example.com'));
  assert.ok(!L.isVideoLikeHref('', 'example.com'));
});

test('dedupeCandidates: dedupe by url, drop title-less, limit', () => {
  const out = L.dedupeCandidates([
    { id: '1', url: 'https://a/1', title: 'A' },
    { id: '2', url: 'https://a/1', title: 'dup' },
    { id: '3', url: 'https://a/2', title: '' },
    { id: '4', url: 'https://a/3', title: 'C' }
  ], 20);
  assert.deepStrictEqual(out.map(c => c.title), ['A', 'C']);
});

test('findNextIndex: en/ja hints', () => {
  const d = [
    { ariaLabel: 'Back', title: '', text: '' },
    { ariaLabel: '', title: '', text: '次のエピソード' },
    { ariaLabel: 'Next', title: '', text: '' }
  ];
  assert.strictEqual(L.findNextIndex(d), 1);
  assert.strictEqual(L.findNextIndex([{ ariaLabel: 'Play', title: '', text: '再生' }]), -1);
  assert.strictEqual(L.findNextIndex([]), -1);
});

test('formatTime', () => {
  assert.strictEqual(L.formatTime(0), '0:00');
  assert.strictEqual(L.formatTime(65), '1:05');
  assert.strictEqual(L.formatTime(3661), '1:01:01');
  assert.strictEqual(L.formatTime(NaN), '0:00');
});

test('clampVolume / isSafeOpenUrl', () => {
  assert.strictEqual(L.clampVolume(1.5), 1);
  assert.strictEqual(L.clampVolume(-1), 0);
  assert.strictEqual(L.clampVolume('x'), 1);
  assert.ok(L.isSafeOpenUrl('https://example.com'));
  assert.ok(!L.isSafeOpenUrl('javascript:alert(1)'));
  assert.ok(!L.isSafeOpenUrl('not a url'));
});

test('connectUrlForCode / codeFromUrl / extractCodeFromText', () => {
  assert.strictEqual(L.connectUrlForCode('ABC234'), 'https://zangimangi.github.io/video-remote/?c=ABC234');
  assert.strictEqual(L.codeFromUrl('?c=ABC234'), 'ABC234');
  assert.strictEqual(L.codeFromUrl('?code=XYZ789'), 'XYZ789');
  assert.strictEqual(L.codeFromUrl('https://zangimangi.github.io/video-remote/?c=ABC234'), 'ABC234');
  assert.strictEqual(L.codeFromUrl('?c=ABO123'), ''); // invalid chars
  assert.strictEqual(L.codeFromUrl('?x=1'), '');
  assert.strictEqual(L.codeFromUrl(''), '');
  assert.strictEqual(L.extractCodeFromText('https://zangimangi.github.io/video-remote/?c=ABC234'), 'ABC234');
  assert.strictEqual(L.extractCodeFromText('ABC234'), 'ABC234');
  assert.strictEqual(L.extractCodeFromText('not a code!!'), '');
  assert.strictEqual(L.extractCodeFromText(''), '');
});

test('selectTarget: a tab without video never becomes / steals the target', () => {
  const noVid = { tabId: 2, state: { hasVideo: false, playing: false, title: 'plain', url: 'https://a/' } };
  assert.strictEqual(L.selectTarget(null, noVid, 100), null);
  const cur = { tabId: 1, hasVideo: true, playing: false, title: 'v', url: 'https://v/', updatedAt: 50 };
  assert.strictEqual(L.selectTarget(cur, noVid, 200), cur); // unchanged object
});

test('selectTarget (v0.5.5): a video-less SERVICE tab (profile picker) can become the target', () => {
  const nfProfile = { tabId: 2, state: { hasVideo: false, playing: false, title: 'Netflix', url: 'https://www.netflix.com/browse' } };
  const t = L.selectTarget(null, nfProfile, 100);
  assert.strictEqual(t.tabId, 2);
  assert.strictEqual(t.hasVideo, false);
  assert.strictEqual(t.playing, false);
  // same-tab refresh keeps it (and picks up the video when playback starts)
  const t2 = L.selectTarget(t, { tabId: 2, state: { hasVideo: true, playing: true, title: 'NF Movie', url: 'https://www.netflix.com/watch/1' } }, 200);
  assert.strictEqual(t2.tabId, 2);
  assert.strictEqual(t2.hasVideo, true);
  // a non-service video-less tab still never becomes the target
  const plain = { tabId: 3, state: { hasVideo: false, playing: false, title: 'x', url: 'https://example.com/' } };
  assert.strictEqual(L.selectTarget(null, plain, 300), null);
});

test('selectTarget (v0.5.5): a video-less service tab never steals from a video tab', () => {
  const nfProfile = { tabId: 2, state: { hasVideo: false, playing: false, title: 'Netflix', url: 'https://www.netflix.com/browse' } };
  const pausedVid = { tabId: 1, hasVideo: true, playing: false, title: 'v', url: 'https://www.youtube.com/watch?v=1', updatedAt: 50 };
  assert.strictEqual(L.selectTarget(pausedVid, nfProfile, 200), pausedVid);
  const playingVid = { tabId: 1, hasVideo: true, playing: true, title: 'v', url: 'https://www.youtube.com/watch?v=1', updatedAt: 50 };
  assert.strictEqual(L.selectTarget(playingVid, nfProfile, 200), playingVid);
  // but a video tab DOES take over from a video-less service target
  const nfTarget = { tabId: 2, hasVideo: false, playing: false, title: 'Netflix', url: 'https://www.netflix.com/browse', updatedAt: 60 };
  const vidInc = { tabId: 1, state: { hasVideo: true, playing: false, title: 'v', url: 'https://www.youtube.com/watch?v=1' } };
  assert.strictEqual(L.selectTarget(nfTarget, vidInc, 300).tabId, 1);
  // among video-less service tabs, the latest reporter wins
  const dzProfile = { tabId: 4, state: { hasVideo: false, playing: false, title: 'Disney+', url: 'https://www.disneyplus.com/home' } };
  assert.strictEqual(L.selectTarget(nfTarget, dzProfile, 400).tabId, 4);
});

test('selectTarget: first video tab becomes target; same-tab updates refresh it', () => {
  const inc = { tabId: 7, state: { hasVideo: true, playing: false, title: 'A', url: 'https://a/' } };
  const t1 = L.selectTarget(null, inc, 100);
  assert.strictEqual(t1.tabId, 7);
  const t2 = L.selectTarget(t1, { tabId: 7, state: { hasVideo: true, playing: true, title: 'A2', url: 'https://a/' } }, 200);
  assert.strictEqual(t2.tabId, 7);
  assert.strictEqual(t2.playing, true);
  assert.strictEqual(t2.title, 'A2');
});

test('selectTarget: playing beats paused; latest playing reporter wins', () => {
  const paused = { tabId: 1, hasVideo: true, playing: false, title: '', url: '', updatedAt: 10 };
  const playing2 = { tabId: 2, state: { hasVideo: true, playing: true, title: '', url: '' } };
  const t = L.selectTarget(paused, playing2, 20);
  assert.strictEqual(t.tabId, 2); // playing steals from paused
  // paused reporter must not steal from the playing target
  const paused3 = { tabId: 3, state: { hasVideo: true, playing: false, title: '', url: '' } };
  assert.strictEqual(L.selectTarget(t, paused3, 30), t);
  // a second playing tab (latest reporter) wins
  const playing3 = { tabId: 3, state: { hasVideo: true, playing: true, title: '', url: '' } };
  assert.strictEqual(L.selectTarget(t, playing3, 40).tabId, 3);
  // with nothing playing, the latest video reporter wins
  const pausedT = { tabId: 1, hasVideo: true, playing: false, title: '', url: '', updatedAt: 10 };
  assert.strictEqual(L.selectTarget(pausedT, paused3, 50).tabId, 3);
});

test('clearTargetOnRemoved / shouldRelayState', () => {
  const cur = { tabId: 5, hasVideo: true, playing: true, title: '', url: '', updatedAt: 1 };
  assert.strictEqual(L.clearTargetOnRemoved(cur, 5), null);
  assert.strictEqual(L.clearTargetOnRemoved(cur, 6), cur);
  assert.strictEqual(L.clearTargetOnRemoved(null, 5), null);
  assert.ok(L.shouldRelayState(cur, 5));
  assert.ok(!L.shouldRelayState(cur, 6));
  assert.ok(!L.shouldRelayState(null, 5));
});

test('SERVICES: 8 entries, unique ids, safe urls, favicon by domain', () => {
  assert.strictEqual(L.SERVICES.length, 8);
  const ids = L.SERVICES.map(s => s.id);
  assert.deepStrictEqual(ids, ['youtube', 'netflix', 'primevideo', 'disneyplus', 'unext', 'abema', 'tver', 'hulu']);
  assert.strictEqual(new Set(ids).size, 8);
  for (const s of L.SERVICES) {
    assert.ok(L.isSafeOpenUrl(s.url), s.id);
    assert.strictEqual(L.serviceById(s.id), s);
    assert.strictEqual(L.serviceFaviconUrl(s),
      'https://www.google.com/s2/favicons?domain=' + encodeURIComponent(s.domain) + '&sz=128');
  }
  assert.strictEqual(L.serviceById('nope'), null);
  assert.strictEqual(L.serviceFaviconUrl(null), '');
});

test('urlMatchesService / serviceForUrl: domain patterns per service', () => {
  const yt = L.serviceById('youtube'), nf = L.serviceById('netflix'), pv = L.serviceById('primevideo');
  assert.ok(L.urlMatchesService('https://www.youtube.com/watch?v=1', yt));
  assert.ok(L.urlMatchesService('https://m.youtube.com/', yt));
  assert.ok(!L.urlMatchesService('https://www.netflix.com/watch/1', yt));
  assert.ok(L.urlMatchesService('https://www.netflix.com/watch/1', nf));
  assert.ok(!L.urlMatchesService('https://notnetflix.com/', nf));
  assert.ok(!L.urlMatchesService('javascript:alert(1)', yt));
  assert.ok(!L.urlMatchesService('', yt));
  // Prime Video: primevideo.com and amazon /gp/video only
  assert.ok(L.urlMatchesService('https://www.primevideo.com/detail/x', pv));
  assert.ok(L.urlMatchesService('https://www.amazon.co.jp/gp/video/detail/B00X', pv));
  assert.ok(L.urlMatchesService('https://www.amazon.com/gp/video/detail/B00X', pv));
  assert.ok(!L.urlMatchesService('https://www.amazon.co.jp/dp/B00X', pv));
  assert.ok(!L.urlMatchesService('https://www.amazon.co.jp/', pv));
  // U-NEXT is the video subdomain only
  const un = L.serviceById('unext');
  assert.ok(L.urlMatchesService('https://video.unext.jp/playlist/x', un));
  assert.ok(!L.urlMatchesService('https://www.unext.jp/', un));
  // serviceForUrl resolves the first matching service
  assert.strictEqual(L.serviceForUrl('https://tver.jp/episodes/1').id, 'tver');
  assert.strictEqual(L.serviceForUrl('https://www.hulu.jp/watch/x').id, 'hulu');
  assert.strictEqual(L.serviceForUrl('https://abema.tv/video/x').id, 'abema');
  assert.strictEqual(L.serviceForUrl('https://www.disneyplus.com/play/x').id, 'disneyplus');
  assert.strictEqual(L.serviceForUrl('https://example.com/'), null);
});

test('selectTarget with channel: only the channel service can become / stay target', () => {
  const ytState = { tabId: 1, state: { hasVideo: true, playing: true, title: 'yt', url: 'https://www.youtube.com/watch?v=1' } };
  const nfState = { tabId: 2, state: { hasVideo: true, playing: false, title: 'nf', url: 'https://www.netflix.com/watch/2' } };
  // non-matching tab never becomes the target while a channel is set
  assert.strictEqual(L.selectTarget(null, ytState, 10, 'netflix'), null);
  // matching tab becomes the target
  const t = L.selectTarget(null, nfState, 20, 'netflix');
  assert.strictEqual(t.tabId, 2);
  // non-matching reporter does not steal from the channel target
  assert.strictEqual(L.selectTarget(t, ytState, 30, 'netflix'), t);
  // a stale target from another service is dropped / replaced
  const stale = { tabId: 1, hasVideo: true, playing: true, title: 'yt', url: 'https://www.youtube.com/watch?v=1', updatedAt: 5 };
  assert.strictEqual(L.selectTarget(stale, ytState, 40, 'netflix'), null);
  assert.strictEqual(L.selectTarget(stale, nfState, 50, 'netflix').tabId, 2);
  // no channel -> previous behavior
  assert.strictEqual(L.selectTarget(null, ytState, 60).tabId, 1);
  assert.ok(L.targetMatchesChannel(stale, null));
  assert.ok(L.targetMatchesChannel(stale, 'youtube'));
  assert.ok(!L.targetMatchesChannel(stale, 'netflix'));
  assert.ok(!L.targetMatchesChannel(null, 'netflix'));
});

test('selectTarget: app-window tabs are treated like normal tabs', () => {
  const appInc = { tabId: 9, windowType: 'app', state: { hasVideo: true, playing: true, title: 'app', url: 'https://www.youtube.com/watch?v=9' } };
  const t = L.selectTarget(null, appInc, 100);
  assert.strictEqual(t.tabId, 9);
  assert.strictEqual(t.windowType, 'app');
  // a paused normal tab does not steal from the playing app-window tab
  const paused = { tabId: 3, windowType: 'normal', state: { hasVideo: true, playing: false, title: '', url: 'https://a/' } };
  assert.strictEqual(L.selectTarget(t, paused, 110), t);
  // channel filter applies to app tabs too
  assert.strictEqual(L.selectTarget(null, appInc, 120, 'netflix'), null);
  assert.strictEqual(L.selectTarget(null, appInc, 130, 'youtube').tabId, 9);
});

test('navMoveIndex: spatial movement on a 3x3 grid', () => {
  const grid = [];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    grid.push({ left: c * 110, top: r * 110, width: 100, height: 100 });
  }
  // from center (4)
  assert.strictEqual(L.navMoveIndex(grid, 4, 'right'), 5);
  assert.strictEqual(L.navMoveIndex(grid, 4, 'left'), 3);
  assert.strictEqual(L.navMoveIndex(grid, 4, 'down'), 7);
  assert.strictEqual(L.navMoveIndex(grid, 4, 'up'), 1);
  // from top-left (0)
  assert.strictEqual(L.navMoveIndex(grid, 0, 'right'), 1);
  assert.strictEqual(L.navMoveIndex(grid, 0, 'down'), 3);
  assert.strictEqual(L.navMoveIndex(grid, 0, 'left'), -1);
  assert.strictEqual(L.navMoveIndex(grid, 0, 'up'), -1);
  // from bottom-right (8)
  assert.strictEqual(L.navMoveIndex(grid, 8, 'up'), 5);
  assert.strictEqual(L.navMoveIndex(grid, 8, 'right'), -1);
  // straight line wins over diagonal
  assert.strictEqual(L.navMoveIndex(grid, 1, 'down'), 4);
  // edge cases
  assert.strictEqual(L.navMoveIndex([], 0, 'right'), -1);
  assert.strictEqual(L.navMoveIndex(grid, -1, 'right'), 0);
  assert.strictEqual(L.navMoveIndex(grid, 99, 'down'), 0);
  assert.strictEqual(L.navMoveIndex(grid, 4, 'nowhere'), -1);
});

test('findSkipIndex: en/ja skip hints', () => {
  const d = [
    { ariaLabel: '', title: '', text: '再生' },
    { ariaLabel: '', title: '', text: '広告をスキップ' },
    { ariaLabel: 'Skip Ad', title: '', text: '' }
  ];
  assert.strictEqual(L.findSkipIndex(d), 1);
  assert.strictEqual(L.findSkipIndex([{ ariaLabel: 'Skip Ad', title: '', text: '' }]), 0);
  assert.strictEqual(L.findSkipIndex([{ ariaLabel: '', title: '', text: '次へ' }]), -1);
  assert.strictEqual(L.findSkipIndex([]), -1);
});

test('buildChannelList: service tabs + video tabs become channels, others excluded', () => {
  const tabs = [
    { id: 11, title: 'YT Video', url: 'https://www.youtube.com/watch?v=1', favIconUrl: 'yt.ico' },
    { id: 12, title: 'NF', url: 'https://www.netflix.com/watch/2', favIconUrl: '' },
    { id: 13, title: 'Plain', url: 'https://example.com/about', favIconUrl: '' },
    { id: 14, title: 'Some video page', url: 'https://videos.example.net/play/9', favIconUrl: 'v.ico' },
    { id: 15, title: 'Settings', url: 'chrome://settings', favIconUrl: '' }
  ];
  const states = {
    11: { hasVideo: true, playing: true, title: 'YT Video' },
    14: { hasVideo: true, playing: false, title: 'Some video page' }
  };
  const list = L.buildChannelList(tabs, states, 11);
  assert.deepStrictEqual(list.map(c => c.tabId), [11, 12, 14]); // 13: no service/no video, 15: not http
  assert.strictEqual(list[0].serviceId, 'youtube');
  assert.strictEqual(list[0].serviceName, 'YouTube');
  assert.strictEqual(list[0].active, true);
  assert.strictEqual(list[0].playing, true);
  assert.strictEqual(list[0].favIconUrl, 'yt.ico');
  assert.strictEqual(list[1].serviceId, 'netflix'); // service tab qualifies without a state report
  assert.strictEqual(list[1].active, false);
  assert.strictEqual(list[1].playing, false);
  assert.strictEqual(list[2].serviceId, null); // generic video tab: hostname as name
  assert.strictEqual(list[2].serviceName, 'videos.example.net');
  // target changes only the active flag
  const list2 = L.buildChannelList(tabs, states, 12);
  assert.deepStrictEqual(list2.map(c => c.active), [false, true, false]);
  assert.deepStrictEqual(L.buildChannelList([], states, null), []);
  assert.deepStrictEqual(L.buildChannelList(null, null, null), []);
});

test('nextChannelIndex: steps with wrap-around, unknown current starts at an end', () => {
  const list = [{ tabId: 11 }, { tabId: 12 }, { tabId: 13 }];
  assert.strictEqual(L.nextChannelIndex(list, 11, 1), 1);
  assert.strictEqual(L.nextChannelIndex(list, 12, 1), 2);
  assert.strictEqual(L.nextChannelIndex(list, 13, 1), 0); // wraps
  assert.strictEqual(L.nextChannelIndex(list, 11, -1), 2); // wraps back
  assert.strictEqual(L.nextChannelIndex(list, 12, -1), 0);
  assert.strictEqual(L.nextChannelIndex(list, 99, 1), 0); // unknown -> first
  assert.strictEqual(L.nextChannelIndex(list, 99, -1), 2); // unknown -> last
  assert.strictEqual(L.nextChannelIndex(list, null, 1), 0);
  assert.strictEqual(L.nextChannelIndex([], 11, 1), -1);
  assert.strictEqual(L.nextChannelIndex([{ tabId: 5 }], 5, 1), 0); // single channel stays
});

// Mock-page check of content-script pure helpers against a fake DOM-ish link set
test('generic candidate pipeline: href filter + dedupe (mock page data)', () => {
  const links = [
    { href: 'https://site.example/watch/1', title: ' Ep 1 ' },
    { href: 'https://site.example/watch/1', title: 'dup' },
    { href: 'https://site.example/about', title: 'About' },
    { href: 'https://cdn.other.example/video/9', title: 'cross' }
  ];
  const items = links
    .filter(l => L.isVideoLikeHref(l.href, 'site.example'))
    .map(l => ({ id: l.href, url: l.href, title: l.title.trim(), thumb: '', durationText: '', kind: 'video' }));
  const out = L.dedupeCandidates(items, 20);
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].title, 'Ep 1');
});

/* ---------- v0.5.0 UI review: titles, brands, rate cycle ---------- */
test('cleanTitle: strips leading "(n)" notification prefixes only', () => {
  assert.strictEqual(L.cleanTitle('(3) Some Video - YouTube'), 'Some Video - YouTube');
  assert.strictEqual(L.cleanTitle('(12) (2) News'), 'News');
  assert.strictEqual(L.cleanTitle('Normal Title'), 'Normal Title');
  assert.strictEqual(L.cleanTitle('(abc) Keep'), '(abc) Keep');
  assert.strictEqual(L.cleanTitle('Video (3) mid'), 'Video (3) mid');
  assert.strictEqual(L.cleanTitle(''), '');
  assert.strictEqual(L.cleanTitle(null), '');
});

test('buildChannelList: channel titles are cleaned', () => {
  const list = L.buildChannelList(
    [{ id: 1, title: '(5) Clip - YouTube', url: 'https://www.youtube.com/watch?v=x', favIconUrl: '' }],
    {}, null);
  assert.strictEqual(list.length, 1);
  assert.strictEqual(list[0].title, 'Clip - YouTube');
});

test('brandFor: known service brand color + initial, fallback for unknown', () => {
  assert.deepStrictEqual(L.brandFor('youtube', 'YouTube'), { initial: 'Y', color: '#ff0033' });
  assert.deepStrictEqual(L.brandFor('netflix', 'Netflix'), { initial: 'N', color: '#e50914' });
  const g = L.brandFor(null, 'videos.example.net');
  assert.strictEqual(g.initial, 'V');
  assert.ok(g.color && g.color !== '#ffffff');
  assert.strictEqual(L.brandFor(null, '').initial, '?');
});

test('nextRate: cycles 1 -> 1.25 -> 1.5 -> 2 -> 0.5 -> 0.75 -> 1', () => {
  assert.strictEqual(L.nextRate(1), 1.25);
  assert.strictEqual(L.nextRate(1.25), 1.5);
  assert.strictEqual(L.nextRate(1.5), 2);
  assert.strictEqual(L.nextRate(2), 0.5);
  assert.strictEqual(L.nextRate(0.5), 0.75);
  assert.strictEqual(L.nextRate(0.75), 1);
  assert.strictEqual(L.nextRate(3), 1); // unknown -> back to 1
});

/* ---------- v0.5.3: channel display filter (services first) ---------- */
test('displayChannels: only known services are shown when any exist', () => {
  const list = [
    { tabId: 11, serviceId: 'youtube' },
    { tabId: 12, serviceId: null },
    { tabId: 13, serviceId: 'netflix' },
    { tabId: 14, serviceId: null }
  ];
  assert.deepStrictEqual(L.displayChannels(list).map(c => c.tabId), [11, 13]); // order preserved
});

test('displayChannels: falls back to all channels when no service tab is open', () => {
  const list = [
    { tabId: 21, serviceId: null },
    { tabId: 22, serviceId: null }
  ];
  assert.deepStrictEqual(L.displayChannels(list).map(c => c.tabId), [21, 22]);
  assert.deepStrictEqual(L.displayChannels([]), []);
  assert.deepStrictEqual(L.displayChannels(null), []);
  assert.deepStrictEqual(L.displayChannels(undefined), []);
});
