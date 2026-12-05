// Pit Stop: a capped, finite daily feed. All state lives in localStorage.
import { rng, shuffle, weightOf, fitOf, quotas, spaceOut, tidy, RECALL_DAYS, recallDue, pack, unpack, weakSources, SIGNAL, tagsIn, learnTags, liftOf, tasteOf, unknownTo, fade, retune } from './lib.js';
// The preview copy (the same site under /next/) keeps its own saved state, so trying a change there never touches the real app.
const PREVIEW = location.pathname.includes('/next/');
const KEY = PREVIEW ? 'pitstop:next' : 'pitstop:v1';
if (PREVIEW && !localStorage.getItem(KEY) && localStorage.getItem('pitstop:v1')) localStorage.setItem(KEY, localStorage.getItem('pitstop:v1'));
const $ = (s) => document.querySelector(s);
const pad = (n) => String(n).padStart(2, '0');
const dayOf = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'html') el.innerHTML = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid);
  return el;
}
const ICON = {
  play: '<svg viewBox="0 0 24 24"><path d="M7 4.5v15a1 1 0 0 0 1.5.86l12.5-7.5a1 1 0 0 0 0-1.72L8.5 3.64A1 1 0 0 0 7 4.5z"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><rect x="6" y="4" width="4.5" height="16" rx="1"/><rect x="13.5" y="4" width="4.5" height="16" rx="1"/></svg>',
  up: '<svg viewBox="0 0 24 24"><path d="M12 19V5M5 12l7-7 7 7"/></svg>',
  note: '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4"/></svg>',
  down: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12l7 7 7-7"/></svg>',
  save: '<svg viewBox="0 0 24 24"><path d="M6.5 4h11a.5.5 0 0 1 .5.5V20l-6-4-6 4V4.5a.5.5 0 0 1 .5-.5z"/></svg>',
  share: '<svg viewBox="0 0 24 24"><path d="M12 15V3M8 7l4-4 4 4M5 12v7a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-7"/></svg>',
  vol: '<svg viewBox="0 0 24 24"><path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5zM15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/></svg>',
  out: '<svg viewBox="0 0 24 24"><path d="M7 17L17 7M8.5 7H17v8.5"/></svg>',
  chev: '<svg viewBox="0 0 24 24"><path d="M9 5.5l6.5 6.5L9 18.5"/></svg>',
  mute: '<svg viewBox="0 0 24 24"><path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5zM16 9.5l5 5M21 9.5l-5 5"/></svg>',
};

let cfg, feed, state, sources, cats, taste;
let locked = false;
const playing = new Set(); // audio elements currently playing
// Picking up a new version: the publish step stamps index.html and version.json with the same id. An app left open for days
// would otherwise keep running old code, so it looks now and then and reloads itself once when the published id has moved on.
const BUILD = document.querySelector('meta[name="build"]')?.content || 'dev';
let buildChecked = 0;
async function checkBuild(force) {
  if (BUILD === 'dev' || (!force && Date.now() - buildChecked < 5 * 60000)) return;
  buildChecked = Date.now();
  try {
    const { v } = await (await fetch('version.json', { cache: 'no-store' })).json();
    if (!v || v === BUILD || sessionStorage.getItem('pitstop:reloaded') === v || playing.size) return;
    sessionStorage.setItem('pitstop:reloaded', v); save(); location.reload();
  } catch {}
}

// ---------- state ----------
function load() {
  let s = {};
  try { s = JSON.parse(localStorage.getItem(KEY)) || {}; } catch { /* fresh start */ }
  state = { mix: { ...cfg.defaultMix }, unfollowed: [], seen: {}, votes: {}, saved: [], notes: [], day: null, mood: 0.5, taste: {}, sig: [], rules: [], ...s };
  if (state.mixVersion !== cfg.mixVersion) { // the category list changed: start from the new default mix
    state.mix = { ...cfg.defaultMix }; state.mixVersion = cfg.mixVersion; state.mixReset = true;
  }
}
const save = () => localStorage.setItem(KEY, JSON.stringify(state));
// Work that can wait a moment is kept out of the swipe itself: it runs once the page has gone quiet.
const whenIdle = (fn, ms = 600) => (window.requestIdleCallback ? requestIdleCallback(fn, { timeout: ms + 900 }) : setTimeout(fn, ms));
let savePending = false;
const saveSoon = () => { if (savePending) return; savePending = true; whenIdle(() => { savePending = false; save(); }); };
const follows = (id) => !state.unfollowed.includes(id);
// The daily limit: set in Settings (state.limit), else config.json's. An optional plan (state.wean) takes a little off every day
// until it reaches the goal: { on, from: 'YYYY-MM-DD', step: minutes a day, goal: minutes }.
const baseMin = () => state.limit || cfg.allowanceMinutes;
const daysSince = (d) => Math.max(0, Math.round((new Date(dayOf() + 'T00:00') - new Date(d + 'T00:00')) / 86400000));
const allowanceMin = () => {
  const w = state.wean, base = baseMin();
  return w?.on ? Math.max(Math.min(w.goal, base), base - w.step * daysSince(w.from)) : base;
};
// day.floor: today's limit never drops below this (set when the slider is pulled under what is already used, or by a one-off top-up)
const allowanceMs = () => Math.max(allowanceMin() * 60000, state.day?.floor || 0);
const span = (min) => (min >= 120 && min % 60 === 0 ? `${min / 60} hours` : min > 90 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min} minutes`);

// Interests: phrases saved on this device. A card matches when its title or excerpt contains every word of one.
const interests = () => state.interests || (state.interests = []);
const hasInterest = (q) => interests().some((x) => x.toLowerCase() === q.toLowerCase());
function toggleInterest(q) {
  q = q.replace(/\s+/g, ' ').trim(); if (!q) return false;
  const on = !hasInterest(q);
  state.interests = on ? [...interests(), q] : interests().filter((x) => x.toLowerCase() !== q.toLowerCase());
  save(); rebuildUnseen(); return on;
}
// Everything you've added, as one list: phrases saved on this device plus topics news is being pulled on.
function myTopics() {
  const out = new Map();
  for (const s of sources.filter((x) => x.type === 'topic' && follows(x.id))) out.set(s.query.toLowerCase(), { name: s.name, q: s.query, src: s });
  for (const q of interests()) if (!out.has(q.toLowerCase())) out.set(q.toLowerCase(), { name: q, q });
  return [...out.values()];
}
function interestMatcher() {
  const sets = interests().map((x) => x.toLowerCase().split(/\s+/).filter(Boolean)).filter((w) => w.length);
  if (!sets.length) return () => false;
  return (it) => { const hay = `${it.title} ${it.excerpt || ''}`.toLowerCase(); return sets.some((w) => w.every((x) => hay.includes(x))); };
}
// Your algorithm: each source's score is its upvotes minus its downvotes.
function sourceScores(withLean = false) {
  const out = {};
  for (const v of Object.values(state.votes)) out[v.s] = (out[v.s] || 0) + v.v;
  if (withLean) for (const [s, n] of Object.entries(state.lean || {})) out[s] = (out[s] || 0) + n;
  return out;
}
// What you do counts as well as how you vote: watching a card through, saving it or opening it leans toward its source,
// flicking past it within a couple of seconds leans away. Small steps, capped at +/-3, fading a little every day.
function nudge(sourceId, by) {
  if (!sourceId || sourceId[0] === '_' || sourceId.startsWith('course:')) return;
  const l = state.lean || (state.lean = {});
  l[sourceId] = Math.max(-3, Math.min(3, (l[sourceId] || 0) + by));
  if (Math.abs(l[sourceId]) < 0.05) delete l[sourceId];
}
const EXTRA = new Set(['do', 'recall', 'review', 'checkin']); // cards the app deals itself: nothing to judge a source by
// What you do also teaches the phone which subjects and kinds of piece to deal more of. Every scored item carries a few tags
// (the kind of piece, then what it is about); a signal moves the weight of each one (state.taste), and is kept in a short log
// (state.sig) that your computer reads from the private backup to write a profile of what you use. Nothing here is published.
let byId = new Map(); // the feed's items by id
const tagsFor = (it) => tagsIn(it?.tags?.length ? it.tags : byId.get(it?.id)?.tags);
function signal(a, it, undo = false) {
  if (!it?.id || EXTRA.has(it.type) || it.course) return;
  const tags = tagsFor(it), log = state.sig || [];
  if (tags.length) state.taste = learnTags(state.taste, tags, (undo ? -1 : 1) * SIGNAL[a]);
  if (undo) { const k = log.findIndex((x) => x.a === a && x.id === it.id); if (k >= 0) log.splice(k, 1); state.sig = log; return; }
  if (a !== 'skip' && a !== 'watch') acted.add(it.id);
  let next = [{ a, id: it.id, t: tidy(it.title, 110), g: tags, s: it.sourceId, at: Date.now() }, ...log];
  if (a === 'skip' || a === 'watch') { let n = 0; next = next.filter((x) => x.a !== a || ++n <= 60); } // the weak signals never crowd out the strong ones
  state.sig = next.slice(0, 400);
}
const acted = new Set(); // cards you did something deliberate with this visit: moving on quickly afterwards is not a skip
const opened = new Set(); // opening the same item twice in a visit counts once
function openedOut(it) { nudge(it.sourceId, 0.4); if (!opened.has(it.id)) { opened.add(it.id); signal('open', it); } save(); }
let cur = null; // the feed card on screen now: { it, ms on screen }
const judged = new Set();
function settle(it) {
  if (cur && cur.it.id === it?.id) return;
  if (cur && !judged.has(cur.it.id) && !EXTRA.has(cur.it.type)) {
    if (cur.ms < 2500) { if (!acted.has(cur.it.id)) { nudge(cur.it.sourceId, -0.15); signal('skip', cur.it); } judged.add(cur.it.id); }
    else if (cur.ms > 20000) { nudge(cur.it.sourceId, 0.25); signal('watch', cur.it); judged.add(cur.it.id); watchedCard(cur.it); }
  }
  cur = it ? { it, ms: 0 } : null;
}
// A deliberate signal (a vote, a save, a note, "Done it") reorders the cards you have not reached yet, there and then: liked
// subjects move up the queue, disliked ones move back. The card on screen and the next one stay where they are.
function retuneAhead() {
  const d = state.day;
  if (!d || locked) return;
  const from = Math.max(d.pos, d.max ?? 0) + 2, tail = d.deck.slice(from);
  if (tail.length < 3) return;
  const next = spaceOut(retune(tail, state.taste, 3, tagsFor)); // tagsFor: a card dealt before the tags arrived finds them in the feed
  if (next.every((it, k) => it === tail[k])) return;
  d.deck = [...d.deck.slice(0, from), ...next]; save();
  const feedEl = $('#feed'), at = new Map([...feedEl.children].map((el) => [+el.dataset.i, el]));
  const els = next.map((it) => at.get(from + tail.indexOf(it)));
  if (els.some((el) => !el)) return void renderFeed(); // the page and the deck have drifted apart: draw it again
  const after = at.get(from + tail.length - 1).nextSibling; // the end card, if there is one
  els.forEach((el, k) => { el.dataset.i = from + k; feedEl.insertBefore(el, after); });
}
// Channels hidden from topic cards, and "new since you were last here".
const blocked = () => state.blocked || (state.blocked = []);
const isBlocked = (it) => !!it.via && blocked().some((b) => b.toLowerCase() === it.via.toLowerCase());
const newSince = (it) => !!state.visit?.prev && (it.published || '') > state.visit.prev;

// ---------- deck ----------
// Mood slider: 0 = wind down, 0.5 = neutral (your mix as set), 1 = switch on.
// Each category has an energy score in config.json; the slider multiplies its share up or down by up to about 7x.
function moodFactor(catId) {
  const m = ((state.mood ?? 0.5) - 0.5) * 2, e = ((cfg.energy?.[catId] ?? 0.5) - 0.5) * 2;
  return Math.exp(2.2 * m * e);
}
// Insta ↔ Pit Stop slider: 1 = your Pit Stop mix as set, 0 = the category shares of your Instagram likes (taste.json).
// Category ids used before the categories were rebuilt, so older profiles and Instagram imports still land in the right place.
const OLD_IDS = { geopolitics: 'world', rights: 'world', money: 'world', investigations: 'world', news: 'world', business: 'clients', finance: 'owner', selfdev: 'bodymind', making: 'hands' };
function remapMix(m) {
  if (!m || typeof m !== 'object') return m;
  const out = {};
  for (const [k, v] of Object.entries(m)) { const id = OLD_IDS[k] || k; out[id] = (out[id] || 0) + (Number(v) || 0); }
  return out;
}
// old you: pasted profile, else the Instagram import, else config. cfg.oldMixAdd gives a share to categories the old mix does not mention.
const instaMix = () => { const m = state.oldMix || taste?.mixFromLikes || cfg.instaMix; return m && cfg.oldMixAdd ? { ...cfg.oldMixAdd, ...m } : m; };
function blendedMix() {
  const b = instaMix() ? (state.blend ?? 1) : 1;
  if (b >= 1) return state.mix;
  const norm = (m) => { const t = cats.reduce((a, c) => a + (m[c.id] || 0), 0) || 1; return (id) => (m[id] || 0) / t; };
  const mine = norm(state.mix), insta = norm(instaMix());
  return Object.fromEntries(cats.map((c) => [c.id, 100 * (b * mine(c.id) + (1 - b) * insta(c.id))]));
}
function buildDeck(seed, size = cfg.deckSize, reuse = false) {
  const rand = rng(seed);
  const mix = blendedMix();
  const share = Object.fromEntries(cats.map((c) => [c.id, (mix[c.id] || 0) * moodFactor(c.id)]));
  const catOf = Object.fromEntries(sources.map((s) => [s.id, s.category]));
  const usable = (i) => catOf[i.sourceId] && follows(i.sourceId) && !isBlocked(i) && !(i.score != null && i.score <= 1); // 0-1: clickbait or nothing to do with your goals
  const shown = new Set(feed.items.filter(usable).map((i) => i.id));
  // one story, one card: a copy of a story is left out while the card that stands for it can be shown
  const pool = feed.items.filter((i) => usable(i) && !state.seen[i.id] && !(i.dup && shown.has(i.dup)));

  // Quotas by largest remainder, from the mix (scaled to 100).
  const quota = quotas(share, cats.map((c) => c.id), size);

  // Within a category: newest first from each source. Which source goes next is a weighted draw:
  // upvoted sources come up more, downvoted ones less, and every pick makes a repeat less likely.
  const scores = sourceScores(true), hit = interestMatcher();
  const fit = (it) => fitOf(it.score); // scored against your goals: 3 is neutral, 10 is 2.4x
  // What the phone has learned from what you do with cards: an item whose tags you lean toward is up to 4x as likely to be dealt, away from 4x less.
  const T = state.taste || {}, learned = Object.keys(T).length > 0;
  const like = (it) => tasteOf(T, it.tags);
  // Feed order setting: 0 = most relevant (your topics and votes decide, age ignored), 1 = most recent (new cards first, topics barely matter).
  const fresh = state.fresh ?? 0.5, now = Date.now();
  const hitBoost = 1 + 6 * (1 - fresh); // 7x at relevant, 4x in the middle, 1x at recent
  const recency = (it) => (fresh ? Math.exp(-Math.max(0, (now - Date.parse(it.published || 0)) / 864e5 || 30) * fresh * fresh / 3) : 1); // at recent, a card loses half its pull every two days
  const lists = {};
  for (const q of quota) {
    const bySource = new Map();
    for (const it of pool) if (catOf[it.sourceId] === q.id) (bySource.get(it.sourceId) || bySource.set(it.sourceId, []).get(it.sourceId)).push(it);
    // Cards matching one of your interests move to the front of their source, and that source is 4x as likely to be drawn next.
    const rank = (it) => (it.score ?? 5) + liftOf(T, it.tags);
    const byFit = (list) => list.map((x, k) => [x, k]).sort((a, b) => rank(b[0]) - rank(a[0]) || a[1] - b[1]).map((x) => x[0]); // best fit first (learned tags count for up to 3 points either way), then newest
    const sorted = (items) => (fresh < 0.75 ? [...byFit(items.filter(hit)), ...byFit(items.filter((x) => !hit(x)))] : items);
    // Video first: an article or podcast is held back unless it is a seriously good fit (cfg.videoFirst, 7 of 10). The held-back
    // ones are only dealt once the category has no video left, so a category that is mostly reading does not go empty.
    const bar = cfg.videoFirst ?? 7;
    const lead = (it) => !bar || it.type === 'video' || it.type === 'short' || (it.score ?? 0) >= bar;
    const queuesOf = (keep) => [...bySource.entries()].map(([id, items]) => ({ items: sorted(items.filter(keep)), w: weightOf(scores[id]), taken: 0 }));
    const first = queuesOf(lead), later = queuesOf((it) => !lead(it));
    const out = [];
    while (out.length < size) {
      let live = first.filter((x) => x.items.length);
      if (!live.length) live = later.filter((x) => x.items.length);
      if (!live.length) break;
      // About one card in ten ignores what was learned and, where it can, is about something the phone knows nothing of yet,
      // so the feed cannot close in on itself (cfg.explore; 0 switches it off).
      const wild = rand() < (cfg.explore ?? 0.1) && learned;
      const share = live.map((x) => x.w * (hit(x.items[0]) ? hitBoost : 1) * recency(x.items[0]) * fit(x.items[0]) * (wild ? 1 : like(x.items[0])) * (newSince(x.items[0]) ? 2.5 : 1) / (1 + x.taken));
      let r = rand() * share.reduce((a, b) => a + b, 0), k = 0;
      while (k < live.length - 1 && (r -= share[k]) > 0) k++;
      const [picked] = live[k].items.splice(wild ? Math.max(0, live[k].items.findIndex((x) => unknownTo(T, x.tags))) : 0, 1);
      out.push(wild && unknownTo(T, picked.tags) ? { ...picked, wild: true } : picked); live[k].taken++;
    }
    if (reuse && out.length < q.n) { // a category has run out of new cards: top it up with the ones seen longest ago
      const have = new Set(out.map((it) => it.id));
      out.push(...shuffle(feed.items.filter((i) => catOf[i.sourceId] === q.id && usable(i) && state.seen[i.id] && !have.has(i.id)), rand).sort((x, y) => String(state.seen[x.id]).localeCompare(String(state.seen[y.id]))));
    }
    lists[q.id] = out;
  }
  const deck = [];
  for (const q of quota) deck.push(...lists[q.id].splice(0, q.n));
  // A category that ran short hands its slots to the others, largest share first.
  const order = [...quota].sort((a, b) => share[b.id] - share[a.id]);
  while (deck.length < size && order.some((q) => lists[q.id].length)) {
    for (const q of order) { if (deck.length >= size) break; if (lists[q.id].length) deck.push(lists[q.id].shift()); }
  }
  shuffle(deck, rand);
  spaceOut(deck); // avoid the same source twice in a row
  // what was published since you were last here leads, unless the order is set to Most relevant
  if (state.visit?.prev && fresh > 0) return [...deck.filter(newSince), ...deck.filter((x) => !newSince(x))];
  return deck;
}

// ---------- extras dealt into the deck: today's lesson from each course, and a "do" card every so often ----------
const DO = [
  { t: 'Move', x: 'Stand up. Ten slow minutes for hips, spine and shoulders.', m: 10 },
  { t: 'Sit still', x: 'Five minutes, eyes closed. Count your breaths to ten, then start again.', m: 5 },
  { t: 'Make something', x: 'Phone face down. Twenty minutes at the bench, the desk or the instrument.', m: 20 },
  { t: 'One message', x: 'Send the one message you have been putting off.', m: 2 },
  { t: 'Go outside', x: 'Ten minutes of daylight and a walk round the block. No headphones.', m: 10 },
];
const focusList = () => state.profile?.focus || [];
const goalNow = (f) => tidy(state.goals?.now?.[f] || '', 140);
function doItem(rand, key) {
  // a goal with this month's project set asks for ten minutes on that project; one without asks for the next small step
  const focus = focusList().map((f) => (goalNow(f) ? { t: goalNow(f), x: `Ten minutes on this now. It is this month's work under "${f}".`, m: 10 }
    : { t: f, x: 'What is the next small step on this? Put ten minutes into it now.', m: 10 }));
  const list = [...DO, ...focus], d = list[Math.floor(rand() * list.length)];
  // every other one is an "apply" card: when it comes up it looks at what you have just watched and asks you to use it
  return { id: 'do:' + key, sourceId: '_do', type: 'do', title: d.t, excerpt: d.x, minutes: d.m, published: '', ...(rand() < 0.5 && { apply: true }) };
}
const noteById = (id) => (state.notes || []).find((n) => n.id === id);
const noteFor = (itemId) => (state.notes || []).find((n) => n.item?.id === itemId && !n.dropped);
const dueNotes = () => (state.notes || []).filter((n) => recallDue(n));
const goalsStale = () => focusList().length > 0 && (!state.goals?.at || Date.now() - Date.parse(state.goals.at) > 30 * 864e5) && !((state.goals?.snooze || '') > dayOf());
const reviewWaiting = () => (state.reviewData?.id && state.reviewData.id !== state.reviewDone ? state.reviewData : null);
// Cards the app deals itself at the top of a new set: the weekly review, the monthly check-in, and up to two notes that are due back.
function topExtras(have) {
  const out = [];
  const r = reviewWaiting();
  if (r) out.push({ id: 'review:' + r.id, sourceId: '_review', type: 'review', title: 'Weekly review', published: '' });
  if (goalsStale()) out.push({ id: 'checkin:' + dayOf().slice(0, 7), sourceId: '_checkin', type: 'checkin', title: 'Monthly check-in', published: '' });
  for (const n of dueNotes().slice(0, 2)) out.push({ id: `recall:${n.id}:${n.step || 0}`, sourceId: '_recall', type: 'recall', note: n.id, title: 'Your note', published: '' });
  return out.filter((x) => !have.has(x.id));
}
function lessonItem(c) {
  if (c.doneDay === dayOf() || c.pos >= c.items.length) return null; // one lesson a day; finished courses stop
  const l = c.items[c.pos];
  return { id: `course:${c.id}:${c.pos}`, sourceId: 'course:' + c.id, type: 'video', videoId: l.v, title: l.t, course: c.id, published: '',
    excerpt: `Lesson ${c.pos + 1} of ${c.items.length}  ·  ${c.title}`, url: `https://www.youtube.com/watch?v=${l.v}&list=${c.id}` };
}
function extras(deck, seed, first, have = null) { // have: ids already in today's cards (a new set passes them; adding to the end passes nothing)
  const out = [...deck], rand = rng(seed + ':extras'), every = cfg.doEvery ?? 15;
  if (every > 0 && out.length >= 4) {
    for (let at = first ? 6 + Math.floor(rand() * 4) : Math.floor(rand() * every); at <= out.length; at += every + 1) out.splice(at, 0, doItem(rand, `${seed}:${at}`));
  }
  if (first) { let at = 1; for (const c of state.courses || []) { const l = lessonItem(c); if (l) out.splice(Math.min(at++, out.length), 0, l); } }
  if (have) { const top = topExtras(have); top.forEach((x, k) => out.splice(Math.min(x.type === 'recall' ? 2 + k : k, out.length), 0, x)); }
  return out;
}
function ensureDay() {
  const date = dayOf();
  if (state.day?.date === date) return;
  const limit = Date.now() - 60 * 864e5; // forget what was shown more than 60 days ago
  for (const [id, d] of Object.entries(state.seen)) if (Date.parse(d) < limit) delete state.seen[id];
  for (const k of Object.keys(state.lean || {})) { state.lean[k] *= 0.97; if (Math.abs(state.lean[k]) < 0.05) delete state.lean[k]; }
  state.taste = fade(state.taste); // what was learned from tags fades a little every day too
  for (const key of ['log', 'did', 'tally']) for (const d of Object.keys(state[key] || {})) if (Date.parse(d) < Date.now() - 35 * 864e5) delete state[key][d];
  const deck = extras(buildDeck(date), date, true, new Set());
  for (const it of deck) state.seen[it.id] = date;
  state.day = { date, deck, pos: 0, max: 0, size: deck.length, usedMs: 0 };
  save();
}

// Settings changed mid-day: keep every card already reached, rebuild only the ones after it.
// The total never grows, and the same settings always give the same cards, so this can't be used as a refresh.
function rebuildUnseen() {
  const d = state.day;
  if (!d || locked) return;
  const reached = Math.max(d.max ?? 0, d.pos);
  if (reached >= d.deck.length) return; // deck already finished
  const kept = d.deck.slice(0, reached + 1);
  const total = cfg.endless ? kept.length + cfg.deckSize : (d.size ?? d.deck.length); // endless: just the next batch
  if (kept.length >= total) return;
  for (const it of d.deck.slice(kept.length)) delete state.seen[it.id];
  const seed = `${d.date}:${kept.length}:${Math.round((state.mood ?? 0.5) * 20)}:${Math.round((state.blend ?? 1) * 20)}:${Math.round((state.fresh ?? 0.5) * 20)}`;
  const rest = extras(buildDeck(seed, total - kept.length, !!(cfg.endless || cfg.testMode)), seed, !kept.some((x) => x.course), new Set(kept.map((x) => x.id)));
  for (const it of rest) state.seen[it.id] = d.date;
  d.deck = [...kept, ...rest]; d.size = d.deck.length; d.exhausted = false;
  save(); renderFeed();
}

// ---------- cards ----------
const ago = (iso) => {
  const m = (Date.now() - Date.parse(iso)) / 60000;
  if (!Number.isFinite(m)) return '';
  if (m < 60) return `${Math.max(1, Math.round(m))}m ago`;
  if (m < 1440) return `${Math.round(m / 60)}h ago`;
  if (m < 43200) return `${Math.round(m / 1440)}d ago`;
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
};
const clock = (s) => { s = Math.max(0, Math.floor(s || 0)); const hh = Math.floor(s / 3600); return (hh ? hh + ':' + pad(Math.floor(s / 60) % 60) : Math.floor(s / 60)) + ':' + pad(s % 60); };
const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
const srcOf = (id) => sources.find((s) => s.id === id)
  || (String(id).startsWith('course:') ? { id, name: (state.courses || []).find((c) => 'course:' + c.id === id)?.title || 'Course', category: '_course' } : { id, name: id, category: '' });
const catName = (id) => cats.find((c) => c.id === id)?.name || { _course: 'Course', _do: 'Do', _search: 'Search' }[id] || id;
const tally = (k, n = 1) => { const T = state.tally || (state.tally = {}), d = T[dayOf()] || (T[dayOf()] = {}); d[k] = (d[k] || 0) + n; };
const img = (src, fallback) => h('img', { src, alt: '', loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer', onload: (e) => e.target.classList.add('in'),
  onerror: (e) => { if (fallback && e.target.src !== fallback) e.target.src = fallback; else e.target.closest('.media')?.classList.add('noimg'); } });

function followPill(sourceId) {
  const b = h('button', { class: 'pill follow', 'data-src': sourceId, onclick: () => toggleFollow(sourceId) });
  paintFollow(b);
  return b;
}
function paintFollow(b) {
  const on = follows(b.dataset.src);
  b.classList.toggle('on', on);
  b.textContent = on ? 'Following' : 'Follow';
  b.setAttribute('aria-pressed', on);
}
function toggleFollow(id) {
  state.unfollowed = follows(id) ? [...state.unfollowed, id] : state.unfollowed.filter((x) => x !== id);
  save(); buzz();
  document.querySelectorAll(`.follow[data-src="${id}"]`).forEach(paintFollow);
  if ($('#settings').hidden) rebuildUnseen(); // from a card: reshape the rest of today straight away
}

const iconBtn = (cls, label, svg, onclick) => h('button', { class: 'icon ' + cls, 'aria-label': label, html: svg, onclick });
const arrow = () => h('span', { class: 'arr', 'aria-hidden': 'true', html: ICON.out }); // the "opens elsewhere" mark on a link
const buzz = (ms = 10) => { try { navigator.vibrate?.(ms); } catch { /* not allowed before a tap, or not a phone */ } }; // a short tick under the thumb
// ---------- YouTube: an upvote here becomes a like on your YouTube account ----------
// Needs "googleClientId" in config.json. The Google sign-in token lives in memory only (about an hour);
// likes that could not be sent wait in state.ytQueue and go out the next time a token is available.
const YT_SCOPE = 'https://www.googleapis.com/auth/youtube.force-ssl';
const yt = { token: null, exp: 0, client: null, gis: null, busy: false, quiet: 0, res: null, rej: null, silent: null, why: '', timer: 0 };
const ytLive = () => !!yt.token && Date.now() < yt.exp;
const ytOn = () => !!cfg.googleClientId && !!state.ytLinked;
const ytWaiting = () => Object.keys(state.ytQueue || {}).length;
function loadGis() {
  return yt.gis ||= new Promise((res, rej) => {
    const s = h('script', { src: 'https://accounts.google.com/gsi/client', async: '' });
    s.onload = res; s.onerror = () => { yt.gis = null; rej(new Error('offline')); };
    document.head.append(s);
  });
}
async function ytAuth() { // opens a Google window, so it must start from a tap
  await loadGis();
  yt.client ||= google.accounts.oauth2.initTokenClient({
    client_id: cfg.googleClientId, scope: YT_SCOPE,
    callback: (r) => {
      if (r.access_token && google.accounts.oauth2.hasGrantedAllScopes(r, YT_SCOPE)) {
        ytGot(r.access_token, r.expires_in); yt.res?.();
      } else yt.rej?.(new Error(r.error || 'denied'));
    },
    error_callback: (e) => yt.rej?.(new Error(e?.type || 'closed')),
  });
  return new Promise((res, rej) => { yt.res = res; yt.rej = rej; yt.client.requestAccessToken({ prompt: '' }); });
}
// Google's sign-in only lasts an hour. This renews it with no window at all, through a hidden frame: Google answers straight away
// when you are still signed in to it in this browser and have already approved Pit Stop. Anything else fails and the tap-to-sign-in
// window is used instead. Needs <site>/auth.html listed as an authorised redirect URI on the Google client.
function ytSilent() {
  return yt.silent ||= new Promise((res, rej) => {
    const id = crypto.randomUUID?.() || String(Math.random()).slice(2);
    const u = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    u.search = new URLSearchParams({ client_id: cfg.googleClientId, redirect_uri: new URL('auth.html', location.href).href, response_type: 'token', scope: YT_SCOPE, prompt: 'none', state: id });
    const f = h('iframe', { src: u.href, hidden: true, 'aria-hidden': 'true', tabindex: '-1' });
    const done = (err) => { clearTimeout(t); removeEventListener('message', on); f.remove(); yt.silent = null; yt.why = err || ''; if (err) rej(new Error(err)); else res(); };
    const on = (e) => {
      if (e.origin !== location.origin || e.source !== f.contentWindow || typeof e.data?.pitstopAuth !== 'string') return;
      const p = new URLSearchParams(e.data.pitstopAuth);
      if (p.get('state') !== id) return;
      if (p.get('access_token')) { ytGot(p.get('access_token'), p.get('expires_in')); done(); } else done(p.get('error') || 'failed');
    };
    addEventListener('message', on);
    const t = setTimeout(() => done('no_answer'), 4000);
    document.body.append(f);
  });
}
function ytGot(token, seconds) {
  yt.token = token; yt.exp = Date.now() + ((+seconds || 3600) - 60) * 1000; yt.why = '';
  clearTimeout(yt.timer); yt.timer = setTimeout(ytKeep, Math.max(60000, yt.exp - Date.now() - 4 * 60000)); // renew a few minutes early
}
async function ytKeep() { // keep the sign-in alive while the app is open and on screen; send anything that was waiting
  if (!ytOn() || document.visibilityState !== 'visible') return;
  if (!ytLive() || yt.exp - Date.now() < 5 * 60000) { try { await ytSilent(); } catch { return; } finally { if ($('#yt-box')) paintYtBox(); } }
  ytFlush(false);
}
function ytVote(it, was, now) {
  if (!ytOn() || !it.videoId || was === now) return;
  const q = state.ytQueue ||= {};
  if (now === 1) q[it.videoId] = 'like';
  else if (was === 1) { if (state.ytLiked?.[it.videoId]) q[it.videoId] = 'none'; else delete q[it.videoId]; }
  else return;
  save(); ytFlush(true);
}
async function ytFlush(fromTap) {
  const q = state.ytQueue ||= {};
  if (yt.busy || !ytWaiting()) return;
  yt.busy = true;
  let sent = 0, stop = '';
  try {
    if (!ytLive() && !yt.why) { try { await ytSilent(); } catch {} } // first the quiet way
    if (!ytLive()) {
      if (!fromTap || Date.now() < yt.quiet) return; // no sign-in, and not the moment to open a window for one
      try { await ytAuth(); } catch { yt.quiet = Date.now() + 10 * 60000; stop = 'Saved here. It goes to YouTube next time you sign in.'; return; }
    }
    for (const [vid, rating] of Object.entries(q)) {
      let r, why = '';
      try { r = await fetch(`https://www.googleapis.com/youtube/v3/videos/rate?id=${encodeURIComponent(vid)}&rating=${rating}`, { method: 'POST', headers: { Authorization: `Bearer ${yt.token}` } }); }
      catch { stop = 'No connection. Likes will go to YouTube later.'; break; }
      if (r.status === 401) { yt.token = null; stop = 'YouTube sign-in ran out. Likes will go next time.'; break; }
      if (!r.ok) { try { why = (await r.json()).error?.errors?.[0]?.reason || ''; } catch {} }
      if (/quota|rateLimit/i.test(why)) { stop = "YouTube's daily limit is used up. The rest go tomorrow."; break; }
      if (/accessNotConfigured|insufficientPermissions/.test(why)) { stop = 'The Google project is not set up for YouTube yet.'; break; }
      if (r.status >= 500) { stop = 'YouTube is not answering. Likes will go later.'; break; }
      // done, or YouTube refused this one video for good (removed, ratings off): either way it leaves the queue
      if (q[vid] === rating) delete q[vid];
      if (r.ok) { sent++; state.ytLiked ||= {}; if (rating === 'like') state.ytLiked[vid] = 1; else delete state.ytLiked[vid]; }
      save();
    }
  } finally {
    yt.busy = false;
    if (stop) toast(stop); else if (sent) toast(sent === 1 ? 'Sent to YouTube' : `${sent} sent to YouTube`);
    if (!$('#settings').hidden && $('#yt-box')) paintYtBox();
  }
  if (!stop && sent && ytWaiting()) ytFlush(false); // votes cast while it was sending
}
async function ytConnect() {
  try { await ytAuth(); } catch (e) { toast(e.message === 'offline' ? 'No connection to Google' : 'YouTube was not connected'); return; }
  state.ytLinked = true;
  const q = state.ytQueue ||= {};
  for (const it of feed.items) if (it.videoId && state.votes[it.id]?.v === 1 && !state.ytLiked?.[it.videoId]) q[it.videoId] = 'like'; // upvotes from before
  save(); paintYtBox(); toast('YouTube connected');
  ytFlush(false);
}
function ytDisconnect() {
  try { if (yt.token) google.accounts.oauth2.revoke(yt.token, () => {}); } catch {}
  yt.token = null; state.ytLinked = false; state.ytQueue = {};
  save(); paintYtBox(); toast('YouTube disconnected');
}
// ---------- courses: a YouTube playlist taken one lesson a day, in order ----------
async function ytToken() { // from a tap: quiet renewal first, then the Google window
  if (!ytLive() && !yt.why) { try { await ytSilent(); } catch {} }
  if (!ytLive()) { try { await ytAuth(); } catch {} }
  return ytLive();
}
async function ytGet(name, params) {
  const r = await fetch(`https://www.googleapis.com/youtube/v3/${name}?${new URLSearchParams(params)}`, { headers: { Authorization: `Bearer ${yt.token}` } });
  if (!r.ok) throw new Error(`YouTube would not answer (${r.status}).`);
  return r.json();
}
async function addCourse(link) {
  const id = (link.match(/[?&]list=([\w-]+)/) || link.trim().match(/^((?:PL|UU|OL|FL)[\w-]{10,})$/) || [])[1];
  if (!id) throw new Error('That is not a playlist link. Open the playlist on YouTube and copy its link: it contains "list=".');
  if ((state.courses || []).some((c) => c.id === id)) throw new Error('That course is already here.');
  if (!(await ytToken())) throw new Error('Could not sign in to YouTube.');
  const pl = (await ytGet('playlists', { part: 'snippet', id })).items?.[0];
  if (!pl) throw new Error('YouTube could not find that playlist. It may be private.');
  const items = []; let pageToken = '';
  do {
    const page = await ytGet('playlistItems', { part: 'snippet', playlistId: id, maxResults: 50, ...(pageToken && { pageToken }) });
    for (const x of page.items || []) { const v = x.snippet?.resourceId?.videoId, t = x.snippet?.title; if (v && t && t !== 'Private video' && t !== 'Deleted video') items.push({ v, t }); }
    pageToken = page.nextPageToken || '';
  } while (pageToken && items.length < 300);
  if (!items.length) throw new Error('That playlist has no videos that can be played.');
  (state.courses || (state.courses = [])).push({ id, title: pl.snippet.title, by: pl.snippet.channelTitle, items, pos: 0 });
  save();
}
function courseBox() {
  const box = h('div', { class: 'topic-box' });
  const input = h('input', { type: 'url', placeholder: 'Paste a YouTube playlist link', 'aria-label': 'Playlist link', autocapitalize: 'off', autocomplete: 'off' });
  const err = h('p', { class: 'note', style: 'color:var(--accent);margin-top:8px', hidden: true });
  const add = async (e) => {
    const b = e.currentTarget; b.disabled = true; err.hidden = true;
    try { await addCourse(input.value); input.value = ''; toast('Course added. The first lesson is in your next cards.'); rebuildUnseen(); }
    catch (x) { err.textContent = x.message; err.hidden = false; }
    b.disabled = false; paint();
  };
  const paint = () => {
    const list = state.courses || [];
    box.replaceChildren(...[
      !cfg.googleClientId ? h('p', { class: 'note' }, 'Courses read the playlist through your YouTube connection, which is not set up on this copy of the app.')
        : !state.ytLinked ? h('p', { class: 'note' }, 'Connect YouTube first (further down this page). Courses read the playlist through that connection.')
        : h('div', { class: 'topic-add' }, input, h('button', { class: 'pill', onclick: add }, 'Add')),
      err,
      ...list.map((c) => h('div', { class: 'source-row' }, h('span', { class: 'name' }, c.title),
        h('span', { class: 'kind' }, c.pos >= c.items.length ? 'finished' : `lesson ${c.pos + 1} of ${c.items.length}`),
        h('button', { class: 'pill', 'aria-label': `Remove ${c.title}`, onclick: () => { state.courses = state.courses.filter((x) => x !== c); save(); paint(); } }, 'Remove'))),
    ].filter(Boolean));
  };
  paint();
  return box;
}
// ---------- your week: where the time went against the mix you set ----------
function weekBox() {
  const days = Array.from({ length: 7 }, (_, k) => dayOf(new Date(Date.now() - k * 864e5)));
  const by = {}; let total = 0, active = 0;
  for (const d of days) { const L = state.log?.[d]; if (!L) continue; active++; for (const [c, ms] of Object.entries(L)) { by[c] = (by[c] || 0) + ms; total += ms; } }
  if (total < 5 * 60000) return h('p', { class: 'note' }, 'Nothing to show yet. Once you have used the app for a few days, this compares where your time went with the mix you set.');
  const feedMs = Object.entries(by).filter(([c]) => c[0] !== '_').reduce((a, [, ms]) => a + ms, 0) || 1;
  const mixTotal = cats.reduce((a, c) => a + (state.mix[c.id] || 0), 0) || 1;
  const rows = cats.map((c) => ({ name: c.name, got: Math.round((by[c.id] || 0) / feedMs * 100), aim: Math.round((state.mix[c.id] || 0) / mixTotal * 100) }))
    .filter((r) => r.got || r.aim).sort((a, b) => b.got - a.got);
  const since = days[6];
  const ups = {}; for (const v of Object.values(state.votes)) if (v.v === 1 && v.t >= since) ups[v.s] = (ups[v.s] || 0) + 1;
  const top = Object.entries(ups).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([id]) => srcOf(id).name);
  const did = days.reduce((a, d) => a + (state.did?.[d] || 0), 0);
  const mins = Math.round(total / 60000);
  const sum = (k) => days.reduce((a, d) => a + (state.tally?.[d]?.[k] || 0), 0);
  const doMin = Math.round(sum('doMs') / 60000), short = (m) => (m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`);
  return h('div', {},
    // the scoreboard that matters: time spent doing against time spent watching, and what got finished
    h('div', { class: 'sb' },
      h('div', {}, h('b', {}, short(doMin)), h('span', {}, 'doing')),
      h('div', {}, h('b', {}, short(mins)), h('span', {}, 'watching'))),
    h('div', { class: 'sb-bar' }, h('i', { style: `width:${Math.min(100, Math.round(doMin / Math.max(1, doMin + mins) * 100))}%` })),
    h('p', { class: 'note', style: 'margin:10px 0 22px' }, `Finished this week: ${did + sum('act')} ${did + sum('act') === 1 ? 'action' : 'actions'} (${did} "do" cards, ${sum('act')} notes acted on). Notes written: ${sum('note')}. Lessons: ${sum('lesson')}.`),
    h('p', { class: 'limits' }, `${span(mins)} over ${active} ${active === 1 ? 'day' : 'days'}`, h('br'), h('span', {}, `about ${span(Math.max(1, Math.round(mins / active)))} a day, against a limit of ${span(allowanceMin())}`)),
    h('div', { class: 'bars week' }, rows.map((r) => h('div', { class: 'bar-row' + (r.got > r.aim + 10 ? ' over' : '') },
      h('div', { class: 'top' }, h('span', {}, r.name), h('span', {}, `${r.got}%  ·  aim ${r.aim}%`)),
      h('div', { class: 'track' }, h('i', { style: `width:${Math.min(100, r.got)}%` }), h('b', { style: `left:${Math.min(100, r.aim)}%` }))))),
    h('p', { class: 'note', style: 'margin-top:14px' }, [
      by._course && `Courses: ${span(Math.round(by._course / 60000))}.`,
      top.length && `Most upvoted: ${top.join(', ')}.`,
      'The bar is where your time went; the mark is the share you set in Daily mix.'].filter(Boolean).join(' ')));
}
function hiddenBox() {
  const box = h('div', {});
  const paint = () => box.replaceChildren(...blocked().map((name) => h('div', { class: 'source-row' }, h('span', { class: 'name' }, name), h('span', { class: 'kind' }, 'hidden'),
    h('button', { class: 'pill', 'aria-label': `Show ${name} again`, onclick: () => { state.blocked = blocked().filter((b) => b !== name); save(); paint(); } }, 'Show again'))));
  paint();
  return box;
}
function paintYtBox() {
  const box = $('#yt-box'); if (!box) return;
  const liked = Object.keys(state.ytLiked || {}).length, waiting = ytWaiting();
  const live = ytLive();
  const why = { no_answer: 'Google did not answer', login_required: 'you are signed out of Google in this browser', interaction_required: 'Google wants you to choose an account', consent_required: 'Google wants you to approve Pit Stop again', access_denied: 'Google refused' }[yt.why] || yt.why;
  box.replaceChildren(...(!cfg.googleClientId ? [
    h('p', { class: 'note' }, 'Not set up. To send your upvotes to YouTube as likes, add a Google client ID to config.json (the README has the steps).'),
  ] : !state.ytLinked ? [
    h('p', { class: 'note' }, 'Connect your YouTube account and every video you upvote here gets a like on YouTube, including the ones you have already upvoted. Downvotes stay in Pit Stop.'),
    h('button', { class: 'pill on', onclick: ytConnect }, 'Connect YouTube'),
  ] : [
    h('p', { class: 'limits' }, 'Connected', h('br'), h('span', {}, `${num(liked)} ${liked === 1 ? 'like' : 'likes'} sent${waiting ? `, ${num(waiting)} waiting` : ''}`)),
    h('p', { class: 'note', style: 'margin-top:10px' }, live ? 'Signed in. Upvotes on videos go to YouTube straight away, and Pit Stop renews the sign-in by itself for as long as you stay signed in to Google in this browser.'
      : yt.why ? `Pit Stop could not renew the Google sign-in by itself (${why}). Your next upvote on a video opens a Google window for a moment to sign back in.` : 'Signing in to Google…'),
    h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap' },
      (waiting > 0 || !live) && h('button', { class: 'pill on', onclick: async () => { if (ytWaiting()) { yt.quiet = 0; ytFlush(true); } else { try { await ytAuth(); } catch {} paintYtBox(); } } }, waiting ? 'Send now' : 'Sign back in'),
      h('button', { class: 'pill', onclick: ytDisconnect }, 'Disconnect')),
  ]).filter(Boolean));
}
function ytBox() {
  const box = h('div', { id: 'yt-box' });
  queueMicrotask(paintYtBox);
  return box;
}

function voteButtons(it) {
  const up = iconBtn('up', 'Upvote', ICON.up, () => set(1));
  const down = iconBtn('down', 'Downvote', ICON.down, () => set(-1));
  const paint = () => {
    const v = state.votes[it.id]?.v || 0;
    up.classList.toggle('on', v === 1); up.setAttribute('aria-pressed', v === 1);
    down.classList.toggle('on', v === -1); down.setAttribute('aria-pressed', v === -1);
  };
  const set = (v) => {
    const was = state.votes[it.id]?.v || 0;
    if (was === v) delete state.votes[it.id]; else { state.votes[it.id] = { v, s: it.sourceId, t: dayOf() }; buzz(); }
    const now = state.votes[it.id]?.v || 0;
    if (was) signal(was > 0 ? 'up' : 'down', it, true); // a changed or withdrawn vote takes back what it taught
    if (now) signal(now > 0 ? 'up' : 'down', it);
    save(); paint(); retuneAhead(); syncSoon(60000);
    ytVote(it, was, now);
  };
  paint();
  return [up, down];
}
const isSaved = (id) => state.saved.some((x) => x.id === id);
function saveButton(it) {
  const b = iconBtn('save', 'Save for later', ICON.save, () => {
    if (!isSaved(it.id)) { nudge(it.sourceId, 0.5); signal('save', it); buzz(); } else signal('save', it, true);
    state.saved = isSaved(it.id) ? state.saved.filter((x) => x.id !== it.id) : [{ ...it, savedAt: new Date().toISOString() }, ...state.saved];
    save(); paint(); paintSavedBtn(); retuneAhead();
  });
  const paint = () => { const on = isSaved(it.id); b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); };
  paint();
  return b;
}
const paintSavedBtn = () => { const n = state.saved.length; $('#saved-btn').classList.toggle('has', n > 0); $('#saved-btn span').textContent = n ? `Saved · ${n}` : 'Saved'; };
let toastTimer;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 1800);
}
async function share(it) {
  try {
    if (navigator.share) await navigator.share({ title: it.title, url: it.url });
    else { await navigator.clipboard.writeText(it.url); toast('Link copied'); }
  } catch (e) {
    if (e.name === 'AbortError') return; // share sheet dismissed
    try { await navigator.clipboard.writeText(it.url); toast('Link copied'); } catch { toast("Couldn't share this one"); }
  }
}
// Podcasts open a Spotify episode search for the title (the Spotify app takes these links over on a phone); YouTube links open the YouTube app the same way.
const outHref = (it) => (it.type === 'podcast' ? `https://open.spotify.com/search/${encodeURIComponent(it.title.slice(0, 90))}/episodes` : it.url);
const outLabel = (it) => (it.type === 'article' ? 'Read' : it.type === 'podcast' ? 'Spotify' : it.vimeoId ? 'Vimeo' : 'YouTube');

function stopMedia(card, cool = false) { // cool: also drop a player that was loaded in advance and never started
  const m = card.querySelector('.media');
  if (m?._restore) m._restore(); else if (cool) m?._cool?.();
  card.querySelector('audio')?.pause();
}
// ---------- video cards ----------
// YouTube's player reports back by message once it is asked to: "ready", and then each change of state (playing, paused, …).
// Only messages from a player this page made, coming from YouTube's own address, are listened to, and only for those few facts.
const ytFrames = new Map(); // a player's window -> the card that owns it
addEventListener('message', (e) => {
  const heard = ytFrames.get(e.source);
  if (!heard || typeof e.data !== 'string' || !/^https:\/\/www\.youtube(-nocookie)?\.com$/.test(e.origin)) return;
  let d; try { d = JSON.parse(e.data); } catch { return; }
  if (d && typeof d === 'object') heard(d);
});
// The next card's player is loaded while you watch the current one (cfg.preload; false switches it off), so that a swipe only
// has to say "play". Nothing is played in advance: YouTube's rules for players on other sites say a video may only be started
// once more than half of it is on screen, and a video played unseen would also count as watched. So the video itself is still
// fetched after the swipe. If a player loaded in advance will not start, twice in a visit, this is given up.
let warmFails = 0;
const canWarm = () => cfg.autoplay !== false && cfg.preload !== false && warmFails < 2 && !navigator.connection?.saveData;
function videoMedia(it) {
  const m = h('div', { class: 'media' });
  const short = it.type === 'short';
  // frame: the player, when there is one. live: this card is the one playing. shown: the picture has given way to the video.
  let frame = null, win = null, ready = false, live = false, shown = false, taken = false, on = false, paused = false, held = false, listen, guard, holdTimer;
  // the same commands, in each player's own words
  const VIMEO = { mute: { method: 'setMuted', value: true }, unMute: { method: 'setMuted', value: false }, pauseVideo: { method: 'pause' }, playVideo: { method: 'play' } };
  const cmd = (func, args = []) => { if (!it.vimeoId || VIMEO[func]) frame?.contentWindow?.postMessage(JSON.stringify(it.vimeoId ? VIMEO[func] : { event: 'command', func, args }), it.vimeoId ? 'https://player.vimeo.com' : '*'); };
  const unframe = () => {
    clearInterval(listen); clearTimeout(guard); clearTimeout(holdTimer);
    if (win) ytFrames.delete(win);
    frame?.remove(); frame = win = null; ready = live = shown = taken = paused = held = false;
  };
  const thumb = () => {
    unframe(); m.classList.remove('held', 'live');
    m.replaceChildren(
      it.vimeoId ? img(it.image, it.image) : img(short ? `https://i.ytimg.com/vi/${it.videoId}/oardefault.jpg` : (it.image || `https://i.ytimg.com/vi/${it.videoId}/hqdefault.jpg`), `https://i.ytimg.com/vi/${it.videoId}/hqdefault.jpg`),
      h('button', { class: 'play', 'aria-label': 'Play video', html: ICON.play, onclick: start }));
    m._restore = null;
  };
  const reveal = () => { // the picture fades and the video is seen
    if (shown) return;
    shown = true; clearTimeout(guard); m.classList.add('live');
    if (m.closest('.card') === autoCard) warmNext(250); // this one is going: the next can load now without getting in its way
  };
  const go = () => { cmd(on ? 'unMute' : 'mute'); cmd('playVideo'); };
  const heard = (d) => {
    if ((d.event === 'onReady' || d.event === 'initialDelivery') && !ready) {
      ready = true; clearInterval(listen);
      if (live) go(); // you got here before it had finished loading
    }
    const st = d.info && typeof d.info === 'object' ? d.info.playerState : undefined;
    if (!live) { if (st === 1) cmd('pauseVideo'); return; } // never plays unless its card is the one on screen
    if (st === 3 || st === 1) taken = true; // 3: buffering, 1: playing. Either way the player has taken the order to play
    if (st === 1) reveal();
  };
  // auto: the player starts by itself as soon as it has loaded (the card is on screen). Otherwise it loads and waits.
  const build = (auto) => {
    // youtubeAccount in config.json: true plays through youtube.com, so a viewer signed in to YouTube in this browser gets their
    // Premium (no adverts) and the watch lands in their YouTube history; false uses the no-cookie player, which knows nobody.
    frame = h('iframe', {
      src: it.vimeoId ? `https://player.vimeo.com/video/${it.vimeoId}?${it.vimeoH ? `h=${it.vimeoH}&` : ''}autoplay=1&muted=${on ? 0 : 1}&playsinline=1&controls=0&title=0&byline=0&portrait=0&dnt=1`
        : `https://www.${cfg.youtubeAccount ? 'youtube' : 'youtube-nocookie'}.com/embed/${it.videoId}?autoplay=${auto ? 1 : 0}&playsinline=1&rel=0&controls=0&enablejsapi=1&mute=${auto && on ? 0 : 1}`,
      allow: 'autoplay; encrypted-media; picture-in-picture; fullscreen', allowfullscreen: true,
      referrerpolicy: 'strict-origin-when-cross-origin', title: it.title, tabindex: -1,
    });
    m.prepend(frame); // underneath the picture, which stays in place until the video is actually moving
    if (it.vimeoId) return;
    win = frame.contentWindow; ytFrames.set(win, heard);
    const w = win; let asked = 0; // ask the player to report back, until it does (or ten seconds have gone)
    listen = setInterval(() => { if (++asked > 40) clearInterval(listen); else w.postMessage('{"event":"listening","id":1,"channel":"widget"}', '*'); }, 250);
  };
  const start = () => {
    document.querySelectorAll('.card').forEach((c) => c !== m.closest('.card') && stopMedia(c));
    // Sound is off each time the app opens. A tap on any video turns it on for the rest of the visit (browsers also
    // only allow sound once the page has been tapped). A web page cannot read the phone's silent switch or volume keys.
    on = soundOn && navigator.userActivation?.hasBeenActive !== false;
    const warm = !!frame;
    live = true;
    if (!warm) build(true); else if (ready) go(); // a player still loading starts itself the moment it reports in (see heard)
    if (it.vimeoId) reveal(); // Vimeo does not report back here: show it loading, as before
    const badge = h('span', { class: 'snd', 'aria-hidden': 'true', html: on ? ICON.vol : ICON.mute });
    const setSound = (v) => {
      on = soundOn = v; cmd(on ? 'unMute' : 'mute');
      badge.innerHTML = on ? ICON.vol : ICON.mute; tap.setAttribute('aria-label', on ? 'Mute video' : 'Turn sound on');
      badge.classList.remove('flash'); void badge.offsetWidth; badge.classList.add('flash');
    };
    // The whole video is one button. A tap in the middle pauses and plays; a tap anywhere else turns sound on and off;
    // press and hold pauses until you let go.
    const setPaused = (v) => { paused = v; cmd(v ? 'pauseVideo' : 'playVideo'); m.classList.toggle('held', v); };
    const release = () => { clearTimeout(holdTimer); if (held && !paused) { cmd('playVideo'); m.classList.remove('held'); } };
    const inMiddle = (e) => {
      if (!e.detail) return false; // keyboard: no position, so it is the sound toggle
      const r = tap.getBoundingClientRect();
      return Math.abs((e.clientX - r.left) / r.width - 0.5) < 0.25 && Math.abs((e.clientY - r.top) / r.height - 0.5) < (short ? 0.2 : 0.38);
    };
    const tap = h('button', { class: 'tap', 'aria-label': on ? 'Mute video' : 'Turn sound on',
      onpointerdown: () => { held = false; if (paused) return; holdTimer = setTimeout(() => { held = true; cmd('pauseVideo'); m.classList.add('held'); }, 350); },
      onpointerup: release, onpointercancel: release, onpointerleave: release,
      onclick: (e) => { if (held) { held = false; return; } if (paused || inMiddle(e)) setPaused(!paused); else setSound(!on); },
      oncontextmenu: (e) => e.preventDefault() });
    m.querySelector('.play')?.remove();
    m.append(tap, badge);
    m._restore = thumb;
    // Nothing has said "playing" in good time. A player loaded in advance that would not start is swapped for one that starts
    // itself, the way it always worked; one that was already starting itself is simply shown.
    clearTimeout(guard);
    guard = setTimeout(() => {
      if (shown || !live) return;
      if (!warm) return reveal();
      if (taken) { guard = setTimeout(reveal, 4000); return; } // it is fetching the video: a slow connection, not a refusal
      warmFails++;
      clearInterval(listen); if (win) ytFrames.delete(win); frame?.remove(); frame = win = null; ready = taken = false;
      build(true); guard = setTimeout(reveal, 2500);
    }, warm ? 2200 : 3000);
  };
  m._start = start;
  m._warm = () => { if (!frame && !it.vimeoId && canWarm()) { on = false; build(false); } }; // load the player now, playing nothing
  m._warmed = () => !!frame && !live;
  m._cool = () => { if (frame && !live) unframe(); }; // it was loaded in advance and is not needed after all
  thumb();
  return m;
}
function podcastPlayer(it) {
  const audio = h('audio', { preload: 'none', src: it.audio });
  audio._free = srcOf(it.sourceId).category === 'flow'; // a set playing behind your work is not feed time
  const btn = h('button', { class: 'pp', 'aria-label': 'Play', html: ICON.play });
  const range = h('input', { type: 'range', min: 0, max: 1000, value: 0, 'aria-label': 'Position' });
  const cur = h('span', {}, '0:00'), dur = h('span', {}, it.duration ? clock(it.duration) : '');
  const length = () => (Number.isFinite(audio.duration) && audio.duration) || it.duration || 0;
  btn.onclick = () => {
    if (!audio.paused) return audio.pause();
    document.querySelectorAll('.card').forEach((c) => c !== btn.closest('.card') && stopMedia(c));
    audio.play().catch(() => {});
  };
  audio.onplay = () => { playing.add(audio); btn.innerHTML = ICON.pause; };
  audio.onpause = audio.onended = () => { playing.delete(audio); btn.innerHTML = ICON.play; };
  audio.ontimeupdate = () => {
    const d = length(); cur.textContent = clock(audio.currentTime); if (d) dur.textContent = clock(d);
    if (!range.matches(':active')) { range.value = d ? (audio.currentTime / d) * 1000 : 0; range.style.setProperty('--v', range.value / 10 + '%'); }
  };
  range.oninput = () => { const d = length(); range.style.setProperty('--v', range.value / 10 + '%'); if (d) audio.currentTime = (range.value / 1000) * d; };
  return h('div', { class: 'player' }, audio, btn, h('div', { class: 'track' }, range, h('div', { class: 'time' }, cur, dur)));
}
// A "do" card: something to do instead of watch, with a timer. While it runs, the clock on the daily limit stands still.
let doUntil = 0;
function doCard(it, i, n) {
  const fmt = (ms) => { const t = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(t / 60)}:${pad(t % 60)}`; };
  const face = h('div', { class: 'do-clock' }, fmt(it.minutes * 60000));
  const btn = h('button', { class: 'pill on' }, `Start ${it.minutes} min`);
  let timer = null, end = 0;
  const stop = (finished) => {
    const ran = finished ? it.minutes * 60000 : it.minutes * 60000 - Math.max(0, end - Date.now());
    clearInterval(timer); timer = null; doUntil = 0;
    btn.textContent = finished ? 'Again' : `Start ${it.minutes} min`; face.textContent = finished ? 'Done' : fmt(it.minutes * 60000);
    if (ran >= 60000) tally('doMs', ran); // minutes spent doing, for the week's scoreboard
    if (finished) { navigator.vibrate?.(300); const L = state.did || (state.did = {}); L[dayOf()] = (L[dayOf()] || 0) + 1; }
    save();
  };
  btn.onclick = () => {
    if (timer) return stop(false);
    end = Date.now() + it.minutes * 60000; doUntil = end; btn.textContent = 'Stop';
    timer = setInterval(() => { const left = end - Date.now(); if (left <= 0) stop(true); else face.textContent = fmt(left); }, 500);
  };
  const head = h('div', { class: 'big' }, it.title), sub = h('p', { class: 'sub' }, it.excerpt);
  const write = h('button', { class: 'lessbtn', style: 'margin:14px auto 0', hidden: true, onclick: () => openNote(it.from) }, 'Or write the step down');
  const el = h('section', { class: 'card card--do', 'data-i': i },
    h('div', {}, h('div', { class: 'meta' }, 'Do, not watch'), head, sub, face, btn, write,
      h('p', { class: 'note', style: 'margin-top:16px' }, 'While the timer runs, your daily limit stands still.')));
  el._leave = () => { if (timer) stop(false); }; // swiping on ends it, so it cannot be used as free browsing time
  // An "apply" card: when it comes up, tie it to the best thing you properly watched in the last 45 minutes.
  const bind = () => {
    if (!it.apply) return;
    if (!it.from) {
      const w = (state.day.watched || []).filter((x) => Date.now() - x.at < 45 * 60000 && x.score >= (cfg.applyAt ?? 5)).sort((a, b) => b.score - a.score)[0];
      if (!w) return;
      it.from = w; save();
    }
    head.textContent = 'Use what you just watched';
    sub.textContent = `"${it.from.title.replace(/[.!?\s]+$/, "")}". ${it.minutes} minutes: do the first thing it showed you, or work out the one step you will take this week.`;
    write.hidden = false;
  };
  el._paint = bind;
  if (it.from) bind();
  return el;
}
function lessonDone(it, btn) {
  const c = (state.courses || []).find((x) => x.id === it.course);
  if (!c || `course:${c.id}:${c.pos}` !== it.id) return;
  c.pos++; c.doneDay = dayOf(); tally('lesson'); save(); buzz(20);
  btn.textContent = 'Done ✓'; btn.disabled = true;
  toast(c.pos >= c.items.length ? 'Course finished' : `Done. Lesson ${c.pos + 1} comes tomorrow.`);
}
// ---------- notes: one line on what you will use. It comes back as a card a day, a week and a month later ----------
function watchedCard(it) { // a card that held you for 20 seconds or more
  const d = state.day; if (!d || it.score == null) return;
  d.watched = [{ id: it.id, title: it.title, url: it.url, sourceId: it.sourceId, type: it.type, score: it.score, at: Date.now() }, ...(d.watched || []).filter((w) => w.id !== it.id)].slice(0, 6);
  if (it.score >= (cfg.noteAt ?? 6) && !noteFor(it.id)) askNote(it);
}
let askTimer, askedAt = 0;
function askNote(it) { // a quiet offer after a good one; at most every four minutes
  if (locked || Date.now() - askedAt < 4 * 60000) return;
  askedAt = Date.now();
  const b = $('#ask');
  b.textContent = 'Good one. Note what you will use  ›'; b._it = it; b.classList.add('show');
  clearTimeout(askTimer); askTimer = setTimeout(() => b.classList.remove('show'), 10000);
}
function openNote(it, after) {
  const el = $('#sheet'), old = noteFor(it.id);
  const area = h('textarea', { rows: 3, maxlength: 240, placeholder: 'One line. What will you use from this, and where?', 'aria-label': 'Your note' });
  area.value = old?.text || '';
  const close = () => { el.hidden = true; el.replaceChildren(); };
  const keep = () => {
    const text = area.value.replace(/\s+/g, ' ').trim();
    if (!text) return close();
    if (old) old.text = text;
    else {
      state.notes = [{ id: Date.now().toString(36), item: { id: it.id, title: it.title, url: it.url, sourceId: it.sourceId, type: it.type, tags: tagsFor(it) }, text, at: new Date().toISOString(), step: 0 }, ...(state.notes || [])].slice(0, 400);
      tally('note'); nudge(it.sourceId, 0.5); signal('note', it); retuneAhead();
    }
    save(); close(); buzz(20); toast(old ? 'Note updated' : 'Kept. It comes back to you tomorrow.'); after?.(); syncSoon();
    document.querySelectorAll('.icon.note').forEach((b) => b._paint?.());
  };
  el.replaceChildren(h('div', { class: 'sheet-in' },
    h('div', { class: 'meta' }, 'What will you use from this?'),
    h('p', { class: 'sheet-title' }, it.title),
    area,
    h('div', { class: 'sheet-btns' }, h('button', { class: 'pill', onclick: close }, 'Cancel'), h('button', { class: 'pill on go', onclick: keep }, 'Keep'))));
  el.onclick = (e) => { if (e.target === el) close(); };
  el.hidden = false; area.focus();
}
function noteButton(it) {
  const b = iconBtn('note', 'Write a note', ICON.note, () => openNote(it));
  const paint = b._paint = () => { const on = !!noteFor(it.id); b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); };
  paint();
  return b;
}
const countOf = () => null; // cards are no longer numbered
function recallCard(it, i, n) {
  const body = h('div', {});
  const answer = (a) => {
    const nt = noteById(it.note); if (!nt) return;
    if (a === 'done') { nt.done = dayOf(); tally('act'); signal('done', nt.item); retuneAhead(); } // the strongest signal there is: you used it
    else if (a === 'drop') nt.dropped = dayOf(); else nt.step = (nt.step || 0) + 1;
    save(); paint(); syncSoon();
  };
  const paint = () => {
    const nt = noteById(it.note), open = nt && !nt.dropped && !nt.done && `recall:${nt.id}:${nt.step || 0}` === it.id;
    body.replaceChildren(...[
      h('div', { class: 'meta' }, nt ? `Your note  ·  ${ago(nt.at)}` : 'Your note'),
      h('div', { class: 'big quote' }, nt ? nt.text : 'This note has gone.'),
      nt?.item?.title && h('a', { class: 'from', href: nt.item.url, target: '_blank', rel: 'noopener noreferrer' }, `From: ${nt.item.title}`),
      open && h('p', { class: 'note', style: 'margin-top:24px' }, 'Have you used it yet?'),
      open ? h('div', { class: 'choices3' },
        h('button', { class: 'pill on', onclick: () => answer('done') }, 'Done it'),
        h('button', { class: 'pill', onclick: () => answer('keep') }, 'Not yet'),
        h('button', { class: 'pill', onclick: () => answer('drop') }, 'Drop it'))
        : nt && h('p', { class: 'note', style: 'margin-top:24px' }, nt.done ? 'Done. One for the doing column.' : nt.dropped ? 'Dropped.'
          : (nt.step || 0) >= RECALL_DAYS.length ? 'Kept. That was its last visit.' : `Kept. It comes back ${['a day', 'a week', 'a month'][nt.step]} after you wrote it.`),
    ].filter(Boolean));
  };
  paint();
  return h('section', { class: 'card card--recall', 'data-i': i }, body, countOf(i, n));
}
// The weekly review is written on your own computer from the private backup, and read back from there. Everything in it is shown as plain text.
function reviewParts(r, repaint) {
  const done = state.reviewDone === r.id;
  const change = Object.entries(r.mixChange || {}).filter(([id, d]) => cats.some((c) => c.id === id) && Number.isInteger(d) && d && Math.abs(d) <= 20).slice(0, 3);
  const finish = (applied) => {
    if (applied) for (const [id, d] of change) state.mix[id] = Math.max(0, Math.min(100, (state.mix[id] || 0) + d));
    state.reviewDone = r.id; if (applied) state.reviewApplied = r.id;
    save(); repaint(); syncSoon();
    if (applied) { toast('Mix changed'); rebuildUnseen(); }
  };
  return [
    h('div', { class: 'meta' }, `Weekly review  ·  ${tidy(r.id, 12)}`),
    h('h2', { class: 'rv-head' }, tidy(r.headline, 130)),
    h('ul', { class: 'points' }, (Array.isArray(r.went) ? r.went : []).slice(0, 3).map((x) => h('li', {}, tidy(x, 160)))),
    change.length > 0 && h('p', { class: 'rv-line' }, h('b', {}, 'One change: '), change.map(([id, d]) => `${catName(id)} ${d > 0 ? '+' : '−'}${Math.abs(d)}`).join(', ') + (r.why ? `. ${tidy(r.why, 150)}` : '')),
    r.experiment && h('p', { class: 'rv-line' }, h('b', {}, 'This week, try: '), tidy(r.experiment, 180)),
    done ? h('p', { class: 'note', style: 'margin-top:18px' }, state.reviewApplied === r.id ? 'Change applied to your Daily mix.' : 'Read. Mix left as it is.')
      : h('div', { class: 'choices3' },
        change.length > 0 && h('button', { class: 'pill on', onclick: () => finish(true) }, 'Apply the change'),
        h('button', { class: 'pill', onclick: () => finish(false) }, change.length ? 'Not now' : 'Got it')),
  ].filter(Boolean);
}
function reviewCard(it, i, n) {
  const body = h('div', {});
  const paint = () => {
    const r = state.reviewData;
    body.replaceChildren(...(r && 'review:' + r.id === it.id ? reviewParts(r, paint) : [h('div', { class: 'meta' }, 'Weekly review'), h('p', { class: 'sub' }, 'A newer review has replaced this one. It is in Settings, under Progress.')]));
  };
  paint();
  return h('section', { class: 'card card--review', 'data-i': i }, body, countOf(i, n));
}
function checkinCard(it, i, n) {
  const row = h('div', { class: 'choices3', style: 'justify-content:center' },
    h('button', { class: 'pill on', onclick: () => renderSettings('you') }, 'Set them now'),
    h('button', { class: 'pill', onclick: () => {
      state.goals = { ...(state.goals || {}), snooze: dayOf(new Date(Date.now() + 3 * 864e5)) }; save();
      row.replaceChildren(h('p', { class: 'note' }, 'It will ask again in three days.'));
    } }, 'Later'));
  return h('section', { class: 'card card--do', 'data-i': i }, h('div', {},
    h('div', { class: 'meta' }, 'Monthly check-in'), h('div', { class: 'big' }, 'What are you working on this month?'),
    h('p', { class: 'sub' }, 'Five minutes. One project or one question under each goal, so the feed aims at what you are doing now.'), row), countOf(i, n));
}
function card(it, i, n) {
  if (it.type === 'do') return doCard(it, i, n);
  if (it.type === 'recall') return recallCard(it, i, n);
  if (it.type === 'review') return reviewCard(it, i, n);
  if (it.type === 'checkin') return checkinCard(it, i, n);
  const s = srcOf(it.sourceId);
  const kind = { video: 'Video', short: 'Short', article: 'Article', podcast: 'Podcast' }[it.type];
  const isVid = it.type === 'video' || it.type === 'short';
  // Every card is laid out the same way: the picture or video on a stage, the words bottom left, the buttons in a rail down the right.
  // Behind anything that is not a full-height Short sits a blurred, darkened copy of its own picture.
  const media = isVid ? videoMedia(it) : it.image ? h('div', { class: 'media' }, img(it.image)) : null;
  const back = media && it.type !== 'short' ? h('canvas', { class: 'bg', width: 36, height: 64, 'aria-hidden': 'true' }) : null;
  const toggle = () => el.classList.toggle('open');
  const cap = h('div', { class: 'cap' },
    h('div', { class: 'src' }, h('b', {}, it.via ? `${it.via}` : s.name), h('span', {}, [it.via && `in ${s.name}`, ago(it.published)].filter(Boolean).join('  ·  ')), !it.course && followPill(s.id)),
    h('div', { class: 'meta' }, [catName(s.category), kind, newSince(it) && 'New', it.wild && 'Something different'].filter(Boolean).join('  ·  ')),
    h('h2', {}, it.title),
    it.why && h('p', { class: 'why' }, it.why), // one line from the scorer on why this is in front of you
    it.type !== 'short' && it.excerpt && !(it.type === 'article' && it.points?.length) && h('p', { class: 'excerpt' }, it.excerpt),
    it.points?.length > 0 && h('ul', { class: 'points', 'data-label': 'From its description' }, it.points.map((p) => h('li', {}, p))),
    tagsFor(it).length > 0 && h('p', { class: 'tags' }, tagsFor(it).join('  ·  ')), // what the phone learns from when you vote, save or note
    it.also?.length > 0 && h('p', { class: 'also' }, `Also covered by ${it.also.join(', ')}`),
    it.via && s.type === 'topic' && isVid && h('button', { class: 'lessbtn', onclick: () => {
      if (!isBlocked(it)) blocked().push(it.via);
      save(); toast(`Hidden: ${it.via}. Undo in Settings.`); rebuildUnseen();
    } }, `Hide everything from ${it.via}`),
    it.doc && h('a', { class: 'doc', href: it.doc, target: '_blank', rel: 'noopener noreferrer' }, 'Source document', arrow(), h('span', {}, hostOf(it.doc))),
    it.type === 'podcast' && podcastPlayer(it),
    (it.course || it.type === 'article') && h('div', { class: 'more' },
      it.course && h('button', { class: 'pill on', onclick: (e) => lessonDone(it, e.currentTarget) }, 'Lesson done'),
      it.type === 'article' && h('a', { class: 'pill go out', href: outHref(it), target: '_blank', rel: 'noopener noreferrer', onclick: () => openedOut(it) }, 'Read', arrow())));
  // The words show a few quiet lines. A tap on them opens the rest (description, takeaways, follow); a second tap folds it away.
  cap.onclick = (e) => { if (!e.target.closest('button, a, input')) toggle(); };
  const rail = h('div', { class: 'rail' },
    it.score != null && fitRing(it.score, toggle),
    ...voteButtons(it), noteButton(it), saveButton(it),
    iconBtn('share', 'Share link', ICON.share, () => share(it)),
    it.type !== 'article' && h('a', { class: 'icon out', 'aria-label': `Open in ${outLabel(it)}`, href: outHref(it), target: '_blank', rel: 'noopener noreferrer', html: ICON.out, onclick: () => openedOut(it) }));
  const el = h('section', { class: `card item card--${it.type}${it.course ? ' lesson' : ''}${media ? '' : ' card--bare'}`, 'data-i': i },
    back,
    h('div', { class: 'stage' }, media),
    cap, rail);
  // the backdrop is drawn from the card's own picture when that has loaded ("load" does not bubble, so it is caught on the way down)
  if (back) el.addEventListener('load', (e) => { if (e.target.matches?.('.media img')) paintBackdrop(back, e.target, !!it.videoId && !it.vimeoId); }, true);
  return el;
}
// The soft, darkened copy of a card's picture that sits behind it. It is painted once, very small, and stretched to fill the
// card, so it costs nothing while you swipe. (A live blur on every card made swiping stutter on a phone.)
function paintBackdrop(canvas, pic, youtube) {
  try {
    const c = canvas.getContext('2d'), W = canvas.width, H = canvas.height, w = pic.naturalWidth;
    let hh = pic.naturalHeight, top = 0;
    if (!w || !hh) return;
    if (youtube && Math.abs(w / hh - 4 / 3) < 0.02) { top = hh * 0.125; hh *= 0.75; } // YouTube's 4:3 thumbnails carry black bars above and below the picture
    const k = Math.max(W / w, H / hh) * 1.25; // fill the card, running a little over the edges so the blur has picture to draw on
    c.clearRect(0, 0, W, H);
    if (typeof c.filter === 'string') c.filter = 'blur(3px) brightness(0.4) saturate(1.3)';
    c.drawImage(pic, 0, top, w, hh, (W - w * k) / 2, (H - hh * k) / 2, w * k, hh * k);
    if (typeof c.filter !== 'string') { c.fillStyle = 'rgba(0, 0, 0, 0.6)'; c.fillRect(0, 0, W, H); } // no canvas filters here: darken it at least
    canvas.classList.add('in');
  } catch { /* a picture that cannot be drawn leaves the plain dark card */ }
}
// How well a card fits your goals, as a ring: the arc is the score out of ten, and its colour says the same thing at a glance
// (red: not really, up to 3; yellow: middling, 4 to 6; green: a strong fit, 7 and over). A tap opens the card's "why".
function fitRing(score, onclick) {
  const v = Math.max(0, Math.min(10, Number(score) || 0)), c = 2 * Math.PI * 15;
  const band = v >= 7 ? ['hi', 'a strong fit'] : v >= 4 ? ['mid', 'a middling fit'] : ['lo', 'not much of a fit'];
  return h('button', { class: 'ring ' + band[0], 'aria-label': `Fit ${v} of 10, ${band[1]}. Show why`, onclick,
    html: `<svg viewBox="0 0 36 36"><circle cx="18" cy="18" r="15"/><circle class="arc" cx="18" cy="18" r="15" stroke-dasharray="${(c * v / 10).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 18 18)"/></svg><b>${v}</b>` });
}
function endCard(n) {
  const sub = h('p', { class: 'sub' });
  const el = h('section', { class: 'card card--end', 'data-i': n }, h('div', {}, h('div', { class: 'big' }, cfg.endless ? "You're all caught up." : "That's today's deck."), sub));
  el._paint = () => { sub.innerHTML = `${n} cards in <b>${Math.max(1, Math.round(state.day.usedMs / 60000))} min</b>. ${cfg.endless ? 'More arrives with the next fetch.' : 'The next deck arrives at midnight.'}`; };
  el._paint();
  return el;
}

// Autoplay, Instagram-style: a video starts once its card has settled on screen and stops when it leaves.
let soundOn = false; // this visit only: starts muted every time the app opens
let autoTimer, warmTimer, autoCard;
const overlayOpen = (cardEl) => !$('#settings').hidden || !$('#story').hidden || (!$('#search').hidden && !cardEl.closest('#search'));
function autoplaySoon(cardEl) {
  if (cfg.autoplay === false) return;
  clearTimeout(autoTimer); autoCard = cardEl;
  const m = cardEl.querySelector('.media');
  const ok = () => m?._start && !m._restore && cardEl.isConnected && !locked && !overlayOpen(cardEl) && document.visibilityState === 'visible';
  if (m?._warmed?.() && ok()) m._start(); // its player was loaded while you watched the card before: start it now
  else autoTimer = setTimeout(() => { if (ok()) m._start(); }, 450); // short pause so flicking past cards does not start each one
  warmNext(m?._start ? 4000 : 400); // a video is left alone until it says it is playing (see reveal), or four seconds have gone
}
// Load the player of the card after the one on screen, playing nothing, so that a swipe starts it at once.
function warmNext(ms) {
  clearTimeout(warmTimer);
  warmTimer = setTimeout(() => {
    const c = autoCard;
    if (c?.isConnected && canWarm() && !locked && !overlayOpen(c) && document.visibilityState === 'visible') c.nextElementSibling?.querySelector('.media')?._warm?.();
  }, ms);
}
// A card has settled on screen: silence every other card in its list first, then start this one.
// (A neighbour can stay a fraction of a pixel in view on some phones, so "fully gone" is not a safe signal on its own.)
function nowCurrent(cardEl) {
  for (const other of cardEl.parentElement.children) if (other !== cardEl) { stopMedia(other, true); other._leave?.(); }
  autoplaySoon(cardEl);
  // fetch the pictures of the next two cards (and the one before) now, so they are already there when you swipe
  for (const near of [cardEl.nextElementSibling, cardEl.nextElementSibling?.nextElementSibling, cardEl.previousElementSibling]) {
    near?.querySelectorAll('img[loading="lazy"]').forEach((im) => { im.loading = 'eager'; });
  }
}
function leftView(cardEl) { if (autoCard === cardEl) clearTimeout(autoTimer); stopMedia(cardEl); cardEl._leave?.(); }
const stopFeedMedia = () => { clearTimeout(autoTimer); clearTimeout(warmTimer); document.querySelectorAll('#feed .card').forEach((c) => stopMedia(c, true)); };

let watcher, extending = false;
// Endless mode: when the last few cards come into view, deal another batch to the same mix and add it underneath.
// Time is the only limit. If nothing unseen is left, an end card appears instead.
function extendDeck() {
  const d = state.day;
  if (locked || d.exhausted || d.pos < d.deck.length - 5) return;
  const start = d.deck.length;
  const built = buildDeck(`${d.date}+${start}`, cfg.deckSize, !!(cfg.endless || cfg.testMode));
  const more = built.length ? extras(built, `${d.date}+${start}`, false) : built;
  const feedEl = $('#feed');
  if (!more.length) {
    d.exhausted = true; save();
    const end = endCard(start); feedEl.append(end); watcher?.observe(end);
    return;
  }
  for (const it of more) state.seen[it.id] = d.date;
  d.deck.push(...more); d.size = d.deck.length; save();
  const els = more.map((it, i) => card(it, start + i, 0));
  feedEl.append(...els);
  els.forEach((el) => watcher?.observe(el));
}
function renderFeed() {
  const feedEl = $('#feed');
  watcher?.disconnect();
  const deck = state.day.deck;
  if (!deck.length) {
    feedEl.replaceChildren(h('section', { class: 'card card--end' }, h('div', {},
      h('div', { class: 'big' }, 'Nothing new today.'),
      h('p', { class: 'sub' }, feed.items.length ? "You've seen everything from the sources you follow." : 'No feed yet. Run the fetcher: node scripts/fetch.mjs'))));
    return;
  }
  const total = cfg.endless ? 0 : deck.length; // endless: no "of 30" on the counter
  const els = deck.map((it, i) => card(it, i, total));
  if (!cfg.endless || state.day.exhausted) els.push(endCard(deck.length));
  feedEl.replaceChildren(...els);
  feedEl.style.scrollBehavior = 'auto';
  els[Math.min(state.day.pos, els.length - 1)].scrollIntoView();
  watcher = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (e.isIntersecting && e.intersectionRatio >= 0.6) {
        state.day.pos = +e.target.dataset.i; state.day.max = Math.max(state.day.max ?? 0, state.day.pos); saveSoon(); e.target._paint?.();
        if (cfg.endless && state.day.pos >= state.day.deck.length - 5 && !extending) { extending = true; whenIdle(() => { extending = false; extendDeck(); }, 900); } // the next batch is built after the swipe, not during it
        settle(state.day.deck[state.day.pos]);
        nowCurrent(e.target);
      } else if (e.intersectionRatio < 0.3) leftView(e.target);
    }
  }, { root: feedEl, threshold: [0, 0.3, 0.6] });
  els.forEach((el) => watcher.observe(el));
}

// ---------- time allowance ----------
const NUDGES = [
  'Go touch grass.',
  'Nobody ever said: I wish I had scrolled more.',
  'The tomatoes will not plant themselves.',
  'Close this. Build something.',
  'Call someone you love.',
  'Ten pages of a real book beats ten more cards.',
  'Twenty press-ups. Then decide.',
  'Your future self is watching. Give him something to work with.',
  'The feed will be here tomorrow. Today will not.',
  'Go and fix that thing you keep walking past.',
  'Small daily effort beats big someday plans.',
  'You came for the signal. You have it. Go.',
];
const mixRGB = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
function barColour(p) { // white for most of the day's time, warming to orange, red at the very end
  const w = [245, 245, 247], o = [255, 122, 26], r = [255, 69, 58];
  return `rgb(${(p < 0.6 ? w : p < 0.9 ? mixRGB(w, o, (p - 0.6) / 0.3) : mixRGB(o, r, (p - 0.9) / 0.1)).join(',')})`;
}
const BAR = 3; // the hairline's resting height in px (matches --bar-base in styles.css)
// The menu: one button bottom right, under the button rail, opens a sheet with the time left, search, saved, new cards, settings and the two sliders.
function openMenu() {
  if (locked) return;
  const m = $('#menu'); m.classList.remove('closing'); m.hidden = false; $('#menu-btn').setAttribute('aria-expanded', 'true'); paintBar();
}
function closeMenu(now) {
  const m = $('#menu'); if (m.hidden) return;
  $('#menu-btn').setAttribute('aria-expanded', 'false');
  if (now === true) { m.hidden = true; m.classList.remove('closing'); return; }
  m.classList.add('closing'); // slides away, then goes
  setTimeout(() => { if (m.classList.contains('closing')) { m.hidden = true; m.classList.remove('closing'); } }, 200);
}
function paintBar() {
  const used = state.day.usedMs, left = Math.max(0, allowanceMs() - used);
  const p = Math.min(1, used / allowanceMs());
  const root = document.documentElement.style, bar = $('#bar');
  // Last two minutes (less on a very short limit): the bar grows downward, slowly at first, until it covers the whole screen.
  const win = Math.min(120000, allowanceMs() * 0.2);
  const f = left >= win ? 0 : 1 - left / win;
  const thick = BAR + 5 * Math.max(0, (p - 0.5) / 0.5); // a hairline for the first half of the day's time, thickening through the second
  const height = thick + Math.pow(f, 1.6) * ($('#app').clientHeight - thick);
  // These are set on the bar itself, and only when they have changed. (Set on the whole page every second, they made the
  // browser re-style every card every second, which showed up as stutter while swiping.)
  const put = (el, k, v) => { if (el.style.getPropertyValue(k) !== v) el.style.setProperty(k, v); };
  const say = (el, v) => { if (el.textContent !== v) el.textContent = v; };
  const colour = barColour(p);
  put(bar, '--bar-h', (f > 0 ? height.toFixed(1) : (Math.round(height * 2) / 2).toFixed(1)) + 'px');
  put(bar, '--s', p.toFixed(4));
  put(bar, '--bar-c', colour);
  bar.classList.toggle('final', f > 0);
  bar.classList.toggle('talk', height > 150);
  bar.setAttribute('aria-valuenow', Math.round(p * 100));
  say($('#bar-quote'), NUDGES[Math.floor(used / 10000) % NUDGES.length]);
  const mins = Math.ceil(left / 60000);
  const short = left > 60000 ? (mins > 90 ? `${Math.floor(mins / 60)} h ${mins % 60} min left` : `${mins} min left`) : `${Math.ceil(left / 1000)} sec left`;
  say($('#bar-count'), short);
  say($('#timeleft'), short + (cfg.testMode ? '  ·  test mode' : ''));
  $('#timeleft').style.opacity = f > 0 ? 0 : 1; // once the bar starts to grow it carries its own countdown
  if (!$('#menu').hidden) {
    const m = $('#menu');
    put(m, '--p', (p * 100).toFixed(1) + '%'); put(m, '--bar-c', colour);
    say($('#menu-left'), short);
    say($('#menu-used'), `${Math.round(used / 60000)} min used of ${span(allowanceMin())}`);
  }
}
// ---------- Clips: a paperclip in a fedora who tells you how much of the day's time is gone ----------
const NAG_AT = [25, 50, 75, 90, 95]; // percent of the daily limit
const NAGS = {
  25: ["{t} gone, boss. I got more clips than you got excuses. Keep it short.",
    "Ay. {t} on the feed already. Empires ain't built with thumbs.",
    "A quarter of today's ration, gone. That's {t} you ain't gettin' back. Capisce?",
    "{t}. I'm just sayin', the guys who run things ain't watchin' this. They're bein' watched."],
  50: ["Halfway, wise guy. {t}. You plannin' the empire or buildin' it?",
    "{t}. Half the clip's empty and you ain't hit nothin' yet.",
    "Fifty percent. All this plannin', and who's doin' the work? Not you. Not for {t}.",
    "{t} of your one life, boss. I counted. I'm good with clips and I'm good with numbers."],
  75: ["{t}. Three quarters down. The real work's outside, and it's gettin' impatient.",
    "I'm reloadin'. You should be too. {left} left, then go do some real shit.",
    "Seventy-five percent. Know who scrolls this much? Guys who work for other guys.",
    "{t}, boss. You coulda made the ask by now. Twice."],
  90: ["Ninety percent. {left} left. Start walkin' to the door, nice and slow.",
    "{t} today. That proposal ain't gonna send itself. Fuggedaboutit and go.",
    "{left}. Finish what you're watchin' and get outta here. I ain't jokin'. I got clips."],
  95: ["Last warnin'. {left}. Put the phone down and nobody's empire gets hurt.",
    "Ninety-five. I ain't askin' again. Go put in the work.",
    "{left} and I close this joint myself. Go build somethin', boss."],
};
const spoken = (ms) => {
  const m = Math.max(1, Math.round(ms / 60000)), hh = Math.floor(m / 60), mm = m % 60;
  return [hh && `${hh} hour${hh > 1 ? 's' : ''}`, (mm || !hh) && `${mm} minute${mm > 1 ? 's' : ''}`].filter(Boolean).join(' ');
};
let nagTimer;
function hideNag() { clearTimeout(nagTimer); $('#clips').classList.remove('show'); }
function nag() {
  const d = state.day, pct = d.usedMs / allowanceMs() * 100;
  const at = NAG_AT.filter((n) => pct >= n).pop() || 0;
  if (at < (d.nag || 0)) d.nag = at; // the timer was reset or the limit raised: the later ones can come round again
  if (at <= (d.nag || 0)) return;
  d.nag = at; save();
  if (cfg.mascot === false || locked || $('#bar').classList.contains('final')) return;
  const lines = NAGS[at], line = lines[Math.floor(Math.random() * lines.length)];
  $('#clips-say').textContent = line.replace('{t}', spoken(d.usedMs)).replace('{left}', spoken(allowanceMs() - d.usedMs));
  $('#clips').classList.add('show');
  try { navigator.vibrate?.(40); } catch { /* not allowed before a tap */ }
  clearTimeout(nagTimer); nagTimer = setTimeout(hideNag, 9000);
}
function limitBox() { // the daily limit, and an optional plan that lowers it a little every day
  const pct = (r) => r.style.setProperty('--v', (r.value - r.min) / ((r.max - r.min) || 1) * 100 + '%');
  // with the plan on, start again from today's figure each time this opens, so the slider always shows today's limit
  if (state.wean?.on) { state.limit = allowanceMin(); state.wean.from = dayOf(); save(); }
  const head = h('span'), baseLabel = h('span'), goalLabel = h('span'), status = h('p', { class: 'note', style: 'margin:10px 0 0' });
  const base = h('input', { type: 'range', min: 5, max: 240, step: 5, value: baseMin(), 'aria-label': 'Daily limit in minutes' });
  const goal = h('input', { type: 'range', min: 5, max: 240, step: 5, value: 30, 'aria-label': 'Goal in minutes' });
  const toggle = h('button', { class: 'pill', onclick: () => {
    const w = state.wean ||= { step: 1, goal: Math.min(30, baseMin()) };
    w.on = !w.on; w.from = dayOf(); save(); sync(); paintBar();
  } });
  const steps = [1, 2, 5].map((n) => h('button', { class: 'pill', onclick: () => { state.wean.step = n; save(); sync(); } }, `${n} min`));
  const plan = h('div', {},
    h('div', { class: 'mix-row' }, h('div', { class: 'top' }, h('span', {}, 'Each day, take off'), h('span')), h('div', { style: 'display:flex;gap:8px;margin-top:10px' }, steps)),
    h('div', { class: 'mix-row' }, h('div', { class: 'top' }, h('span', {}, 'Until it reaches'), goalLabel), goal),
    status);
  const sync = () => {
    const w = state.wean, on = !!w?.on, b = baseMin(), today = allowanceMin();
    head.textContent = `${span(today)} ${on && today > w.goal ? 'today' : 'a day'}`;
    baseLabel.textContent = span(b); pct(base);
    toggle.textContent = on ? 'On' : 'Off'; toggle.classList.toggle('on', on); toggle.setAttribute('aria-pressed', on);
    plan.hidden = !on;
    if (!on) return;
    if (w.goal > b) w.goal = b;
    if (document.activeElement !== goal) { goal.max = b; goal.value = w.goal; } goalLabel.textContent = span(w.goal); pct(goal);
    steps.forEach((el, i) => el.classList.toggle('on', [1, 2, 5][i] === w.step));
    const days = Math.ceil((b - w.goal) / w.step) - daysSince(w.from);
    const when = new Date(); when.setDate(when.getDate() + days);
    status.textContent = days <= 0 ? `You are at your goal of ${span(w.goal)} a day.`
      : `${span(today)} today, ${span(Math.max(w.goal, today - w.step))} tomorrow. It reaches ${span(w.goal)} on ${when.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}.`;
  };
  const check = () => { save(); if (state.day.usedMs >= allowanceMs()) { $('#settings').hidden = true; lock(); } };
  // moving the limit restarts the plan from the new figure, today
  // A slip of the slider cannot lock you out: pulled under what you have used today, it leaves 5 minutes (or what was left,
  // if that was less) and the new limit starts in full tomorrow.
  const KEEP = 5 * 60000;
  base.oninput = () => {
    const d = state.day, before = allowanceMs();
    state.limit = +base.value; if (state.wean) state.wean.from = dayOf();
    if (allowanceMin() * 60000 < d.usedMs + KEEP) d.floor = Math.max(d.floor || 0, Math.min(before, d.usedMs + KEEP));
    sync(); paintBar();
  };
  base.onchange = () => { if (allowanceMin() * 60000 < (state.day.floor || 0)) toast('Starts tomorrow. Today keeps its last minutes.'); check(); };
  goal.oninput = () => { state.wean.goal = +goal.value; sync(); };
  goal.onchange = () => { goal.blur(); check(); sync(); };
  sync();
  return h('div', {},
    h('p', { class: 'limits' }, cfg.endless ? 'No card limit' : `${cfg.deckSize} cards a day`, h('br'), head),
    h('div', { class: 'mix-row' }, h('div', { class: 'top' }, h('span', {}, 'Daily limit'), baseLabel), base),
    h('div', { class: 'mix-row' }, h('div', { class: 'top', style: 'align-items:center' }, h('span', {}, 'Lower it a little every day'), toggle)),
    plan);
}
function resetTimer() { // test mode only
  if (!cfg.testMode) return;
  state.day.usedMs = 0; state.day.searchMs = 0; save(); startDay();
}
function untilMidnight() {
  const now = new Date(); const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const m = Math.ceil((next - now) / 60000);
  return m >= 60 ? `${Math.floor(m / 60)}h ${pad(m % 60)}m` : `${m} min`;
}
function lock() {
  locked = true;
  hideNag(); $('#sheet').hidden = true; $('#ask').classList.remove('show');
  playing.forEach((a) => a.pause());
  watcher?.disconnect();
  $('#feed').replaceChildren(); // removes every player
  $('#settings').hidden = true; $('#story').hidden = true; $('#story').replaceChildren(); $('#bar').hidden = true;
  closeMenu(true); $('#menu-btn').hidden = true; $('#timeleft').hidden = true; closeSearch();
  const left = h('b', {}, untilMidnight());
  const el = $('#lock');
  el.replaceChildren(...[h('div', { class: 'big' }, NUDGES[Math.floor(Math.random() * NUDGES.length)]),
    h('p', { class: 'sub' }, `That's your ${span(allowanceMin())}. The feed is closed until midnight. Back in `, left, '.'),
    cfg.testMode && h('button', { class: 'reset', onclick: resetTimer }, 'Reset timer (test mode)')].filter(Boolean));
  el._left = left; el.hidden = false;
}
function startDay() {
  ensureDay();
  locked = false;
  $('#lock').hidden = true; $('#bar').hidden = false;
  $('#menu-btn').hidden = false; $('#timeleft').hidden = false; $('#blend').hidden = !instaMix();
  paintSavedBtn();
  paintBar();
  if (state.day.usedMs >= allowanceMs()) lock(); else renderFeed();
}
let last = Date.now(), sinceSave = 0;
function tick() {
  const now = Date.now(); const dt = Math.min(now - last, 2000); last = now;
  if (state.day.date !== dayOf()) return startDay(); // midnight: new deck, fresh allowance
  if (locked) { $('#lock')._left.textContent = untilMidnight(); return; }
  if (document.visibilityState !== 'visible' && ![...playing].some((a) => !a._free)) return; // off screen: only a playing podcast counts, and Flow sets never do
  if (doUntil > now) return; // a "do" timer is running: this time is free
  state.day.usedMs += dt;
  { // where the time went, for the weekly review; and how long the current card has been up
    const searching = !$('#search').hidden;
    if (cur && !searching && $('#settings').hidden) cur.ms += dt;
    const where = searching ? '_search' : cur ? (cur.it.course ? '_course' : srcOf(cur.it.sourceId).category) : '';
    if (where) { const L = (state.log || (state.log = {})), day = L[state.day.date] || (L[state.day.date] = {}); day[where] = (day[where] || 0) + dt; }
  }
  if (!$('#search').hidden) { // search has its own small budget
    state.day.searchMs = (state.day.searchMs || 0) + dt;
    const el = $('#search');
    if (searchLeftMs() <= 0) { closeSearch(); toast('Search is done for today'); }
    else if (el._left) el._left.textContent = `${Math.max(1, Math.ceil(searchLeftMs() / 60000))} min of search left today`;
  }
  if ((sinceSave += dt) >= 5000) { sinceSave = 0; save(); }
  paintBar();
  if ($('#bar').classList.contains('final')) hideNag(); else nag();
  if (state.day.usedMs >= allowanceMs()) { save(); lock(); }
}

// Deal a whole new set of cards on demand, from whatever the fetcher last published.
let refreshing = false;
async function refreshDeck() { // the refresh button, or a pull down on the first card
  if (locked || refreshing) return;
  refreshing = true; $('#refresh-btn').classList.add('spin');
  await checkBuild(true); // a newer version of the app reloads the page here
  const before = feed.generatedAt;
  feed = await getJSON('feed.json').catch(() => feed); // pick up anything the fetcher has added
  gotFeed(); await soon(pullPrivate());
  refreshing = false; $('#refresh-btn').classList.remove('spin');
  const d = state.day;
  d.rev = (d.rev || 0) + 1;
  const deck = extras(buildDeck(`${d.date}#${d.rev}`, cfg.deckSize, true), `${d.date}#${d.rev}`, true, new Set()); // repeats allowed where a category has run out
  for (const it of deck) state.seen[it.id] = d.date;
  Object.assign(d, { deck, pos: 0, max: 0, size: deck.length, exhausted: false });
  save(); renderFeed();
  toast(feed.generatedAt !== before ? 'New cards, with fresh stories just in' : `New cards · stories last fetched ${ago(feed.generatedAt)}`);
}

// ---------- settings ----------
// ---------- New you: a profile made in a Claude interview and pasted in ----------
async function copyText(text, done) {
  try { await navigator.clipboard.writeText(text); toast(done); return true; } catch { return false; }
}
async function interviewPrompt() {
  const tpl = await fetch('new-you-prompt.md', { cache: 'no-store' }).then((r) => (r.ok ? r.text() : Promise.reject(new Error('prompt'))));
  const lines = cats.map((c) => {
    const names = sources.filter((s) => s.category === c.id && s.type !== 'topic').map((s) => s.name);
    return `- ${c.id}: ${c.name}${c.id === 'topics' ? ' (news pulled in on the "topics" phrases)' : names.length ? ' (' + names.slice(0, 8).join(', ') + (names.length > 8 ? ', …' : '') + ')' : ''}`;
  });
  return tpl.replace('{{CATEGORIES}}', lines.join('\n'));
}
function cleanMix(m) { // keep known categories and sane numbers only
  if (!m || typeof m !== 'object') return null;
  m = remapMix(m);
  const out = {};
  for (const c of cats) { const v = Number(m[c.id]); out[c.id] = Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v))) : 0; }
  return Object.values(out).some((v) => v > 0) ? out : null;
}
function applyProfile(text) {
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  if (a < 0 || b <= a) throw new Error('That does not look like a profile. Copy the whole code block.');
  let p;
  try { p = JSON.parse(text.slice(a, b + 1)); } catch { throw new Error('The code is incomplete. Copy the whole block and try again.'); }
  if (p.pitstop !== 1) throw new Error('That is not a Pit Stop profile.');
  const mix = cleanMix(p.newYou?.mix), old = cleanMix(p.oldYou?.mix);
  if (!mix && !old) throw new Error('The profile has no mix in it.');
  const strings = (x, n, len) => (Array.isArray(x) ? x : []).filter((t) => typeof t === 'string').map((t) => t.replace(/\s+/g, ' ').trim().slice(0, len)).filter(Boolean).slice(0, n);
  if (mix) state.mix = mix;
  if (old) state.oldMix = old;
  for (const t of strings(p.newYou?.topics, 20, 60)) if (!hasInterest(t)) state.interests = [...interests(), t];
  state.profile = { at: new Date().toISOString(), focus: strings(p.newYou?.focus, 8, 120) };
  save(); rebuildUnseen();
}
function weekNumbers() {
  const days = Array.from({ length: 7 }, (_, k) => dayOf(new Date(Date.now() - k * 864e5)));
  const sum = (k) => days.reduce((a, d) => a + (state.tally?.[d]?.[k] || 0), 0);
  const by = {};
  for (const d of days) for (const [c, ms] of Object.entries(state.log?.[d] || {})) by[catName(c)] = (by[catName(c)] || 0) + Math.round(ms / 60000);
  return { minutesWatchingByCategory: by, minutesDoing: Math.round(sum('doMs') / 60000), doCardsFinished: days.reduce((a, d) => a + (state.did?.[d] || 0), 0), notesActedOn: sum('act'), notesWritten: sum('note'), lessons: sum('lesson') };
}
function exportData() { // what you actually did, for the review chat
  const scores = sourceScores(), d = state.day || {};
  const data = {
    pitstop: 1, exported: new Date().toISOString().slice(0, 10),
    newYou: { mix: Object.fromEntries(Object.entries(state.mix).filter(([, v]) => v > 0)), topics: myTopics().map((t) => t.q), focus: state.profile?.focus || [] },
    oldYou: { mix: instaMix() || {} },
    sliders: { windDownToSwitchOn: state.mood ?? 0.5, oldYouToNewYou: state.blend ?? 1 },
    dailyLimitMinutes: allowanceMin(), minutesUsedToday: Math.round((d.usedMs || 0) / 60000),
    votesBySource: Object.entries(scores).filter(([, v]) => v).map(([id, v]) => ({ source: srcOf(id).name, category: catName(srcOf(id).category), score: v })).sort((x, y) => y.score - x.score),
    saved: state.saved.slice(0, 40).map((it) => ({ title: it.title, source: srcOf(it.sourceId).name })),
    unfollowed: state.unfollowed.map((id) => srcOf(id).name),
    thisMonth: focusList().map((f) => ({ goal: f, workingOn: goalNow(f) })).filter((g) => g.workingOn),
    notes: (state.notes || []).slice(0, 20).map((n) => ({ note: n.text, from: n.item?.title, written: n.at.slice(0, 10), ...(n.done && { doneOn: n.done }), ...(n.dropped && { dropped: true }) })),
    last7Days: weekNumbers(),
  };
  return 'PIT STOP DATA\n' + JSON.stringify(data, null, 1);
}
function newYouBox() {
  const box = h('div', { class: 'topic-box' });
  const area = h('textarea', { placeholder: 'Paste the code from Claude here', 'aria-label': 'Profile code', rows: 4, autocapitalize: 'off', autocomplete: 'off', spellcheck: 'false' });
  const err = h('p', { class: 'note', style: 'color:var(--accent);margin-top:8px', hidden: true });
  const showText = (text) => { area.value = text; area.focus(); area.select(); toast('Select all and copy'); }; // when the clipboard is not allowed
  const paint = () => {
    const f = state.profile?.focus || [];
    box.replaceChildren(...[
      state.profile && h('p', { class: 'limits', style: 'margin-top:10px' }, ...f.flatMap((x, i) => (i ? [h('br'), x] : [x]))),
      state.profile && h('p', { class: 'note', style: 'margin-top:6px' }, `Profile applied ${ago(state.profile.at)}.`),
      h('button', { class: 'link-row', onclick: async () => { try { const t = await interviewPrompt(); if (!(await copyText(t, 'Prompt copied. Paste it into Claude.'))) showText(t); } catch { toast("Couldn't load the prompt"); } } },
        h('span', {}, '1. Copy the interview', h('small', {}, 'Paste it into a new Claude chat and answer the questions')), h('span', { class: 'chev', html: ICON.chev })),
      h('p', { class: 'note', style: 'margin:14px 0 8px' }, '2. Paste the code Claude gives you'),
      area, err,
      h('button', { class: 'pill', style: 'margin-top:10px', onclick: () => {
        try { applyProfile(area.value); area.value = ''; err.hidden = true; toast('Profile applied'); renderSettings(); }
        catch (e) { err.textContent = e.message; err.hidden = false; }
      } }, 'Apply'),
      h('button', { class: 'link-row', style: 'margin-top:14px', onclick: async () => { const t = exportData(); if (!(await copyText(t, 'Copied. Paste it into the same Claude chat.'))) showText(t); } },
        h('span', {}, '3. Review every few weeks', h('small', {}, 'Copies your votes, saves and topics for Claude to update the profile')), h('span', { class: 'chev', html: ICON.chev })),
    ].filter(Boolean));
  };
  paint();
  return box;
}
function goalsBox() {
  const box = h('div', { class: 'topic-box' });
  const add = h('input', { type: 'text', maxlength: 80, placeholder: 'Add a goal, in under ten words', 'aria-label': 'Add a goal', enterkeyhint: 'done' });
  const addGoal = () => {
    const t = add.value.replace(/\s+/g, ' ').trim(); if (!t || focusList().includes(t)) return;
    state.profile = { at: new Date().toISOString(), ...(state.profile || {}), focus: [...focusList(), t].slice(0, 8) }; add.value = ''; save(); paint();
  };
  add.onkeydown = (e) => { if (e.key === 'Enter') addGoal(); };
  const paint = () => {
    const G = state.goals || (state.goals = {}), now = G.now || (G.now = {});
    box.replaceChildren(...[
      ...focusList().map((f) => {
        const inp = h('input', { type: 'text', maxlength: 140, placeholder: 'This month: one project or one question', 'aria-label': `This month, for: ${f}`, enterkeyhint: 'done' });
        inp.value = now[f] || '';
        inp.oninput = () => { now[f] = inp.value; };
        inp.onchange = save;
        return h('div', { class: 'goal' },
          h('div', { class: 'goal-top' }, h('span', {}, f), h('button', { class: 'lessbtn', style: 'margin:0', 'aria-label': `Remove the goal: ${f}`, onclick: () => { state.profile.focus = focusList().filter((x) => x !== f); delete now[f]; save(); paint(); } }, 'Remove')),
          inp);
      }),
      focusList().length < 8 && h('div', { class: 'topic-add', style: 'margin-top:14px' }, add, h('button', { class: 'pill', onclick: addGoal }, 'Add')),
      focusList().length > 0 && h('button', { class: 'pill on', style: 'margin-top:12px', onclick: () => {
        for (const k of Object.keys(now)) { now[k] = tidy(now[k], 140); if (!focusList().includes(k) || !now[k]) delete now[k]; }
        G.at = new Date().toISOString(); delete G.snooze; save(); toast('Saved. The next check-in is in a month.'); paint(); syncSoon(2000);
      } }, 'Save for this month'),
      h('p', { class: 'note', style: 'margin-top:12px' }, !focusList().length ? 'No goals yet. Add one here, or apply a profile under New you.' : G.at ? `Last set ${ago(G.at)}. Pit Stop asks again a month after that.` : 'Not set for this month yet.'),
    ].filter(Boolean));
  };
  paint();
  return box;
}
function notesBox() {
  const box = h('div', {});
  const paint = () => {
    const list = (state.notes || []).slice(0, 40);
    box.replaceChildren(...(list.length ? list.map((n) => h('div', { class: 'saved-row' },
      h('div', { class: 'title', style: 'font-size:16px' }, n.text),
      h('div', { class: 'by' }, [n.item?.title, ago(n.at), n.done ? 'done' : n.dropped ? 'dropped' : (n.step || 0) >= RECALL_DAYS.length ? 'kept' : recallDue(n) ? 'due back now' : `back ${RECALL_DAYS[n.step || 0]}d after writing`].filter(Boolean).join('  ·  ')),
      h('div', { class: 'actions' },
        n.item?.url && h('a', { class: 'pill out', href: n.item.url, target: '_blank', rel: 'noopener noreferrer' }, 'Open', arrow()),
        h('span', { class: 'gap' }),
        h('button', { class: 'pill', onclick: () => { state.notes = state.notes.filter((x) => x.id !== n.id); save(); paint(); syncSoon(); } }, 'Remove'))))
      : [h('p', { class: 'note' }, 'No notes yet.')]));
  };
  paint();
  return box;
}
function reviewBox() {
  const box = h('div', { class: 'review-box' });
  const paint = () => {
    const r = state.reviewData;
    box.replaceChildren(...(r?.id ? reviewParts(r, paint) : [h('p', { class: 'note' }, syncOn()
      ? 'None yet. Once a week your computer reads the private backup, has Claude compare the week with your goals, and puts a short review here: what happened, one change to the mix, one thing to try.'
      : 'Turn on Backup (under Backup and accounts) and a short review arrives here once a week: what happened, one change to the mix, one thing to try.')]));
  };
  paint();
  return box;
}

// ---------- private backup: a copy of what this phone knows, kept in a private repository of yours ----------
const SYNC_KEY = 'pitstop:sync'; // the access token is stored apart from everything else and is never part of the backup
const syncToken = () => (PREVIEW ? '' : localStorage.getItem(SYNC_KEY) || '');
const syncOn = () => !!cfg.sync?.repo && !!syncToken();
let syncBusy = false, syncTimer, syncErr = '', syncFound = null;
async function ghApi(path, opts = {}) {
  const res = await fetch(`https://api.github.com/repos/${cfg.sync.repo}${path}`, { cache: 'no-store', ...opts,
    headers: { Authorization: `Bearer ${syncToken()}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(opts.body && { 'Content-Type': 'application/json' }) } });
  if (res.status === 404 && !opts.method) return null;
  if (!res.ok) throw new Error(res.status === 401 ? 'GitHub refused the token' : res.status === 403 ? 'the token is not allowed to do that' : res.status === 409 || res.status === 422 ? 'conflict' : `GitHub answered ${res.status}`);
  return res.json();
}
const b64 = (str) => { const bytes = new TextEncoder().encode(str); let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(bin); };
const unb64 = (t) => new TextDecoder().decode(Uint8Array.from(atob(String(t).replace(/\s/g, '')), (c) => c.charCodeAt(0)));
async function readFileOf(name) { // { data, sha } or null
  const j = await ghApi('/contents/' + name); if (!j) return null;
  const content = j.content || (await ghApi('/git/blobs/' + j.sha))?.content; // a file over 1 MB comes without its content
  return { data: JSON.parse(unb64(content)), sha: j.sha };
}
async function pullReview() {
  try {
    const r = (await readFileOf('review.json'))?.data;
    if (r && typeof r.id === 'string' && r.id !== state.reviewData?.id) { state.reviewData = r; save(); }
  } catch { /* no review yet, or not readable: nothing to show */ }
}
async function backup() {
  if (!syncOn() || syncBusy || !state.sync?.linked) return false;
  syncBusy = true; paintBackup();
  try {
    const put = (sha) => ghApi('/contents/state.json', { method: 'PUT', body: JSON.stringify({ message: 'Backup', content: b64(JSON.stringify(pack(state))), ...(sha && { sha }) }) });
    let done;
    try { done = await put(state.sync.sha); }
    catch (e) { if (e.message !== 'conflict') throw e; done = await put((await ghApi('/contents/state.json'))?.sha); } // the copy there has moved on: write over the latest
    state.sync = { linked: true, at: new Date().toISOString(), sha: done.content.sha }; syncErr = ''; save();
    await pullReview();
    return true;
  } catch (e) { syncErr = e.message; return false; }
  finally { syncBusy = false; paintBackup(); }
}
function syncSoon(ms = 30000) { if (!syncOn() || !state.sync?.linked) return; state.sync.dirty = true; clearTimeout(syncTimer); syncTimer = setTimeout(backup, ms); }
// a few times a day while the app is in use, and straight away when something worth keeping (a note, a goal) has not gone up yet
const syncDue = () => { if (syncOn() && state.sync?.linked && (state.sync.dirty || Date.now() - Date.parse(state.sync.at || 0) > 6 * 36e5)) { const d = state.sync.dirty; syncSoon(4000); state.sync.dirty = d; } };
async function restore() {
  const b = await readFileOf('state.json'); if (!b) throw new Error('there is no backup yet');
  const got = unpack(b.data), today = state.day;
  // a restore is not a fresh allowance: today's time is the larger of what this phone and the backup have used
  if (today && got.day?.date === today.date) today.usedMs = Math.max(today.usedMs, got.day.usedMs || 0);
  state = { mix: { ...cfg.defaultMix }, unfollowed: [], seen: {}, votes: {}, saved: [], notes: [], mood: 0.5, ...got, day: today, sync: { linked: true, at: new Date().toISOString(), sha: b.sha } };
  save(); location.reload();
}
async function linkBackup(token) { // a token has just been pasted: check it reaches the repository, then see whether a backup is already there
  localStorage.setItem(SYNC_KEY, token.trim());
  try {
    if (!(await ghApi(''))) throw new Error('the token cannot see the backup repository');
    const b = await readFileOf('state.json');
    if (b) syncFound = b.data.backupAt || 'an earlier date'; // let the owner choose: restore it, or write over it
    else { state.sync = { linked: true }; save(); await backup(); }
    syncErr = '';
  } catch (e) { localStorage.removeItem(SYNC_KEY); syncErr = e.message; }
  paintBackup();
}
function paintBackup() {
  const box = $('#backup-box'); if (!box) return;
  const hint = box.closest('details')?.querySelector('summary small');
  if (hint) hint.textContent = syncOn() ? `Backed up ${state.sync?.at ? ago(state.sync.at) : 'never'}` : 'Backup is off';
  const say = (t, accent) => h('p', { class: 'note', style: `margin-top:10px${accent ? ';color:var(--accent)' : ''}` }, t);
  if (!cfg.sync?.repo) return box.replaceChildren(say('Not set up.'));
  if (PREVIEW) return box.replaceChildren(say('Off in the preview copy, so trying things here can never write over your real backup.'));
  if (!syncToken()) {
    const inp = h('input', { type: 'password', placeholder: 'Paste the token here', 'aria-label': 'GitHub access token', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
    return box.replaceChildren(
      h('p', { class: 'note' }, `Keeps a private copy of your votes, notes, goals and settings in your own private GitHub repository (${cfg.sync.repo}), so a new phone or a cleared browser loses nothing, and so the weekly review has something to read. It needs a key that only opens that one repository:`),
      h('ol', { class: 'steps' },
        h('li', {}, 'Open ', h('a', { href: 'https://github.com/settings/personal-access-tokens/new', target: '_blank', rel: 'noopener noreferrer' }, 'GitHub: new fine-grained token', arrow()), ' and sign in.'),
        h('li', {}, 'Name it Pit Stop backup. Expiration: the longest offered.'),
        h('li', {}, `Repository access: Only select repositories, then ${cfg.sync.repo.split('/')[1]}.`),
        h('li', {}, 'Permissions, Repository, Contents: Read and write. Nothing else.'),
        h('li', {}, 'Generate token, copy it, and paste it below.')),
      h('div', { class: 'topic-add' }, inp, h('button', { class: 'pill on', onclick: () => { if (inp.value.trim()) { box.replaceChildren(say('Checking…')); linkBackup(inp.value); } } }, 'Save')),
      syncErr && say(`That did not work: ${syncErr}.`, true));
  }
  if (!state.sync?.linked && !syncFound) { box.replaceChildren(say('Checking…')); return void linkBackup(syncToken()); } // a key is saved but the choice below was never made
  if (syncFound && !state.sync?.linked) {
    return box.replaceChildren(
      h('p', { class: 'limits' }, 'A backup is already there', h('br'), h('span', {}, /^\d{4}-/.test(syncFound) ? `made ${ago(syncFound)}` : '')),
      say('Restore it to this phone, or replace it with what this phone has now.'),
      h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;margin-top:12px' },
        h('button', { class: 'pill on', onclick: async () => { box.replaceChildren(say('Restoring…')); try { await restore(); } catch (e) { syncErr = e.message; paintBackup(); } } }, 'Restore it here'),
        h('button', { class: 'pill', onclick: () => { state.sync = { linked: true }; syncFound = null; save(); backup(); } }, "Replace it with this phone's")));
  }
  box.replaceChildren(
    h('p', { class: 'limits' }, syncBusy ? 'Backing up…' : 'On', h('br'), h('span', {}, state.sync?.at ? `last backed up ${ago(state.sync.at)}` : 'not backed up yet')),
    syncErr && say(`The last backup did not go through: ${syncErr}.`, true),
    say('Backs up by itself a few times a day while you use the app. The key stays on this phone and is not part of the backup.'),
    h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;margin-top:12px' },
      h('button', { class: 'pill on', onclick: () => backup() }, 'Back up now'),
      h('button', { class: 'pill', onclick: async () => { if (!confirm('Replace everything on this phone with the backup?')) return; try { await restore(); } catch (e) { syncErr = e.message; paintBackup(); } } }, 'Restore'),
      h('button', { class: 'pill', onclick: () => { localStorage.removeItem(SYNC_KEY); if (state.sync) delete state.sync.linked; syncFound = null; save(); paintBackup(); } }, 'Turn off')));
}
function backupBox() {
  const box = h('div', { id: 'backup-box' });
  queueMicrotask(paintBackup);
  return box;
}
// ---------- private ratings: once your computer keeps the fit scores in the private repository, the phone reads them from there ----------
// Reading uses the same key as the backup. The preview copy may read too (it never writes). What was read is kept apart from
// the saved state, so it is not copied back into the backup, and it is asked for again only when the file has changed.
const PRIV_KEY = 'pitstop:priv';
const readToken = () => localStorage.getItem(SYNC_KEY) || '';
let priv = {}, privErr = '', privTried = 0;
function loadPriv() { try { priv = JSON.parse(localStorage.getItem(PRIV_KEY)) || {}; } catch { priv = {}; } }
const savePriv = () => { try { localStorage.setItem(PRIV_KEY, JSON.stringify(priv)); } catch { /* no room: it is read again next time */ } };
async function rawFile(name, etag) { // 'same' when it has not changed, null when it is not there, else { data, etag }
  const res = await fetch(`https://api.github.com/repos/${cfg.sync.repo}/contents/${name}`, { cache: 'no-store',
    headers: { Authorization: `Bearer ${readToken()}`, Accept: 'application/vnd.github.raw+json', 'X-GitHub-Api-Version': '2022-11-28', ...(etag && { 'If-None-Match': etag }) } });
  if (res.status === 304) return 'same';
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(res.status === 401 ? 'GitHub refused the key' : res.status === 403 ? 'the key is not allowed to read it' : `GitHub answered ${res.status}`);
  return { data: await res.json(), etag: res.headers.get('ETag') || '' };
}
const lines = (x, n, max) => (Array.isArray(x) ? x : []).filter((t) => typeof t === 'string').map((t) => tidy(t, max)).filter((t) => t.length > 3).slice(0, n);
// Ratings from the private copy go onto items that have none (the published feed stops carrying them once they are private).
function applyPrivate() {
  const P = priv.items; if (!P) return 0;
  let n = 0;
  const put = (it) => {
    const x = P[it.id]; if (!x || it.score != null) return;
    it.score = x.s; n++;
    if (x.w && x.s >= 5) it.why = x.w;
    if (x.p?.length >= 2 && x.s >= 6) it.points = x.p;
  };
  (feed.items || []).forEach(put); (state?.day?.deck || []).forEach(put);
  return n;
}
function gotFeed() { // a feed has just been loaded
  sources = feed.sources || []; cats = feed.categories || [];
  byId = new Map((feed.items || []).map((it) => [it.id, it]));
  return applyPrivate();
}
async function pullPrivate() { // -> how many items gained a rating
  if (!cfg.sync?.repo || !readToken() || Date.now() - privTried < 60000) return 0;
  privTried = Date.now();
  try {
    const got = await rawFile('scores.json', priv.etag);
    if (got && got !== 'same' && got.data?.v === 2 && got.data.items && typeof got.data.items === 'object') {
      const items = {};
      for (const [id, x] of Object.entries(got.data.items)) {
        if (!x || !Number.isInteger(x.s) || x.s < 0 || x.s > 10) continue;
        const w = typeof x.w === 'string' ? tidy(x.w, 120) : '', pts = lines(x.p, 3, 150);
        items[id] = { s: x.s, ...(w.length > 12 && { w }), ...(pts.length && { p: pts }) };
      }
      priv = { ...priv, etag: got.etag, items };
    }
    if (got) { // the phone can read the private copy: say so in the backup, which is what lets your computer take the ratings off the public feed
      const stale = Date.now() - Date.parse(state.priv || 0) > 12 * 36e5;
      priv.at = Date.now(); state.priv = new Date().toISOString(); save();
      if (stale) syncSoon(5000);
    }
    const prof = await rawFile('profile.json', priv.petag);
    if (prof && prof !== 'same' && prof.data && typeof prof.data === 'object') {
      const d = prof.data;
      priv = { ...priv, petag: prof.etag, profile: { madeAt: tidy(d.madeAt, 30), summary: tidy(d.summary, 280), likes: lines(d.likes, 8, 120), avoids: lines(d.avoids, 8, 120), formats: lines(d.formats, 4, 80) } };
    }
    privErr = ''; savePriv();
    return applyPrivate();
  } catch (e) { privErr = e.message; return 0; }
}
const soon = (promise, ms = 2500) => Promise.race([promise, new Promise((r) => setTimeout(r, ms))]); // wait for it, but not for long

// ---------- Settings: tell it in words, and see what it has learned ----------
function rulesBox() {
  const box = h('div', { class: 'topic-box' });
  const input = h('input', { type: 'text', maxlength: 200, placeholder: 'e.g. Less crypto, more hands-on joinery', 'aria-label': 'Tell Pit Stop what you want more or less of', enterkeyhint: 'done' });
  const rules = () => (Array.isArray(state.rules) ? state.rules : (state.rules = []));
  const add = () => {
    const t = tidy(input.value, 200);
    if (t.length < 4 || rules().some((r) => r.text.toLowerCase() === t.toLowerCase())) return;
    state.rules = [{ text: t, at: new Date().toISOString() }, ...rules()].slice(0, 10); input.value = ''; save(); syncSoon(2000); paint();
  };
  input.onkeydown = (e) => { if (e.key === 'Enter') add(); };
  const paint = () => box.replaceChildren(...[
    rules().length < 10 && h('div', { class: 'topic-add' }, input, h('button', { class: 'pill', onclick: add }, 'Add')),
    ...rules().map((r) => h('div', { class: 'goal' }, h('div', { class: 'goal-top', style: 'margin:0;font-weight:400' }, h('span', {}, r.text),
      h('button', { class: 'lessbtn', style: 'margin:0;flex:none', 'aria-label': `Remove: ${r.text}`, onclick: () => { state.rules = rules().filter((x) => x !== r); save(); syncSoon(2000); paint(); } }, 'Remove')))),
    h('p', { class: 'note', style: 'margin-top:12px' }, PREVIEW ? 'In the preview copy these stay on this phone: backup is off here, so the scorer never sees them.'
      : syncOn() ? 'Your computer reads these from the private backup the next time it scores the feed (every three hours while it is on) and rates items by them. They are kept on this phone and in your private backup, nowhere else.'
        : 'Kept on this phone. To reach the scorer on your computer they need Backup turned on, under Backup and accounts.'),
  ].filter(Boolean));
  paint();
  return box;
}
function tasteBox() {
  const box = h('div', {});
  const paint = () => {
    const all = Object.entries(state.taste || {}).sort((a, b) => b[1] - a[1]);
    const up = all.filter(([, w]) => w >= 0.4).slice(0, 16), down = all.filter(([, w]) => w <= -0.4).reverse().slice(0, 16);
    const chip = ([t]) => h('button', { class: 'chip', 'aria-label': `Remove ${t}`, onclick: () => { delete state.taste[t]; save(); paint(); } }, t, h('span', { 'aria-hidden': 'true', style: 'color:var(--dim)' }, '×'));
    box.replaceChildren(...[
      !up.length && !down.length && h('p', { class: 'note' }, 'Nothing yet. Each scored card carries a few tags, shown when you open it. Vote, save, write a note or answer "Done it" and the phone leans toward those tags, or away from them. Watching counts a little; using counts a lot.'),
      up.length > 0 && h('div', { class: 'meta', style: 'margin-top:14px' }, 'More of'),
      up.length > 0 && h('div', { class: 'chips' }, up.map(chip)),
      down.length > 0 && h('div', { class: 'meta', style: 'margin-top:14px' }, 'Less of'),
      down.length > 0 && h('div', { class: 'chips' }, down.map(chip)),
      (up.length > 0 || down.length > 0) && h('p', { class: 'note', style: 'margin-top:12px' }, 'Learned on this phone from what you do with cards. It reorders the cards you have not reached yet, fades a little every day, and about one card in ten ignores it. Tap a tag to remove it.'),
      all.length > 0 && h('button', { class: 'pill', style: 'margin-top:12px', onclick: () => { if (!confirm('Forget everything this phone has learned from your votes, saves and notes?')) return; state.taste = {}; state.sig = []; save(); syncSoon(2000); paint(); } }, 'Forget all of it'),
    ].filter(Boolean));
  };
  paint();
  return box;
}
function profileBox() {
  const p = priv.profile, list = (title, items) => items?.length > 0 && [h('div', { class: 'meta', style: 'margin-top:14px' }, title), h('ul', { class: 'points plain' }, items.map((x) => h('li', {}, x)))];
  if (!p || !(p.likes?.length || p.avoids?.length)) {
    return h('p', { class: 'note' }, readToken()
      ? 'None yet. Every few days your computer reads the private backup and has Claude write a short profile of what you actually use. It needs about eight votes, notes or saves to go on. The scorer then rates new items by it.'
      : 'Turn on Backup (under Backup and accounts) and every few days your computer has Claude write a short profile of what you actually use, kept in your private backup. The scorer then rates new items by it.');
  }
  return h('div', {}, ...[
    p.summary && h('p', { style: 'line-height:1.5' }, p.summary),
    list('Leans toward', p.likes), list('Leans away from', p.avoids), list('Kinds of piece that work', p.formats),
    h('p', { class: 'note', style: 'margin-top:12px' }, `Written ${ago(p.madeAt)} on your computer, from your private backup. Wrong? Say so under Tell Pit Stop: your own words outrank this.`),
  ].flat().filter(Boolean));
}
const privLine = () => (!readToken() ? '' : privErr ? `The private fit scores could not be read: ${privErr}.` : priv.at ? `Fit scores last checked in your private backup ${ago(new Date(priv.at).toISOString())}.` : '');

function freshRow() {
  const r = h('input', { type: 'range', min: 0, max: 100, step: 25, value: Math.round((state.fresh ?? 0.5) * 100), 'aria-label': 'Feed order: most relevant to most recent' });
  const label = h('span');
  const paint = () => { r.style.setProperty('--v', r.value + '%'); label.textContent = ['Most relevant', 'Mostly relevant', 'Balanced', 'Mostly recent', 'Most recent'][r.value / 25]; };
  r.oninput = () => { state.fresh = r.value / 100; paint(); save(); };
  paint();
  return h('div', { class: 'mix-row' }, h('div', { class: 'top' }, h('span', {}, 'Relevant ↔ Recent'), label), r);
}
function topicBox() {
  const box = h('div', { class: 'topic-box' });
  const input = h('input', { type: 'text', placeholder: 'Add a topic, e.g. permaculture', 'aria-label': 'Add a topic', enterkeyhint: 'done', autocapitalize: 'off' });
  const add = () => { const q = input.value.replace(/\s+/g, ' ').trim(); if (!q) return; if (!hasInterest(q)) toggleInterest(q); input.value = ''; paint(); };
  input.onkeydown = (e) => { if (e.key === 'Enter') add(); };
  const count = (q) => { const w = q.toLowerCase().split(/\s+/); return feed.items.filter((it) => { const hay = `${it.title} ${it.excerpt || ''}`.toLowerCase(); return w.every((x) => hay.includes(x)); }).length; };
  const remove = async (t) => {
    if (hasInterest(t.q)) toggleInterest(t.q);
    if (t.src) {
      let gone = false;
      try { gone = (await fetch('api/topics?id=' + encodeURIComponent(t.src.id), { method: 'DELETE' })).ok; if (gone) await reloadFeed(); } catch { /* published site: no server */ }
      if (!gone && follows(t.src.id)) toggleFollow(t.src.id);
    }
    paint();
  };
  const paint = () => {
    const list = myTopics();
    box.replaceChildren(...[
      h('div', { class: 'topic-add' }, input, h('button', { class: 'pill', onclick: add }, 'Add')),
      ...list.map((t) => h('div', { class: 'source-row' }, h('span', { class: 'name' }, t.name),
        h('span', { class: 'kind' }, `${count(t.q) + (t.src ? feed.items.filter((i) => i.sourceId === t.src.id).length : 0)} in feed`),
        h('button', { class: 'pill', 'aria-label': `Remove ${t.name}`, onclick: () => remove(t) }, 'Remove'))),
      !list.length && h('p', { class: 'note', style: 'margin-top:10px' }, 'Nothing yet.'),
    ].filter(Boolean));
  };
  paint();
  return box;
}
function renderSettings(open) { // open: the group to show unfolded ('you', 'learn', 'progress', 'feed', 'sources', 'accounts', 'limits')
  stopFeedMedia();
  const el = $('#settings');
  const snapshot = () => JSON.stringify([state.mix, [...state.unfollowed].sort(), state.fresh ?? 0.5]);
  const before = snapshot();
  const scores = sourceScores();
  const totalEl = h('span');
  const paintTotal = () => {
    const t = cats.reduce((a, c) => a + (state.mix[c.id] || 0), 0);
    totalEl.textContent = t === 100 ? '100%' : t === 0 ? '0% (nothing selected)' : `${t}%, scaled to 100`;
  };
  const mixRows = cats.map((c) => {
    const val = h('span', {}, (state.mix[c.id] || 0) + '%');
    const r = h('input', { type: 'range', min: 0, max: 100, step: 5, value: state.mix[c.id] || 0, 'aria-label': c.name });
    r.style.setProperty('--v', r.value + '%');
    r.oninput = () => { state.mix[c.id] = +r.value; val.textContent = r.value + '%'; r.style.setProperty('--v', r.value + '%'); paintTotal(); save(); };
    return h('div', { class: 'mix-row' }, h('div', { class: 'top' }, h('span', {}, c.name), val), r);
  });
  paintTotal();
  const groups = cats.flatMap((c) => {
    const list = sources.filter((s) => s.category === c.id);
    return list.length ? [h('div', { class: 'group' }, c.name), ...list.map((s) => h('div', { class: 'source-row' },
      h('span', { class: 'name' }, s.name),
      scores[s.id] ? h('span', { class: 'score' + (scores[s.id] > 0 ? ' plus' : '') }, (scores[s.id] > 0 ? '+' : '−') + Math.abs(scores[s.id])) : h('span', { class: 'kind' }, s.type),
      followPill(s.id)))] : [];
  });
  const weak = weakSources(feed.items, sources.filter((x) => follows(x.id)), state.lean || {}, scores);
  const wanted = (state.reviewData?.suggest || []).filter((x) => x && /^UC[\w-]{22}$/.test(x.channelId || '') && !sources.some((q) => q.name.toLowerCase() === String(x.name).toLowerCase())).slice(0, 6);
  const asked = (id) => (state.want || []).some((w) => w.channelId === id);
  const openId = typeof open === 'string' ? open : (!el.hidden && el.querySelector('details.grp[open]')?.dataset.g) || '';
  const group = (id, title, hint, ...kids) => h('details', { class: 'grp', name: 'grp', 'data-g': id, open: openId === id },
    h('summary', {}, h('span', {}, title, h('small', {}, hint)), h('span', { class: 'chev', html: ICON.chev })), ...kids.flat().filter(Boolean));
  const nNotes = (state.notes || []).filter((n) => !n.dropped).length;
  el.replaceChildren(...[
    h('header', {}, h('h1', {}, PREVIEW ? 'Settings · preview' : 'Settings'), h('button', { class: 'done', onclick: () => { el.hidden = true; if (snapshot() !== before) rebuildUnseen(); } }, 'Done')),
    group('you', 'You', focusList().length ? `${focusList().length} goals${state.goals?.at ? ' · set ' + ago(state.goals.at) : ' · this month not set'}` : 'Where you are going',
      h('h3', {}, 'This month'),
      h('p', { class: 'note' }, 'Under each goal, the one project or question you are on this month. "Do" cards ask for ten minutes on it, and with backup on the scorer rates new items against it.'),
      goalsBox(),
      h('h3', {}, 'New you'),
      h('p', { class: 'note' }, 'An interview with Claude about where you are going sets your mix and topics. Nothing you paste leaves this device.'),
      newYouBox(),
      taste && h('h3', {}, 'Old you'),
      taste && h('button', { class: 'link-row', onclick: () => { el.hidden = true; renderStory(); } },
        h('span', {}, 'Your Instagram, distilled', h('small', {}, `${num(taste.likes)} likes and ${num(taste.saves)} saves, imported ${ago(taste.generatedAt)}`)), h('span', { class: 'chev', html: ICON.chev }))),
    group('learn', 'What it has learned', `${(state.rules || []).length ? `${state.rules.length} in your words · ` : ''}${Object.keys(state.taste || {}).length} tags`,
      h('h3', {}, 'Tell Pit Stop'),
      h('p', { class: 'note' }, 'Say what you want more or less of, in plain words. One thing per line, up to ten.'),
      rulesBox(),
      h('h3', {}, 'From what you do'),
      tasteBox(),
      h('h3', {}, 'From what you use'),
      profileBox(),
      privLine() && h('p', { class: 'note', style: 'margin-top:14px' }, privLine())),
    group('progress', 'Progress', `${nNotes} ${nNotes === 1 ? 'note' : 'notes'}${state.reviewData?.id ? ' · review of ' + tidy(state.reviewData.id, 12) : ''}`,
      h('h3', {}, 'Your week'),
      weekBox(),
      h('h3', {}, 'Weekly review'),
      reviewBox(),
      h('h3', {}, 'Your notes'),
      h('p', { class: 'note' }, 'Tap the pencil on any card and write one line on what you will use. Each note comes back as a card a day, a week and a month later.'),
      notesBox()),
    group('feed', 'Feed', `${['Most relevant', 'Mostly relevant', 'Balanced', 'Mostly recent', 'Most recent'][Math.round((state.fresh ?? 0.5) * 4)]} · ${myTopics().length} topics`,
      h('h3', {}, 'Feed order'),
      h('p', { class: 'note' }, 'Most relevant puts your topics and upvoted sources first, even if a card is weeks old. Most recent puts new cards first, even if they are a looser fit.'),
      freshRow(),
      h('h3', {}, 'Daily mix'), h('p', { class: 'note' }, "Changes reshape the cards you haven't reached yet today."),
      ...mixRows, h('div', { class: 'total' }, h('span', {}, 'Total'), totalEl),
      h('h3', {}, 'Your topics'),
      h('p', { class: 'note' }, 'Subjects you want more of. Cards that mention one come up first.'),
      topicBox(),
      h('h3', {}, 'Courses'),
      h('p', { class: 'note' }, 'A YouTube playlist taken in order: one lesson a day, near the top of your cards, until it is finished.'),
      courseBox(),
      blocked().length > 0 && h('h3', {}, 'Hidden channels'),
      blocked().length > 0 && hiddenBox()),
    group('sources', 'Sources', `${sources.filter((x) => follows(x.id)).length} followed${weak.length ? ` · ${weak.length} worth dropping` : ''}`,
      weak.length > 0 && h('h3', {}, 'Worth dropping'),
      weak.length > 0 && h('p', { class: 'note' }, 'Followed sources that are not earning their place: a low fit against your goals, or you keep flicking past them.'),
      ...weak.slice(0, 12).map((w) => h('div', { class: 'source-row two' }, h('span', { class: 'name' }, w.name, h('small', {}, `${catName(w.category)} · ${w.why}`)),
        h('button', { class: 'pill', onclick: () => { toggleFollow(w.id); rebuildUnseen(); renderSettings('sources'); } }, 'Unfollow'))),
      wanted.length > 0 && h('h3', {}, 'Worth adding'),
      wanted.length > 0 && h('p', { class: 'note' }, 'Channels your topics keep finding that score well against your goals. Add one and your computer puts it in the source list at its next run.'),
      ...wanted.map((w) => h('div', { class: 'source-row two' }, h('span', { class: 'name' }, tidy(w.name, 60), h('small', {}, `${catName(w.category)} · average fit ${Number(w.avg).toFixed(1)} over ${w.n} videos`)),
        asked(w.channelId) ? h('span', { class: 'kind' }, 'asked for') : h('button', { class: 'pill follow', onclick: () => {
          state.want = [...(state.want || []), { channelId: w.channelId, name: tidy(w.name, 60), category: w.category }].slice(-20); save(); syncSoon(2000); renderSettings('sources');
        } }, 'Add'))),
      h('h3', {}, 'All sources'),
      h('p', { class: 'note' }, "Your votes decide how often each source appears within its category. The number is upvotes minus downvotes. Following or unfollowing reshapes the cards you haven't reached yet today."),
      ...groups,
      Object.keys(state.votes).length > 0 && h('button', { class: 'pill', style: 'margin-top:20px', onclick: () => { state.votes = {}; save(); renderSettings('sources'); } }, 'Reset votes')),
    group('accounts', 'Backup and accounts', syncOn() ? `Backed up ${state.sync?.at ? ago(state.sync.at) : 'never'}` : 'Backup is off',
      h('h3', {}, 'Backup'),
      backupBox(),
      h('h3', {}, 'YouTube'),
      ytBox()),
    group('limits', 'Limits', `${span(allowanceMin())} a day`,
      limitBox(),
      cfg.testMode && h('p', { class: 'note', style: 'margin-top:10px;color:var(--accent)' }, 'Test mode is on: you can reset the timer. Turn it off in config.json.'),
      cfg.testMode && h('button', { class: 'pill', style: 'margin-top:12px', onclick: () => { el.hidden = true; resetTimer(); } }, 'Reset timer'),
      h('p', { class: 'note', style: 'margin-top:14px' }, "Once today's time is used up the feed closes until midnight, and the limit can't be raised from the closed screen.")),
    h('p', { class: 'note', style: 'margin-top:28px' }, feed.generatedAt ? `Feed updated ${ago(feed.generatedAt)}.` : '')].filter(Boolean));
  el.hidden = false; el.scrollTop = 0;
  if (openId) el.querySelector('details.grp[open]')?.scrollIntoView();
}

// ---------- search (its own small time budget inside the daily allowance) ----------
const searchLeftMs = () => (cfg.searchMinutes ?? 10) * 60000 - (state.day.searchMs || 0);
function searchItems(q) {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const hits = [];
  for (const it of feed.items) {
    if (isBlocked(it)) continue;
    const s = srcOf(it.sourceId);
    const title = it.title.toLowerCase();
    const hay = `${title} ${(it.excerpt || '').toLowerCase()} ${s.name.toLowerCase()} ${(it.via || '').toLowerCase()} ${catName(s.category).toLowerCase()}`;
    if (!words.every((w) => hay.includes(w))) continue;
    hits.push({ it, score: words.filter((w) => title.includes(w)).length * 3 + (s.type === 'topic' && s.query?.toLowerCase() === q.toLowerCase() ? 2 : 0) });
  }
  return hits.sort((a, b) => b.score - a.score || (b.it.published || '').localeCompare(a.it.published || '')).slice(0, 40).map((x) => x.it);
}
let searchWatcher, canPin = null;
function closeSearch() { searchWatcher?.disconnect(); $('#search').hidden = true; $('#search').replaceChildren(); }
async function reloadFeed() {
  feed = await getJSON('feed.json').catch(() => feed);
  gotFeed();
  for (const c of cats) if (!(c.id in state.mix)) state.mix[c.id] = cfg.defaultMix[c.id] ?? 0;
  save();
}
function renderSearch(initial = '') {
  if (searchLeftMs() <= 0) return toast('Search is used up for today');
  const el = $('#search');
  const input = h('input', { type: 'search', placeholder: 'Search your feed', enterkeyhint: 'search', autocomplete: 'off', value: initial, 'aria-label': 'Search' });
  const meta = h('div', { class: 'search-meta' });
  const results = h('div', { class: 'results' });
  const topics = () => sources.filter((s) => s.type === 'topic');
  const empty = (big, sub) => results.replaceChildren(h('div', { class: 'empty' }, h('div', { class: 'big' }, big), sub && h('p', { class: 'sub' }, sub)));

  async function pin(q, btn) {
    btn.disabled = true; btn.textContent = 'Adding…';
    try {
      const r = await fetch('api/topics', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: q }) });
      const body = await r.json();
      if (!r.ok) throw new Error(body.error || 'Could not add it');
      await reloadFeed(); toast('Added. New stories on it arrive with each fetch.'); run();
    } catch (e) { toast(e.message.includes('JSON') ? 'Added on this device only' : e.message); run(); }
  }
  async function unpin(id) {
    try {
      const r = await fetch('api/topics?id=' + encodeURIComponent(id), { method: 'DELETE' });
      if (!r.ok) throw new Error((await r.json()).error || 'Could not remove it');
      await reloadFeed(); toast('Removed'); run();
    } catch (e) { toast(e.message.includes('JSON') ? 'Removed on this device' : e.message); run(); }
  }
  function run() {
    const q = input.value.replace(/\s+/g, ' ').trim();
    searchWatcher?.disconnect();
    const left = h('span', { class: 'left' }, `${Math.max(1, Math.ceil(searchLeftMs() / 60000))} min of search left today`);
    el._left = left;
    if (!q) {
      meta.replaceChildren(left, h('span', { class: 'grow' }), ...myTopics().map((t) => h('button', { class: 'chip', onclick: () => { input.value = t.q; run(); } }, t.name)));
      return empty('Search', myTopics().length ? 'Type a subject, or tap one of your topics above.' : 'Type a subject. Add it to keep it coming up.');
    }
    const found = searchItems(q);
    const pinned = topics().find((t) => t.query.toLowerCase() === q.toLowerCase());
    // One button: Add or Remove. Adding saves the phrase on this device, and on the laptop also starts pulling news on it.
    const added = hasInterest(q) || (pinned && follows(pinned.id));
    const addTopic = async (btn) => {
      if (!hasInterest(q)) toggleInterest(q);
      if (pinned) { if (!follows(pinned.id)) toggleFollow(pinned.id); toast('Added'); run(); }
      else if (canPin) await pin(q, btn);
      else { toast('Added. Matching cards now come up first.'); run(); }
    };
    const removeTopic = async () => {
      if (hasInterest(q)) toggleInterest(q);
      if (pinned && canPin) await unpin(pinned.id);
      else { if (pinned && follows(pinned.id)) toggleFollow(pinned.id); toast('Removed'); run(); }
    };
    const topicBtn = h('button', { class: 'chip' + (added ? '' : ' go'), onclick: (e) => (added ? removeTopic() : addTopic(e.currentTarget)) }, added ? 'Remove' : 'Add');
    meta.replaceChildren(h('span', {}, `${found.length}${found.length === 40 ? '+' : ''} result${found.length === 1 ? '' : 's'}`), h('span', {}, '·'), left, h('span', { class: 'grow' }), topicBtn);
    if (!found.length) return empty('Nothing on that yet.', added ? 'This is one of your topics. Stories appear as your sources cover it.' : canPin === false ? 'Your sources have not covered it recently. Add it and it comes up first when they do.' : 'Add it to start pulling news on it from across the web.');
    const els = found.map((it, i) => card(it, i, found.length));
    results.replaceChildren(...els); results.scrollTop = 0;
    searchWatcher = new IntersectionObserver((entries) => {
      for (const e of entries) { if (e.isIntersecting && e.intersectionRatio >= 0.6) nowCurrent(e.target); else if (e.intersectionRatio < 0.3) leftView(e.target); }
    }, { root: results, threshold: [0, 0.3, 0.6] });
    els.forEach((c) => searchWatcher.observe(c));
  }
  input.onkeydown = (e) => { if (e.key === 'Enter') { input.blur(); run(); } };
  input.onsearch = run;
  el.replaceChildren(h('div', { class: 'search-head' }, input, h('button', { class: 'done', onclick: closeSearch }, 'Done')), meta, results);
  el.hidden = false;
  stopFeedMedia();
  run();
  if (!initial) input.focus();
  if (canPin === null) fetch('api/topics').then((r) => r.json()).then((b) => { canPin = !!b.ok; }).catch(() => { canPin = false; }).finally(() => { if (!el.hidden && input.value) run(); });
}

// ---------- saved ----------
function renderSaved() {
  stopFeedMedia();
  const el = $('#settings');
  const row = (it) => h('div', { class: 'saved-row' },
    h('a', { class: 'title', href: it.url, target: '_blank', rel: 'noopener noreferrer' }, it.title),
    h('div', { class: 'by' }, `${srcOf(it.sourceId).name}  ·  saved ${ago(it.savedAt)}`),
    h('div', { class: 'actions' },
      h('a', { class: 'pill out', href: outHref(it), target: '_blank', rel: 'noopener noreferrer' }, outLabel(it), arrow()),
      iconBtn('share', 'Share link', ICON.share, () => share(it)),
      h('span', { class: 'gap' }),
      h('button', { class: 'pill', onclick: () => { state.saved = state.saved.filter((x) => x.id !== it.id); save(); paintSavedBtn(); renderSaved(); renderFeed(); } }, 'Remove')));
  el.replaceChildren(
    h('header', {}, h('h1', {}, 'Saved'), h('button', { class: 'done', onclick: () => { el.hidden = true; } }, 'Done')),
    state.saved.length ? h('p', { class: 'note' }, `${state.saved.length} to review. Links open at the source.`) : h('p', { class: 'note', style: 'margin-top:24px' }, 'Nothing saved yet. Tap the bookmark on any card.'),
    ...state.saved.map(row));
  el.scrollTop = 0; el.hidden = false;
}

// ---------- Instagram story (from scripts/import-instagram.mjs) ----------
const num = (n) => n.toLocaleString('en-GB');
const monthYear = (iso) => new Date(iso).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' });
function barRows(rows) {
  const max = Math.max(...rows.map((r) => r.value), 1);
  return h('div', { class: 'bars' }, rows.map((r, i) => h('div', { class: 'bar-row' + (r.dim ? ' dim' : i === 0 ? ' lead' : '') },
    h('div', { class: 'top' }, h('span', {}, r.label), h('span', {}, r.value + '%')),
    h('div', { class: 'track' }, h('i', { style: `width:${(r.value / max) * 100}%` })))));
}
function renderStory() {
  stopFeedMedia();
  const el = $('#story');
  const t = taste;
  const close = () => { el.hidden = true; el.replaceChildren(); };
  const sorted = [...t.categories].sort((a, b) => b.liked - a.liked);
  const inCats = t.categories.reduce((a, c) => a + c.liked, 0);
  const topOf = (mix) => t.categories.find((c) => c.id === Object.entries(mix).sort((a, b) => b[1] - a[1])[0][0])?.name;
  const colMax = (mix) => Math.max(...Object.values(mix));
  const cell = (v, max) => h('td', { class: v === max && v > 0 ? 'hi' : '' }, v + '%');
  const pages = [
    h('div', {},
      h('div', { class: 'meta' }, 'Your Instagram, distilled'),
      h('div', { class: 'huge' }, num(t.likes)),
      h('p', { class: 'sub left' }, `likes between ${monthYear(t.from)} and ${monthYear(t.to)}.`),
      h('ul', { class: 'facts' },
        h('li', {}, h('b', {}, num(t.latestYear.perDay)), ` likes a day in ${t.latestYear.year}`),
        h('li', {}, h('b', {}, num(t.saves)), ' posts saved'),
        h('li', {}, h('b', {}, num(t.following)), ' accounts followed'),
        h('li', {}, h('b', {}, t.reelsPct + '%'), ' of your likes were Reels'))),
    h('div', {},
      h('div', { class: 'meta' }, 'Where your likes went'),
      barRows([...sorted.map((c) => ({ label: c.name, value: c.liked })), { label: 'Everything else', value: Math.round((100 - inCats) * 10) / 10, dim: true }])),
    h('div', {},
      h('div', { class: 'meta' }, 'Liked versus saved'),
      h('h2', { class: 'line' }, `You like ${topOf(t.mixFromLikes)}. You save ${topOf(t.mixFromSaves)}.`),
      h('table', { class: 'compare' },
        h('tr', {}, h('th', {}), h('th', {}, 'Liked'), h('th', {}, 'Saved')),
        t.categories.map((c) => h('tr', {}, h('td', {}, c.name),
          cell(t.mixFromLikes[c.id], colMax(t.mixFromLikes)), cell(t.mixFromSaves[c.id], colMax(t.mixFromSaves))))),
      h('p', { class: 'note' }, 'Shares across these eight Instagram topics only.')),
    h('div', {},
      h('div', { class: 'meta' }, 'Accounts you liked most'),
      h('ol', { class: 'rank' }, t.topAccounts.map((a, i) => h('li', {}, h('span', { class: 'n' }, i + 1), h('span', { class: 'who' }, '@' + a.username), h('span', { class: 'c' }, num(a.likes)))))),
    h('div', {},
      h('div', { class: 'meta' }, 'Everything else'),
      h('h2', { class: 'line' }, 'Interests outside those eight topics.'),
      barRows(t.outside.filter((o) => o.liked >= 1).map((o) => ({ label: o.name, value: o.liked })))),
  ];
  el.replaceChildren(
    h('button', { class: 'done', onclick: close }, 'Done'),
    h('div', { class: 'pages' }, pages.map((pg, i) => h('section', { class: 'card card--story' }, pg, h('div', { class: 'count' }, `${i + 1} / ${pages.length}`)))));
  el.hidden = false;
  state.tasteSeen = t.generatedAt; save();
}

// ---------- boot ----------
const getJSON = (u) => fetch(u, { cache: 'no-store' }).then((r) => (r.ok ? r.json() : Promise.reject(new Error(u))));
// A visit starts when you come back after half an hour or more away. What was published since you left leads the deck.
function newVisit() {
  const nowIso = new Date().toISOString(), left = state.visit?.left || state.visit?.cur;
  if (!state.visit) { state.visit = { prev: '', cur: nowIso }; return false; }
  if (Date.now() - Date.parse(left) <= 30 * 60000) return false;
  state.visit = { prev: left, cur: nowIso };
  return true;
}
async function boot() {
  const get = getJSON;
  cfg = await get('config.json');
  feed = await get('feed.json').catch(() => ({ items: [], sources: [], categories: [] }));
  sources = feed.sources || []; cats = feed.categories || [];
  taste = await get('taste.json').catch(() => null);
  if (taste) { taste.mixFromLikes = remapMix(taste.mixFromLikes); taste.mixFromSaves = remapMix(taste.mixFromSaves); }
  load();
  loadPriv(); gotFeed(); // ratings read from the private backup last time go straight onto the items
  if (state.oldMix) state.oldMix = remapMix(state.oldMix);
  const cameBack = newVisit();
  for (const c of cats) if (!(c.id in state.mix)) state.mix[c.id] = cfg.defaultMix[c.id] ?? 0; // categories added since the mix was saved
  if (state.timerReset !== cfg.timerReset) { if (state.day) state.day.usedMs = 0; state.timerReset = cfg.timerReset; } // one-off reset from config.json
  if (cfg.timerLeft && state.timerLeft !== cfg.timerLeft.id) { // one-off top-up from config.json: at least this many minutes left today
    if (state.day?.date === dayOf()) state.day.floor = Math.max(state.day.floor || 0, state.day.usedMs + cfg.timerLeft.minutes * 60000);
    state.timerLeft = cfg.timerLeft.id;
  }
  startDay();
  const hadPrivate = !!priv.items, fresh = pullPrivate(); // newer private ratings, if the backup key is on this phone
  if (state.mixReset) { delete state.mixReset; save(); rebuildUnseen(); }
  else if (cameBack) soon(fresh).then(() => rebuildUnseen()); // lead with what is new since last time
  else fresh.then((n) => { if (n && !hadPrivate) rebuildUnseen(); }); // the first private read: deal the rest of today with the ratings in
  if (taste && !locked && state.tasteSeen !== taste.generatedAt) renderStory(); // shown once per import
  setInterval(tick, 1000);
  if (ytOn()) { loadGis().catch(() => {}); ytKeep(); }
  syncDue(); if (syncOn()) pullReview();
  if (PREVIEW) setTimeout(() => toast('Preview copy: your real app is untouched'), 600);
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {}); // lets Chrome install it as a full app
  addEventListener('pagehide', () => { if (state.visit) state.visit.left = new Date().toISOString(); save(); });
  document.addEventListener('visibilitychange', () => {
    last = Date.now();
    if (document.visibilityState !== 'visible' && state.visit) state.visit.left = new Date().toISOString();
    save();
    if (document.visibilityState !== 'visible' && state.sync?.dirty) { clearTimeout(syncTimer); backup(); } // leaving with something not yet backed up: try now
    if (document.visibilityState === 'visible') {
      checkBuild(); ytKeep(); syncDue();
      if (!locked && newVisit()) reloadFeed().then(() => soon(pullPrivate())).then(() => { if ($('#settings').hidden && $('#search').hidden) rebuildUnseen(); });
      else pullPrivate();
    }
  });
  if (sessionStorage.getItem('pitstop:reloaded') === BUILD && !sessionStorage.getItem('pitstop:told')) { sessionStorage.setItem('pitstop:told', BUILD); toast('Pit Stop updated'); }
  checkBuild();
  const mood = $('#mood input');
  const paintMood = () => { $('#mood').classList.toggle('low', state.mood < 0.4); $('#mood').classList.toggle('high', state.mood > 0.6); };
  mood.value = Math.round(state.mood * 100); paintMood();
  mood.oninput = () => { state.mood = mood.value / 100; paintMood(); };
  mood.onchange = () => { // on release: keep the card you're on, rebuild everything after it
    save(); rebuildUnseen();
    toast(state.mood > 0.6 ? 'More to think about coming up' : state.mood < 0.4 ? 'Easier watching coming up' : 'Back to your normal mix');
  };
  const blend = $('#blend input');
  const paintBlend = () => { const b = state.blend ?? 1; $('#blend').classList.toggle('low', b < 0.4); $('#blend').classList.toggle('high', b > 0.6); };
  $('#blend').hidden = locked || !instaMix();
  blend.value = Math.round((state.blend ?? 1) * 100); paintBlend();
  blend.oninput = () => { state.blend = blend.value / 100; paintBlend(); };
  blend.onchange = () => {
    save(); rebuildUnseen();
    toast(state.blend > 0.6 ? 'Mostly the new you coming up' : state.blend < 0.4 ? 'Mostly the old you coming up' : 'Half old you, half new you coming up');
  };
  const leave = (fn) => () => { closeMenu(true); fn(); }; // a choice in the menu shuts it and goes
  $('#search-btn').onclick = leave(() => renderSearch());
  $('#gear').onclick = leave(() => renderSettings());
  $('#saved-btn').onclick = leave(renderSaved);
  $('#refresh-btn').onclick = leave(refreshDeck);
  $('#clips').onclick = hideNag; // tap him and he goes
  $('#ask').onclick = () => { $('#ask').classList.remove('show'); if ($('#ask')._it) openNote($('#ask')._it); };
  $('#menu-btn').hidden = locked;
  $('#menu-btn').onclick = () => ($('#menu').hidden ? openMenu() : closeMenu());
  { // the sheet shuts on a tap outside it, or a swipe down on it (not on a slider)
    const m = $('#menu'), inner = m.querySelector('.menu-in');
    let y0 = null;
    m.onclick = (e) => { if (e.target === m) closeMenu(); };
    inner.addEventListener('touchstart', (e) => { y0 = e.target.closest('input') ? null : e.touches[0].clientY; }, { passive: true });
    inner.addEventListener('touchmove', (e) => { if (y0 !== null && e.touches[0].clientY - y0 > 60) { y0 = null; closeMenu(); } }, { passive: true });
  }
  { // pull down on the first card to refresh
    const feedEl = $('#feed'), pull = $('#pull');
    let y0 = null, dy = 0;
    feedEl.addEventListener('touchstart', (e) => { y0 = feedEl.scrollTop <= 0 && e.touches.length === 1 ? e.touches[0].clientY : null; dy = 0; }, { passive: true });
    feedEl.addEventListener('touchmove', (e) => {
      if (y0 === null) return;
      dy = e.touches[0].clientY - y0;
      if (dy <= 0 || feedEl.scrollTop > 0) { pull.classList.remove('show'); return; }
      pull.classList.add('show'); pull.classList.toggle('ready', dy > 110);
      pull.textContent = dy > 110 ? 'Release for new cards' : 'Pull for new cards';
      pull.style.transform = `translate(-50%, ${Math.min(60, dy / 3)}px)`;
    }, { passive: true });
    const end = () => { if (y0 !== null && dy > 110 && feedEl.scrollTop <= 0) refreshDeck(); y0 = null; pull.classList.remove('show', 'ready'); pull.style.transform = ''; };
    feedEl.addEventListener('touchend', end); feedEl.addEventListener('touchcancel', end);
  }
  const feedEl = $('#feed');
  addEventListener('keydown', (e) => { // laptop convenience
    if (locked || !$('#settings').hidden || !$('#story').hidden || !$('#search').hidden || !['ArrowDown', 'ArrowUp', ' '].includes(e.key) || e.target.matches('input')) return;
    e.preventDefault();
    feedEl.scrollBy({ top: (e.key === 'ArrowUp' ? -1 : 1) * feedEl.clientHeight, behavior: 'smooth' });
  });
}
boot();
