// Local sanity test of public/sim-core.js against seed/fixtures.json.
// Usage: node scripts/test-sim.mjs
import fs from 'node:fs';

const root = new URL('..', import.meta.url);
new Function(fs.readFileSync(new URL('public/sim-core.js', root), 'utf8'))();
const { SimCore } = globalThis;

const workerSrc = fs.readFileSync(new URL('src/worker.js', root), 'utf8');
const stages = eval(workerSrc.match(/const STAGES = (\[[\s\S]*?\]);/)[1]);
const rows = JSON.parse(fs.readFileSync(new URL('seed/fixtures.json', root), 'utf8'));
const fixtures = rows.map((r) => ({
  id: r.id, p1: r.p1, p2: r.p2, start: r.start_time, status: r.status, winner: r.winner || null, wsrc: r.wsrc || null,
  score: r.score || null, o1: r.o1 || null, o2: r.o2 || null, oddsAt: r.odds_at || null, oddsBook: r.odds_book || null, oddsKind: r.odds_kind || null,
}));

const s2 = stages.find((s) => s.id === 's2');
const prepS2 = SimCore.prepare({ stages, fixtures, overrides: {} }).s2;
const names = (t) => prepS2.teams[t];
const fav = prepS2.teams.slice(0, 10);
const state = {
  v: 1, stages, fixtures, overrides: {},
  entries: [
    { id: 'a', stage: 's2', name: 'test-fav', picks: { w30: [fav[0], fav[1]], adv: fav.slice(2, 8), l03: [fav[8], fav[9]] }, updatedAt: '2026-11-27T00:00:00Z' },
  ],
};

const t0 = Date.now();
const { result, cache } = SimCore.runAll(state, 20000);
console.log('runAll ms', Date.now() - t0);

for (const id of ['s1', 's2']) {
  const st = result.stages[id];
  console.log(`\n== ${id} ready=${st.ready} done=${st.done} matches=${st.matches.length}`);
  for (const m of st.matches.filter((x) => x.src === 'inferred' || !x.winner)) {
    console.log('  unresolved/inferred:', `R${m.round}`, m.a, 'vs', m.b, 'winner=', m.winner, 'src=', m.src, 'bo=', m.bo, 'p=', m.p.toFixed(3), m.pSrc);
  }
  console.log('  team                 rec   p30   p31   p32   adv   p03  rating');
  for (const t of st.teams.slice().sort((a, b) => b.pAdv - a.pAdv)) {
    console.log('  ' + t.name.padEnd(20), `${t.rec[0]}-${t.rec[1]}`.padEnd(5), [t.p30, t.p31, t.p32, t.pAdv, t.p03].map((x) => x.toFixed(3)).join(' '), (t.rating ?? 0).toFixed(2), 'seed', t.seed);
  }
}
const e = result.stages.s2.entries[0];
console.log('\nentry', e.name, 'pPass', e.r.pPass.toFixed(4), 'exp', e.r.exp.toFixed(2), 'hit', e.r.hit, 'miss', e.r.miss);
const t1 = Date.now();
const sug = SimCore.suggestSwiss(cache.s2);
const ev = SimCore.evalSwiss(cache.s2, sug);
console.log('suggest ms', Date.now() - t1, JSON.stringify(sug), 'pPass', ev.pPass.toFixed(4), 'exp', ev.exp.toFixed(2));

// Consistency: every team in a finished stage must end 3-x or x-3 and the codes must match actual records.
const s1 = cache.s1;
let bad = 0;
for (let t = 0; t < s1.S.teams.length; t++) {
  const [w, l] = s1.S.record[t];
  const code = w >= 3 ? l : 5 - w;
  for (let s = 0; s < Math.min(50, s1.N); s++) if (s1.out[s * s1.S.teams.length + t] !== code) bad++;
}
console.log('stage1 deterministic mismatches', bad);
// Sum checks for s2: P(3-0) over teams = 2, P(0-3) = 2, advancing = 8
const t2 = result.stages.s2.teams;
const sum = (k) => t2.reduce((a, t) => a + t[k], 0).toFixed(3);
console.log('s2 sums p30', sum('p30'), 'p03', sum('p03'), 'pAdv', sum('pAdv'));
