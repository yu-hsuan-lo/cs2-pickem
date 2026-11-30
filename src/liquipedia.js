// Map names from Liquipedia (content under CC-BY-SA 3.0, credited on the site). OddsPapi has the round score of
// every map but not its name. The MediaWiki API gives a stage page's wikitext, whose {{Match}} blocks hold every
// map's name and half scores. Teams there are template codes (nip, navi, …): they are learned per event by matching
// finished matches to ours on their per-map round scores, after which matches in progress can be named too.
// API terms: at most 1 request per 2 s, a User-Agent with contact details, cache as long as possible.
export const LP_API = 'https://liquipedia.net/counterstrike/api.php';

// Bodies of every {{name…}} template in text (braces balanced), e.g. blocks(t, 'Match').
function blocks(text, name) {
  const out = [];
  const open = `{{${name}`;
  let i = 0;
  while ((i = text.indexOf(open, i)) >= 0) {
    if (/\w/.test(text[i + open.length] || '')) { i += open.length; continue; } // {{Matchlist, {{MatchSection…
    let depth = 0, j = i;
    for (; j < text.length - 1; j++) {
      if (text[j] === '{' && text[j + 1] === '{') { depth++; j++; } else if (text[j] === '}' && text[j + 1] === '}') { depth--; j++; if (!depth) break; }
    }
    out.push(text.slice(i + open.length, j - 1));
    i = j + 1;
  }
  return out;
}

// Top-level |key=value parameters of a template body; positional ones get keys 1, 2, …
function params(body) {
  const parts = [];
  let depth = 0, cur = '';
  for (let i = 0; i < body.length; i++) {
    const two = body.slice(i, i + 2);
    if (two === '{{' || two === '[[') { depth++; cur += two; i++; continue; }
    if ((two === '}}' || two === ']]') && depth > 0) { depth--; cur += two; i++; continue; }
    if (body[i] === '|' && !depth) { parts.push(cur); cur = ''; continue; }
    cur += body[i];
  }
  parts.push(cur);
  const p = {};
  let pos = 0;
  for (const raw of parts.slice(1)) { // parts[0] is what follows the template name
    const k = raw.indexOf('=');
    if (k < 0 || raw.slice(0, k).includes('{{')) p[++pos] = raw.trim();
    else p[raw.slice(0, k).trim()] = raw.slice(k + 1).trim();
  }
  return p;
}

const TZ = { SGT: 8, CST: 8, KST: 9, JST: 9, AEST: 10, AEDT: 11, MSK: 3, EET: 2, EEST: 3, CET: 1, CEST: 2, BST: 1, GMT: 0, UTC: 0, EST: -5, EDT: -4, CDT: -5, PST: -8, PDT: -7, BRT: -3 };
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
// "November 30, 2026 - 20:35 {{Abbr/SGT}}" -> ms since epoch (UTC), or null
function lpDate(s) {
  const m = /([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})(?:\s*-\s*(\d{1,2}):(\d{2}))?/.exec(s || '');
  if (!m) return null;
  const mon = MONTHS.indexOf(m[1].toLowerCase());
  if (mon < 0) return null;
  const tz = /Abbr\/([A-Z]+)/.exec(s);
  const off = tz && TZ[tz[1]] != null ? TZ[tz[1]] : 0;
  return Date.UTC(Number(m[3]), mon, Number(m[2]), Number(m[4] || 0) - off, Number(m[5] || 0));
}

const code = (opp) => { const t = blocks(opp || '', 'TeamOpponent')[0]; return t != null ? (params(`x${t}`)[1] || '').toLowerCase() || null : null; };
const num = (v) => { const x = Number(v); return v !== '' && v != null && Number.isFinite(x) ? x : 0; };

// Every {{Match}} of a page: { c1, c2, date, finished, maps: [{ name, r1, r2, done }] } (skipped maps left out)
export function parseLpMatches(text) {
  const out = [];
  for (const body of blocks(text, 'Match')) {
    const p = params(`x${body}`);
    const c1 = code(p.opponent1), c2 = code(p.opponent2);
    if (!c1 || !c2) continue;
    const maps = [];
    for (let k = 1; p[`map${k}`] != null; k++) {
      const mb = blocks(p[`map${k}`], 'Map')[0];
      if (mb == null) continue;
      const q = params(`x${mb}`);
      if (q.finished === 'skip' || !q.map) continue;
      let r1 = 0, r2 = 0;
      for (const [key, v] of Object.entries(q)) {
        const s = /^(?:o\d+)?t([12])(?:t|ct)$/.exec(key);
        if (s) { if (s[1] === '1') r1 += num(v); else r2 += num(v); }
      }
      maps.push({ name: q.map, r1, r2, done: q.finished === 'true' });
    }
    out.push({ c1, c2, date: lpDate(p.date), finished: p.finished === 'true', maps });
  }
  return out;
}

// Per-map round scores of one of our fixtures: [[r1, r2], …] from f.maps (a longer series) or f.detail (best-of-one)
function ourScores(f) {
  const s = f.maps || f.detail;
  if (!s) return null;
  const list = String(s).split(',').map((x) => x.split(':').map(Number));
  return list.every(([a, b]) => Number.isInteger(a) && Number.isInteger(b)) ? list : null;
}
const sameScores = (a, b, flip) => a.length === b.length && a.every(([x, y], i) => (flip ? b[i][1] === x && b[i][0] === y : b[i][0] === x && b[i][1] === y));
const WINDOW = 36 * 3600e3;

// Map names for our fixtures from the matches of a page. alias (code -> our team name) is read and extended.
// fixtures: [{ id, p1, p2, start_time, maps, detail }]. Returns Map(fixtureId -> 'Inferno,Mirage,Ancient').
export function lpMapNames(lpMatches, fixtures, alias) {
  const near = (lp, f) => lp.date == null || Math.abs(Date.parse(f.start_time) - lp.date) < WINDOW;
  const named = new Set(Object.values(alias));
  // learn codes from finished maps whose round scores match exactly one of our fixtures
  for (const lp of lpMatches) {
    if (alias[lp.c1] && alias[lp.c2]) continue;
    const done = lp.maps.filter((m) => m.done && m.r1 + m.r2 > 0).map((m) => [m.r1, m.r2]);
    if (!done.length) continue;
    const hits = [];
    for (const f of fixtures) {
      const s = ourScores(f);
      if (!s || !f.p1 || !f.p2 || !near(lp, f)) continue;
      if (sameScores(done, s, false)) hits.push([f.p1, f.p2]);
      else if (sameScores(done, s, true)) hits.push([f.p2, f.p1]);
    }
    if (hits.length !== 1) continue;
    const [t1, t2] = hits[0];
    const ok = (c, t) => (alias[c] ? alias[c] === t : !named.has(t));
    if (!ok(lp.c1, t1) || !ok(lp.c2, t2)) continue;
    alias[lp.c1] = t1; alias[lp.c2] = t2; named.add(t1); named.add(t2);
  }
  const out = new Map();
  for (const lp of lpMatches) {
    const t1 = alias[lp.c1], t2 = alias[lp.c2];
    if (!t1 || !t2 || !lp.maps.length) continue;
    const f = fixtures
      .filter((x) => ((x.p1 === t1 && x.p2 === t2) || (x.p1 === t2 && x.p2 === t1)) && near(lp, x))
      .sort((x, y) => Math.abs(Date.parse(x.start_time) - (lp.date || 0)) - Math.abs(Date.parse(y.start_time) - (lp.date || 0)))[0];
    if (f) out.set(f.id, lp.maps.map((m) => m.name.replace(/,/g, ' ')).join(','));
  }
  return out;
}

// Codes of teams that have not finished a match yet (e.g. teams joining in Stage 3): a Liquipedia match, played or
// not, between a known code and an unknown one is our fixture of the known team at that time, so the unknown code is
// its opponent. alias is extended in place.
// The known team plays several rounds a day, so its fixture is the one starting closest to the Liquipedia time:
// within 4 h, and at least 1 h closer than the next one. Repeats while it learns something (a learnt code can
// unlock another match).
export function lpLearnPairs(lpMatches, fixtures, alias) {
  const H = 3600e3;
  const named = new Set(Object.values(alias));
  for (let again = true; again;) {
    again = false;
    for (const lp of lpMatches) {
      const k1 = alias[lp.c1], k2 = alias[lp.c2];
      if (lp.date == null || (k1 && k2) || (!k1 && !k2)) continue;
      const known = k1 || k2, code = k1 ? lp.c2 : lp.c1;
      const near = fixtures.filter((f) => f.p1 === known || f.p2 === known)
        .map((f) => ({ f, d: Math.abs(Date.parse(f.start_time) - lp.date) })).sort((a, b) => a.d - b.d);
      if (!near.length || near[0].d > 4 * H || (near[1] && near[1].d - near[0].d < H)) continue;
      const other = near[0].f.p1 === known ? near[0].f.p2 : near[0].f.p1;
      if (!other || named.has(other)) continue;
      alias[code] = other;
      named.add(other);
      again = true;
    }
  }
}

// Official seed order of a Swiss stage (our team names, seed 1 first), or null. Liquipedia's {{SwissStandings}}
// gives every team a `tiebreaker`, the initial seed counted down from the top. Accepted only when every code is
// known and seed k met seed k + n/2 in our fixtures (the round-1 pairs), so a page still being edited is ignored.
export function lpSeeds(text, fixtures, alias) {
  const i = text.indexOf('{{SwissStandings');
  if (i < 0) return null;
  const body = blocks(text.slice(i), 'SwissStandings')[0] || '';
  const teams = [];
  for (const t of blocks(body, 'TeamOpponent')) {
    const p = params(`x${t}`);
    if (p[1] && p.tiebreaker != null && p.tiebreaker !== '') teams.push({ code: p[1].toLowerCase(), tb: Number(p.tiebreaker) });
  }
  if (teams.length < 4 || teams.length % 2 || teams.some((t) => !Number.isFinite(t.tb))) return null;
  const names = teams.sort((a, b) => b.tb - a.tb).map((t) => alias[t.code]);
  if (names.some((n) => !n) || new Set(names).size !== names.length) return null;
  const met = (a, b) => fixtures.some((f) => (f.p1 === a && f.p2 === b) || (f.p1 === b && f.p2 === a));
  const h = names.length / 2;
  for (let k = 0; k < h; k++) if (!met(names[k], names[k + h])) return null;
  return names;
}

// Results of our fixtures that have none yet (e.g. stuck "in progress" at OddsPapi), from matches Liquipedia marks
// finished whose teams are both known in alias. Oriented to our p1/p2: Map(fixtureId -> { winner, score, detail, maps }),
// detail = the round score of a best-of-one, maps = every map's round score of a longer series (as /scores gives them).
export function lpResults(lpMatches, fixtures, alias) {
  const out = new Map();
  for (const lp of lpMatches) {
    const t1 = alias[lp.c1], t2 = alias[lp.c2];
    const played = lp.maps.filter((m) => m.done && m.r1 !== m.r2);
    if (!lp.finished || !t1 || !t2 || !played.length) continue;
    const f = fixtures.find((x) => !x.winner && ((x.p1 === t1 && x.p2 === t2) || (x.p1 === t2 && x.p2 === t1))
      && (lp.date == null || Math.abs(Date.parse(x.start_time) - lp.date) < WINDOW));
    if (!f) continue;
    const flip = f.p1 !== t1; // our p1 is Liquipedia's opponent 2
    const rs = played.map((m) => (flip ? [m.r2, m.r1] : [m.r1, m.r2]));
    const s1 = rs.filter(([a, b]) => a > b).length, s2 = rs.length - s1;
    if (s1 === s2) continue;
    out.set(f.id, {
      winner: s1 > s2 ? 1 : 2, score: `${s1}:${s2}`,
      detail: rs.length === 1 ? `${rs[0][0]}:${rs[0][1]}` : null,
      maps: rs.length > 1 ? rs.map(([a, b]) => `${a}:${b}`).join(',') : null,
    });
  }
  return out;
}
