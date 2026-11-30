// One-off backfill of finished Major fixtures: winners (/v4/scores, 1 request each)
// and closing odds (/v4/historical-odds, free). Writes seed/seed.sql for `wrangler d1 execute`.
// Usage: node scripts/backfill.mjs            (reads ODDSPAPI_KEY from .dev.vars)
import fs from 'node:fs';
import { API_BASE, parseScores, scoreIsFinal, closingFromHistorical, fixtureRow } from '../src/oddspapi.js';

const TOURNAMENT_ID = 400014;
const root = new URL('..', import.meta.url);
const vars = Object.fromEntries(
  fs.readFileSync(new URL('.dev.vars', root), 'utf8').split(/\r?\n/).filter((l) => l.includes('='))
    .map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]),
);
const KEY = vars.ODDSPAPI_KEY;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function get(path, params) {
  const u = new URL(API_BASE + path);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, String(v));
  u.searchParams.set('apiKey', KEY);
  const res = await fetch(u);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* keep null */ }
  return { status: res.status, json };
}

const now = Date.now();
const fx = await get('/fixtures', { tournamentId: TOURNAMENT_ID });
if (fx.status !== 200 || !Array.isArray(fx.json)) throw new Error('fixtures failed ' + fx.status);
const rows = fx.json.map(fixtureRow);
console.log('fixtures', rows.length);

for (const r of rows) {
  if (r.status === 3) continue;
  const started = Date.parse(r.start_time) < now;
  if (!started) continue;
  if (scoreIsFinal(r.status, r.start_time, now)) {
    await sleep(1200);
    const s = await get('/scores', { fixtureId: r.id });
    const sc = s.status === 200 ? parseScores(s.json) : null;
    if (sc && sc.winner) {
      r.winner = sc.winner; r.score = `${sc.s1}:${sc.s2}`; r.wsrc = 'api';
    }
    console.log('scores', r.id, r.p1, 'vs', r.p2, s.status, r.score || '-');
  }
  if (r.status === 2) {
    const start = r.true_start || r.start_time;
    const parts = [];
    for (const oid of [171, 172]) {
      await sleep(5300);
      const h = await get('/historical-odds', { fixtureId: r.id, bookmakers: 'pinnacle,bet365,1xbet', outcomeId: oid });
      if (h.status === 200) parts.push(h.json);
    }
    const c = closingFromHistorical(parts, start);
    if (c) { r.o1 = c.o1; r.o2 = c.o2; r.odds_at = c.at; r.odds_book = c.book; r.odds_kind = 'closing'; }
    console.log('closing', r.id, c ? `${c.book} ${c.o1}/${c.o2}` : '-');
  }
}

const q = (v) => (v == null ? 'NULL' : typeof v === 'number' ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
const ts = new Date().toISOString();
const sql = rows.map((r) =>
  `INSERT OR REPLACE INTO fixtures (id,p1,p2,p1_id,p2_id,start_time,true_start,status,winner,wsrc,score,o1,o2,odds_at,odds_book,odds_kind,hist_tries,score_tries,updated_at) VALUES (` +
  [r.id, r.p1, r.p2, r.p1_id, r.p2_id, r.start_time, r.true_start, r.status, r.winner ?? null, r.wsrc ?? null, r.score ?? null,
    r.o1 ?? null, r.o2 ?? null, r.odds_at ?? null, r.odds_book ?? null, r.odds_kind ?? null, r.odds_kind ? 1 : 0, r.winner ? 1 : 0, ts].map(q).join(',') + ');',
).join('\n');
fs.mkdirSync(new URL('seed/', root), { recursive: true });
fs.writeFileSync(new URL('seed/seed.sql', root), sql + '\n');
fs.writeFileSync(new URL('seed/fixtures.json', root), JSON.stringify(rows, null, 1));
const acct = await get('/account', {});
const sub = acct.json && acct.json.subscriptions && acct.json.subscriptions[0];
console.log('done. quota used', sub && sub.request_count, '/', sub && sub.request_limit);
