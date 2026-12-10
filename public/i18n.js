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
    '把隊伍拖到下一輪或冠軍（手機長按隊伍拖動）': 'Drag teams into the next round or straight to Champion (on mobile, long-press to drag)',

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
    '升到{c}的機率': 'Odds to reach {c}',
    '硬幣升級機率': 'Coin upgrade odds',
    '已升級': 'Upgraded',
    '沒升級': 'No upgrade',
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
    '升級機率走勢': 'Upgrade odds over time',
    '{n} 的升級機率走勢，從 {a} 到 {b}': '{n}’s upgrade odds over time, from {a} to {b}',
    '{n} 的升級機率走勢，從 {a} 到 {b}；{s}從 {c} 到 {d}': '{n}’s upgrade odds over time, from {a} to {b}; {s} from {c} to {d}',
    '計算中…': 'Calculating…',
    '{n} 場已打完': '{n} matches played',
    '{n} 的通過機率走勢，從 {a} 到 {b}': '{n}’s odds over time, from {a} to {b}',
    '{n} 的通過機率走勢，從 {a} 到 {b}；{s}從 {c} 到 {d}': '{n}’s odds over time, from {a} to {b}; {s} from {c} to {d}',
    '網站最佳預測的通過機率走勢，從 {a} 到 {b}': 'Odds over time for the site’s best picks, from {a} to {b}',
    '網站最佳預測的升級機率走勢，從 {a} 到 {b}': 'Upgrade odds over time for the site’s best picks, from {a} to {b}',
    '網站在這個階段開打前用「推薦作業」選出的組合，不是玩家填的作業，也不列入排名。': 'The site’s own picks, made with Suggest picks before the stage started. Not a player’s entry, and not ranked.',
    '網站用這個階段開打前的資料、以「推薦作業」重建的組合，不是玩家填的作業，也不列入排名。': 'The site’s own picks, rebuilt with Suggest picks from the data as it stood before the stage started. Not a player’s entry, and not ranked.',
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
    '把隊伍拖到下一輪的位置選勝方，也可以直接拖到冠軍，前面的勝場會自動填好。手機長按隊伍即可拖動；點隊伍則是選它贏那一場，再點一次取消。': 'Drag a team into the next round to pick it to win, or straight to Champion: its earlier wins fill in on the way. On mobile, long-press a team to drag it. Tapping a team picks it to win that match; tap again to undo.',
    '拖入勝方': 'Drag the winner here',
    '拖入冠軍': 'Drag your champion here',
    '拖到下一輪或冠軍；點一下選它贏這場': 'Drag to the next round or to Champion; click to pick it to win this match',
    '推薦作業': 'Suggest picks',
    '清除': 'Clear',
    '拖動隊伍做出選擇': 'Drag teams to pick',
    '把隊伍拖到 3:0／3:1 3:2／0:3 的圓圈；手機長按隊伍即可拖動，也可以先點隊伍再點圓圈。點圓圈裡的隊伍可移除。': 'Drag teams into the 3-0, Advance and 0-3 slots. On mobile, long-press to drag, or tap a team and then a slot. Tap a team in a slot to remove it.',
    '輸入「{n}」的 PIN': 'Enter the PIN for “{n}”',
    '目前無法推薦': 'Can’t suggest picks right now',
    '已填入模擬中通過機率最高的組合': 'Filled in the picks with the best simulated odds',
    '已填入模擬中硬幣升級機率最高的組合': 'Filled in the picks with the best simulated odds to upgrade your coin',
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

    // admin page (admin.html, admin.js) and the errors only it gets (src/worker.js)
    '作業網站管理': "CS2 Pick'Em Odds admin",
    '← 回到排行榜': '← Back to the leaderboard',
    '登入': 'Log in',
    '管理員密碼': 'Admin password',
    '資料同步': 'Data sync',
    '從 Liquipedia 更新': 'Update from Liquipedia',
    '立即同步（會用 API 額度）': 'Sync now (uses API quota)',
    'OddsPapi 金鑰': 'OddsPapi keys',
    '先用管理頁新增的金鑰，都用完才用 Worker secret；同一組裡每次請求都用剩餘額度最多的那把。所有金鑰的額度加總後分配到每天。新增前會先向 OddsPapi 確認金鑰有效（查詢不花額度）。停用的金鑰隨時可以恢復。':
      'Keys added here are used first, and the Worker secrets only once those are used up; within each group, every request goes to the key with the most quota left. The quotas of all keys are added up and spread over the days. A new key is checked with OddsPapi before it’s added (the check costs no quota). A disabled key can be restored at any time.',
    '新增金鑰': 'Add key',
    '比賽結果': 'Match results',
    '只顯示沒有勝方的已開賽比賽': 'Only started matches without a winner',
    'API 沒給比分的比賽，開賽 3 小時後會自動從 Liquipedia 補結果；補不到再在這裡手動指定勝方。手動結果不會被 API 蓋掉；按「清除」會交回自動判斷。':
      'When the API has no score for a match, the result is filled in from Liquipedia 3 hours after the start; if that fails too, set the winner here. A manual result is never overwritten by the API; “Clear” hands the match back to the automatic sources.',
    '種子順序（選填）': 'Seed order (optional)',
    '只影響未來輪次配對時的同分排序。不填就用 Liquipedia 的官方種子，讀不到時依第 1 輪對戰和實力值推算。要改才填：一行一隊，從 1 號種子開始。':
      'Only affects how tied teams are ordered when future rounds are paired. Left empty, the official seeding from Liquipedia is used, or, when that can’t be read, an order worked out from round 1 and the ratings. Only fill it in to change it: one team per line, starting with seed 1.',
    '儲存': 'Save',
    '清除覆寫': 'Clear override',
    '1 號種子隊名\n2 號種子隊名\n…': 'Seed 1 team\nSeed 2 team\n…',
    '淘汰賽對陣順序（選填）': 'Playoff bracket order (optional)',
    '預設依八強賽時間排序：第 1、2 場勝方打一場四強，第 3、4 場勝方打另一場。四強對戰公布後會自動修正。':
      'By default the quarterfinals are ordered by start time: the winners of matches 1 and 2 meet in one semifinal, and the winners of 3 and 4 in the other. This corrects itself once the semifinals are drawn.',
    '隊伍 Logo': 'Team logos',
    '只顯示還沒有 logo 的隊伍': 'Only teams without a logo',
    '上傳 PNG／JPG／SVG／WebP 都可以，會自動縮成 128×128 透明 PNG。沒有 logo 的隊伍會顯示隊名縮寫。':
      'Upload a PNG, JPG, SVG or WebP; it’s resized to a 128×128 transparent PNG. Teams without a logo show an abbreviation of their name.',
    '作業管理': 'Entries',
    '、': ', ',
    '；': '; ',
    '（{d}）': ' ({d})',
    '未開始': 'Not started',
    '已取消': 'Cancelled',
    '更新速度 ×{s}：賽程每 {f} 分鐘，比賽中比分每 {l} 分鐘': 'Speed ×{s}: fixtures every {f} min, live scores every {l} min',
    'API 額度：{u} / {l}　今天還可用：{b}': 'API quota: {u} / {l} · Left today: {b}',
    '上次排程：{r}　賽程：{f}　賠率：{o}': 'Last run: {r} · Fixtures: {f} · Odds: {o}',
    '還沒有紀錄': 'Nothing logged yet',
    ' · 已用 {u}/{l}，剩 {r}': ' · used {u}/{l}, {r} left',
    ' · 額度下次排程時查詢': ' · quota checked on the next run',
    '管理頁新增': 'Added here',
    '停用': 'Disable',
    '已停用': 'Disabled',
    '恢復': 'Restore',
    '已恢復': 'Restored',
    '已新增 {k}（本月已用 {u}/{l}）': 'Added {k} ({u}/{l} used this month)',
    '{t} 勝': '{t} won',
    '沒有需要處理的比賽。': 'No matches need attention.',
    '目前使用：上面手動填的順序。': 'In use: the order entered above.',
    '目前使用：Liquipedia 官方種子 {l}': 'In use: the official seeding from Liquipedia: {l}',
    '目前使用：依第 1 輪對戰和實力值推算（還沒讀到 Liquipedia 的官方種子）。': 'In use: an order worked out from round 1 and the ratings (the official seeding from Liquipedia hasn’t been read yet).',
    '這個階段的隊伍：{l}': 'Teams in this stage: {l}',
    '這個階段還沒有對戰資料。': 'No matches for this stage yet.',
    '八強對戰還沒公布。': 'The quarterfinals aren’t drawn yet.',
    '上半區 第 {n} 場': 'Top half, match {n}',
    '下半區 第 {n} 場': 'Bottom half, match {n}',
    '刪除': 'Delete',
    '上傳': 'Upload',
    '全部隊伍都有 logo 了。': 'Every team has a logo.',
    '讀不到這張圖片': 'Couldn’t read that image',
    '最後修改 {t}': 'last edited {t}',
    '還沒有作業。': 'No entries yet.',
    '已上傳': 'Uploaded',
    '同步中…（最多約 30 秒）': 'Syncing… (up to about 30 s)',
    '同步完成': 'Sync done',
    '更新中…': 'Updating…',
    '{s}：地圖名稱 {u} 場、結果 {r} 場': '{s}: map names: {u}, results: {r}',
    '{s}：失敗（HTTP {st}）': '{s}: failed (HTTP {st})',
    '，{c}': ', {c}',
    '沒有需要從 Liquipedia 補的比賽': 'Nothing needs filling in from Liquipedia',
    '已儲存': 'Saved',
    '已清除': 'Cleared',
    '四個位置要選不同的比賽': 'Pick a different match for each of the four slots',
    '已更新': 'Updated',
    '停用金鑰 {k}？之後可以在這裡恢復。': 'Disable key {k}? You can restore it here later.',
    '確定刪除這個 logo？': 'Delete this logo?',
    '密碼錯太多次，請一小時後再試': 'Too many wrong passwords — try again in an hour',
    '沒有設定 LIQUIPEDIA_UA': 'LIQUIPEDIA_UA isn’t set',
    '金鑰格式不對，應該像 xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx': 'That isn’t a key; it should look like xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx',
    '這把金鑰已經設定成 Worker secret，目前停用中，按「恢復」就能再用': 'This key is already a Worker secret and is disabled; click “Restore” to use it again',
    '這把金鑰已經在使用中': 'This key is already in use',
    'OddsPapi 不接受這把金鑰': 'OddsPapi didn’t accept this key',
    '連不上 OddsPapi，請稍後再試': 'Couldn’t reach OddsPapi — try again later',
    '至少要留一把金鑰在使用中': 'At least one key has to stay in use',
    '這把金鑰已經停用了': 'This key is already disabled',
    '這把金鑰沒有停用': 'This key isn’t disabled',
    '找不到這把金鑰': 'Key not found',
    '隊伍代號格式錯誤': 'Invalid team slug',
    '圖片必須是 PNG，且小於 300KB': 'The image must be a PNG under 300 KB',

    // sync log notes (src/worker.js, sync's log), translated part by part
    '金鑰 {n}': 'key {n}',
    '{n} 場': 'matches: {n}',
    '（比分不完整，稍後再查）': ' (score incomplete, checking again later)',
    '更新 {n} 場': 'updated: {n}',
    ' 地圖 {s1}:{s2} 回合 {r1}:{r2}': ' maps {s1}:{s2} rounds {r1}:{r2}',
    '（{c}）': ' ({c})',
    ' 更新 {n} 場地圖名稱': ', map names: {n}',
    '、補 {n} 場結果': ', results: {n}',
    '網站最佳預測：{s}': 'Site’s best picks: {s}',
    '（用開賽前的資料重建）': ' (rebuilt from pre-lock data)',
    ' 通過機率 {p}%': ', pass odds {p}%',
    '、更新種子順序': ', seeding updated',
    '，{n} 分鐘後再試': ', retrying in {n} min',
  };

  function t(zh, vars) {
    if (zh == null) return '';
    let s = lang === 'en' && Object.prototype.hasOwnProperty.call(EN, zh) ? EN[zh] : String(zh);
    if (vars) s = s.replace(/\{(\w+)\}/g, (m, k) => (Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : m));
    return s;
  }

  // Static text in the HTML: data-i18n (text), data-i18n-title, data-i18n-aria (aria-label), data-i18n-ph
  // (placeholder) hold the Chinese text.
  function applyStatic() {
    root.lang = lang === 'en' ? 'en' : 'zh-Hant';
    for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
    for (const el of document.querySelectorAll('[data-i18n-title]')) el.title = t(el.dataset.i18nTitle);
    for (const el of document.querySelectorAll('[data-i18n-aria]')) el.setAttribute('aria-label', t(el.dataset.i18nAria));
    for (const el of document.querySelectorAll('[data-i18n-ph]')) el.placeholder = t(el.dataset.i18nPh);
    const title = document.querySelector('title[data-i18n]');
    if (title) document.title = t(title.dataset.i18n);
  }
  root.lang = lang === 'en' ? 'en' : 'zh-Hant';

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
