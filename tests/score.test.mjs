// Checks on how the scorer and the weekly review read Claude's answers. No model is called.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parse, parsePoints, line, prompt, pointsPrompt, tagsOf, fromPublic, publicView, isPrivate, privateReady, personalOf, knownTags } from '../scripts/score.mjs';
import { evidence, readProfile, due } from '../scripts/learn.mjs';
import { facts, readReview, suggest, withWanted } from '../scripts/review.mjs';

test('parse takes ratings in range, with a reason only for the good ones', () => {
  const got = parse('1: 7 | Shows how to price a retainer by outcome\n2: 3 | not wanted for a low one\n3) 10\n4: 12\n9: 5\nrubbish\n1: 2', 4);
  assert.deepEqual(got.get(1), { r: 7, why: 'Shows how to price a retainer by outcome', tags: [] });
  assert.deepEqual(got.get(2), { r: 3, why: '', tags: [] });
  assert.deepEqual(got.get(3), { r: 10, why: '', tags: [] });
  assert.equal(got.has(4), false); // 12 is out of range
  assert.equal(got.has(9), false); // no ninth item
  assert.equal(got.size, 3);
});
test('parse reads tags, with or without a reason after them', () => {
  const got = parse('1: 7 | how-to, pricing, client work | Shows how to price a retainer by outcome\n2: 2 | news, football\n3: 6 | How-To, Sleep\n4: 8 | explainer, <b>bad</b> | Explains how the thing works in plain terms', 4);
  assert.deepEqual(got.get(1), { r: 7, why: 'Shows how to price a retainer by outcome', tags: ['how-to', 'pricing', 'client work'] });
  assert.deepEqual(got.get(2), { r: 2, why: '', tags: ['news', 'football'] });
  assert.deepEqual(got.get(3).tags, ['how-to', 'sleep']); // case is folded
  assert.deepEqual(got.get(4).tags, []); // one bad tag and the list is not trusted
  assert.equal(tagsOf('a sentence that is clearly not a list of tags'), null);
  assert.equal(tagsOf('one, two, three, four, five, six, seven'), null);
  assert.deepEqual(tagsOf('news, news, tax, vat, hmrc, filing'), ['news', 'tax', 'vat', 'hmrc']);
  assert.deepEqual(tagsOf('pricing, how-to, sales'), ['how-to', 'pricing', 'sales']); // the kind of piece always comes first
  assert.deepEqual(tagsOf('bitcoin, investing'), ['other', 'bitcoin', 'investing']); // and "other" stands in when there is none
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
  assert.doesNotMatch(p, /told the app/);
  const mine = prompt([{ title: 'A title' }], { focus: ['Win clients'], topics: [] }, () => 'x', { rules: ['Less crypto'], likes: ['pricing services'], avoids: [], formats: [] }, ['pricing', 'sleep']);
  assert.match(mine, /Less crypto/); assert.match(mine, /Leans toward: pricing services/); assert.match(mine, /whenever one fits: pricing, sales/);
});
test('ratings are public only until the phone reads the private copy, and never come back', () => {
  const items = { a: { s: 8, t: ['how-to', 'pricing'], w: 'Shows how to price work', p: ['one', 'two'] }, b: { s: 2, t: [] } };
  const open = publicView(items, false, 'now'), shut = publicView(items, true, 'now');
  assert.deepEqual(open.scores, { a: 8, b: 2 }); assert.deepEqual(open.why, { a: 'Shows how to price work' }); assert.deepEqual(open.tags, { a: ['how-to', 'pricing'] });
  assert.deepEqual(shut, { scoredAt: 'now', tags: { a: ['how-to', 'pricing'] } });
  assert.deepEqual(fromPublic(open), { a: { s: 8, t: ['how-to', 'pricing'], w: 'Shows how to price work', p: ['one', 'two'] }, b: { s: 2 } });
  assert.equal(isPrivate(null, open), false); assert.equal(isPrivate(null, null), false);
  assert.equal(isPrivate(null, shut), true); // the public file alone says so, even with the private copy gone
  assert.equal(isPrivate({ publicOff: true }, open), true);
  const now = Date.parse('2026-12-05T12:00:00Z');
  assert.equal(privateReady({ priv: '2026-12-04T12:00:00Z' }, now), true);
  assert.equal(privateReady({ priv: '2026-11-20T12:00:00Z' }, now), false);
  assert.equal(privateReady({ priv: 'soon' }, now), false); assert.equal(privateReady(null, now), false);
});
test('your rules and the learned profile are cleaned, and a change in either is noticed', () => {
  const a = personalOf({ rules: [{ text: 'Less  crypto <b>' }, 'x', 42] }, { likes: ['pricing services'], avoids: [], formats: ['short how-to videos'] });
  assert.deepEqual(a.rules, ['Less crypto b']); assert.deepEqual(a.likes, ['pricing services']); assert.match(a.basis, /^[0-9a-f]{8}$/);
  assert.notEqual(personalOf({ rules: ['More joinery'] }, null).basis, a.basis);
  assert.equal(personalOf(null, null).basis, '');
  assert.deepEqual(knownTags({ a: { t: ['how-to', 'pricing'] }, b: { t: ['news', 'pricing', 'tax'] }, c: { t: ['other', 'pricing', 'tax'] } }), ['pricing']);
});

const phone = {
  sig: [{ a: 'up', id: 'i1', t: 'Pricing a retainer', g: ['how-to', 'pricing'], at: 2e12 }, { a: 'up', id: 'i1', t: 'Pricing a retainer', at: 2e12 }, { a: 'skip', id: 'i3', t: 'Ten shocking facts', g: ['news'], at: 2e12 }, { nope: 1 }],
  votes: { i1: { v: 1, s: 't1' }, i2: { v: 1, s: 't1' }, gone: { v: 1, s: 't1' }, i4: { v: -1, s: 't1' } },
  notes: [{ text: 'Use three tiers', done: '2026-12-04', item: { title: 'Pricing video' } }, { text: 'Try the jig <script>', item: { title: 'Joinery' } }],
  saved: [{ id: 'i2', title: 'Saved one' }], lean: { s1: 1.2, t1: -1 }, taste: { pricing: 2, football: -1.5, 'BAD TAG!': 3 }, rules: [{ text: 'Less crypto' }],
};
test('evidence gathers what you did, once each, with titles from the feed where the phone has none', () => {
  const f = { sources: [{ id: 's1', name: 'Source One' }, { id: 't1', name: 'Pricing' }], items: [{ id: 'i1', title: 'One' }, { id: 'i2', title: 'Two', tags: ['news', 'tax'] }, { id: 'i4', title: 'Four' }] };
  const { e, strong } = evidence(phone, f);
  assert.deepEqual(e.upvoted, [{ title: 'Pricing a retainer', tags: ['how-to', 'pricing'] }, { title: 'Two', tags: ['news', 'tax'] }]);
  assert.deepEqual(e.downvoted, [{ title: 'Four', tags: [] }]);
  assert.equal(e.notesActedOn[0].note, 'Use three tiers'); assert.equal(e.notesWritten[0].note, 'Try the jig script');
  assert.deepEqual(e.flickedPastInSeconds, [{ title: 'Ten shocking facts', tags: ['news'] }]);
  assert.deepEqual(e.sourcesLeanedToward, ['Source One']); assert.deepEqual(e.sourcesLeanedAwayFrom, ['Pricing']);
  assert.deepEqual(e.tagsThePhoneHasLearnedUp, ['pricing']); assert.deepEqual(e.tagsThePhoneHasLearnedDown, ['football']);
  assert.deepEqual(e.toldInTheirOwnWords, ['Less crypto']);
  assert.equal(strong, 2 + 1 + 2 + 1 + 1);
});
test('readProfile keeps short plain lines only, and the learner waits until there is enough to go on', () => {
  const p = readProfile('Sure: {"summary":"You use pricing pieces https://x.example/y","likes":["pricing services for small firms","<b>joinery jigs</b>",7],"avoids":[],"formats":["short how-to videos","long interviews","case studies","plain explainers","one too many"],"extra":"dropped"}');
  assert.equal(p.summary, 'You use pricing pieces'); assert.deepEqual(p.likes, ['pricing services for small firms', 'bjoinery jigs/b']); assert.equal(p.formats.length, 4); assert.equal(p.extra, undefined);
  assert.throws(() => readProfile('{"summary":"x","likes":[],"avoids":[]}')); assert.throws(() => readProfile('nothing'));
  const now = Date.parse('2026-12-10T12:00:00Z'), day = 864e5;
  assert.equal(due(null, {}, 3, now), false); assert.equal(due(null, {}, 9, now), true);
  assert.equal(due({ madeAt: new Date(now - 7 * day).toISOString() }, {}, 9, now), true);
  assert.equal(due({ madeAt: new Date(now - 3 * day).toISOString() }, { sig: [] }, 9, now), false);
  assert.equal(due({ madeAt: new Date(now - 3 * day).toISOString() }, { sig: Array.from({ length: 15 }, () => ({ a: 'up', id: 'x', at: now - day })) }, 9, now), true);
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
