#!/usr/bin/env node
// Pit Stop fetcher: reads sources.json, pulls every feed, writes public/feed.json.
// Also writes public/details.json: longer text for the scorer (scripts/score.mjs), which the phone never downloads.
// Zero dependencies. Node 18+.  Run: node scripts/fetch.mjs
import { readFile, writeFile, appendFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCES = path.join(ROOT, 'sources.json');
const OUT = path.join(ROOT, 'public', 'feed.json');
const DETAILS = path.join(ROOT, 'public', 'details.json'); // longer text for the scorer; the phone never downloads it
const TOPICS = path.join(ROOT, 'topics.local.json');       // your search topics, kept out of the repository (see privateTopics)
// The "New you" categories: the only ones scored against your goals, so the only ones that need the longer text.
const GOAL_CATS = new Set(['clients', 'owner', 'bodymind', 'hands', 'fuel', 'world', 'worldmore', 'selfreliance', 'topics']);
const LOG = path.join(ROOT, 'fetch.log');

const PER_FETCH = 10;        // newest items taken from each feed per run
const KEEP_PER_SOURCE = 20;  // items retained per source in feed.json
const MAX_AGE_DAYS = 45;     // older items are dropped (the newest 5 per source always stay)
const TIMEOUT_MS = 20000;
const CONCURRENCY = 8;
const UA = 'Mozilla/5.0 (compatible; PitStopFeed/1.0)';

// ---------- tiny RSS / Atom parser ----------
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', ndash: '–', mdash: '—', hellip: '…', pound: '£', euro: '€' };
export function decode(s = '') {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&([a-z]+);/gi, (m, n) => ENT[n.toLowerCase()] ?? m);
}
const cdata = (s = '') => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function tag(xml, name) {
  const m = xml.match(new RegExp(`<${esc(name)}(?:\\s[^>]*)?>([\\s\\S]*?)</${esc(name)}>`, 'i'));
  return m ? cdata(m[1]).trim() : '';
}
function attr(xml, name, a) {
  const m = xml.match(new RegExp(`<${esc(name)}\\s[^>]*?\\b${a}\\s*=\\s*["']([^"']+)["']`, 'i'));
  return m ? decode(m[1]) : '';
}
function text(html = '', max = 320) {
  let t = decode(decode(cdata(html)).replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ').trim();
  if (t.length > max) t = t.slice(0, max).replace(/\s+\S*$/, '') + '…';
  return t;
}
// Links to primary documents (bills, rulings, filings, official releases) found inside an article.
const DOC_HOSTS = /^https?:\/\/(?:[\w-]+\.)*(legislation\.gov\.uk|parliament\.uk|judiciary\.uk|bailii\.org|eur-lex\.europa\.eu|europarl\.europa\.eu|curia\.europa\.eu|congress\.gov|federalregister\.gov|supremecourt\.gov|uscourts\.gov|courtlistener\.com|justice\.gov|sec\.gov|treasury\.gov|federalreserve\.gov|bankofengland\.co\.uk|ecb\.europa\.eu|bis\.org|imf\.org|documentcloud\.org|icj-cij\.org|icc-cpi\.int|ohchr\.org|gov\.uk\/government\/(?:publications|consultations|statistics))/i;
function docLink(html, ownUrl) {
  let own = ''; try { own = new URL(ownUrl).hostname.replace(/^www\./, ''); } catch { /* no own url */ }
  for (const m of html.matchAll(/href=["'](https?:[^"']+)["']/gi)) {
    const u = decode(m[1]);
    if (!DOC_HOSTS.test(u)) continue;
    try { if (own && new URL(u).hostname.endsWith(own)) continue; } catch { continue; }
    return u;
  }
  return '';
}
function seconds(d) {
  if (!d) return 0;
  if (/^\d+$/.test(d)) return +d;
  return d.split(':').reduce((a, p) => a * 60 + (+p || 0), 0);
}

export function parseFeed(xml) {
  const isAtom = /<feed[\s>]/i.test(xml) && !/<rss[\s>]/i.test(xml);
  const head = xml.split(isAtom ? /<entry[\s>]/i : /<item[\s>]/i)[0];
  const feedTitle = text(tag(head, 'title'), 120);
  const feedImage = attr(head, 'itunes:image', 'href') || tag(tag(head, 'image'), 'url');
  const blocks = xml.match(isAtom ? /<entry[\s>][\s\S]*?<\/entry>/gi : /<item[\s>][\s\S]*?<\/item>/gi) || [];
  const items = blocks.slice(0, 40).map((b) => {
    const videoId = tag(b, 'yt:videoId');
    let url = '';
    if (isAtom) {
      url = (b.match(/<link[^>]*rel=["']alternate["'][^>]*href=["']([^"']+)["']/i) ||
             b.match(/<link[^>]*href=["']([^"']+)["'][^>]*rel=["']alternate["']/i) ||
             b.match(/<link[^>]*href=["']([^"']+)["']/i) || [])[1] || '';
    } else {
      url = tag(b, 'link') || (/<guid[^>]*isPermaLink=["']true["']/i.test(b) ? tag(b, 'guid') : '');
      if (!url && /^https?:/.test(tag(b, 'guid'))) url = tag(b, 'guid');
    }
    url = decode(url).trim();
    const encl = b.match(/<enclosure\s[^>]*>/gi) || [];
    const pick = (re) => { for (const e of encl) if (re.test(e)) return decode((e.match(/url=["']([^"']+)["']/i) || [])[1] || ''); return ''; };
    const audio = pick(/type=["']audio\//i) || pick(/\.(mp3|m4a)(\?|["'])/i);
    const body = tag(b, 'content:encoded') || tag(b, 'content') || '';
    const desc = tag(b, 'media:description') || tag(b, 'description') || tag(b, 'summary') || tag(b, 'itunes:summary') || body;
    const image = attr(b, 'media:thumbnail', 'url') || pick(/type=["']image\//i) ||
      ((b.match(/<media:content\s[^>]*>/gi) || []).filter((m) => /medium=["']image|type=["']image|\.(jpe?g|png|webp)/i.test(m))
        .map((m) => decode((m.match(/url=["']([^"']+)["']/i) || [])[1] || ''))[0]) ||
      attr(b, 'itunes:image', 'href') || decode(tag(b, 'News:Image')) ||
      decode(((decode(body || tag(b, 'description'))).match(/<img[^>]+src=["']([^"']+)["']/i) || [])[1] || '');
    const date = tag(b, 'pubDate') || tag(b, 'published') || tag(b, 'updated') || tag(b, 'dc:date');
    const t = Date.parse(date);
    return {
      title: text(tag(b, 'title'), 200),
      url,
      excerpt: text(desc),
      long: text(body.length > desc.length ? body : desc, 1500),
      image: /^https?:/.test(image) ? image : '',
      published: Number.isFinite(t) ? new Date(t).toISOString() : '',
      videoId,
      audio,
      duration: seconds(tag(b, 'itunes:duration')),
      doc: docLink(decode(body + ' ' + tag(b, 'description')), url),
      publisher: text(tag(b, 'News:Source') || tag(b, 'source'), 60),
      player: attr(b, 'media:player', 'url'),
      author: text(tag(b, 'media:credit'), 60),
    };
  }).filter((i) => i.title && (i.url || i.audio || i.videoId));
  return { feedTitle, feedImage: /^https?:/.test(feedImage) ? feedImage : '', items };
}

export async function fetchText(url) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: ctl.signal, redirect: 'follow',
      headers: { 'user-agent': UA, accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*' },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } catch (e) {
    throw new Error(e.name === 'AbortError' ? `timeout after ${TIMEOUT_MS / 1000}s` : (e.cause?.code || e.message));
  } finally { clearTimeout(timer); }
}

// A source expands to one or more feed URLs, each producing one media type.
export function feedsFor(src) {
  if (src.type === 'youtube') {
    const tail = src.channelId.slice(2); // drop the "UC" prefix
    const yt = (q) => `https://www.youtube.com/feeds/videos.xml?${q}`;
    const feeds = [{ url: yt(`playlist_id=UULF${tail}`), media: 'video', fallback: yt(`channel_id=${src.channelId}`) }];
    if (src.shorts) feeds.push({ url: yt(`playlist_id=UUSH${tail}`), media: 'short', optional: true });
    return feeds;
  }
  if (src.type === 'vimeo') return [{ url: src.url, media: 'video', vimeo: true }]; // a Vimeo channel's or person's feed
  if (src.type === 'topic') { // a pinned search: news about one phrase, from across the web
    const q = encodeURIComponent(src.query);
    return [{ url: `https://www.bing.com/news/search?q=${q}&format=rss&mkt=en-GB&setlang=en-GB`, media: 'article', topic: true,
      fallback: `https://news.google.com/rss/search?q=${q}+when:14d&hl=en-GB&gl=GB&ceid=GB:en` }];
  }
  return [{ url: src.url, media: src.type === 'podcast' ? 'podcast' : 'article' }];
}
function tidyTopic(it) { // unwrap the search engine's redirect link and tidy its title and image
  const m = it.url.match(/[?&]url=([^&]+)/);
  if (/bing\.com\/news\/apiclick/i.test(it.url) && m) it.url = decodeURIComponent(m[1]);
  if (it.publisher && it.title.endsWith(' - ' + it.publisher)) { it.title = it.title.slice(0, -(it.publisher.length + 3)); if (it.excerpt.startsWith(it.title)) it.excerpt = ''; }
  if (/bing\.com\/th\?/i.test(it.image)) it.image = it.image.replace(/^http:/, 'https:') + '&w=700&h=394&c=14';
}

const idOf = (sourceId, key) => createHash('sha1').update(sourceId + '|' + key).digest('hex').slice(0, 12);

async function fetchSource(src) {
  const out = []; const errors = [];
  for (const f of feedsFor(src)) {
    try {
      let xml;
      try { xml = await fetchText(f.url); }
      catch (e) { if (!f.fallback) throw e; xml = await fetchText(f.fallback); }
      let { items, feedImage } = parseFeed(xml);
      if (!items.length && f.fallback) ({ items, feedImage } = parseFeed(await fetchText(f.fallback))); // an empty answer counts as a failure too
      if (!items.length && !f.optional) throw new Error('feed parsed but contained no items');
      if (f.topic) items.forEach(tidyTopic);
      for (const it of items.slice(0, PER_FETCH)) {
        if (f.media === 'podcast' && !it.audio) continue;
        const vm = f.vimeo && ((it.player || '').match(/video\/(\d+)(?:\?h=([0-9a-f]+))?/) || it.url.match(/vimeo\.com\/(?:.*\/)?(\d+)/));
        if (f.vimeo && !vm) continue;
        out.push({
          id: idOf(src.id, it.videoId || it.url || it.audio),
          sourceId: src.id,
          type: f.media,
          title: it.title,
          url: it.videoId ? (f.media === 'short' ? `https://www.youtube.com/shorts/${it.videoId}` : `https://www.youtube.com/watch?v=${it.videoId}`) : (it.url || it.audio),
          excerpt: it.excerpt,
          ...(it.long && it.long.length > it.excerpt.length && { long: it.long }),
          image: it.image || (f.media === 'podcast' ? feedImage : ''),
          published: it.published,
          ...(it.videoId && { videoId: it.videoId }),
          ...(vm && { vimeoId: vm[1], ...(vm[2] && { vimeoH: vm[2] }), url: `https://vimeo.com/${vm[1]}${vm[2] ? '/' + vm[2] : ''}`, ...(it.author && { via: it.author }) }),
          ...(it.doc && f.media === 'article' && { doc: it.doc }),
          ...(f.topic && it.publisher && { via: it.publisher }),
          ...(f.media === 'podcast' && { audio: it.audio, duration: it.duration }),
        });
      }
    } catch (e) {
      if (!f.optional) errors.push(`${f.url} -> ${e.message}`);
    }
  }
  return { out, errors };
}

// ---------- YouTube search for topics (optional) ----------
// With a YouTube Data API key in the YOUTUBE_API_KEY environment variable, every topic also brings in the most-watched recent
// videos on its phrase, from any channel. Without the key this whole part is skipped. A search costs 100 of the 10,000 free
// units a day, so each topic is searched at most every YT_EVERY_HOURS; in between, the videos already found stay in the feed.
const YT_KEY = process.env.YOUTUBE_API_KEY || '';
const YT_EVERY_HOURS = 12;
const YT_MIN_VIEWS = 1000;    // the quality bar: enough people watched it
const YT_MIN_SECONDS = 180;   // and it is a proper video, not a clip
const YT_KEEP = 6;            // videos kept per topic per search
const YT_RULES = 2;           // raise this after changing the rules here: every topic is searched again and its old videos dropped
// On topic: most of the phrase's words (by their first five letters, so "deals" matches "deal") appear in the title, description or tags.
export function onTopic(query, v) {
  const words = query.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2).map((w) => w.slice(0, 5));
  const hay = `${v.snippet?.title || ''} ${v.snippet?.description || ''} ${(v.snippet?.tags || []).join(' ')}`.toLowerCase();
  return words.filter((w) => hay.includes(w)).length >= Math.ceil(words.length * 2 / 3);
}
const inEnglish = (v) => { const l = v.snippet?.defaultAudioLanguage || v.snippet?.defaultLanguage || ''; return !l || /^en/i.test(l); };
let ytOff = '';               // set when YouTube refuses the key or the day's allowance is spent: stop asking for this run
export const isoSeconds = (d = '') => {
  const m = d.match(/^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/) || [];
  return (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0);
};
async function ytApi(name, params, key) {
  let res, body = {};
  try {
    res = await fetch(`https://www.googleapis.com/youtube/v3/${name}?${new URLSearchParams({ ...params, key })}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    body = await res.json().catch(() => ({}));
  } catch (e) { throw new Error(`YouTube ${name} -> ${e.name === 'TimeoutError' ? 'timeout' : 'network error'}`); } // never echo the address: it holds the key
  if (!res.ok) {
    const reason = body.error?.errors?.[0]?.reason || '';
    if (res.status === 403 || res.status === 400 || res.status === 401) ytOff = reason || `HTTP ${res.status}`;
    throw new Error(`YouTube ${name} -> HTTP ${res.status} ${reason}`.trim());
  }
  return body;
}
export async function searchYouTube(src, key = YT_KEY) {
  const found = await ytApi('search', {
    part: 'id', type: 'video', q: src.query, order: 'relevance', maxResults: 25, relevanceLanguage: 'en', videoEmbeddable: 'true', safeSearch: 'moderate',
    publishedAfter: new Date(Date.now() - MAX_AGE_DAYS * 864e5).toISOString(),
  }, key);
  const ids = (found.items || []).map((i) => i.id?.videoId).filter(Boolean);
  if (!ids.length) return [];
  const full = await ytApi('videos', { part: 'snippet,contentDetails,statistics', id: ids.join(',') }, key);
  return (full.items || [])
    .filter((v) => (v.snippet?.liveBroadcastContent || 'none') === 'none' && isoSeconds(v.contentDetails?.duration) >= YT_MIN_SECONDS && +(v.statistics?.viewCount || 0) >= YT_MIN_VIEWS)
    .filter((v) => inEnglish(v) && onTopic(src.query, v))
    .sort((a, b) => b.statistics.viewCount - a.statistics.viewCount)
    .slice(0, YT_KEEP)
    .map((v) => ({
      id: idOf(src.id, v.id), sourceId: src.id, type: 'video',
      title: text(v.snippet.title, 200), url: `https://www.youtube.com/watch?v=${v.id}`, excerpt: text(v.snippet.description),
      image: v.snippet.thumbnails?.high?.url || `https://i.ytimg.com/vi/${v.id}/hqdefault.jpg`,
      published: v.snippet.publishedAt, videoId: v.id, via: text(v.snippet.channelTitle, 60),
      ...(/^UC[\w-]{22}$/.test(v.snippet.channelId || '') && { ch: v.snippet.channelId }), // lets the weekly review suggest the channel as a source
      long: text(v.snippet.description, 1500),
    }));
}

// --- One story, one card: the same story from several outlets is linked together ---
const STOP = new Set('about after again against ahead amid among around before behind being between could during every first from have here into just last more most much over says said should since some still than that their them then there these they this those through under until what when where which while will with would your years year week today live news video watch report update latest could does make makes made take takes'.split(' '));
const words = (t = '') => new Set(t.toLowerCase().replace(/[’']s\b/g, '').replace(/ [-–—|] [^-–—|]{2,40}$/, '') // drop a trailing "- Outlet name"
  .split(/[^a-z0-9]+/).filter((w) => w.length > 3 && !STOP.has(w)).map((w) => w.slice(0, 6)));
export function sameStory(a, b) { // a, b: word sets from two headlines
  if (a.size < 4 || b.size < 4) return false;
  let both = 0;
  for (const w of a) if (b.has(w)) both++;
  return both >= 4 && both / (a.size + b.size - both) >= 0.5;
}
// Marks copies with dup (the id of the card that is kept) and lists the other outlets on the kept card in also.
export function linkStories(items, sources) {
  const src = new Map(sources.map((s) => [s.id, s]));
  for (const it of items) { delete it.dup; delete it.also; }
  const arts = items.filter((it) => it.type === 'article' && it.title && Date.parse(it.published))
    .map((it) => ({ it, w: words(it.title), t: Date.parse(it.published), topic: src.get(it.sourceId)?.type === 'topic' }))
    .sort((x, y) => x.topic - y.topic || y.t - x.t); // a followed source keeps the card ahead of a search result
  const heads = [];
  for (const a of arts) {
    const head = heads.find((h) => h.it.sourceId !== a.it.sourceId && Math.abs(h.t - a.t) < 3 * 864e5 && sameStory(h.w, a.w));
    if (!head) { heads.push(a); continue; }
    a.it.dup = head.it.id;
    const name = a.it.via || src.get(a.it.sourceId)?.name;
    const also = head.it.also || (head.it.also = []);
    if (name && !also.includes(name) && also.length < 3) also.push(name);
  }
  return arts.length - heads.length;
}

// Search topics say a lot about what you are working on, so they are kept out of the public repository: on GitHub they come
// from the PITSTOP_TOPICS secret, on your own computer from topics.local.json (git-ignored). Both hold a list of sources
// like { "id": "topic-off-grid-solar", "name": "Off-grid solar", "category": "topics", "type": "topic", "query": "off-grid solar" }.
export function topicList(textOf) {
  try {
    const j = JSON.parse(textOf || 'null'), list = Array.isArray(j) ? j : j?.sources;
    return (Array.isArray(list) ? list : []).filter((s) => s && s.type === 'topic' && [s.id, s.name, s.category, s.query].every((x) => typeof x === 'string' && x.length > 1 && x.length < 90))
      .map(({ id, name, category, query }) => ({ id, name, category, type: 'topic', query }));
  } catch { return []; }
}
async function privateTopics() {
  const fromEnv = topicList(process.env.PITSTOP_TOPICS);
  if (fromEnv.length) return fromEnv;
  try { return topicList(await readFile(TOPICS, 'utf8')); } catch { return []; }
}
// What the phone downloads is kept lean: a Short's description is never shown, a video's only when its card is opened, and a
// YouTube thumbnail address can be worked out from the video's id.
const cut = (t = '', max) => (t.length > max ? t.slice(0, max).replace(/\s+\S*$/, '') + '…' : t);
export function lean(it) {
  const out = { ...it };
  if (out.type === 'short') out.excerpt = cut(out.excerpt, 90);
  else if (out.type === 'video') out.excerpt = cut(out.excerpt, 200);
  if (!out.excerpt) delete out.excerpt;
  if (out.videoId && /^https:\/\/i\d?\.ytimg\.com\/vi\/[\w-]+\/hqdefault\.jpg$/.test(out.image || '')) delete out.image;
  if (out.image === '') delete out.image;
  delete out.long;
  return out;
}
// Text written by the scorer is shown in the app, so it is cleaned again here: one line, no links, no markup.
const plain = (t, max) => String(t ?? '').replace(/\b(?:https?:\/\/|www\.)\S+/gi, '').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
// Tags say what kind of piece an item is and what it is about. Once the phone reads its ratings from the private backup,
// the tags are the only thing left in the public file, and items carry no score, reason or takeaways here.
const tagList = (x) => (Array.isArray(x) ? x : []).filter((t) => typeof t === 'string' && /^[a-z0-9][a-z0-9 &+-]{1,23}$/.test(t)).slice(0, 4);
export function applyScores(items, data = {}) {
  const { scores = {}, why = {}, points = {}, tags = {} } = data;
  let scored = 0;
  for (const it of items) {
    const n = scores[it.id], t = tagList(tags[it.id]);
    delete it.why; delete it.points; delete it.score; delete it.tags;
    if (t.length) it.tags = t;
    if (!Number.isInteger(n) || n < 0 || n > 10) continue;
    it.score = n; scored++;
    const w = typeof why[it.id] === 'string' ? plain(why[it.id], 120) : '';
    if (w.length > 12 && n >= 5) it.why = w;
    const p = Array.isArray(points[it.id]) ? points[it.id].filter((x) => typeof x === 'string').map((x) => plain(x, 150)).filter((x) => x.length > 12).slice(0, 3) : [];
    if (p.length >= 2 && n >= 6) it.points = p;
  }
  return scored;
}

// only: fetch just the source with this id and keep everything else as it was (used when a topic is pinned).
export async function main(only) {
  const { sources, categories } = JSON.parse(await readFile(SOURCES, 'utf8'));
  try { // optional profile.json at the top of the project: its "topics" phrases are pulled in as news topics
    const p = JSON.parse(await readFile(path.join(ROOT, 'profile.json'), 'utf8'));
    for (const q of (p.newYou?.topics || p.topics || []).slice(0, 20)) {
      const id = 'topic-' + q.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      if (typeof q === 'string' && id.length > 6 && !sources.some((s) => s.id === id)) sources.push({ id, name: q[0].toUpperCase() + q.slice(1), category: 'topics', type: 'topic', query: q });
    }
  } catch { /* no profile.json */ }
  for (const t of await privateTopics()) if (!sources.some((s) => s.id === t.id) && categories.some((c) => c.id === t.category)) sources.push(t);
  const todo = only ? sources.filter((s) => s.id === only) : sources;
  let previous = { items: [] };
  try { previous = JSON.parse(await readFile(OUT, 'utf8')); } catch { /* first run */ }

  const results = new Array(todo.length);
  let next = 0;
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (next < todo.length) { const i = next++; results[i] = await fetchSource(todo[i]); }
  }));

  // topics: add videos from a YouTube search, when a key is set and the topic has not been searched lately
  const rulesChanged = YT_KEY && !only && previous.ytRules !== YT_RULES;
  const ytSearched = rulesChanged ? {} : Object.fromEntries(Object.entries(previous.ytSearched || {}).filter(([id]) => sources.some((s) => s.id === id)));
  if (YT_KEY) {
    let asked = 0, got = 0;
    for (let i = 0; i < todo.length && !ytOff; i++) {
      const src = todo[i];
      if (src.type !== 'topic' || Date.now() - Date.parse(ytSearched[src.id] || 0) < YT_EVERY_HOURS * 36e5) continue;
      try { const vids = await searchYouTube(src); results[i].out.push(...vids); ytSearched[src.id] = new Date().toISOString(); asked++; got += vids.length; }
      catch (e) { results[i].errors.push(e.message); }
    }
    console.log(`YouTube search: ${asked} topics searched, ${got} videos kept${ytOff ? `, stopped (${ytOff})` : ''}`);
  }

  const known = new Set(sources.map((s) => s.id));
  const byId = new Map();
  const topicIds = new Set(sources.filter((s) => s.type === 'topic').map((s) => s.id));
  for (const it of previous.items || []) {
    if (!known.has(it.sourceId)) continue;
    if (rulesChanged && it.videoId && topicIds.has(it.sourceId)) continue; // found under the old search rules
    byId.set(it.id, it); // keep last good items
  }
  const failures = only ? (previous.failures || []).filter((f) => sources.some((s) => s.name === f.source)) : [];
  let details = {};
  try { details = JSON.parse(await readFile(DETAILS, 'utf8')); } catch { /* first run */ }
  results.forEach((r, i) => {
    for (const { long, ...it } of r.out) { if (long) details[it.id] = long; byId.set(it.id, { ...byId.get(it.id), ...it }); }
    for (const e of r.errors) failures.push({ source: todo[i].name, error: e });
  });

  const cutoff = Date.now() - MAX_AGE_DAYS * 864e5;
  const items = [];
  for (const s of sources) {
    const mine = [...byId.values()].filter((it) => it.sourceId === s.id)
      .sort((a, b) => (b.published || '').localeCompare(a.published || ''));
    items.push(...mine.filter((it, i) => i < 5 || Date.parse(it.published) > cutoff).slice(0, KEEP_PER_SOURCE));
  }
  items.sort((a, b) => (b.published || '').localeCompare(a.published || ''));
  // a video found by a topic search is dropped when a followed channel already has it, or another topic found it first
  const typeOf = new Map(sources.map((s) => [s.id, s.type]));
  const haveVideo = new Set(items.filter((it) => it.videoId && typeOf.get(it.sourceId) !== 'topic').map((it) => it.videoId));
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (!it.videoId || typeOf.get(it.sourceId) !== 'topic') continue;
    if (haveVideo.has(it.videoId)) items.splice(i--, 1); else haveVideo.add(it.videoId);
  }

  const copies = linkStories(items, sources);
  // scores.json (optional, made by scripts/score.mjs): how well each item fits your goals, 0 to 10
  let scored = 0;
  try { scored = applyScores(items, JSON.parse(await readFile(path.join(ROOT, 'scores.json'), 'utf8'))); } catch { /* no scores yet */ }
  console.log(`${copies} repeated stories linked, ${scored} items scored, ${items.filter((it) => it.why).length} with a reason, ${items.filter((it) => it.points).length} with takeaways`);
  // the longer text, for goal categories only, and only while the item is in the feed
  const catOf = new Map(sources.map((s) => [s.id, s.category]));
  const keep = {};
  for (const it of items) { const d = details[it.id]; if (d && GOAL_CATS.has(catOf.get(it.sourceId)) && d.length > (it.excerpt || '').length + 40) keep[it.id] = d; }
  await writeFile(DETAILS, JSON.stringify(keep));

  const now = new Date().toISOString();
  await writeFile(OUT, JSON.stringify({
    generatedAt: only ? (previous.generatedAt || now) : now,
    categories,
    sources: sources.map(({ id, name, category, type, query }) => ({ id, name, category, type, ...(query && { query }) })),
    items: items.map(lean), failures,
    ...(Object.keys(ytSearched).length && { ytSearched, ytRules: rulesChanged ? YT_RULES : previous.ytRules }),
  }));

  const line = `${now}  ${only ? `[only ${only}] ` : ''}${sources.length - new Set(failures.map((f) => f.source)).size}/${sources.length} sources ok, ${items.length} items`;
  console.log(line);
  for (const f of failures) console.warn(`  FAILED  ${f.source}: ${f.error}`);
  await appendFile(LOG, [line, ...failures.map((f) => `  FAILED  ${f.source}: ${f.error}`)].join('\n') + '\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const only = (process.argv.find((a) => a.startsWith('--only=')) || '').slice(7) || undefined;
  main(only).catch((e) => { console.error(e); process.exit(1); });
}
