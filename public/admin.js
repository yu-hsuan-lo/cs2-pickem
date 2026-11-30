'use strict';
(() => {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (iso) => (iso ? new Date(iso).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) : '—');
  const STATUS = { 0: '未開始', 1: '進行中', 2: '已結束', 3: '取消' };
  let pw = '';
  try { pw = sessionStorage.getItem('adminPw') || ''; } catch { /* storage unavailable */ }
  let state = null;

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
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    return j;
  }

  const stageOf = (iso) => state.stages.find((s) => Date.parse(iso) >= Date.parse(s.from) && Date.parse(iso) < Date.parse(s.to));

  async function load() {
    const [s, meta] = await Promise.all([fetch('/api/state', { cache: 'no-store' }).then((r) => r.json()), call('/api/admin/meta')]);
    state = s.state;
    renderSync(meta);
    loadKeys();
    renderFixtures();
    renderSeeds();
    renderBracket();
    renderLogos();
    renderEntries();
  }

  function renderSync(meta) {
    const q = meta.quota || {};
    const perKey = Array.isArray(q.keys) && q.keys.length > 1
      ? `（${q.keys.map((k, i) => `金鑰 ${i + 1}：${k.used}/${k.limit}`).join('、')}）` : '';
    const pace = meta.pace
      ? `<br>更新速度 ×${meta.speed}：賽程每 ${meta.pace.fxGap} 分鐘，比賽中比分每 ${meta.pace.liveGap} 分鐘、每場最多 ${meta.pace.liveMax} 次` : '';
    $('#syncInfo').innerHTML = `API 額度：${q.used ?? '—'} / ${q.limit ?? '—'}${perKey}　今天還可用：${meta.budgetLeftToday ?? '—'}${pace}<br>
      上次排程：${fmt(meta.lastRun)}　賽程：${fmt(meta.lastFixtures)}　賠率：${fmt(meta.lastOdds)}`;
    $('#log').textContent = (meta.log || []).map((l) => `${fmt(l.t)}  ${l.ep.padEnd(9)} ${String(l.st).padEnd(4)} ${l.note || ''}`).join('\n') || '還沒有紀錄';
  }

  // OddsPapi keys in spending order (only their first and last 4 characters ever reach this page)
  async function loadKeys() {
    try {
      const k = await call('/api/admin/keys');
      const used = (x) => (x.limit != null ? ` · 已用 ${x.used}/${x.limit}` : ' · 額度下次排程時查詢');
      const on = (x, i) => `<div class="fx"><span class="when">第 ${i + 1} 把</span><span class="teams"><code>${esc(x.shown)}</code> <small class="muted">${x.src === 'secret' ? 'Worker secret' : '管理頁新增'}${used(x)}</small></span>${x.src === 'admin' ? `<button class="btn danger" data-keyoff="${esc(x.id)}" data-shown="${esc(x.shown)}">停用</button>` : ''}</div>`;
      const off = (x) => `<div class="fx"><span class="when">已停用</span><span class="teams"><code>${esc(x.shown)}</code> <small class="muted">${fmt(x.at)} 停用</small></span><button class="btn" data-keyon="${esc(x.id)}">恢復</button></div>`;
      $('#keys').innerHTML = k.keys.map(on).join('') + k.removed.map(off).join('');
    } catch (e) {
      $('#keys').textContent = e.message;
    }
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
      toast(`已新增 ${r.shown}（本月已用 ${r.used}/${r.limit}）`);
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
      const src = f.winner ? ({ admin: '手動', lp: 'Liquipedia' }[f.wsrc] || 'API') : '';
      return `<div class="fx">
        <span class="when">${esc(st ? st.name : '')}<br>${fmt(f.start)}</span>
        <span class="teams">${esc(f.p1)} vs ${esc(f.p2)} <small class="muted">${STATUS[f.status] ?? ''}${f.score ? ` · ${esc(f.score)}` : ''}${src ? ` · ${src}` : ''}</small></span>
        <button class="btn ${f.winner === 1 ? 'on' : ''}" data-res="${esc(f.id)}" data-w="1">${esc(f.p1)} 勝</button>
        <button class="btn ${f.winner === 2 ? 'on' : ''}" data-res="${esc(f.id)}" data-w="2">${esc(f.p2)} 勝</button>
        <button class="btn" data-res="${esc(f.id)}" data-w="0">清除</button>
      </div>`;
    }).join('') : '<p class="empty">沒有需要處理的比賽。</p>';
  }

  function renderSeeds() {
    const sel = $('#seedStage');
    const swiss = state.stages.filter((s) => s.type === 'swiss');
    if (!sel.options.length) sel.innerHTML = swiss.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('');
    const id = sel.value;
    const st = state.stages.find((s) => s.id === id);
    const cur = (state.overrides.seeds || {})[id];
    const lp = (state.lpSeeds || {})[id];
    $('#seedText').value = cur ? cur.join('\n') : '';
    $('#seedSource').textContent = cur ? '目前使用：上面手動填的順序。'
      : lp ? `目前使用：Liquipedia 官方種子 ${lp.map((n, i) => `${i + 1}. ${n}`).join('、')}`
        : '目前使用：依第 1 輪對戰和實力值推算（還沒讀到 Liquipedia 的官方種子）。';
    const teams = new Set();
    state.fixtures.filter((f) => stageOf(f.start) === st).forEach((f) => { teams.add(f.p1); teams.add(f.p2); });
    $('#seedTeams').textContent = teams.size ? `這個階段的隊伍：${[...teams].join('、')}` : '這個階段還沒有對戰資料。';
  }

  function qfCandidates() {
    const po = state.stages.find((s) => s.type === 'playoffs');
    const fx = state.fixtures.filter((f) => stageOf(f.start) === po && f.status !== 3).sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
    const seen = new Set();
    const out = [];
    for (const f of fx) {
      if (seen.has(f.p1) || seen.has(f.p2)) continue;
      seen.add(f.p1); seen.add(f.p2);
      out.push(f);
    }
    return out.slice(0, 4);
  }

  function renderBracket() {
    const qf = qfCandidates();
    if (qf.length < 4) { $('#bracket').innerHTML = '<p class="empty">八強對戰還沒公布。</p>'; return; }
    const cur = state.overrides.bracket || qf.map((f) => f.id);
    const opts = (sel) => qf.map((f) => `<option value="${esc(f.id)}" ${f.id === sel ? 'selected' : ''}>${esc(f.p1)} vs ${esc(f.p2)}</option>`).join('');
    $('#bracket').innerHTML = [0, 1, 2, 3].map((i) =>
      `<div class="row" style="margin-bottom:6px"><span class="muted" style="width:120px">${i < 2 ? '上半區' : '下半區'} 第 ${(i % 2) + 1} 場</span><select data-b="${i}">${opts(cur[i])}</select></div>`).join('');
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
        <input type="file" accept="image/*" data-logo="${esc(k)}">
        ${logos[k] ? `<button class="btn danger" data-logodel="${esc(k)}">刪除</button>` : ''}</div>`;
    });
    $('#logos').innerHTML = rows.join('') || '<p class="empty">全部隊伍都有 logo 了。</p>';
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
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('讀不到這張圖片')); };
      img.src = url;
    });
  }

  function renderEntries() {
    const names = Object.fromEntries(state.stages.map((s) => [s.id, s.name]));
    $('#entries').innerHTML = state.entries.length ? state.entries.map((e) =>
      `<div class="fx"><span class="when">${esc(names[e.stage] || e.stage)}</span><span class="teams">${esc(e.name)} <small class="muted">最後修改 ${fmt(e.updatedAt)}</small></span>
       <button class="btn danger" data-del="${esc(e.id)}" data-name="${esc(e.name)}">刪除</button></div>`).join('') : '<p class="empty">還沒有作業。</p>';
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
      toast('已上傳');
      await load();
    } catch (e) {
      toast(e.message, true);
    }
  });
  $('#seedStage').addEventListener('change', renderSeeds);

  $('#syncBtn').addEventListener('click', async () => {
    const b = $('#syncBtn');
    b.disabled = true;
    b.textContent = '同步中…（最多約 30 秒）';
    try {
      await call('/api/admin/sync', 'POST', {});
      toast('同步完成');
      await load();
    } catch (e) {
      toast(e.message, true);
    } finally {
      b.disabled = false;
      b.textContent = '立即同步（會用 API 額度）';
    }
  });

  // Liquipedia now (map names, results of stuck matches), from the data centre next to this browser (the cron's
  // requests are sometimes throttled)
  $('#lpBtn').addEventListener('click', async () => {
    const b = $('#lpBtn');
    b.disabled = true;
    b.textContent = '更新中…';
    try {
      const { results } = await call('/api/admin/lp-sync', 'POST', {});
      toast(results.length
        ? results.map((r) => `${r.stage}：${r.ok ? `地圖名稱 ${r.updated} 場、結果 ${r.resolved} 場` : `失敗（HTTP ${r.status}）`}${r.colo ? `，${r.colo}` : ''}`).join('；')
        : '沒有需要從 Liquipedia 補的比賽');
      await load();
    } catch (e) {
      toast(e.message, true);
    } finally {
      b.disabled = false;
      b.textContent = '從 Liquipedia 更新';
    }
  });

  $('#seedSave').addEventListener('click', async () => {
    const list = $('#seedText').value.split('\n').map((s) => s.trim()).filter(Boolean);
    try { await call('/api/admin/overrides', 'POST', { seeds: { [$('#seedStage').value]: list } }); toast('已儲存'); await load(); } catch (e) { toast(e.message, true); }
  });
  $('#seedClear').addEventListener('click', async () => {
    try { await call('/api/admin/overrides', 'POST', { seeds: { [$('#seedStage').value]: [] } }); toast('已清除'); await load(); } catch (e) { toast(e.message, true); }
  });
  $('#bracketSave').addEventListener('click', async () => {
    const ids = [...document.querySelectorAll('[data-b]')].map((s) => s.value);
    if (new Set(ids).size !== 4) { toast('四個位置要選不同的比賽', true); return; }
    try { await call('/api/admin/overrides', 'POST', { bracket: ids }); toast('已儲存'); await load(); } catch (e) { toast(e.message, true); }
  });
  $('#bracketClear').addEventListener('click', async () => {
    try { await call('/api/admin/overrides', 'POST', { bracket: null }); toast('已清除'); await load(); } catch (e) { toast(e.message, true); }
  });

  document.addEventListener('click', async (ev) => {
    const r = ev.target.closest('[data-res]');
    if (r) {
      try { await call('/api/admin/result', 'POST', { id: r.dataset.res, winner: Number(r.dataset.w) || null }); toast('已更新'); await load(); } catch (e) { toast(e.message, true); }
      return;
    }
    const ko = ev.target.closest('[data-keyoff],[data-keyon]');
    if (ko) {
      const off = ko.dataset.keyoff;
      if (off && !window.confirm(`停用金鑰 ${ko.dataset.shown}？之後可以在這裡恢復。`)) return;
      try { await call('/api/admin/keys', 'POST', off ? { remove: off } : { restore: ko.dataset.keyon }); toast(off ? '已停用' : '已恢復'); await loadKeys(); } catch (e) { toast(e.message, true); }
      return;
    }
    const ld = ev.target.closest('[data-logodel]');
    if (ld) {
      if (!window.confirm('確定刪除這個 logo？')) return;
      try { await call('/api/admin/logo', 'POST', { key: ld.dataset.logodel, png: null }); toast('已刪除'); await load(); } catch (e) { toast(e.message, true); }
      return;
    }
    const d = ev.target.closest('[data-del]');
    if (d) {
      if (!window.confirm(`確定刪除「${d.dataset.name}」的作業？`)) return;
      try { await call(`/api/entries/${d.dataset.del}`, 'DELETE', {}); toast('已刪除'); await load(); } catch (e) { toast(e.message, true); }
    }
  });

  if (pw) enter();
})();
