// Results of finished fixtures from /v4/scores -> seed/results.json { fixtureId: [s1, s2] } (maps won, team 1 first)
// and, where the response breaks the score down by map, seed/maps.json { fixtureId: [[a, b], …] } (round scores).
// Many fixtures of other tournaments only carry the series result. Covers this event's best-of-threes (its
// best-of-one scores are in fixtures.detail) and every fixture in seed/extra.json whose odds history (seed/hist) has
// in-play prices. Fixtures already in seed/results.json are skipped.
// 1 billable request per fixture. CALIB_KEYS=ODDSPAPI_KEY_4,ODDSPAPI_KEY_3 spends the keys in .dev.vars in order and
// leaves CALIB_FLOOR (default 15) requests on each, so a key never runs dry (that would also block historical odds).
import fs from 'node:fs';
import { API_BASE } from '../src/oddspapi.js';
import { mapOver } from './calib-lib.mjs';

const root = new URL('..', import.meta.url);
const vars = Object.fromEntries(fs.readFileSync(new URL('.dev.vars', root), 'utf8').split(/\r?\n/).filter((l) => l.includes('='))
  .map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]));
const read = (f) => (fs.existsSync(new URL(f, root)) ? JSON.parse(fs.readFileSync(new URL(f, root), 'utf8')) : null);
const keys = (process.env.CALIB_KEYS || 'ODDSPAPI_KEY').split(',').map((k) => vars[k.trim()]).filter(Boolean);
const floor = Number(process.env.CALIB_FLOOR || 15);
const file = new URL('seed/maps.json', root);
const maps = read('seed/maps.json') || {};
const resFile = new URL('seed/results.json', root);
const results = read('seed/results.json') || {};
const save = () => { fs.writeFileSync(file, JSON.stringify(maps, null, 1)); fs.writeFileSync(resFile, JSON.stringify(results)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const todo = [];
for (const f of (read('seed/finished.json') || [{ results: [] }])[0].results) {
  const [x, y] = (f.score || '0:0').split(':').map(Number);
  if (Math.max(x, y) >= 2 && !maps[f.id]) todo.push(f);
  else if (!results[f.id]) results[f.id] = [x, y];
}
for (const f of Object.values(read('seed/extra.json') || {})) {
  if (results[f.id]) continue;
  const h = read(`seed/hist/${f.id}.json`);
  const start = Date.parse(f.true_start || f.start_time);
  const live = h && [...h.o171, ...h.o172].filter((r) => r.active === false && Date.parse(r.createdAt) >= start).length;
  if (live >= 10) todo.push(f);
}

async function left(key) {
  const res = await fetch(`${API_BASE}/account?apiKey=${key}`);
  const s = ((await res.json()).subscriptions || []).find((x) => x.is_active);
  return s ? s.request_limit - s.request_count : 0;
}
let ki = 0, budget = keys.length ? await left(keys[0]) - floor : 0;
console.log(`${todo.length} fixtures to look up`);
let n = 0;
for (const f of todo) {
  while (budget <= 0 && ++ki < keys.length) budget = (await left(keys[ki])) - floor;
  if (budget <= 0) { console.log('out of quota on the given keys'); break; }
  await sleep(1100);
  const u = new URL(`${API_BASE}/scores`);
  u.searchParams.set('fixtureId', f.id);
  u.searchParams.set('apiKey', keys[ki]);
  let res, per = {};
  try {
    res = await fetch(u);
    per = res.status === 200 ? ((await res.json()).scores || {}).periods || {} : {};
  } catch (err) { console.log('network error', f.id, String(err.cause || err).slice(0, 80)); await sleep(15000); continue; }
  budget--;
  const list = Object.keys(per).filter((k) => /^p\d+$/.test(k)).sort((a, b) => a.slice(1) - b.slice(1))
    .map((k) => [Number(per[k].participant1Score), Number(per[k].participant2Score)])
    .filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b) && a + b > 0);
  const r = per.result ? [Number(per.result.participant1Score), Number(per.result.participant2Score)] : null;
  let result = null;
  if (r && Number.isFinite(r[0]) && Number.isFinite(r[1]) && r[0] !== r[1]) {
    // a result above 3 is the round score of a single map (best-of-one)
    result = Math.max(...r) > 3 ? (r[0] > r[1] ? [1, 0] : [0, 1]) : r;
    if (Math.max(...r) > 3 && !list.length) list.push(r);
  }
  const wins = [list.filter(([a, b]) => a > b).length, list.filter(([a, b]) => b > a).length];
  // keep per-map scores only when they are complete round scores (some feeds give 1:0 per map) that agree with the result
  if (list.length && result && list.every(([a, b]) => mapOver(a, b)) && wins[0] === result[0] && wins[1] === result[1]) maps[f.id] = list;
  if (result) { results[f.id] = result; n++; }
  if (n % 25 === 0) save();
  console.log(f.id, f.p1, 'vs', f.p2, result && result.join(':'), maps[f.id] ? JSON.stringify(maps[f.id]) : '');
}
save();
console.log('looked up', n);
