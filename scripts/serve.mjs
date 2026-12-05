#!/usr/bin/env node
// Local server: static files from public/, plus a tiny API for pinning search topics.
//   node scripts/serve.mjs [--lan] [--port=4174]
// The API edits sources.json and runs the fetcher, so it is switched off with --lan.
import { createServer } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { main as fetchFeeds } from './fetch.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'public');
const SOURCES = path.join(ROOT, 'sources.json');
const PORT = +(process.argv.find((a) => a.startsWith('--port='))?.slice(7) || process.env.PORT || 4173);
const LAN = process.argv.includes('--lan');
const HOST = LAN ? '0.0.0.0' : '127.0.0.1';
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };

const json = (res, code, body) => res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(body));
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
// Topics live in topics.local.json (git-ignored), not in the public source list. After changing them here, send the file to
// GitHub so the published feed follows:  gh secret set PITSTOP_TOPICS --repo <owner>/<repo> < topics.local.json
const TOPICS = path.join(ROOT, 'topics.local.json');
const readTopics = async () => { try { const j = JSON.parse(await readFile(TOPICS, 'utf8')); return Array.isArray(j) ? j : []; } catch { return []; } };
const saveTopics = (list) => writeFile(TOPICS, '[\n' + list.map((x) => '  ' + JSON.stringify(x)).join(',\n') + '\n]\n');
let busy = Promise.resolve(); // one change at a time
async function api(req, res, url) {
  if (LAN) return json(res, 403, { error: 'The topics API is off when the server is shared on the network.' });
  if (req.method === 'GET') return json(res, 200, { ok: true });
  const origin = req.headers.origin;
  if (origin && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return json(res, 403, { error: 'Wrong origin.' });
  const run = async () => {
    const topics = await readTopics();
    if (req.method === 'POST') {
      let body = ''; for await (const chunk of req) { body += chunk; if (body.length > 2000) throw new Error('Too long.'); }
      const query = String(JSON.parse(body || '{}').query || '').replace(/\s+/g, ' ').trim().slice(0, 80);
      if (query.length < 2) return json(res, 400, { error: 'Type a topic first.' });
      const id = 'topic-' + slug(query);
      if (!topics.some((s) => s.id === id)) await saveTopics([...topics, { id, name: query, category: 'topics', type: 'topic', query }]);
      await fetchFeeds(id);
      return json(res, 200, { ok: true, id });
    }
    if (req.method === 'DELETE') {
      const id = url.searchParams.get('id') || '';
      if (!topics.some((s) => s.id === id)) return json(res, 404, { error: 'No such topic.' });
      await saveTopics(topics.filter((s) => s.id !== id));
      await fetchFeeds('__none__'); // rewrite feed.json without it; nothing is fetched
      return json(res, 200, { ok: true });
    }
    return json(res, 405, { error: 'Not allowed.' });
  };
  busy = busy.then(run).catch((e) => json(res, 500, { error: e.message }));
  return busy;
}

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/api/topics') return api(req, res, url);
  const rel = decodeURIComponent(url.pathname);
  const file = path.join(PUBLIC, rel.endsWith('/') ? rel + 'index.html' : rel);
  if (!file.startsWith(PUBLIC)) { res.writeHead(403).end(); return; }
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' }).end(body);
  } catch { res.writeHead(404).end('Not found'); }
}).listen(PORT, HOST, () => console.log(`Pit Stop running at http://localhost:${PORT}`));
