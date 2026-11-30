// Fetch best-of-one round scores (e.g. 13:6) for fixtures listed in seed/bo1.json
// (output of: wrangler d1 execute cs2-pickem --remote --json --command "SELECT id, p1, p2, score FROM fixtures WHERE score IN ('1:0','0:1') AND detail IS NULL")
// and write seed/detail.sql. Uses 1 OddsPapi request per fixture.
import fs from 'node:fs';
import { API_BASE, parseScores } from '../src/oddspapi.js';

const root = new URL('..', import.meta.url);
const vars = Object.fromEntries(fs.readFileSync(new URL('.dev.vars', root), 'utf8').split(/\r?\n/).filter((l) => l.includes('='))
  .map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]));
const rows = JSON.parse(fs.readFileSync(new URL('seed/bo1.json', root), 'utf8'))[0].results;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = [];
for (const r of rows) {
  await sleep(1200);
  const u = new URL(`${API_BASE}/scores`);
  u.searchParams.set('fixtureId', r.id);
  u.searchParams.set('apiKey', vars.ODDSPAPI_KEY);
  const res = await fetch(u);
  const sc = res.status === 200 ? parseScores(await res.json()) : null;
  if (sc && sc.detail) out.push(`UPDATE fixtures SET detail = '${sc.detail}' WHERE id = '${r.id}';`);
  console.log(r.id, r.p1, 'vs', r.p2, res.status, sc && sc.detail);
}
fs.writeFileSync(new URL('seed/detail.sql', root), out.join('\n') + '\n');
console.log('updates', out.length);
