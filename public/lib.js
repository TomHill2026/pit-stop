// Pit Stop: small pure helpers shared by the app and its tests. No page, no saved state, so they can be checked by `node --test`.

// A repeatable random number source: the same seed always deals the same cards.
export function rng(seedStr) {
  let a = 2166136261;
  for (const c of seedStr) a = Math.imul(a ^ c.charCodeAt(0), 16777619);
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export function shuffle(arr, rand) {
  for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; }
  return arr;
}
// Score -> how often a source is picked within its category. +2 doubles it, -2 halves it, capped at 4x either way.
export const weightOf = (score = 0) => 2 ** (Math.max(-4, Math.min(4, score)) / 2);
// How well an item fits your goals -> how hard it pulls: unscored is neutral, 3 is neutral, 10 is 2.4x.
export const fitOf = (score) => (score == null ? 1 : 0.4 + score / 5);

// Share of the deck per category, by largest remainder: the numbers always add up to size.
export function quotas(share, ids, size) {
  const active = ids.filter((id) => share[id] > 0);
  const total = active.reduce((a, id) => a + share[id], 0) || 1;
  const quota = active.map((id) => { const exact = (share[id] / total) * size; return { id, n: Math.floor(exact), rem: exact % 1 }; });
  let spare = size - quota.reduce((a, q) => a + q.n, 0);
  for (const q of [...quota].sort((a, b) => b.rem - a.rem)) { if (spare-- <= 0) break; q.n++; }
  return quota;
}
// Avoid the same source twice in a row where the deck allows it.
export function spaceOut(deck) {
  for (let i = 1; i < deck.length; i++) {
    if (deck[i].sourceId !== deck[i - 1].sourceId) continue;
    const j = deck.findIndex((d, k) => k > i && d.sourceId !== deck[i - 1].sourceId && (k + 1 >= deck.length || deck[k + 1].sourceId !== deck[i].sourceId));
    if (j > 0) [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

// Text that came from somewhere else (a feed, a model, a backup): no links, no markup, one line, a fixed length.
export const tidy = (t, max = 200) => String(t ?? '').replace(/\b(?:https?:\/\/|www\.)\S+/gi, '').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);

// Your notes come back three times: a day, a week and a month after you wrote them.
export const RECALL_DAYS = [1, 7, 30];
export function recallDue(note, now = Date.now()) {
  if (!note || note.dropped || note.done || (note.step || 0) >= RECALL_DAYS.length) return false;
  return now >= Date.parse(note.at) + RECALL_DAYS[note.step || 0] * 864e5;
}

// The backup copy of the saved state: today's cards are left out and the long "already shown" list is packed tight
// (ids are 12 letters each, so a day's worth is one long string).
export function pack(state) {
  const out = { ...state, backupAt: new Date().toISOString() };
  if (state.day) { const { deck, ...day } = state.day; out.day = day; }
  const seen = {}, odd = {};
  for (const [id, d] of Object.entries(state.seen || {})) { if (/^[0-9a-f]{12}$/.test(id)) seen[d] = (seen[d] || '') + id; else if (!/^(do|recall|ask|review|checkin):/.test(id)) odd[id] = d; }
  out.seen = { packed: seen, odd };
  return out;
}
export function unpack(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('not a backup');
  const out = { ...data };
  if (data.seen && data.seen.packed) {
    const seen = { ...(data.seen.odd || {}) };
    for (const [d, ids] of Object.entries(data.seen.packed)) for (let i = 0; i + 12 <= ids.length; i += 12) seen[ids.slice(i, i + 12)] = d;
    out.seen = seen;
  }
  delete out.backupAt;
  return out;
}

// Sources that are not earning their place: a low average fit over enough scored items, or you keep flicking past them.
export function weakSources(items, sources, lean = {}, votes = {}) {
  const by = new Map();
  for (const it of items) if (it.score != null) { const b = by.get(it.sourceId) || by.set(it.sourceId, { n: 0, sum: 0 }).get(it.sourceId); b.n++; b.sum += it.score; }
  const out = [];
  for (const s of sources) {
    if (s.type === 'topic') continue;
    const b = by.get(s.id), avg = b && b.n >= 8 ? b.sum / b.n : null;
    const pull = (lean[s.id] || 0) + (votes[s.id] || 0);
    if (pull >= 1) continue; // you like it, whatever the scores say
    if (avg != null && avg < 2.6) out.push({ id: s.id, name: s.name, category: s.category, why: `average fit ${avg.toFixed(1)} of 10 over ${b.n} items`, rank: avg });
    else if (pull <= -1) out.push({ id: s.id, name: s.name, category: s.category, why: 'you keep skipping it', rank: 3 + pull });
  }
  return out.sort((a, b) => a.rank - b.rank);
}

// ---------- learning from what you do with a card ----------
// Every scored item carries a few tags: the kind of piece first, then what it is about. Each thing you do with a card moves
// the weight of its tags a little. Using something (acting on a note, writing one, an upvote) counts far more than watching it.
export const SIGNAL = { done: 2, note: 1.5, up: 1, save: 0.75, open: 0.5, watch: 0.3, skip: -0.15, down: -1 };
export const tagOk = (t) => typeof t === 'string' && /^[a-z0-9][a-z0-9 &+-]{1,23}$/.test(t);
export const tagsIn = (x) => (Array.isArray(x) ? x : []).filter(tagOk).slice(0, 4);
// A new set of weights after one signal. The first tag (the kind of piece) moves half as far as the subjects. Kept within +/-3.
export function learnTags(taste, tags, by) {
  const out = { ...(taste || {}) };
  tagsIn(tags).forEach((t, k) => {
    const w = Math.max(-3, Math.min(3, (out[t] || 0) + by * (k === 0 ? 0.5 : 1)));
    if (Math.abs(w) < 0.05) delete out[t]; else out[t] = Math.round(w * 100) / 100;
  });
  return out;
}
// How far an item's tags lift it (or push it down), -3 to 3. Nothing known about its tags: 0.
export function liftOf(taste, tags) {
  const list = tagsIn(tags);
  if (!taste || !list.length) return 0;
  const sum = list.reduce((a, t) => a + (Number(taste[t]) || 0), 0);
  return Math.max(-3, Math.min(3, sum / Math.sqrt(list.length)));
}
// The same as a multiplier on how likely a card is to be dealt next: a quarter to four times.
export const tasteOf = (taste, tags) => 2 ** (liftOf(taste, tags) / 1.5);
// True when an item has subjects and the phone knows nothing about any of them yet: a candidate for "something different".
export const unknownTo = (taste, tags) => { const subjects = tagsIn(tags).slice(1); return subjects.length > 0 && !subjects.some((t) => taste && t in taste); };
// What was learned fades a little every day, so an old habit does not rule the feed for ever.
export function fade(taste, by = 0.985) {
  const out = {};
  for (const [t, w] of Object.entries(taste || {})) { const v = Math.round(w * by * 100) / 100; if (tagOk(t) && Math.abs(v) >= 0.05) out[t] = v; }
  return out;
}
// The cards not reached yet, reordered after a signal: a card moves up to `reach` places forward per point of lift, or back.
// Cards without tags (lessons, "do" cards, your notes) keep their place in the queue.
export function retune(list, taste, reach = 3, tagsOf = (it) => it.tags) {
  return list.map((it, k) => [it, k - reach * liftOf(taste, tagsOf(it)), k]).sort((a, b) => a[1] - b[1] || a[2] - b[2]).map((x) => x[0]);
}
