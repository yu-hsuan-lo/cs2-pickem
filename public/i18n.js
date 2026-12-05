'use strict';
// Language and colour theme for every page. Loaded in <head> so the theme is set before the first paint.
//
// The page code is written in Chinese: I18N.t('中文 {n}', { n }) returns the Chinese text as it is, or its English
// version from EN below when the page is in English (falling back to the Chinese text when EN has no entry).
// {name} placeholders are filled from `vars`; an English version may leave one out.
// The English is written for CS2 players (the in-game Pick'Em terms), not translated word for word.
(() => {
  const read = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
  const write = (k, v) => { try { localStorage.setItem(k, v); } catch { /* storage unavailable */ } };
  const root = document.documentElement;

  // ---------- theme: the saved choice, else the system setting ----------
  const media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: light)') : null;
  const savedTheme = () => { const v = read('theme'); return v === 'light' || v === 'dark' ? v : null; };
  const theme = () => savedTheme() || (media && media.matches ? 'light' : 'dark');
  function applyTheme() {
    const t = theme();
    root.dataset.theme = t;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = t === 'light' ? '#f6f1eb' : '#17110e';
  }
  applyTheme();
  if (media && media.addEventListener) media.addEventListener('change', () => { if (!savedTheme()) applyTheme(); });

  // ---------- language: the saved choice, else the browser language (Chinese → Chinese, anything else → English) ----------
  const browserLang = () => {
    const l = (navigator.languages && navigator.languages[0]) || navigator.language || '';
    return /^zh\b/i.test(l) ? 'zh' : 'en';
  };
  let lang = read('lang') === 'en' || read('lang') === 'zh' ? read('lang') : browserLang();
  if (root.hasAttribute('data-fixed-lang')) lang = 'zh';

  const EN = {
    // page shell (index.html)
    'CS2 作業通過機率': "CS2 Pick'Em Odds",
    '賽事競猜挑戰': "Pick'Em Challenge",
    '重新整理': 'Refresh',
    '載入中…': 'Loading…',
    '顯示實際結果': 'Show actual results',
    '← 左右滑動看完整對戰表 →': '← Swipe to see the full bracket →',
    '隊伍機率表': 'Team odds',
    '隊伍成績': 'Team results',
    '比較對象': 'Compare with',
    '不比較': 'No comparison',
    '已晉級': 'Advanced',
    '已淘汰': 'Eliminated',
    '資料來源：OddsPapi、Liquipedia': 'Data: OddsPapi, Liquipedia',
    '管理': 'Admin',
    '切換成英文': 'Switch to English',
    '切換成中文': 'Switch to Chinese',
    '切換淺色／深色': 'Toggle light / dark mode',
    '網站已更新': 'The site was updated',
    '重新載入': 'Reload',
    '關閉': 'Dismiss',
    '人機驗證沒有通過，請再試一次': "Couldn't verify you're human — please try again",

    // status line
    '剛剛': 'just now',
    '{n} 分鐘前': '{n}m ago',
    '{n} 小時前': '{n}h ago',
    '{n} 天前': '{n}d ago',
    '連線失敗，稍後自動重試': 'Connection lost — retrying shortly',
    '模擬失敗': 'Simulation failed',
    '資料檢查 {t}': 'Checked {t}',
    '賠率 {t}': 'odds {t}',
    '模擬 {n} 次': '{n} sims',
    '作業通過機率': "Pick'Em odds",
    '淘汰賽': 'Playoffs',

    // stage tabs and notice
    '未公布': 'TBA',
    '已結束': 'Finished',
    '可填寫': 'Open',
    '進行中': 'Live',
    '這個階段的對戰還沒公布，公布後就能填作業。': "This stage's matchups aren't out yet — you can add your picks once they are.",
    '這個階段已經結束。': 'This stage is over.',
    '遊戲內作業已鎖定': "In-game Pick'Em is locked",
    '這裡仍可補登你在遊戲裡填的作業': 'You can still add the picks you locked in-game',
    '開賽前填好作業 · 第一場 {t}': 'Picks lock when the first match starts · {t}',
    '第 {n} 輪': 'Round {n}',
    '{n} 場進行中': '{n} live',
    '拖動隊伍到 3:0／晉級／0:3 的圓圈（手機長按隊伍拖動，或先點隊伍再點圓圈）': 'Drag teams into the 3-0, Advance and 0-3 slots (on mobile, long-press to drag, or tap a team and then a slot)',
    '點對戰表裡的隊伍選勝方': 'Tap a team in the bracket to pick the winner',

    // pick boxes
    '3:0 · 晉級': '3-0',
    '3:1 3:2 · 晉級': 'Advance · 3-1 / 3-2',
    '0:3 · 淘汰': '0-3',
    '晉級': 'Adv',
    '淘汰': 'Out',
    '｜命中機率 {p}': ' · {p} to hit',
    '｜點一下換成選取的隊伍': ' · tap to swap in the selected team',
    '｜拖到其他圓圈可交換，點一下移除': ' · drag to another slot to swap, tap to remove',
    ' · 點圓圈放入': ' · tap a slot',
    '｜作業猜中': ' · correct pick',
    '{box} 已選滿 {n} 隊，拖到某個圓圈就能替換': '{box} is full ({n} teams) — drop onto a team there to replace it',

    // match cells
    '勝': 'W',
    '負': 'L',
    '推斷': 'inferred',
    '手動': 'manual',
    '收盤賠率': 'Closing odds',
    '最新賠率': 'Latest odds',
    '模型估計': 'Model estimate',
    '無資料': 'No data',
    '還沒有賠率，{t} 這屆還沒有比賽資料': "No odds yet, and {t} hasn't played at this Major",
    '點一下看每張地圖比分': 'Click for map scores',
    '大比分 {s}': 'Series {s}',
    '地圖 {n}': 'Map {n}',
    '即時比分': 'Live',
    '（{t}）': ' ({t})',
    '：': ': ',
    '，': ', ',
    '（賽前 {a}% : {b}%）': ' (pre-match {a}% : {b}%)',
    '依比分修正 {a}% : {b}%': 'Adjusted for the score: {a}% : {b}%',
    '加時': 'OT',
    '{a} vs {b} 每張地圖比分': '{a} vs {b} map scores',

    // projected matchups and playoffs
    '可能對戰：{m}': 'Projected: {m}',
    '模擬中 {p} 會出現': 'Happens in {p} of simulations',
    '這組其他可能：': 'Other possible matchups:',
    '可能': 'Proj.',
    '可能對戰': 'Projected',
    '確定對戰：{m}': 'Set: {m}',
    '依瑞士輪的配對規則，已經確定是這組（賽程還沒列出）': 'Settled by the Swiss pairing rules (not in the schedule yet)',
    '確定': 'Set',
    '待定': 'TBD',
    '每張地圖': 'Maps',
    '八強對戰公布後顯示淘汰賽對戰表。': 'The playoff bracket shows up once the quarterfinals are set.',
    '（預測）': '(your pick)',
    '最可能 {t} {p}': 'favorite: {t} {p}',
    '八強': 'Quarterfinals',
    '四強': 'Semifinals',
    '決賽': 'Grand Final',
    '冠軍': 'Champion',

    // what if
    '差距在模擬誤差內，方向不可靠': 'Within simulation noise — the direction isn’t reliable',
    '{team} 贏': '{team} wins',
    '勝率 {p}': '{p} to win',
    '通過機率': 'Pass odds',
    '三關全過機率': 'Odds to clear all 3',
    '進行中的比賽': 'Live now',
    '誰贏的話{w}': 'Your odds by result',

    // challenges and the Major Coin
    '填完全部 10 個預測': 'Make all 10 picks',
    '答對 5 個以上就過關': 'Get 5+ correct to pass',
    '已中 {h} · 已錯 {m} · 期望答對 {e}': '{h} correct · {m} wrong · {e} expected',
    '答對 {h} 個 · 答錯 {m} 個': '{h} correct · {m} wrong',
    '已中 {h} · 已錯 {m} · 已排定的對戰不論誰贏，都至少答對 5 個': '{h} correct · {m} wrong · 5+ whoever wins the matches already drawn',
    '已中 {h} · 已錯 {m} · 已排定的對戰不論誰贏，都到不了 5 個': '{h} correct · {m} wrong · can’t reach 5, whoever wins the matches already drawn',
    '結果': 'Result',
    '通過': 'Passed',
    '未通過': 'Failed',
    '選完後開始計算': 'Odds show up once all picks are in',
    '填完全部 7 個預測': 'Make all 7 picks',
    '填完 10 個預測': 'Make all 10 picks',
    '答對 5 個': 'Get 5 correct',
    '填完 7 個預測': 'Make all 7 picks',
    '八強猜中 2 個': 'Call 2 quarterfinal winners',
    '四強猜中 1 個': 'Call 1 semifinal winner',
    '猜中冠軍': 'Call the champion',
    '銅幣': 'Bronze',
    '銀幣': 'Silver',
    '金幣': 'Gold',
    '鑽石幣': 'Diamond',
    '銅': 'Bronze',
    '銀': 'Silver',
    '金': 'Gold',
    '鑽石': 'Diamond',
    '開通硬幣': 'Activate the coin',
    '已完成': 'done',
    '已失敗': 'failed',
    '沒有作業': 'No picks',
    '{a}：{b}': '{a}: {b}',
    '沒有用「{n}」這個名字填的作業': 'No picks under the name "{n}"',
    '再完成 {n} 項升級{c}': '{n} more to reach {c}',
    '全部挑戰完成': 'All challenges complete',
    '硬幣等級': 'Major Coin',
    '{a} / {b} 項挑戰': '{a}/{b} challenges',

    // trend chart
    '通過機率走勢': 'Odds over time',
    '計算中…': 'Calculating…',
    '{n} 場已打完': '{n} matches played',
    '{n} 的通過機率走勢，從 {a} 到 {b}': '{n}’s odds over time, from {a} to {b}',
    '{n} 的通過機率走勢，從 {a} 到 {b}；{s}從 {c} 到 {d}': '{n}’s odds over time, from {a} to {b}; {s} from {c} to {d}',
    '網站最佳預測的通過機率走勢，從 {a} 到 {b}': 'Odds over time for the site’s best picks, from {a} to {b}',
    '網站在這個階段開打前用「推薦作業」選出的組合，不是玩家填的作業，也不列入排名。': 'The site’s own picks, made with Suggest picks before the stage started. Not a player’s entry, and not ranked.',
    '網站開打前推薦的組合，不列入排名': 'The site’s suggested picks from before the stage started. Not ranked',
    '每場變化': 'Map by map',
    ' 結束': ' done',
    '，總比分 {s}': ', series {s}',
    '比分': 'Score',
    ' · 推斷': ' · inferred',
    '現在（比賽進行中）': 'Now (live)',
    '開打前': 'Before the stage',

    // panels
    '作業': "Pick'Em",
    '對戰公布後就能填作業。': 'You can add your picks once the matchups are out.',
    '修改「{n}」': 'Editing “{n}”',
    '填寫我的作業': 'New picks',
    '{n} 的作業': '{n}’s picks',
    '最後修改時間在這個階段開打之後': 'Last edited after this stage started',
    '開賽後修改': 'Edited late',
    '修改': 'Edit',
    '還沒有人填作業': 'No picks yet',
    '還沒有人填作業。': 'No picks yet.',
    '＋ 填寫我的作業': '+ Add my picks',
    '我': 'you',
    '作業排行榜': 'Leaderboard',
    '網站最佳預測': "Site's best picks",
    '{n} 份': '{n} entries',
    '點名字可以在對戰表上看他的作業。': 'Click a name to see their picks on the bracket.',

    // team table
    '對戰公布後顯示。': 'Shows up once the matchups are out.',
    '隊伍': 'Team',
    '戰績': 'Record',
    '3:0': '3-0',
    '0:3': '0-3',
    '晉級合計': 'Advance',
    '實力': 'Rating',
    '對上平均隊伍的單張地圖勝率': 'Chance to win a map against an average team',
    '進四強': 'Semis',
    '進決賽': 'Final',

    // pick form
    '你的名字（公開顯示）': 'Display name (public)',
    '你的 PIN': 'Your PIN',
    '設定 PIN（4–12 字，修改時要用）': 'Set a PIN (4–12 characters, needed to edit)',
    '儲存修改': 'Save changes',
    '儲存作業': 'Save picks',
    '取消': 'Cancel',
    '刪除這份作業': 'Delete these picks',
    '請照你在遊戲內實際填的作業輸入。之後修改或刪除需要 PIN。': 'Enter the picks you actually locked in-game. You’ll need your PIN to edit or delete them.',
    '點對戰表裡的隊伍選勝方：先選 4 個八強勝方，四強從你選的隊伍裡挑，再挑冠軍。': 'Tap teams in the bracket: pick 4 quarterfinal winners, then 2 semifinal winners from those, then the champion.',
    '推薦作業': 'Suggest picks',
    '清除': 'Clear',
    '拖動隊伍做出選擇': 'Drag teams to pick',
    '把隊伍拖到 3:0／3:1 3:2／0:3 的圓圈；手機長按隊伍即可拖動，也可以先點隊伍再點圓圈。點圓圈裡的隊伍可移除。': 'Drag teams into the 3-0, Advance and 0-3 slots. On mobile, long-press to drag, or tap a team and then a slot. Tap a team in a slot to remove it.',
    '輸入「{n}」的 PIN': 'Enter the PIN for “{n}”',
    '目前無法推薦': 'Can’t suggest picks right now',
    '已填入模擬中通過機率最高的組合': 'Filled in the picks with the best simulated odds',
    '要選滿 2 隊 3:0、6 隊晉級、2 隊 0:3': 'Pick 2 teams to go 3-0, 6 to advance and 2 to go 0-3',
    '八強、四強、冠軍都要選': 'Pick your quarterfinal and semifinal winners and a champion',
    '請輸入名字': 'Enter a name',
    'PIN 至少 4 個字': 'Your PIN needs at least 4 characters',
    '儲存失敗': 'Couldn’t save',
    '已儲存！排行榜更新中…': 'Saved! Updating the leaderboard…',
    '確定刪除「{n}」的作業？': 'Delete the picks for “{n}”?',
    '刪除失敗': 'Couldn’t delete',
    '已刪除': 'Deleted',

    // server errors (src/worker.js)
    '格式錯誤': 'Something went wrong with that request',
    'PIN 需要 4 到 12 個字元': 'Your PIN needs 4 to 12 characters',
    '這個網路新增太多份作業了，請過一小時再試': 'Too many new entries from your network — try again in an hour',
    '未知的階段': 'Unknown stage',
    '需要 2 隊 3-0、6 隊晉級、2 隊 0-3': 'You need 2 teams at 3-0, 6 advancing and 2 at 0-3',
    '隊名格式錯誤': 'Invalid team name',
    '同一隊不能選兩次': 'You can’t pick the same team twice',
    '需要 4 個八強勝方、2 個四強勝方、1 個冠軍': 'You need 4 quarterfinal winners, 2 semifinal winners and a champion',
    '選擇重複或格式錯誤': 'Duplicate or invalid picks',
    '四強和冠軍要從前一輪選的隊伍中挑': 'Semifinal and champion picks have to come from your earlier picks',
    '這個階段的對戰還沒公布': 'This stage’s matchups aren’t out yet',
    '有隊伍不在這個階段': 'Some of those teams aren’t in this stage',
    '這個階段的作業已經額滿': 'This stage is full',
    '這個名字在這個階段已經有人用了': 'That name is already taken for this stage',
    '這個名字保留給網站使用': "That name is reserved for the site's own picks",
    '找不到這份作業': 'Those picks no longer exist',
    '嘗試太多次，請一小時後再試': 'Too many attempts — try again in an hour',
    '管理員密碼錯誤': 'Wrong admin password',
    'PIN 錯誤': 'Wrong PIN',
    '請求太頻繁，請稍後再試': 'Slow down — too many requests',
    '不接受跨站請求': 'Cross-site requests aren’t allowed',
    '伺服器錯誤': 'Server error',
  };

  function t(zh, vars) {
    if (zh == null) return '';
    let s = lang === 'en' && Object.prototype.hasOwnProperty.call(EN, zh) ? EN[zh] : String(zh);
    if (vars) s = s.replace(/\{(\w+)\}/g, (m, k) => (Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : m));
    return s;
  }

  // Static text in the HTML: data-i18n (text), data-i18n-title, data-i18n-aria (aria-label) hold the Chinese text.
  // pages marked data-fixed-lang (the admin page) stay in Chinese and only use the theme
  const fixed = root.hasAttribute('data-fixed-lang');
  function applyStatic() {
    if (fixed) return;
    root.lang = lang === 'en' ? 'en' : 'zh-Hant';
    for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
    for (const el of document.querySelectorAll('[data-i18n-title]')) el.title = t(el.dataset.i18nTitle);
    for (const el of document.querySelectorAll('[data-i18n-aria]')) el.setAttribute('aria-label', t(el.dataset.i18nAria));
    const title = document.querySelector('title[data-i18n]');
    if (title) document.title = t(title.dataset.i18n);
  }
  if (!fixed) root.lang = lang === 'en' ? 'en' : 'zh-Hant';

  const listeners = [];
  window.I18N = {
    t,
    get lang() { return lang; },
    get locale() { return lang === 'en' ? 'en-US' : 'zh-TW'; },
    get theme() { return theme(); },
    setLang(l) {
      lang = l === 'en' ? 'en' : 'zh';
      write('lang', lang);
      applyStatic();
      listeners.forEach((f) => f());
    },
    toggleTheme() {
      write('theme', theme() === 'light' ? 'dark' : 'light');
      applyTheme();
      listeners.forEach((f) => f());
    },
    onChange(f) { listeners.push(f); },
    applyStatic,
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', applyStatic);
  else applyStatic();
})();
