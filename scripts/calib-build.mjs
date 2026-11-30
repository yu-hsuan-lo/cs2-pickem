// Turn the downloaded odds histories (seed/hist, from calib-fetch.mjs) into seed/calib.json: for every round of every
// finished match, the score state after it and Pinnacle's de-vigged in-play chance of team 1.
// Matches: this event (seed/finished.json) and other tournaments (seed/extra.json, results in seed/results.json).
// The series score, and where known the round score of each map (this event's BO1s: fixtures.detail; the rest:
// seed/maps.json from calib-maps.mjs), anchor the alignment. Also reports how often a rebuild from prices and the series score alone lands on the same states.
import fs from 'node:fs';
import { rounds, decode, devig } from './calib-lib.mjs';

const root = new URL('..', import.meta.url);
const read = (f) => (fs.existsSync(new URL(f, root)) ? JSON.parse(fs.readFileSync(new URL(f, root), 'utf8')) : null);
const mapScores = read('seed/maps.json') || {};
const results = read('seed/results.json') || {};
const matches = [];
for (const f of (read('seed/finished.json') || [{ results: [] }])[0].results) {
  if (!f.score) continue;
  const final = f.score.split(':').map(Number);
  const known = Math.max(...final) === 1 ? (f.detail ? [f.detail.split(':').map(Number)] : null) : mapScores[f.id] || null;
  matches.push({ ...f, event: 'PGL Major Singapore', final, known, closing: f.o1 > 1 && f.o2 > 1 ? devig(f.o1, f.o2) : null });
}
for (const f of Object.values(read('seed/extra.json') || {})) {
  const final = results[f.id];
  if (!final || final[0] === final[1]) continue;
  const known = mapScores[f.id] || null; // only kept by calib-maps.mjs when it agrees with the result
  matches.push({ ...f, event: f.tournament, final, known, closing: null });
}

const out = [];
const tot = { matches: 0, complete: 0, states: 0, flips: 0, skips: 0, inserts: 0, same: 0, compared: 0, noKnown: 0, fail: 0 };
for (const f of matches) {
  const file = new URL(`seed/hist/${f.id}.json`, root);
  if (!fs.existsSync(file)) continue;
  const bo = Math.max(...f.final) * 2 - 1;
  const start = f.true_start ? Date.parse(f.true_start) - 3 * 60e3 : Date.parse(f.start_time) - 15 * 60e3;
  const { open, rounds: rs } = rounds(JSON.parse(fs.readFileSync(file, 'utf8')), start);
  const tag = `${f.start_time.slice(0, 10)} ${f.event}: ${f.p1} vs ${f.p2} ${f.final.join(':')}`;
  if (rs.length < 3) { tot.fail++; continue; } // no in-play prices
  const q = f.closing || open;
  if (!(q > 0 && q < 1)) { tot.fail++; console.log(`no pre-match price: ${tag}`); continue; }
  if (!f.known) tot.noKnown++;
  const dec = decode(rs, f.final, f.known);
  if (!dec) { tot.fail++; console.log(`FAIL ${tag} (${rs.length} rounds)`); continue; }
  // Some feeds (most ESL, BLAST and IEM events in 2026) reprice only now and then: rounds go missing and the rebuilt
  // scores are wrong. Keep a match only if round 1 shows up within 6 minutes of the start and rounds keep coming
  // (CS2 plays about one every two minutes; good feeds show 0.27-0.5 per minute, sparse ones about 0.1).
  const st0 = dec.states[0], stN = dec.states[dec.states.length - 1];
  const gap = f.true_start && st0 ? (st0.t - Date.parse(f.true_start)) / 60e3 : 0;
  const perMin = st0 ? dec.states.length / Math.max(1, (stN.t - st0.t) / 60e3) : 0;
  if (gap > 6 || perMin < 0.2 || dec.states.length < 8) { tot.sparse = (tot.sparse || 0) + 1; continue; }
  if (dec.skips > 3 || dec.inserts > 3) { tot.fail++; console.log(`poor price history, left out: ${tag} (${rs.length} rounds, ${dec.skips} skipped, ${dec.inserts} inserted)`); continue; }
  if (f.known) { // price-only rebuild vs anchored rebuild
    const free = decode(rs, f.final, null);
    if (free) {
      const key = (s) => `${s.s1}${s.s2}:${s.r1}:${s.r2}`;
      tot.compared += dec.states.length;
      dec.states.forEach((s, i) => { if (free.states[i] && key(free.states[i]) === key(s)) tot.same++; });
    }
  }
  tot.matches++; tot.complete += dec.complete; tot.states += dec.states.length;
  tot.flips += dec.flips; tot.skips += dec.skips; tot.inserts += dec.inserts;
  if (dec.skips + dec.inserts > 2) console.log(`note ${tag}: ${rs.length} rounds seen, ${dec.skips} skipped, ${dec.inserts} inserted, ${dec.complete ? 'complete' : 'stopped early'}`);
  out.push({ id: f.id, event: f.event, name: `${f.p1} vs ${f.p2}`, start: f.start_time, true_start: f.true_start, bo, q, open,
    final: f.final, known: f.known, complete: dec.complete, states: dec.states.map((s) => [s.t, +s.p.toFixed(4), s.s1, s.s2, s.r1, s.r2]) });
}
fs.writeFileSync(new URL('seed/calib.json', root), JSON.stringify(out));
console.log(`matches ${tot.matches} (complete ${tot.complete}, without map scores ${tot.noKnown}, unusable ${tot.fail}, sparse price history ${tot.sparse || 0}), states ${tot.states}`);
console.log(`rounds won against the price move ${tot.flips}, skipped ${tot.skips}, inserted ${tot.inserts}`);
console.log(`price-only rebuild lands on the same state: ${tot.same}/${tot.compared} (${(100 * tot.same / Math.max(1, tot.compared)).toFixed(1)}%)`);
const ev = {};
for (const m of out) ev[m.event] = (ev[m.event] || 0) + 1;
console.log(Object.entries(ev).map(([k, v]) => `${k} ${v}`).join(', '));
