'use strict';
(() => {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const _t = I18N.t; // public/i18n.js: the text is written in Chinese, the English comes from its EN table
  const fmt = (iso) => (iso ? new Date(iso).toLocaleString(I18N.locale, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) : '—');
  const join = (a) => a.join(_t('、'));
  const STATUS = { 0: '未開始', 1: '進行中', 2: '已結束', 3: '已取消' };
  // the site's own entry (src/worker.js RESERVED_NAMES) is stored under its Chinese name and shown in the page's language
  const SITE_ENTRY = '網站最佳預測';
  const entryName = (n) => (n === SITE_ENTRY ? _t(SITE_ENTRY) : n);
  let pw = '';
  try { pw = sessionStorage.getItem('adminPw') || ''; } catch { /* storage unavailable */ }
  let state = null;
  let meta = null; // /api/admin/meta
  let keys = null; // /api/admin/keys, or { error }

  function toast(msg, isErr) {
    const t = $('#toast');
    t.textContent = msg;
    t.className = `toast show${isErr ? ' err' : ''}`;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => { t.className = 'toast'; }, 2800);
  }

  async function call(path, method = 'GET', body) {
    const r = await fetch(path, {
      method,
      headers: { 'content-type': 'application/json', 'x-admin-password': pw },
      body: body ? JSON.stringify(body) : undefined,
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error ? `${_t(j.error)}${j.detail ? _t('（{d}）', { d: j.detail }) : ''}` : `HTTP ${r.status}`);
    return j;
  }

  // A button's label while its request runs (data-busy); its data-i18n keeps the label it goes back to.
  async function busy(b, label, f) {
    b.disabled = true;
    b.dataset.busy = label;
    b.textContent = _t(label);
    try {
      await f();
    } finally {
      b.disabled = false;
      delete b.dataset.busy;
      b.textContent = _t(b.dataset.i18n);
    }
  }

  const stageOf = (iso) => state.stages.find((s) => Date.parse(iso) >= Date.parse(s.from) && Date.parse(iso) < Date.parse(s.to));

  async function load() {
    const [s, m] = await Promise.all([fetch('/api/state', { cache: 'no-store' }).then((r) => r.json()), call('/api/admin/meta')]);
    state = s.state;
    meta = m;
    renderSync();
    loadKeys();
    renderFixtures();
    renderSeeds(true);
    renderBracket(false);
    renderLogos();
    renderEntries();
  }

  // A log note in parts (src/worker.js, sync's log), translated one by one; older entries only have the Chinese note.
  const note = (l) => (Array.isArray(l.parts) ? l.parts.map(([text, v]) => _t(text, v)).join('') : l.note || '');

  function renderSync() {
    const q = meta.quota || {}; // per-key usage is in the OddsPapi keys card
    const pace = meta.pace
      ? `<br>${esc(_t('更新速度 ×{s}：賽程每 {f} 分鐘，比賽中比分每 {l} 分鐘', { s: meta.speed, f: meta.pace.fxGap, l: meta.pace.liveGap }))}` : '';
    $('#syncInfo').innerHTML = `${esc(_t('API 額度：{u} / {l}　今天還可用：{b}', { u: q.used ?? '—', l: q.limit ?? '—', b: meta.budgetLeftToday ?? '—' }))}${pace}<br>
      ${esc(_t('上次排程：{r}　賽程：{f}　賠率：{o}', { r: fmt(meta.lastRun), f: fmt(meta.lastFixtures), o: fmt(meta.lastOdds) }))}`;
    $('#log').textContent = (meta.log || []).map((l) => `${fmt(l.t)}  ${l.ep.padEnd(9)} ${String(l.st).padEnd(4)} ${note(l)}`).join('\n') || _t('還沒有紀錄');
  }

  // OddsPapi keys: the admin-page ones are spent first, then the secrets (only their first and last 4 characters ever reach this page)
  async function loadKeys() {
    try {
      keys = await call('/api/admin/keys');
    } catch (e) {
      keys = { error: e.message };
    }
    renderKeys();
  }
  function renderKeys() {
    if (!keys) return;
    if (keys.error) { $('#keys').textContent = keys.error; return; }
    const used = (x) => (x.limit != null ? _t(' · 已用 {u}/{l}，剩 {r}', { u: x.used, l: x.limit, r: x.limit - x.used }) : _t(' · 額度下次排程時查詢'));
    const src = (x) => (x.src === 'secret' ? 'Worker secret' : _t('管理頁新增'));
    const on = (x) => `<div class="fx"><span class="teams"><code>${esc(x.shown)}</code> <small class="muted">${esc(src(x) + used(x))}</small></span><button class="btn danger" data-keyoff="${esc(x.id)}" data-shown="${esc(x.shown)}">${esc(_t('停用'))}</button></div>`;
    const off = (x) => `<div class="fx"><span class="teams"><code>${esc(x.shown)}</code> <small class="muted">${esc(`${src(x)} · ${_t('已停用')} · ${fmt(x.at)}`)}</small></span><button class="btn" data-keyon="${esc(x.id)}">${esc(_t('恢復'))}</button></div>`;
    $('#keys').innerHTML = keys.keys.map(on).join('') + keys.removed.map(off).join('');
  }
  $('#keyForm').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const key = $('#keyInput').value.trim();
    if (!key) return;
    const b = $('#keyForm button');
    b.disabled = true;
    try {
      const r = await call('/api/admin/keys', 'POST', { add: key });
      $('#keyInput').value = '';
      toast(_t('已新增 {k}（本月已用 {u}/{l}）', { k: r.shown, u: r.used, l: r.limit }));
      await loadKeys();
    } catch (e) {
      toast(e.message, true);
    } finally {
      b.disabled = false;
    }
  });

  function renderFixtures() {
    const only = $('#onlyOpen').checked;
    const now = Date.now();
    const list = state.fixtures
      .filter((f) => !only || (!f.winner && f.status !== 3 && Date.parse(f.start) < now))
      .sort((a, b) => Date.parse(b.start) - Date.parse(a.start));
    $('#fixtures').innerHTML = list.length ? list.map((f) => {
      const st = stageOf(f.start);
      const src = f.winner ? ({ admin: _t('手動'), lp: 'Liquipedia' }[f.wsrc] || 'API') : '';
      return `<div class="fx">
        <span class="when">${esc(st ? _t(st.name) : '')}<br>${fmt(f.start)}</span>
        <span class="teams">${esc(f.p1)} vs ${esc(f.p2)} <small class="muted">${STATUS[f.status] != null ? esc(_t(STATUS[f.status])) : ''}${f.score ? ` · ${esc(f.score)}` : ''}${src ? ` · ${esc(src)}` : ''}</small></span>
        <button class="btn ${f.winner === 1 ? 'on' : ''}" data-res="${esc(f.id)}" data-w="1">${esc(_t('{t} 勝', { t: f.p1 }))}</button>
        <button class="btn ${f.winner === 2 ? 'on' : ''}" data-res="${esc(f.id)}" data-w="2">${esc(_t('{t} 勝', { t: f.p2 }))}</button>
        <button class="btn" data-res="${esc(f.id)}" data-w="0">${esc(_t('清除'))}</button>
      </div>`;
    }).join('') : `<p class="empty">${esc(_t('沒有需要處理的比賽。'))}</p>`;
  }

  // fill: put the saved order in the text box (false on a language switch, so an edit in progress stays)
  function renderSeeds(fill) {
    const sel = $('#seedStage');
    const swiss = state.stages.filter((s) => s.type === 'swiss');
    const keep = sel.value;
    sel.innerHTML = swiss.map((s) => `<option value="${esc(s.id)}">${esc(_t(s.name))}</option>`).join('');
    if (keep) sel.value = keep;
    const id = sel.value;
    const st = state.stages.find((s) => s.id === id);
    const cur = (state.overrides.seeds || {})[id];
    const lp = (state.lpSeeds || {})[id];
    if (fill) $('#seedText').value = cur ? cur.join('\n') : '';
    $('#seedSource').textContent = cur ? _t('目前使用：上面手動填的順序。')
      : lp ? _t('目前使用：Liquipedia 官方種子 {l}', { l: join(lp.map((n, i) => `${i + 1}. ${n}`)) })
        : _t('目前使用：依第 1 輪對戰和實力值推算（還沒讀到 Liquipedia 的官方種子）。');
    const teams = new Set();
    state.fixtures.filter((f) => stageOf(f.start) === st).forEach((f) => { teams.add(f.p1); teams.add(f.p2); });
    $('#seedTeams').textContent = teams.size ? _t('這個階段的隊伍：{l}', { l: join([...teams]) }) : _t('這個階段還沒有對戰資料。');
  }

  function qfCandidates() {
    const po = state.stages.find((s) => s.type === 'playoffs');
    const fx = state.fixtures.filter((f) => stageOf(f.start) === po && !(f.status === 3 && !f.winner)).sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
    const seen = new Set();
    const out = [];
    for (const f of fx) {
      if (seen.has(f.p1) || seen.has(f.p2)) continue;
      seen.add(f.p1); seen.add(f.p2);
      out.push(f);
    }
    return out.slice(0, 4);
  }

  // keep: start from what the four boxes show now (a language switch), not from the saved order
  function renderBracket(keep) {
    const qf = qfCandidates();
    if (qf.length < 4) { $('#bracket').innerHTML = `<p class="empty">${esc(_t('八強對戰還沒公布。'))}</p>`; return; }
    const shown = [...document.querySelectorAll('[data-b]')].map((s) => s.value);
    const cur = keep && shown.length === 4 ? shown : state.overrides.bracket || qf.map((f) => f.id);
    const opts = (sel) => qf.map((f) => `<option value="${esc(f.id)}" ${f.id === sel ? 'selected' : ''}>${esc(f.p1)} vs ${esc(f.p2)}</option>`).join('');
    $('#bracket').innerHTML = [0, 1, 2, 3].map((i) =>
      `<div class="row" style="margin-bottom:6px"><span class="muted" style="min-width:120px">${esc(_t(i < 2 ? '上半區 第 {n} 場' : '下半區 第 {n} 場', { n: (i % 2) + 1 }))}</span><select data-b="${i}">${opts(cur[i])}</select></div>`).join('');
  }

  const logoKey = (name) => name.toLowerCase().replace(/\b(team|esports|e-sports|gaming|club)\b/g, '').replace(/[^a-z0-9]/g, '');
  function renderLogos() {
    const names = new Map();
    for (const f of state.fixtures) for (const n of [f.p1, f.p2]) if (n && !names.has(logoKey(n))) names.set(logoKey(n), n);
    const logos = state.logos || {};
    for (const k of Object.keys(logos)) if (!names.has(k)) names.set(k, k);
    const only = $('#onlyMissing').checked;
    const rows = [...names.entries()].sort((a, b) => a[1].localeCompare(b[1])).filter(([k]) => !only || !logos[k]).map(([k, n]) => {
      const img = logos[k] ? `<span class="badge logo"><img src="/logos/${k}.png?v=${esc(logos[k])}" alt=""></span>` : '<span class="badge ghost"></span>';
      return `<div class="logo-row">${img}<span class="lname">${esc(n)}<small>${esc(k)}</small></span>
        <label class="btn">${esc(_t('上傳'))}<input type="file" accept="image/*" data-logo="${esc(k)}" hidden></label>
        ${logos[k] ? `<button class="btn danger" data-logodel="${esc(k)}">${esc(_t('刪除'))}</button>` : ''}</div>`;
    });
    $('#logos').innerHTML = rows.join('') || `<p class="empty">${esc(_t('全部隊伍都有 logo 了。'))}</p>`;
  }

  // Draw any browser-readable image into a 128x128 transparent PNG (contain), return base64 without the data: prefix.
  function toPng128(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const c = document.createElement('canvas');
        c.width = 128; c.height = 128;
        const w = img.naturalWidth || 128, h = img.naturalHeight || 128;
        const s = 120 / Math.max(w, h);
        const dw = Math.round(w * s), dh = Math.round(h * s);
        const ctx = c.getContext('2d');
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, (128 - dw) / 2, (128 - dh) / 2, dw, dh);
        URL.revokeObjectURL(url);
        resolve(c.toDataURL('image/png').split(',')[1]);
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error(_t('讀不到這張圖片'))); };
      img.src = url;
    });
  }

  function renderEntries() {
    const names = Object.fromEntries(state.stages.map((s) => [s.id, s.name]));
    $('#entries').innerHTML = state.entries.length ? state.entries.map((e) =>
      `<div class="fx"><span class="when">${esc(_t(names[e.stage] || e.stage))}</span><span class="teams">${esc(entryName(e.name))} <small class="muted">${esc(_t('最後修改 {t}', { t: fmt(e.updatedAt) }))}</small></span>
       <button class="btn danger" data-del="${esc(e.id)}" data-name="${esc(entryName(e.name))}">${esc(_t('刪除'))}</button></div>`).join('') : `<p class="empty">${esc(_t('還沒有作業。'))}</p>`;
  }

  $('#loginForm').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    pw = $('#pw').value;
    await enter();
  });

  async function enter() {
    try {
      await call('/api/admin/check');
      try { sessionStorage.setItem('adminPw', pw); } catch { /* ignore */ }
      $('#loginCard').hidden = true;
      $('#panel').hidden = false;
      await load();
    } catch (e) {
      if (pw) toast(e.message, true);
    }
  }

  $('#onlyOpen').addEventListener('change', renderFixtures);
  $('#onlyMissing').addEventListener('change', renderLogos);
  document.addEventListener('change', async (ev) => {
    const inp = ev.target.closest && ev.target.closest('input[data-logo]');
    if (!inp || !inp.files || !inp.files[0]) return;
    try {
      const png = await toPng128(inp.files[0]);
      await call('/api/admin/logo', 'POST', { key: inp.dataset.logo, png });
      toast(_t('已上傳'));
      await load();
    } catch (e) {
      toast(e.message, true);
    } finally {
      inp.value = ''; // the same file again is a new change
    }
  });
  $('#seedStage').addEventListener('change', () => renderSeeds(true));

  $('#syncBtn').addEventListener('click', () => busy($('#syncBtn'), '同步中…（最多約 30 秒）', async () => {
    try {
      await call('/api/admin/sync', 'POST', {});
      toast(_t('同步完成'));
      await load();
    } catch (e) {
      toast(e.message, true);
    }
  }));

  // Liquipedia now (map names, results of stuck matches), from the data centre next to this browser (the cron's
  // requests are sometimes throttled)
  $('#lpBtn').addEventListener('click', () => busy($('#lpBtn'), '更新中…', async () => {
    try {
      const { results } = await call('/api/admin/lp-sync', 'POST', {});
      toast(results.length
        ? results.map((r) => `${r.ok ? _t('{s}：地圖名稱 {u} 場、結果 {r} 場', { s: _t(r.stage), u: r.updated, r: r.resolved }) : _t('{s}：失敗（HTTP {st}）', { s: _t(r.stage), st: r.status })}${r.colo ? _t('，{c}', { c: r.colo }) : ''}`).join(_t('；'))
        : _t('沒有需要從 Liquipedia 補的比賽'));
      await load();
    } catch (e) {
      toast(e.message, true);
    }
  }));

  $('#seedSave').addEventListener('click', async () => {
    const list = $('#seedText').value.split('\n').map((s) => s.trim()).filter(Boolean);
    try { await call('/api/admin/overrides', 'POST', { seeds: { [$('#seedStage').value]: list } }); toast(_t('已儲存')); await load(); } catch (e) { toast(e.message, true); }
  });
  $('#seedClear').addEventListener('click', async () => {
    try { await call('/api/admin/overrides', 'POST', { seeds: { [$('#seedStage').value]: [] } }); toast(_t('已清除')); await load(); } catch (e) { toast(e.message, true); }
  });
  $('#bracketSave').addEventListener('click', async () => {
    const ids = [...document.querySelectorAll('[data-b]')].map((s) => s.value);
    if (new Set(ids).size !== 4) { toast(_t('四個位置要選不同的比賽'), true); return; }
    try { await call('/api/admin/overrides', 'POST', { bracket: ids }); toast(_t('已儲存')); await load(); } catch (e) { toast(e.message, true); }
  });
  $('#bracketClear').addEventListener('click', async () => {
    try { await call('/api/admin/overrides', 'POST', { bracket: null }); toast(_t('已清除')); await load(); } catch (e) { toast(e.message, true); }
  });

  document.addEventListener('click', async (ev) => {
    const r = ev.target.closest('[data-res]');
    if (r) {
      try { await call('/api/admin/result', 'POST', { id: r.dataset.res, winner: Number(r.dataset.w) || null }); toast(_t('已更新')); await load(); } catch (e) { toast(e.message, true); }
      return;
    }
    const ko = ev.target.closest('[data-keyoff],[data-keyon]');
    if (ko) {
      const off = ko.dataset.keyoff;
      if (off && !window.confirm(_t('停用金鑰 {k}？之後可以在這裡恢復。', { k: ko.dataset.shown }))) return;
      try { await call('/api/admin/keys', 'POST', off ? { remove: off } : { restore: ko.dataset.keyon }); toast(_t(off ? '已停用' : '已恢復')); await loadKeys(); } catch (e) { toast(e.message, true); }
      return;
    }
    const ld = ev.target.closest('[data-logodel]');
    if (ld) {
      if (!window.confirm(_t('確定刪除這個 logo？'))) return;
      try { await call('/api/admin/logo', 'POST', { key: ld.dataset.logodel, png: null }); toast(_t('已刪除')); await load(); } catch (e) { toast(e.message, true); }
      return;
    }
    const d = ev.target.closest('[data-del]');
    if (d) {
      if (!window.confirm(_t('確定刪除「{n}」的作業？', { n: d.dataset.name }))) return;
      try { await call(`/api/entries/${d.dataset.del}`, 'DELETE', {}); toast(_t('已刪除')); await load(); } catch (e) { toast(e.message, true); }
    }
  });

  // ---------- language (public/i18n.js); the fixed text in admin.html switches by its data-i18n ----------
  function renderSwitch() {
    const b = $('#langBtn');
    const label = I18N.lang === 'en' ? _t('切換成中文') : _t('切換成英文');
    b.textContent = I18N.lang === 'en' ? '中文' : 'EN';
    b.title = label;
    b.setAttribute('aria-label', label);
  }
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
  $('#langBtn').addEventListener('click', () => {
    const f = () => I18N.setLang(I18N.lang === 'en' ? 'zh' : 'en');
    if (document.startViewTransition && !calm.matches && !document.hidden) document.startViewTransition(f); else f();
  });
  I18N.onChange(() => {
    renderSwitch();
    for (const b of document.querySelectorAll('[data-busy]')) b.textContent = _t(b.dataset.busy);
    if (!state) return;
    renderSync();
    renderKeys();
    renderFixtures();
    renderSeeds(false);
    renderBracket(true);
    renderLogos();
    renderEntries();
  });
  renderSwitch();

  if (pw) enter();
})();
