// Checks on the card dealer's building blocks and the backup format (public/lib.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { rng, shuffle, weightOf, fitOf, quotas, spaceOut, tidy, recallDue, pack, unpack, weakSources } from '../public/lib.js';

test('the same seed always deals the same order', () => {
  const a = shuffle([1, 2, 3, 4, 5, 6, 7, 8], rng('2026-12-05')), b = shuffle([1, 2, 3, 4, 5, 6, 7, 8], rng('2026-12-05')), c = shuffle([1, 2, 3, 4, 5, 6, 7, 8], rng('2026-12-06'));
  assert.deepEqual(a, b); assert.notDeepEqual(a, c);
  assert.deepEqual([...a].sort(), [1, 2, 3, 4, 5, 6, 7, 8]);
});
test('quotas follow the mix and always add up to the deck size', () => {
  const q = quotas({ a: 50, b: 30, c: 20, d: 0 }, ['a', 'b', 'c', 'd'], 30);
  assert.deepEqual(Object.fromEntries(q.map((x) => [x.id, x.n])), { a: 15, b: 9, c: 6 });
  for (const size of [1, 7, 30, 31]) assert.equal(quotas({ a: 33, b: 33, c: 34 }, ['a', 'b', 'c'], size).reduce((s, x) => s + x.n, 0), size);
  assert.deepEqual(quotas({}, ['a'], 10), []);
});
test('votes and fit scores pull within limits', () => {
  assert.equal(weightOf(0), 1); assert.equal(weightOf(2), 2); assert.equal(weightOf(100), 4); assert.equal(weightOf(-100), 0.25);
  assert.equal(fitOf(undefined), 1); assert.equal(fitOf(3), 1); assert.ok(fitOf(10) > 2 && fitOf(0) < 0.5);
});
test('spaceOut avoids the same source twice running when it can', () => {
  const deck = spaceOut(['a', 'a', 'b', 'c', 'a', 'b'].map((s, i) => ({ id: i, sourceId: s })));
  assert.equal(deck.length, 6);
  assert.notEqual(deck[0].sourceId, deck[1].sourceId);
});
test('tidy leaves one plain line', () => assert.equal(tidy(' a <b>b</b>\n see https://x.example/y  www.z.com now ', 50), 'a bb/b see now'));
test('a note comes back after a day, a week and a month, then stops', () => {
  const at = '2026-12-01T10:00:00.000Z', t = (days) => Date.parse(at) + days * 864e5;
  assert.equal(recallDue({ at, step: 0 }, t(0.5)), false);
  assert.equal(recallDue({ at, step: 0 }, t(1.1)), true);
  assert.equal(recallDue({ at, step: 1 }, t(3)), false);
  assert.equal(recallDue({ at, step: 1 }, t(8)), true);
  assert.equal(recallDue({ at, step: 2 }, t(31)), true);
  assert.equal(recallDue({ at, step: 3 }, t(400)), false);
  assert.equal(recallDue({ at, step: 0, done: '2026-12-02' }, t(5)), false);
  assert.equal(recallDue({ at, step: 0, dropped: '2026-12-02' }, t(5)), false);
});
test('a backup packs and unpacks to the same state, without today\'s cards', () => {
  const state = { mix: { a: 50 }, votes: { x: { v: 1 } }, notes: [{ id: 'n', text: 'hello' }], seen: { aaaaaaaaaaaa: '2026-12-01', bbbbbbbbbbbb: '2026-12-01', cccccccccccc: '2026-12-02', 'course:PL1:0': '2026-12-02', 'do:2026-12-02:7': '2026-12-02' },
    day: { date: '2026-12-05', usedMs: 1000, deck: [{ id: 'big' }] } };
  const p = pack(state);
  assert.equal(p.day.deck, undefined); assert.equal(p.day.usedMs, 1000); assert.ok(p.backupAt);
  assert.equal(p.seen.packed['2026-12-01'].length, 24);
  const back = unpack(JSON.parse(JSON.stringify(p)));
  assert.deepEqual(back.seen, { aaaaaaaaaaaa: '2026-12-01', bbbbbbbbbbbb: '2026-12-01', cccccccccccc: '2026-12-02', 'course:PL1:0': '2026-12-02' });
  assert.deepEqual(back.notes, state.notes); assert.equal(back.backupAt, undefined);
  assert.equal(state.day.deck.length, 1); // the live state is untouched
  assert.throws(() => unpack(null)); assert.throws(() => unpack([]));
});
test('weakSources lists low scorers and skipped ones, but never one you like', () => {
  const items = [...Array(10)].map((_, i) => ({ sourceId: 'low', score: 2 })).concat([...Array(10)].map(() => ({ sourceId: 'liked', score: 1 })), [...Array(3)].map(() => ({ sourceId: 'few', score: 0 })));
  const sources = ['low', 'liked', 'few', 'skipped', 'fine'].map((id) => ({ id, name: id, category: 'c', type: 'youtube' }));
  const weak = weakSources(items, sources, { skipped: -1.5 }, { liked: 2 });
  assert.deepEqual(weak.map((w) => w.id).sort(), ['low', 'skipped']);
});
