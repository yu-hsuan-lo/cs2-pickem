// Backfill the history tables of this event from the calibration downloads, as SQL for wrangler d1 execute --file:
//   - odds_hist: Pinnacle's pre-match prices of every finished fixture (seed/hist, from calib-fetch.mjs), kind 'backfill'
//   - fixtures.true_end: from a saved /v4/fixtures?tournamentId=… response (optional second argument)
// Usage: node scripts/backfill-history.mjs <out.sql> [fixtures.json]
// Then:  npx wrangler d1 execute cs2-pickem --remote --file <out.sql>
import fs from 'node:fs';

const root = new URL('..', import.meta.url);
const [out, fixturesFile] = process.argv.slice(2);
if (!out) { console.error('usage: node scripts/backfill-history.mjs <out.sql> [fixtures.json]'); process.exit(1); }
const rows = JSON.parse(fs.readFileSync(new URL('seed/finished.json', root), 'utf8'))[0].results;
const q = (v) => (v == null ? 'NULL' : typeof v === 'number' ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
const sql = [];
let prices = 0;
for (const f of rows) {
  const file = new URL(`seed/hist/${f.id}.json`, root);
  if (!fs.existsSync(file)) continue;
  const h = JSON.parse(fs.readFileSync(file, 'utf8'));
  const start = Date.parse(f.true_start || f.start_time);
  const ev = [...h.o171.map((r) => ({ ...r, s: 1 })), ...h.o172.map((r) => ({ ...r, s: 2 }))]
    .filter((r) => r.active !== false && r.price > 1 && Date.parse(r.createdAt) < start)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.s - b.s);
  let o1 = null, o2 = null, last = '';
  const pairs = new Map(); // at -> [o1, o2]; quotes of both sides at the same moment collapse into one row
  for (const e of ev) {
    if (e.s === 1) o1 = e.price; else o2 = e.price;
    if (!o1 || !o2 || `${o1}/${o2}` === last) continue;
    last = `${o1}/${o2}`;
    pairs.set(e.createdAt, [o1, o2]);
  }
  for (const [at, [a, b]] of pairs) sql.push(`INSERT OR IGNORE INTO odds_hist (fixture_id, at, o1, o2, kind) VALUES (${q(f.id)}, ${q(at)}, ${a}, ${b}, 'backfill');`);
  prices += pairs.size;
}
// the price each fixture holds now (latest or closing)
sql.push("INSERT OR IGNORE INTO odds_hist (fixture_id, at, o1, o2, kind) SELECT id, odds_at, o1, o2, odds_kind FROM fixtures WHERE o1 > 1 AND o2 > 1 AND odds_at IS NOT NULL;");
let ends = 0;
if (fixturesFile) {
  for (const f of JSON.parse(fs.readFileSync(fixturesFile, 'utf8'))) {
    if (!f.trueEndTime) continue;
    sql.push(`UPDATE fixtures SET true_end = ${q(f.trueEndTime)} WHERE id = ${q(f.fixtureId)} AND true_end IS NULL;`);
    ends++;
  }
}
fs.writeFileSync(out, sql.join('\n') + '\n');
console.log(`${prices} pre-match prices, ${ends} end times -> ${out}`);
