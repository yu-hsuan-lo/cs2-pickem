# 開發文件

[CS2 作業通過機率](README.md)的開發、部署和維護說明。網站介紹見 [README](README.md)。

網址：https://cs2.majorpickem.workers.dev/（Worker 名稱 `cs2`，Cloudflare 帳號的 workers.dev 子網域 `majorpickem`）。2026-12-01 前是 `cs2-pickem.cs2-pickem.workers.dev`，換子網域後舊網址已失效；舊的 `cs2-pickem` Worker 已刪除，不要再用這個名字部署（會多一個排程同步同一個 D1）。

- **前端**：`public/`，純 HTML/CSS/JS。模擬在瀏覽器的 Web Worker 裡跑（`sim-core.js`）。中英文、深淺色見下方〈語言與主題〉。
- **後端**：`src/worker.js`，Cloudflare Worker 加 D1 資料庫。它每分鐘跑一次排程，依額度決定這次要不要向 OddsPapi 抓賽程、比分和賠率。
- **資料來源**：OddsPapi 免費方案，每月 250 次請求，每月 1 號 UTC 00:00 重置。
  - `/v4/historical-odds` 不算額度，但只能查已結束的比賽，所以拿來補抓收盤賠率。
  - 程式會依剩下的比賽日自動分配每天的額度。

## 常用指令

```bash
npm run dev            # 本機測試（http://localhost:8787）
npm run deploy         # 部署到 Cloudflare
npm run backfill       # 用本機重新抓已結束比賽的勝負和收盤賠率，產生 seed/seed.sql（會用額度）
node scripts/test-sim.mjs   # 用 seed 資料測模擬引擎
node scripts/browser-check.mjs out/ --live --tab s2   # 用無頭 Chromium 開線上網站，截圖並檢查走勢圖（安裝方式見腳本開頭）
```

## 密碼與金鑰

- 本機的金鑰和密碼放在 `.dev.vars`，這個檔案不會上傳。
- 線上版的金鑰和密碼要用 `npx wrangler secret put ODDSPAPI_KEY` 和 `npx wrangler secret put ADMIN_PASSWORD` 設定。
- 可以放多把 OddsPapi 金鑰：`ODDSPAPI_KEY`、`ODDSPAPI_KEY_2`、`ODDSPAPI_KEY_3`…（最多到 `_10`）。
  - 每把的額度會加總，用來分配每天能用的次數。
  - 金鑰沒有先後順序，平均使用：每次要花額度的請求都用剩餘次數最多的那把，每把保留 2 次不用。不花額度的 `/historical-odds` 也用剩最多的那把。
  - 管理頁會分別列出每把的用量。
- 也可以在管理頁的「OddsPapi 金鑰」直接新增金鑰，不用部署：
  - 新增前會先打免費的 `/account` 確認金鑰有效，存在 D1 的 `api_keys` 表。
  - 和 secret 的金鑰一起平均使用，沒有先後。
  - 管理頁只看得到金鑰的前後 4 碼。停用只是標記，隨時可以恢復；secret 的金鑰只能用 wrangler 改。
- Turnstile（新增作業時的人機驗證）：公開的 site key 放在 `wrangler.jsonc` 的 `vars.TURNSTILE_SITEKEY`，secret 用 `npx wrangler secret put TURNSTILE_SECRET` 設定。兩個都有才會啟用，沒設定時新增作業不做人機驗證。

## 語言與主題

- `public/i18n.js` 在 `<head>` 載入，負責語言和深淺色，`index.html` 和 `admin.html` 共用。
- 程式裡的文字都寫中文，用 `_t('中文 {n}', { n })` 包起來；英文版從 `i18n.js` 的 `EN` 對照表查，查不到就顯示中文。改中文文字時，要一起改 `EN` 裡同一句的 key。
  - 英文是寫給 CS2 玩家看的在地化用語（遊戲內 Pick'Em 的 3-0 / Advance / 0-3、Major Coin 等），不是逐字翻譯。
  - HTML 裡的固定文字用 `data-i18n`、`data-i18n-title`、`data-i18n-aria` 標記。
  - 伺服器的錯誤訊息是中文，前端用同一張表翻譯（另附 `code` 欄位）。
- 預設：語言依瀏覽器（中文系統顯示中文，其他顯示英文），主題依系統深淺色。右上角的按鈕可以切換，選擇會存在 localStorage。
- 管理頁（`data-fixed-lang`）固定中文，只跟著主題。
- 淺色主題的顏色在 `style.css` 的 `:root[data-theme="light"]`。

## 資安與流量

- `src/guard.js`：
  - 每個 IP 每分鐘最多 300 次讀取、20 次寫入（Workers Rate Limiting，各資料中心分開計，所以同時大量送出時會漏掉一些）。
  - D1 的 `guard` 表記較長的封鎖：同一份作業 PIN 錯 10 次、同一個 IP PIN 錯 30 次、管理員密碼同一個 IP 錯 10 次，都封鎖到那一小時結束；同一個 IP 每小時最多新增 15 份作業。每個階段最多 500 份作業。
  - 寫入要同源的 JSON 請求（擋 CSRF），請求內容上限 16 KB，管理員密碼用固定時間比對。
  - 測試後要解除封鎖：`DELETE FROM guard;`（排程也會清掉過期的紀錄）。
- `public/_headers`：靜態檔的 CSP、防嵌入、HSTS 等標頭。Worker 自己的回應（`/api/*`、logo）由 `guard.js` 加標頭。
- `/api/history` 每個 Worker isolate 會快取到 state 版本變了為止（最多 5 分鐘），省 D1 讀取額度。
- `/api/state` 回傳 `cfg.build`（前端靜態檔的 ETag 雜湊）。部署新版後，已開著的頁面會跳出「網站已更新」，按下就重新載入。
- `public/og.png` 是分享到 Discord、LINE 等的預覽圖（1200×630）。
- 管理頁在 `/admin.html`，可以：
  - 手動補登勝方
  - 立即同步
  - 覆寫種子順序和淘汰賽對陣
  - 刪除作業

## 換下一屆 Major

修改 `src/worker.js` 最上面的設定：

- `TOURNAMENT_ID`：用 `/v4/tournaments?sportId=17` 查 OddsPapi 的賽事 ID。
- `EVENT`：賽事名稱。
- `STAGES`：每個階段的日期區間（UTC）。Stage 3 是否全部 BO3 由 `allBo3` 設定。
- `EVENT_END` 和 `MATCH_DAYS`：賽事結束時間和比賽日。

硬幣升級的門檻在 `public/app.js` 的 `COIN_TIERS`，每屆可能不同，要對照遊戲內的 Major 頁面確認。目前是 PGL Singapore 2026 的規則：

- 總共 11 項挑戰：開通硬幣 1 項，每個瑞士輪階段 2 項，淘汰賽 4 項。
- 開通後是銅幣，完成 4 項升銀幣，完成 8 項升金幣，11 項全部完成升鑽石幣。

## 每張地圖比分

- BO3、BO5 結束後，點對戰表上的比賽（電腦也可以用鍵盤 Enter）會跳出每張地圖的回合比分，延長賽會標「延長」。
- 比分來自 `/v4/scores` 每張圖的 `p1`、`p2`、`p3`…，存在 `fixtures.maps`（例如 `13:8,9:13,13:11`）。和系列賽比分對不起來時不存。
- 2026-11-30 以前結束的 22 場是事後補的：19 場來自 `seed/maps.json`，3 場重新抓 `/scores`。
- 地圖名稱來自 Liquipedia（`src/liquipedia.js`），存在 `fixtures.map_names`（例如 `Inferno,Mirage,Ancient`）：
  - 顯示在：每張地圖比分的卡片、BO1 結果（取代「BO1」字樣）、即時比分（「Map 3 Ancient 12:9」，中英文都寫 Map）、走勢的「每場變化」。
  - 來源是各階段頁面的 MediaWiki API wikitext（`STAGES` 的 `lp`），裡面每場 `{{Match}}` 有每張圖的名稱和上下半場比分。
  - 隊伍在那裡是代碼（nip、navi…），用已結束比賽的每張圖回合比分對到我們的比賽，學到代碼對應哪隊（存在 kv `lp_alias`），之後進行中的比賽也能對上。
  - Worker 每次排程最多抓一個頁面：階段有比賽進行中或 30 小時內結束、還缺名稱時，每頁每 10 分鐘一次；只剩更早的比賽缺名稱時每 6 小時一次（`lpStep`、`lpGap`）。
  - 排程會在 Cloudflare 隨便挑的機房跑，有些機房的共用對外 IP 偶爾會被 Liquipedia 回 429。失敗後 5 分鐘重試（多半換了機房），連續失敗就加倍等待，最多 40 分鐘（`lpRetry`）。上次抓取時間和連續失敗次數存在 kv `lp`。
  - 管理頁「從 Liquipedia 更新」會立刻抓所有需要的階段（缺地圖名稱、有比賽進行中、有卡住的結果或缺種子），請求從離管理者最近的機房發出，是排程一直被擋時的備援。紀錄裡括號是發出請求的機房，例如「Stage 2（ORD）」。
  - 瑞士輪的官方種子順序也從同一頁讀：`{{SwissStandings}}` 每隊的 `tiebreaker` 就是種子排名倒數（16 = 1 號種子），用第 1 輪配對（k 號對 k+8 號）驗證全對才採用（`lpSeeds`），存在 kv `lp_seeds`，放進 state 的 `lpSeeds`。模擬的優先順序：管理頁手動填的 > Liquipedia > 依第 1 輪和實力值推算（`sim-core.js` 的 `seedOrder`）。2026-12-01 驗證 Stage 1、2 都是 8/8 吻合。
  - Stage 3 才加入的隊伍還沒打過比賽，代碼靠尚未開打的對戰學：一邊是已知隊伍時，另一邊就是我們同時段那場的對手（`lpLearnPairs`）。
  - Liquipedia 的 API 規定：每 2 秒最多 1 次、User-Agent 要有聯絡方式、結果要盡量快取、內容是 CC-BY-SA 要註明出處（頁尾「資料來源」列了 Liquipedia，依使用者要求只放文字，不加連結和授權說明）。User-Agent 放在 Worker secret `LIQUIPEDIA_UA`，沒設就不抓。

## 進行中比賽的影響

- 看某份作業時，左欄「進行中的比賽」會列出每場進行中的比賽：哪一隊贏的話，這份作業的通過機率會變成多少。點對戰表上進行中的比賽也會跳出同樣的內容。
- 算法（`public/sim-core.js` 的 `whatIf`）：把這場比賽的勝方分別固定成兩隊，用和主模擬相同的隊伍評分和亂數重新模擬這個階段，每邊 10 萬次（快速那一輪是 1 萬次）。
- 兩個數字依目前勝率加權平均，會等於現在的通過機率（差距在模擬誤差內）。
- 和現在的差距小於兩個標準誤（依這次模擬的次數算）時，只顯示「±大小」，不標 ▲▼，因為方向可能只是誤差。
- 已經確定過關或出局的作業不會顯示。

## 已知限制

- 免費方案在比賽進行中拿不到滾球賠率（歷史賠率只開放已結束的比賽），所以進行中的比賽改用即時比分修正勝率：
  - Worker 會在比賽進行中抓 `/v4/scores`，並保留當天額度給新對戰和最終比分（`LIVE_RESERVE`）。
  - 基本頻率：開賽 35 分鐘後第一次，之後每 50 分鐘一次，每場最多 4 次。額度夠時會照加速倍率調快，規則見下方「更新頻率」。
  - 前端用賽前勝率反推每回合勝率，再從目前的地圖比分和回合比分算系列賽勝率（`public/sim-core.js` 的 `liveSeriesP`）。
  - 回合之間其實不獨立（經濟、連勝），所以地圖內的領先效果打八折（`LIVE_DAMP = 0.8`）。打折是往「同一階段打平時的勝率」拉，不是往賽前勝率拉，所以熱門隊只保留剩下回合還能帶來的優勢。
  - 0.8 是 2026-11-30 用 143 場比賽驗證出來的（本屆 Stage 1–2 的 49 場，加上 2026 年其他賽事 94 場，大多是 PGL），做法見下方「校正即時勝率」。0.7 到 1 之間的差距都在誤差範圍內。
- 更新頻率會依額度自動調整（`src/worker.js` 的 `BASE`、`FLOOR`、`pickSpeed`）：
  - 排程每分鐘跑一次。每次都會估算今天剩下的比賽在各種倍率下要花多少次（`costAt`），選出今天剩下的額度付得起的最高倍率（1 到 25 倍）。
  - 所有間隔都是基本間隔 ÷ 倍率，但不會低於各自的下限：賽程、比賽中比分、結束後補抓比分最快都是每 2 分鐘。
  - 只用今天剩餘額度的 70% 來規劃，剩下的留給還沒排出來的下一輪瑞士輪。當天沒用完的會分到之後的比賽日。
  - 加金鑰會自動變快；額度不夠時會退回基本頻率。
  - 不計次但比較慢的呼叫仍是每 5 分鐘一次：查額度（`/account`，中間用 Worker 自己發出的次數累加）和收盤賠率（`/historical-odds`）。
  - 管理頁會顯示目前的倍率和間隔。
- OddsPapi 偶爾會有比賽的狀態卡住、也查不到比分。
  - 開賽 3 小時後還沒有結果（3 天內）的比賽，Worker 每小時讀一次 Liquipedia，那邊標成已結束就補上勝方、比分和每張圖比分（`lpResults`，`wsrc = 'lp'`，管理頁顯示「Liquipedia」）。和 OddsPapi 已有的 27 場結果比對過，全部一致。
  - 補上之前，瑞士輪會用下一輪的對戰組合先推斷勝方（顯示「推斷」）。
  - 兩邊都沒有的比賽，要在管理頁手動補。
- 選「晉級」的隊伍如果打出 3-0，算答錯。這是依照遊戲內規則，但還沒有官方文件確認。
- 硬幣等級用名字把各階段的作業串起來（不分大小寫、忽略前後空白）。
  - 某個階段沒有用同一個名字填作業，那個階段的挑戰就算沒完成。
  - 一律當作已經開通硬幣。

## 通過機率走勢與歷史資料

- 左欄的「通過機率走勢」是在瀏覽器裡重播出來的（`public/sim-core.js` 的 `stageHistory`）：
  - 每打完一張地圖就是一步（BO3、BO5 的地圖結束時間依回合數在整場比賽裡按比例估計，或用即時比分第一次看到的時間）。即時的回合比分只用在最後的「現在」那一點。
  - 「每場變化」列出每一步，最新的在最上面。
  - 重播在瀏覽器裡要一兩秒（手機更久），而且每次資料更新都要重算。算好的最新一份會存在 localStorage：重算期間先顯示上一份，下次打開也能馬上顯示；第一次打開才會看到「計算中」。
  - 卡住、但能從下一輪對戰推斷勝方的比賽，重播時也算打完。
  - 每一步只用當時已知的結果、已排出的對戰、當時最新的賠率和進行中比賽的地圖比分，重新擬合隊伍評分再模擬。
- 重播用的歷史由 Worker 存在 D1，透過 `/api/history` 提供（只有打開走勢圖時才載入）：
  - `odds_hist`：每次抓到的賠率，以及收盤賠率。
  - `live_hist`：每次抓到的即時比分。
  - `fixtures.true_end`：比賽實際結束的時間。
- Stage 1–2 的賠率是事後用校正下載的 Pinnacle 歷史補的：`node scripts/backfill-history.mjs out.sql fixtures.json`，再用 `wrangler d1 execute --remote --file` 匯入。
  - 即時比分從 2026-11-30 才開始存，之前的比賽走勢圖只有每場結束的點。
- 沒有歷史資料時，重播會改用現在的賠率。

## 隊伍 logo

- logo 存在 D1 資料庫的 `logos` 表，網址是 `/logos/<代號>.png`。
- 代號的算法：隊名轉小寫，去掉 team、esports、gaming、club，再去掉符號。例如 `Team Vitality` → `vitality`。
- 21 隊的 logo 取自各隊官網。其他隊伍在管理頁的「隊伍 Logo」區上傳，會自動縮成 128×128 PNG。
- 沒有 logo 的隊伍顯示隊名縮寫。

## 校正即時勝率

已結束比賽的 Pinnacle 歷史賠率（含開賽後的價格）可以免費查（`/v4/historical-odds`，不扣額度，每 5 秒一次）。Pinnacle 每回合開打時會暫停盤口、打完重新開盤，所以從價格就能還原出每一回合結束時的比分和當下的市場勝率。

```bash
# 0. （可選）加入其他賽事：抓 2026 年起打完的比賽清單到 seed/extra.json（每個賽事扣 1 次額度）
node scripts/calib-discover.mjs 31621 2392 46101 50238 50240 42047 45911 46105 46107 49212 46097
# 1. 匯出本屆已結束的比賽
npx wrangler d1 execute cs2-pickem --remote --json --command "SELECT id, p1, p2, start_time, true_start, score, detail, o1, o2, odds_kind, winner FROM fixtures WHERE winner IS NOT NULL ORDER BY start_time" > seed/finished.json
# 2. 下載歷史賠率到 seed/hist/（免費，一場約 11 秒，已下載的會跳過）
node scripts/calib-fetch.mjs
# 3. 查比賽結果到 seed/results.json（有每張地圖比分的也存到 seed/maps.json；每場扣 1 次額度）
CALIB_KEYS=ODDSPAPI_KEY_3,ODDSPAPI_KEY_2 CALIB_FLOOR=50 node scripts/calib-maps.mjs
# 4. 還原每回合的比分，產生 seed/calib.json
node scripts/calib-build.mjs
# 5. 比較不同折數的表現
node scripts/calib-fit.mjs
```

- 在 WSL 的沙盒裡要加 `NODE_USE_ENV_PROXY=1`，Node 的 `fetch` 才會走代理。
- 選折數時看 `calib-fit.mjs` 的兩欄實際勝負分數（map Brier、series Brier），不要看「Pinnacle RMSE」。
  - 2026 年 Stage 1–2 的資料裡，Pinnacle 的滾球價對領先的反應偏保守（約 0.5 折），但預測實際勝負比模型差。
- Pinnacle 常在勝率到九成左右就提早收盤，這些比賽只用得到前半段。
- 2026 年大部分 ESL、BLAST、IEM 賽事的滾球價更新很稀疏，會漏掉很多回合，所以會被自動排除；PGL 系列的資料品質跟本屆一樣好。
  - 排除條件：第一回合要在開賽後 6 分鐘內出現、每分鐘至少 0.2 回合、至少 8 個比分狀態。
- 其他賽事的 `/scores` 大多只有系列賽總比分，沒有每張圖的回合比分，所以 map Brier 那欄只看得到本屆。
- `calib-maps-fit.mjs` 檢查 BO3 先贏一張圖對下一張的影響：
  - 2026-11-30 用 374 場 BO3 的橫掃比例估計，每領先一張圖約 +0.21（logit），95% 區間 [0, 0.42]。
  - Pinnacle 在換圖時的價格方向反而相反，所以模型暫時沒有加入這個效果。
- 下載的資料、查到的結果都在 `seed/`，不會上傳。結果是花額度查的，建議保留。
- 整場最後一回合之後盤口不會再開，所以那一回合看不到，還原時會自動補上。
