'use strict';
(() => {
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const _t = (zh, vars) => I18N.t(zh, vars); // public/i18n.js
  const recText = (r) => `${r[0]}${I18N.lang === 'en' ? '-' : ':'}${r[1]}`; // a Swiss record: 1:2 in Chinese, 1-2 in English
  // Rounding never turns a chance that isn't certain into 100% or 0%: 99.6% shows as >99%, 0.04% as <0.1%.
  // open: the outcome is still undecided, so even a simulated 1 or 0 (every run alike) only means very likely.
  const pct = (p, d = 1, open = false) => {
    if (p == null) return '—';
    const f = 10 ** d, k = Math.round(p * 100 * f);
    if (k >= 100 * f && (p < 1 || open)) return `>${(100 - 1 / f).toFixed(d)}%`;
    if (k <= 0 && (p > 0 || open)) return `<${(1 / f).toFixed(d)}%`;
    return `${(k / f).toFixed(d)}%`;
  };
  // A match's chances as two whole percents that add up to 100. Until a side has won it is never 100:0, so 99.6% is 99:1.
  const ratio = (p) => {
    let a = Math.round(p * 100);
    if (p > 0 && p < 1) a = Math.min(99, Math.max(1, a));
    return [a, 100 - a];
  };
  const N_SIMS = 1000000; // runs per pass
  const N_QUICK = 10000; // the first pass when the page opens, shown at once until the first 1,000,000-run pass is done
  const N_HIST = 6000; // runs per step of the pass-chance replay (the trend chart)
  const POLL_MS = 60000;
  const CATS = ['w30', 'adv', 'l03'];
  const LIMITS = { w30: 2, adv: 6, l03: 2 };
  const BOX_HEAD = { w30: '3:0 · 晉級', adv: '3:1 3:2 · 晉級', l03: '0:3 · 淘汰' };
  const CAT_SHORT = { w30: '3:0', adv: '晉級', l03: '0:3' };

  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage unavailable */ } },
  };
  const myIds = () => Object.keys(store.get('pins', {}));

  const app = {
    state: null, sync: null, v: 0, res: null, tab: null,
    mode: 'view', viewId: {}, drafts: {}, edit: null, selTeam: null, draftEval: null, evalSeq: 0,
    formName: store.get('myName', ''), formPin: '', simBusy: false, error: null,
    showActual: store.get('showActual', false),
    // whom the trend chart compares with, by name (kept across stages and visits): null = the site's picks, '' = no one
    trendCmp: store.get('trendCmp', null),
  };

  // ---------- simulation: two Web Workers taking turns, with a main-thread fallback (?inline forces it) ----------
  // Every pass runs N_SIMS times and nothing of it shows until it is done. A new pass goes to the idle worker; the one
  // that holds the displayed result keeps its samples for drag-and-drop evaluation, suggestions and the trend replay,
  // so a pass in progress never blocks them.
  const workers = [];
  if (!/[?&]inline\b/.test(location.search) && typeof Worker !== 'undefined') {
    for (let i = 0; i < 2; i++) {
      try {
        const w = { worker: new Worker('sim-worker.js'), pending: new Map(), seq: 0, dead: false };
        w.worker.onmessage = (e) => { const f = w.pending.get(e.data.id); if (f) { w.pending.delete(e.data.id); f(e.data); } };
        w.worker.onerror = (e) => {
          console.error('worker failed', e);
          w.dead = true;
          for (const f of w.pending.values()) f({ type: 'error', error: 'worker failed' });
          w.pending.clear();
        };
        workers.push(w);
      } catch { /* no worker: the main thread runs it */ }
    }
  }
  const liveWorkers = () => workers.filter((w) => !w.dead);
  let shownWorker = null; // the worker holding the samples of the displayed result
  let inlineCache = {};
  let inlineLast = null;
  function loadCore() {
    return new Promise((resolve, reject) => {
      if (window.SimCore) { resolve(); return; }
      const s = document.createElement('script');
      s.src = 'sim-core.js';
      s.onload = () => resolve();
      s.onerror = reject;
      document.head.appendChild(s);
    });
  }
  async function askInline(msg) {
    await loadCore();
    const SC = window.SimCore;
    try {
      if (msg.type === 'run') {
        const { result, cache } = SC.runAll(msg.state, msg.N);
        inlineCache = cache;
        inlineLast = result;
        return { type: 'result', result };
      }
      if (msg.type === 'rescore') {
        if (!inlineLast) return { type: 'error', error: 'no run to rescore' };
        inlineLast = SC.rescoreEntries(msg.state, inlineCache, inlineLast);
        return { type: 'result', result: inlineLast };
      }
      if (msg.type === 'history') return { type: 'history', h: SC.stageHistory(msg.state, msg.stage, msg.N, msg.hist) };
      const C = inlineCache[msg.stage];
      if (msg.type === 'eval') return { type: 'eval', r: C ? (C.S ? SC.evalSwiss(C, msg.picks) : SC.evalPO(C, msg.picks)) : null };
      if (msg.type === 'suggest') return { type: 'suggest', picks: C ? (C.S ? SC.suggestSwiss(C) : SC.suggestPO(C, msg.k)) : null };
    } catch (err) {
      return { type: 'error', error: String((err && err.stack) || err) };
    }
    return { type: 'error', error: 'unknown message' };
  }
  const askOn = (w, msg) => (w && !w.dead
    ? new Promise((resolve) => { const id = ++w.seq; w.pending.set(id, resolve); w.worker.postMessage(Object.assign({ id }, msg)); })
    : askInline(msg));
  // evaluation, suggestions and the trend replay use the worker with the displayed result
  const ask = (msg) => askOn(shownWorker && !shownWorker.dead ? shownWorker : liveWorkers()[0], msg);

  // ---------- team badges (abbreviation + colour; not official logos) ----------
  const ABBR = {
    'Natus Vincere': 'NAVI', 'Ninjas in Pyjamas': 'NIP', 'The MongolZ': 'MGLZ', '100 Thieves': '100T', 'Team Liquid': 'TL',
    'Eternal Fire': 'EF', 'FUT Esports': 'FUT', 'Nemiga Gaming': 'NMG', 'G2 Esports': 'G2', 'Lynn Vision': 'LVG', '9z Team': '9Z',
    'Chinggis Warriors': 'CHG', 'DENDELE CS': 'DDL', 'BC.Game': 'BCG', Heroic: 'HERO', PARIVISION: 'PARI', FlyQuest: 'FLY',
    Wildcard: 'WC', Imperial: 'IMP', Astralis: 'AST', MIBR: 'MIBR', M80: 'M80', '1win': '1WIN', FaZe: 'FAZE', Vitality: 'VIT',
    'Team Vitality': 'VIT', MOUZ: 'MOUZ', 'Team Spirit': 'SPRT', Spirit: 'SPRT', Aurora: 'AUR', Falcons: 'FLC', 'Team Falcons': 'FLC',
    'paiN Gaming': 'PAIN', 'Virtus.pro': 'VP', GamerLegion: 'GL', '3DMAX': '3DM', B8: 'B8', TYLOO: 'TYL', Legacy: 'LGC',
    Complexity: 'COL', Cloud9: 'C9', BIG: 'BIG', Fnatic: 'FNC', OG: 'OG', SAW: 'SAW', 'Passion UA': 'PUA', 'Rare Atom': 'RA',
    'The Huns': 'HUNS', NRG: 'NRG', 'Gentle Mates': 'M8', 'Ninjas in Pyjamas Impact': 'NIP', 'Fluxo': 'FLX', 'Sharks': 'SHK',
  };
  function abbr(name) {
    if (ABBR[name]) return ABBR[name];
    const clean = name.replace(/\b(team|esports|e-sports|gaming|club)\b/gi, '').trim() || name;
    const compact = clean.replace(/[\s.]/g, '');
    if (compact.length <= 5) return compact.toUpperCase();
    const words = clean.split(/[\s.]+/).filter(Boolean);
    if (words.length >= 2) return words.map((w) => w[0]).join('').slice(0, 4).toUpperCase();
    return compact.slice(0, 4).toUpperCase();
  }
  function hue(name) { let h = 7; for (const c of name) h = (h * 31 + c.codePointAt(0)) >>> 0; return h % 360; }
  // Same normalisation as the logo keys stored by the admin page: "Team Vitality" / "Vitality" -> "vitality".
  const logoKey = (name) => name.toLowerCase().replace(/\b(team|esports|e-sports|gaming|club)\b/g, '').replace(/[^a-z0-9]/g, '');
  function badge(name, cls = '') {
    if (!name) return `<span class="badge ghost ${cls}"></span>`;
    const logos = (app.state && app.state.logos) || {};
    const k = logoKey(name);
    if (logos[k]) return `<span class="badge logo ${cls}" title="${esc(name)}"><img src="/logos/${k}.png?v=${esc(logos[k])}" alt="${esc(name)}" loading="lazy" decoding="async" draggable="false"></span>`;
    return `<span class="badge ${cls}" style="--h:${hue(name)}" title="${esc(name)}">${esc(abbr(name))}</span>`;
  }

  // ---------- helpers ----------
  function ago(iso) {
    if (!iso) return '—';
    const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
    if (s < 60) return _t('剛剛');
    if (s < 3600) return _t('{n} 分鐘前', { n: Math.floor(s / 60) });
    if (s < 86400) return _t('{n} 小時前', { n: Math.floor(s / 3600) });
    return _t('{n} 天前', { n: Math.floor(s / 86400) });
  }
  const fmtTime = (iso) => new Date(iso).toLocaleString(I18N.locale, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
  function fmtShort(iso) {
    const d = new Date(iso);
    const t = d.toLocaleTimeString(I18N.locale, { hour: '2-digit', minute: '2-digit', hour12: false });
    return d.toDateString() === new Date().toDateString() ? t : `${d.getMonth() + 1}/${d.getDate()} ${t}`;
  }
  function fmtTiny(iso) { // fits the narrow middle of a bracket cell
    const d = new Date(iso);
    if (d.toDateString() === new Date().toDateString()) return d.toLocaleTimeString(I18N.locale, { hour: '2-digit', minute: '2-digit', hour12: false });
    return `${d.getMonth() + 1}/${d.getDate()}`;
  }
  function toast(msg, isErr) {
    const t = $('#toast');
    t.textContent = msg;
    t.className = `toast show${isErr ? ' err' : ''}`;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => { t.className = 'toast'; }, 2800);
  }
  const stageCfg = (id) => app.state.stages.find((s) => s.id === id);
  const stageRes = (id) => (app.res ? app.res.stages[id] : null);
  const teamIdx = (name) => { const st = stageRes(app.tab); return st ? st.teams.findIndex((t) => t.name === name) : -1; };

  const passPct = (p) => pct(p, 1, true);
  function poChallenge(r, cat, need) {
    const ps = r.picks.filter((x) => x.cat === cat);
    const hit = ps.filter((x) => x.state === 'hit').length;
    const miss = ps.filter((x) => x.state === 'miss').length;
    if (hit >= need) return 'ok';
    if (ps.length - miss < need) return 'bad';
    return null;
  }
  function certainty(r, type) {
    if (!r) return null;
    // sim-core's verdict (evalSwiss / evalPO): it also counts the matches already drawn, so two picks that meet
    // settle an entry before its 6th wrong pick; the plain count below only for an older sim-core.js still cached
    if (r.sure !== undefined) return r.sure;
    if (type === 'swiss') return r.hit >= 5 ? 'ok' : r.miss >= 6 ? 'bad' : null;
    const c = [poChallenge(r, 'qf', 2), poChallenge(r, 'sf', 1), poChallenge(r, 'ch', 1)];
    if (c.includes('bad')) return 'bad';
    return c.every((x) => x === 'ok') ? 'ok' : null;
  }
  // An entry that is already decided (5 correct or 6 wrong, or as good as that whoever wins the matches already drawn; a
  // playoffs challenge out of reach) and every entry of a
  // finished stage has no chance left to show: 'ok' if it passed, 'bad' if not, null while it is still open.
  function resultOf(r, type, done) {
    if (!r) return null;
    return certainty(r, type) || (done ? (r.pPass >= 0.5 ? 'ok' : 'bad') : null);
  }
  // the playoffs count the Major Coin's next tier (coinR): reached it or not
  const resultText = (res, stageId = app.tab) => (isPO(stageId) ? (res === 'ok' ? _t('已升級') : _t('沒升級')) : res === 'ok' ? _t('通過') : _t('未通過'));
  const resultCls = (res) => (res === 'ok' ? 'pass' : 'fail');
  function pickInfo(r) {
    const m = {};
    if (r && r.picks) for (const p of r.picks) m[`${p.cat}|${p.name}`] = p;
    return m;
  }

  // ---------- Major coin (PGL Singapore 2026 rules) ----------
  // 11 challenges in all: activating the coin, 2 per Swiss stage (all 10 picks in, 5 correct) and 4 for the
  // playoffs (all 7 picks in, 2 quarterfinal winners, 1 semifinal winner, the champion).
  // Silver needs 4 completed, Gold 8, Diamond every challenge (the last tier's `need` is the total).
  const COIN_TIERS = [
    { key: 'bronze', name: '銅幣', short: '銅', need: 1 },
    { key: 'silver', name: '銀幣', short: '銀', need: 4 },
    { key: 'gold', name: '金幣', short: '金', need: 8 },
    { key: 'diamond', name: '鑽石幣', short: '鑽石', need: null },
  ];
  const COIN_CH = {
    swiss: ['填完 10 個預測', '答對 5 個'],
    playoffs: ['填完 7 個預測', '八強猜中 2 個', '四強猜中 1 個', '猜中冠軍'],
  };
  const normName = (s) => String(s || '').trim().toLowerCase();
  // The site's own entry (its best picks, added before each stage locks) has a name nobody else may use (see
  // src/worker.js) and is shown in the page's language.
  const SITE_ENTRY = '網站最佳預測';
  const entryName = (n) => (n === SITE_ENTRY ? _t(SITE_ENTRY) : n);
  // One person's entries are linked across stages by name. With duplicate names, prefer an entry with the
  // same "saved on this device" status as the one being looked at.
  function personEntries(entry) {
    const mine = myIds();
    const isMine = mine.includes(entry.id);
    const key = normName(entry.name);
    const out = {};
    for (const s of app.state.stages) {
      const list = (stageRes(s.id) || {}).entries || [];
      const same = list.filter((e) => e.id === entry.id || normName(e.name) === key);
      out[s.id] = same.find((e) => e.id === entry.id) || same.find((e) => mine.includes(e.id) === isMine) || same[0] || null;
    }
    return out;
  }
  function coinInfo(entry) {
    const per = personEntries(entry);
    let done = 1; // activating the coin
    let total = 1;
    const rows = app.state.stages.map((s) => {
      const e = per[s.id];
      const labels = COIN_CH[s.type];
      total += labels.length;
      const r = e && e.r;
      // A saved entry always has every pick filled, so the "fill in all picks" challenge is done.
      let states = labels.map(() => 'none');
      if (e) {
        states = s.type === 'swiss'
          ? ['ok', certainty(r, 'swiss')]
          : ['ok', r ? poChallenge(r, 'qf', 2) : null, r ? poChallenge(r, 'sf', 1) : null, r ? poChallenge(r, 'ch', 1) : null];
      }
      const ok = states.filter((x) => x === 'ok').length;
      done += ok;
      return { id: s.id, name: s.name, has: !!e, labels, states, ok };
    });
    const tiers = COIN_TIERS.map((t) => (t.need == null ? Object.assign({}, t, { need: total }) : t));
    const tierAt = (n) => tiers.filter((t) => n >= t.need).pop() || tiers[0];
    return { done, total, tiers, tierAt, tier: tierAt(done), next: tiers.find((t) => t.need > done) || null, rows };
  }
  function coinIcon(tier, cls = '', label = '') {
    const a11y = label ? ` role="img" aria-label="${esc(label)}" title="${esc(label)}"` : ' aria-hidden="true"';
    return `<i class="coin t-${tier.key}${cls ? ` ${cls}` : ''}"${a11y}></i>`;
  }

  // ---------- the playoffs number: the chance the Major Coin reaches its next tier ----------
  // sim-core scores a playoffs entry on all three challenges together (pPass, sure). For the coin each one counts on
  // its own, so the playoffs show instead the chance of completing enough of them to reach the coin's next tier from
  // where the person stands without them (their other stages, the coin itself and filling in the picks). evalPO
  // gives dist (the chance of completing 0…3 of them) and chs (each one's state); coinR turns them into pPass and
  // sure, so everything that shows an entry's chance shows this one. The all-three numbers stay as pAll and sureAll.
  const isPO = (stageId) => !!(app.state && app.state.stages.some((s) => s.id === stageId && s.type === 'playoffs'));
  function coinTarget(person) {
    const c = coinInfo(person);
    const po = c.rows.find((r) => isPO(r.id));
    const base = c.done - (po ? po.ok : 0) + 1; // + filling in the picks
    const tier = c.tiers.find((t) => t.need > base) || null;
    return { tier, k: tier ? tier.need - base : 0 };
  }
  function coinChance(dist, chs, k) {
    if (!dist || !chs) return null;
    if (k <= 0) return { p: 1, sure: 'ok' };
    let p = 0;
    for (let n = k; n <= 3; n++) p += dist[n] || 0;
    const ok = chs.filter((x) => x === 'ok').length, bad = chs.filter((x) => x === 'bad').length;
    return { p, sure: ok >= k ? 'ok' : 3 - bad < k ? 'bad' : null };
  }
  function coinR(r, person) {
    if (!r || !r.dist || r.pAll !== undefined) return r;
    const t = coinTarget(person);
    const v = coinChance(r.dist, r.chs, t.k);
    return Object.assign({}, r, { pAll: r.pPass, sureAll: r.sure, pPass: v.p, sure: v.sure, coin: t });
  }
  // A new run's result (app.res): the playoffs entries and what-ifs get the coin numbers, the list re-sorted by them.
  function coinize(res) {
    for (const s of app.state.stages) {
      const st = s.type === 'playoffs' && res.stages[s.id];
      if (!st || !st.entries) continue;
      for (const e of st.entries) e.r = coinR(e.r, e);
      st.entries.sort((x, y) => (y.r ? y.r.pPass : -1) - (x.r ? x.r.pPass : -1) || (y.r ? y.r.exp : 0) - (x.r ? x.r.exp : 0));
      for (const w of st.whatIf || []) {
        for (const e of st.entries) {
          if (!w.dist || !w.dist[e.id] || !w.pass[e.id]) continue;
          const t = coinTarget(e);
          const v = [0, 1].map((i) => coinChance(w.dist[e.id][i], w.chs[e.id][i], t.k));
          if (v.some((x) => !x)) continue;
          w.pass[e.id] = v.map((x) => x.p);
          w.sure[e.id] = v.map((x) => x.sure);
        }
      }
    }
  }
  // the person a draft belongs to: the entry being edited, else whoever the name typed in the form is
  const draftPerson = () => app.edit || { id: null, name: app.formName || '' };
  // the name of the playoffs number for one person: 升到{tier}的機率
  const coinWord = (person) => {
    const t = coinTarget(person).tier;
    return t ? _t('升到{c}的機率', { c: _t(t.name) }) : _t('硬幣升級機率');
  };

  function defaultTab() {
    const t = Date.now();
    const st = app.state.stages;
    const cur = st.find((s) => t >= Date.parse(s.from) && t < Date.parse(s.to));
    if (cur) {
      const r = stageRes(cur.id);
      const i = st.indexOf(cur);
      if (r && r.done && st[i + 1] && stageRes(st[i + 1].id) && stageRes(st[i + 1].id).ready) return st[i + 1].id;
      return cur.id;
    }
    const next = st.find((s) => Date.parse(s.from) > t);
    return (next || st[st.length - 1]).id;
  }
  function stageStatus(id) {
    const r = stageRes(id);
    if (!r || !r.ready) return { label: _t('未公布'), cls: '' };
    if (r.done) return { label: _t('已結束'), cls: 'done' };
    if (r.firstStart && Date.parse(r.firstStart) > Date.now()) return { label: _t('可填寫'), cls: 'live' };
    return { label: _t('進行中'), cls: 'live' };
  }

  // Swiss drafts are fixed-length slot arrays (null = empty circle) so a team can sit in a specific circle.
  const emptyPicks = (type) => (type === 'swiss'
    ? { w30: [null, null], adv: [null, null, null, null, null, null], l03: [null, null] }
    : { qf: [null, null, null, null], sf: [null, null], ch: null });
  const padSlots = (arr, n) => { const a = (arr || []).slice(0, n); while (a.length < n) a.push(null); return a; };
  function draft() {
    const type = stageCfg(app.tab).type;
    if (!app.drafts[app.tab]) app.drafts[app.tab] = emptyPicks(type);
    const d = app.drafts[app.tab];
    if (type === 'swiss') for (const c of CATS) d[c] = padSlots(d[c], LIMITS[c]);
    return d;
  }
  const filled = (a) => (a || []).filter(Boolean);
  const draftCount = (type, d) => (type === 'swiss'
    ? filled(d.w30).length + filled(d.adv).length + filled(d.l03).length
    : filled(d.qf).length + filled(d.sf).length + (d.ch ? 1 : 0));
  const draftForEval = (type, d) => (type === 'swiss'
    ? { w30: filled(d.w30), adv: filled(d.adv), l03: filled(d.l03) }
    : { qf: filled(d.qf), sf: filled(d.sf), ch: d.ch });
  function poSlots(picks, st) {
    const T = st.teams.map((t) => t.name);
    const qf = [0, 1, 2, 3].map((i) => [T[2 * i], T[2 * i + 1]].find((t) => (picks.qf || []).includes(t)) || null);
    const sf = [0, 1].map((h) => [qf[2 * h], qf[2 * h + 1]].find((t) => t && (picks.sf || []).includes(t)) || null);
    return { qf, sf, ch: sf.includes(picks.ch) ? picks.ch : null };
  }

  function currentView() {
    const st = stageRes(app.tab);
    if (!st) return { kind: 'none' };
    if (app.mode === 'edit') return { kind: 'draft', picks: draft(), r: isPO(app.tab) ? coinR(app.draftEval, draftPerson()) : app.draftEval };
    const list = st.entries || [];
    let e = list.find((x) => x.id === app.viewId[app.tab]);
    if (!e) {
      const mine = myIds();
      e = list.find((x) => mine.includes(x.id)) || list[0];
      if (e) app.viewId[app.tab] = e.id;
    }
    if (!e) return { kind: 'none' };
    return { kind: 'entry', entry: e, picks: st.type === 'playoffs' ? e.picks : e.picks, r: e.r };
  }

  // ---------- data ----------
  async function poll(force) {
    try {
      const r = await fetch(`/api/state${app.v && !force ? `?v=${app.v}` : ''}`, { cache: 'no-store' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = await r.json();
      app.sync = j.sync;
      app.error = null;
      if (j.cfg) { // cfg.build changes when a new front end is deployed; cfg.ts is the Turnstile site key
        app.cfg = j.cfg;
        // a new build counts once two polls in a row report it (old and new isolates both answer while a deploy rolls out)
        if (!app.build) app.build = j.cfg.build;
        else if (!j.cfg.build || j.cfg.build === app.build) app.nextBuild = null;
        else if (app.nextBuild === j.cfg.build) showUpdate();
        else app.nextBuild = j.cfg.build;
      }
      if (!j.same && j.state) {
        app.latest = j.state; // shown (as app.state) together with its own simulation, once that pass is done
        app.v = j.state.v;
        storedHistory(); // the trend chart needs it right after the first render; fetch it alongside the simulation
        await runSim();
      }
    } catch (e) {
      console.error(e);
      app.error = _t('連線失敗，稍後自動重試');
    }
    renderSync();
  }
  // One pass per state, on the idle worker. The state and its result replace the displayed ones together when the
  // pass is done. When the page opens, a quick N_QUICK pass shows first and a full pass follows; later states only get
  // a full pass, and the numbers on screen stay until it is done. A state that arrives during a pass runs after it
  // (only the newest). The promise settles once this state, or a newer one, is displayed with a full pass.
  let simRunning = false;
  let simQueued = false;
  let simNoRescore = false;
  const simWaiters = [];
  function runSim() {
    const p = new Promise((resolve) => simWaiters.push({ v: app.v, resolve }));
    if (simRunning) simQueued = true; else simPass();
    return p;
  }
  async function simPass() {
    simRunning = true;
    simQueued = false;
    const state = app.latest;
    // only the entries changed (an entry was saved or deleted): score them on the displayed samples, no new pass
    const rescore = !simNoRescore && !!(app.res && app.res.N >= N_SIMS && sameSimInput(app.state, state) && (!shownWorker || !shownWorker.dead));
    simNoRescore = false;
    const ws = liveWorkers();
    const w = rescore ? shownWorker : ws.find((x) => x !== shownWorker) || ws[0] || null; // null: the main thread
    app.simBusy = true;
    renderSync();
    if (!app.res) renderCalculating();
    const m = await askOn(w, rescore ? { type: 'rescore', state } : { type: 'run', state, N: app.res ? N_SIMS : N_QUICK });
    simRunning = false;
    if (m.type === 'result') {
      app.state = state;
      app.res = m.result;
      coinize(app.res);
      shownWorker = w;
      app.error = null;
      if (!app.tab || !stageCfg(app.tab)) app.tab = defaultTab();
      revealFirst();
      if (app.mode === 'edit') evalDraft();
      if (m.result.N < N_SIMS) simQueued = true; // the quick first pass: the full one follows
    } else {
      console.error(m.error);
      if (rescore) { simNoRescore = true; simQueued = true; } // could not rescore: run a full pass instead
      else if (w && w.dead) simQueued = true; // a worker died: run it again on what is left
      else app.error = _t('模擬失敗');
    }
    if (simQueued) { simPass(); return; }
    app.simBusy = false;
    renderSync();
    for (const x of simWaiters.splice(0)) x.resolve();
  }
  // everything the simulation reads, apart from the entries (and the version, which only seeds the random numbers)
  const simInput = (s) => JSON.stringify([s.event, s.stages, s.fixtures, s.overrides, s.lpSeeds]);
  const sameSimInput = (a, b) => !!(a && b) && simInput(a) === simInput(b);
  function renderCalculating() { // before the quick first pass is done
    $('#bracket').innerHTML = `<p class="empty calc">${_t('計算中…')}</p>`;
    introStep(_t('計算中…'));
  }
  let pollTimer = null;
  function schedule() {
    clearTimeout(pollTimer);
    pollTimer = setTimeout(async () => { if (!document.hidden) await poll(); schedule(); }, POLL_MS);
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && app.state) { poll(); schedule(); } });

  // ---------- motion ----------
  // The regions re-render with innerHTML, so nothing on the page moves by itself. paint() remembers which view a
  // region last showed (stage, mode, entry…): a new view plays an entrance; the same view with new data (a poll, a
  // pick placed) plays only what changed. Elements opt in with data-k (a key that stays the same across renders),
  // data-sig (what they show) and data-fx (how a change plays, FX below); data-flip elements also slide to a new
  // place. Nothing moves with prefers-reduced-motion, in a hidden tab, or while the language or theme switches.
  const EASE = 'cubic-bezier(0.2, 0.8, 0.2, 1)';
  const calm = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
  const still = () => calm.matches || document.hidden || !!app.still || typeof document.body.animate !== 'function';
  let lead = 0; // ms every animation of a paint waits: the first paint's start as the opening cover clears (revealFirst)
  function play(el, frames, opts = {}) {
    if (!el) return null;
    try { return el.animate(frames, Object.assign({ duration: 320, easing: EASE, fill: 'backwards' }, opts, { delay: (opts.delay || 0) + lead })); } catch { return null; }
  }
  const stagger = (els, frames, opts = {}, step = 40) => els.forEach((el, i) => play(el, frames, Object.assign({}, opts, { delay: (opts.delay || 0) + Math.min(i * step, 480) })));
  const FADE_UP = [{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: 'none' }];
  const POP = [{ opacity: 0, transform: 'scale(0.4)' }, { opacity: 1, transform: 'scale(1.12)', offset: 0.6 }, { opacity: 1, transform: 'none' }];
  const accentRgb = () => getComputedStyle(document.documentElement).getPropertyValue('--accent-rgb').trim() || '240 160 48';
  // The pass chance and its bar counting to a new value. Each frame looks the number up again, so a re-render
  // that shows the same value keeps counting; one with another value starts a new count from where this one is.
  let counting = null;
  function countTo(from, to) {
    if (counting) cancelAnimationFrame(counting.raf);
    const c = counting = { v: from, t0: performance.now() + lead, raf: 0 };
    const sig = String(to);
    const step = (now) => {
      const b = $('#left [data-k="bigp"]');
      if (counting !== c || !b || b.dataset.sig !== sig) { if (counting === c) counting = null; return; }
      const t = Math.min(1, Math.max(0, (now - c.t0) / 700));
      c.v = t < 1 ? from + (to - from) * (1 - (1 - t) ** 3) : to;
      b.textContent = passPct(c.v);
      const bar = $('#left .bar i');
      if (bar) bar.style.width = `${(c.v * 100).toFixed(1)}%`;
      if (t < 1) c.raf = requestAnimationFrame(step); else counting = null;
    };
    step(c.t0);
  }
  const sigNum = (s) => (s === 'ok' ? 1 : s === 'bad' ? 0 : s ? Number(s) : NaN);
  // `always`: also plays when the view changes (the entrances leave these to it); k counts the changes in one paint
  const FX = {
    // the pass chance counts from what was shown before (0 the first time); a result (通過 / 未通過) pops in
    num: {
      always: true,
      run(el, old) {
        const sig = el.dataset.sig;
        if (sig === 'ok' || sig === 'bad') { play(el, POP, { duration: 450 }); return; }
        const to = sigNum(sig);
        if (!Number.isFinite(to)) return;
        const from = counting ? counting.v : sigNum(old);
        countTo(Number.isFinite(from) ? from : 0, to);
      },
    },
    // the trend chart: its lines draw from left to right, then their end points appear
    draw: {
      always: true,
      run(svg) {
        play($('.tdraw', svg), [{ clipPath: 'inset(0 100% 0 0)' }, { clipPath: 'inset(0 0 0 0)' }], { duration: 900, easing: 'cubic-bezier(0.45, 0, 0.2, 1)' });
        for (const d of $$('.tend', svg)) play(d, [{ opacity: 0, transform: 'scale(0)' }, { opacity: 1, transform: 'none' }], { delay: 800, duration: 280 });
      },
    },
    // the Major coin turns over and the challenges done light up one by one
    coin: {
      always: true,
      run(el) {
        play($('.coin', el), [{ transform: 'perspective(240px) rotateY(0)' }, { transform: 'perspective(240px) rotateY(360deg)' }], { duration: 900 });
        stagger($$('.coin-seg i.on', el.parentNode), [{ opacity: 0.18, transform: 'scaleY(0.3)' }, { opacity: 1, transform: 'none' }], { delay: 150, duration: 260 }, 45);
      },
    },
    // a leaderboard row's fill slides to its new pass chance; a new row fades in
    fill: {
      run(el, old) {
        const to = `${el.dataset.sig}%`;
        play(el, old == null ? [{ '--p': '0%', opacity: 0 }, { '--p': to, opacity: 1 }] : [{ '--p': `${old}%` }, { '--p': to }], { duration: 700 });
      },
    },
    // a team placed in a circle pops in; where the team stays, a ✓ or ✕ that came in does
    pop: {
      run(el, old, k) {
        const [n0, s0] = (old || '').split('|'), [n1, s1] = el.dataset.sig.split('|');
        const opts = { duration: 420, delay: Math.min(k * 35, 350) };
        if (n1 && n1 !== n0) play($('.badge', el), POP, opts);
        else if (s1 !== s0) play($('.mark', el), POP, opts);
      },
    },
    // a match that ended or whose live score moved, a playoffs row that changed: it lights up and fades back
    flash: {
      run(el, old, k) {
        const end = getComputedStyle(el).backgroundColor;
        play(el, [{ backgroundColor: `rgb(${accentRgb()} / 0.35)` }, { backgroundColor: end }], { duration: 1400, easing: 'ease-out', delay: Math.min(k * 35, 350) });
      },
    },
  };
  const painted = new Map(); // region id -> the view it shows (JSON)
  function paint(root, html, view, enter) {
    const top = (el) => el.getBoundingClientRect().top - root.getBoundingClientRect().top;
    const before = new Map();
    for (const el of root.querySelectorAll('[data-k]')) before.set(el.dataset.k, { sig: el.dataset.sig, top: el.hasAttribute('data-flip') ? top(el) : null });
    root.innerHTML = html;
    const last = painted.get(root.id);
    const key = JSON.stringify(view);
    painted.set(root.id, key);
    if (still()) return;
    const fresh = last !== key;
    if (fresh && enter) enter(last == null ? null : JSON.parse(last), view);
    let k = 0;
    for (const el of root.querySelectorAll('[data-k]')) {
      const was = before.get(el.dataset.k);
      const fx = FX[el.dataset.fx];
      if (!fresh && was && was.top != null) {
        const dy = was.top - top(el);
        if (Math.abs(dy) > 1) play(el, [{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: 500 });
      }
      if (fx && (!was || was.sig !== el.dataset.sig) && (!fresh || fx.always)) fx.run(el, was ? was.sig : undefined, k++);
    }
  }
  // Entrances. A new stage (or the first paint) brings the bracket's columns in one after another; another entry,
  // mode or the actual results on the same stage only pop in the picks.
  function enterBracket(last, view) {
    if (last && last[0] === view[0]) {
      stagger($$('#bracket .pbox:not(.out) .slot:not(.empty) .badge, #bracket .pr-row.picked .badge, #bracket .champ .badge'), POP, { duration: 380 }, 30);
      return;
    }
    stagger($$('#bracket .scol, #bracket .pocol'), FADE_UP, { duration: 420 }, 50);
  }
  // Another entry on the same stage keeps the panels still: its pass chance counts and its chart draws (FX).
  function enterLeft(last, view) {
    if (last && last[0] === view[0] && last[1] === view[1]) return;
    stagger($$('#left > *'), FADE_UP, { duration: 380 }, 70);
  }
  // A new stage fills the leaderboard row by row; another entry brings in its coin panel.
  function enterRight(last, view) {
    if (last && last[0] === view[0]) {
      if (last[2] !== view[2]) play($('#right .coin-panel'), FADE_UP, { duration: 380 });
      return;
    }
    stagger($$('#right > .panel'), FADE_UP, { duration: 380 }, 90);
    $$('#right .lb-row').forEach((el, i) => play(el, [{ opacity: 0, transform: 'translateX(-10px)', '--p': '0%' }, { opacity: 1, transform: 'none', '--p': `${el.dataset.sig}%` }], { duration: 650, delay: 80 + Math.min(i * 35, 500) }));
  }
  // ---------- opening ----------
  // The coin of index.html's #intro spins while the state loads and the first pass runs (introStep says which), then
  // flies into the header's logo while the cover fades and the page comes in. The cover stays at least INTRO_MIN from
  // the page's start, so a fast load does not flash it, and otherwise only as long as the first pass. An error clears
  // it too, so the error and the refresh button show; style.css takes it away by itself after 15 s.
  const INTRO_MIN = 700;
  function introStep(text) { const s = $('#introStep'); if (s) s.textContent = text; }
  function introOut() {
    const intro = $('#intro');
    if (!intro || intro.dataset.out) return;
    intro.dataset.out = '1';
    const coin = $('.intro-coin', intro), logo = $('.brand .logo');
    const done = () => { intro.remove(); if (logo) logo.style.visibility = ''; };
    if (document.hidden || typeof intro.animate !== 'function') { done(); return; }
    if (calm.matches || !coin || !logo) { intro.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 200 }).onfinish = done; return; }
    // from wherever the spin is to the logo's place and size; the rect is read with the spin stopped (no paint between)
    const from = getComputedStyle(coin).transform;
    coin.style.animation = 'none';
    const r = coin.getBoundingClientRect(), t = logo.getBoundingClientRect();
    const dx = t.left + t.width / 2 - (r.left + r.width / 2), dy = t.top + t.height / 2 - (r.top + r.height / 2);
    logo.style.visibility = 'hidden';
    coin.animate([{ transform: from }, { transform: `translate(${dx}px, ${dy}px) scale(${t.width / r.width})` }], { duration: 700, easing: 'cubic-bezier(0.5, 0, 0.2, 1)', fill: 'forwards' }).onfinish = done;
    for (const el of $$('.intro-bg, .intro-t, .intro-bar, .intro-s', intro)) el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 450, easing: 'ease-out', fill: 'forwards' });
  }
  // the first result: the page is painted under the cover, its entrances held back until the cover clears
  function revealFirst() {
    if (!$('#intro')) { renderAll(); return; }
    const wait = Math.max(0, INTRO_MIN - performance.now());
    lead = wait + 250;
    try { renderAll(); } finally { lead = 0; }
    setTimeout(introOut, wait);
  }

  // the theme and the language cross-fade (View Transitions, where the browser has them)
  const morph = (f) => (document.startViewTransition && !calm.matches && !document.hidden ? document.startViewTransition(f) : f());

  // ---------- rendering ----------
  function renderSync() {
    const s = app.sync || {};
    const cls = app.error ? 'err' : app.simBusy ? 'busy' : '';
    const parts = [];
    if (app.error) parts.push(esc(_t(app.error)));
    else if (app.simBusy) parts.push(_t('計算中…'));
    else parts.push(_t('資料檢查 {t}', { t: ago(s.lastRun) }));
    if (s.lastOdds) parts.push(_t('賠率 {t}', { t: ago(s.lastOdds) }));
    if (s.quota) parts.push(`API ${s.quota.used}/${s.quota.limit}`);
    if (app.res) parts.push(_t('模擬 {n} 次', { n: app.res.N.toLocaleString() }));
    $('#sync').innerHTML = `<span class="dot ${cls}"></span>${parts.join(' · ')}`;
    if (app.error && !app.res) introOut(); // nothing to show yet: clear the opening cover so the error and the refresh button show
  }

  function renderAll() {
    if (!app.state || !app.res) return;
    $('#layout').classList.toggle('editing', app.mode === 'edit');
    renderTabs();
    renderNotice();
    renderBracket();
    renderLeft();
    renderRight();
    renderTeams();
  }

  // a match has started and has no result yet
  const playing = (st) => !!(st && !st.done && (st.matches || []).some((m) => !m.winner && Date.parse(m.start) <= Date.now()));
  const PSEUDO_FX = typeof KeyframeEffect !== 'undefined' && 'pseudoElement' in KeyframeEffect.prototype;
  function renderTabs() {
    $('#eventName').textContent = `${app.state.event.name} · ${_t('作業通過機率')}`;
    const first = !$('#tabs .stab');
    const old = $('#tabs [aria-selected="true"]');
    const from = old && old.dataset.tab !== app.tab ? old.getBoundingClientRect() : null;
    const idle = old && $('#tabs [aria-selected="false"]');
    const muted = idle ? getComputedStyle(idle).color : null;
    // a stage with a match being played: its dot beats (style.css .stab.now), in step across re-renders
    const beat = `animation-delay:-${Date.now() % 1600}ms`;
    $('#tabs').innerHTML = app.state.stages.map((s) => {
      const stt = stageStatus(s.id);
      const now = playing(stageRes(s.id));
      return `<button class="stab ${stt.cls}${now ? ' now' : ''}" role="tab" aria-selected="${s.id === app.tab}" data-tab="${esc(s.id)}" title="${stt.label}"><i${now ? ` style="${beat}"` : ''}></i>${esc(_t(s.name))}</button>`;
    }).join('');
    if (first && !still()) stagger($$('#tabs .stab'), FADE_UP, { duration: 360 }, 60); // the first time: one after another
    // the pill slides over from the tab selected before, and the text darkens as it arrives
    const cur = $('#tabs [aria-selected="true"]');
    if (!from || !cur || still() || !PSEUDO_FX) return;
    const to = cur.getBoundingClientRect();
    play(cur, [{ transform: `translateX(${from.left - to.left}px) scaleX(${from.width / to.width})` }, { transform: 'none' }], { pseudoElement: '::before', duration: 320, fill: 'none' });
    if (muted) play(cur, [{ color: muted }, { color: getComputedStyle(cur).color }], { duration: 320, easing: 'ease-in', fill: 'none' });
  }

  const LOCK_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2" fill="currentColor"/><path d="M8 11V8a4 4 0 0 1 8 0v3" fill="none" stroke="currentColor" stroke-width="2.2"/></svg>';
  function renderNotice() {
    const st = stageRes(app.tab);
    const cfg = stageCfg(app.tab);
    const parts = [];
    if (!st || !st.ready) {
      parts.push(_t('這個階段的對戰還沒公布，公布後就能填作業。'));
    } else {
      if (st.done) parts.push(_t('這個階段已經結束。'));
      else if (st.firstStart && Date.parse(st.firstStart) <= Date.now()) parts.push(`<span class="lock">${LOCK_SVG}${_t('遊戲內作業已鎖定')}</span><span>${_t('這裡仍可補登你在遊戲裡填的作業')}</span>`);
      else if (st.firstStart) parts.push(_t('開賽前填好作業 · 第一場 {t}', { t: esc(fmtTime(st.firstStart)) }));
      if (cfg.type === 'swiss' && !st.done && st.matches.length) {
        const maxR = Math.max(...st.matches.map((m) => m.round));
        const live = st.matches.filter((m) => !m.winner && Date.parse(m.start) <= Date.now()).length;
        parts.push(`${_t('第 {n} 輪', { n: maxR })}${live ? ` · ${_t('{n} 場進行中', { n: live })}` : ''}`);
      }
      if (app.mode === 'edit') parts.push(cfg.type === 'swiss' ? _t('拖動隊伍到 3:0／晉級／0:3 的圓圈（手機長按隊伍拖動，或先點隊伍再點圓圈）') : _t('把隊伍拖到下一輪或冠軍（手機長按隊伍拖動）'));
    }
    $('#notice').innerHTML = parts.join('<span class="muted">·</span>');
  }

  // Swiss bracket: columns by round, pools by win-loss record, as in the in-game Pick'Em view.
  const LAYOUT = [
    { cls: '', items: [{ pool: [0, 0], n: 8 }] },
    { cls: '', items: [{ pool: [1, 0], n: 4 }, { pool: [0, 1], n: 4 }] },
    { cls: '', items: [{ pool: [2, 0], n: 2 }, { pool: [1, 1], n: 4 }, { pool: [0, 2], n: 2 }] },
    { cls: '', items: [{ pick: 'w30' }, { pool: [2, 1], n: 3 }, { pool: [1, 2], n: 3 }, { pick: 'l03' }] },
    { cls: 'w', items: [{ pick: 'adv' }, { pool: [2, 2], n: 3 }, { out: [1, 3] }] },
    { cls: '', items: [{ out: [2, 3] }] },
  ];

  // Clicking a finished series with the round score of every map, or a match in progress with a live score, opens
  // the map-by-map card (openMaps).
  const hasMaps = (m) => !!(m && m.winner && m.maps && m.maps.includes(','));
  const isLive = (m) => !!(m && !m.winner && m.live);
  const noData = (m) => !!(m && !m.winner && m.noData && m.noData.length);
  // a stage with a team that has no data yet: its projected matchups would only follow the average-team default
  const stageNoData = (st) => !!(st && st.teams && st.teams.some((t) => t.rating == null));
  const POP_ATTR = ' tabindex="0" role="button" aria-haspopup="dialog" aria-expanded="false"';
  const mapsAttr = (m) => (hasMaps(m)
    ? ` data-maps="${esc(m.maps)}" data-names="${esc(m.mapNames || '')}" data-a="${esc(m.a)}" data-b="${esc(m.b)}" data-score="${esc(m.score || '')}"${POP_ATTR}`
    : isLive(m) ? ` data-live="${esc(m.id)}"${POP_ATTR}` : '');

  // A match in progress whose result moves the viewed entry's pass chance (runAll's whatIf), for the 進行中的比賽 list.
  function whatIfFor(id) {
    const st = stageRes(app.tab);
    const view = currentView();
    if (!st || !st.whatIf || app.mode !== 'view' || view.kind !== 'entry' || !view.r) return null;
    const cfg = stageCfg(app.tab);
    const cert = certainty(view.r, cfg.type);
    if (cert === 'ok' || cert === 'bad') return null;
    const w = st.whatIf.find((x) => x.id === id);
    const pass = w && w.pass[view.entry.id];
    const sure = (w && w.sure && w.sure[view.entry.id]) || [null, null];
    return pass && pass[0] != null && pass[1] != null ? { w, pass, sure, cur: view.r.pPass, entry: view.entry, cfg } : null;
  }
  // A change within two standard errors (se) has no reliable direction: it is shown as ±size, without ▲▼ or colour.
  // Used by the what-if list and the trend chart.
  function deltaParts(d, se) {
    if (Math.abs(d) < 0.0005) return { cls: 'td', text: '±0', title: '' };
    if (Math.abs(d) < 2 * se) return { cls: 'td', text: `±${Math.abs(d * 100).toFixed(1)}`, title: _t('差距在模擬誤差內，方向不可靠') };
    return { cls: `td ${d > 0 ? 'up' : 'down'}`, text: deltaText(d), title: '' };
  }
  function deltaSpan(d, se) {
    const x = deltaParts(d, se);
    return `<span class="${x.cls}"${x.title ? ` title="${esc(x.title)}"` : ''}>${x.text}</span>`;
  }
  // the standard error of the change between two chances from runs of n1 and n2
  const changeSe = (v1, n1, v2, n2) => Math.sqrt((v1 * (1 - v1)) / n1 + (v2 * (1 - v2)) / n2);
  // what-if: both sides of the match and the current chance come from runs of about n
  const whatIfDelta = (d, v, n) => deltaSpan(d, changeSe(v, n || 10000, v, n || 10000));
  function whatIfRows(x, m) {
    // a result that would settle the entry says so (通過 / 未通過, as the leaderboard does), with what it moves the chance
    // by; otherwise the chance, which never rounds to 0% or 100%
    const val = (v, sure) => (sure ? `<b class="${resultCls(sure)}">${resultText(sure)}</b>` : `<b>${pct(v, 1, true)}</b>`);
    const row = (team, p, v, sure) => `<div class="wi-r"><span class="wi-t">${_t('{team} 贏', { team: esc(team) })}<small>${_t('勝率 {p}', { p: pct(p, 0) })}</small></span>${val(v, sure)}${whatIfDelta(v - x.cur, v, x.w.n)}</div>`;
    return row(x.w.a, x.w.p, x.pass[0], x.sure[0]) + row(x.w.b, 1 - x.w.p, x.pass[1], x.sure[1]) + (m && m.live ? `<p class="wi-live">${esc(liveLine(m))}</p>` : '');
  }
  const passWord = (cfg, person) => (cfg.type === 'swiss' ? _t('通過機率') : coinWord(person));
  // left panel: every match in progress, for the viewed entry
  function whatIfHtml() {
    const st = stageRes(app.tab);
    const byId = new Map(((st && st.matches) || []).map((m) => [m.id, m]));
    const items = ((st && st.whatIf) || []).map((w) => {
      const x = whatIfFor(w.id);
      if (!x) return '';
      return `<div class="wi"><div class="wi-h">${badge(w.a)}<span>vs</span>${badge(w.b)}</div>${whatIfRows(x, byId.get(w.id))}</div>`;
    }).join('');
    if (!items) return '';
    return `<div class="panel whatif"><div class="card-head"><h2>${_t('進行中的比賽')}</h2><span class="muted">${_t('誰贏的話{w}', { w: passWord(stageCfg(app.tab), currentView().entry) })}</span></div>${items}</div>`;
  }

  // Name of the k-th map (1-based) of a match, from Liquipedia, or ''
  const mapName = (m, k) => ((m && m.mapNames) || '').split(',')[k - 1] || '';
  // Live score of a match in progress: maps won, each map already played (name and round score), then the round
  // score of the map being played (and its name).
  function liveLine(m) {
    const lv = m.live;
    if (!lv) return '';
    const maps = m.bo > 1 ? _t('大比分 {s}', { s: `${lv.s1}:${lv.s2}` }) : '';
    const scores = lv.maps ? lv.maps.split(',') : [];
    const played = m.bo > 1 ? Array.from({ length: lv.s1 + lv.s2 }, (_, i) => {
      const nm = mapName(m, i + 1);
      return scores[i] || nm ? `Map ${i + 1}${nm ? ` ${nm}` : ''}${scores[i] ? ` ${scores[i]}` : ''}` : '';
    }) : [];
    const k = lv.s1 + lv.s2 + 1, name = mapName(m, k);
    const rounds = lv.r1 + lv.r2 > 0 ? `${m.bo > 1 ? `Map ${k} ` : ''}${name ? `${name} ` : ''}${lv.r1}:${lv.r2}` : '';
    // no line break inside one part ("Map 1 Anubis 13:9"), only between parts
    const parts = [maps, ...played, rounds].filter(Boolean).map((s) => s.replace(/ /g, ' '));
    return `${_t('即時比分')}${lv.at ? _t('（{t}）', { t: ago(lv.at) }) : ''}${_t('：')}${parts.join(_t('，')) || '0:0'}`;
  }
  function liveTitle(m) {
    if (!m.live) return '';
    const [pa, pb] = m.pPre != null ? ratio(m.pPre) : [], [a, b] = ratio(m.p);
    const pre = m.pPre != null ? _t('（賽前 {a}% : {b}%）', { a: pa, b: pb }) : '';
    return `\n${liveLine(m)}\n${_t('依比分修正 {a}% : {b}%', { a, b })}${pre}`;
  }
  // a match lights up when it ends or its live score moves (FX.flash), not when only its odds move
  const matchFx = (m, pre) => {
    const lv = m && !m.winner && m.live;
    return m ? ` data-k="${pre}${esc(m.id)}" data-sig="${esc(`${m.winner || ''}|${m.score || ''}|${m.detail || ''}|${lv ? `${lv.s1}:${lv.s2} ${lv.r1}:${lv.r2}` : ''}`)}" data-fx="flash"` : '';
  };
  // a circle's team and whether it was hit, for FX.pop
  const slotFx = (k, name, state) => ` data-k="${k}" data-sig="${esc(name ? `${name}|${state || ''}` : '')}" data-fx="pop"`;
  function matchHtml(m) {
    if (!m) return `<div class="mt empty">${badge(null)}<span class="ms">vs</span>${badge(null)}</div>`;
    const done = !!m.winner;
    const aw = done && m.winner === m.a;
    const bw = done && m.winner === m.b;
    let mid;
    if (done) {
      const sc = String(m.detail || m.score || '').split(':');
      mid = sc.length === 2 ? `<b class="${aw ? 'w' : ''}">${esc(sc[0])}</b>:<b class="${bw ? 'w' : ''}">${esc(sc[1])}</b>` : (aw ? _t('勝') : _t('負'));
      // a best-of-one shows its map's name where longer series show BO3 / BO5
      const tag = m.bo === 1 && mapName(m, 1) ? esc(mapName(m, 1)) : `BO${m.bo}`;
      mid += m.src === 'inferred' ? `<i class="src">${_t('推斷')}</i>` : m.src === 'admin' ? `<i class="src">${_t('手動')}</i>` : `<small>${tag}${hasMaps(m) ? '<i class="more">▾</i>' : ''}</small>`;
    } else {
      const started = Date.parse(m.start) <= Date.now();
      const lv = m.live;
      const sub = lv
        ? (m.bo > 1 ? `${lv.s1}:${lv.s2}${lv.r1 + lv.r2 > 0 ? `<i>${lv.r1}:${lv.r2}</i>` : ''}` : `${lv.r1}:${lv.r2}`)
        : started ? _t('進行中') : esc(fmtTiny(m.start));
      // no odds yet and a team without any data: the model's number would only be a default, so none is shown
      const pr = noData(m) ? `<span class="pr nd">${_t('無資料')}</span>` : `<span class="pr">${ratio(m.p).join('<em>:</em>')}</span>`;
      mid = `${pr}<small class="${started || lv ? 'live' : ''}">${sub}</small>`;
    }
    const srcName = _t({ closing: _t('收盤賠率'), latest: _t('最新賠率'), model: _t('模型估計') }[m.pSrc] || '');
    const odds = m.o1 ? `\n${m.oddsBook || ''} ${m.o1} / ${m.o2}` : '';
    const head = noData(m) ? `${_t('無資料')}${_t('：')}${_t('還沒有賠率，{t} 這屆還沒有比賽資料', { t: m.noData.join(' / ') })}`
      : m.pSrc === 'live' ? liveTitle(m).slice(1) : `${srcName} ${ratio(m.p).join('% : ')}%`;
    const clickable = hasMaps(m) || isLive(m);
    const title = `${m.a} vs ${m.b} · BO${m.bo}\n${head}${odds}\n${fmtTime(m.start)}${clickable ? `\n${_t('點一下看每張地圖比分')}` : ''}`;
    return `<div class="mt${clickable ? ' has-maps' : ''}" title="${esc(title)}"${mapsAttr(m)}${matchFx(m, 'm')}><span class="s ${done ? (aw ? 'win' : 'lose') : ''}">${badge(m.a)}</span><span class="ms">${mid}</span><span class="s ${done ? (bw ? 'win' : 'lose') : ''}">${badge(m.b)}</span></div>`;
  }

  function pickBoxHtml(cat, view, info, editing) {
    const picks = (view.picks && view.picks[cat]) || [];
    const n = LIMITS[cat];
    let slots = '';
    for (let i = 0; i < n; i++) {
      const name = picks[i];
      // In edit mode every circle is its own drop target (data-drop + data-slot).
      const target = editing ? ` data-drop="${cat}" data-slot="${i}"` : '';
      if (!name) { slots += `<div class="slot empty${editing ? ' spot' : ''}"${target}${slotFx(cat + i)}><span class="ring">${editing ? '+' : ''}</span><small></small></div>`; continue; }
      const inf = info[`${cat}|${name}`];
      const state = inf ? inf.state : '';
      const mark = state === 'hit' ? '<i class="mark ok">✓</i>' : state === 'miss' ? '<i class="mark bad">✕</i>' : '';
      const ti = teamIdx(name);
      const drag = editing ? ` draggable="true" data-drag="${ti}" data-unpick="${ti}"` : '';
      const tip = `${name}${inf && state === 'open' ? _t('｜命中機率 {p}', { p: pct(inf.p, 1, true) }) : ''}${editing ? (app.selTeam ? _t('｜點一下換成選取的隊伍') : _t('｜拖到其他圓圈可交換，點一下移除')) : ''}`;
      slots += `<div class="slot ${state}${editing ? ' spot' : ''}"${drag}${target}${slotFx(cat + i, name, state)} title="${esc(tip)}">${mark}${badge(name, 'big')}<small>${state === 'open' && inf ? pct(inf.p, 0, true) : ''}</small></div>`;
    }
    const kind = cat === 'l03' ? 'elim' : 'adv';
    const sub = editing ? `<small>${filled(picks).length}/${n}${app.selTeam ? _t(' · 點圓圈放入') : ''}</small>` : '';
    const drop = editing ? ` data-drop="${cat}"` : '';
    return `<div class="pbox ${kind}${editing ? ' droppable' : ''}${editing && app.selTeam ? ' target' : ''}"${drop}><div class="pbox-h">${_t(BOX_HEAD[cat])}${sub}</div><div class="slots n${n}">${slots}</div></div>`;
  }

  function outBoxHtml(rec, st) {
    const teams = st.teams.filter((t) => t.rec[0] === rec[0] && t.rec[1] === rec[1]);
    let slots = '';
    for (let i = 0; i < 3; i++) {
      const t = teams[i];
      const fx = slotFx(`o${rec.join('')}${i}`, t && t.name);
      slots += t ? `<div class="slot"${fx}>${badge(t.name, 'big')}<small></small></div>` : `<div class="slot empty"${fx}><span class="ring"></span><small></small></div>`;
    }
    return `<div class="pbox elim out"><div class="pbox-h">${recText(rec)} · ${_t('淘汰')}</div><div class="slots n3">${slots}</div></div>`;
  }

  // "顯示實際結果": the pick boxes show the teams that actually finished with that record; a pick that matches gets a check.
  function actualBoxHtml(cat, st, view) {
    const ok = cat === 'w30' ? (t) => t.rec[0] === 3 && t.rec[1] === 0
      : cat === 'l03' ? (t) => t.rec[0] === 0 && t.rec[1] === 3
        : (t) => t.rec[0] === 3 && (t.rec[1] === 1 || t.rec[1] === 2);
    const teams = st.teams.filter(ok).sort((a, b) => a.rec[1] - b.rec[1]);
    const mine = new Set((view.picks && view.picks[cat]) || []);
    const n = LIMITS[cat];
    let slots = '';
    for (let i = 0; i < n; i++) {
      const t = teams[i];
      if (!t) { slots += `<div class="slot empty"${slotFx(cat + i)}><span class="ring"></span><small></small></div>`; continue; }
      const hit = mine.has(t.name);
      slots += `<div class="slot"${slotFx(cat + i, t.name, hit ? 'hit' : '')} title="${esc(`${t.name} ${t.rec[0]}-${t.rec[1]}${hit ? _t('｜作業猜中') : ''}`)}">${hit ? '<i class="mark ok">✓</i>' : ''}${badge(t.name, 'big')}<small>${cat === 'adv' ? `${t.rec[0]}-${t.rec[1]}` : ''}</small></div>`;
    }
    const kind = cat === 'l03' ? 'elim' : 'adv';
    return `<div class="pbox ${kind}"><div class="pbox-h">${_t(BOX_HEAD[cat])}</div><div class="slots n${n}">${slots}</div></div>`;
  }

  // A matchup that has not been drawn yet: the most likely pairing from the simulation, with how often it appeared.
  // x.sure (sim-core's swissProjSure): the results so far settle it whoever wins the open matches, so it says 確定 with
  // no chance. Otherwise the chance never reads 100%: a pairing in every run can still have rare other outcomes.
  function projTitle(x, alts) {
    const m = `${x.a} vs ${x.b}`;
    if (x.sure) return `${_t('確定對戰：{m}', { m })}\n${_t('依瑞士輪的配對規則，已經確定是這組（賽程還沒列出）')}`;
    const others = (alts || []).filter((y) => y !== x).slice(0, 5).map((y) => `${y.a} vs ${y.b}  ${pct(y.p, 0, !y.sure)}`).join('\n');
    return `${_t('可能對戰：{m}', { m })}\n${_t('模擬中 {p} 會出現', { p: pct(x.p, 1, true) })}${others ? `\n\n${_t('這組其他可能：')}\n${others}` : ''}`;
  }
  function projHtml(x, alts) {
    const mid = x.sure ? `<span class="pl">${_t('確定')}</span>` : `<span class="pl">${_t('可能')}</span><small>${pct(x.p, 0, true)}</small>`;
    return `<div class="mt proj${x.sure ? ' sure' : ''}" title="${esc(projTitle(x, alts))}"><span class="s">${badge(x.a)}</span><span class="ms">${mid}</span><span class="s">${badge(x.b)}</span></div>`;
  }
  function poProjCard(x, alts) {
    const row = (name) => `<div class="pr-row pred">${badge(name)}<span class="pn">${esc(name)}</span><span class="pv"></span></div>`;
    // a playoff card is projected only while a team in it is still unknown, so it is never settled
    return `<div class="pcard proj" title="${esc(projTitle(x, alts))}"><div class="meta"><span class="pl">${_t('可能對戰')}</span><span>${pct(x.p, 0, true)}</span></div>${row(x.a)}${row(x.b)}</div>`;
  }

  function swissHtml(st, view, editing, showActual) {
    const info = pickInfo(view.r);
    const byPool = new Map();
    for (const m of st.matches) {
      if (!m.pool) continue;
      const k = m.pool.join(':');
      if (!byPool.has(k)) byPool.set(k, []);
      byPool.get(k).push(m);
    }
    const cols = LAYOUT.map((col) => {
      const items = col.items.map((it) => {
        if (it.pool) {
          const key = it.pool.join(':');
          const ms = (byPool.get(key) || []).sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
          let rows = ms.map((m) => matchHtml(m)).join('');
          // Empty slots: fill with the most likely simulated matchups that don't reuse a team already in this pool.
          const used = new Set(ms.flatMap((m) => [m.a, m.b]));
          const alts = stageNoData(st) ? [] : ((st.proj && st.proj[key]) || []).filter((x) => !used.has(x.a) && !used.has(x.b));
          for (let i = ms.length; i < it.n; i++) {
            const pick = alts.find((x) => !used.has(x.a) && !used.has(x.b));
            if (pick) { used.add(pick.a); used.add(pick.b); rows += projHtml(pick, alts); } else rows += matchHtml(null);
          }
          return `<div class="pool fw"><div class="pool-h">${recText(it.pool)}</div>${rows}</div>`;
        }
        if (it.pick) return showActual ? actualBoxHtml(it.pick, st, view) : pickBoxHtml(it.pick, view, info, editing);
        return outBoxHtml(it.out, st);
      }).join('');
      return `<div class="scol ${col.cls}">${items}</div>`;
    }).join('');
    return `<div class="swiss">${cols}</div>`;
  }

  function poCard(x, kind, slot, picked, editing, info, T) {
    // a row lights up when its team, the pick on it or its ✓ / ✕ changes (FX.flash)
    const fx = (side, sig) => ` data-k="${kind}${slot}${side}" data-sig="${esc(sig)}" data-fx="flash"`;
    // While editing, a semifinal's rows take the winners of its two quarterfinals and the final's rows the
    // winners of the semifinals, dragged in (placePO); every named row can be dragged on.
    const dk = editing ? (kind === 'sf' ? 'qf' : kind === 'ch' ? 'sf' : null) : null;
    const drop = (side) => (dk ? ` data-drop="po" data-pk="${dk}" data-ps="${(kind === 'sf' ? 2 * slot : 0) + (side === 'b' ? 1 : 0)}"` : '');
    const row = (name, pred, side) => {
      if (!name) return `<div class="pr-row empty${dk ? ' po-drop' : ''}"${drop(side)}${fx(side, '')}>${badge(null)}<span class="pn">${dk ? _t('拖入勝方') : _t('待定')}</span><span class="pv"></span></div>`;
      const m = x.m;
      const won = m && m.winner === name;
      const lost = m && m.winner && m.winner !== name;
      const isPick = picked === name;
      const inf = isPick ? info[`${kind}|${name}`] : null;
      const mark = inf ? (inf.state === 'hit' ? '<i class="mark ok">✓</i>' : inf.state === 'miss' ? '<i class="mark bad">✕</i>' : '') : '';
      let val = '';
      if (m && m.winner && m.score) { const [s1, s2] = m.score.split(':'); val = esc(m.a === name ? s1 : s2); } else if (m) val = noData(m) ? '—' : `${ratio(m.p)[m.a === name ? 0 : 1]}%`;
      const ti = T.indexOf(name);
      const data = editing ? ` data-po="${kind}" data-slot="${slot}" data-t="${ti}" draggable="true" data-drag="${ti}" title="${esc(_t('拖到下一輪或冠軍；點一下選它贏這場'))}"` : '';
      const sig = `${name}|${isPick ? 'pick' : ''}|${inf ? inf.state : ''}`;
      return `<div class="pr-row${isPick ? ' picked' : ''}${won ? ' win' : ''}${lost ? ' lose' : ''}${pred ? ' pred' : ''}${dk ? ' po-drop' : ''}"${data}${drop(side)}${fx(side, sig)}>${badge(name)}<span class="pn">${esc(name)}</span><span class="pv">${mark}${val}</span></div>`;
    };
    const lv = x.m && !x.m.winner && x.m.live;
    const when = !x.m || x.m.winner ? '' : lv ? `<span class="live" title="${esc(liveTitle(x.m).slice(1))}">${x.m.bo > 1 ? _t('大比分 {s}', { s: `${lv.s1}:${lv.s2}` }) : ''}${lv.r1 + lv.r2 > 0 ? ` · ${lv.r1}:${lv.r2}` : ''}</span>` : `<span>${esc(fmtShort(x.m.start))}</span>`;
    const more = hasMaps(x.m) || isLive(x.m) ? `<span class="more">${_t('每張地圖')} ▾</span>` : '';
    const meta = x.m ? `<div class="meta"><span>BO${x.m.bo}</span>${when}${more}</div>` : '';
    return `<div class="pcard${more ? ' has-maps' : ''}"${mapsAttr(x.m)}${matchFx(x.m, 'p')}>${meta}${row(x.a, x.predA, 'a')}${row(x.b, x.predB, 'b')}</div>`;
  }

  // mode: 'edit' (draft, clickable), 'picks' (the viewed entry's predicted path), 'actual' (real results only)
  function poHtml(st, view, mode) {
    if (!st.ready) return `<p class="empty">${_t('八強對戰公布後顯示淘汰賽對戰表。')}</p>`;
    const editing = mode === 'edit';
    const T = st.teams.map((t) => t.name);
    const info = mode === 'actual' ? {} : pickInfo(view.r);
    const d = editing ? draft() : (mode === 'picks' && view.picks ? poSlots(view.picks, st) : emptyPicks('playoffs'));
    const find = (a, b) => (a && b ? st.matches.find((m) => (m.a === a && m.b === b) || (m.a === b && m.b === a)) : null);
    const win = (m) => (m && m.winner) || null;
    const qf = [0, 1, 2, 3].map((i) => ({ a: T[2 * i], b: T[2 * i + 1], m: find(T[2 * i], T[2 * i + 1]) }));
    const realSF = [0, 1].map((h) => { const a = win(qf[2 * h].m), b = win(qf[2 * h + 1].m); return { a, b, m: find(a, b) }; });
    const realF = { a: win(realSF[0].m), b: win(realSF[1].m) };
    realF.m = find(realF.a, realF.b);
    const realChamp = win(realF.m);
    let sf, fin, champ, champPred;
    if (mode === 'actual') {
      sf = realSF; fin = realF; champ = realChamp; champPred = false;
    } else {
      sf = [0, 1].map((h) => {
        const a = d.qf[2 * h], b = d.qf[2 * h + 1];
        return { a, b, predA: !!a && a !== realSF[h].a, predB: !!b && b !== realSF[h].b, m: find(a, b) };
      });
      fin = { a: d.sf[0], b: d.sf[1], predA: !!d.sf[0] && d.sf[0] !== realF.a, predB: !!d.sf[1] && d.sf[1] !== realF.b, m: find(d.sf[0], d.sf[1]) };
      champ = d.ch;
      champPred = !!champ && champ !== realChamp;
    }
    const picked = (k, i) => (mode === 'actual' ? null : k === 'ch' ? d.ch : d[k][i]);
    const chInf = champ && mode !== 'actual' ? info[`ch|${champ}`] : null;
    const chMark = chInf ? (chInf.state === 'hit' ? '<i class="mark ok">✓</i>' : chInf.state === 'miss' ? '<i class="mark bad">✕</i>' : '') : '';
    // In "actual" mode, matchups that are not decided yet show the most likely simulated pairing.
    const proj = stageNoData(st) ? {} : st.proj || {};
    const card = (x, kind, slot, list) => (mode === 'actual' && !(x.a && x.b) && list && list[0]
      ? poProjCard(list[0], list)
      : poCard(x, kind, slot, picked(kind, slot), editing, info, T));
    let champHtml;
    if (editing && !champ) {
      champHtml = `<span class="badge ghost huge"></span><div class="pn muted">${_t('拖入冠軍')}</div>`;
    } else if (champ) {
      champHtml = `${chMark}${badge(champ, 'huge')}<div class="pn">${esc(champ)}${champPred ? ` <small class="muted">${_t('（預測）')}</small>` : ''}</div>`;
    } else if (mode === 'actual' && st.teams.length && !stageNoData(st)) {
      const fav = st.teams.slice().sort((a, b) => b.pChamp - a.pChamp)[0];
      champHtml = `<div class="proj-champ">${badge(fav.name, 'huge')}</div><div class="pn">${_t('待定')} <small class="muted">· ${_t('最可能 {t} {p}', { t: esc(fav.name), p: pct(fav.pChamp, 0) })}</small></div>`;
    } else {
      champHtml = `<span class="badge ghost huge"></span><div class="pn">${_t('待定')}</div>`;
    }
    return `<div class="po">
      <div class="pocol"><h3>${_t('八強')}</h3><div class="pocards">${qf.map((x, i) => poCard(x, 'qf', i, picked('qf', i), editing, info, T)).join('')}</div></div>
      <div class="pocol"><h3>${_t('四強')}</h3><div class="pocards">${sf.map((x, h) => card(x, 'sf', h, proj.sf && proj.sf[h])).join('')}</div></div>
      <div class="pocol"><h3>${_t('決賽')}</h3><div class="pocards">${card(fin, 'ch', 0, proj.f)}</div></div>
      <div class="pocol"><h3>${_t('冠軍')}</h3><div class="pocards"><div class="pbox adv champ${editing ? ' po-drop' : ''}"${editing ? ` data-drop="po" data-pk="ch" data-ps="0"${champ ? ` draggable="true" data-drag="${T.indexOf(champ)}"` : ''}` : ''}${slotFx('champ', champ, chInf && chInf.state)}>${champHtml}</div></div></div>
    </div>`;
  }

  function renderBracket() {
    const st = stageRes(app.tab);
    const cfg = stageCfg(app.tab);
    const view = currentView();
    const editing = app.mode === 'edit';
    const toggle = $('#actualToggle');
    toggle.hidden = editing || !st || !st.ready;
    $('#showActual').checked = !!app.showActual;
    if (!st) { paint($('#bracket'), '', [app.tab, 'none']); return; }
    const showActual = !!app.showActual && !editing;
    const keep = $('#bracketScroll').scrollLeft;
    const who = editing ? (app.edit ? app.edit.id : 'new') : view.kind === 'entry' ? view.entry.id : '';
    paint($('#bracket'), cfg.type === 'swiss'
      ? swissHtml(st, view, editing, showActual)
      : poHtml(st, view, editing ? 'edit' : showActual ? 'actual' : 'picks'), [app.tab, app.mode, who, showActual], enterBracket);
    $('#bracketScroll').scrollLeft = keep;
  }

  function challengesHtml(type, view, done) {
    const r = view.r;
    const li = (state, text, sub, pc) => {
      const ic = state === 'ok' ? '✓' : state === 'bad' ? '✕' : state === 'todo' ? '○' : '🏆';
      return `<li class="${state === 'ok' || state === 'bad' ? state : ''}"><span class="ic">${ic}</span><span class="tx">${text}${sub ? `<small>${sub}</small>` : ''}</span>${pc ? `<span class="pc">${pc}</span>` : ''}</li>`;
    };
    if (type === 'swiss') {
      const d = view.picks || emptyPicks('swiss');
      const n = draftCount('swiss', d);
      const cert = certainty(r, 'swiss');
      // settled before 5 correct or 6 wrong: picks that meet in the matches already drawn (sim-core swissSure)
      const early = !!(cert && r && r.hit < 5 && r.miss < 6);
      return `<ul class="challenges">
        ${li(n === 10 ? 'ok' : 'todo', _t('填完全部 10 個預測'), `${n} / 10`)}
        ${li(cert || '', _t('答對 5 個以上就過關'), !r ? _t('選完後開始計算') : done ? _t('答對 {h} 個 · 答錯 {m} 個', { h: r.hit, m: r.miss }) : early ? _t(cert === 'ok' ? '已中 {h} · 已錯 {m} · 已排定的對戰不論誰贏，都至少答對 5 個' : '已中 {h} · 已錯 {m} · 已排定的對戰不論誰贏，都到不了 5 個', { h: r.hit, m: r.miss }) : _t('已中 {h} · 已錯 {m} · 期望答對 {e}', { h: r.hit, m: r.miss, e: r.exp.toFixed(1) }), r && !cert && !done ? passPct(r.pPass) : '')}
      </ul>`;
    }
    const poLi = (cat, need, text, sub, key) => {
      const c = r ? poChallenge(r, cat, need) : null;
      return li(c || '', text, sub, r && !c && !done ? pct(r[key], 0, true) : '');
    };
    const d = view.kind === 'draft' ? view.picks : (view.picks ? { qf: view.picks.qf || [], sf: view.picks.sf || [], ch: view.picks.ch } : emptyPicks('playoffs'));
    const n = (d.qf || []).filter(Boolean).length + (d.sf || []).filter(Boolean).length + (d.ch ? 1 : 0);
    return `<ul class="challenges">
      ${li(n === 7 ? 'ok' : 'todo', _t('填完全部 7 個預測'), `${n} / 7`)}
      ${poLi('qf', 2, _t('八強猜中 2 個'), r ? '' : _t('選完後開始計算'), 'pQF')}
      ${poLi('sf', 1, _t('四強猜中 1 個'), '', 'pSF')}
      ${poLi('ch', 1, _t('猜中冠軍'), '', 'pCH')}
    </ul>`;
  }

  function coinPanelHtml(entry) {
    const c = coinInfo(entry);
    let seg = '';
    for (let i = 1; i <= c.total; i++) seg += `<i class="t-${c.tierAt(i).key}${i <= c.done ? ' on' : ''}"></i>`;
    const labels = c.tiers.map((t) => `<span class="t-${t.key}${c.done >= t.need ? ' on' : ''}" style="grid-column:${t.need}">${_t(t.short)}</span>`).join('');
    const stateText = { ok: _t('已完成'), bad: _t('已失敗'), none: _t('沒有作業') };
    const dot = (s, label) => `<i class="${s || 'open'}" title="${esc(_t('{a}：{b}', { a: _t(label), b: stateText[s] || _t('進行中') }))}"></i>`;
    const row = (cls, name, dots, ct, title = '') => `<li class="${cls}"${title ? ` title="${esc(title)}"` : ''}><span class="sn">${esc(name)}</span><span class="dots">${dots}</span><span class="ct">${ct}</span></li>`;
    const rows = [row('', _t('開通硬幣'), dot('ok', _t('開通硬幣')), '1/1')].concat(c.rows.map((r) => row(
      `${r.has ? '' : 'none'}${r.id === app.tab ? ' cur' : ''}`,
      _t(r.name),
      r.states.map((s, i) => dot(s, r.labels[i])).join(''),
      r.has ? `${r.ok}/${r.labels.length}` : _t('沒有作業'),
      r.has ? '' : _t('沒有用「{n}」這個名字填的作業', { n: entryName(entry.name) }),
    ))).join('');
    const nextMsg = c.next ? _t('再完成 {n} 項升級{c}', { n: c.next.need - c.done, c: _t(c.next.name) }) : _t('全部挑戰完成');
    return `<div class="panel coin-panel">
      <div class="card-head"><h2>${_t('硬幣等級')}</h2><span class="muted">${_t('{a} / {b} 項挑戰', { a: c.done, b: c.total })}</span></div>
      <div class="coin-now t-${c.tier.key}" data-k="coin" data-fx="coin" data-sig="${esc(`${entry.id}|${c.tier.key}|${c.done}`)}">${coinIcon(c.tier)}<div><b>${_t(c.tier.name)}</b><small>${nextMsg}</small></div></div>
      <div class="coin-seg" style="--n:${c.total}" aria-hidden="true">${seg}</div>
      <div class="coin-lbl" style="--n:${c.total}" aria-hidden="true">${labels}</div>
      <ul class="coin-rows">${rows}</ul>
    </div>`;
  }

  function formHtml() {
    return `<input class="field" id="fName" maxlength="20" placeholder="${_t('你的名字（公開顯示）')}" value="${esc(app.formName)}" autocomplete="nickname">
      <input class="field pin" id="fPin" maxlength="12" type="text" placeholder="${app.edit ? _t('你的 PIN') : _t('設定 PIN（4–12 字，修改時要用）')}" value="${esc(app.formPin)}" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false">
      <div class="row2"><button class="btn primary" data-act="save">${app.edit ? _t('儲存修改') : _t('儲存作業')}</button><button class="btn" data-act="cancel">${_t('取消')}</button></div>
      ${app.edit ? `<button class="linkbtn danger" data-act="delete" style="margin-top:8px">${_t('刪除這份作業')}</button>` : `<p class="hint">${_t('請照你在遊戲內實際填的作業輸入。之後修改或刪除需要 PIN。')}</p>`}`;
  }

  function editPanelHtml(cfg, st) {
    const d = draft();
    if (cfg.type !== 'swiss') {
      return `<div class="panel"><p class="hint" style="margin-top:0">${_t('把隊伍拖到下一輪的位置選勝方，也可以直接拖到冠軍，前面的勝場會自動填好。手機長按隊伍即可拖動；點隊伍則是選它贏那一場，再點一次取消。')}</p>
        <div class="row2">${suggestBtn()}<button class="btn" data-act="clear">${_t('清除')}</button></div>${formHtml()}</div>`;
    }
    const T = st.teams;
    const order = T.map((t, i) => i).sort((a, b) => T[a].seed - T[b].seed);
    const catOf = (name) => CATS.find((c) => d[c].includes(name));
    const pool = order.map((ti) => {
      const t = T[ti];
      const c = catOf(t.name);
      const tip = `${t.name}｜3:0 ${pct(t.p30, 0)} · 3:1/3:2 ${pct(t.pAdvNo30, 0)} · 0:3 ${pct(t.p03, 0)}`;
      return `<div class="pt${c ? ' picked' : ''}${app.selTeam === t.name ? ' sel' : ''}" draggable="true" data-drag="${ti}" data-sel="${ti}" title="${esc(tip)}">${badge(t.name)}<span class="pn">${esc(t.name)}<small>${t.rec[0]}-${t.rec[1]}${c ? ` · ${_t(CAT_SHORT[c])}` : ''}</small></span></div>`;
    }).join('');
    const view = { picks: d, r: app.draftEval };
    const info = pickInfo(app.draftEval);
    return `<div class="panel">
      <div class="mini mobile-only">${pickBoxHtml('w30', view, info, true)}${pickBoxHtml('adv', view, info, true)}${pickBoxHtml('l03', view, info, true)}</div>
      <div class="pool-title"><span>${_t('拖動隊伍做出選擇')}</span><span>${draftCount('swiss', d)}/10</span></div>
      <div class="pool-grid droppable" data-drop="pool">${pool}</div>
      <p class="hint">${_t('把隊伍拖到 3:0／3:1 3:2／0:3 的圓圈；手機長按隊伍即可拖動，也可以先點隊伍再點圓圈。點圓圈裡的隊伍可移除。')}</p>
      <div class="row2">${suggestBtn()}<button class="btn" data-act="clear">${_t('清除')}</button></div>
      ${formHtml()}
    </div>`;
  }

  // ---------- pass chance trend (replayed result by result in the worker, see SimCore.stageHistory) ----------
  // The replay takes a second or more (several on a phone) and every new state version (a result, a live score)
  // needs a new one, so the newest finished replay of each stage is kept (also in localStorage, for the next visit)
  // and shown until the one for the current version is done.
  const hist = new Map(); // `${v}:${stage}` -> history, 'loading', or null
  const lastHist = new Map(); // stage -> newest finished history of any version
  const histStoreKey = (stage) => `trend2:${(app.state && app.state.event && app.state.event.name) || ''}:${stage}`;
  function lastHistory(stage) {
    if (!lastHist.has(stage)) {
      let h = null;
      try { const raw = localStorage.getItem(histStoreKey(stage)); if (raw) h = JSON.parse(raw); } catch { h = null; }
      lastHist.set(stage, h && Array.isArray(h.steps) && h.p ? h : null);
    }
    return lastHist.get(stage);
  }
  let stored = null; // {v, p}: the prices and live scores the server stored (/api/history), per state version
  function storedHistory() { // one request per state version, shared by every caller
    if (!stored || stored.v !== app.v) {
      stored = {
        v: app.v,
        p: fetch('/api/history', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      };
    }
    return stored.p;
  }
  async function loadHistory(stage) {
    const v = app.state && app.state.v;
    const key = `${v}:${stage}`;
    if (hist.has(key) || !app.state) return;
    hist.set(key, 'loading');
    const data = await storedHistory(); // without it the replay uses today's prices
    const m = await ask({ type: 'history', state: app.state, stage, N: N_HIST, hist: data });
    const h = m.type === 'history' ? m.h : null;
    hist.set(key, h);
    if (h) {
      lastHist.set(stage, h);
      try { localStorage.setItem(histStoreKey(stage), JSON.stringify(h)); } catch { /* storage full or blocked */ }
    }
    for (const k of [...hist.keys()]) if (!k.startsWith(`${app.state.v}:`)) hist.delete(k);
    if (stage === app.tab && app.mode === 'view') renderLeft();
  }
  // the replay for the current version, or the newest older one while that is being computed
  function historyFor(stage) {
    const h = hist.get(`${app.state && app.state.v}:${stage}`);
    if (h === undefined) loadHistory(stage);
    if (h && h !== 'loading') return h;
    return h === null ? null : lastHistory(stage) || 'loading';
  }
  const TW = 260, TH = 132, TL = 32, TR = 8, TT = 8, TB = 18; // chart box in SVG units
  let trend = null; // points of the chart on screen, for the hover readout
  function trendHtml(entry, cfg) {
    const h = historyFor(app.tab);
    if (h === 'loading') { // first replay on this device: hold the chart's place
      return `<div class="panel trend"><div class="card-head"><h2>${_t(cfg.type === 'playoffs' ? '升級機率走勢' : '通過機率走勢')}</h2><span class="muted">${_t('計算中…')}</span></div><div class="trend-wait"></div></div>`;
    }
    // one entry's chance at each step and whether it was settled then (sim-core's replay), so its 0% or 100% is real; a
    // replay kept from an older version has no sure and shows every point as a chance. The playoffs count the Major
    // Coin's next tier (coinR), from each step's dist and chs: a replay without them is not shown.
    const series = (e) => {
      if (!h.p[e.id]) return null;
      if (cfg.type === 'swiss') return { p: h.p[e.id], sure: (h.sure && h.sure[e.id]) || [] };
      if (!h.d || !h.d[e.id]) return null;
      const k = coinTarget(e).k;
      const v = h.d[e.id].map((d, i) => coinChance(d, h.c[e.id][i], k));
      return { p: v.map((x) => (x ? x.p : null)), sure: v.map((x) => (x ? x.sure : null)) };
    };
    const own = h && h.steps.length ? series(entry) : null;
    if (!own) return '';
    // n = runs behind each point: N_HIST for the replay, the main pass for the current chance
    const pts = own.p.map((v, i) => ({ v, step: i ? h.steps[i - 1] : null, n: N_HIST, sure: own.sure[i] || null }));
    const curOf = (e) => (e.r ? (certainty(e.r, cfg.type) === 'ok' ? 1 : certainty(e.r, cfg.type) === 'bad' ? 0 : e.r.pPass) : null);
    const cur = curOf(entry);
    const live = ((stageRes(app.tab) || {}).matches || []).some((m) => m.live && !m.winner);
    const curN = (app.res && app.res.N) || N_SIMS;
    if (cur != null) {
      const sure = certainty(entry.r, cfg.type);
      if (live) pts.push({ v: cur, now: true, n: curN, sure }); else Object.assign(pts[pts.length - 1], { v: cur, n: curN, sure });
    }
    const first = pts.findIndex((x) => x.v != null);
    if (first < 0) return '';
    const n = pts.length;
    const x = (i) => TL + (n > 1 ? (i * (TW - TL - TR)) / (n - 1) : 0);
    const y = (v) => TT + (1 - v) * (TH - TT - TB);
    pts.forEach((p, i) => { p.x = x(i); p.y = p.v == null ? null : y(p.v); });
    const shown = pts.slice(first);
    const line = shown.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join('');
    const area = `${line}L${shown[shown.length - 1].x.toFixed(1)},${y(0)}L${shown[0].x.toFixed(1)},${y(0)}Z`;
    // another entry of the same stage as a dashed line to compare with, point for point: the one picked in the key
    // (by name, so the choice carries over to the other stages), else the site's own picks
    const others = ((stageRes(app.tab) || {}).entries || []).filter((e) => e.id !== entry.id);
    const byName = (nm) => others.find((e) => normName(e.name) === normName(nm)) || null;
    const cmp = app.trendCmp === '' ? null : (app.trendCmp && byName(app.trendCmp)) || (entry.name === SITE_ENTRY ? null : byName(SITE_ENTRY));
    const cs = cmp ? series(cmp) : null;
    let sp = cs ? cs.p.map((v, i) => ({ v, sure: cs.sure[i] || null })) : null;
    if (sp) {
      const sc = curOf(cmp), sure = certainty(cmp.r, cfg.type);
      if (pts[n - 1].now) sp.push({ v: sc, sure }); else if (sc != null) Object.assign(sp[sp.length - 1], { v: sc, sure });
      if (sp.length !== n) sp = null;
    }
    if (sp) sp.forEach((p, i) => { p.x = x(i); p.y = p.v == null ? null : y(p.v); });
    const sShown = sp ? sp.filter((p, i) => i >= first && p.v != null) : [];
    const sLine = sShown.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join('');
    const sLast = sp && sp[n - 1].v != null ? sp[n - 1] : null;
    // a hairline where each round starts (its first event; results come in end order, so rounds can overlap a little)
    // and the round's name under the stretch until the next one starts
    const roundName = (r) => (cfg.type === 'swiss' ? `R${r}` : I18N.lang === 'en' ? { 1: 'QF', 2: 'SF', 3: 'Final' }[r] || '' : { 1: _t('八強'), 2: _t('四強'), 3: _t('決賽') }[r] || '');
    const firstAt = new Map();
    pts.forEach((p, k) => { const r = p.step && p.step.round; if (r != null && !firstAt.has(r)) firstAt.set(r, k); });
    const starts = [...firstAt.entries()].sort((a, b) => a[1] - b[1]);
    let axis = '';
    starts.forEach(([r, k], j) => {
      const endK = j + 1 < starts.length ? starts[j + 1][1] - 1 : n - 1;
      axis += `<text class="tl" x="${((pts[k].x + pts[Math.max(k, endK)].x) / 2).toFixed(1)}" y="${TH - 4}" text-anchor="middle">${roundName(r)}</text>`;
      if (j > 0) { const xs = ((pts[k - 1].x + pts[k].x) / 2).toFixed(1); axis += `<line class="tg" x1="${xs}" x2="${xs}" y1="${TT}" y2="${y(0)}"/>`; }
    });
    const grid = [0, 0.5, 1].map((v) => `<line class="tg" x1="${TL}" x2="${TW - TR}" y1="${y(v)}" y2="${y(v)}"/><text class="tl" x="${TL - 5}" y="${y(v) + 3.5}" text-anchor="end">${v * 100}%</text>`).join('');
    const last = pts[n - 1];
    trend = { pts, first, sp: sShown.length ? sp : null, cmpName: cmp ? entryName(cmp.name) : '' };
    // one row per map (and the live score now), newest first; each change counts from the point before it
    const rows = pts.map((p, k) => {
      if (k <= first) return '';
      return `<li><span class="tm">${p.now ? _t('現在（比賽進行中）') : `${esc(roundName(p.step.round))} · ${stepText(p.step, true)}`}</span><span class="tv">${ptPct(p, 0)}</span>${trendDelta(p, pts[k - 1], deltaSpan)}</li>`;
    }).reverse().join('');
    const results = h.steps.filter((x) => x.kind === 'result').length;
    const po = cfg.type === 'playoffs'; // the playoffs chart the Major Coin's next tier
    const label = sShown.length
      ? _t(po ? '{n} 的升級機率走勢，從 {a} 到 {b}；{s}從 {c} 到 {d}' : '{n} 的通過機率走勢，從 {a} 到 {b}；{s}從 {c} 到 {d}', { n: entryName(entry.name), a: ptPct(pts[first], 0), b: ptPct(last, 0), s: entryName(cmp.name), c: ptPct(sShown[0], 0), d: ptPct(sShown[sShown.length - 1], 0) })
      : entry.name === SITE_ENTRY ? _t(po ? '網站最佳預測的升級機率走勢，從 {a} 到 {b}' : '網站最佳預測的通過機率走勢，從 {a} 到 {b}', { a: ptPct(pts[first], 0), b: ptPct(last, 0) })
        : _t(po ? '{n} 的升級機率走勢，從 {a} 到 {b}' : '{n} 的通過機率走勢，從 {a} 到 {b}', { n: entryName(entry.name), a: ptPct(pts[first], 0), b: ptPct(last, 0) });
    // the key names both lines; the dashed one's name is the menu that picks whom to compare with
    const shownCmp = sShown.length ? cmp : null;
    const opt = (value, text, sel) => `<option value="${esc(value)}"${sel ? ' selected' : ''}>${esc(text)}</option>`;
    const menu = others.length ? `<select class="trend-cmp" aria-label="${esc(_t('比較對象'))}">${opt('', _t('不比較'), !cmp)}${others.map((e) => opt(e.name, entryName(e.name), e === cmp)).join('')}</select>` : '';
    const key = menu || sShown.length ? `<div class="trend-key"><span aria-hidden="true"><i></i><em>${esc(entryName(entry.name))}</em></span><span class="k2${shownCmp ? '' : ' off'}"><i aria-hidden="true"></i>${menu || `<em>${esc(entryName(cmp.name))}</em>`}</span></div>` : '';
    return `<div class="panel trend">
      <div class="card-head"><h2>${_t(po ? '升級機率走勢' : '通過機率走勢')}</h2><span class="muted">${_t('{n} 場已打完', { n: results })}</span></div>
      <div class="trend-read" aria-live="polite"></div>
      ${key}
      <svg class="trend-svg" viewBox="0 0 ${TW} ${TH}" role="img" aria-label="${esc(label)}" data-k="trend" data-fx="draw" data-sig="${esc(`${app.tab}|${entry.id}|${shownCmp ? shownCmp.id : ''}`)}">
        ${grid}${axis}
        <g class="tdraw"><path class="tarea" d="${area}"/>${sLine ? `<path class="tline2" d="${sLine}"/>` : ''}<path class="tline" d="${line}"/></g>
        <line class="tx" x1="0" x2="0" y1="${TT}" y2="${y(0)}" visibility="hidden"/>
        ${sLine ? '<circle class="tdot2 thov2" r="3" cx="0" cy="0" visibility="hidden"/>' : ''}
        ${sLast ? `<circle class="tdot2 tend" r="3" cx="${sLast.x.toFixed(1)}" cy="${sLast.y.toFixed(1)}"/>` : ''}
        <circle class="tdot thov" r="4" cx="0" cy="0" visibility="hidden"/>
        <circle class="tdot tend" r="4" cx="${last.x.toFixed(1)}" cy="${last.y.toFixed(1)}"/>
        <rect class="thit" x="${TL - 6}" y="0" width="${TW - TL - TR + 12}" height="${TH}"/>
      </svg>
      <details class="fold trend-list"><summary>${_t('每場變化')}</summary><ol>${rows}</ol></details>
    </div>`;
  }
  // a trend point's chance: 0% or 100% only where the entry was settled then (point.sure)
  const ptPct = (p, d) => pct(p.v, d, !p.sure);
  function deltaText(d) {
    if (Math.abs(d) < 0.0005) return '±0';
    return `${d > 0 ? '▲' : '▼'}${Math.abs(d * 100).toFixed(1)}`;
  }
  // a trend point's change from the one before it; the replay's points share one random stream, but that takes
  // only about a tenth off the noise of a change, so the two points count as separate runs
  const trendDelta = (p, prev, fmt) => fmt(p.v - prev.v, changeSe(p.v, p.n, prev.v, prev.n));
  // "A vs B · 地圖 1 13:8，總比分 1:0" for a map, "A 2:1 B · 地圖 3 13:11" for the map that decided the series
  function stepText(s, html) {
    const e = html ? esc : (x) => x;
    const ms = s.mapScore ? ` ${e(s.mapScore)}` : '';
    const nm = s.mapName ? ` ${e(s.mapName)}` : '';
    const bo = s.bo ? ` · BO${s.bo}` : '';
    if (s.kind === 'map') return `${e(s.p1)} vs ${e(s.p2)}${bo} · Map ${s.map}${nm}${ms || _t(' 結束')}${_t('，總比分 {s}', { s: `${s.live.s1}:${s.live.s2}` })}`;
    const m = s.mapScore ? ` · ${s.map > 1 ? `Map ${s.map}${nm}` : nm ? nm.trim() : _t('比分')}${ms}` : s.inferred ? _t(' · 推斷') : '';
    return `${matchText(s, html)}${bo}${m}`;
  }
  function matchText(s, html) { // "A 2:1 B" with the winner marked
    const [a, b] = (s.score || '').split(':');
    const t1 = html ? esc(s.p1) : s.p1, t2 = html ? esc(s.p2) : s.p2;
    if (!html) return `${t1} ${s.score || 'vs'} ${t2}`;
    return `${s.winner === 1 ? `<b>${t1}</b>` : t1} ${a != null && b != null ? `${esc(a)}:${esc(b)}` : 'vs'} ${s.winner === 2 ? `<b>${t2}</b>` : t2}`;
  }
  function showTrendPoint(k) {
    const svg = $('#left .trend-svg');
    const read = $('#left .trend-read');
    if (!svg || !read || !trend) return;
    const p = trend.pts[k];
    const hov = k != null && k !== trend.pts.length - 1;
    const q = p || trend.pts[trend.pts.length - 1];
    const qi = p ? k : trend.pts.length - 1;
    const prev = trend.pts[qi - 1];
    const s = trend.sp && trend.sp[qi] && trend.sp[qi].v != null ? trend.sp[qi] : null; // the site's picks at this point
    for (const el of [$('.tx', svg), $('.thov', svg)]) el.setAttribute('visibility', hov ? 'visible' : 'hidden');
    if (hov) {
      $('.tx', svg).setAttribute('x1', q.x); $('.tx', svg).setAttribute('x2', q.x);
      $('.thov', svg).setAttribute('cx', q.x); $('.thov', svg).setAttribute('cy', q.y);
    }
    const sh = $('.thov2', svg);
    if (sh) {
      sh.setAttribute('visibility', hov && s ? 'visible' : 'hidden');
      if (hov && s) { sh.setAttribute('cx', s.x); sh.setAttribute('cy', s.y); }
    }
    read.textContent = '';
    const top = document.createElement('div');
    const val = document.createElement('b');
    val.textContent = ptPct(q, 1);
    top.appendChild(val);
    if (prev && prev.v != null) {
      const x = trendDelta(q, prev, deltaParts);
      const ds = document.createElement('span');
      ds.className = x.cls;
      ds.textContent = x.text;
      if (x.title) ds.title = x.title;
      top.appendChild(ds);
    }
    if (s) {
      const sv = document.createElement('span');
      sv.className = 'ts';
      sv.textContent = `${trend.cmpName} ${ptPct(s, 1)}`;
      top.appendChild(sv);
    }
    const sub = document.createElement('small');
    sub.textContent = q.now ? _t('現在（比賽進行中）') : qi === 0 ? _t('開打前') : stepText(q.step, false);
    read.append(top, sub);
  }
  function bindTrend() {
    const svg = $('#left .trend-svg');
    if (!svg || !trend) return;
    showTrendPoint(null);
    const pick = (ev) => {
      const r = svg.getBoundingClientRect();
      const xv = ((ev.clientX - r.left) / r.width) * TW;
      let best = trend.first, bd = Infinity;
      trend.pts.forEach((p, k) => { if (k >= trend.first && Math.abs(p.x - xv) < bd) { bd = Math.abs(p.x - xv); best = k; } });
      showTrendPoint(best);
    };
    svg.addEventListener('pointermove', pick);
    svg.addEventListener('pointerdown', pick);
    // a finger lifting also fires pointerleave: keep the tapped point until the next tap
    svg.addEventListener('pointerleave', (ev) => { if (ev.pointerType === 'mouse') showTrendPoint(null); });
  }

  function renderLeft() {
    const st = stageRes(app.tab);
    const cfg = stageCfg(app.tab);
    if (!st || !st.ready) { paint($('#left'), `<div class="panel"><h2>${_t('作業')}</h2><p class="empty" style="margin-top:8px">${_t('對戰公布後就能填作業。')}</p></div>`, [app.tab, 'none'], enterLeft); return; }
    const view = currentView();
    const editing = app.mode === 'edit';
    let head;
    if (editing) head = `<div class="who"><span class="nm">${app.edit ? _t('修改「{n}」', { n: esc(entryName(app.edit.name)) }) : _t('填寫我的作業')}</span><button class="linkbtn" data-act="cancel">${_t('取消')}</button></div>`;
    // the site's own picks are not a player's entry: no 修改, and a line saying what they are
    else if (view.kind === 'entry' && view.entry.name === SITE_ENTRY) head = `<div class="who"><span class="nm">${esc(entryName(SITE_ENTRY))}</span></div><p class="hint">${view.entry.late ? _t('網站用這個階段開打前的資料、以「推薦作業」重建的組合，不是玩家填的作業，也不列入排名。') : _t('網站在這個階段開打前用「推薦作業」選出的組合，不是玩家填的作業，也不列入排名。')}</p>`;
    else if (view.kind === 'entry') head = `<div class="who"><span class="nm">${_t('{n} 的作業', { n: esc(view.entry.name) })}</span>${view.entry.late ? `<span class="tag warn" title="${_t('最後修改時間在這個階段開打之後')}">${_t('開賽後修改')}</span>` : ''}<button class="linkbtn" data-act="editEntry">${_t('修改')}</button></div>`;
    else head = `<div class="who"><span class="nm">${_t('還沒有人填作業')}</span></div>`;
    let body = '';
    if (view.kind !== 'none') {
      // a draft that is not complete yet only gets each pick's own chance (on the bracket), not the whole entry's
      const partial = view.kind === 'draft' && draftCount(cfg.type, view.picks) < (cfg.type === 'swiss' ? 10 : 7);
      const r = partial ? null : view.r;
      const p = r ? r.pPass : null;
      const res = resultOf(r, cfg.type, st.done);
      const ch = challengesHtml(cfg.type, partial ? { ...view, r: null } : view, !!st.done);
      // the number counts to a new value, a result pops in (FX.num)
      const fx = (sig) => ` data-k="bigp" data-fx="num" data-sig="${sig}"`;
      body = res
        ? `<div class="bigp"><span>${_t('結果')}</span><b class="${resultCls(res)}"${fx(res)}>${resultText(res)}</b></div>${ch}`
        : `<div class="bigp"><span>${passWord(cfg, view.kind === 'draft' ? draftPerson() : view.entry)}</span><b${fx(p == null ? '' : p)}>${passPct(p)}</b></div>
        <div class="bar"><i style="width:${p == null ? 0 : (p * 100).toFixed(1)}%"></i></div>${ch}`;
    } else {
      body = `<button class="btn primary block" style="margin-top:12px" data-act="new">${_t('＋ 填寫我的作業')}</button>`;
    }
    const tr = !editing && view.kind === 'entry' ? trendHtml(view.entry, cfg) : '';
    if (!tr) trend = null;
    const wi = !editing && view.kind === 'entry' ? whatIfHtml() : '';
    const who = app.edit ? app.edit.id : view.kind === 'entry' ? view.entry.id : '';
    paint($('#left'), `<div class="panel">${head}${body}</div>${editing ? editPanelHtml(cfg, st) : wi + tr}`, [app.tab, app.mode, who], enterLeft);
    bindTrend();
  }

  function renderRight() {
    const st = stageRes(app.tab);
    const cfg = stageCfg(app.tab);
    const list = (st && st.entries) || [];
    const mine = myIds();
    const view = currentView();
    const done = !!(st && st.done);
    // The site's own picks stay in pass-chance order as a reference row: no rank (the players are ranked without
    // it), not in the count, no coin (a blank of the same width keeps the names lined up), grey and dashed like
    // its line on the trend chart.
    let rank = 0;
    const rows = list.map((e) => {
      const site = e.name === SITE_ENTRY;
      const res = resultOf(e.r, cfg.type, done);
      const p = e.r ? e.r.pPass : null;
      const sel = app.mode === 'view' && view.kind === 'entry' && view.entry.id === e.id;
      const fill = res === 'ok' ? 100 : res === 'bad' || p == null ? 0 : p * 100;
      const c = coinInfo(e);
      const coin = coinIcon(c.tier, 'sm', `${_t(c.tier.name)} · ${_t('{a} / {b} 項挑戰', { a: c.done, b: c.total })}`);
      const rk = site ? '<span class="rk"></span>' : `<span class="rk${++rank === 1 ? ' rk1' : ''}">${rank}</span>`;
      // the fill slides to a new pass chance and the row to its new place (FX.fill, data-flip)
      return `<li class="lb-row${site ? ' site' : ''}${sel ? ' sel' : ''}" data-view="${esc(e.id)}" style="--p:${fill.toFixed(1)}%" data-k="e${esc(e.id)}" data-sig="${fill.toFixed(1)}" data-fx="fill" data-flip${site ? ` title="${esc(_t('網站開打前推薦的組合，不列入排名'))}"` : ''}>${rk}<span class="nm">${coin}${esc(entryName(e.name))}${mine.includes(e.id) ? `<em>${_t('我')}</em>` : ''}</span>${res ? `<span class="pp ${resultCls(res)}">${resultText(res)}</span>` : `<span class="pp">${passPct(p)}</span>`}</li>`;
    }).join('');
    const html = `<div class="panel">
      <div class="card-head"><h2>${_t('作業排行榜')}</h2><span class="muted">${_t('{n} 份', { n: rank })}</span></div>
      ${st && st.ready && app.mode !== 'edit' ? `<button class="btn primary block" data-act="new">${_t('＋ 填寫我的作業')}</button>` : ''}
      ${list.length ? `<ol class="lb">${rows}</ol>` : `<p class="empty" style="margin-top:8px">${_t('還沒有人填作業。')}</p>`}
      <p class="hint">${_t('點名字可以在對戰表上看他的作業。')}</p>
    </div>${app.mode !== 'edit' && view.kind === 'entry' ? coinPanelHtml(view.entry) : ''}`;
    paint($('#right'), html, [app.tab, app.mode, view.kind === 'entry' ? view.entry.id : ''], enterRight);
  }

  function heat(p) {
    if (p == null) return '—';
    return `<span class="heat" style="background:rgba(240,160,48,${(p * 0.5).toFixed(3)})">${pct(p, p > 0 && p < 0.001 ? 2 : 1)}</span>`;
  }
  // a cell whose outcome is settled: ✓ where it happened, a dash where it can no longer happen
  const settled = (p, yes, no) => (yes ? '<span class="tres ok">✓</span>' : no ? '<span class="tres no">—</span>' : heat(p));
  const strength = (rt) => (rt == null ? '—' : pct(1 / (1 + Math.exp(-rt)), 0));
  function renderTeams() {
    const cfg = stageCfg(app.tab);
    const st = stageRes(app.tab);
    // a finished stage's table has only results left in it (kept in data-i18n, so a language switch keeps it)
    const sum = $('#teamsFold summary');
    sum.dataset.i18n = st && st.done ? '隊伍成績' : '隊伍機率表';
    sum.textContent = _t(sum.dataset.i18n);
    if (!st || !st.ready) { $('#teams').innerHTML = `<p class="empty">${_t('對戰公布後顯示。')}</p>`; return; }
    const cell = (t, extra = '') => `<td><div class="tcell">${badge(t.name)}<span>${esc(t.name)}${extra}</span></div></td>`;
    if (cfg.type === 'swiss') {
      const rows = st.teams.slice().sort((a, b) => b.pAdv - a.pAdv || (b.rec[0] - b.rec[1]) - (a.rec[0] - a.rec[1]) || a.seed - b.seed).map((t) => {
        const [w, l] = t.rec;
        const adv = w >= 3 ? `<span class="tag ok">${_t('已晉級')}</span>` : l >= 3 ? `<span class="tag bad">${_t('已淘汰')}</span>` : heat(t.pAdv);
        return `<tr>${cell(t, ` <small>#${t.seed}</small>`)}<td>${w}-${l}</td><td>${settled(t.p30, w >= 3 && l === 0, l > 0)}</td><td>${settled(t.p31 + t.p32, w >= 3 && l > 0, l >= 3 || (w >= 3 && l === 0))}</td><td>${settled(t.p03, l >= 3 && w === 0, w > 0)}</td><td>${adv}</td><td>${strength(t.rating)}</td></tr>`;
      }).join('');
      $('#teams').innerHTML = `<table><thead><tr><th>${_t('隊伍')}</th><th>${_t('戰績')}</th><th>${_t('3:0')}</th><th>3-1 / 3-2</th><th>${_t('0:3')}</th><th>${_t('晉級合計')}</th><th title="${_t('對上平均隊伍的單張地圖勝率')}">${_t('實力')}</th></tr></thead><tbody>${rows}</tbody></table>`;
    } else {
      const lv = (t, p, level) => settled(p, t.wins >= level, t.out && t.wins < level);
      const rows = st.teams.slice().sort((a, b) => b.pChamp - a.pChamp).map((t) =>
        `<tr>${cell(t)}<td>${lv(t, t.pSF, 1)}</td><td>${lv(t, t.pFinal, 2)}</td><td>${lv(t, t.pChamp, 3)}</td><td>${strength(t.rating)}</td></tr>`).join('');
      $('#teams').innerHTML = `<table><thead><tr><th>${_t('隊伍')}</th><th>${_t('進四強')}</th><th>${_t('進決賽')}</th><th>${_t('冠軍')}</th><th title="${_t('對上平均隊伍的單張地圖勝率')}">${_t('實力')}</th></tr></thead><tbody>${rows}</tbody></table>`;
    }
  }

  // ---------- draft editing ----------
  async function evalDraft() {
    if (app.mode !== 'edit') return;
    const cfg = stageCfg(app.tab);
    const st = stageRes(app.tab);
    if (!st || !st.ready) return;
    const my = ++app.evalSeq;
    const m = await ask({ type: 'eval', stage: app.tab, picks: draftForEval(cfg.type, draft()) });
    if (my !== app.evalSeq || app.mode !== 'edit') return;
    app.draftEval = m.r;
    renderBracket();
    renderLeft();
  }
  function afterDraftChange() { renderNotice(); renderBracket(); renderLeft(); evalDraft(); }

  function locate(d, name) {
    for (const c of CATS) { const i = d[c].indexOf(name); if (i >= 0) return { c, i }; }
    return null;
  }
  // Put a team into box `cat`. With `slot`, it goes into that exact circle: an occupant is swapped back to
  // where the team came from (or returned to the pool if the team came from the pool). Without `slot`,
  // it takes the first empty circle of the box.
  function assign(cat, name, slot) {
    const d = draft();
    app.selTeam = null;
    const from = locate(d, name);
    if (slot == null || Number.isNaN(slot)) {
      if (from && from.c === cat) { afterDraftChange(); return; }
      slot = d[cat].indexOf(null);
      if (slot < 0) { toast(_t('{box} 已選滿 {n} 隊，拖到某個圓圈就能替換', { box: _t(BOX_HEAD[cat]), n: LIMITS[cat] }), true); afterDraftChange(); return; }
    }
    if (from && from.c === cat && from.i === slot) { afterDraftChange(); return; }
    const occupant = d[cat][slot];
    if (from) d[from.c][from.i] = null;
    d[cat][slot] = name;
    if (occupant && from) d[from.c][from.i] = occupant;
    afterDraftChange();
  }
  function unassign(name) {
    const d = draft();
    const at = locate(d, name);
    if (at) d[at.c][at.i] = null;
    app.selTeam = null;
    afterDraftChange();
  }
  function pickPO(kind, slot, name) {
    const d = draft();
    if (kind === 'qf') {
      d.qf[slot] = d.qf[slot] === name ? null : name;
      const h = slot >> 1;
      if (d.sf[h] && d.sf[h] !== d.qf[2 * h] && d.sf[h] !== d.qf[2 * h + 1]) d.sf[h] = null;
    } else if (kind === 'sf') {
      d.sf[slot] = d.sf[slot] === name ? null : name;
    } else {
      d.ch = d.ch === name ? null : name;
    }
    if (d.ch && !d.sf.includes(d.ch)) d.ch = null;
    afterDraftChange();
  }
  // Playoff winner slots a team can be dragged to: quarterfinal i is teams 2i and 2i+1 (its winner goes to
  // 'qf' slot i), semifinal h is quarterfinals 2h and 2h+1 ('sf' slot h), and anyone can be champion.
  const poFits = (kind, slot, ti) => ti >= 0 && (kind === 'qf' ? ti >> 1 === slot : kind === 'sf' ? ti >> 2 === slot : kind === 'ch');
  const dropOk = (z, ti) => !!z && (z.dataset.drop !== 'po' || poFits(z.dataset.pk, Number(z.dataset.ps), ti));
  // A team dropped on a later round also wins the rounds before it; picks that relied on the team it
  // replaced are cleared.
  function placePO(kind, slot, ti) {
    const st = stageRes(app.tab);
    const name = st && st.teams[ti] && st.teams[ti].name;
    if (!name || !poFits(kind, slot, ti)) return;
    const d = draft();
    d.qf[ti >> 1] = name;
    if (kind !== 'qf') d.sf[ti >> 2] = name;
    if (kind === 'ch') d.ch = name;
    for (const h of [0, 1]) if (d.sf[h] && d.sf[h] !== d.qf[2 * h] && d.sf[h] !== d.qf[2 * h + 1]) d.sf[h] = null;
    if (d.ch && !d.sf.includes(d.ch)) d.ch = null;
    afterDraftChange();
  }

  function startNew() {
    app.mode = 'edit';
    app.edit = null;
    app.formPin = '';
    app.selTeam = null;
    app.draftEval = null;
    renderAll();
    evalDraft();
    if (window.innerWidth <= 860) $('#left').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  async function startEdit(id) {
    const st = stageRes(app.tab);
    const e = st && st.entries.find((x) => x.id === id);
    if (!e) return;
    let pin = store.get('pins', {})[id];
    if (!pin) {
      pin = window.prompt(_t('輸入「{n}」的 PIN', { n: entryName(e.name) }));
      if (!pin) return;
    }
    const res = await fetch(`/api/entries/${id}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pin, verifyOnly: true }) });
    if (!res.ok) { const j = await res.json().catch(() => ({})); toast(_t(j.error || _t('PIN 錯誤')), true); return; }
    const pins = store.get('pins', {});
    pins[id] = pin;
    store.set('pins', pins);
    const cfg = stageCfg(app.tab);
    app.drafts[app.tab] = cfg.type === 'swiss'
      ? { w30: e.picks.w30.slice(), adv: e.picks.adv.slice(), l03: e.picks.l03.slice() }
      : poSlots(e.picks, st);
    app.mode = 'edit';
    app.edit = { id, name: e.name };
    app.formName = e.name;
    app.formPin = pin;
    app.selTeam = null;
    app.draftEval = null;
    renderAll();
    evalDraft();
  }

  function cancelEdit() {
    app.mode = 'view';
    app.edit = null;
    app.selTeam = null;
    app.formPin = '';
    app.draftEval = null;
    renderAll();
  }

  // The search takes a second or more on the 1,000,000-run samples: the button says 計算中 meanwhile.
  function suggestBtn() {
    return `<button class="btn" data-act="suggest"${app.suggesting ? ' disabled' : ''}>${app.suggesting ? _t('計算中…') : _t('推薦作業')}</button>`;
  }
  const redrawSuggest = () => { for (const b of document.querySelectorAll('[data-act="suggest"]')) b.outerHTML = suggestBtn(); };
  async function suggest() {
    if (app.suggesting) return;
    const stage = app.tab;
    app.suggesting = true;
    redrawSuggest();
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0))); // paint it first (matters without a worker)
    // the playoffs: the picks most likely to take this person's coin up a tier (k challenges, coinTarget); a Swiss
    // stage's pass is all it can add to the coin, so there it is the pass chance
    const po = isPO(stage);
    const m = await ask({ type: 'suggest', stage, k: po ? coinTarget(draftPerson()).k : undefined });
    app.suggesting = false;
    redrawSuggest();
    if (!m.picks) { toast(_t('目前無法推薦'), true); return; }
    if (app.tab !== stage || app.mode !== 'edit') return; // the user moved on meanwhile
    app.drafts[stage] = m.picks;
    afterDraftChange();
    toast(po ? _t('已填入模擬中硬幣升級機率最高的組合') : _t('已填入模擬中通過機率最高的組合'));
  }

  async function save() {
    const cfg = stageCfg(app.tab);
    const d = draft();
    if (draftCount(cfg.type, d) !== (cfg.type === 'swiss' ? 10 : 7)) { toast(cfg.type === 'swiss' ? _t('要選滿 2 隊 3:0、6 隊晉級、2 隊 0:3') : _t('八強、四強、冠軍都要選'), true); return; }
    const name = app.formName.trim();
    const pin = app.formPin;
    if (!name) { toast(_t('請輸入名字'), true); return; }
    if (pin.length < 4) { toast(_t('PIN 至少 4 個字'), true); return; }
    const picks = cfg.type === 'swiss' ? { w30: d.w30, adv: d.adv, l03: d.l03 } : { qf: d.qf, sf: d.sf, ch: d.ch };
    const editing = !!app.edit;
    let turnstile = null;
    if (!editing) {
      try { turnstile = await turnstileToken(); } catch { toast(_t('人機驗證沒有通過，請再試一次'), true); return; }
    }
    const res = await fetch(editing ? `/api/entries/${app.edit.id}` : '/api/entries', {
      method: editing ? 'PUT' : 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ stage: app.tab, name, pin, picks, turnstile }),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) { toast(_t(j.error || _t('儲存失敗')), true); return; }
    const id = editing ? app.edit.id : j.id;
    const pins = store.get('pins', {});
    pins[id] = pin;
    store.set('pins', pins);
    store.set('myName', name);
    app.drafts[app.tab] = emptyPicks(cfg.type);
    app.viewId[app.tab] = id;
    app.mode = 'view';
    app.edit = null;
    app.formPin = '';
    app.draftEval = null;
    toast(_t('已儲存！排行榜更新中…'));
    await poll();
    renderAll();
  }

  // Cloudflare Turnstile before a new entry is saved (only when the server sends a site key). The widget stays
  // invisible unless Cloudflare wants an interaction; it lives in #tsHost, outside the parts that re-render.
  let tsScript = null;
  function turnstileToken() {
    const key = app.cfg && app.cfg.ts;
    if (!key) return Promise.resolve(null);
    if (!tsScript) {
      tsScript = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
        s.async = true;
        s.onload = resolve;
        s.onerror = () => { tsScript = null; reject(new Error('turnstile script')); };
        document.head.appendChild(s);
      });
    }
    return tsScript.then(() => new Promise((resolve, reject) => {
      const host = $('#tsHost');
      host.textContent = '';
      const box = document.createElement('div');
      host.appendChild(box);
      let id = null;
      const done = (f, v) => { setTimeout(() => { try { window.turnstile.remove(id); } catch { /* gone */ } host.textContent = ''; }, 0); f(v); };
      id = window.turnstile.render(box, {
        sitekey: key,
        language: I18N.lang === 'en' ? 'en' : 'zh-tw',
        theme: I18N.theme,
        appearance: 'interaction-only',
        callback: (tok) => done(resolve, tok),
        'error-callback': () => done(reject, new Error('turnstile')),
        'timeout-callback': () => done(reject, new Error('turnstile timeout')),
      });
    }));
  }

  async function del() {
    if (!app.edit) return;
    if (!window.confirm(_t('確定刪除「{n}」的作業？', { n: entryName(app.edit.name) }))) return;
    const res = await fetch(`/api/entries/${app.edit.id}`, { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pin: app.formPin }) });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) { toast(_t(j.error || _t('刪除失敗')), true); return; }
    delete app.viewId[app.tab];
    app.drafts[app.tab] = emptyPicks(stageCfg(app.tab).type);
    cancelEdit();
    toast(_t('已刪除'));
    await poll();
    renderAll();
  }

  // ---------- per-map scores of a finished series ([data-maps]) or a match in progress ([data-live]) ----------
  const pop = { el: null, src: null };
  function closeMaps(refocus) {
    if (!pop.el) return;
    pop.el.remove();
    if (pop.src) { pop.src.setAttribute('aria-expanded', 'false'); if (refocus && pop.src.isConnected) pop.src.focus(); }
    pop.el = null; pop.src = null;
  }
  function placeMaps() {
    const { el, src } = pop;
    if (!el || !src || !src.isConnected) return;
    const r = src.getBoundingClientRect();
    const w = el.offsetWidth, h = el.offsetHeight;
    const vw = document.documentElement.clientWidth;
    const left = Math.max(16, Math.min(r.left + r.width / 2 - w / 2, vw - w - 16));
    let top = r.bottom + 6;
    if (top + h > window.innerHeight - 8 && r.top - h - 6 > 8) top = r.top - h - 6;
    el.style.left = `${left + window.scrollX}px`;
    el.style.top = `${top + window.scrollY}px`;
  }
  function openMaps(src) {
    const again = pop.src === src;
    closeMaps();
    if (again) return;
    const d = src.dataset;
    // one row per map: name (or 地圖 k), round score, and 加時 / 進行中; `now` is the map being played
    const row = (k, name, sc, now) => {
      const [r1, r2] = (sc || '').split(':').map(Number);
      const ok = Number.isInteger(r1) && Number.isInteger(r2);
      const label = name ? `<span class="mp-n" title="${_t('地圖 {n}', { n: k })}">${esc(name)}</span>` : `<span class="mp-n">${_t('地圖 {n}', { n: k })}</span>`;
      const tag = now ? _t('進行中') : ok && Math.max(r1, r2) > 13 ? _t('加時') : '';
      return `<div class="mp-r">${label}<b class="${ok && !now && r1 > r2 ? 'w' : ''}">${ok ? r1 : '–'}</b><i>:</i><b class="${ok && !now && r2 > r1 ? 'w' : ''}">${ok ? r2 : '–'}</b><span class="mp-ot">${tag}</span></div>`;
    };
    let a, b, score, rows, done = true;
    if (d.live) {
      const m = ((stageRes(app.tab) || {}).matches || []).find((y) => y.id === d.live);
      if (!m || !isLive(m)) return;
      const lv = m.live;
      const scores = lv.maps ? lv.maps.split(',') : [];
      const played = m.bo > 1 ? lv.s1 + lv.s2 : 0;
      const list = Array.from({ length: played }, (_, i) => row(i + 1, mapName(m, i + 1), scores[i], false));
      if (lv.r1 + lv.r2 > 0 || m.bo === 1) list.push(row(played + 1, mapName(m, played + 1), `${lv.r1}:${lv.r2}`, true));
      [a, b, score, rows, done] = [m.a, m.b, m.bo > 1 ? `${lv.s1}:${lv.s2}` : 'vs', list.join(''), false];
    } else {
      const names = (d.names || '').split(',');
      [a, b, score] = [d.a, d.b, d.score || ''];
      rows = d.maps.split(',').map((x, i) => row(i + 1, names[i], x, false)).join('');
    }
    const [s1, s2] = score.split(':').map(Number);
    const team = (name, won, right) => `<span class="mp-t${right ? ' r' : ''}${won || !done ? '' : ' lose'}">${esc(name)}</span>`;
    const el = document.createElement('div');
    el.className = 'maps-pop';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', _t('{a} vs {b} 每張地圖比分', { a, b }));
    el.innerHTML = `<div class="mp-h">${team(a, s1 > s2, false)}<b>${esc(score)}</b>${team(b, s2 > s1, true)}</div>${rows}`;
    document.body.appendChild(el);
    pop.el = el; pop.src = src;
    src.setAttribute('aria-expanded', 'true');
    placeMaps();
  }
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && pop.el) { closeMaps(true); return; }
    const src = (ev.key === 'Enter' || ev.key === ' ') && ev.target.closest && ev.target.closest('[data-maps],[data-live]');
    if (src && ev.target === src) { ev.preventDefault(); openMaps(src); }
  });
  window.addEventListener('resize', () => closeMaps());
  // scrolling a bracket sideways moves the match away from the card
  document.addEventListener('scroll', (ev) => { if (pop.el && ev.target !== document) closeMaps(); }, true);

  // ---------- events ----------
  document.addEventListener('click', (ev) => {
    if (ev.target.closest('.maps-pop')) return;
    const series = ev.target.closest('[data-maps],[data-live]');
    if (series && !ev.target.closest('[data-po]')) { openMaps(series); return; }
    closeMaps();
    if (ev.target.closest('#langBtn')) { morph(() => I18N.setLang(I18N.lang === 'en' ? 'zh' : 'en')); return; }
    if (ev.target.closest('#themeBtn')) { morph(() => I18N.toggleTheme()); return; }
    if (ev.target.closest('[data-act="reload"]')) { location.reload(); return; }
    if (ev.target.closest('[data-act="dismissUpdate"]')) { app.dismissedBuild = app.cfg && app.cfg.build; $('#updateBar').remove(); return; }
    if (ev.target.closest('#refresh')) {
      const b = $('#refresh');
      b.classList.add('spin');
      poll(true).finally(() => b.classList.remove('spin'));
      return;
    }
    if (!app.res) return;
    const t = ev.target.closest('[data-tab],[data-view],[data-act],[data-unpick],[data-sel],[data-drop],[data-po]');
    if (!t) return;
    const ds = t.dataset;
    const teams = stageRes(app.tab) ? stageRes(app.tab).teams : [];
    if (ds.tab) {
      if (ds.tab !== app.tab) { app.tab = ds.tab; app.mode = 'view'; app.edit = null; app.selTeam = null; app.draftEval = null; }
      renderAll();
      return;
    }
    if (ds.view) { app.mode = 'view'; app.edit = null; app.selTeam = null; app.viewId[app.tab] = ds.view; renderAll(); return; }
    // a playoff row: a tap picks its team to win that match (dragging places it further, see placePO)
    if (app.mode === 'edit' && ds.po) { const tm = teams[Number(ds.t)]; if (tm) pickPO(ds.po, Number(ds.slot), tm.name); return; }
    if (ds.drop === 'po') return;
    if (app.mode === 'edit' && ds.slot != null && ds.drop && app.selTeam) { assign(ds.drop, app.selTeam, Number(ds.slot)); return; }
    if (app.mode === 'edit' && ds.unpick != null) { const tm = teams[Number(ds.unpick)]; if (tm) unassign(tm.name); return; }
    if (app.mode === 'edit' && ds.sel != null) {
      const tm = teams[Number(ds.sel)];
      if (tm) { app.selTeam = app.selTeam === tm.name ? null : tm.name; renderBracket(); renderLeft(); }
      return;
    }
    if (app.mode === 'edit' && ds.drop) {
      if (!app.selTeam) return;
      if (ds.drop === 'pool') unassign(app.selTeam); else assign(ds.drop, app.selTeam);
      return;
    }
    switch (ds.act) {
      case 'new': startNew(); break;
      case 'editEntry': { const v = currentView(); if (v.kind === 'entry') startEdit(v.entry.id); break; }
      case 'cancel': cancelEdit(); break;
      case 'suggest': suggest(); break;
      case 'clear': app.drafts[app.tab] = emptyPicks(stageCfg(app.tab).type); app.selTeam = null; afterDraftChange(); break;
      case 'save': save(); break;
      case 'delete': del(); break;
      default: break;
    }
  });

  document.addEventListener('change', (ev) => {
    if (ev.target.classList.contains('trend-cmp')) {
      app.trendCmp = ev.target.value;
      store.set('trendCmp', app.trendCmp);
      renderLeft();
      const m = $('#left .trend-cmp');
      if (m) m.focus({ preventScroll: true });
      return;
    }
    if (ev.target.id !== 'showActual') return;
    app.showActual = ev.target.checked;
    store.set('showActual', app.showActual);
    if (app.res) renderBracket();
  });

  document.addEventListener('input', (ev) => {
    if (ev.target.id === 'fName') app.formName = ev.target.value;
    if (ev.target.id === 'fPin') app.formPin = ev.target.value;
  });

  function dropOnto(z, ti) {
    const st = stageRes(app.tab);
    const tm = st && st.teams[ti];
    if (!z || !tm) return;
    if (z.dataset.drop === 'po') placePO(z.dataset.pk, Number(z.dataset.ps), ti);
    else if (z.dataset.drop === 'pool') unassign(tm.name);
    else assign(z.dataset.drop, tm.name, z.dataset.slot != null ? Number(z.dataset.slot) : null);
  }
  // while a team is dragged in the playoffs, the slots it can go to are outlined
  function markTargets(ti) { $$('[data-drop="po"]').forEach((z) => z.classList.toggle('can', dropOk(z, ti))); }
  function clearTargets() {
    $$('.over').forEach((x) => x.classList.remove('over'));
    $$('.po-drop.can').forEach((x) => x.classList.remove('can'));
  }

  // ---------- touch drag for phones: long-press a team, drag it onto a circle ----------
  const touch = { timer: null, active: false, ti: -1, src: null, ghost: null, x0: 0, y0: 0, x: 0, y: 0, raf: 0 };
  const zoneAt = (x, y, ti) => { const el = document.elementFromPoint(x, y); const z = el && el.closest('[data-drop]'); return dropOk(z, ti) ? z : null; };
  function moveGhost(x, y) { if (touch.ghost) touch.ghost.style.transform = `translate(${x - 30}px, ${y - 78}px)`; }
  // A finger held near an edge keeps scrolling: the page near the top or bottom, the bracket near its left or
  // right side (the playoff bracket is wider than a phone, and the champion sits at its far end).
  function edgeScroll() {
    touch.raf = 0;
    if (!touch.active) return;
    const { x, y } = touch;
    let moved = false;
    const maxY = document.documentElement.scrollHeight - window.innerHeight;
    if (y < 70 && window.scrollY > 0) { window.scrollBy(0, -10); moved = true; }
    else if (y > window.innerHeight - 70 && window.scrollY < maxY - 1) { window.scrollBy(0, 10); moved = true; }
    const sc = $('#bracketScroll');
    const r = sc.getBoundingClientRect();
    if (y > r.top && y < r.bottom && sc.scrollWidth > sc.clientWidth) {
      if (x > r.right - 44 && sc.scrollLeft < sc.scrollWidth - sc.clientWidth) { sc.scrollLeft += 9; moved = true; }
      else if (x < r.left + 44 && sc.scrollLeft > 0) { sc.scrollLeft -= 9; moved = true; }
    }
    if (!moved) return;
    const z = zoneAt(x, y, touch.ti);
    $$('.over').forEach((o) => { if (o !== z) o.classList.remove('over'); });
    if (z) z.classList.add('over');
    touch.raf = requestAnimationFrame(edgeScroll);
  }
  function endTouchDrag() {
    clearTimeout(touch.timer);
    cancelAnimationFrame(touch.raf);
    if (touch.ghost) touch.ghost.remove();
    if (touch.src) touch.src.classList.remove('dragging-src');
    clearTargets();
    document.body.classList.remove('touch-dragging');
    Object.assign(touch, { timer: null, active: false, ti: -1, src: null, ghost: null, raf: 0 });
  }
  document.addEventListener('touchstart', (e) => {
    if (app.mode !== 'edit' || e.touches.length !== 1) return;
    const el = e.target.closest && e.target.closest('[data-drag]');
    if (!el) return;
    endTouchDrag();
    const t = e.touches[0];
    Object.assign(touch, { x0: t.clientX, y0: t.clientY, ti: Number(el.dataset.drag), src: el });
    touch.timer = setTimeout(() => {
      touch.active = true;
      const b = el.querySelector('.badge');
      const g = document.createElement('div');
      g.className = 'drag-ghost';
      g.innerHTML = b ? b.outerHTML : '';
      document.body.appendChild(g);
      touch.ghost = g;
      moveGhost(touch.x0, touch.y0);
      el.classList.add('dragging-src');
      markTargets(touch.ti);
      document.body.classList.add('touch-dragging');
      try { if (navigator.vibrate) navigator.vibrate(12); } catch { /* not supported */ }
    }, 220);
  }, { passive: true });
  document.addEventListener('touchmove', (e) => {
    if (!touch.src) return;
    const t = e.touches[0];
    if (!touch.active) { // moved before the long-press fired: it is a scroll, not a drag
      if (Math.hypot(t.clientX - touch.x0, t.clientY - touch.y0) > 8) endTouchDrag();
      return;
    }
    e.preventDefault(); // keep the page still while dragging
    moveGhost(t.clientX, t.clientY);
    touch.x = t.clientX; touch.y = t.clientY;
    const z = zoneAt(t.clientX, t.clientY, touch.ti);
    $$('.over').forEach((x) => { if (x !== z) x.classList.remove('over'); });
    if (z) z.classList.add('over');
    if (!touch.raf) touch.raf = requestAnimationFrame(edgeScroll);
  }, { passive: false });
  document.addEventListener('touchend', (e) => {
    if (!touch.src) return;
    if (!touch.active) { endTouchDrag(); return; } // a plain tap: the click handler takes it
    e.preventDefault(); // no synthetic click after a drag
    const t = e.changedTouches[0];
    const ti = touch.ti;
    const z = zoneAt(t.clientX, t.clientY, ti);
    endTouchDrag();
    if (z) dropOnto(z, ti);
  }, { passive: false });
  document.addEventListener('touchcancel', endTouchDrag);
  document.addEventListener('contextmenu', (e) => {
    if (app.mode === 'edit' && e.target.closest && e.target.closest('[data-drag]')) e.preventDefault();
  });

  // Desktop drag and drop (HTML5). On phones the touch handlers above are used instead.
  let dragTi = -1; // the team being dragged (dragover cannot read dataTransfer)
  document.addEventListener('dragstart', (e) => {
    const el = e.target.closest && e.target.closest('[data-drag]');
    if (!el || app.mode !== 'edit') return;
    if (touch.src) { e.preventDefault(); return; }
    e.dataTransfer.setData('text/plain', el.dataset.drag);
    e.dataTransfer.effectAllowed = 'move';
    dragTi = Number(el.dataset.drag);
    markTargets(dragTi);
  });
  document.addEventListener('dragover', (e) => {
    const z = e.target.closest && e.target.closest('[data-drop]');
    if (!z || app.mode !== 'edit' || !dropOk(z, dragTi)) return;
    e.preventDefault();
    $$('.over').forEach((x) => { if (x !== z) x.classList.remove('over'); });
    z.classList.add('over');
  });
  document.addEventListener('dragleave', (e) => {
    const z = e.target.closest && e.target.closest('[data-drop]');
    if (z && !z.contains(e.relatedTarget)) z.classList.remove('over');
  });
  document.addEventListener('drop', (e) => {
    const z = e.target.closest && e.target.closest('[data-drop]');
    const ti = Number(e.dataTransfer.getData('text/plain'));
    if (!z || app.mode !== 'edit' || !dropOk(z, ti)) return;
    e.preventDefault();
    z.classList.remove('over');
    const st = stageRes(app.tab);
    const tm = st && st.teams[ti];
    if (!tm) return;
    dropOnto(z, ti);
  });
  document.addEventListener('dragend', () => { dragTi = -1; clearTargets(); });

  // ---------- a newer front end was deployed: offer a reload ----------
  function showUpdate() {
    if ($('#updateBar') || app.dismissedBuild === app.cfg.build) return;
    const bar = document.createElement('div');
    bar.id = 'updateBar';
    bar.className = 'update-bar';
    bar.setAttribute('role', 'status');
    bar.innerHTML = `<span>${_t('網站已更新')}</span><button class="btn primary" data-act="reload">${_t('重新載入')}</button><button class="x" data-act="dismissUpdate" aria-label="${_t('關閉')}">×</button>`;
    document.body.appendChild(bar);
  }

  // ---------- language / theme switches (public/i18n.js) ----------
  function renderSwitches() {
    const b = $('#langBtn');
    const label = I18N.lang === 'en' ? _t('切換成中文') : _t('切換成英文');
    b.textContent = I18N.lang === 'en' ? '中文' : 'EN';
    b.title = label;
    b.setAttribute('aria-label', label);
  }
  I18N.onChange(() => {
    app.still = true; // the page cross-fades instead (morph); nothing in it should move on its own
    try {
      renderSwitches();
      renderSync();
      renderAll();
      const bar = $('#updateBar');
      if (bar) { bar.remove(); showUpdate(); }
    } finally {
      app.still = false;
    }
  });
  renderSwitches();

  setInterval(renderSync, 30000);
  poll(true).then(schedule);
})();
