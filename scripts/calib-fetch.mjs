// Download Pinnacle's odds history (pre-match and in-play) of finished fixtures, for calibrating the in-play model.
// Input:  seed/finished.json (this event), from
//   wrangler d1 execute cs2-pickem --remote --json --command "SELECT id, p1, p2, start_time, true_start, score, detail, o1, o2, odds_kind, winner FROM fixtures WHERE winner IS NOT NULL ORDER BY start_time"
// and seed/extra.json (other tournaments, from calib-discover.mjs).
// Output: seed/hist/<fixtureId>.json = { o171: [...rows], o172: [...rows] }; fixtures already downloaded are skipped.
// /v4/historical-odds is free (not counted in the monthly quota) but allows one call per 5 s, only for finished
// fixtures, and is refused once the key's quota is used up. CALIB_KEY=ODDSPAPI_KEY_3 picks another key in .dev.vars.
import fs from 'node:fs';
import { API_BASE } from '../src/oddspapi.js';

const root = new URL('..', import.meta.url);
const vars = Object.fromEntries(fs.readFileSync(new URL('.dev.vars', root), 'utf8').split(/\r?\n/).filter((l) => l.includes('='))
  .map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]));
const read = (f) => (fs.existsSync(new URL(f, root)) ? JSON.parse(fs.readFileSync(new URL(f, root), 'utf8')) : null);
const rows = [...((read('seed/finished.json') || [{ results: [] }])[0].results), ...Object.values(read('seed/extra.json') || {})];
const key = vars[process.env.CALIB_KEY || 'ODDSPAPI_KEY'];
const dir = new URL('seed/hist/', root);
fs.mkdirSync(dir, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function outcome(id, oid) {
  for (let attempt = 0; attempt < 3; attempt++) {
    await sleep(5500);
    const u = new URL(`${API_BASE}/historical-odds`);
    u.searchParams.set('fixtureId', id);
    u.searchParams.set('bookmakers', 'pinnacle');
    u.searchParams.set('outcomeId', oid);
    u.searchParams.set('apiKey', key);
    let res, j;
    try { res = await fetch(u); j = await res.json().catch(() => null); } catch (err) { // network hiccup: wait, retry
      console.log('  network error', id, oid, String(err.cause || err).slice(0, 80));
      await sleep(15000);
      continue;
    }
    if (res.status === 200 && j) {
      const o = j.bookmakers && j.bookmakers.pinnacle && j.bookmakers.pinnacle.markets && j.bookmakers.pinnacle.markets['171'];
      return (o && o.outcomes && o.outcomes[oid] && o.outcomes[oid].players && o.outcomes[oid].players['0']) || [];
    }
    if (res.status === 404) return []; // no odds history for this fixture
    console.log('  retry', id, oid, res.status, JSON.stringify(j).slice(0, 120));
  }
  return null;
}

let n = 0;
for (const r of rows) {
  const file = new URL(`${r.id}.json`, dir);
  if (fs.existsSync(file)) continue;
  const o171 = await outcome(r.id, '171');
  const o172 = o171 && (await outcome(r.id, '172'));
  if (!o171 || !o172) { console.log('skip', r.id, r.p1, 'vs', r.p2); continue; }
  fs.writeFileSync(file, JSON.stringify({ o171, o172 }));
  n++;
  console.log(`${r.start_time.slice(0, 16)} ${r.tournament || 'Singapore'} ${r.p1} vs ${r.p2}: ${o171.length}/${o172.length} rows`);
}
console.log('downloaded', n);
