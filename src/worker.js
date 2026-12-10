// CS2 Major Pick'Em pass-probability site — Cloudflare Worker (API + cron sync with OddsPapi).
import {
  API_BASE, parseScores, parseLive, scoreIsFinal, closingFromHistorical, oddsFromTournamentFixture, fixtureRow,
} from './oddspapi.js';
import { LP_API, parseLpMatches, lpMapNames, lpResults, lpLearnPairs, lpSeeds } from './liquipedia.js';
import {
  clientIp, burstOk, lockedUntil, bump, bumpStmt, clear, sweep, sameSecret, crossSite, readJson, turnstileOk, SECURITY_HEADERS,
} from './guard.js';
import '../public/sim-core.js'; // the page's simulation (a classic script that sets globalThis.SimCore), for siteEntryStep

const { SimCore } = globalThis;

const TOURNAMENT_ID = 400014; // OddsPapi "PGL Major Singapore" (Counter-Strike 2)
const ODDS_BOOK = 'pinnacle';
const EVENT = { name: 'PGL Major Singapore 2026', tournamentId: TOURNAMENT_ID };
// lp: the stage's Liquipedia page (map names, see src/liquipedia.js)
const STAGES = [
  { id: 's1', name: 'Stage 1', type: 'swiss', from: '2026-11-23T00:00:00.000Z', to: '2026-11-28T00:00:00.000Z', allBo3: false, lp: 'PGL/2026/Singapore/Stage_1' },
  { id: 's2', name: 'Stage 2', type: 'swiss', from: '2026-11-28T00:00:00.000Z', to: '2026-12-02T00:00:00.000Z', allBo3: false, lp: 'PGL/2026/Singapore/Stage_2' },
  { id: 's3', name: 'Stage 3', type: 'swiss', from: '2026-12-02T00:00:00.000Z', to: '2026-12-08T00:00:00.000Z', allBo3: true, lp: 'PGL/2026/Singapore/Stage_3' },
  { id: 'po', name: '淘汰賽', type: 'playoffs', from: '2026-12-08T00:00:00.000Z', to: '2026-12-15T00:00:00.000Z', lp: 'PGL/2026/Singapore/Playoffs' },
];
const EVENT_END = Date.parse('2026-12-14T00:00:00Z');
// matches announced after each round, as running totals per stage type (see partialRound in sync)
const ROUND_TOTALS = { swiss: [8, 16, 24, 30, 33], playoffs: [4, 6, 7] };
const MATCH_DAYS = [
  '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30',
  '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06',
  '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13',
];
// The public state snapshot embeds EVENT and STAGES; the cron rebuilds it when these change in a deploy.
const CONFIG_SIG = JSON.stringify({ EVENT, STAGES });
const MIN = 60e3;
const HOUR = 3600e3;
// Polling pace. Every interval is its BASE value divided by a speed (1 … MAX_SPEED, never below its FLOOR). Each
// cron run picks the speed today's remaining budget can sustain for the rest of today's play (pickSpeed), so more API
// keys or a light match day mean faster updates, and a tight budget falls back to the BASE pace.
const BASE = {
  fxGap: 15 * MIN, // fixtures list while some match may be over
  fxDue: 60 * MIN, // a match may be over this long after its start
  awaitGap: 20 * MIN, // first wait for new pairings when nothing is scheduled (doubles up to 6 h)
  finalGap: 10 * MIN, // retries of /scores for a match the fixtures list reports finished
  oddsMissing: 45 * MIN, // pre-match odds while some match in the next 36 h has none
  odds6h: 90 * MIN, // pre-match odds while some match starts within 6 h
  liveGap: 50 * MIN, // between live polls of one match (/v4/scores); the first one is at the real start
};
// The cron runs every minute, so the shortest intervals (2 min) are kept to the minute.
const FLOOR = {
  fxGap: 2 * MIN, fxDue: 30 * MIN, awaitGap: 2 * MIN, finalGap: 2 * MIN,
  oddsMissing: 15 * MIN, odds6h: 30 * MIN, liveGap: 2 * MIN,
};
// The speed at which live polls reach their floor (25); every other interval is at its floor by then.
const MAX_SPEED = BASE.liveGap / FLOOR.liveGap;
// Only this share of today's budget is planned, the rest covers matches not created yet (the next Swiss round).
const PACE_SHARE = 0.7;
// Generous length of a best-of-three, used to estimate when today's play ends.
const MATCH_LEN = 3 * HOUR;
// A match is polled live, with no cap on the number of polls, until it has a result or this long after its real start.
const LIVE_WINDOW = 6 * HOUR;
// Live polls stop while the day's budget is down to this many requests, kept for new pairings and final results.
const LIVE_RESERVE = 4;
// Cron runs drift by a few seconds; an interval counts as elapsed this much early.
const SLACK = 20e3;
// Unmetered but slow or external calls keep the old 5-minute cadence so most runs stay short: the quota check
// (/account; this Worker's own requests are counted locally in between) and the closing odds (5 s apart).
const ACCOUNT_GAP = 5 * MIN;
const HIST_GAP = 5 * MIN;
// Each Liquipedia stage page is read at most this often (one page per run; their API asks for ≤ 1 request / 2 s and
// as much caching as possible).
const LP_GAP = 10 * MIN;

function paceFor(speed) {
  const p = {};
  for (const k of Object.keys(FLOOR)) p[k] = Math.max(FLOOR[k], Math.round(BASE[k] / speed));
  return p;
}

// Billable requests the rest of today's play takes at pace P: fixtures and odds polls per hour of remaining play,
// live polls of each open match (one every liveGap until MATCH_LEN after its start, or, for one still open past that,
// until the end of LIVE_WINDOW) and two final scores each.
function costAt(P, now, open, hours) {
  let c = hours * (HOUR / P.fxGap + HOUR / P.odds6h);
  for (const f of open) {
    const st = Date.parse(f.true_start || f.start_time);
    const left = st + (now < st + MATCH_LEN ? MATCH_LEN : LIVE_WINDOW) - Math.max(now, st);
    c += 2 + (left > 0 ? Math.floor(left / P.liveGap) + 1 : 0);
  }
  return c;
}

// Fastest speed (1 … MAX_SPEED) whose cost for the open matches that start today fits the planned share of
// today's budget. The cost only grows with the speed, so a bisection finds it.
function pickSpeed(now, fixtures, budget) {
  const dayEnd = Date.parse(`${iso(now).slice(0, 10)}T00:00:00Z`) + 24 * HOUR;
  const open = fixtures.filter((f) => f.status !== 2 && f.status !== 3 && !f.winner
    && Date.parse(f.start_time) < dayEnd && now - Date.parse(f.start_time) < 8 * HOUR);
  if (!open.length) return MAX_SPEED;
  const starts = open.map((f) => Date.parse(f.start_time));
  const from = Math.max(now, Math.min(...starts) + FLOOR.fxDue);
  const to = Math.min(dayEnd, Math.max(...starts) + MATCH_LEN);
  const hours = Math.max(0, to - from) / HOUR;
  const fits = (s) => costAt(paceFor(s), now, open, hours) <= budget * PACE_SHARE;
  if (fits(MAX_SPEED)) return MAX_SPEED;
  if (!fits(1)) return 1;
  let lo = 1, hi = MAX_SPEED;
  for (let i = 0; i < 20; i++) { const m = (lo + hi) / 2; if (fits(m)) lo = m; else hi = m; }
  return lo;
}

const iso = (ms) => new Date(ms).toISOString();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function json(data, status = 200) {
  return new Response(typeof data === 'string' ? data : JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...SECURITY_HEADERS },
  });
}
// `code` lets the page show the message in its own language (public/i18n.js, err.*); `error` is the Chinese text.
// detail: a value the message leaves out (e.g. an upstream status), shown after it, so the message itself can be translated
const fail = (status, error, code, detail) => json({ error, ...(code ? { code } : {}), ...(detail ? { detail } : {}) }, status);

// ---------- abuse limits (src/guard.js) ----------
const LIMITS = {
  pinPerEntry: 10, // wrong PINs per entry per hour
  pinPerIp: 30, // wrong PINs per IP per hour, over all entries
  adminPerIp: 10, // wrong admin passwords per IP per hour
  newPerIp: 15, // new entries per IP per hour
  entriesPerStage: 500,
  bodyBytes: 16 * 1024, // entry requests; admin requests may carry a 300 KB logo
};

// ---------- tiny key/value table ----------
async function kvRaw(env, k) {
  const r = await env.DB.prepare('SELECT v FROM kv WHERE k = ?').bind(k).first();
  return r ? r.v : null;
}
async function kvGet(env, k, fallback = null) {
  const raw = await kvRaw(env, k);
  if (raw == null) return fallback;
  try { return JSON.parse(raw); } catch { return fallback; }
}
const kvStmt = (env, k, raw) =>
  env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').bind(k, raw);
const kvSet = (env, k, v) => kvStmt(env, k, JSON.stringify(v)).run();

// ---------- history for the pass-chance replay ----------
const oddsHistStmt = (env, id, at, o1, o2, kind) =>
  env.DB.prepare('INSERT OR IGNORE INTO odds_hist (fixture_id, at, o1, o2, kind) VALUES (?, ?, ?, ?, ?)').bind(id, at, o1, o2, kind);
// Every price and live score the cron has stored, compact: {odds: [[id, at, o1, o2]…], live: [[id, at, s1, s2, r1, r2]…]}.
// The whole history is a few thousand rows, so each isolate keeps the last answer while the state version is the
// same (history rows are only written by a sync that also rebuilds the state), at most 5 minutes.
let histCache = null; // {ver, at, body}
async function getHistory(env) {
  const ver = await kvGet(env, 'state_ver', 0);
  if (histCache && histCache.ver === ver && Date.now() - histCache.at < 5 * MIN) return json(histCache.body);
  const [o, l] = await env.DB.batch([
    env.DB.prepare('SELECT fixture_id, at, o1, o2 FROM odds_hist ORDER BY fixture_id, at'),
    env.DB.prepare('SELECT fixture_id, at, s1, s2, r1, r2 FROM live_hist ORDER BY at'),
  ]);
  const body = JSON.stringify({
    odds: o.results.map((r) => [r.fixture_id, r.at, r.o1, r.o2]),
    live: l.results.map((r) => [r.fixture_id, r.at, r.s1, r.s2, r.r1, r.r2]),
  });
  histCache = { ver, at: Date.now(), body };
  return json(body);
}

// Identifies the deployed front end, so open pages can offer a reload after a deploy: a hash of the static files'
// ETags, worked out once per isolate (a deploy starts new isolates). '' when they cannot be read; pages ignore ''.
let buildId = null;
async function frontBuild(env, req) {
  if (buildId != null) return buildId;
  let tags = '';
  try {
    const files = ['/index.html', '/app.js', '/i18n.js', '/sim-core.js', '/style.css'];
    const res = await Promise.all(files.map((f) => env.ASSETS.fetch(new Request(new URL(f, req.url), { method: 'HEAD' }))));
    tags = res.map((r) => r.headers.get('etag') || '').join('|');
  } catch { /* no assets binding (tests) */ }
  buildId = tags.replace(/\|/g, '') ? (await sha256hex(tags)).slice(0, 12) : '';
  return buildId;
}

// ---------- public state snapshot (one row read per poll) ----------
async function rebuildState(env) {
  const [fx, en, overrides, ver, lg, live, seedOrders] = await Promise.all([
    env.DB.prepare('SELECT * FROM fixtures ORDER BY start_time, id').all(),
    env.DB.prepare('SELECT id, stage, name, picks, created_at, updated_at FROM entries ORDER BY created_at').all(),
    kvGet(env, 'overrides', {}),
    kvGet(env, 'state_ver', 0),
    env.DB.prepare('SELECT k, updated_at FROM logos').all(),
    kvGet(env, 'live', {}),
    kvGet(env, 'lp_seeds', {}),
  ]);
  const v = (ver || 0) + 1;
  const liveOf = (f) => {
    const l = !f.winner && live && live[f.id];
    return l && l.s1 != null ? { s1: l.s1, s2: l.s2, r1: l.r1, r2: l.r2, maps: l.maps || null, at: l.at } : null;
  };
  const state = {
    v,
    generatedAt: new Date().toISOString(),
    event: EVENT,
    stages: STAGES,
    fixtures: fx.results.map((f) => ({
      id: f.id, p1: f.p1, p2: f.p2, start: f.start_time, tstart: f.true_start || null, end: f.true_end || null, status: f.status,
      winner: f.winner, wsrc: f.wsrc, score: f.score, detail: f.detail || null, maps: f.maps || null, mapNames: f.map_names || null,
      o1: f.o1, o2: f.o2, oddsAt: f.odds_at, oddsBook: f.odds_book, oddsKind: f.odds_kind, live: liveOf(f),
    })),
    entries: en.results.map((e) => ({
      id: e.id, stage: e.stage, name: e.name, picks: JSON.parse(e.picks), createdAt: e.created_at, updatedAt: e.updated_at,
    })),
    overrides: overrides || {},
    lpSeeds: seedOrders || {}, // official Swiss seed order per stage from Liquipedia (overrides.seeds wins)
    logos: Object.fromEntries(lg.results.map((r) => [r.k, Date.parse(r.updated_at).toString(36)])),
  };
  await env.DB.batch([kvStmt(env, 'state', JSON.stringify(state)), kvStmt(env, 'state_ver', String(v)), kvStmt(env, 'state_cfg', CONFIG_SIG)]);
  return v;
}

function publicSync(meta) {
  return {
    lastRun: meta.lastRun || null,
    lastFixtures: meta.lastFixtures || null,
    lastOdds: meta.lastOdds || null,
    quota: meta.quota || null,
  };
}

async function getState(env, req, clientV) {
  let ver = await kvGet(env, 'state_ver', 0);
  if (!ver) ver = await rebuildState(env);
  const meta = await kvGet(env, 'meta', {});
  const sync = JSON.stringify(publicSync(meta));
  // cfg.build: see frontBuild; cfg.ts: the Turnstile site key (null while Turnstile is not set up)
  const cfg = JSON.stringify({ build: await frontBuild(env, req), ts: (env.TURNSTILE_SECRET && env.TURNSTILE_SITEKEY) || null });
  if (clientV && Number(clientV) === Number(ver)) return json(`{"same":true,"v":${Number(ver)},"sync":${sync},"cfg":${cfg}}`);
  const raw = await kvRaw(env, 'state');
  return json(`{"sync":${sync},"cfg":${cfg},"state":${raw}}`);
}

// ---------- entries ----------
async function sha256hex(s) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
async function makePin(pin) {
  const salt = [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${salt}:${await sha256hex(`${salt}:${pin}`)}`;
}
async function checkPin(stored, pin) {
  const [salt, hash] = String(stored).split(':');
  return typeof pin === 'string' && (await sha256hex(`${salt}:${pin}`)) === hash;
}
// Admin password check: 'none' (no password sent), 'ok', 'bad' or 'locked'. Wrong passwords are counted per IP
// on every route that accepts one (the admin API and entry edits), so neither can be used to guess it.
async function adminAuth(req, env) {
  const pw = req.headers.get('x-admin-password');
  if (!pw) return 'none';
  const k = `adm:${clientIp(req)}`;
  if (await lockedUntil(env, k, LIMITS.adminPerIp)) return 'locked';
  if (env.ADMIN_PASSWORD && (await sameSecret(pw, env.ADMIN_PASSWORD))) return 'ok';
  await bump(env, k, HOUR);
  return 'bad';
}

async function stageTeams(env, st) {
  const r = await env.DB.prepare('SELECT p1, p2 FROM fixtures WHERE start_time >= ? AND start_time < ? AND (status IS NULL OR status != 3 OR winner IS NOT NULL)')
    .bind(st.from, st.to).all();
  const s = new Set();
  for (const f of r.results) { if (f.p1) s.add(f.p1); if (f.p2) s.add(f.p2); }
  return s;
}

async function validatePicks(env, stage, picks) {
  const st = STAGES.find((s) => s.id === stage);
  if (!st) return { error: '未知的階段', code: 'stage' };
  const ok = (x) => typeof x === 'string' && x.length > 0 && x.length <= 40;
  let clean;
  if (st.type === 'swiss') {
    const { w30, l03, adv } = picks || {};
    if (!Array.isArray(w30) || w30.length !== 2 || !Array.isArray(l03) || l03.length !== 2 || !Array.isArray(adv) || adv.length !== 6) {
      return { error: '需要 2 隊 3-0、6 隊晉級、2 隊 0-3', code: 'swiss_shape' };
    }
    const all = [...w30, ...l03, ...adv];
    if (!all.every(ok)) return { error: '隊名格式錯誤', code: 'team_format' };
    if (new Set(all).size !== 10) return { error: '同一隊不能選兩次', code: 'dup_team' };
    clean = { w30, l03, adv };
  } else {
    const { qf, sf, ch } = picks || {};
    if (!Array.isArray(qf) || qf.length !== 4 || !Array.isArray(sf) || sf.length !== 2 || !ok(ch)) {
      return { error: '需要 4 個八強勝方、2 個四強勝方、1 個冠軍', code: 'po_shape' };
    }
    if (![...qf, ...sf].every(ok) || new Set(qf).size !== 4 || new Set(sf).size !== 2) return { error: '選擇重複或格式錯誤', code: 'po_dup' };
    if (!sf.every((t) => qf.includes(t)) || !sf.includes(ch)) return { error: '四強和冠軍要從前一輪選的隊伍中挑', code: 'po_chain' };
    clean = { qf, sf, ch };
  }
  const teams = await stageTeams(env, st);
  if (!teams.size) return { error: '這個階段的對戰還沒公布', code: 'no_fixtures' };
  const flat = st.type === 'swiss' ? [...clean.w30, ...clean.l03, ...clean.adv] : [...clean.qf];
  if (!flat.every((t) => teams.has(t))) return { error: '有隊伍不在這個階段', code: 'not_in_stage' };
  return { picks: clean };
}

// The site's own entry (its best picks, added before each stage locks straight into D1) has a name nobody else may
// take, in either script or in English; the page shows it in its own language (public/app.js SITE_ENTRY).
const SITE_ENTRY = '網站最佳預測';
const RESERVED_NAMES = [SITE_ENTRY, '网站最佳预测', "site's best picks"];
const reservedName = (n) => RESERVED_NAMES.includes(String(n || '').replace(/\s+/g, ' ').trim().toLowerCase());

// Control characters, zero-width and bidi-override characters (which could disguise a name) are removed.
function cleanName(n) {
  if (typeof n !== 'string' || n.includes('\ufffd')) return '';
  return n.replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, '')
    .replace(/\s+/g, ' ').trim().slice(0, 20);
}

async function createEntry(req, env) {
  const b = await readJson(req, LIMITS.bodyBytes);
  if (!b) return fail(400, '格式錯誤', 'bad_request');
  const name = cleanName(b.name);
  if (!name) return fail(400, '請輸入名字', 'name');
  if (reservedName(name)) return fail(403, '這個名字保留給網站使用', 'name_reserved');
  if (typeof b.pin !== 'string' || b.pin.length < 4 || b.pin.length > 12) return fail(400, 'PIN 需要 4 到 12 個字元', 'pin_len');
  const ip = clientIp(req);
  const ipKey = `new:${ip}`;
  if (await lockedUntil(env, ipKey, LIMITS.newPerIp)) return fail(429, '這個網路新增太多份作業了，請過一小時再試', 'too_many_new');
  const v = await validatePicks(env, b.stage, b.picks);
  if (v.error) return fail(400, v.error, v.code);
  if (!(await turnstileOk(env, b.turnstile, ip))) return fail(403, '人機驗證沒有通過，請再試一次', 'turnstile');
  const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM entries WHERE stage = ?').bind(b.stage).first();
  if (count && count.n >= LIMITS.entriesPerStage) return fail(409, '這個階段的作業已經額滿', 'full');
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  try {
    await env.DB.prepare('INSERT INTO entries (id, stage, name, picks, pin, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(id, b.stage, name, JSON.stringify(v.picks), await makePin(b.pin), now, now).run();
  } catch (e) {
    if (String(e).includes('UNIQUE')) return fail(409, '這個名字在這個階段已經有人用了', 'name_taken');
    throw e;
  }
  await bump(env, ipKey, HOUR);
  await rebuildState(env);
  return json({ id });
}

// The entry, if the request carries its PIN or the admin password. Wrong PINs are counted per entry and per IP.
async function loadEntryAuthed(req, env, id, pin) {
  const e = await env.DB.prepare('SELECT * FROM entries WHERE id = ?').bind(id).first();
  if (!e) return { res: fail(404, '找不到這份作業', 'not_found') };
  const admin = await adminAuth(req, env);
  if (admin === 'ok') return { e };
  if (admin === 'locked') return { res: fail(429, '嘗試太多次，請一小時後再試', 'locked') };
  if (admin === 'bad') return { res: fail(403, '管理員密碼錯誤', 'admin') };
  const eKey = `pin:${id}`;
  const ipKey = `pinip:${clientIp(req)}`;
  if ((await lockedUntil(env, eKey, LIMITS.pinPerEntry)) || (await lockedUntil(env, ipKey, LIMITS.pinPerIp))) {
    return { res: fail(429, '嘗試太多次，請一小時後再試', 'locked') };
  }
  if (!(await checkPin(e.pin, pin))) {
    await env.DB.batch([bumpStmt(env, eKey, HOUR), bumpStmt(env, ipKey, HOUR)]);
    return { res: fail(403, 'PIN 錯誤', 'pin') };
  }
  await clear(env, eKey);
  return { e };
}

async function updateEntry(req, env, id) {
  const b = await readJson(req, LIMITS.bodyBytes);
  if (!b) return fail(400, '格式錯誤', 'bad_request');
  const { e, res } = await loadEntryAuthed(req, env, id, b.pin);
  if (res) return res;
  if (b.verifyOnly) return json({ ok: true });
  const v = await validatePicks(env, e.stage, b.picks);
  if (v.error) return fail(400, v.error, v.code);
  const name = cleanName(b.name) || e.name;
  if (reservedName(name) && !reservedName(e.name)) return fail(403, '這個名字保留給網站使用', 'name_reserved');
  try {
    await env.DB.prepare('UPDATE entries SET picks = ?, name = ?, updated_at = ? WHERE id = ?')
      .bind(JSON.stringify(v.picks), name, new Date().toISOString(), id).run();
  } catch (err) {
    if (String(err).includes('UNIQUE')) return fail(409, '這個名字在這個階段已經有人用了', 'name_taken');
    throw err;
  }
  await rebuildState(env);
  return json({ ok: true });
}

async function deleteEntry(req, env, id) {
  const b = (await readJson(req, LIMITS.bodyBytes)) || {};
  const { res } = await loadEntryAuthed(req, env, id, b.pin);
  if (res) return res;
  await env.DB.prepare('DELETE FROM entries WHERE id = ?').bind(id).run();
  await rebuildState(env);
  return json({ ok: true });
}

// ---------- OddsPapi ----------
// API keys: the Worker secrets ODDSPAPI_KEY, ODDSPAPI_KEY_2, … (up to _10) and the keys added on the admin page
// (table api_keys). Their monthly quotas are pooled for the daily allowance. Billable requests use the admin-page keys
// first and the secrets once those are spent; within each group the key with the most requests left (see spend() in
// sync), so the keys of a group run down evenly.
// Any key can be switched off on the admin page: an added key gets api_keys.removed_at, a secret gets its tag in
// kv 'keys_off' ({tag: when}; only the tag, so the secret itself is never copied into D1).
const secretKeys = (env) =>
  [env.ODDSPAPI_KEY, ...Array.from({ length: 9 }, (_, i) => env[`ODDSPAPI_KEY_${i + 2}`])].filter(Boolean);
const keysOff = (env) => kvGet(env, 'keys_off', {});
async function apiKeys(env) {
  const secrets = secretKeys(env);
  let added = [];
  let off = {};
  try {
    added = (await env.DB.prepare('SELECT k FROM api_keys WHERE removed_at IS NULL ORDER BY added_at').all()).results
      .map((r) => r.k).filter((k) => !secrets.includes(k));
    off = await keysOff(env);
  } catch (e) { console.error('api_keys', e); }
  return [...secrets.filter((k) => !off[keyTag(k)]), ...added];
}
const keyTag = (k) => k.slice(0, 8); // meta.keys is keyed by this
const keyShown = (k) => `${k.slice(0, 4)}…${k.slice(-4)}`; // never send a whole key to the admin page
const KEY_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// Requests left unspent on each key as a safety margin.
const KEY_MARGIN = 2;

async function api(key, path, params) {
  const u = new URL(API_BASE + path);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, String(v));
  u.searchParams.set('apiKey', key);
  try {
    const res = await fetch(u.toString(), { headers: { accept: 'application/json' } });
    const text = await res.text();
    let j = null;
    try { j = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, json: j };
  } catch {
    return { status: 0, json: null };
  }
}

// How many billable requests today may use: spread what is left over the match days before the quota resets or the event ends.
function allowanceForToday(nowMs, remainingAtDayStart) {
  const d = new Date(nowMs);
  const nextReset = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
  const horizon = Math.min(nextReset, EVENT_END);
  const today = iso(nowMs).slice(0, 10);
  const daysLeft = MATCH_DAYS.filter((x) => x >= today && Date.parse(`${x}T00:00:00Z`) < horizon).length;
  if (MATCH_DAYS.includes(today)) return Math.floor(remainingAtDayStart / Math.max(1, daysLeft));
  return Math.min(8, Math.floor(remainingAtDayStart / (daysLeft + 1)));
}

// ---------- map names (Liquipedia, see src/liquipedia.js) ----------
// A failed request (mostly 429: the cron runs in whichever data centre Cloudflare picks, and some of their shared
// outgoing addresses are throttled at times) is retried soon, likely from another data centre: 5 min, doubling while
// it keeps failing, up to 40 min.
const lpRetry = (fails) => Math.min(5 * MIN * 2 ** (fails - 1), 40 * MIN);
// cancelled by OddsPapi (status 3) and without a result; one with a result was played (public/sim-core.js dropped)
const dropped = (f) => f.status === 3 && !f.winner;
const lpInStage = (s, fixtures) => fixtures.filter((f) => f.start_time >= s.from && f.start_time < s.to && f.p1 && f.p2 && !dropped(f));
// A match started over 3 h ago (up to 3 days) without a result: OddsPapi has it stuck "in progress" and has no score.
const lpStuck = (f, now) => !f.winner && now - Date.parse(f.start_time) > 3 * HOUR && now - Date.parse(f.start_time) < 72 * HOUR;
// How often a stage page is worth reading now, or null: every LP_GAP while a match is in progress or one finished in
// the last 30 h has fewer names than maps played, or while a current Swiss stage with its round-1 pairs has no
// official seeds yet (seeds = kv 'lp_seeds'); hourly while a match is stuck without a result (lpStuck); every 6 h
// while only older matches lack names or an older stage lacks seeds.
function lpGap(s, fixtures, now, seeds) {
  const fx = lpInStage(s, fixtures);
  const start = (f) => Date.parse(f.start_time);
  if (fx.some((f) => !f.winner && start(f) <= now && now - start(f) < 8 * HOUR)) return LP_GAP;
  const played = (f) => (f.maps ? f.maps.split(',').length : f.detail ? 1 : 0);
  const named = (f) => (f.map_names ? f.map_names.split(',').length : 0);
  const missing = fx.filter((f) => f.winner && named(f) < played(f));
  const noSeeds = s.type === 'swiss' && fx.length >= 2 && !(seeds && seeds[s.id]);
  if (missing.some((f) => now - start(f) < 30 * HOUR) || (noSeeds && now < Date.parse(s.to))) return LP_GAP;
  if (fx.some((f) => lpStuck(f, now))) return HOUR;
  return missing.length || noSeeds ? 6 * HOUR : null;
}
// Reads one stage page (updating `fixtures` in place): learns team codes, names that stage's fixtures' maps, fills
// in the result of stuck ones (lpStuck) from matches Liquipedia marks finished, as wsrc 'lp' (kept like an admin
// result: OddsPapi does not overwrite it; the admin's 清除 hands it back), and keeps a Swiss stage's official seed
// order in kv 'lp_seeds' (the simulation uses it unless the admin entered one). The most overdue stage that can add
// something, or opts.stage. Needs the LIQUIPEDIA_UA secret (Liquipedia wants contact details in it). The last try and
// the failure streak per stage live in kv 'lp', not in meta, because the admin button also runs this.
// Returns null when nothing was due, else { stage, ok, status, colo, updated, resolved, seeded, fails }.
async function lpStep(env, now, fixtures, opts = {}) {
  if (!env.LIQUIPEDIA_UA) return null;
  const st = (await kvGet(env, 'lp', {})) || {};
  const at = st.at || {}, fails = st.fails || {};
  const seeds = (await kvGet(env, 'lp_seeds', {})) || {};
  const since = (s) => now - (at[s.id] ? Date.parse(at[s.id]) : 0);
  const s = opts.stage
    ? STAGES.find((x) => x.id === opts.stage && x.lp)
    : STAGES.filter((x) => {
      const g = x.lp && lpGap(x, fixtures, now, seeds);
      return g && since(x) >= (fails[x.id] ? lpRetry(fails[x.id]) : g) - SLACK;
    }).sort((a, b) => (at[a.id] || '').localeCompare(at[b.id] || ''))[0];
  if (!s) return null;
  at[s.id] = iso(now);
  await kvSet(env, 'lp', { at, fails });
  let text = null, status = 0, colo = '';
  try {
    const res = await fetch(`${LP_API}?action=query&prop=revisions&rvprop=content&rvslots=main&format=json&formatversion=2&titles=${encodeURIComponent(s.lp)}`,
      { headers: { 'User-Agent': env.LIQUIPEDIA_UA, 'Accept-Encoding': 'gzip' } });
    status = res.status;
    colo = (res.headers.get('cf-ray') || '').split('-')[1] || ''; // the data centre this request left from
    const j = res.ok ? await res.json() : null;
    const rv = j && j.query && j.query.pages && j.query.pages[0] && j.query.pages[0].revisions;
    text = rv && rv[0] && rv[0].slots && rv[0].slots.main ? rv[0].slots.main.content : null;
  } catch { status = 0; }
  let updated = 0, resolved = 0, seeded = false;
  if (text) {
    const alias = (await kvGet(env, 'lp_alias', {})) || {};
    const known = Object.keys(alias).length;
    const byId = new Map(fixtures.map((f) => [f.id, f]));
    const lp = parseLpMatches(text);
    lpLearnPairs(lp, lpInStage(s, fixtures), alias);
    const stmts = [];
    for (const [id, nm] of lpMapNames(lp, lpInStage(s, fixtures), alias)) {
      const f = byId.get(id);
      if (!f || f.map_names === nm) continue;
      stmts.push(env.DB.prepare('UPDATE fixtures SET map_names = ? WHERE id = ?').bind(nm, id));
      f.map_names = nm;
      updated++;
    }
    for (const [id, r] of lpResults(lp, lpInStage(s, fixtures).filter((f) => lpStuck(f, now)), alias)) {
      stmts.push(env.DB.prepare(`UPDATE fixtures SET winner = ?, score = ?, detail = ?, maps = ?, wsrc = 'lp' WHERE id = ? AND winner IS NULL`)
        .bind(r.winner, r.score, r.detail, r.maps, id));
      Object.assign(byId.get(id), { winner: r.winner, score: r.score, detail: r.detail, maps: r.maps, wsrc: 'lp' });
      resolved++;
    }
    if (stmts.length) await env.DB.batch(stmts);
    if (Object.keys(alias).length !== known) await kvSet(env, 'lp_alias', alias);
    const order = s.type === 'swiss' ? lpSeeds(text, lpInStage(s, fixtures), alias) : null;
    if (order && JSON.stringify(order) !== JSON.stringify(seeds[s.id])) {
      seeds[s.id] = order;
      await kvSet(env, 'lp_seeds', seeds);
      seeded = true;
    }
  }
  const ok = status === 200 && text != null;
  fails[s.id] = ok ? 0 : (fails[s.id] || 0) + 1;
  await kvSet(env, 'lp', { at, fails });
  return { stage: s, ok, status, colo, updated, resolved, seeded, fails: fails[s.id] };
}

async function sync(env, { force = false } = {}) {
  const now = Date.now();
  const meta = (await kvGet(env, 'meta', {})) || {};
  meta.log = Array.isArray(meta.log) ? meta.log : [];
  // A note is made of parts, each a string or [Chinese text with {name} slots, values]. It is stored filled in Chinese
  // (note) and as the parts, which the admin page translates one by one (public/i18n.js); false parts are left out.
  const log = (ep, st, ...parts) => {
    const p = parts.filter(Boolean).map((x) => (typeof x === 'string' ? [x] : x));
    const note = p.map(([text, v]) => (v ? text.replace(/\{(\w+)\}/g, (m, k) => (k in v ? String(v[k]) : m)) : text)).join('');
    meta.log.unshift({ t: iso(Date.now()), ep, st, note, parts: p });
    if (meta.log.length > 80) meta.log.length = 80;
  };
  let changed = false;

  // 1) quota of every key (unmetered endpoint, checked every ACCOUNT_GAP; spend() counts this Worker's requests in
  // between). Usage today is counted per key, so adding or swapping a key does not distort the day's count. A key
  // whose /account call fails keeps its last known numbers.
  const today = iso(now).slice(0, 10);
  const newDay = meta.day !== today;
  meta.day = today;
  const checkAccount = force || newDay || !meta.accountAt || now - Date.parse(meta.accountAt) >= ACCOUNT_GAP - SLACK;
  if (checkAccount) meta.accountAt = iso(now);
  const prevKeys = meta.keys || {};
  meta.keys = {};
  const keys = await apiKeys(env);
  const quotas = [];
  for (const [i, key] of keys.entries()) {
    const tag = key.slice(0, 8);
    let q = prevKeys[tag] ? { ...prevKeys[tag] } : null;
    if (checkAccount || !q) {
      const acct = await api(key, '/account', {});
      const subs = acct.status === 200 && acct.json ? acct.json.subscriptions || [] : [];
      const s = subs.find((x) => x.is_active) || subs[0];
      if (s) q = { ...q, used: s.request_count, limit: s.request_limit, at: iso(now) };
      else log('account', acct.status, ['金鑰 {n}', { n: i + 1 }]);
    }
    if (q) {
      if (newDay || q.dayStartUsed == null || q.used < q.dayStartUsed) q.dayStartUsed = q.used;
      meta.keys[tag] = q;
    }
    quotas.push(q || { used: 0, limit: 0, dayStartUsed: 0 });
  }
  const sum = (f) => quotas.reduce((a, q) => a + f(q), 0);
  const remaining = sum((q) => Math.max(0, q.limit - q.used));
  const usedToday = sum((q) => Math.max(0, q.used - q.dayStartUsed));
  delete meta.dayStartUsed;
  const left = quotas.map((q) => Math.max(0, q.limit - q.used - KEY_MARGIN));
  const usable = left.reduce((a, b) => a + b, 0);
  const allowance = allowanceForToday(now, remaining + usedToday);
  let budget = force ? usable : Math.max(0, Math.min(usable, allowance - usedToday));
  // Returns the key to bill the next request to (the one with the most requests left, so every key runs down
  // evenly), or null when today's budget is spent.
  // Keys added on the admin page go first: the next request uses the one of them with the most left (so they run
  // down evenly), and the Worker secrets only take over, again most-left first, once every added key is spent.
  const secretSet = new Set(secretKeys(env));
  const tier = keys.map((k) => (secretSet.has(k) ? 1 : 0));
  const pickKey = (arr) => arr.reduce((best, n, k) => (n > 0
    && (best < 0 || tier[k] < tier[best] || (tier[k] === tier[best] && n > arr[best])) ? k : best), -1);
  const spend = () => {
    const i = pickKey(left);
    if (budget <= 0 || i < 0) return null;
    budget--; left[i]--;
    quotas[i].used++; // until the next /account check (quotas[i] is meta.keys[tag])
    return keys[i];
  };
  // unmetered calls (historical odds) follow the same order, among keys with quota left, in case a used-up key is refused
  const freeKey = keys[Math.max(0, pickKey(quotas.map((q) => q.limit - q.used)))];

  const fixtures = (await env.DB.prepare('SELECT * FROM fixtures').all()).results;
  const byId = new Map(fixtures.map((f) => [f.id, f]));
  const startMs = (f) => Date.parse(f.start_time);
  const live = now < EVENT_END;
  const liveMap = (await kvGet(env, 'live', {})) || {};
  const speed = force ? MAX_SPEED : pickSpeed(now, fixtures, budget);
  const P = paceFor(speed);
  meta.speed = Math.round(speed * 10) / 10;
  const elapsed = (since, gap) => since >= gap - SLACK;
  const unresolved = fixtures.filter((f) => f.status !== 3 && !f.winner && startMs(f) < now);
  const due = unresolved.filter((f) => now - startMs(f) > P.fxDue && now - startMs(f) < 8 * HOUR);
  const upcoming = () => fixtures.filter((f) => f.status === 0 && startMs(f) > now);
  // A round announced only in part: a stage whose match count sits between the round totals (Swiss rounds have 8,
  // 8, 8, 6 and 3 matches, the playoffs 4, 2 and 1) is still getting pairings, so it is polled like a wait for them.
  const partialRound = STAGES.some((s) => {
    const n = fixtures.filter((f) => !dropped(f) && f.start_time >= s.from && f.start_time < s.to).length;
    return n > 0 && now < Date.parse(s.to) && !ROUND_TOTALS[s.type].includes(n);
  });
  const awaiting = partialRound || (!unresolved.some((f) => now - startMs(f) < 8 * HOUR) && upcoming().length === 0);
  const sinceFx = now - (meta.lastFixtures ? Date.parse(meta.lastFixtures) : 0);

  // 2) fixtures list: new pairings, status changes
  let wantFx = force;
  if (!force && live) {
    if (due.length && elapsed(sinceFx, P.fxGap)) wantFx = true;
    else if (awaiting && elapsed(sinceFx, Math.min(meta.awaitBackoff || P.awaitGap, 6 * HOUR))) wantFx = true;
    // start times still move a few hours ahead: within 6 h of a start the list is read at the odds6h pace
    else if (upcoming().some((f) => startMs(f) - now < 6 * HOUR) && elapsed(sinceFx, P.odds6h)) wantFx = true;
    else if (elapsed(sinceFx, 6 * HOUR)) wantFx = true;
  }
  const fxKey = wantFx && spend();
  if (fxKey) {
    const r = await api(fxKey, '/fixtures', { tournamentId: TOURNAMENT_ID });
    log('fixtures', r.status, Array.isArray(r.json) && ['{n} 場', { n: r.json.length }]);
    if (r.status === 200 && Array.isArray(r.json)) {
      meta.lastFixtures = iso(now);
      const stmts = [];
      let added = 0;
      for (const raw of r.json) {
        const row = fixtureRow(raw);
        const old = byId.get(row.id);
        if (old && old.status === row.status && old.start_time === row.start_time && old.p1 === row.p1 && old.p2 === row.p2 && old.true_start === row.true_start && (old.true_end || null) === row.true_end) continue;
        if (!old) added++;
        stmts.push(env.DB.prepare(
          `INSERT INTO fixtures (id, p1, p2, p1_id, p2_id, start_time, true_start, true_end, status, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET p1 = COALESCE(excluded.p1, fixtures.p1), p2 = COALESCE(excluded.p2, fixtures.p2),
             p1_id = excluded.p1_id, p2_id = excluded.p2_id, start_time = excluded.start_time, true_start = excluded.true_start,
             true_end = COALESCE(excluded.true_end, fixtures.true_end), status = excluded.status, updated_at = excluded.updated_at`,
        ).bind(row.id, row.p1, row.p2, row.p1_id, row.p2_id, row.start_time, row.true_start, row.true_end, row.status, iso(now)));
        if (old) Object.assign(old, { ...row, p1: row.p1 || old.p1, p2: row.p2 || old.p2 });
        else { const f = { ...row, winner: null, hist_tries: 0, score_tries: 0 }; fixtures.push(f); byId.set(f.id, f); }
      }
      if (stmts.length) { await env.DB.batch(stmts); changed = true; }
      meta.awaitBackoff = added || !awaiting ? P.awaitGap : Math.min(6 * HOUR, (meta.awaitBackoff || P.awaitGap) * 2);
    }
  }

  // 3) winners from scores (only matches that are over and have no winner yet)
  // A finished fixture's result can lag behind its maps (Aurora vs 1win, 2026-12-02: reported over at 0:1 while the
  // live polls had already seen 1win take Map 2, a 2:0). A score counts only when the winner has the maps a stage of
  // best-of-threes needs (Stage 3, the playoffs: at least 2) and it covers every map the live polls saw played or in
  // progress; otherwise the try is spent and the score asked again, and once the tries run out the match is stuck
  // and Liquipedia fills it in (lpStep).
  const stageAt = (f) => STAGES.find((s) => startMs(f) >= Date.parse(s.from) && startMs(f) < Date.parse(s.to));
  const fullScore = (f, sc) => {
    const s = stageAt(f);
    const need = s && (s.allBo3 || s.type === 'playoffs') ? 2 : 1;
    const lv = liveMap[f.id];
    const seen = lv && lv.s1 != null ? lv.s1 + lv.s2 + (lv.r1 + lv.r2 > 0 ? 1 : 0) : 0;
    return Math.max(sc.s1, sc.s2) >= need && sc.s1 + sc.s2 >= seen;
  };
  const scoreCands = fixtures
    .filter((f) => f.status !== 3 && !f.winner && startMs(f) < now && scoreIsFinal(f.status, f.start_time, now)
      && (f.score_tries || 0) < (f.status === 2 ? Math.round(HOUR / P.finalGap) : 3)
      && (!f.score_tried_at || elapsed(now - Date.parse(f.score_tried_at), f.status === 2 ? P.finalGap : 3 * HOUR)))
    .sort((a, b) => (b.status === 2) - (a.status === 2) || startMs(b) - startMs(a));
  for (const f of scoreCands.slice(0, force ? 12 : 6)) {
    const key = spend();
    if (!key) break;
    await sleep(1100);
    const r = await api(key, '/scores', { fixtureId: f.id });
    const sc = r.status === 200 ? parseScores(r.json) : null;
    const partial = !!(sc && sc.winner && !fullScore(f, sc));
    if (sc && sc.winner && !partial) {
      await env.DB.prepare(`UPDATE fixtures SET winner = ?, score = ?, detail = ?, maps = ?, wsrc = 'api', score_tries = COALESCE(score_tries, 0) + 1, score_tried_at = ?
        WHERE id = ? AND (wsrc IS NULL OR wsrc = 'api')`).bind(sc.winner, `${sc.s1}:${sc.s2}`, sc.detail, sc.mapScores, iso(now), f.id).run();
      f.winner = sc.winner;
      changed = true;
    } else {
      await env.DB.prepare('UPDATE fixtures SET score_tries = COALESCE(score_tries, 0) + 1, score_tried_at = ? WHERE id = ?').bind(iso(now), f.id).run();
    }
    log('scores', r.status, `${f.p1} vs ${f.p2}${sc ? ` ${sc.s1}:${sc.s2}` : ''}`, partial && '（比分不完整，稍後再查）');
  }

  // 4) pre-match odds for upcoming fixtures (one request covers the whole tournament)
  const soon = upcoming().filter((f) => startMs(f) - now < 36 * HOUR);
  const sinceOdds = now - (meta.lastOdds ? Date.parse(meta.lastOdds) : 0);
  const missing = soon.some((f) => !f.o1);
  const within6h = soon.some((f) => startMs(f) - now < 6 * HOUR);
  const wantOdds = soon.length > 0 && (force
    || (missing && elapsed(sinceOdds, P.oddsMissing))
    || (within6h && elapsed(sinceOdds, P.odds6h))
    || elapsed(sinceOdds, 4 * HOUR));
  const oddsKey = wantOdds && spend();
  if (oddsKey) {
    const r = await api(oddsKey, '/odds-by-tournaments', { tournamentIds: TOURNAMENT_ID, bookmaker: ODDS_BOOK });
    meta.lastOdds = iso(now);
    const list = r.status === 200 ? (Array.isArray(r.json) ? r.json : [r.json]) : [];
    let n = 0;
    const stmts = [];
    for (const raw of list) {
      const f = byId.get(String(raw && raw.fixtureId));
      const o = oddsFromTournamentFixture(raw, ODDS_BOOK);
      if (!f || !o || f.odds_kind === 'closing' || startMs(f) <= now) continue;
      if (f.o1 === o.o1 && f.o2 === o.o2) continue;
      stmts.push(env.DB.prepare(`UPDATE fixtures SET o1 = ?, o2 = ?, odds_at = ?, odds_book = ?, odds_kind = 'latest' WHERE id = ?`)
        .bind(o.o1, o.o2, o.at, o.book, f.id));
      stmts.push(oddsHistStmt(env, f.id, o.at, o.o1, o.o2, 'latest'));
      Object.assign(f, { o1: o.o1, o2: o.o2 });
      n++;
    }
    if (stmts.length) { await env.DB.batch(stmts); changed = true; }
    log('odds', r.status, ['更新 {n} 場', { n }]);
  }

  // 4b) live map and round scores of matches in progress; the simulation turns them into in-play win chances
  let liveDirty = false;
  for (const id of Object.keys(liveMap)) {
    const f = byId.get(id);
    if (!f || f.winner || f.status === 3 || now - Date.parse(f.true_start || f.start_time) > 8 * HOUR) { delete liveMap[id]; liveDirty = true; }
  }
  const realStart = (f) => Date.parse(f.true_start || f.start_time);
  const liveCands = fixtures
    .filter((f) => f.status !== 2 && f.status !== 3 && !f.winner && now >= realStart(f) && now - realStart(f) < LIVE_WINDOW
      && (!liveMap[f.id] || elapsed(now - Date.parse(liveMap[f.id].tried), P.liveGap)))
    .sort((a, b) => ((liveMap[a.id] && liveMap[a.id].tried) || '').localeCompare((liveMap[b.id] && liveMap[b.id].tried) || ''));
  for (const f of liveCands.slice(0, 4)) {
    const key = budget > LIVE_RESERVE && spend();
    if (!key) break;
    await sleep(1100);
    const r = await api(key, '/scores', { fixtureId: f.id });
    const lv = r.status === 200 ? parseLive(r.json) : null;
    const prev = liveMap[f.id] || {};
    liveMap[f.id] = Object.assign(lv ? { ...lv } : { s1: prev.s1 ?? null, s2: prev.s2, r1: prev.r1, r2: prev.r2, maps: prev.maps ?? null, at: prev.at }, { tried: iso(now) });
    liveDirty = true;
    if (lv) {
      changed = true;
      await env.DB.prepare('INSERT OR IGNORE INTO live_hist (fixture_id, at, s1, s2, r1, r2) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(f.id, lv.at || iso(now), lv.s1, lv.s2, lv.r1, lv.r2).run();
    }
    log('live', r.status, `${f.p1} vs ${f.p2}`, lv && [' 地圖 {s1}:{s2} 回合 {r1}:{r2}', { s1: lv.s1, s2: lv.s2, r1: lv.r1, r2: lv.r2 }]);
  }
  if (liveDirty) await kvSet(env, 'live', liveMap);

  // 5) closing odds of finished fixtures (free endpoint, 5 s rate limit)
  const histDue = force || !meta.lastHist || now - Date.parse(meta.lastHist) >= HIST_GAP - SLACK;
  const histCands = histDue ? fixtures.filter((f) => f.status === 2 && f.odds_kind !== 'closing' && (f.hist_tries || 0) < 3).slice(0, 2) : [];
  if (histCands.length) meta.lastHist = iso(now);
  for (const f of histCands) {
    const parts = [];
    for (const oid of [171, 172]) {
      await sleep(5300);
      const r = await api(freeKey, '/historical-odds', { fixtureId: f.id, bookmakers: 'pinnacle,bet365,1xbet', outcomeId: oid });
      if (r.status === 200 && r.json) parts.push(r.json);
    }
    const c = closingFromHistorical(parts, f.true_start || f.start_time);
    if (c) {
      await env.DB.batch([
        env.DB.prepare(`UPDATE fixtures SET o1 = ?, o2 = ?, odds_at = ?, odds_book = ?, odds_kind = 'closing', hist_tries = COALESCE(hist_tries, 0) + 1 WHERE id = ?`)
          .bind(c.o1, c.o2, c.at, c.book, f.id),
        oddsHistStmt(env, f.id, c.at, c.o1, c.o2, 'closing'),
      ]);
      changed = true;
    } else {
      await env.DB.prepare('UPDATE fixtures SET hist_tries = COALESCE(hist_tries, 0) + 1 WHERE id = ?').bind(f.id).run();
    }
    log('closing', c ? 200 : 404, `${f.p1} vs ${f.p2}${c ? ` ${c.book} ${c.o1}/${c.o2}` : ''}`);
  }

  // 6) map names from Liquipedia (lpStep: at most one stage page per run)
  delete meta.lpAt; // moved to kv 'lp'
  if (live) {
    const r = await lpStep(env, now, fixtures);
    if (r) {
      if (r.updated || r.resolved || r.seeded) changed = true;
      const wait = r.fails ? Math.round(lpRetry(r.fails) / MIN) : 0;
      log('liquipedia', r.status, r.stage.name, r.colo && ['（{c}）', { c: r.colo }],
        r.ok ? [' 更新 {n} 場地圖名稱', { n: r.updated }] : ['，{n} 分鐘後再試', { n: wait }],
        r.ok && r.resolved && ['、補 {n} 場結果', { n: r.resolved }], r.ok && r.seeded && '、更新種子順序');
    }
  }

  meta.lastRun = iso(now);
  meta.budgetLeftToday = budget;
  meta.quota = {
    used: sum((q) => q.used), limit: sum((q) => q.limit), at: meta.accountAt, keys: quotas.map((q) => ({ used: q.used, limit: q.limit })),
  };
  meta.pace = { fxGap: Math.round((P.fxGap / MIN) * 10) / 10, liveGap: Math.round((P.liveGap / MIN) * 10) / 10 };
  await kvSet(env, 'meta', meta);
  if (changed || force || (await kvRaw(env, 'state_cfg')) !== CONFIG_SIG) await rebuildState(env);
  return { changed, budgetLeftToday: budget, quota: meta.quota, log: meta.log.slice(0, 15) };
}

// ---------- team logos (128px PNG, URL carries a version so it can be cached forever) ----------
// ---------- the site's own picks (網站最佳預測) ----------
// Each stage gets the site's best picks (the page's 推薦作業) as a reference entry under the reserved name SITE_ENTRY,
// added by the cron: in the last SITE_LEAD before the stage's first match, from the state then; or, if that was
// missed, after it from what was known at that first match (prices up to then from odds_hist, no results; see
// SimCore.stateAt), which makes its updated_at later than the first match (the page says it was worked out again).
// Only while the stage is on (before its `to`), so stages already over are left as they are. The playoffs are worked
// out exactly; a Swiss stage from SITE_N runs, which the free plan's CPU time allows. An invocation that runs over is
// cut off, so each stage gets SITE_TRIES tries (counted in kv 'site_pick' before the work), each with a quarter of
// the runs of the last. Its PIN is random and never shown: the admin edits or deletes it with the admin password.
const SITE_LEAD = 30 * MIN;
const SITE_N = 4000;
const SITE_TRIES = 3;
async function siteEntryStep(env, now) {
  // one small read a minute once every stage on has its entry
  const on = STAGES.filter((s) => now < Date.parse(s.to) && now >= Date.parse(s.from) - SITE_LEAD);
  if (!on.length) return null;
  const have = await env.DB.prepare('SELECT stage FROM entries WHERE name = ?').bind(SITE_ENTRY).all();
  const done = new Set(have.results.map((r) => r.stage));
  const open = on.filter((s) => !done.has(s.id));
  if (!open.length) return null;
  const fx = await env.DB.prepare('SELECT start_time, status, winner FROM fixtures WHERE p1 IS NOT NULL AND p2 IS NOT NULL').all();
  const firstOf = (s) => Math.min(...fx.results.filter((f) => !dropped(f) && f.start_time >= s.from && f.start_time < s.to).map((f) => Date.parse(f.start_time)));
  const due = open.filter((s) => now >= firstOf(s) - SITE_LEAD);
  if (!due.length) return null;
  const tries = (await kvGet(env, 'site_pick', {})) || {};
  const s = due.find((x) => (tries[x.id] || 0) < SITE_TRIES);
  if (!s) return null;
  const first = firstOf(s);
  const n = tries[s.id] || 0;
  tries[s.id] = n + 1;
  await kvSet(env, 'site_pick', tries);
  const state = JSON.parse((await kvRaw(env, 'state')) || 'null');
  let hist = null;
  if (now >= first) {
    const o = await env.DB.prepare('SELECT fixture_id, at, o1, o2 FROM odds_hist WHERE at <= ? ORDER BY fixture_id, at').bind(iso(first)).all();
    hist = { odds: o.results.map((r) => [r.fixture_id, r.at, r.o1, r.o2]) };
  }
  const out = state && SimCore.siteSuggest(state, s.id, Math.min(now, first), hist, SITE_N >> (2 * n));
  if (!out) { // not ready (pairings still coming in): not a try
    tries[s.id] = n;
    await kvSet(env, 'site_pick', tries);
    return null;
  }
  const pin = await makePin(crypto.randomUUID());
  const at = iso(now);
  const r = await env.DB.prepare('INSERT OR IGNORE INTO entries (id, stage, name, picks, pin, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(crypto.randomUUID(), s.id, SITE_ENTRY, JSON.stringify(out.picks), pin, at, at).run();
  const meta = (await kvGet(env, 'meta', {})) || {};
  meta.log = Array.isArray(meta.log) ? meta.log : [];
  const parts = [['網站最佳預測：{s}', { s: s.name }], now >= first ? ['（用開賽前的資料重建）'] : null, [' 通過機率 {p}%', { p: (out.r.pPass * 100).toFixed(1) }]].filter(Boolean);
  meta.log.unshift({ t: at, ep: 'site', st: 200, note: parts.map(([text, v]) => (v ? text.replace(/\{(\w+)\}/g, (m, k) => String(v[k])) : text)).join(''), parts });
  if (meta.log.length > 80) meta.log.length = 80;
  await kvSet(env, 'meta', meta);
  if (r.meta && r.meta.changes) await rebuildState(env);
  return { stage: s.id, picks: out.picks };
}

async function serveLogo(env, key) {
  const r = await env.DB.prepare('SELECT data FROM logos WHERE k = ?').bind(key).first();
  if (!r) return new Response('not found', { status: 404, headers: SECURITY_HEADERS });
  const bin = Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0));
  return new Response(bin, {
    headers: { 'content-type': 'image/png', 'cache-control': 'public, max-age=31536000, immutable', ...SECURITY_HEADERS },
  });
}

// ---------- admin ----------
async function adminRoute(req, env, path) {
  const auth = await adminAuth(req, env);
  if (auth === 'locked') return fail(429, '密碼錯太多次，請一小時後再試', 'locked');
  if (auth !== 'ok') return fail(403, '管理員密碼錯誤', 'admin');
  if (path === '/api/admin/check') return json({ ok: true });
  if (path === '/api/admin/meta') return json(await kvGet(env, 'meta', {}));
  if (path === '/api/admin/sync' && req.method === 'POST') return json(await sync(env, { force: true }));
  if (path === '/api/admin/lp-sync' && req.method === 'POST') {
    // Liquipedia now (map names, results of stuck matches), for every stage lpGap finds worth reading. Runs in the
    // data centre next to the admin, a second route when the cron's requests are throttled. Stage pages 2.1 s apart
    // (Liquipedia: ≤ 1 / 2 s).
    if (!env.LIQUIPEDIA_UA) return fail(400, '沒有設定 LIQUIPEDIA_UA');
    const now = Date.now();
    const fixtures = (await env.DB.prepare('SELECT * FROM fixtures').all()).results;
    const out = [];
    const seeds = (await kvGet(env, 'lp_seeds', {})) || {};
    for (const s of STAGES.filter((x) => x.lp && lpGap(x, fixtures, now, seeds))) {
      if (out.length) await sleep(2100);
      const r = await lpStep(env, now, fixtures, { stage: s.id });
      out.push({ stage: s.name, ok: r.ok, status: r.status, colo: r.colo, updated: r.updated, resolved: r.resolved, seeded: r.seeded });
    }
    if (out.some((r) => r.updated || r.resolved || r.seeded)) await rebuildState(env);
    return json({ results: out });
  }
  if (path === '/api/admin/keys' && req.method === 'GET') {
    const meta = await kvGet(env, 'meta', {});
    const secrets = secretKeys(env);
    const off = await keysOff(env);
    const removed = (await env.DB.prepare('SELECT k, removed_at FROM api_keys WHERE removed_at IS NOT NULL ORDER BY added_at').all()).results
      .filter((r) => !secrets.includes(r.k));
    const q = (k) => (meta.keys && meta.keys[keyTag(k)]) || {};
    return json({
      keys: (await apiKeys(env)).map((k) => ({ id: keyTag(k), shown: keyShown(k), src: secrets.includes(k) ? 'secret' : 'admin', used: q(k).used, limit: q(k).limit })),
      removed: [
        ...secrets.filter((k) => off[keyTag(k)]).map((k) => ({ id: keyTag(k), shown: keyShown(k), src: 'secret', at: off[keyTag(k)] })),
        ...removed.map((r) => ({ id: keyTag(r.k), shown: keyShown(r.k), src: 'admin', at: r.removed_at })),
      ],
    });
  }
  if (path === '/api/admin/keys' && req.method === 'POST') {
    // {add: key} checks the key with OddsPapi's free /account call first; {remove: id} / {restore: id} only switch
    // a key off or on again, so a key is never lost: an added key in api_keys, a Worker secret in kv 'keys_off'.
    const b = await readJson(req);
    if (!b) return fail(400, '格式錯誤');
    if (typeof b.add === 'string') {
      const k = b.add.trim().toLowerCase();
      if (!KEY_RE.test(k)) return fail(400, '金鑰格式不對，應該像 xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx');
      if (secretKeys(env).includes(k) && (await keysOff(env))[keyTag(k)]) return fail(409, '這把金鑰已經設定成 Worker secret，目前停用中，按「恢復」就能再用');
      if ((await apiKeys(env)).includes(k)) return fail(409, '這把金鑰已經在使用中');
      const acct = await api(k, '/account', {});
      const subs = acct.status === 200 && acct.json ? acct.json.subscriptions || [] : [];
      const sub = subs.find((x) => x.is_active) || subs[0];
      if (!sub) return acct.status ? fail(400, 'OddsPapi 不接受這把金鑰', null, `HTTP ${acct.status}`) : fail(400, '連不上 OddsPapi，請稍後再試');
      await env.DB.prepare('INSERT INTO api_keys (k, added_at) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET removed_at = NULL')
        .bind(k, iso(Date.now())).run();
      return json({ ok: true, shown: keyShown(k), used: sub.request_count, limit: sub.request_limit });
    }
    const id = typeof b.remove === 'string' ? b.remove : typeof b.restore === 'string' ? b.restore : '';
    if (!/^[0-9a-f]{8}$/.test(id)) return fail(400, '格式錯誤');
    // without any key the sync stops altogether, so the last one in use stays on
    if (b.remove && (await apiKeys(env)).filter((k) => keyTag(k) !== id).length === 0) return fail(409, '至少要留一把金鑰在使用中');
    if (secretKeys(env).some((k) => keyTag(k) === id)) {
      const off = await keysOff(env);
      if (!b.remove === !off[id]) return fail(404, b.remove ? '這把金鑰已經停用了' : '這把金鑰沒有停用');
      if (b.remove) off[id] = iso(Date.now()); else delete off[id];
      await kvSet(env, 'keys_off', off);
      return json({ ok: true });
    }
    const r = await env.DB.prepare(`UPDATE api_keys SET removed_at = ? WHERE substr(k, 1, 8) = ? AND removed_at IS ${b.remove ? 'NULL' : 'NOT NULL'}`)
      .bind(b.remove ? iso(Date.now()) : null, id).run();
    if (!r.meta.changes) return fail(404, '找不到這把金鑰');
    return json({ ok: true });
  }
  if (path === '/api/admin/result' && req.method === 'POST') {
    const b = await readJson(req);
    if (!b || typeof b.id !== 'string') return fail(400, '格式錯誤');
    if (b.winner === 1 || b.winner === 2) {
      await env.DB.prepare(`UPDATE fixtures SET winner = ?, wsrc = 'admin' WHERE id = ?`).bind(b.winner, b.id).run();
    } else {
      await env.DB.prepare('UPDATE fixtures SET winner = NULL, wsrc = NULL, score = NULL, detail = NULL, maps = NULL, score_tries = 0, score_tried_at = NULL WHERE id = ?').bind(b.id).run();
    }
    await rebuildState(env);
    return json({ ok: true });
  }
  if (path === '/api/admin/logo' && req.method === 'POST') {
    const b = await readJson(req, 512 * 1024);
    if (!b || typeof b.key !== 'string' || !/^[a-z0-9]{1,40}$/.test(b.key)) return fail(400, '隊伍代號格式錯誤');
    if (b.png == null) {
      await env.DB.prepare('DELETE FROM logos WHERE k = ?').bind(b.key).run();
    } else {
      if (typeof b.png !== 'string' || b.png.length > 400000 || !b.png.startsWith('iVBORw0KGgo')) return fail(400, '圖片必須是 PNG，且小於 300KB');
      await env.DB.prepare('INSERT INTO logos (k, data, updated_at) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at')
        .bind(b.key, b.png, new Date().toISOString()).run();
    }
    await rebuildState(env);
    return json({ ok: true });
  }
  if (path === '/api/admin/overrides' && req.method === 'POST') {
    const b = await readJson(req);
    if (!b || typeof b !== 'object') return fail(400, '格式錯誤');
    const cur = await kvGet(env, 'overrides', {});
    if (b.seeds && typeof b.seeds === 'object') {
      cur.seeds = cur.seeds || {};
      for (const [k, v] of Object.entries(b.seeds)) {
        if (!STAGES.some((x) => x.id === k)) continue;
        if (Array.isArray(v) && v.length) cur.seeds[k] = v.map((t) => String(t).slice(0, 40)).slice(0, 16);
        else delete cur.seeds[k];
      }
    }
    if ('bracket' in b) {
      if (Array.isArray(b.bracket) && b.bracket.length === 4) cur.bracket = b.bracket.map((t) => String(t).slice(0, 80));
      else delete cur.bracket;
    }
    await kvSet(env, 'overrides', cur);
    await rebuildState(env);
    return json({ ok: true, overrides: cur });
  }
  return fail(404, 'not found');
}

// Static files never reach this code (they are served before the Worker runs, with public/_headers).
async function route(req, env, url) {
  const path = url.pathname;
  const write = req.method !== 'GET' && req.method !== 'HEAD';
  if (path.startsWith('/api/')) {
    const ip = clientIp(req);
    if (!(await burstOk(write ? env.WRITE_LIMIT : env.READ_LIMIT, ip))) return fail(429, '請求太頻繁，請稍後再試', 'slow_down');
    if (write && crossSite(req, url)) return fail(403, '不接受跨站請求', 'cross_site');
  }
  if (path === '/api/state' && req.method === 'GET') return getState(env, req, url.searchParams.get('v'));
  if (path === '/api/history' && req.method === 'GET') return getHistory(env);
  if (path === '/api/entries' && req.method === 'POST') return createEntry(req, env);
  const m = path.match(/^\/api\/entries\/([0-9a-f-]{36})$/);
  if (m && req.method === 'PUT') return updateEntry(req, env, m[1]);
  if (m && req.method === 'DELETE') return deleteEntry(req, env, m[1]);
  if (path.startsWith('/api/admin/')) return adminRoute(req, env, path);
  const lm = path.match(/^\/logos\/([a-z0-9]{1,40})\.png$/);
  if (lm && req.method === 'GET') return serveLogo(env, lm[1]);
  if (path.startsWith('/api/')) return fail(404, 'not found', 'not_found');
  return env.ASSETS.fetch(req);
}

export default {
  async fetch(req, env) {
    try {
      return await route(req, env, new URL(req.url));
    } catch (e) {
      console.error(e);
      return fail(500, '伺服器錯誤', 'server');
    }
  },
  async scheduled(_event, env, ctx) {
    // the site's own picks only after the sync, whose work is then saved even if this one runs out of CPU time
    ctx.waitUntil(sync(env).catch((e) => console.error('sync failed', e))
      .then(() => siteEntryStep(env, Date.now())).catch((e) => console.error('site entry failed', e)));
    ctx.waitUntil(sweep(env).catch(() => {}));
  },
};
