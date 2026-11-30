// Rebuild round-by-round score states from Pinnacle's in-play odds history (see calib-fetch.mjs).
// Pinnacle suspends the match-winner market (active: false) when a round goes live and reopens it with a new price
// when the round ends, so every reopening after a suspension is one round. The team whose chance went up usually won
// it; a dynamic program picks the most likely winners that also fit the CS2 rules and the known final score.

const logit = (p) => Math.log(p / (1 - p));
export const devig = (o1, o2) => (1 / o1) / (1 / o1 + 1 / o2);

/**
 * Rounds [{t, p0, p, d}]: chance of team 1 before and after each round (d = logit change), and the closing price `open`.
 * The price of a score state is the last quote before the next round goes live, the market's fullest view of it.
 */
export function rounds(h, startMs, { minSusp = 10e3 } = {}) {
  const ev = [
    ...h.o171.map((r) => ({ t: Date.parse(r.createdAt), side: 1, price: r.price, active: r.active !== false })),
    ...h.o172.map((r) => ({ t: Date.parse(r.createdAt), side: 2, price: r.price, active: r.active !== false })),
  ].filter((e) => e.price > 1).sort((a, b) => a.t - b.t || a.side - b.side);
  let o1 = null, o2 = null, open = null, last = null, suspendedAt = null, cur = null;
  const out = [];
  for (const e of ev) {
    if (e.t < startMs) { // pre-match: suspensions here are not rounds
      if (!e.active) continue;
      if (e.side === 1) o1 = e.price; else o2 = e.price;
      if (o1 && o2) { open = devig(o1, o2); last = open; }
      continue;
    }
    if (!e.active) { // suspended quotes are not used
      if (suspendedAt == null) suspendedAt = e.t;
      continue;
    }
    if (e.side === 1) o1 = e.price; else o2 = e.price;
    if (!o1 || !o2) continue;
    const p = devig(o1, o2);
    // A round keeps the market suspended for a while; a blip shorter than minSusp is not one.
    if (suspendedAt != null && e.t - suspendedAt >= minSusp && last != null) {
      if (cur) out.push(cur);
      cur = { t: e.t, p0: last, p };
    } else if (cur) cur.p = p; // repricing after the reopening (also half time and the break between maps)
    suspendedAt = null;
    last = p;
  }
  if (cur) out.push(cur);
  for (const r of out) r.d = logit(r.p) - logit(r.p0);
  return { open, rounds: out };
}

/** Winner of a map at round score a:b (1 or 2), or 0 while it goes on. MR12, then MR3 overtime blocks. */
export function mapOver(a, b) {
  if (a >= 13 && b <= 11) return 1;
  if (b >= 13 && a <= 11) return 2;
  if (a < 12 || b < 12) return 0;
  const k = Math.floor((Math.min(a, b) - 12) / 3); // overtime from 12:12
  const x = a - 12 - 3 * k, y = b - 12 - 3 * k;
  return x >= 4 ? 1 : y >= 4 ? 2 : 0;
}

/**
 * Align the observed rounds with the known result. `final` = [s1, s2] series score; `known` = [[a, b], …] round
 * scores of every map, or null. Each observed round is won by team 1 (score log sigmoid(K * d)), by team 2
 * (log sigmoid(-K * d)), or skipped as a false round (SKIP). Before each one, a round the prices missed may be
 * inserted (INS). The series-deciding round is never seen (the market does not reopen after it), so it is added at
 * the end; when more rounds are missing there, the history stopped early (TRUNC), as Pinnacle closes the market once
 * the result is nearly certain.
 * Returns {states: [{t, p, s1, s2, r1, r2}] after each observed round, flips, skips, inserts, complete, ll} or null.
 */
export function decode(rs, final, known = null, { K = 12, SKIP = -3, INS = -3, TRUNC = -3 } = {}) {
  const need = Math.max(final[0], final[1]);
  const winner = final[0] > final[1] ? 1 : 2;
  const endKey = `${final[0]},${final[1]},0,0`;
  const ls = (x) => -Math.log1p(Math.exp(-x));
  const parse = (k) => k.split(',').map(Number);
  const over = (s1, s2) => s1 >= need || s2 >= need;
  function step(key, w) {
    let [s1, s2, a, b] = parse(key);
    if (over(s1, s2)) return null;
    a += w === 1; b += w === 2;
    const mk = known && known[s1 + s2];
    if (known && (!mk || a > mk[0] || b > mk[1])) return null;
    const m = mapOver(a, b);
    if (m) {
      if (m === 1) s1++; else s2++;
      if (s1 > final[0] || s2 > final[1]) return null;
      a = 0; b = 0;
    }
    return `${s1},${s2},${a},${b}`;
  }
  const put = (map, k, v) => { const c = map.get(k); if (!c || v.ll > c.ll) map.set(k, v); };
  let layer = new Map([['0,0,0,0', { ll: 0 }]]);
  const layers = [layer];
  for (const r of rs) {
    const mid = new Map(); // after an optional inserted round
    for (const [k, v] of layer) {
      put(mid, k, { ll: v.ll, from: k, ins: 0 });
      for (const w of [1, 2]) { const n = step(k, w); if (n) put(mid, n, { ll: v.ll + INS, from: k, ins: w }); }
    }
    const next = new Map();
    for (const [k, v] of mid) {
      put(next, k, { ll: v.ll + SKIP, prev: v.from, ins: v.ins, act: 0 });
      for (const w of [1, 2]) {
        const n = step(k, w);
        if (n) put(next, n, { ll: v.ll + ls((w === 1 ? K : -K) * r.d), prev: v.from, ins: v.ins, act: w });
      }
    }
    layers.push(next);
    layer = next;
  }
  // end: the unseen deciding round, maybe after a few more missed rounds; or the history stopped early
  let best = null;
  for (const [k, v] of layer) {
    if (k === endKey) { if (!best || v.ll > best.ll) best = { k, ll: v.ll, complete: true }; continue; }
    let front = new Map([[k, 0]]);
    for (let j = 0; j < 4 && front.size; j++) {
      const nf = new Map();
      for (const [fk, pen] of front) {
        if (step(fk, winner) === endKey && (!best || v.ll + pen > best.ll)) best = { k, ll: v.ll + pen, complete: true };
        for (const w of [1, 2]) { const n = step(fk, w); if (n && n !== endKey && !nf.has(n)) nf.set(n, pen + INS); }
      }
      front = nf;
    }
    if (!over(...parse(k).slice(0, 2)) && (!best || v.ll + TRUNC > best.ll)) best = { k, ll: v.ll + TRUNC, complete: false };
  }
  if (!best) return null;
  // walk back
  const acts = [];
  let key = best.k;
  for (let i = layers.length - 1; i >= 1; i--) {
    const v = layers[i].get(key);
    acts.unshift({ act: v.act, ins: v.ins, after: key });
    key = v.prev;
  }
  const states = [];
  let flips = 0, skips = 0, inserts = 0;
  acts.forEach((x, i) => {
    if (x.ins) inserts++;
    if (!x.act) { skips++; if (states.length) states[states.length - 1].p = rs[i].p; return; }
    if ((x.act === 1) !== (rs[i].d > 0) && Math.abs(rs[i].d) > 1e-9) flips++;
    const [s1, s2, r1, r2] = parse(x.after);
    states.push({ t: rs[i].t, p: rs[i].p, s1, s2, r1, r2 });
  });
  return { states, flips, skips, inserts, complete: best.complete, ll: best.ll };
}
