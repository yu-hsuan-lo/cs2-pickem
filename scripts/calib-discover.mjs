// List finished fixtures of other tournaments (for calibrating the in-play model on more matches) -> seed/extra.json.
// Usage: node scripts/calib-discover.mjs <tournamentId> [...]      (1 billable request per tournament)
// Keeps fixtures since 2026-01-01 (historical odds start there) that Pinnacle priced, merged into seed/extra.json.
// The key comes from .dev.vars: CALIB_KEY=ODDSPAPI_KEY_4 picks another entry than ODDSPAPI_KEY.
import fs from 'node:fs';
import { API_BASE } from '../src/oddspapi.js';

const root = new URL('..', import.meta.url);
const vars = Object.fromEntries(fs.readFileSync(new URL('.dev.vars', root), 'utf8').split(/\r?\n/).filter((l) => l.includes('='))
  .map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]));
const key = vars[process.env.CALIB_KEY || 'ODDSPAPI_KEY'];
const file = new URL('seed/extra.json', root);
const extra = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

for (const tid of process.argv.slice(2)) {
  await sleep(2100);
  const u = new URL(`${API_BASE}/fixtures`);
  u.searchParams.set('tournamentId', tid);
  u.searchParams.set('statusId', '2');
  u.searchParams.set('from', '2026-01-01T00:00:00Z');
  u.searchParams.set('apiKey', key);
  const res = await fetch(u);
  const j = await res.json().catch(() => null);
  if (!Array.isArray(j)) { console.log(tid, res.status, JSON.stringify(j).slice(0, 160)); continue; }
  let n = 0;
  for (const f of j) {
    if (f.statusId !== 2 || !(f.externalProviders && f.externalProviders.pinnacleId) || f.startTime < '2026-01-01') continue;
    extra[f.fixtureId] = {
      id: f.fixtureId, tournament: f.tournamentName, tournamentId: f.tournamentId, p1: f.participant1Name, p2: f.participant2Name,
      start_time: f.startTime, true_start: f.trueStartTime || null, true_end: f.trueEndTime || null,
    };
    n++;
  }
  const dates = j.map((f) => f.startTime).sort();
  console.log(`${tid} ${j[0] ? j[0].tournamentName : ''}: ${j.length} finished, ${n} kept (${dates[0] ? dates[0].slice(0, 10) : '-'} .. ${dates.length ? dates[dates.length - 1].slice(0, 10) : '-'})`);
}
fs.writeFileSync(file, JSON.stringify(extra, null, 1));
console.log('total kept', Object.keys(extra).length);
