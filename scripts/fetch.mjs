#!/usr/bin/env node
// Pit Stop fetcher: reads sources.json, pulls every feed, writes public/feed.json.
// Zero dependencies. Node 18+.  Run: node scripts/fetch.mjs
import { readFile, writeFile, appendFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCES = path.join(ROOT, 'sources.json');
const OUT = path.join(ROOT, 'public', 'feed.json');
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
      image: /^https?:/.test(image) ? image : '',
      published: Number.isFinite(t) ? new Date(t).toISOString() : '',
      videoId,
      audio,
      duration: seconds(tag(b, 'itunes:duration')),
      doc: docLink(decode(body + ' ' + tag(b, 'description')), url),
      publisher: text(tag(b, 'News:Source') || tag(b, 'source'), 60),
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
        out.push({
          id: idOf(src.id, it.videoId || it.url || it.audio),
          sourceId: src.id,
          type: f.media,
          title: it.title,
          url: it.videoId ? (f.media === 'short' ? `https://www.youtube.com/shorts/${it.videoId}` : `https://www.youtube.com/watch?v=${it.videoId}`) : (it.url || it.audio),
          excerpt: it.excerpt,
          image: it.image || (f.media === 'podcast' ? feedImage : ''),
          published: it.published,
          ...(it.videoId && { videoId: it.videoId }),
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
  const todo = only ? sources.filter((s) => s.id === only) : sources;
  let previous = { items: [] };
  try { previous = JSON.parse(await readFile(OUT, 'utf8')); } catch { /* first run */ }

  const results = new Array(todo.length);
  let next = 0;
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (next < todo.length) { const i = next++; results[i] = await fetchSource(todo[i]); }
  }));

  const known = new Set(sources.map((s) => s.id));
  const byId = new Map();
  for (const it of previous.items || []) if (known.has(it.sourceId)) byId.set(it.id, it); // keep last good items
  const failures = only ? (previous.failures || []).filter((f) => sources.some((s) => s.name === f.source)) : [];
  results.forEach((r, i) => {
    for (const it of r.out) byId.set(it.id, { ...byId.get(it.id), ...it });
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

  const now = new Date().toISOString();
  await writeFile(OUT, JSON.stringify({
    generatedAt: only ? (previous.generatedAt || now) : now,
    categories,
    sources: sources.map(({ id, name, category, type, query }) => ({ id, name, category, type, ...(query && { query }) })),
    items, failures,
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
