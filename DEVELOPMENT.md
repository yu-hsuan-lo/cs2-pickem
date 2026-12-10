# 開發文件

[CS2 作業通過機率](README.md)的開發、部署和維護說明。網站介紹見 [README](README.md)。

英文版見 [DEVELOPMENT.en.md](DEVELOPMENT.en.md)。改其中一份時，另一份也要一起改。

## 網址與部署

- 網站：<https://cs2-pickem.yu-hsuan-lo.workers.dev/>
- 管理頁：<https://cs2-pickem.yu-hsuan-lo.workers.dev/admin>
  - 頁尾的 `admin.html` 會自動轉到 `/admin`。
  - 管理頁不給搜尋引擎收錄（`_headers` 的 `X-Robots-Tag` 和 `robots.txt`）。
- Cloudflare 上的名稱：
  - Worker 叫 `cs2-pickem`，網址就是 `<Worker 名稱>.<子網域>.workers.dev`。
  - 帳號的 workers.dev 子網域是 `yu-hsuan-lo`（同帳號的維基百科對戰在 `wikibattle.yu-hsuan-lo.workers.dev`）。
  - D1 資料庫叫 `cs2-pickem`。
- 舊網址都已失效：
  - `cs2-pickem.cs2-pickem.workers.dev`：2026-12-01 換子網域後失效。當時那個 `cs2-pickem` Worker 已經刪除，現在的 `cs2-pickem` 是另一個。
  - `cs2.majorpickem.workers.dev`：2026-12-06 子網域改成 `yu-hsuan-lo` 後失效。
  - `cs2.yu-hsuan-lo.workers.dev`：2026-12-06 Worker 從 `cs2` 改名成 `cs2-pickem` 後失效。
- 要換網址就替 Worker 改名，不要直接改 `wrangler.jsonc` 的 `name` 再部署。直接改名部署會另外建一個新 Worker：它沒有任何 secret，還會多一組排程同步同一個 D1。
  - 改名可以在 Cloudflare 後台做，或用 API：`PATCH /accounts/<帳號 id>/workers/workers/<Worker id>`，內容 `{"name": "新名字"}`。secret、排程、D1 和其他綁定都會跟著走。
  - 改名後要改 `wrangler.jsonc` 的 `name`、文件和 `public/index.html` 裡的網址、`public/og.png` 上的網址，並把 Turnstile 小工具允許的網域換成新網址（否則新增作業時人機驗證會失敗）。

部署：

```bash
git status                                    # 先確認沒有不相關的改動
npm run deploy                                # 需要先 npx wrangler login
set -a; . ./.env; set +a; npx wrangler deploy # 或用 .env 裡的 CLOUDFLARE_API_TOKEN（Edit Cloudflare Workers 權限）
```

部署後，已開著網站的人會看到「網站已更新」，按下就重新載入（見〈資安與流量〉）。

## 架構

- **前端**：`public/`，純 HTML/CSS/JS，沒有框架也不用建置。
  - 模擬在瀏覽器的 Web Worker 裡跑（`sim-core.js`、`sim-worker.js`）。兩個 worker 輪流：新的一輪交給閒著的那個，保有畫面結果的那個負責拖拉試算、推薦作業和走勢重播。
  - 打開網站時先跑 1 萬次馬上顯示，再跑 100 萬次替換。之後比賽、賠率等有變時才重跑 100 萬次，畫面保留舊結果直到算完。
  - 只有作業變了（新增、修改、刪除）時不重跑，用畫面那份樣本重新算分（`rescoreEntries`），所以儲存作業後幾乎馬上就會顯示。
  - 中英文、深淺色見〈語言與主題〉。
  - 百分比四捨五入後不會把還沒確定的機率顯示成 100% 或 0%（`app.js` 的 `pct`、`ratio`）：99.6% 顯示「>99%」，比賽勝率顯示「99:1」。只有真的分出結果才會是 100%。
  - 作業是否已經確定通過或未通過，由 `sim-core.js` 判斷（`evalSwiss`、`evalPO` 回傳的 `sure`）：
    - 瑞士輪（`swissSure`）：已排定、還沒打完的對戰，每種結果都試一遍。不論誰贏都至少答對 5 個，就是確定通過；不論誰贏都到不了 5 個（就算剩下的選擇全中），就是確定未通過。
    - 這比只數「答對 5 個或答錯 6 個」更早認出結果。例如 2026-12-05 Stage 3 的網站最佳預測：答對 1 個、答錯 5 個，剩下 4 個晉級的選擇要全中才過，但其中 NAVI 和 BetBoom 在 1-2 那組互打，輸的一隊會 1-3 出局，所以已經確定未通過。
    - 還沒排出的輪次，當作每隊都還可能贏或輸。所以有時候會晚一點才認出結果，但不會把還有機會的作業判成已確定。
    - 淘汰賽：三關有一關已經不可能，就是確定未通過；三關都完成，就是確定通過。頁面上的淘汰賽改看硬幣（見〈已知限制〉的硬幣等級），所以 `evalPO` 另外回傳每關的狀態（`chs`）和完成 0～3 關的機率（`dist`），頁面用這兩個算出自己的 `sure`。
    - 「進行中的比賽」的兩個結果（`whatIf`），還有走勢圖的每一點（`stageHistory`），都附上同樣的 `sure`：
      - 「進行中的比賽」：那一隊贏會讓作業確定時，顯示「通過」（橘色）或「未通過」（灰色），和排行榜一樣，旁邊照樣有 ▲▼ 變化。
      - 走勢圖：有確定才顯示 0% 或 100%。
      - 兩邊沒確定時，都顯示「<0.1%」這類機率。
  - 瑞士輪的「可能對戰」是否已經確定，也由 `sim-core.js` 判斷（`swissProjSure`，結果放在 `proj` 每一組的 `sure`）：
    - 把還沒分出勝負的比賽（已排定的，和照規則還要排的）依出現順序取前 12 場，每種結果都照配對規則重跑一遍（4096 次）。每一次都排出同一組，就是確定，顯示「確定」，不顯示機率。
    - 例如 2026-12-05 Stage 3 第 5 輪：2:2 那組六隊已經排了兩場，剩下的 NAVI 和 Aurora 只能互打，但賽程還沒列出。
    - 超過 12 場以後才排得出的對戰，一律不算確定。隊伍不到 16 隊（第一輪還沒全部列出）時也不算，因為缺的隊伍會改變每一組配對。
    - 沒確定的對戰，就算模擬每次都出現也顯示「>99%」，因為可能只是其他結果太少見，模擬沒碰到。
    - 拿三個階段的歷史重播檢查過：每個標成確定的對戰，模擬都是 100% 出現，而且後來真的有打。
- **後端**：`src/worker.js`，Cloudflare Worker 加 D1 資料庫。
  - 靜態檔由 Cloudflare 直接送出，不經過 Worker；Worker 只處理 `/api/*` 和 `/logos/*`。
  - 排程每分鐘跑一次，依額度決定這次要不要向 OddsPapi 抓賽程、比分和賠率。
- **資料來源**：
  - OddsPapi 免費方案：每把金鑰每月 250 次請求，每月 1 號 UTC 00:00 重置。`/v4/historical-odds` 不算額度，但只能查已結束的比賽，所以拿來補抓收盤賠率。程式會依剩下的比賽日自動分配每天的額度。
  - Liquipedia：地圖名稱、卡住比賽的結果、瑞士輪種子，見〈每張地圖比分〉。

| 路徑 | 內容 |
|---|---|
| `src/worker.js` | API、每分鐘排程、額度分配；最上面是賽事設定 |
| `src/oddspapi.js` | 解析 OddsPapi 的賽程、比分、賠率 |
| `src/liquipedia.js` | 解析 Liquipedia 頁面（地圖名稱、比賽結果、種子） |
| `src/guard.js` | 流量限制、封鎖、跨站檢查、Turnstile、安全標頭 |
| `public/index.html`、`app.js`、`style.css` | 主頁 |
| `public/sim-core.js`、`sim-worker.js` | 模擬引擎，和在背景跑它的 Web Worker |
| `public/i18n.js` | 語言和深淺色 |
| `public/admin.html`、`admin.js` | 管理頁 |
| `public/_headers` | 靜態檔的安全標頭 |
| `schema.sql` | D1 資料表 |
| `scripts/` | 補資料、校正、測試用的腳本 |
| `team_logo/` | 所有隊伍 logo 的完整備份（和 D1 相同），見〈隊伍 logo〉 |
| `docs/` | README 用的截圖（作業名字換成中性代號） |

不上傳的：`.dev.vars`、`.env`（金鑰）、`seed/`（下載和查到的資料）、`.tools/`（測試用瀏覽器）、`node_modules/`、`.wrangler/`。

D1 資料表（`schema.sql`）：

- `fixtures`：比賽。
- `entries`：作業，PIN 存雜湊。
- `logos`：隊伍 logo。
- `odds_hist`、`live_hist`：走勢圖用的歷史。
- `guard`：封鎖計數。
- `api_keys`：管理頁新增的金鑰。
- `kv`：其他狀態，主要的鍵：
  - `state`、`state_ver`、`state_cfg`：給前端的快照。
  - `meta`：同步紀錄、額度、倍率。
  - `live`：即時比分的抓取紀錄。
  - `overrides`：管理頁手動填的設定。
  - `lp`、`lp_alias`、`lp_seeds`：Liquipedia 相關。
  - `keys_off`：停用中的 Worker secret 金鑰（只記前 8 碼）。

## 常用指令

```bash
npm run dev                 # 本機測試（http://localhost:8787），可以手動觸發排程
npm run db:init:local       # 建本機 D1 的資料表；npm run db:seed:local 匯入 seed/seed.sql
node scripts/test-sim.mjs   # 用 seed 資料測模擬引擎
node scripts/browser-check.mjs out/ --live --tab s2 [--lang en] [--theme light]
                            # 用無頭 Chromium 開線上網站，電腦和手機寬度各截圖，檢查走勢圖和錯誤（安裝方式見腳本開頭）
node scripts/browser-check.mjs out/ --state state.json [--history history.json]
                            # 同上，但用本機 public/ 和存下來的 /api/state
```

補資料（都會用到額度，金鑰從 `.dev.vars` 讀）：

```bash
npm run backfill                   # 重新抓已結束比賽的勝負和收盤賠率，產生 seed/seed.sql
node scripts/backfill-detail.mjs   # 補 BO1 的回合比分（例如 13:6），產生 seed/detail.sql
node scripts/backfill-history.mjs out.sql [fixtures.json]   # 從校正下載的資料補走勢圖的歷史（不用額度）
```

產生的 SQL 用 `npx wrangler d1 execute cs2-pickem --remote --file <檔案>` 匯入線上 D1。

## 密碼與金鑰

| 名稱 | 用途 | 放哪裡 |
|---|---|---|
| `ODDSPAPI_KEY`、`ODDSPAPI_KEY_2`…`_10` | OddsPapi 金鑰 | Worker secret |
| `ADMIN_PASSWORD` | 管理頁密碼 | Worker secret |
| `LIQUIPEDIA_UA` | 抓 Liquipedia 的 User-Agent，要有聯絡方式；沒設就不抓 | Worker secret |
| `TURNSTILE_SECRET` | 新增作業的人機驗證 | Worker secret |
| `TURNSTILE_SITEKEY` | Turnstile 的公開 site key | `wrangler.jsonc` 的 `vars` |
| `CLOUDFLARE_API_TOKEN` | 部署用 | `.env` |

- 本機的金鑰和密碼放在 `.dev.vars`，這個檔案不會上傳。
- Worker secret 用 `npx wrangler secret put <名稱>` 設定，多個可以用 `npx wrangler secret bulk`。
- OddsPapi 金鑰：
  - 每把的額度會加總，用來分配每天能用的次數。
  - 先用管理頁新增的金鑰，全部用完才用 Worker secret（`spend()` 的 `pickKey`）。同一組裡每次要花額度的請求都用剩餘次數最多的那把，所以同組的金鑰平均用完。每把保留 2 次不用（`KEY_MARGIN`）。
  - 不花額度的 `/historical-odds` 也照同樣的順序，挑還有額度的金鑰。
  - 管理頁會分別列出每把的用量。
- 也可以在管理頁的「OddsPapi 金鑰」直接新增金鑰，不用部署：
  - 新增前會先打免費的 `/account` 確認金鑰有效，存在 D1 的 `api_keys` 表。
  - 比 secret 的金鑰先用（見上一點）。
  - 管理頁只看得到金鑰的前後 4 碼。
- 每把金鑰都可以在管理頁停用，包括 Worker secret。停用只是標記，隨時可以恢復：
  - 管理頁新增的金鑰：記在 `api_keys.removed_at`。
  - Worker secret 的金鑰：前 8 碼記在 kv `keys_off`，不會把 secret 本身複製進 D1。要真正移除或更換 secret，還是要用 wrangler。
  - 停用的金鑰不再發請求，額度也不算進每天的分配。
  - 至少要留一把在使用中，不然排程完全抓不到資料。
- Turnstile 要 site key 和 secret 兩個都有才會啟用，沒設定時新增作業不做人機驗證。

## API

| 路徑 | 說明 |
|---|---|
| `GET /api/state` | 賽事、比賽、作業、logo 版本的快照，加上同步狀態和 `cfg`（`build`、Turnstile site key） |
| `GET /api/history` | 走勢圖用的賠率和即時比分歷史（只有打開走勢圖時才載入） |
| `POST /api/entries` | 新增作業（要 Turnstile） |
| `PUT`／`DELETE /api/entries/<id>` | 修改／刪除作業（要 PIN，或管理員密碼） |
| `GET /logos/<代號>.png` | 隊伍 logo |
| `/api/admin/*` | 管理頁用，要 `x-admin-password` 標頭 |

## 語言與主題

- `public/i18n.js` 在 `<head>` 載入，負責語言和深淺色，`index.html` 和 `admin.html` 共用。
- 程式裡的文字都寫中文，用 `_t('中文 {n}', { n })` 包起來；英文版從 `i18n.js` 的 `EN` 對照表查，查不到就顯示中文。改中文文字時，要一起改 `EN` 裡同一句的 key。
  - 英文是寫給 CS2 玩家看的在地化用語（遊戲內 Pick'Em 的 3-0 / Advance / 0-3、Major Coin 等），不是逐字翻譯。
  - HTML 裡的固定文字用 `data-i18n`、`data-i18n-title`、`data-i18n-aria`、`data-i18n-ph`（placeholder）標記。
  - 伺服器的錯誤訊息是中文，前端用同一張表翻譯（另附 `code` 欄位），管理頁的也一樣。訊息裡會變的值（例如 OddsPapi 回的狀態碼）放在另一個欄位 `detail`，接在翻好的訊息後面，這樣訊息本身才查得到翻譯。
  - 地圖序號中英文都寫「Map 3」，CS 玩家習慣這樣講。
- 預設：語言依瀏覽器（中文系統顯示中文，其他顯示英文），主題依系統深淺色。右上角的按鈕可以切換，選擇會存在 localStorage。
- 管理頁右上角也有同樣的語言按鈕，和主頁共用同一個選擇；深淺色沒有按鈕，跟著主頁存的選擇或系統。
  - 同步紀錄是 Worker 寫的。每一則除了存中文（`note`），也存成一段一段的 `parts`（`[有 {名稱} 的中文, 值]`），管理頁逐段翻譯（`sync` 的 `log`）。改版前存的紀錄只有中文，新紀錄進來後會被擠掉（最多留 80 則）。
  - 隊伍 logo 的上傳用自己的「上傳」按鈕，因為瀏覽器內建的選檔按鈕和「未選擇任何檔案」是瀏覽器的語言。
  - 刪除前的確認視窗（`window.confirm`），按鈕是瀏覽器的語言，主頁也一樣。
- 淺色主題的顏色在 `style.css` 的 `:root[data-theme="light"]`。
- 切換語言和深淺色時整頁淡入淡出（View Transitions，瀏覽器不支援就直接切換），頁面裡的其他動畫這時都不播。

## 動畫

- 每個區塊都用 `innerHTML` 整塊重畫，所以動畫要由 `app.js` 的 `paint()` 判斷該播什麼。它記得每個區塊（對戰表、左欄、右欄）上次顯示的「畫面」：階段、模式、看的是哪份作業。
  - 換了畫面：播進場。換階段（或第一次顯示）時，對戰表一欄一欄、面板一個一個淡入，排行榜一列一列填滿；同一階段換作業、進出填寫、切換「顯示實際結果」時，只有選的隊伍彈出來。
  - 同一個畫面只是資料更新（每分鐘的更新、放入一隊）：只動有變的地方。
- 元素用三個屬性加入：
  - `data-k`：重畫前後不變的鍵。
  - `data-sig`：它顯示的內容，變了才播。
  - `data-fx`：怎麼播（`FX`）。
  - 另外 `data-flip` 的元素換位置時會滑過去（排行榜的列）。
- `FX` 有這幾種：
  - `num`：通過機率從原本的數字數到新的數字，進度條跟著動；確定通過或未通過時字彈出來。
  - `draw`：走勢圖的線從左畫到右，最後的點再出現。
  - `coin`：硬幣翻一圈，完成的挑戰一格一格亮起。
  - `fill`：排行榜的填色滑到新的機率。用到 `style.css` 的 `@property --p`，不支援的瀏覽器就直接跳過去。
  - `pop`：放進圓圈的隊伍彈出來；隊伍沒變的話，是剛出現的 ✓ ✕ 彈出來。
  - `flash`：剛結束或即時比分有變的比賽、淘汰賽有變的那一列，亮一下再退掉。只有賠率變動不會亮。
- 前三種換畫面時也會播，後三種只在同一個畫面裡播，因為換畫面時已經有進場動畫。
- 開場（`index.html` 的 `#intro`，`app.js` 的 `introOut`、`revealFirst`）：
  - 打開網頁時，畫面中間是轉動的 Major 硬幣，下面寫著「載入中…」，開始模擬後改成「計算中…」。這段剛好蓋住抓資料和第一輪 1 萬次模擬的時間。
  - 第一輪模擬算完後，硬幣飛進左上角 logo 的位置，背景淡出，頁面的進場動畫接著播（`lead` 讓這次的進場等開場收掉才開始）。
  - 從打開網頁起至少顯示 0.7 秒（`INTRO_MIN`），免得太快時一閃而過。超過 0.7 秒的話，就只顯示到第一輪算完，不會讓數字更晚出現。
  - 抓資料或模擬失敗時也會收掉，讓錯誤訊息和重新整理按鈕露出來。
  - 萬一 `app.js` 根本沒跑起來，`style.css` 會在 15 秒後自己把它淡掉（`intro-bail`），不會一直擋住頁面。
  - 減少動態效果時，硬幣不轉，最後只淡出。
- 其他動畫：
  - 階段分頁的底色從上一個分頁滑過來（`renderTabs`，用 `::before`）。第一次出現時，分頁一個接一個淡入。
  - 有比賽正在打的階段，分頁上的點會一直往外擴散。重畫時用負的 `animation-delay` 接上原本的節拍。
  - 每張地圖比分的卡片、「網站已更新」、手機拖動隊伍時，都用 CSS 動畫。
- 系統設定「減少動態效果」（`prefers-reduced-motion`）、分頁在背景、切換語言或深淺色時都不播。CSS 動畫只寫在 `@media (prefers-reduced-motion: no-preference)` 裡。

## 資安與流量

- `src/guard.js`：
  - 每個 IP 每分鐘最多 300 次讀取、20 次寫入（Workers Rate Limiting，各資料中心分開計，所以同時大量送出時會漏掉一些）。
  - D1 的 `guard` 表記較長的封鎖，從第一次失敗起算一小時：
    - 同一份作業 PIN 錯 10 次。
    - 同一個 IP PIN 錯 30 次。
    - 同一個 IP 管理員密碼錯 10 次。
    - 另外，同一個 IP 每小時最多新增 15 份作業，每個階段最多 500 份作業。
  - 寫入要同源的 JSON 請求（擋 CSRF），請求內容上限 16 KB（管理頁上傳 logo 除外），管理員密碼用固定時間比對。
  - 測試後要解除封鎖：`DELETE FROM guard;`（排程也會清掉過期的紀錄）。
- `public/_headers`：靜態檔的 CSP、防嵌入、HSTS 等標頭。Worker 自己的回應（`/api/*`、logo）由 `guard.js` 加標頭。
- `/api/history` 每個 Worker isolate 會快取到 state 版本變了為止（最多 5 分鐘），省 D1 讀取額度。
- `/api/state` 回傳 `cfg.build`（前端靜態檔 ETag 的雜湊）。部署新版後，已開著的頁面連續兩次更新都看到新的 `build`，才會跳出「網站已更新」，按下就重新載入。
- `public/og.png` 是分享到 Discord、LINE 等的預覽圖（1200×630）。

## 網站最佳預測

- 排行榜上的「網站最佳預測」（英文版顯示 Site's best picks）是網站自己的作業：每個階段用「推薦作業」（`suggestSwiss`／`suggestPO`）算一次，之後就不再改。
- 由排程自動加入（`src/worker.js` 的 `siteEntryStep`，每分鐘在同步之後跑）：
  - 那個階段第一場開打前 30 分鐘內，用當下的資料算（`SITE_LEAD`）。
  - 錯過了（例如排程沒跑到），開打後再用開打那一刻以前知道的資料重建：賠率只取 `odds_hist` 裡開打前的最後一筆，那個階段只留第一輪的對戰、不看任何結果（`sim-core.js` 的 `stateAt`）。這時 `updated_at` 會晚於第一場，頁面的說明改成「用開打前的資料重建」。
  - 只在階段期間（`STAGES` 的 `to` 之前）加，已經結束的階段不補。
  - Cloudflare 免費方案每次執行只有 10ms CPU（偶爾超過一點可以），所以：
    - 淘汰賽不用模擬，直接把 7 場的 128 種結果逐一算出機率（`exactPO`），結果就是精確的最佳組合，和 100 萬次模擬選的一樣。
    - 瑞士輪用 4,000 次模擬（`SITE_N`）。拿 Stage 3 開打前的資料試過，和 100 萬次選出同一組。
    - 一次執行超過 CPU 上限會被中斷，所以每個階段最多試 3 次（次數先記在 kv `site_pick` 再算），每次的模擬次數是上一次的四分之一。
  - PIN 是隨機的、不會顯示；要改或刪就用管理員密碼。同步紀錄會多一行「網站最佳預測：…」。
- 名字保留給網站（`src/worker.js` 的 `RESERVED_NAMES`：繁體、簡體和英文都算）：新增作業不能用，修改時也不能改成這個名字。
- 頁面上的顯示依語言切換（`public/app.js` 的 `SITE_ENTRY`、`entryName`），卡片標題直接顯示名字，不加「的作業」。
- 它和玩家一樣有硬幣（使用者 2026-12-10 要求）：排行榜那列有硬幣，選到它時也有「硬幣等級」面板，用同一個名字把各階段串起來。
- 它不是玩家的作業，只當參考：
  - 排行榜照機率排在玩家之間，但沒有名次（玩家的名次跳過它），也不算進「份數」。
  - 那列是灰色、虛線框，和走勢圖上它的虛線一致；滑鼠移上去說明它不列入排名。
  - 選到它時沒有「修改」，改顯示一行說明。
- Stage 3 這份是 2026-12-01 手動寫進 D1 的（用當時的賠率，比開打早約 7 小時）。淘汰賽這份是 2026-12-10 開打後用開打前的資料重建的。

## 管理頁

[`/admin`](https://cs2-pickem.yu-hsuan-lo.workers.dev/admin) 用 `ADMIN_PASSWORD` 登入，右上角可以切換中英文（見〈語言與主題〉）。可以：

- **資料同步**：看額度、倍率、同步紀錄；「立即同步」（會用額度）；「從 Liquipedia 更新」。
- **OddsPapi 金鑰**：看每把的用量，新增金鑰，停用或恢復任何一把（包括 Worker secret）。
- **比賽結果**：手動補登或清除勝方。
- **種子順序**、**淘汰賽對陣順序**：手動覆寫（選填）。
- **隊伍 Logo**：上傳或刪除。
- **作業管理**：刪除作業。

## 換下一屆 Major

修改 `src/worker.js` 最上面的設定：

- `TOURNAMENT_ID`：用 `/v4/tournaments?sportId=17` 查 OddsPapi 的賽事 ID。
- `EVENT`：賽事名稱。
- `STAGES`：每個階段的日期區間（UTC）和 Liquipedia 頁面（`lp`）。Stage 3 是否全部 BO3 由 `allBo3` 設定。
- `EVENT_END` 和 `MATCH_DAYS`：賽事結束時間和比賽日。

硬幣升級的門檻在 `public/app.js` 的 `COIN_TIERS`，每屆可能不同，要對照遊戲內的 Major 頁面確認。目前是 PGL Singapore 2026 的規則：

- 總共 11 項挑戰：開通硬幣 1 項，每個瑞士輪階段 2 項，淘汰賽 4 項。
- 開通後是銅幣，完成 4 項升銀幣，完成 8 項升金幣，11 項全部完成升鑽石幣。

README 裡的賽事名稱和截圖（`docs/`）也要一起換。

## 每張地圖比分

- 點對戰表上的比賽（電腦也可以用鍵盤 Enter 或空白鍵）會跳出每張地圖的卡片：上面是兩隊和大比分，下面每張地圖一列，有地圖名稱和回合比分，加時的地圖標「加時」。
  - 已結束的 BO3、BO5：每張地圖都有。
  - 進行中的比賽（有即時比分時）：已打完的地圖加上正在打的那張（標「進行中」，地圖之間還沒開打時不列）。BO1 只有一列。
  - 進行中比賽已打完的地圖比分，來自即時比分那次 `/v4/scores` 的 `p1`、`p2`…（`parseLive` 的 `maps`，和大比分對得上才採用）；缺的話那張只顯示地圖名稱，比分顯示「–」。
- 比分來自 `/v4/scores` 每張圖的 `p1`、`p2`、`p3`…，存在 `fixtures.maps`（例如 `13:8,9:13,13:11`）。和系列賽比分對不起來時不存。
- 2026-11-30 以前結束的 22 場是事後補的：19 場來自 `seed/maps.json`，3 場重新抓 `/scores`。
- 地圖名稱來自 Liquipedia（`src/liquipedia.js`），存在 `fixtures.map_names`（例如 `Inferno,Mirage,Ancient`）：
  - 顯示在：每張地圖比分的卡片、BO1 結果（取代「BO1」字樣）、即時比分（「大比分 1:1，Map 1 Anubis 13:7，Map 2 Ancient 9:13，Map 3 Mirage 12:9」）、走勢的「每場變化」。
  - 來源是各階段頁面的 MediaWiki API wikitext（`STAGES` 的 `lp`），裡面每場 `{{Match}}` 有每張圖的名稱和上下半場比分。
  - 隊伍在那裡是代碼（nip、navi…），用已結束比賽的每張圖回合比分對到我們的比賽，學到代碼對應哪隊（存在 kv `lp_alias`），之後進行中的比賽也能對上。
  - Stage 3 才加入的隊伍還沒打過比賽，代碼靠尚未開打的對戰學：一邊是已知隊伍時，另一邊就是我們同時段那場的對手（`lpLearnPairs`）。
- Worker 每次排程最多抓一個頁面，每頁多久抓一次由 `lpGap` 決定：
  - 每 10 分鐘（`LP_GAP`）：有比賽進行中、有 30 小時內結束的比賽還缺地圖名稱，或進行中的瑞士輪還沒有官方種子。
  - 每小時：有比賽卡住沒有結果（見〈已知限制〉）。
  - 每 6 小時：只剩更早的比賽缺名稱，或更早的階段缺種子。
- 排程會在 Cloudflare 隨便挑的機房跑，有些機房的共用對外 IP 偶爾會被 Liquipedia 回 429。
  - 失敗後 5 分鐘重試（多半換了機房），連續失敗就加倍等待，最多 40 分鐘（`lpRetry`）。
  - 每個階段上次抓取的時間和連續失敗次數存在 kv `lp`。
- 管理頁「從 Liquipedia 更新」會立刻抓所有需要的階段（缺地圖名稱、有比賽進行中、有卡住的結果或缺種子）。
  - 請求從離管理者最近的機房發出，是排程一直被擋時的備援。
  - 紀錄裡括號是發出請求的機房，例如「Stage 2（ORD）」。
- 瑞士輪的官方種子順序也從同一頁讀：
  - `{{SwissStandings}}` 每隊的 `tiebreaker` 就是種子排名倒數（16 = 1 號種子）。
  - 用第 1 輪配對（k 號對 k+8 號）驗證全對才採用（`lpSeeds`），存在 kv `lp_seeds`，放進 state 的 `lpSeeds`。
  - 模擬的優先順序：管理頁手動填的 > Liquipedia > 依第 1 輪和實力值推算（`sim-core.js` 的 `seedOrder`）。
  - 2026-12-01 驗證 Stage 1、2 都是 8/8 吻合。
- Liquipedia 的 API 規定：
  - 每 2 秒最多 1 次。
  - 要接受 gzip，不然會回 406。
  - User-Agent 要有聯絡方式（Worker secret `LIQUIPEDIA_UA`）。
  - 結果要盡量快取，不能爬 HTML 頁面。
  - 內容是 CC-BY-SA，要註明出處：頁尾「資料來源」列了 Liquipedia（依使用者要求只放文字，不加連結和授權說明）。

## 進行中比賽的影響

- 看某份作業時，左欄「進行中的比賽」會列出每場進行中的比賽：哪一隊贏的話，這份作業的通過機率會變成多少。（點對戰表上進行中的比賽，跳出的是每張地圖比分，見〈每張地圖比分〉。）
- 算法（`public/sim-core.js` 的 `whatIf`）：把這場比賽的勝方分別固定成兩隊，用和主模擬相同的隊伍評分和亂數重新模擬這個階段，每邊 10 萬次（`WHATIF_N`）。
- 兩個數字依目前勝率加權平均，會等於現在的通過機率（差距在模擬誤差內）。
- 和現在的差距小於兩個標準誤（依這次模擬的次數算）時，只顯示「±大小」，不標 ▲▼，因為方向可能只是誤差。
- 已經確定過關或出局的作業不會顯示。
- 如果某一隊贏就會讓作業確定，那一列顯示「通過」或「未通過」，不顯示機率（見〈架構〉裡作業是否已經確定的說明）。

## 已知限制

- 免費方案在比賽進行中拿不到滾球賠率（歷史賠率只開放已結束的比賽），所以進行中的比賽改用即時比分修正勝率：
  - Worker 會在比賽進行中抓 `/v4/scores`，並保留當天額度給新對戰和最終比分（`LIVE_RESERVE`）。
  - 基本頻率：開賽那一分鐘就抓第一次（有 `true_start` 用實際開賽時間，沒有就用排定時間），之後每 50 分鐘一次，不限次數，直到比賽有結果或開賽滿 6 小時（`LIVE_WINDOW`）。額度夠時會照加速倍率調快，規則見下方「更新頻率」。
  - 前端用賽前勝率反推每回合勝率，再從目前的地圖比分和回合比分算系列賽勝率（`public/sim-core.js` 的 `liveSeriesP`）。
  - 回合之間其實不獨立（經濟、連勝），所以地圖內的領先效果打八折（`LIVE_DAMP = 0.8`）。打折是往「同一階段打平時的勝率」拉，不是往賽前勝率拉，所以熱門隊只保留剩下回合還能帶來的優勢。
  - 0.8 是 2026-11-30 用 143 場比賽驗證出來的（本屆 Stage 1–2 的 49 場，加上 2026 年其他賽事 94 場，大多是 PGL），做法見下方「校正即時勝率」。0.7 到 1 之間的差距都在誤差範圍內。
- 更新頻率會依額度自動調整（`src/worker.js` 的 `BASE`、`FLOOR`、`pickSpeed`）：
  - 排程每分鐘跑一次。每次都會估算今天剩下的比賽在各種倍率下要花多少次（`costAt`），選出今天剩下的額度付得起的最高倍率（1 到 25 倍）。
  - 所有間隔都是基本間隔 ÷ 倍率，但不會低於各自的下限：賽程、比賽中比分、結束後補抓比分最快都是每 2 分鐘。估算成本時，每場比賽中的比分算到開賽後 3 小時（`MATCH_LEN`）；超過 3 小時還沒結束的比賽則算到 6 小時，所以卡住的比賽會讓倍率自動降下來。
  - 賽程列表什麼時候抓（`sync` 的 `wantFx`）：
    - 有比賽開賽超過 `fxDue` 還沒結果：每 `fxGap`。
    - 在等對戰公布：完全沒有排定的比賽，或某個階段的場數卡在兩輪的總數之間（`partialRound`、`ROUND_TOTALS`：瑞士輪 8、16、24、30、33，淘汰賽 4、6、7）。從 `awaitGap` 開始，沒有新對戰就加倍，最多 6 小時。
    - 6 小時內有比賽要開打：每 `odds6h`（最快 30 分鐘），跟上臨時改的開打時間。
    - 其他時候至少每 6 小時一次。
    - 2026-12-01 曾因為沒有前兩條規則，Stage 3 第 1 輪只出現 5 場，等了將近 6 小時才補齊。
  - 只用今天剩餘額度的 70% 來規劃（`PACE_SHARE`），剩下的留給還沒排出來的下一輪瑞士輪。當天沒用完的會分到之後的比賽日。
  - 加金鑰會自動變快；額度不夠時會退回基本頻率。
  - 不計次但比較慢的呼叫仍是每 5 分鐘一次：查額度（`/account`，中間用 Worker 自己發出的次數累加）和收盤賠率（`/historical-odds`）。
  - 管理頁會顯示目前的倍率和間隔。
- OddsPapi 偶爾會有比賽的狀態卡住、也查不到比分。
  - 開賽 3 小時後還沒有結果（3 天內）的比賽，Worker 每小時讀一次 Liquipedia，那邊標成已結束就補上勝方、比分和每張圖比分（`lpResults`，`wsrc = 'lp'`，管理頁顯示「Liquipedia」）。和 OddsPapi 已有的 27 場結果比對過，全部一致。
  - 補上之前，瑞士輪會用下一輪的對戰組合先推斷勝方（顯示「推斷」）。
  - 兩邊都沒有的比賽，要在管理頁手動補。
- OddsPapi 也可能比分還沒更新完就標成已結束（2026-12-02 Aurora vs 1win：BO3 打完 0:2，回傳的卻是 0:1，頁面就當成 BO1）。
  - 所以最終比分要夠完整才收（`sync` 的 `fullScore`）：
    - BO3 為主的階段（Stage 3、淘汰賽），勝方至少要贏 2 張。
    - 地圖數不能少於即時比分已經看到打過或正在打的張數。
  - 不夠就算一次嘗試、稍後再查；次數用完就變成卡住的比賽，由 Liquipedia 補。
  - 頁面這邊，`allBo3` 的階段即使收到 1:0 也當 BO3。
- 隊伍的實力值只從這屆有賠率的比賽擬合。這屆還沒打過有賠率比賽的隊伍（例如 Stage 3 才加入的），實力值是 0，也就是平均隊伍。
  - 這種比賽在開盤前，對戰格子不顯示勝率，改顯示「無資料」，滑鼠提示會寫出是哪一隊（`sim-core.js` `matchesView` 的 `noData`）。淘汰賽格子顯示「—」。
  - 階段裡只要有這種隊伍，整個階段都不顯示「可能對戰」，包括瑞士輪的空位、淘汰賽的預測對陣和「最可能」奪冠。因為就算是兩支有資料的隊伍，會不會碰頭也取決於無資料的比賽（`app.js` 的 `stageNoData`）。
  - 模擬仍然要用這個預設值，所以這段期間的通過機率參考價值比較低。開盤後會自動換成賠率，實力值也跟著更新。
- 選「晉級」的隊伍如果打出 3-0，算答錯。這是依照遊戲內規則，但還沒有官方文件確認。
- 硬幣等級用名字把各階段的作業串起來（不分大小寫、忽略前後空白）。
  - 某個階段沒有用同一個名字填作業，那個階段的挑戰就算沒完成。
  - 一律當作已經開通硬幣。
  - 淘汰賽的數字是「硬幣升到下一階的機率」，不是三關全過（使用者 2026-12-10 要求）：遊戲裡淘汰賽三關各算一項挑戰。
    - 目標是不算淘汰賽三關時的下一階（其他階段完成的挑戰、開通硬幣、填完淘汰賽作業），要完成其中幾關才升得上去，就算那幾關以上的機率（`app.js` 的 `coinTarget`、`coinChance`、`coinR`）。
    - 左欄的大數字、排行榜（也照它排序）、進行中的比賽、走勢圖都用這個數字；結果顯示「已升級」或「沒升級」。每個人的目標不同，所以排行榜上的數字不能直接比高低。
    - 淘汰賽的「推薦作業」照填作業的人的目標選（使用者 2026-12-10 要求）：要完成幾關才升級（`coinTarget` 的 `k`），就選完成至少那麼多關機率最高的組合（`suggestPO(C, k)`）。人是正在修改的那份作業，新作業則看表單裡填的名字；升不上去時照舊選三關全過。瑞士輪通過就是那一關唯一能加的挑戰，所以照舊選通過機率最高的。
    - 網站最佳預測仍然選三關全過機率最高的組合（`siteSuggest` 不帶 `k`）。
- OddsPapi 曾在比賽打完幾天後把它標成取消（`status` 3，2026-12-07 的 Stage 2 兩場）。已經有勝方的比賽一律照算，只有沒有勝方的取消比賽才排除（`sim-core.js` 和 `worker.js` 的 `dropped`）。

## 通過機率走勢與歷史資料

- 左欄的「通過機率走勢」是在瀏覽器裡重播出來的（`public/sim-core.js` 的 `stageHistory`）：
  - 每打完一張地圖就是一步（BO3、BO5 的地圖結束時間依回合數在整場比賽裡按比例估計，或用即時比分第一次看到的時間）。即時的回合比分只用在最後的「現在」那一點。
  - 「每場變化」列出每一步，最新的在最上面。
  - 看別人的作業時，同一階段若有「網站最佳預測」，圖上會多一條灰色虛線畫它的走勢，並加上圖例；滑鼠移上去（手機點一下）的讀數也會列出它在同一點的機率。看網站最佳預測本身時不畫。每場變化清單只列這份作業。
  - 每一步模擬 6,000 次（`app.js` 的 `N_HIST`）。最後一點（或比賽進行中的「現在」）改用主模擬的機率。
  - 和前一點的差距小於兩個標準誤時，只顯示「±大小」，不標 ▲▼、不上色，和〈進行中的比賽〉同一套規則（`deltaParts`）。標準誤依兩點各自的模擬次數算。各點雖然共用同一條亂數流，實測只讓一步變化的誤差少一成左右，所以當成兩次獨立模擬算。
  - 重播在瀏覽器裡要一兩秒（手機更久），而且每次資料更新都要重算。算好的最新一份會存在 localStorage：重算期間先顯示上一份，下次打開也能馬上顯示；第一次打開才會看到「計算中」。
  - 卡住、但能從下一輪對戰推斷勝方的比賽，重播時也算打完。
  - 每一步只用當時已知的結果、已排出的對戰、當時最新的賠率和進行中比賽的地圖比分，重新擬合隊伍評分再模擬。
- 重播用的歷史由 Worker 存在 D1，透過 `/api/history` 提供：
  - `odds_hist`：每次抓到的賠率，以及收盤賠率。
  - `live_hist`：每次抓到的即時比分。
  - `fixtures.true_end`：比賽實際結束的時間。
- Stage 1–2 的賠率是事後用校正下載的 Pinnacle 歷史補的：`node scripts/backfill-history.mjs out.sql fixtures.json`，再用 `wrangler d1 execute --remote --file` 匯入。
  - 即時比分從 2026-11-30 才開始存，之前的比賽走勢圖只有每場結束的點。
- 沒有歷史資料時，重播會改用現在的賠率。

## 隊伍 logo

- 網站用的是 D1 資料庫的 `logos` 表，網址是 `/logos/<代號>.png?v=<版本>`。換了 logo 版本就會變，所以瀏覽器可以永久快取。
- repo 的 `team_logo/<代號>.png` 是 D1 的完整備份，內容一模一樣。兩邊都統一是 128×128 PNG，用隊伍代號命名。
- 代號的算法：隊名轉小寫，去掉 team、esports、e-sports、gaming、club，再去掉符號。例如 `Team Vitality` → `vitality`。
- 新增或換 logo：在管理頁的「隊伍 Logo」上傳，任何圖片都會自動縮成 128×128 PNG（上限 300 KB）。上傳後要匯出，備份才會同步：

  ```bash
  node scripts/logos.mjs export          # D1 → team_logo/（以 D1 為準，D1 已經刪掉的也會從資料夾刪掉）
  node scripts/logos.mjs check           # 比對 team_logo/ 和 D1，不改任何東西
  node scripts/logos.mjs import [代號…]   # team_logo/ → D1，只上傳和 D1 不同的檔案（要 .dev.vars 的 ADMIN_PASSWORD）
  ```

  - 腳本透過網站本身的 API 讀寫，和管理頁一樣。`import` 只收 128×128 PNG，每次上傳間隔 3.5 秒，避免超過每分鐘 20 次寫入的限制。
  - 加 `--base http://localhost:8787` 可以改對本機的 `npm run dev`；在沙盒裡要加 `NODE_USE_ENV_PROXY=1`。
- 最早 21 隊的 logo 取自各隊官網，其他的在管理頁上傳。2026-12-01 起 `team_logo/` 改成存 D1 的 32 個 logo；之前那些檔名亂碼、格式混雜的原始檔，還可以從 git 歷史找到。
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
