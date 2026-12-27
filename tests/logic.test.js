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
