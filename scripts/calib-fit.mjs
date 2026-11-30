// Score the in-play model's lead damping against the finished matches in seed/calib.json (calib-build.mjs).
// Usage: node scripts/calib-fit.mjs
//
// For each damping D and anchor (q = pre-match chance, the old model; tie = tied score at the same stage, the current
// one) it prints, for all matches and per source:
//   - RMSE:   logit RMSE against Pinnacle's in-play price after every round; fav = bias toward the pre-match favourite
//   - map:    Brier score against the actual winner of each map, from the score states anchored to the known map
//             scores (exact, but rounds the prices left ambiguous lean toward the eventual winner, which flatters a
//             large D)
//   - series: Brier score against the series winner, from score states rebuilt from the price moves alone (no result
//             used, but rebuild errors flatter a small D)
// Each map / match weighs the same. The last block gives 95% bootstrap intervals (resampling matches) of the change
// against the old model. Pick D from the two result columns, not from RMSE: on the 2026 data Pinnacle's in-play
// market reacted to a lead less than the results warranted.
import fs from 'node:fs';
import { rounds, mapOver } from './calib-lib.mjs';

const root = new URL('..', import.meta.url);
new Function(fs.readFileSync(new URL('public/sim-core.js', root), 'utf8'))();
const { SimCore } = globalThis;
const data = JSON.parse(fs.readFileSync(new URL('seed/calib.json', root), 'utf8'));

const sig = (x) => 1 / (1 + Math.exp(-x));
const logit = (p) => Math.log(p / (1 - p));
const clip = (p) => Math.min(0.98, Math.max(0.02, p));
const sf = (x, y, need, q) => (x >= need ? 1 : y >= need ? 0 : q * sf(x + 1, y, need, q) + (1 - q) * sf(x, y + 1, need, q));

// per match: q, round rate, exact in-map states, price-only states
const M = data.map((m) => {
  const q = SimCore.invSeries(m.open || m.q, m.bo);
  const need = (m.bo + 1) >> 1;
  const start = m.true_start ? Date.parse(m.true_start) - 3 * 60e3 : Date.parse(m.start) - 15 * 60e3;
  const { rounds: rs } = rounds(JSON.parse(fs.readFileSync(new URL(`seed/hist/${m.id}.json`, root), 'utf8')), start);
  let s1 = 0, s2 = 0, a = 0, b = 0;
  const priceOnly = [];
  for (const r of rs) {
    if (s1 >= need || s2 >= need) break;
    if (r.d > 0) a++; else b++;
    const w = mapOver(a, b);
    if (w) { if (w === 1) s1++; else s2++; a = 0; b = 0; }
    if (s1 < need && s2 < need && a + b > 0) priceOnly.push([s1, s2, a, b]);
  }
  const exact = m.states.filter(([, , x, y, r1, r2]) => x < need && y < need && r1 + r2 > 0);
  return { ...m, q, r: SimCore.roundRate(q), need, exact, priceOnly, win: m.final[0] > m.final[1] ? 1 : 0, own: m.event === 'PGL Major Singapore' };
}).filter((m) => m.exact.length);

function mapP(m, anchor, D, r1, r2) {
  const pm = SimCore.mapFrom(r1, r2, m.r);
  if (!(pm > 0 && pm < 1)) return pm;
  const n = r1 + r2, h = n >> 1;
  const tie = n % 2 === 0 ? SimCore.mapFrom(h, h, m.r) : sig((logit(SimCore.mapFrom(h + 1, h, m.r)) + logit(SimCore.mapFrom(h, h + 1, m.r))) / 2);
  const a = anchor === 'tie' ? tie : m.q;
  return sig(logit(a) + D * (logit(pm) - logit(a)));
}
const seriesP = (m, anchor, D, s1, s2, r1, r2) => {
  const pm = mapP(m, anchor, D, r1, r2);
  return pm * sf(s1 + 1, s2, m.need, m.q) + (1 - pm) * sf(s1, s2 + 1, m.need, m.q);
};

// per-match numbers for one variant
function perMatch(m, anchor, D) {
  let se = 0, fav = 0;
  const byMap = {};
  for (const [, p, s1, s2, r1, r2] of m.exact) {
    const y = seriesP(m, anchor, D, s1, s2, r1, r2);
    se += (logit(clip(y)) - logit(clip(p))) ** 2;
    fav += (m.q >= 0.5 ? 1 : -1) * (y - p);
    const km = m.known && m.known[s1 + s2];
    if (km) (byMap[s1 + s2] = byMap[s1 + s2] || []).push((mapP(m, anchor, D, r1, r2) - (km[0] > km[1] ? 1 : 0)) ** 2);
  }
  const maps = Object.values(byMap).map((a) => a.reduce((x, y) => x + y, 0) / a.length);
  const series = m.priceOnly.length
    ? m.priceOnly.reduce((acc, [s1, s2, r1, r2]) => acc + (seriesP(m, anchor, D, s1, s2, r1, r2) - m.win) ** 2, 0) / m.priceOnly.length : null;
  return { se, fav, n: m.exact.length, maps, series };
}
function summarize(rows) {
  const n = rows.reduce((a, r) => a + r.n, 0);
  const maps = rows.flatMap((r) => r.maps);
  const ser = rows.filter((r) => r.series != null);
  return {
    rmse: Math.sqrt(rows.reduce((a, r) => a + r.se, 0) / n), fav: (100 * rows.reduce((a, r) => a + r.fav, 0)) / n,
    map: maps.length ? maps.reduce((a, b) => a + b, 0) / maps.length : null, series: ser.reduce((a, r) => a + r.series, 0) / ser.length, maps: maps.length, matches: rows.length,
  };
}

const variants = [['q', 0.7], ...[0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.2].map((D) => ['tie', D])];
const results = new Map(variants.map(([a, D]) => [`${a} ${D}`, M.map((m) => perMatch(m, a, D))]));
const subsets = [['all', () => true], ['this event', (m) => m.own], ['other events', (m) => !m.own]];
for (const [label, keep] of subsets) {
  const idx = M.map((m, i) => (keep(m) ? i : -1)).filter((i) => i >= 0);
  if (!idx.length) continue;
  const first = summarize(idx.map((i) => results.get('tie 0.8')[i]));
  console.log(`\n${label}: ${idx.length} matches, ${first.maps} maps`);
  console.log('anchor  D     RMSE   fav    map Brier  series Brier');
  for (const [a, D] of variants) {
    const s = summarize(idx.map((i) => results.get(`${a} ${D}`)[i]));
    console.log(`${a.padEnd(6)} ${D.toFixed(1).padStart(4)}   ${s.rmse.toFixed(3)} ${s.fav.toFixed(1).padStart(5)}pp  ${s.map == null ? '   -  ' : s.map.toFixed(4)}     ${s.series.toFixed(4)}`);
  }
}

// bootstrap: change against the old model (q anchor, D=0.7), resampling matches
let seed = 1;
const rnd = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 4294967296);
function interval(key, field) {
  const base = results.get('q 0.7'), alt = results.get(key);
  const diffs = M.map((_, i) => {
    if (field === 'map') return { d: alt[i].maps.reduce((a, b) => a + b, 0) - base[i].maps.reduce((a, b) => a + b, 0), w: base[i].maps.length };
    return base[i].series == null ? { d: 0, w: 0 } : { d: alt[i].series - base[i].series, w: 1 };
  });
  const stat = (sample) => { const w = sample.reduce((a, x) => a + x.w, 0); return sample.reduce((a, x) => a + x.d, 0) / w; };
  const v = [];
  for (let b = 0; b < 2000; b++) v.push(stat(diffs.map(() => diffs[Math.floor(rnd() * diffs.length)])));
  v.sort((x, y) => x - y);
  return `${stat(diffs).toFixed(4)} [${v[50].toFixed(4)}, ${v[1949].toFixed(4)}]`;
}
console.log('\nchange in Brier against the old model (q anchor, D=0.7), all matches, 95% interval; negative = better');
for (const [a, D] of variants.slice(1)) console.log(`  tie ${D.toFixed(1)}   map ${interval(`${a} ${D}`, 'map')}   series ${interval(`${a} ${D}`, 'series')}`);
