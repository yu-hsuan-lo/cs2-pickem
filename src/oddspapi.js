// Shared OddsPapi v4 helpers, used by the Worker (src/worker.js) and the local backfill script.
// Market 171 = match winner; outcome 171 = participant1, outcome 172 = participant2.

export const API_BASE = 'https://api.oddspapi.io/v4';
export const MARKET_WINNER = '171';
export const PREFERRED_BOOKS = ['pinnacle', 'bet365', '1xbet'];

/** Turn a /v4/scores response into {s1, s2, maps, winner} or null. */
export function parseScores(json) {
  const per = json && json.scores && json.scores.periods;
  if (!per || !per.result) return null;
  const s1 = Number(per.result.participant1Score);
  const s2 = Number(per.result.participant2Score);
  if (!Number.isFinite(s1) || !Number.isFinite(s2)) return null;
  const maps = Object.keys(per).filter((k) => /^p\d+$/.test(k)).length;
  // For a best-of-one, keep the round score of the single map (e.g. 13:6) for display.
  let detail = null;
  if (maps === 1 && s1 + s2 === 1 && per.p1) {
    const r1 = Number(per.p1.participant1Score), r2 = Number(per.p1.participant2Score);
    if (Number.isFinite(r1) && Number.isFinite(r2)) detail = `${r1}:${r2}`;
  }
  // For a longer series, the round score of every map played (p1, p2, …), kept only when they add up to the result.
  let mapScores = null;
  if (s1 + s2 > 1) {
    const list = [];
    for (let i = 1; i <= s1 + s2; i++) {
      const p = per[`p${i}`];
      const r1 = p ? Number(p.participant1Score) : NaN, r2 = p ? Number(p.participant2Score) : NaN;
      if (!Number.isInteger(r1) || !Number.isInteger(r2) || r1 === r2) { list.length = 0; break; }
      list.push([r1, r2]);
    }
    if (list.length && list.filter(([a, b]) => a > b).length === s1) mapScores = list.map(([a, b]) => `${a}:${b}`).join(',');
  }
  return { s1, s2, maps, detail, mapScores, winner: s1 > s2 ? 1 : s2 > s1 ? 2 : null };
}

/**
 * Live state from a /v4/scores response: maps won so far {s1, s2}, the round score {r1, r2} of the map in progress
 * (period p<s1+s2+1>; 0:0 between maps) and `maps`, the round scores of the maps already played ("13:9,11:13"; null
 * unless every one of them is there and they add up to s1:s2). `at` is the newest update time. Null if unusable.
 */
export function parseLive(json) {
  const per = json && json.scores && json.scores.periods;
  if (!per || !per.result) return null;
  const n = (v) => { const x = Number(v); return Number.isInteger(x) && x >= 0 ? x : null; };
  const s1 = n(per.result.participant1Score), s2 = n(per.result.participant2Score);
  if (s1 == null || s2 == null) return null;
  const cur = per[`p${s1 + s2 + 1}`];
  let r1 = cur ? n(cur.participant1Score) : null, r2 = cur ? n(cur.participant2Score) : null;
  if (r1 == null || r2 == null) { r1 = 0; r2 = 0; }
  const done = [];
  for (let i = 1; i <= s1 + s2; i++) {
    const p = per[`p${i}`];
    const a = p ? n(p.participant1Score) : null, b = p ? n(p.participant2Score) : null;
    if (a == null || b == null || a === b) { done.length = 0; break; }
    done.push([a, b]);
  }
  const maps = done.length && done.filter(([a, b]) => a > b).length === s1 ? done.map(([a, b]) => `${a}:${b}`).join(',') : null;
  const times = Object.values(per).map((p) => p && p.updatedAt).filter(Boolean).sort();
  return { s1, s2, r1, r2, maps, at: times.length ? times[times.length - 1] : null };
}

/** A score is final when the fixture says finished, or the match started long enough ago that no series can still be running. */
export function scoreIsFinal(fixtureStatus, startIso, nowMs) {
  if (fixtureStatus === 2) return true;
  return nowMs - Date.parse(startIso) > 6 * 3600e3;
}

function lastPreStart(rows, startMs) {
  const pre = rows
    .filter((r) => r && r.price > 1 && Date.parse(r.createdAt) < startMs)
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  const active = pre.filter((r) => r.active !== false);
  const list = active.length ? active : pre;
  return list.length ? list[list.length - 1] : null;
}

/**
 * Closing odds from one or more /v4/historical-odds responses (e.g. one filtered to outcome 171 and one to 172).
 * Returns {o1, o2, book, at} using the preferred bookmaker that has both sides, or null.
 */
export function closingFromHistorical(jsons, startIso) {
  const startMs = Date.parse(startIso);
  const byBook = {};
  for (const j of jsons) {
    const books = (j && j.bookmakers) || {};
    for (const [bk, b] of Object.entries(books)) {
      const m = b && b.markets && b.markets[MARKET_WINNER];
      if (!m || !m.outcomes) continue;
      for (const oid of ['171', '172']) {
        const rows = m.outcomes[oid] && m.outcomes[oid].players && m.outcomes[oid].players['0'];
        if (Array.isArray(rows)) {
          byBook[bk] = byBook[bk] || {};
          byBook[bk][oid] = (byBook[bk][oid] || []).concat(rows);
        }
      }
    }
  }
  const order = PREFERRED_BOOKS.concat(Object.keys(byBook).filter((b) => !PREFERRED_BOOKS.includes(b)));
  for (const bk of order) {
    const r = byBook[bk];
    if (!r || !r['171'] || !r['172']) continue;
    const a = lastPreStart(r['171'], startMs);
    const c = lastPreStart(r['172'], startMs);
    if (a && c) return { o1: a.price, o2: c.price, book: bk, at: a.createdAt > c.createdAt ? a.createdAt : c.createdAt };
  }
  return null;
}

/** Current pre-match winner odds for one fixture of an /v4/odds-by-tournaments response. */
export function oddsFromTournamentFixture(f, bk) {
  const m = f && f.bookmakerOdds && f.bookmakerOdds[bk] && f.bookmakerOdds[bk].markets && f.bookmakerOdds[bk].markets[MARKET_WINNER];
  if (!m || m.marketActive === false || !m.outcomes) return null;
  const a = m.outcomes['171'] && m.outcomes['171'].players && m.outcomes['171'].players['0'];
  const c = m.outcomes['172'] && m.outcomes['172'].players && m.outcomes['172'].players['0'];
  if (!a || !c || !(a.price > 1) || !(c.price > 1) || a.active === false || c.active === false) return null;
  const at = (a.changedAt || '') > (c.changedAt || '') ? a.changedAt : c.changedAt;
  return { o1: a.price, o2: c.price, book: bk, at: at || new Date().toISOString() };
}

/** Normalised fixture row from a /v4/fixtures item. */
export function fixtureRow(f) {
  return {
    id: String(f.fixtureId),
    p1: f.participant1Name || null,
    p2: f.participant2Name || null,
    p1_id: f.participant1Id != null ? String(f.participant1Id) : null,
    p2_id: f.participant2Id != null ? String(f.participant2Id) : null,
    start_time: f.startTime,
    true_start: f.trueStartTime || null,
    true_end: f.trueEndTime || null,
    status: Number(f.statusId),
  };
}
