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
