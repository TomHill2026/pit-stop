// Checks on the fetcher: run with `node --test`. No network is used.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFeed, decode, feedsFor, onTopic, isoSeconds, sameStory, linkStories, lean, applyScores, topicList } from '../scripts/fetch.mjs';

const RSS = `<?xml version="1.0"?><rss><channel><title>Example &amp; Co</title>
<item><title>First story</title><link>https://example.com/a</link><description><![CDATA[<p>Hello <b>world</b> &amp; all</p>]]></description><pubDate>Mon, 30 Nov 2026 10:00:00 GMT</pubDate></item>
<item><title>A podcast</title><guid isPermaLink="true">https://example.com/b</guid><enclosure url="https://example.com/b.mp3" type="audio/mpeg"/><itunes:duration>1:02:03</itunes:duration></item>
<item><title></title><link>https://example.com/none</link></item>
</channel></rss>`;
const ATOM = `<feed xmlns:yt="x" xmlns:media="y"><title>Channel</title>
<entry><yt:videoId>abc123DEF_-</yt:videoId><title>A video</title><link rel="alternate" href="https://www.youtube.com/watch?v=abc123DEF_-"/><published>2026-12-01T09:00:00+00:00</published>
<media:group><media:thumbnail url="https://i1.ytimg.com/vi/abc123DEF_-/hqdefault.jpg"/><media:description>${'Long description. '.repeat(40)}</media:description></media:group></entry></feed>`;

test('parseFeed reads RSS items, strips markup and skips items with no title', () => {
  const { feedTitle, items } = parseFeed(RSS);
  assert.equal(feedTitle, 'Example & Co');
  assert.equal(items.length, 2);
  assert.equal(items[0].url, 'https://example.com/a');
  assert.equal(items[0].excerpt, 'Hello world & all');
  assert.equal(items[0].published, '2026-11-30T10:00:00.000Z');
  assert.equal(items[1].audio, 'https://example.com/b.mp3');
  assert.equal(items[1].duration, 3723);
});
test('parseFeed reads a YouTube Atom entry and keeps a longer text for the scorer', () => {
  const [it] = parseFeed(ATOM).items;
  assert.equal(it.videoId, 'abc123DEF_-');
  assert.ok(it.excerpt.length <= 321);
  assert.ok(it.long.length > it.excerpt.length);
});
test('decode handles named and numeric entities', () => assert.equal(decode('a &amp; b &#39;c&#x27; &rsquo;'), "a & b 'c' ’"));
test('feedsFor expands a YouTube channel into its videos and Shorts feeds', () => {
  const feeds = feedsFor({ type: 'youtube', channelId: 'UCabcdefghijklmnopqrstuv', shorts: true });
  assert.deepEqual(feeds.map((f) => f.media), ['video', 'short']);
  assert.match(feeds[0].url, /playlist_id=UULFabcdefghijklmnopqrstuv$/);
});
test('onTopic wants most of the phrase present', () => {
  assert.equal(onTopic('consulting retainer pricing', { snippet: { title: 'How I price a consulting retainer', description: '' } }), true);
  assert.equal(onTopic('consulting retainer pricing', { snippet: { title: 'Top 10 goals of the season', description: '' } }), false);
});
test('isoSeconds reads YouTube durations', () => { assert.equal(isoSeconds('PT1H2M3S'), 3723); assert.equal(isoSeconds('PT45S'), 45); });

test('linkStories keeps one card for a story told by two outlets, and lists the other', () => {
  const now = new Date().toISOString();
  const items = [
    { id: 'a', sourceId: 's1', type: 'article', title: 'Central bank raises interest rates after inflation surprise', published: now },
    { id: 'b', sourceId: 's2', type: 'article', title: 'Inflation surprise: central bank raises interest rates', published: now },
    { id: 'c', sourceId: 's2', type: 'article', title: 'Local team wins the cup final on penalties', published: now },
  ];
  const copies = linkStories(items, [{ id: 's1', name: 'One' }, { id: 's2', name: 'Two' }]);
  assert.equal(copies, 1);
  const kept = items.find((x) => x.also), copy = items.find((x) => x.dup);
  assert.equal(copy.dup, kept.id);
  assert.equal(items[2].dup, undefined);
  assert.equal(sameStory(new Set(['a', 'b']), new Set(['a', 'b'])), false); // too short to call
});

test('lean trims what the phone never shows and drops nothing it needs', () => {
  const long = 'word '.repeat(100).trim();
  const s = lean({ id: '1', type: 'short', title: 'T', excerpt: long, videoId: 'abc', image: 'https://i1.ytimg.com/vi/abc/hqdefault.jpg', long });
  assert.ok(s.excerpt.length <= 91); assert.equal(s.image, undefined); assert.equal(s.long, undefined); assert.equal(s.title, 'T');
  const a = lean({ id: '2', type: 'article', title: 'T', excerpt: long, image: 'https://example.com/x.jpg' });
  assert.equal(a.excerpt, long); assert.equal(a.image, 'https://example.com/x.jpg');
  assert.equal(lean({ id: '3', type: 'video', title: 'T', excerpt: '' }).excerpt, undefined);
});

test('applyScores copies ratings, and only clean text for the ones good enough to show it', () => {
  const items = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd', why: 'stale', points: ['x'] }];
  const n = applyScores(items, {
    scores: { a: 8, b: 3, c: 11, d: 6 },
    why: { a: 'Shows how to price a retainer <b>now</b> https://evil.example/x', b: 'Should not appear because the rating is low', d: 'ok' },
    points: { a: ['First takeaway that is long enough', 'Second takeaway that is long enough', 42, 'Third one is also long enough', 'A fourth is dropped'], d: ['only one long enough here'] },
  });
  assert.equal(n, 3);
  assert.equal(items[0].score, 8);
  assert.equal(items[0].why, 'Shows how to price a retainer bnow/b');
  assert.equal(items[0].points.length, 3);
  assert.equal(items[1].why, undefined);
  assert.equal(items[2].score, undefined);
  assert.equal(items[3].why, undefined); assert.equal(items[3].points, undefined);
});
test('applyScores copies clean tags, and leaves no rating behind once the ratings are private', () => {
  const items = [{ id: 'a', score: 8, why: 'An older reason that was public', tags: ['old'] }, { id: 'b', score: 4 }];
  const n = applyScores(items, { tags: { a: ['how-to', 'pricing', 'Bad Tag', '<b>', 42, 'client work', 'tax', 'one too many'], b: 'nope' } });
  assert.equal(n, 0);
  assert.deepEqual(items[0], { id: 'a', tags: ['how-to', 'pricing', 'client work', 'tax'] });
  assert.deepEqual(items[1], { id: 'b' });
});

test('topicList accepts only well-formed topics', () => {
  const ok = { id: 'topic-x', name: 'X topic', category: 'topics', type: 'topic', query: 'x topic' };
  assert.deepEqual(topicList(JSON.stringify([ok, { ...ok, type: 'youtube' }, { id: 'topic-y' }, null])), [ok]);
  assert.deepEqual(topicList('not json'), []);
  assert.deepEqual(topicList(undefined), []);
});
