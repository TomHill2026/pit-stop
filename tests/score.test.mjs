// Checks on how the scorer and the weekly review read Claude's answers. No model is called.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parse, parsePoints, line, prompt, pointsPrompt } from '../scripts/score.mjs';
import { facts, readReview, suggest, withWanted } from '../scripts/review.mjs';

test('parse takes ratings in range, with a reason only for the good ones', () => {
  const got = parse('1: 7 | Shows how to price a retainer by outcome\n2: 3 | not wanted for a low one\n3) 10\n4: 12\n9: 5\nrubbish\n1: 2', 4);
  assert.deepEqual(got.get(1), { r: 7, why: 'Shows how to price a retainer by outcome' });
  assert.deepEqual(got.get(2), { r: 3, why: '' });
  assert.deepEqual(got.get(3), { r: 10, why: '' });
  assert.equal(got.has(4), false); // 12 is out of range
  assert.equal(got.has(9), false); // no ninth item
  assert.equal(got.size, 3);
});
test('line strips links and markup from anything a model wrote', () => {
  assert.equal(line('  - **Read** this <script> at https://x.example/y now  ', 100), 'Read this script at now');
  assert.equal(line(undefined, 10), '');
});
test('parsePoints keeps two or three takeaways, or none', () => {
  const got = parsePoints('1: Charge for the result not the hours | Offer three tiers so the middle wins | Follow up within a day\n2: none\n3: too short | x\n7: ignored', 3);
  assert.equal(got.get(1).length, 3);
  assert.deepEqual(got.get(2), []);
  assert.deepEqual(got.get(3), []);
  assert.equal(got.has(7), false);
});
test('the prompts carry the goals and mark feed text as untrusted', () => {
  const p = prompt([{ title: 'A title', excerpt: 'short', long: 'the longer text' }], { focus: ['Win clients'], topics: ['pricing'], month: ['Land two retainers (under: Win clients)'] }, () => 'Winning clients');
  assert.match(p, /Win clients/); assert.match(p, /Land two retainers/); assert.match(p, /the longer text/); assert.match(p, /untrusted/);
  assert.match(pointsPrompt([{ title: 'T', long: 'body' }]), /untrusted/);
});

const feed = {
  categories: [{ id: 'owner', name: 'Owner skills' }, { id: 'comedy', name: 'Comedy' }],
  sources: [{ id: 's1', name: 'Source One', category: 'owner', type: 'youtube' }, { id: 't1', name: 'Pricing', category: 'owner', type: 'topic' }],
  items: [
    { id: 'i1', sourceId: 't1', score: 8, ch: 'UC1234567890123456789012', via: 'Good Channel' },
    { id: 'i2', sourceId: 't1', score: 6, ch: 'UC1234567890123456789012', via: 'Good Channel' },
    { id: 'i3', sourceId: 't1', score: 2, ch: 'UCaaaaaaaaaaaaaaaaaaaaaa', via: 'Weak Channel' },
    { id: 'i4', sourceId: 't1', score: 3, ch: 'UCaaaaaaaaaaaaaaaaaaaaaa', via: 'Weak Channel' },
  ],
};
test('facts adds up the week from the backup', () => {
  const now = Date.parse('2026-12-05T12:00:00');
  const f = facts({ mix: { owner: 50, comedy: 50 }, log: { '2026-12-05': { owner: 600000, comedy: 1800000, _search: 60000 } }, tally: { '2026-12-04': { doMs: 600000, note: 2, act: 1 } }, did: { '2026-12-03': 2 },
    notes: [{ text: 'Use the three tiers', at: '2026-12-04T10:00:00.000Z', item: { title: 'Pricing video' } }], lean: { s1: 1.2 }, votes: {} }, feed, now);
  assert.equal(f.minutesWatching, 41);
  assert.equal(f.categories.find((c) => c.id === 'comedy').shareOfTimePercent, 75);
  assert.equal(f.minutesDoing, 10); assert.equal(f.doCardsFinished, 2); assert.equal(f.notesWritten, 2);
  assert.deepEqual(f.watchedThrough, ['Source One']);
  assert.equal(f.notesThisWeek[0].note, 'Use the three tiers');
});
test('readReview accepts one balanced change between known categories, and nothing else', () => {
  const good = readReview('Here you go: {"headline":"You watched far more than you did this week","went":["One thing with 3 in it","Two things with 4","Three things with 5"],"mixChange":{"comedy":-5,"owner":5},"why":"Owner skills is your first goal","experiment":"Write one proposal by Friday"}', ['owner', 'comedy']);
  assert.deepEqual(good.mixChange, { comedy: -5, owner: 5 });
  assert.equal(good.went.length, 3);
  const bad = readReview('{"headline":"A headline that is long enough","went":[],"mixChange":{"comedy":-50,"owner":50,"hack":5},"why":"x","experiment":"y <b>https://a.b/c</b>"}', ['owner', 'comedy']);
  assert.deepEqual(bad.mixChange, {}); assert.equal(bad.why, ''); assert.equal(bad.experiment, 'y b');
  assert.throws(() => readReview('no json here', ['owner']));
});
test('suggest offers channels that keep scoring well and are not sources yet', () => {
  assert.deepEqual(suggest(feed).map((s) => [s.name, s.n, s.avg]), [['Good Channel', 2, 7]]);
  assert.deepEqual(suggest(feed, new Set(['UC1234567890123456789012'])), []);
});
test('withWanted adds only channels the feed itself found', () => {
  const text = '{\n  "_help": "x",\n  "categories": [\n    {"id":"owner","name":"Owner skills"}\n  ],\n  "sources": [\n    {"id":"s1","name":"Source One","category":"owner","type":"youtube","channelId":"UCzzzzzzzzzzzzzzzzzzzzzz"}\n  ]\n}\n';
  const { add, text: out } = withWanted(text, [
    { channelId: 'UC1234567890123456789012', name: 'A name typed elsewhere', category: 'owner' },
    { channelId: 'UCnotinthefeed0000000000', name: 'Nope', category: 'owner' },
    { channelId: 'UCaaaaaaaaaaaaaaaaaaaaaa', name: 'Weak Channel', category: 'nosuchcategory' },
  ], feed);
  assert.deepEqual(add.map((a) => [a.id, a.name]), [['good-channel', 'Good Channel']]);
  assert.equal(JSON.parse(out).sources.length, 2);
  assert.deepEqual(withWanted(out, [{ channelId: 'UC1234567890123456789012', category: 'owner' }], feed).add, []); // already there
});
