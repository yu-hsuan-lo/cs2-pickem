// Do earlier maps of a series change the chances on the next map? Uses the known map scores in seed/calib.json.
// Model: P(team 1 wins map k) = sigmoid(logit(q) + a * (maps won - maps lost so far by team 1) + b * (round margin of the
// previous map) / 13), q = pre-match map chance (i.i.d. maps). Fits a and b by maximum likelihood and compares the
// log loss with a = b = 0 (the current model), with a 95% bootstrap interval over series.
// Usage: node scripts/calib-maps-fit.mjs
import fs from 'node:fs';

const root = new URL('..', import.meta.url);
new Function(fs.readFileSync(new URL('public/sim-core.js', root), 'utf8'))();
const { SimCore } = globalThis;
const data = JSON.parse(fs.readFileSync(new URL('seed/calib.json', root), 'utf8'));
const sig = (x) => 1 / (1 + Math.exp(-x));
const logit = (p) => Math.log(p / (1 - p));

const series = [];
// map results in order: the known round scores, else the order the rebuilt score states give (the last map goes to
// the series winner); a rebuilt map has no round margin
function mapResults(m) {
  if (m.known && m.known.length >= 2) return m.known.map(([a, b]) => ({ w: a > b ? 1 : 2, margin: (a - b) / 13 }));
  const out = [];
  let prev = [0, 0];
  for (const [, , s1, s2] of m.states) {
    if (s1 + s2 > prev[0] + prev[1]) out.push({ w: s1 > prev[0] ? 1 : 2, margin: 0 });
    prev = [s1, s2];
  }
  const won = [out.filter((x) => x.w === 1).length, out.filter((x) => x.w === 2).length];
  if (won[0] + won[1] === m.final[0] + m.final[1] - 1) out.push({ w: m.final[0] > m.final[1] ? 1 : 2, margin: 0 });
  const ok = out.length === m.final[0] + m.final[1] && out.filter((x) => x.w === 1).length === m.final[0];
  return ok ? out : null;
}
let rebuilt = 0;
for (const m of data) {
  if (m.bo < 3) continue;
  const res = mapResults(m);
  if (!res || res.length < 2) continue;
  if (!(m.known && m.known.length >= 2)) rebuilt++;
  const q = SimCore.invSeries(m.open || m.q, m.bo);
  const rows = [];
  let lead = 0;
  for (let k = 1; k < res.length; k++) {
    lead += res[k - 1].w === 1 ? 1 : -1;
    rows.push({ q, lead, margin: res[k - 1].margin, y: res[k].w === 1 ? 1 : 0, k });
  }
  series.push(rows);
}
const all = series.flat();
const ll = (rows, a, b) => rows.reduce((s, x) => {
  const p = sig(logit(x.q) + a * x.lead + b * x.margin);
  return s - (x.y ? Math.log(p) : Math.log(1 - p));
}, 0);
function fit(rows) {
  let best = { a: 0, b: 0, v: ll(rows, 0, 0) };
  for (let a = -1.5; a <= 1.5001; a += 0.05) for (let b = -1.5; b <= 1.5001; b += 0.05) {
    const v = ll(rows, a, b);
    if (v < best.v) best = { a, b, v };
  }
  return best;
}
console.log(`${series.length} series (${rebuilt} with map results rebuilt from prices), ${all.length} later maps (map 2: ${all.filter((x) => x.k === 1).length}, map 3+: ${all.filter((x) => x.k >= 2).length})`);
const ahead = all.filter((x) => x.lead !== 0);
const aheadWins = ahead.filter((x) => (x.lead > 0 ? x.y : !x.y)).length;
const expected = ahead.reduce((s, x) => s + (x.lead > 0 ? x.q : 1 - x.q), 0);
console.log(`the team ahead in maps won the next map ${aheadWins}/${ahead.length}; i.i.d. maps expected ${expected.toFixed(1)}`);
const f = fit(all);
const base = ll(all, 0, 0);
console.log(`fit: a=${f.a.toFixed(2)} (per map ahead), b=${f.b.toFixed(2)} (per 13 rounds of margin); log loss per map ${(f.v / all.length).toFixed(4)} vs current ${(base / all.length).toFixed(4)}`);
// bootstrap over series for a and for the gain
let seed = 5;
const rnd = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 4294967296);
const as = [], gains = [];
for (let i = 0; i < 300; i++) {
  const s = series.map(() => series[Math.floor(rnd() * series.length)]).flat();
  const g = fit(s);
  as.push(g.a); gains.push((ll(s, 0, 0) - g.v) / s.length);
}
as.sort((x, y) => x - y); gains.sort((x, y) => x - y);
console.log(`a 95% interval [${as[7].toFixed(2)}, ${as[292].toFixed(2)}]; in-sample gain per map [${gains[7].toFixed(4)}, ${gains[292].toFixed(4)}]`);
