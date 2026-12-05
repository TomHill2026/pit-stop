#!/usr/bin/env node
// Turns an Instagram "Download your information" export (HTML format) into public/taste.json.
// Only totals and your top accounts are written; captions and individual posts never leave the export folder.
// Run: node scripts/import-instagram.mjs "/path/to/instagram-export-folder"
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { decode } from './fetch.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = process.argv[2];
if (!dir) { console.error('Usage: node scripts/import-instagram.mjs <export folder>'); process.exit(1); }

const rules = JSON.parse(await readFile(path.join(ROOT, 'instagram-rules.json'), 'utf8'));
const NAMES = rules.categoryNames;
const categories = Object.keys(rules.categories).map((id) => ({ id, name: NAMES[id] || id }));
const CAT_IDS = categories.map((c) => c.id);
const buckets = { ...rules.categories, ...rules.outside }; // bucket -> keywords
const exact = new Map(), fuzzy = [];
for (const [bucket, words] of Object.entries(buckets)) for (const w of words) { exact.set(w, bucket); if (w.length >= 5) fuzzy.push([w, bucket]); }
const tagBucket = (tag) => exact.get(tag) || (fuzzy.find(([w]) => tag.includes(w)) || [])[1];

const MONTHS = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
function when(s) {
  const m = s.trim().match(/^(\w{3}) (\d+), (\d{4}) (\d+):(\d+) (am|pm)$/i);
  if (!m) return null;
  return new Date(+m[3], MONTHS[m[1]], +m[2], (+m[4] % 12) + (m[6].toLowerCase() === 'pm' ? 12 : 0), +m[5]);
}
async function posts(rel) {
  let html;
  try { html = await readFile(path.join(dir, rel), 'utf8'); } catch { console.warn(`  missing: ${rel}`); return []; }
  const parts = html.slice(html.indexOf('<main')).split(/<div class="_3-94 _a6-o">([^<]*)<\/div>/);
  const out = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const c = parts[i];
    const user = (c.match(/Username<\/td><td class="_2piu _a6_r">([^<]*)</) || [])[1];
    if (!user) continue;
    out.push({
      user,
      caption: decode((c.match(/Caption<\/td><td class="_2piu _a6_r">([\s\S]*?)<\/td>/) || [])[1] || '').toLowerCase(),
      reel: /instagram\.com\/reel\//.test(c),
      date: when(parts[i + 1]),
    });
  }
  return out;
}

// One post -> one bucket. Hashtags count double, caption words once; comedy only wins when nothing more specific matched.
function classify(p) {
  const score = {};
  for (const t of p.caption.match(/#[\p{L}\p{N}_]+/gu) || []) { const b = tagBucket(t.slice(1)); if (b) score[b] = (score[b] || 0) + 2; }
  for (const w of p.caption.replace(/#[\p{L}\p{N}_]+/gu, ' ').match(/[\p{L}\p{N}]+/gu) || []) { const b = exact.get(w); if (b) score[b] = (score[b] || 0) + 1; }
  const ranked = Object.entries(score).sort((a, b) => b[1] - a[1]);
  return (ranked.find(([b]) => b !== 'comedy') || ranked[0] || [])[0] || null;
}
function sort(list) {
  for (const p of list) p.bucket = rules.accounts[p.user] || classify(p);
  // Posts with no match inherit their account's usual bucket, when the account clearly has one.
  const per = new Map();
  for (const p of list) if (p.bucket) { const m = per.get(p.user) || per.set(p.user, {}).get(p.user); m[p.bucket] = (m[p.bucket] || 0) + 1; }
  for (const p of list) {
    if (p.bucket) continue;
    const m = per.get(p.user); if (!m) continue;
    const [top, n] = Object.entries(m).sort((a, b) => b[1] - a[1])[0];
    const total = Object.values(m).reduce((a, b) => a + b, 0);
    if (total >= 3 && n / total >= 0.5) p.bucket = top;
  }
}
const tally = (list) => { const t = {}; for (const p of list) { const k = p.bucket || '_unsorted'; t[k] = (t[k] || 0) + 1; } return t; };
const pct = (n, d) => (d ? Math.round((n / d) * 1000) / 10 : 0);
function mixFrom(t) { // share across the eight Pit Stop categories, in steps of 5 that add up to 100
  const total = CAT_IDS.reduce((a, id) => a + (t[id] || 0), 0);
  if (!total) return null;
  const rows = CAT_IDS.map((id) => { const x = ((t[id] || 0) / total) * 20; return { id, n: Math.floor(x), rem: x % 1 }; });
  let spare = 20 - rows.reduce((a, r) => a + r.n, 0);
  for (const r of [...rows].sort((a, b) => b.rem - a.rem)) { if (spare-- <= 0) break; r.n++; }
  return Object.fromEntries(rows.map((r) => [r.id, r.n * 5]));
}

console.log('Reading export…');
const likes = await posts('your_instagram_activity/likes/liked_posts.html');
const saves = await posts('your_instagram_activity/saved/saved_posts.html');
if (!likes.length && !saves.length) { console.error('No likes or saves found. Is this the right folder, and was the export requested in HTML format?'); process.exit(1); }
sort(likes); sort(saves);
let following = 0;
try { following = ((await readFile(path.join(dir, 'connections/followers_and_following/following.html'), 'utf8')).match(/instagram\.com\/_u\//g) || []).length; } catch { /* optional */ }

const L = tally(likes), S = tally(saves);
const dates = likes.map((p) => p.date).filter(Boolean).sort((a, b) => a - b);
const from = dates[0], to = dates[dates.length - 1];
const days = Math.max(1, Math.round((to - from) / 864e5));
const yearStart = new Date(to.getFullYear(), 0, 1);
const thisYear = likes.filter((p) => p.date >= yearStart).length;
const byUser = new Map();
for (const p of likes) byUser.set(p.user, (byUser.get(p.user) || 0) + 1);
const nameOf = (id) => categories.find((c) => c.id === id)?.name || id;
const top = [...byUser.entries()].sort((a, b) => b[1] - a[1]);

const taste = {
  generatedAt: new Date().toISOString(),
  from: from.toISOString(), to: to.toISOString(),
  likes: likes.length, saves: saves.length, following, accounts: byUser.size,
  reelsPct: Math.round((likes.filter((p) => p.reel).length / likes.length) * 100),
  perDay: Math.round(likes.length / days),
  latestYear: { year: to.getFullYear(), likes: thisYear, perDay: Math.round(thisYear / Math.max(1, (to - yearStart) / 864e5)) },
  // Share of everything you liked / saved. "Everything else" = outside the eight categories or unsorted.
  categories: CAT_IDS.map((id) => ({ id, name: nameOf(id), liked: pct(L[id] || 0, likes.length), saved: pct(S[id] || 0, saves.length) })),
  outside: Object.keys(rules.outside).map((name) => ({ name, liked: pct(L[name] || 0, likes.length), saved: pct(S[name] || 0, saves.length) })).sort((a, b) => b.liked - a.liked),
  unsorted: { liked: pct(L._unsorted || 0, likes.length), saved: pct(S._unsorted || 0, saves.length) },
  mixFromLikes: mixFrom(L), mixFromSaves: mixFrom(S),
  topAccounts: top.slice(0, 10).map(([username, n]) => ({ username, likes: n, bucket: nameOf(rules.accounts[username] || '') || '' })),
  alreadySources: top.slice(0, 60).map(([u]) => rules.pitstopSources[u]).filter(Boolean),
};
await writeFile(path.join(ROOT, 'public', 'taste.json'), JSON.stringify(taste, null, 1));
console.log(`${likes.length} likes, ${saves.length} saves, ${following} following.  Unsorted: ${taste.unsorted.liked}% of likes, ${taste.unsorted.saved}% of saves.`);
console.table([...taste.categories.map((c) => ({ bucket: c.name, 'liked %': c.liked, 'saved %': c.saved })), ...taste.outside.map((c) => ({ bucket: '(outside) ' + c.name, 'liked %': c.liked, 'saved %': c.saved }))]);
console.log('Mix from likes:', JSON.stringify(taste.mixFromLikes)); console.log('Mix from saves:', JSON.stringify(taste.mixFromSaves));
console.log('Wrote public/taste.json');
