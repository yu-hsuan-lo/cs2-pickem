/* sim-core.js — Monte Carlo engine for CS2 Major Pick'Em (Swiss stages + single-elimination playoffs).
   Classic script: defines globalThis.SimCore. Used by sim-worker.js (browser) and by local tests (Node). */
(function (G) {
  'use strict';

  // ---------- math helpers ----------
  function rng(seed) { // mulberry32 — deterministic so every viewer sees the same numbers for the same data
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const sig = (x) => 1 / (1 + Math.exp(-x));
  const logit = (p) => Math.log(p / (1 - p));
  function seriesP(q, bo) { // P(win series) from P(win one map)
    if (bo === 1) return q;
    const r = 1 - q;
    if (bo === 3) return q * q * (1 + 2 * r);
    return q * q * q * (1 + 3 * r + 6 * r * r);
  }
  function invSeries(p, bo) {
    if (bo === 1) return p;
    let lo = 1e-6, hi = 1 - 1e-6;
    for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (seriesP(m, bo) < p) lo = m; else hi = m; }
    return (lo + hi) / 2;
  }
  function devig(o1, o2) { const a = 1 / o1, b = 1 / o2; return a / (a + b); }

  // ---------- in-play win chance from the live score ----------
  // Rounds are treated as independent with one per-round win rate r, picked so that a fresh map is won with the
  // pre-match map probability q. A map is MR12 (first to 13); at 12:12 comes MR3 overtime: first to 4 in a block of
  // 6 rounds, and 3:3 starts a new block.
  function otP(r) {
    const s = 1 - r;
    const w = r ** 4 * (1 + 4 * s + 10 * s * s), l = s ** 4 * (1 + 4 * r + 10 * r * r);
    return w / (w + l);
  }
  function mapFrom(a, b, r) { // P(win the map) from round score a:b
    const s = 1 - r, ot = otP(r);
    if (a >= 12 && b >= 12) { // in overtime: reduce to the current 6-round block
      const k = Math.floor((Math.min(a, b) - 12) / 3);
      const x = a - 12 - 3 * k, y = b - 12 - 3 * k;
      const g = (i, j) => (i >= 4 ? 1 : j >= 4 ? 0 : i === 3 && j === 3 ? ot : r * g(i + 1, j) + s * g(i, j + 1));
      return g(x, y);
    }
    if (a >= 13) return 1;
    if (b >= 13) return 0;
    const f = [];
    for (let i = 13; i >= a; i--) {
      f[i] = [];
      for (let j = 13; j >= b; j--) {
        f[i][j] = i >= 13 ? 1 : j >= 13 ? 0 : i === 12 && j === 12 ? ot : r * f[i + 1][j] + s * f[i][j + 1];
      }
    }
    return f[a][b];
  }
  function roundRate(q) {
    let lo = 1e-4, hi = 1 - 1e-4;
    for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; if (mapFrom(0, 0, m) < q) lo = m; else hi = m; }
    return (lo + hi) / 2;
  }
  function seriesFrom(x, y, need, q) {
    if (x >= need) return 1;
    if (y >= need) return 0;
    return q * seriesFrom(x + 1, y, need, q) + (1 - q) * seriesFrom(x, y + 1, need, q);
  }
  // Independent rounds overrate a lead inside a map (economy and momentum make comebacks likelier), so the lead's
  // effect is damped on the logit scale. It is damped toward a tied score at the same stage of the map, not toward the
  // pre-match chance, so the favourite keeps only the edge the rounds left can still give it.
  // Checked on 2026-11-30 (scripts/calib-*.mjs: score after every round, rebuilt from Pinnacle's in-play prices) on
  // 143 matches, 49 of this event's Stage 1–2 and 94 of other 2026 events with a dense price feed (mostly PGL):
  // against the actual series winners 0.8 scored best, with 0.7–1 all within noise of each other. Pinnacle's own
  // in-play prices react to a lead less (≈0.5); a damping that strong scored worse against the winners.
  // Even teams: 10:4 -> ~94%, 4:0 -> ~76%.
  const LIVE_DAMP = 0.8;
  function tieMap(n, r) { // P(win the map) at a tied score after n rounds; odd n: between the two nearest scores
    const h = n >> 1;
    if (n % 2 === 0) return mapFrom(h, h, r);
    return sig((logit(mapFrom(h + 1, h, r)) + logit(mapFrom(h, h + 1, r))) / 2);
  }
  function dampMap(pm, base) {
    if (pm >= 1 || pm <= 0) return pm;
    return sig(logit(base) + LIVE_DAMP * (logit(pm) - logit(base)));
  }
  // q: pre-match P(team 1 wins a map); lv: {s1, s2} maps won, {r1, r2} rounds in the current map (team 1 first).
  function liveSeriesP(q, bo, lv) {
    const need = (bo + 1) >> 1;
    const x = lv.s1, y = lv.s2;
    if (x >= need) return 1;
    if (y >= need) return 0;
    if (!(lv.r1 + lv.r2 > 0)) return seriesFrom(x, y, need, q);
    const r = roundRate(q);
    const pm = dampMap(mapFrom(lv.r1, lv.r2, r), tieMap(lv.r1 + lv.r2, r));
    return pm * seriesFrom(x + 1, y, need, q) + (1 - pm) * seriesFrom(x, y + 1, need, q);
  }
  // Replace the pre-match price of every unfinished match that has a live score with the in-play chance.
  function applyLive(X, R) {
    for (const m of X.matches) {
      if (m.winner >= 0 || !m.live || m.a < 0 || m.b < 0) continue;
      const q = m.pA != null ? invSeries(m.pA, m.bo) : sig((R[X.teams[m.a]] || 0) - (R[X.teams[m.b]] || 0));
      m.pPre = m.pA != null ? m.pA : seriesP(q, m.bo);
      m.pA = liveSeriesP(q, m.bo, m.live);
      m.pLive = true;
    }
  }
  function strHash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
  const pk = (a, b) => (a < b ? a * 1024 + b : b * 1024 + a);
  const nameKey = (a, b) => (a < b ? a + '\u0001' + b : b + '\u0001' + a);

  function boFromScore(score) {
    if (!score) return null;
    const [x, y] = String(score).split(':').map(Number);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    const mx = Math.max(x, y);
    if (mx >= 3) return 5;
    if (mx === 2) return 3;
    if (mx === 1 && x + y === 1) return 1;
    return null;
  }

  // ---------- preparation ----------
  function stageOf(stages, startIso) {
    const t = Date.parse(startIso);
    return stages.find((s) => t >= Date.parse(s.from) && t < Date.parse(s.to)) || null;
  }

  function dedupe(fx) {
    fx.sort((a, b) => Date.parse(a.start) - Date.parse(b.start) || (a.id < b.id ? -1 : 1));
    const seen = new Map();
    const out = [];
    for (const f of fx) {
      const k = nameKey(f.p1, f.p2);
      const prev = seen.get(k);
      if (prev) { if (!prev.winner && f.winner) Object.assign(prev, f); continue; }
      const copy = Object.assign({}, f);
      seen.set(k, copy);
      out.push(copy);
    }
    return out;
  }

  function toMatch(f, a, b) {
    return {
      id: f.id, a, b, round: 0,
      winner: f.winner === 1 ? a : f.winner === 2 ? b : -1,
      src: f.winner ? (f.wsrc || 'api') : null,
      score: f.score || null, detail: f.detail || null, maps: f.maps || null, mapNames: f.mapNames || null,
      o1: f.o1, o2: f.o2, oddsKind: f.oddsKind || null, oddsAt: f.oddsAt || null, oddsBook: f.oddsBook || null,
      pA: f.o1 > 1 && f.o2 > 1 ? devig(f.o1, f.o2) : null,
      start: f.start, status: f.status, bo: null, live: f.winner ? null : f.live || null,
    };
  }

  function prepSwiss(st, fx) {
    const teams = [];
    const idx = new Map();
    const add = (t) => { if (!idx.has(t)) { idx.set(t, teams.length); teams.push(t); } };
    fx.forEach((f) => { add(f.p1); add(f.p2); });
    const played = new Map();
    const matches = fx.map((f) => {
      const m = toMatch(f, idx.get(f.p1), idx.get(f.p2));
      m.round = Math.max(played.get(m.a) || 0, played.get(m.b) || 0) + 1;
      played.set(m.a, m.round); played.set(m.b, m.round);
      return m;
    });
    const byTeam = teams.map(() => []);
    matches.forEach((m) => { byTeam[m.a].push(m); byTeam[m.b].push(m); });
    byTeam.forEach((l) => l.sort((x, y) => x.round - y.round));
    const recBefore = (t, r) => {
      let w = 0, l = 0;
      for (const m of byTeam[t]) { if (m.round >= r) break; if (m.winner < 0) return null; if (m.winner === t) w++; else l++; }
      return [w, l];
    };
    // Infer missing winners from the next round's pairing (teams in a Swiss pool share a record).
    for (let changed = true; changed;) {
      changed = false;
      for (const m of matches) {
        if (m.winner >= 0) continue;
        for (const [t, o] of [[m.a, m.b], [m.b, m.a]]) {
          const nxt = byTeam[t].find((x) => x.round === m.round + 1);
          if (!nxt) continue;
          const opp = nxt.a === t ? nxt.b : nxt.a;
          const ro = recBefore(opp, m.round + 1);
          const rt = recBefore(t, m.round);
          if (!ro || !rt) continue;
          if (rt[0] + 1 === ro[0] && rt[1] === ro[1]) { m.winner = t; m.src = 'inferred'; changed = true; break; }
          if (rt[0] === ro[0] && rt[1] + 1 === ro[1]) { m.winner = o; m.src = 'inferred'; changed = true; break; }
        }
      }
    }
    for (const m of matches) {
      m.pool = recBefore(m.a, m.round) || recBefore(m.b, m.round);
      let bo = boFromScore(m.score);
      if (st.allBo3 && bo === 1) bo = 3; // a stage of best-of-threes: a 1:0 is a result that came in short, not a BO1
      if (!bo) {
        if (st.allBo3) bo = 3;
        else {
          const ra = recBefore(m.a, m.round);
          bo = ra ? (ra[0] === 2 || ra[1] === 2 ? 3 : 1) : (m.round >= 4 ? 3 : 1);
        }
      }
      m.bo = bo;
    }
    const record = teams.map(() => [0, 0]);
    for (const m of matches) {
      if (m.winner < 0) continue;
      const loser = m.winner === m.a ? m.b : m.a;
      record[m.winner][0]++; record[loser][1]++;
    }
    const done = teams.length >= 2 && record.every(([w, l]) => w >= 3 || l >= 3);
    const firstStart = fx.length ? fx[0].start : null;
    return { cfg: st, type: 'swiss', teams, matches, record, done, firstStart, ready: teams.length >= 4 };
  }

  function prepPlayoffs(st, fx, overrides) {
    const first = new Map();
    for (const f of fx) for (const t of [f.p1, f.p2]) if (!first.has(t)) first.set(t, f);
    let qf = fx.filter((f) => first.get(f.p1) === f && first.get(f.p2) === f).slice(0, 4);
    const ready = qf.length === 4;
    if (ready && overrides && Array.isArray(overrides.bracket) && overrides.bracket.length === 4) {
      const o = overrides.bracket.map((id) => qf.find((f) => f.id === id));
      if (o.every(Boolean) && new Set(o).size === 4) qf = o;
    }
    let teams = [];
    qf.forEach((f) => teams.push(f.p1, f.p2));
    let idx = (n) => teams.indexOf(n);
    const later = fx.filter((f) => !qf.includes(f) && idx(f.p1) >= 0 && idx(f.p2) >= 0);
    // A known semi-final tells us which quarter-finals share a bracket half.
    if (ready) {
      const qOf = (n) => Math.floor(idx(n) / 2);
      for (const f of later) {
        const i = qOf(f.p1), j = qOf(f.p2);
        if (i === j) continue;
        const half = (x) => (x < 2 ? 0 : 1);
        if (half(i) === half(j)) break;
        const rest = [0, 1, 2, 3].filter((x) => x !== i && x !== j);
        qf = [qf[i], qf[j], qf[rest[0]], qf[rest[1]]];
        teams = []; qf.forEach((g) => teams.push(g.p1, g.p2));
        idx = (n) => teams.indexOf(n);
        break;
      }
    }
    const all = qf.concat(later.filter((f) => !qf.includes(f)));
    const matches = all.map((f) => toMatch(f, idx(f.p1), idx(f.p2)));
    const cnt = new Map();
    matches.sort((x, y) => Date.parse(x.start) - Date.parse(y.start));
    for (const m of matches) {
      m.round = Math.max(cnt.get(m.a) || 0, cnt.get(m.b) || 0) + 1;
      cnt.set(m.a, m.round); cnt.set(m.b, m.round);
      m.bo = boFromScore(m.score) || (m.round >= 3 ? 5 : 3);
    }
    const wins = teams.map(() => 0);
    const out = teams.map(() => false);
    for (const m of matches) {
      if (m.winner < 0) continue;
      const loser = m.winner === m.a ? m.b : m.a;
      if (m.round <= 3 && !out[loser]) { wins[m.winner]++; out[loser] = true; }
    }
    const done = ready && wins.some((w) => w >= 3);
    return { cfg: st, type: 'playoffs', ready, teams, matches, wins, out, done, firstStart: fx.length ? fx[0].start : null, qfIds: qf.map((f) => f.id) };
  }

  // A fixture OddsPapi lists as cancelled (status 3) is left out, unless it has a result: OddsPapi has marked matches
  // that were played as cancelled days later (Stage 2, 2026-12-07), and the result (from Liquipedia or the admin) wins.
  const dropped = (f) => f.status === 3 && !f.winner;

  function prepare(state) {
    const stages = state.stages || [];
    const groups = {};
    for (const st of stages) groups[st.id] = [];
    for (const f of state.fixtures || []) {
      if (dropped(f) || !f.p1 || !f.p2) continue;
      const st = stageOf(stages, f.start);
      if (st) groups[st.id].push(f);
    }
    const res = {};
    for (const st of stages) {
      const fx = dedupe(groups[st.id]);
      res[st.id] = st.type === 'swiss' ? prepSwiss(st, fx) : prepPlayoffs(st, fx, state.overrides || {});
    }
    return res;
  }

  // ---------- ratings (Bradley-Terry on map level, fitted to de-vigged odds) ----------
  // Newer prices reflect the market's current view, so each observation's weight halves every
  // HALF_LIFE_MATCH_DAYS. Age is counted in match days (UTC dates that have fixtures), so rest days between
  // stages do not count, and it is measured back from the newest price in the data, not from "now".
  const HALF_LIFE_MATCH_DAYS = 3;
  function matchDayIndexer(fixtures) {
    const days = [...new Set((fixtures || []).filter((f) => !dropped(f) && f.start).map((f) => String(f.start).slice(0, 10)))].sort();
    return (ms) => { // number of match days on or before this moment's UTC date
      if (!ms) return 0;
      const d = new Date(ms).toISOString().slice(0, 10);
      let n = 0;
      for (const x of days) { if (x <= d) n++; else break; }
      return n;
    };
  }
  function fitRatings(obs) {
    const names = new Map();
    const list = [];
    let ref = 0;
    for (const o of obs) if (o.md > ref) ref = o.md;
    for (const o of obs) {
      let p = devig(o.o1, o.o2);
      p = Math.min(0.97, Math.max(0.03, p));
      const y = logit(invSeries(p, o.bo || 1));
      const age = o.md ? Math.max(0, ref - o.md) : 0;
      const w = (o.kind === 'closing' ? 1 : 0.8) * Math.pow(0.5, age / HALF_LIFE_MATCH_DAYS);
      list.push({ a: o.ta, b: o.tb, y, w });
      if (!names.has(o.ta)) names.set(o.ta, []);
      if (!names.has(o.tb)) names.set(o.tb, []);
    }
    for (const x of list) { names.get(x.a).push([x.b, x.y, x.w]); names.get(x.b).push([x.a, -x.y, x.w]); }
    const r = Object.create(null);
    for (const n of names.keys()) r[n] = 0;
    const lam = 0.4;
    for (let it = 0; it < 300; it++) {
      for (const [n, arr] of names) {
        let num = 0, den = lam;
        for (const [o, y, w] of arr) { num += w * (y + r[o]); den += w; }
        r[n] = num / den;
      }
    }
    return r;
  }

  // Seed order of a Swiss stage (team names, seed 1 first): the admin's override, else the official order from
  // Liquipedia (state.lpSeeds), else null (computeSeeds then derives one from round 1 and the ratings).
  function seedOrder(state, stageId) {
    const o = state.overrides && state.overrides.seeds && state.overrides.seeds[stageId];
    if (Array.isArray(o) && o.length) return o;
    const l = state.lpSeeds && state.lpSeeds[stageId];
    return Array.isArray(l) && l.length ? l : null;
  }
  function computeSeeds(S, R, override) {
    const T = S.teams.length;
    const seed = new Array(T).fill(-1);
    const rate = (t) => (R[S.teams[t]] != null ? R[S.teams[t]] : 0);
    if (Array.isArray(override) && override.length) {
      override.forEach((name, i) => { const t = S.teams.indexOf(name); if (t >= 0 && seed[t] < 0) seed[t] = i; });
    } else {
      const r1 = S.matches.filter((m) => m.round === 1);
      const half = Math.max(r1.length, Math.floor(T / 2));
      r1.slice().sort((x, y) => rate(y.a) - rate(x.a)).forEach((m, i) => { seed[m.a] = i; seed[m.b] = i + half; });
    }
    let next = Math.max(-1, ...seed) + 1;
    S.teams.map((_, t) => t).filter((t) => seed[t] < 0).sort((x, y) => rate(y) - rate(x)).forEach((t) => { seed[t] = next++; });
    return seed;
  }

  // ---------- Swiss simulation ----------
  // Valve's priority table for a 6-team pool (indices into the pool sorted by Buchholz, then seed).
  const SIX = [[0, 5, 1, 4, 2, 3], [0, 5, 1, 3, 2, 4], [0, 4, 1, 5, 2, 3], [0, 4, 1, 3, 2, 5], [0, 3, 1, 5, 2, 4],
    [0, 3, 1, 4, 2, 5], [0, 5, 1, 2, 3, 4], [0, 4, 1, 2, 3, 5], [0, 2, 1, 5, 3, 4], [0, 2, 1, 4, 3, 5],
    [0, 3, 1, 2, 4, 5], [0, 2, 1, 3, 4, 5], [0, 1, 2, 5, 3, 4], [0, 1, 2, 4, 3, 5], [0, 1, 2, 3, 4, 5]];

  function pairPool(list, met, T, round1) {
    const n = list.length;
    if (!n) return [];
    if (round1) { const h = n >> 1; const o = []; for (let i = 0; i < h; i++) o.push([list[i], list[i + h]]); return o; }
    const played = (x, y) => met[x * T + y] === 1;
    if (n === 6) {
      for (const p of SIX) {
        if (!played(list[p[0]], list[p[1]]) && !played(list[p[2]], list[p[3]]) && !played(list[p[4]], list[p[5]])) {
          return [[list[p[0]], list[p[1]]], [list[p[2]], list[p[3]]], [list[p[4]], list[p[5]]]];
        }
      }
    }
    const used = new Uint8Array(n);
    const out = [];
    const bt = () => {
      let i = 0;
      while (i < n && used[i]) i++;
      if (i >= n) return true;
      used[i] = 1;
      for (let j = n - 1; j > i; j--) {
        if (used[j] || played(list[i], list[j])) continue;
        used[j] = 1; out.push([list[i], list[j]]);
        if (bt()) return true;
        out.pop(); used[j] = 0;
      }
      used[i] = 0;
      return false;
    };
    if (bt()) return out;
    const o = [];
    for (let i = 0; i < n >> 1; i++) o.push([list[i], list[n - 1 - i]]);
    return o;
  }

  // The stage played round by round by the rules, for simulateSwiss and swissProjSure: reset() clears the records,
  // pair(r) gives round r as (a, b, winner) triples, play(a, b, win) records a result.
  function swissRounds(S) {
    const T = S.teams.length;
    const known = [];
    for (const m of S.matches) (known[m.round] = known[m.round] || []).push(m);
    const w = new Int8Array(T), l = new Int8Array(T), inPair = new Uint8Array(T);
    const met = new Uint8Array(T * T);
    const opp = Array.from({ length: T }, () => []);
    const bh = new Float64Array(T);
    const pools = new Map();
    const reset = () => {
      w.fill(0); l.fill(0); met.fill(0);
      for (let t = 0; t < T; t++) opp[t].length = 0;
    };
    // A drawn match comes with its winner (-1 while open), a pairing the rules make with -2; null once every team is done.
    const pair = (r) => {
      inPair.fill(0);
      const pairs = [];
      const kr = known[r];
      if (kr) {
        for (const m of kr) {
          if (w[m.a] >= 3 || l[m.a] >= 3 || w[m.b] >= 3 || l[m.b] >= 3 || inPair[m.a] || inPair[m.b]) continue;
          inPair[m.a] = 1; inPair[m.b] = 1;
          pairs.push(m.a, m.b, m.winner);
        }
      }
      pools.clear();
      let active = 0;
      for (let t = 0; t < T; t++) {
        if (w[t] >= 3 || l[t] >= 3) continue;
        active++;
        if (inPair[t]) continue;
        const k = w[t] * 8 + l[t];
        let arr = pools.get(k);
        if (!arr) { arr = []; pools.set(k, arr); }
        arr.push(t);
      }
      if (!active) return null;
      const leftovers = [];
      for (const arr of pools.values()) {
        if (r > 1) {
          for (const t of arr) { let x = 0; for (const o of opp[t]) x += w[o] - l[o]; bh[t] = x; }
          arr.sort((x, y) => bh[y] - bh[x] || S.seed[x] - S.seed[y]);
        } else {
          arr.sort((x, y) => S.seed[x] - S.seed[y]);
        }
        if (arr.length % 2) leftovers.push(arr.pop());
        for (const [x, y] of pairPool(arr, met, T, r === 1)) pairs.push(x, y, -2);
      }
      if (leftovers.length > 1) {
        leftovers.sort((x, y) => (w[y] - l[y]) - (w[x] - l[x]) || S.seed[x] - S.seed[y]);
        if (leftovers.length % 2) leftovers.pop();
        for (const [x, y] of pairPool(leftovers, met, T, false)) pairs.push(x, y, -2);
      }
      return pairs;
    };
    const play = (a, b, win) => {
      const lose = win === a ? b : a;
      w[win]++; l[lose]++;
      met[a * T + b] = 1; met[b * T + a] = 1;
      opp[a].push(b); opp[b].push(a);
    };
    // a future matchup with its W-L pool, as swissProjections reads it; called before the round is played
    const key = (a, b) => {
      const lo = a < b ? a : b, hi = a < b ? b : a;
      return ((w[a] * 4 + l[a]) * T + lo) * T + hi;
    };
    return { w, l, maxRound: Math.max(5, known.length - 1), reset, pair, play, key };
  }

  // Outcome codes per team: 0 = 3-0, 1 = 3-1, 2 = 3-2, 3 = 2-3, 4 = 1-3, 5 = 0-3, 6 = unfinished
  function simulateSwiss(S, R, N, seed) {
    const T = S.teams.length;
    const rnd = rng(seed);
    const rt = S.teams.map((t) => (R[t] != null ? R[t] : 0));
    const byPair = new Map(S.matches.map((m) => [pk(m.a, m.b), m]));
    const out = new Uint8Array(N * T);
    const pc = new Map(); // future-matchup counts, see swissProjections
    const sw = swissRounds(S);
    const { w, l } = sw;
    const pWin = (a, b, bo) => {
      const m = byPair.get(pk(a, b));
      if (m && m.pA != null) return m.a === a ? m.pA : 1 - m.pA;
      return seriesP(sig(rt[a] - rt[b]), bo);
    };
    for (let s = 0; s < N; s++) {
      sw.reset();
      for (let r = 1; r <= sw.maxRound; r++) {
        const pairs = sw.pair(r);
        if (!pairs) break;
        for (let i = 0; i < pairs.length; i += 3) {
          const a = pairs[i], b = pairs[i + 1], kw = pairs[i + 2];
          if (kw === -2) { const key = sw.key(a, b); pc.set(key, (pc.get(key) || 0) + 1); }
          let win;
          if (kw >= 0) win = kw;
          else {
            const bo = S.cfg.allBo3 || w[a] === 2 || l[a] === 2 || w[b] === 2 || l[b] === 2 ? 3 : 1;
            win = rnd() < pWin(a, b, bo) ? a : b;
          }
          sw.play(a, b, win);
        }
      }
      const base = s * T;
      for (let t = 0; t < T; t++) out[base + t] = w[t] >= 3 ? l[t] : l[t] >= 3 ? 5 - w[t] : 6;
    }
    return { out, pc };
  }

  // Future matchups the results so far already settle, as keys of pc. The stage is replayed once for every way its
  // first PROJ_BITS undecided matches can go (drawn or still to be paired, in the order they come up); a replay stops
  // at the next undecided match, so the matchups paired before it are the ones it covers. A matchup is sure when every
  // replay gives it; one beyond what every replay reaches is never sure. A matchup in every simulated run but not sure
  // is one whose other outcomes are too rare to come up.
  const SWISS_TEAMS = 16;
  const PROJ_BITS = 12;
  function swissProjSure(S) {
    const sure = new Set();
    // fewer teams: some round-1 matches are not listed yet, and the teams in them would change every pairing
    if (S.done || S.teams.length < SWISS_TEAMS) return sure;
    const sw = swissRounds(S);
    const seen = new Map();
    const n = 1 << PROJ_BITS;
    for (let mask = 0; mask < n; mask++) {
      sw.reset();
      let used = 0;
      for (let r = 1; r <= sw.maxRound && used >= 0; r++) {
        const pairs = sw.pair(r);
        if (!pairs) break;
        // the keys first: they read the records from before the round
        for (let i = 0; i < pairs.length; i += 3) {
          if (pairs[i + 2] === -2) { const key = sw.key(pairs[i], pairs[i + 1]); seen.set(key, (seen.get(key) || 0) + 1); }
        }
        for (let i = 0; i < pairs.length; i += 3) {
          const a = pairs[i], b = pairs[i + 1], kw = pairs[i + 2];
          if (kw >= 0) { sw.play(a, b, kw); continue; }
          if (used === PROJ_BITS) { used = -1; break; }
          sw.play(a, b, (mask >> used++) & 1 ? a : b);
        }
      }
    }
    for (const [key, c] of seen) if (c === n) sure.add(key);
    return sure;
  }

  // Most likely future matchups per W-L pool: { "2:2": [{a, b, p, sure}, ...] } sorted by probability. sure: the
  // drawn matches already settle it (swissProjSure).
  function swissProjections(X, pc, N, sure) {
    const T = X.teams.length;
    const by = {};
    for (const [key, c] of pc) {
      const hi = key % T;
      const rest = (key - hi) / T;
      const lo = rest % T;
      const wl = (rest - lo) / T;
      const k = `${Math.floor(wl / 4)}:${wl % 4}`;
      (by[k] = by[k] || []).push({ a: X.teams[lo], b: X.teams[hi], p: c / N, sure: sure.has(key) });
    }
    for (const k of Object.keys(by)) by[k] = by[k].sort((x, y) => y.p - x.p).slice(0, 12);
    return by;
  }

  // ---------- playoffs simulation ----------
  // Reached level per team: 0 = lost QF, 1 = lost SF, 2 = lost final, 3 = champion
  function simulatePlayoffs(P, R, N, seed) {
    const T = P.teams.length;
    const rnd = rng(seed);
    const rt = P.teams.map((t) => (R[t] != null ? R[t] : 0));
    const byPair = new Map(P.matches.map((m) => [pk(m.a, m.b), m]));
    const out = new Uint8Array(N * T);
    const play = (a, b, bo) => {
      const m = byPair.get(pk(a, b));
      if (m && m.winner >= 0) return m.winner;
      const p = m && m.pA != null ? (m.a === a ? m.pA : 1 - m.pA) : seriesP(sig(rt[a] - rt[b]), bo);
      return rnd() < p ? a : b;
    };
    const pc = { sf0: new Map(), sf1: new Map(), f: new Map() };
    const bump = (m, a, b) => { const k = a < b ? a * 64 + b : b * 64 + a; m.set(k, (m.get(k) || 0) + 1); };
    for (let s = 0; s < N; s++) {
      const base = s * T;
      const q0 = play(0, 1, 3), q1 = play(2, 3, 3), q2 = play(4, 5, 3), q3 = play(6, 7, 3);
      out[base + q0] = 1; out[base + q1] = 1; out[base + q2] = 1; out[base + q3] = 1;
      bump(pc.sf0, q0, q1); bump(pc.sf1, q2, q3);
      const s0 = play(q0, q1, 3), s1 = play(q2, q3, 3);
      out[base + s0] = 2; out[base + s1] = 2;
      bump(pc.f, s0, s1);
      out[base + play(s0, s1, 5)] = 3;
    }
    const list = (m) => [...m].map(([k, c]) => ({ a: P.teams[Math.floor(k / 64)], b: P.teams[k % 64], p: c / N })).sort((x, y) => y.p - x.p).slice(0, 12);
    return { out, proj: { sf: [list(pc.sf0), list(pc.sf1)], f: list(pc.f) } };
  }

  // The playoffs without sampling: 7 matches make 128 possible brackets, each one sample weighted by its chance, with
  // the same match chances as simulatePlayoffs. evalPO and suggestPO take it like a run's samples (C.w).
  function exactPO(P, R) {
    const T = P.teams.length;
    const rt = P.teams.map((t) => (R[t] != null ? R[t] : 0));
    const byPair = new Map(P.matches.map((m) => [pk(m.a, m.b), m]));
    const pWin = (a, b, bo) => {
      const m = byPair.get(pk(a, b));
      if (m && m.winner >= 0) return m.winner === a ? 1 : 0;
      return m && m.pA != null ? (m.a === a ? m.pA : 1 - m.pA) : seriesP(sig(rt[a] - rt[b]), bo);
    };
    const two = (a, b, bo) => { const p = pWin(a, b, bo); return [[a, p], [b, 1 - p]]; };
    const out = new Uint8Array(128 * T);
    const w = new Float64Array(128);
    let s = 0;
    for (const [q0, p0] of two(0, 1, 3)) for (const [q1, p1] of two(2, 3, 3)) for (const [q2, p2] of two(4, 5, 3)) for (const [q3, p3] of two(6, 7, 3)) {
      for (const [s0, r0] of two(q0, q1, 3)) for (const [s1, r1] of two(q2, q3, 3)) for (const [f, rf] of two(s0, s1, 5)) {
        const base = s * T;
        out[base + q0] = 1; out[base + q1] = 1; out[base + q2] = 1; out[base + q3] = 1;
        out[base + s0] = 2; out[base + s1] = 2;
        out[base + f] = 3;
        w[s++] = p0 * p1 * p2 * p3 * r0 * r1 * rf;
      }
    }
    return { P, out, N: 128, w };
  }

  // ---------- evaluation ----------
  const SW_MASK = { w30: 1, adv: 6, l03: 32 };
  const CATS = ['w30', 'adv', 'l03'];

  function swissPickState(S, cat, t) {
    if (t < 0) return 'miss';
    const [w, l] = S.record[t];
    if (cat === 'w30') return l > 0 ? 'miss' : w >= 3 ? 'hit' : 'open';
    if (cat === 'l03') return w > 0 ? 'miss' : l >= 3 ? 'hit' : 'open';
    if (w >= 3) return l > 0 ? 'hit' : 'miss';
    return l >= 3 ? 'miss' : 'open';
  }

  // Whether the matches drawn so far already settle a Swiss entry: 'ok' when every way they can end leaves it at
  // least 5 correct, 'bad' when every way leaves it short of 5 even if all its other open picks come good, null
  // otherwise. Rounds not drawn yet count as open for every team, so this can miss an entry that is settled (two
  // picks that will have to meet in a later round) but never calls one settled that is not. Without drawn matches
  // it is the plain count: 5 correct, or 6 wrong.
  function swissSure(S, sel) {
    const open = S.matches.filter((m) => m.winner < 0 && m.a >= 0 && m.b >= 0);
    if (open.length > 12) return null;
    const R = { record: S.record.map((r) => r.slice()) };
    let lo = Infinity, hi = -Infinity;
    const go = (i) => {
      if (i === open.length) {
        let sure = 0, may = 0;
        for (const x of sel) { const s = swissPickState(R, x.cat, x.t); if (s === 'hit') sure++; else if (s === 'open') may++; }
        lo = Math.min(lo, sure); hi = Math.max(hi, sure + may);
        return;
      }
      const m = open[i];
      for (const [w, l] of [[m.a, m.b], [m.b, m.a]]) {
        R.record[w][0]++; R.record[l][1]++;
        go(i + 1);
        R.record[w][0]--; R.record[l][1]--;
      }
    };
    go(0);
    return lo >= 5 ? 'ok' : hi < 5 ? 'bad' : null;
  }

  function evalSwiss(C, picks) {
    const { S, out, N } = C;
    const T = S.teams.length;
    const sel = [];
    for (const cat of CATS) for (const name of (picks && picks[cat]) || []) sel.push({ cat, name, t: S.teams.indexOf(name), mask: SW_MASK[cat] });
    const K = sel.length;
    const hits = new Float64Array(K);
    const dist = new Float64Array(K + 1);
    let pass = 0, sum = 0;
    for (let s = 0; s < N; s++) {
      const base = s * T;
      let c = 0;
      for (let k = 0; k < K; k++) {
        const t = sel[k].t;
        if (t >= 0 && (sel[k].mask >> out[base + t]) & 1) { c++; hits[k]++; }
      }
      dist[c]++; sum += c;
      if (c >= 5) pass++;
    }
    const picksOut = sel.map((x, k) => ({ cat: x.cat, name: x.name, p: hits[k] / N, state: swissPickState(S, x.cat, x.t) }));
    return {
      pPass: pass / N, exp: sum / N, dist: Array.from(dist, (d) => d / N), picks: picksOut,
      hit: picksOut.filter((x) => x.state === 'hit').length, miss: picksOut.filter((x) => x.state === 'miss').length,
      sure: swissSure(S, sel),
    };
  }

  function poPickState(P, level, t) {
    if (t < 0) return 'miss';
    if (P.wins[t] >= level) return 'hit';
    return P.out[t] ? 'miss' : 'open';
  }

  // C.w: each sample's weight (exactPO); without it every sample counts once.
  // Also returns dist (the chance of completing 0…3 of the three challenges, for the Major Coin) and chs (each
  // challenge's state: 'ok' done, 'bad' out of reach, null open), next to pPass (all three).
  function evalPO(C, picks) {
    const { P, out, N, w } = C;
    const T = P.teams.length;
    const idx = (n) => P.teams.indexOf(n);
    const qf = ((picks && picks.qf) || []).map(idx);
    const sf = ((picks && picks.sf) || []).map(idx);
    const ch = picks && picks.ch ? idx(picks.ch) : -1;
    let a = 0, b = 0, c = 0, all = 0, exp = 0, W = 0;
    const hq = qf.map(() => 0), hs = sf.map(() => 0);
    const dist = [0, 0, 0, 0];
    let hc = 0;
    for (let s = 0; s < N; s++) {
      const base = s * T;
      const ws = w ? w[s] : 1;
      let nq = 0, ns = 0;
      for (let i = 0; i < qf.length; i++) if (qf[i] >= 0 && out[base + qf[i]] >= 1) { nq++; hq[i] += ws; }
      for (let i = 0; i < sf.length; i++) if (sf[i] >= 0 && out[base + sf[i]] >= 2) { ns++; hs[i] += ws; }
      const okC = ch >= 0 && out[base + ch] === 3;
      if (okC) hc += ws;
      const okQ = nq >= 2, okS = ns >= 1;
      a += okQ * ws; b += okS * ws; c += okC * ws; exp += (okQ + okS + okC) * ws;
      dist[okQ + okS + okC] += ws;
      if (okQ && okS && okC) all += ws;
      W += ws;
    }
    W = W || 1;
    const picksOut = [];
    qf.forEach((t, i) => picksOut.push({ cat: 'qf', name: picks.qf[i], p: hq[i] / W, state: poPickState(P, 1, t) }));
    sf.forEach((t, i) => picksOut.push({ cat: 'sf', name: picks.sf[i], p: hs[i] / W, state: poPickState(P, 2, t) }));
    if (picks && picks.ch) picksOut.push({ cat: 'ch', name: picks.ch, p: hc / W, state: poPickState(P, 3, ch) });
    // settled: a challenge out of reach fails the entry, all three done pass it (as swissSure for the Swiss stages)
    const challenge = (cat, need) => {
      const ps = picksOut.filter((x) => x.cat === cat);
      if (ps.filter((x) => x.state === 'hit').length >= need) return 'ok';
      return ps.length - ps.filter((x) => x.state === 'miss').length < need ? 'bad' : null;
    };
    const ch3 = [challenge('qf', 2), challenge('sf', 1), challenge('ch', 1)];
    return {
      pPass: all / W, pQF: a / W, pSF: b / W, pCH: c / W, exp: exp / W, picks: picksOut,
      hit: picksOut.filter((x) => x.state === 'hit').length, miss: picksOut.filter((x) => x.state === 'miss').length,
      sure: ch3.includes('bad') ? 'bad' : ch3.every((x) => x === 'ok') ? 'ok' : null,
      dist: dist.map((x) => x / W), chs: ch3,
    };
  }

  // ---------- suggestions ----------
  function suggestSwiss(C) {
    const { S, out, N } = C;
    const T = S.teams.length;
    if (T < 10) return null;
    const cnt = Array.from({ length: T }, () => new Float64Array(7));
    for (let s = 0; s < N; s++) for (let t = 0; t < T; t++) cnt[t][out[s * T + t]]++;
    const used = new Set();
    const take = (n, f) => [...Array(T).keys()].filter((t) => !used.has(t)).sort((x, y) => f(y) - f(x)).slice(0, n).map((t) => { used.add(t); return t; });
    const w30 = take(2, (t) => cnt[t][0]);
    const l03 = take(2, (t) => cnt[t][5]);
    const adv = take(6, (t) => cnt[t][1] + cnt[t][2]);
    const masks = [1, 1, 6, 6, 6, 6, 6, 6, 32, 32];
    let cur = [...w30, ...adv, ...l03];
    const score = (arr) => {
      let pass = 0, sum = 0;
      for (let s = 0; s < N; s++) {
        const base = s * T;
        let c = 0;
        for (let k = 0; k < 10; k++) if ((masks[k] >> out[base + arr[k]]) & 1) c++;
        sum += c;
        if (c >= 5) pass++;
      }
      return pass + sum / (10 * N + 1);
    };
    let best = score(cur);
    for (let pass = 0; pass < 4; pass++) {
      let improved = false;
      for (let k = 0; k < 10; k++) {
        for (let t = 0; t < T; t++) {
          if (cur.includes(t)) continue;
          const nxt = cur.slice(); nxt[k] = t;
          const sc = score(nxt);
          if (sc > best + 1e-12) { best = sc; cur = nxt; improved = true; }
        }
      }
      for (let i = 0; i < 10; i++) {
        for (let j = i + 1; j < 10; j++) {
          if (masks[i] === masks[j]) continue;
          const nxt = cur.slice(); nxt[i] = cur[j]; nxt[j] = cur[i];
          const sc = score(nxt);
          if (sc > best + 1e-12) { best = sc; cur = nxt; improved = true; }
        }
      }
      if (!improved) break;
    }
    const nm = (t) => S.teams[t];
    return { w30: cur.slice(0, 2).map(nm), adv: cur.slice(2, 8).map(nm), l03: cur.slice(8, 10).map(nm) };
  }

  // k: how many of the three challenges the person needs (their Major Coin's next tier, see public/app.js coinTarget):
  // the picks most likely to complete at least k of them. Without k (or with one no picks can reach), all three.
  function suggestPO(C, k) {
    const { P } = C;
    if (!P.ready) return null;
    const need = k >= 1 && k <= 3 ? k : 3;
    let best = null, bestScore = -1;
    for (let q = 0; q < 16; q++) {
      const qf = [0, 1, 2, 3].map((i) => P.teams[2 * i + ((q >> i) & 1)]);
      for (let s = 0; s < 4; s++) {
        const sf = [qf[s & 1], qf[2 + ((s >> 1) & 1)]];
        for (let c = 0; c < 2; c++) {
          const picks = { qf, sf, ch: sf[c] };
          const r = evalPO(C, picks);
          let p = 0;
          for (let n = need; n <= 3; n++) p += r.dist[n];
          const sc = p + r.exp * 1e-6;
          if (sc > bestScore) { bestScore = sc; best = picks; }
        }
      }
    }
    return best;
  }

  // ---------- views ----------
  function swissTeamStats(C, R) {
    const { S, out, N } = C;
    const T = S.teams.length;
    const cnt = Array.from({ length: T }, () => new Float64Array(7));
    for (let s = 0; s < N; s++) for (let t = 0; t < T; t++) cnt[t][out[s * T + t]]++;
    return S.teams.map((name, t) => ({
      name, seed: S.seed[t] + 1, rating: R[name] != null ? R[name] : null, rec: S.record[t],
      p30: cnt[t][0] / N, p31: cnt[t][1] / N, p32: cnt[t][2] / N, pAdv: (cnt[t][0] + cnt[t][1] + cnt[t][2]) / N,
      pAdvNo30: (cnt[t][1] + cnt[t][2]) / N, p03: cnt[t][5] / N,
    }));
  }

  function poTeamStats(C, R) {
    const { P, out, N } = C;
    const T = P.teams.length;
    const cnt = Array.from({ length: T }, () => new Float64Array(4));
    for (let s = 0; s < N; s++) for (let t = 0; t < T; t++) cnt[t][out[s * T + t]]++;
    return P.teams.map((name, t) => ({
      name, rating: R[name] != null ? R[name] : null, wins: P.wins[t], out: P.out[t],
      pSF: (cnt[t][1] + cnt[t][2] + cnt[t][3]) / N, pFinal: (cnt[t][2] + cnt[t][3]) / N, pChamp: cnt[t][3] / N,
    }));
  }

  function matchesView(X, R) {
    return X.matches.map((m) => {
      const a = X.teams[m.a], b = X.teams[m.b];
      const model = seriesP(sig((R[a] || 0) - (R[b] || 0)), m.bo || 1);
      // no price yet and a team with no rating (no priced match at this event): the model's number is only the
      // average-team default, so the page shows 無資料 instead (the simulation still has to use it)
      const noData = !(m.o1 > 1 && m.o2 > 1) && m.winner < 0 ? [a, b].filter((t) => t && R[t] == null) : [];
      return {
        id: m.id, round: m.round, a, b, bo: m.bo, start: m.start, status: m.status,
        p: m.pA != null ? m.pA : model, pSrc: m.pLive ? 'live' : m.pA != null ? (m.oddsKind || 'latest') : 'model', noData,
        pPre: m.pLive ? m.pPre : null, live: m.live || null,
        o1: m.o1, o2: m.o2, oddsAt: m.oddsAt, oddsBook: m.oddsBook,
        winner: m.winner >= 0 ? X.teams[m.winner] : null, src: m.src, score: m.score, detail: m.detail || null, maps: m.maps || null, mapNames: m.mapNames || null,
        pool: m.pool || null,
      };
    });
  }

  function ratingsFor(state, prep) {
    const mdIndex = matchDayIndexer(state.fixtures);
    const obs = [];
    for (const id in prep) {
      const X = prep[id];
      for (const m of X.matches) {
        if (!(m.o1 > 1 && m.o2 > 1)) continue;
        const md = mdIndex(Date.parse(m.oddsAt || m.start) || 0);
        obs.push({ ta: X.teams[m.a], tb: X.teams[m.b], o1: m.o1, o2: m.o2, bo: m.bo, kind: m.oddsKind, md });
      }
    }
    return fitRatings(obs);
  }

  // ---------- pass chance over a stage ----------
  // Replays one stage event by event: each result (when the match ended) and each change of a stored live score.
  // hist = /api/history: {odds: [[fixtureId, at, o1, o2]…], live: [[fixtureId, at, s1, s2, r1, r2]…]}, may be null.
  // Each step knows the results so far, only the pairings that could be known by then (an unplayed match is kept
  // once both teams' earlier matches in the stage are done), every fixture's latest stored price at that moment
  // (without hist: today's prices), and the map score of series in progress. Ratings are refitted at every step
  // from those prices, and every step uses the same random stream, so the curve moves with the events, not noise.
  // One step per map: kind 'map' for a map that did not decide its series (live = map score, next map at 0:0),
  // 'result' for the one that did. mapScore is that map's round score when known.
  // Returns {steps: [{t, kind: 'map'|'result', id, p1, p2, winner, score, live, map, mapScore, round}],
  //          p: {entryId: [chance before the first event, after event 1, …]}}.
  const MATCH_MIN = { 1: 60, 3: 150, 5: 240 }; // match length when the end time is missing
  // (f, t) -> a copy of fixture f with its price as of moment t from hist (/api/history): the newest stored price at or
  // before t (a closing one once the match has started), else none, unless f's own closing price predates t. Without
  // hist every fixture keeps today's price.
  function pricer(hist) {
    if (!hist) return (f) => Object.assign({}, f);
    const prices = new Map();
    for (const [id, at, o1, o2] of hist.odds || []) {
      if (!prices.has(id)) prices.set(id, []);
      prices.get(id).push({ t: Date.parse(at), at, o1, o2 });
    }
    for (const l of prices.values()) l.sort((a, b) => a.t - b.t);
    const priceAt = (id, t) => { let p = null; for (const x of prices.get(id) || []) { if (x.t <= t) p = x; else break; } return p; };
    return (f, t) => {
      const x = priceAt(f.id, t);
      if (x) return Object.assign({}, f, { o1: x.o1, o2: x.o2, oddsAt: x.at, oddsKind: Date.parse(f.start) <= t ? 'closing' : 'latest' });
      if (Date.parse(f.start) <= t && f.oddsKind === 'closing') return Object.assign({}, f); // a closing price predates the start
      return Object.assign({}, f, { o1: null, o2: null, oddsAt: null, oddsKind: null });
    };
  }
  function stageHistory(state, stageId, N, hist) {
    const st = (state.stages || []).find((s) => s.id === stageId);
    if (!st) return null;
    const pre = prepare(state)[st.id];
    // a result that is only inferred today (a fixture stuck in progress) counts as a result here too, or the
    // teams' later matches would never be paired in the replay
    const inferred = new Map((pre ? pre.matches : []).filter((m) => m.src === 'inferred' && m.winner >= 0).map((m) => [m.id, m.winner === m.a ? 1 : 2]));
    const all = dedupe((state.fixtures || []).filter((f) => !dropped(f) && f.p1 && f.p2 && stageOf([st], f.start)))
      .map((f) => (!f.winner && inferred.has(f.id) ? Object.assign({}, f, { winner: inferred.get(f.id), wsrc: 'inferred', live: null }) : f));
    if (!all.length) return null;
    const inStage = new Set(all.map((f) => f.id));
    const endOf = (f) => Date.parse(f.end) || Date.parse(f.start) + (MATCH_MIN[boFromScore(f.score)] || 150) * 60e3;
    const priceOf = pricer(hist);
    // events: every map that ended (the last one is the result itself), as the map score with the next map at 0:0
    //   - finished series with per-map scores (f.maps): map ends spread over the match by rounds played, or the
    //     first live poll that saw the map score, when that came earlier
    //   - otherwise the map scores the live polls saw, while they do not decide the series yet
    const byId = new Map(all.map((f) => [f.id, f]));
    const seen = new Map(); // id -> [{ t, s1, s2 }], map scores in the order the live polls first saw them
    if (hist && hist.live) {
      for (const [id, at, s1, s2] of [...hist.live].sort((a, b) => (a[1] < b[1] ? -1 : 1))) {
        const f = byId.get(id);
        const t = Date.parse(at);
        if (!f || t < Date.parse(f.start) || !(s1 + s2 > 0)) continue;
        const l = seen.get(id) || [];
        const prev = l[l.length - 1];
        if (prev && s1 + s2 <= prev.s1 + prev.s2) continue;
        l.push({ t, s1, s2 });
        seen.set(id, l);
      }
    }
    const boOf = new Map(pre ? pre.matches.map((m) => [m.id, m.bo]) : []);
    const events = [];
    for (const f of all) {
      const end = f.winner ? endOf(f) : Infinity;
      const maps = f.winner && f.maps ? f.maps.split(',').map((x) => x.split(':').map(Number)) : null;
      const obs = seen.get(f.id) || [];
      let last = -Infinity, s1 = 0, s2 = 0;
      if (maps && maps.length > 1) {
        const from = Date.parse(f.tstart) || Date.parse(f.start);
        const len = maps.map(([a, b]) => a + b);
        const total = len.reduce((a, b) => a + b, 0);
        let cum = 0;
        for (let k = 0; k < maps.length - 1; k++) {
          const [r1, r2] = maps[k];
          if (r1 > r2) s1++; else s2++;
          cum += len[k];
          let t = from + ((end - from) * cum) / total;
          const o = obs.find((x) => x.s1 + x.s2 >= k + 1);
          if (o && o.t < t) t = o.t;
          t = Math.min(Math.max(t, last + 1), end - 1);
          last = t;
          events.push({ t, kind: 'map', f, map: k + 1, mapScore: `${r1}:${r2}`, live: { s1, s2, r1: 0, r2: 0 } });
        }
      } else {
        const need = ((boOf.get(f.id) || 1) + 1) >> 1;
        for (const o of obs) {
          if (o.t >= end || Math.max(o.s1, o.s2) >= need) break;
          events.push({ t: o.t, kind: 'map', f, map: o.s1 + o.s2, mapScore: null, live: { s1: o.s1, s2: o.s2, r1: 0, r2: 0 } });
        }
      }
      if (f.winner) {
        const lastMap = maps && maps.length > 1 ? maps[maps.length - 1].join(':') : f.detail || null;
        events.push({ t: end, kind: 'result', f, map: maps ? maps.length : null, mapScore: lastMap });
      }
    }
    events.sort((a, b) => a.t - b.t || (a.kind === 'result') - (b.kind === 'result'));
    const byTeam = new Map();
    for (const f of all) for (const tm of [f.p1, f.p2]) { if (!byTeam.has(tm)) byTeam.set(tm, []); byTeam.get(tm).push(f); }
    const entries = (state.entries || []).filter((e) => e.stage === stageId);
    const seed = (((state.v || 1) * 7919) >>> 0) + strHash(st.id) + 1;
    const t0 = Math.min(...all.map((f) => Date.parse(f.start)));
    // p: each entry's pass chance at each step; sure: whether it was already settled then (evalSwiss / evalPO);
    // playoffs only, for the Major Coin: d = evalPO's dist, c = its chs, at each step
    const p = {}, sure = {}, d = {}, c = {};
    for (const e of entries) { p[e.id] = []; sure[e.id] = []; d[e.id] = []; c[e.id] = []; }
    let rounds = new Map();
    for (let k = 0; k <= events.length; k++) {
      const t = k ? events[k - 1].t : t0;
      const known = new Set(), live = new Map();
      for (const ev of events.slice(0, k)) {
        if (ev.kind === 'result') { known.add(ev.f.id); live.delete(ev.f.id); } else live.set(ev.f.id, ev.live);
      }
      const ready = (f) => [f.p1, f.p2].every((tm) => { const l = byTeam.get(tm); return l.slice(0, l.indexOf(f)).every((g) => known.has(g.id)); });
      const priced = (f) => priceOf(f, t); // the fixture with its price as of t
      const fx = [];
      for (const f of state.fixtures || []) if (!inStage.has(f.id)) fx.push(priced(f));
      for (const f of all) {
        if (known.has(f.id)) fx.push(Object.assign(priced(f), { live: null }));
        else if (ready(f)) fx.push(Object.assign(priced(f), { winner: null, wsrc: null, score: null, detail: null, maps: null, status: 0, live: live.get(f.id) || null }));
      }
      const S1 = Object.assign({}, state, { fixtures: fx });
      const prep = prepare(S1);
      const R = ratingsFor(S1, prep);
      const X = prep[st.id];
      applyLive(X, R);
      if (k === events.length) rounds = new Map(X.matches.map((m) => [m.id, m.round]));
      if (!X.ready) { for (const e of entries) { p[e.id].push(null); sure[e.id].push(null); d[e.id].push(null); c[e.id].push(null); } continue; }
      let C;
      if (X.type === 'swiss') {
        X.seed = computeSeeds(X, R, seedOrder(state, st.id));
        const n = X.done ? 1 : N;
        C = { S: X, out: simulateSwiss(X, R, n, seed).out, N: n };
      } else {
        const n = X.done ? 1 : N;
        C = { P: X, out: simulatePlayoffs(X, R, n, seed).out, N: n };
      }
      for (const e of entries) {
        const r = C.S ? evalSwiss(C, e.picks) : evalPO(C, e.picks);
        p[e.id].push(r ? r.pPass : null);
        sure[e.id].push(r ? r.sure : null);
        d[e.id].push(r && r.dist ? r.dist : null);
        c[e.id].push(r && r.chs ? r.chs : null);
      }
    }
    const steps = events.map((ev) => ({
      t: new Date(ev.t).toISOString(), kind: ev.kind, id: ev.f.id, p1: ev.f.p1, p2: ev.f.p2,
      winner: ev.kind === 'result' ? ev.f.winner : null, score: ev.kind === 'result' ? ev.f.score || null : null,
      live: ev.live || null, map: ev.map || null, mapScore: ev.mapScore || null, round: rounds.get(ev.f.id) || null,
      mapName: (ev.f.mapNames && ev.f.mapNames.split(',')[(ev.map || 1) - 1]) || null,
      bo: boOf.get(ev.f.id) || boFromScore(ev.f.score) || null,
      inferred: ev.kind === 'result' && ev.f.wsrc === 'inferred',
    }));
    return st.type === 'playoffs' ? { steps, p, sure, d, c } : { steps, p, sure };
  }

  // The state as it stood at moment t, at or before the first match of stage stageId (its lock): the stage's
  // first-round matches without results, every price as of t (hist, as in stageHistory; null: today's prices) and no
  // fixture of a later stage. Lets the site's own picks be worked out again after the lock from what was known before.
  function stateAt(state, stageId, t, hist) {
    const st = (state.stages || []).find((s) => s.id === stageId);
    if (!st) return null;
    const priced = pricer(hist);
    const all = dedupe((state.fixtures || []).filter((f) => !dropped(f) && f.p1 && f.p2 && stageOf([st], f.start)));
    const seen = new Set(), first = [];
    for (const f of all) { // first round: neither team has played in the stage before
      if (!seen.has(f.p1) && !seen.has(f.p2)) first.push(f);
      seen.add(f.p1); seen.add(f.p2);
    }
    const fixtures = [];
    for (const f of state.fixtures || []) {
      if (!stageOf([st], f.start) && Date.parse(f.start) < t) fixtures.push(Object.assign(priced(f, t), { live: null }));
    }
    for (const f of first) {
      fixtures.push(Object.assign(priced(f, t), { status: 0, winner: null, wsrc: null, score: null, detail: null, maps: null, mapNames: null, live: null, tstart: null, end: null }));
    }
    return Object.assign({}, state, { fixtures });
  }

  // The site's own picks for a stage (its 推薦作業, kept as the 網站最佳預測 entry) from the state at moment t
  // (stateAt): exact for the playoffs (exactPO), from a run of N for a Swiss stage. { picks, r } or null while the
  // stage is not ready.
  function siteSuggest(state, stageId, t, hist, N) {
    const S1 = stateAt(state, stageId, t, hist);
    if (!S1) return null;
    S1.entries = [];
    const st = S1.stages.find((x) => x.id === stageId);
    if (st.type === 'playoffs') {
      const prep = prepare(S1);
      const R = ratingsFor(S1, prep);
      const X = prep[stageId];
      applyLive(X, R);
      if (!X.ready) return null;
      const C = exactPO(X, R);
      const picks = suggestPO(C);
      return picks && { picks, r: evalPO(C, picks) };
    }
    const { cache } = runAll(S1, N);
    const C = cache[stageId];
    const picks = C ? suggestSwiss(C) : null;
    return picks && { picks, r: evalSwiss(C, picks) };
  }

  // Pass chance of every entry of a stage if a match in progress ends with each side winning: the stage is
  // simulated again with that result fixed, with the same ratings and random stream as the main run.
  const WHATIF_N = 100000;
  function whatIf(state, st, X, R, n, seed, entries) {
    return X.matches.filter((m) => m.pLive && m.winner < 0).map((m) => {
      // sure: whether that result would settle the entry (evalSwiss / evalPO), so a real 0% is told from a tiny chance
      const pass = {}, sure = {}, dist = {}, chs = {}; // dist, chs: playoffs only (evalPO), for the Major Coin
      for (const w of [1, 2]) {
        const fixtures = (state.fixtures || []).map((f) => (f.id === m.id
          ? Object.assign({}, f, { winner: w, wsrc: 'whatif', score: null, detail: null, maps: null, live: null, status: 2 }) : f));
        const S1 = Object.assign({}, state, { fixtures });
        const Y = prepare(S1)[st.id];
        applyLive(Y, R);
        const k = Y.done ? 1 : n;
        let C;
        if (Y.type === 'swiss') {
          Y.seed = computeSeeds(Y, R, seedOrder(state, st.id));
          C = { S: Y, out: simulateSwiss(Y, R, k, seed).out, N: k };
        } else C = { P: Y, out: simulatePlayoffs(Y, R, k, seed).out, N: k };
        for (const e of entries) {
          const r = C.S ? evalSwiss(C, e.picks) : evalPO(C, e.picks);
          (pass[e.id] = pass[e.id] || [null, null])[w - 1] = r ? r.pPass : null;
          (sure[e.id] = sure[e.id] || [null, null])[w - 1] = r ? r.sure : null;
          if (r && r.dist) {
            (dist[e.id] = dist[e.id] || [null, null])[w - 1] = r.dist;
            (chs[e.id] = chs[e.id] || [null, null])[w - 1] = r.chs;
          }
        }
      }
      return { id: m.id, a: X.teams[m.a], b: X.teams[m.b], p: m.pA, n, pass, sure, dist, chs };
    });
  }

  function runAll(state, N) {
    N = N || 20000;
    const prep = prepare(state);
    const R = ratingsFor(state, prep);
    for (const id in prep) applyLive(prep[id], R); // after the fit: live chances must not feed the ratings
    const base = ((state.v || 1) * 7919) >>> 0;
    const stages = {};
    const cache = {};
    const entries = state.entries || [];
    for (const st of state.stages || []) {
      const X = prep[st.id];
      const mine = entries.filter((e) => e.stage === st.id);
      const late = (e) => !!(X.firstStart && Date.parse(e.updatedAt) > Date.parse(X.firstStart));
      if (X.type === 'swiss') {
        if (!X.ready) { stages[st.id] = { type: 'swiss', ready: false, teams: [], matches: [], entries: mine.map((e) => ({ id: e.id, name: e.name, picks: e.picks, updatedAt: e.updatedAt, late: false, r: null })) }; continue; }
        X.seed = computeSeeds(X, R, seedOrder(state, st.id));
        const n = X.done ? 1 : N; // a finished stage is fully determined: one pass is exact
        const sim = simulateSwiss(X, R, n, base + strHash(st.id));
        const C = { S: X, out: sim.out, N: n };
        cache[st.id] = C;
        stages[st.id] = {
          type: 'swiss', ready: true, done: X.done, firstStart: X.firstStart,
          teams: swissTeamStats(C, R), matches: matchesView(X, R), proj: swissProjections(X, sim.pc, n, swissProjSure(X)),
          entries: mine.map((e) => ({ id: e.id, name: e.name, picks: e.picks, updatedAt: e.updatedAt, late: late(e), r: evalSwiss(C, e.picks) })),
          whatIf: X.done || !mine.length ? [] : whatIf(state, st, X, R, Math.min(N, WHATIF_N), base + strHash(st.id), mine),
        };
      } else {
        if (!X.ready) { stages[st.id] = { type: 'playoffs', ready: false, teams: [], matches: matchesView(X, R), entries: mine.map((e) => ({ id: e.id, name: e.name, picks: e.picks, updatedAt: e.updatedAt, late: false, r: null })) }; continue; }
        const n = X.done ? 1 : N;
        const sim = simulatePlayoffs(X, R, n, base + strHash(st.id));
        const C = { P: X, out: sim.out, N: n };
        cache[st.id] = C;
        stages[st.id] = {
          type: 'playoffs', ready: true, done: X.done, firstStart: X.firstStart, qfIds: X.qfIds,
          teams: poTeamStats(C, R), matches: matchesView(X, R), proj: sim.proj,
          entries: mine.map((e) => ({ id: e.id, name: e.name, picks: e.picks, updatedAt: e.updatedAt, late: late(e), r: evalPO(C, e.picks) })),
          whatIf: X.done || !mine.length ? [] : whatIf(state, st, X, R, Math.min(N, WHATIF_N), base + strHash(st.id), mine),
        };
      }
      stages[st.id].entries.sort((x, y) => (y.r ? y.r.pPass : -1) - (x.r ? x.r.pPass : -1) || (y.r ? y.r.exp : 0) - (x.r ? x.r.exp : 0));
    }
    return { result: { ratings: R, stages, N }, cache };
  }

  // Only the entries changed (one was added, edited or deleted): nothing the simulation depends on did, so the
  // entries are scored on the samples of the last run (its cache and result) instead of simulating again. The
  // what-if runs depend on the entries, so they are redone.
  function rescoreEntries(state, cache, result) {
    const R = result.ratings;
    const base = ((state.v || 1) * 7919) >>> 0;
    const entries = state.entries || [];
    const stages = {};
    for (const st of state.stages || []) {
      const prev = result.stages[st.id];
      if (!prev) continue;
      const C = cache[st.id];
      const mine = entries.filter((e) => e.stage === st.id);
      if (!C) { // not ready: no samples yet
        stages[st.id] = Object.assign({}, prev, { entries: mine.map((e) => ({ id: e.id, name: e.name, picks: e.picks, updatedAt: e.updatedAt, late: false, r: null })) });
        continue;
      }
      const X = C.S || C.P;
      const late = (e) => !!(X.firstStart && Date.parse(e.updatedAt) > Date.parse(X.firstStart));
      const list = mine.map((e) => ({ id: e.id, name: e.name, picks: e.picks, updatedAt: e.updatedAt, late: late(e), r: C.S ? evalSwiss(C, e.picks) : evalPO(C, e.picks) }));
      list.sort((x, y) => (y.r ? y.r.pPass : -1) - (x.r ? x.r.pPass : -1) || (y.r ? y.r.exp : 0) - (x.r ? x.r.exp : 0));
      stages[st.id] = Object.assign({}, prev, {
        entries: list,
        whatIf: X.done || !mine.length ? [] : whatIf(state, st, X, R, Math.min(C.N, WHATIF_N), base + strHash(st.id), mine),
      });
    }
    return { ratings: R, stages, N: result.N };
  }

  G.SimCore = { runAll, rescoreEntries, stageHistory, stateAt, siteSuggest, exactPO, evalSwiss, evalPO, suggestSwiss, suggestPO, seriesP, devig, invSeries, prepare, fitRatings, matchDayIndexer, liveSeriesP, mapFrom, roundRate };
})(typeof self !== 'undefined' ? self : globalThis);
