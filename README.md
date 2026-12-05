# CS2 作業通過機率 · CS2 Pick'Em Odds

**[繁體中文](#繁體中文)** · **[English](#english)**

👉 **https://cs2.majorpickem.workers.dev/**

---

## 繁體中文

CS2 Major 觀眾通行證的「賽事競猜挑戰」（Pick'Em）作業，到底有多少機會過關？

把你在遊戲裡填的作業輸入進來，網站會用博彩公司的賠率模擬剩下的比賽，算出你的作業通過機率，並在比賽進行中自動更新。和朋友一起填，還能看排行榜誰的作業最穩。

目前追蹤的賽事：**PGL Major Singapore 2026**。

![網站截圖：Stage 3 第 3 輪進行中，有作業、進行中的比賽、通過機率走勢、對戰表、隊伍機率表和排行榜（名字是代號，排行榜含示範作業）](docs/screenshot-zh.png)

### 功能

- **作業排行榜**：每份作業依通過機率排序，並列出已中、已錯和期望答對數。點名字可以在對戰表上看他填了什麼。
- **填作業**：瑞士輪把隊伍拖到 3:0、晉級、0:3 的圓圈（手機長按拖動，或先點隊伍再點圓圈）；淘汰賽在對戰表上點選勝方。名字公開顯示，修改和刪除要用自己設的 PIN。
- **每個選擇的狀態**：猜中的打勾、猜錯的打叉，還沒分出結果的標出命中機率。
- **推薦作業**：一鍵填入模擬中通過機率最高的組合。
- **網站最佳預測**：每個階段開打前，網站自己用「推薦作業」填一份放進排行榜，和大家一起比。
- **誰贏會怎樣**：每場進行中的比賽，哪一隊贏的話你的通過機率會變成多少。
- **即時比分修正**：比賽打到一半時，依目前的地圖比分和回合比分修正勝率。
- **通過機率走勢**：每打完一張地圖就重算一次，看你的作業機率一路怎麼變化。
- **可能對戰**：還沒公布的下一輪，顯示模擬中最可能出現的對戰組合。依配對規則已經確定的，直接標「確定」。
- **隊伍機率表**：每隊打出 3-0、晉級、0-3 的機率，以及實力值。
- **每張地圖比分**：點已結束或進行中的比賽，看每張地圖的名稱和回合比分（含加時）。
- **硬幣等級**：用同一個名字把各階段的作業串起來，追蹤 Major 硬幣從銅幣到鑽石幣的進度（共 11 項挑戰）。
- 支援繁體中文和英文、深色和淺色主題，電腦和手機都能用。

### 機率怎麼算

1. **賠率換成隊伍實力**：每場比賽取博彩公司（以 Pinnacle 為主）的賠率，扣掉抽水換成勝率，再換算成單張地圖的勝率，用 Bradley–Terry 模型擬合出每隊的實力值。越新的賠率權重越高（每 3 個比賽日減半），已結束的比賽用收盤賠率。
2. **蒙地卡羅模擬**：照 Valve 的瑞士輪規則（依 Buchholz 和種子配對，BO1／BO3）把剩下的比賽模擬 100 萬次，數你的作業有幾次過關。打開網站時先用 1 萬次馬上顯示，再在背景算到 100 萬次後替換；之後資料更新時，畫面保留原本的數字，新的 100 萬次算完才換上。
   模擬在你的瀏覽器裡跑，而且用固定的亂數種子，所以同樣的資料，每個人看到的數字都一樣。
3. **比賽進行中**：免費資料拿不到滾球賠率，所以改從賽前勝率反推每回合的勝率，再依目前的地圖和回合比分算出整場勝率。回合之間並不完全獨立（經濟、氣勢），所以領先的效果打八折；0.8 這個數字是用 143 場比賽的實際結果校正出來的。
4. **自動更新**：伺服器每分鐘檢查一次，依剩下的 API 額度決定多久抓一次賽程、比分和賠率。

### 注意事項

- 這是玩家自己做的非官方網站，和 Valve、PGL 沒有關係。
- 機率是模型估計，不是保證。賠率只用來估算勝率，網站不涉及任何下注。
- 這裡的作業只是方便追蹤，不會同步到遊戲裡。請輸入你在遊戲內實際填的作業。
- 這屆還沒打過比賽的隊伍（例如 Stage 3 才加入的）在開盤前沒有資料，對戰會顯示「無資料」，也不顯示可能的對戰組合；這段期間的通過機率參考價值比較低。

### 資料來源

- 賽程、比分、賠率：[OddsPapi](https://oddspapi.io/)
- 地圖名稱、每張地圖比分、瑞士輪種子：[Liquipedia](https://liquipedia.net/counterstrike/)（CC BY-SA）

### 技術

前端是純 HTML、CSS、JavaScript，沒有框架也不用建置；模擬在瀏覽器的 Web Worker 裡跑。後端是 Cloudflare Workers 加 D1 資料庫。

開發、部署和換下一屆 Major 的設定，請看 [DEVELOPMENT.md](DEVELOPMENT.md)。

---

## English

How likely is your CS2 Major Pick'Em to pass?

Enter the picks you locked in-game, and the site simulates the rest of the event from bookmaker odds to give you live odds that your Pick'Em passes. It updates as matches are played. Get your friends in too, and the leaderboard shows whose picks are holding up best.

Now tracking: **PGL Major Singapore 2026**.

![Screenshot: Stage 3 during round 3, with a Pick'Em, live matches, odds over time, the bracket, team odds and the leaderboard (names are placeholders, the leaderboard includes demo entries)](docs/screenshot-en.png)

### Features

- **Leaderboard**: every entry ranked by its odds to pass, with correct, wrong and expected picks. Click a name to see their picks on the bracket.
- **Add your picks**: in the Swiss stages, drag teams into the 3-0, Advance and 0-3 slots (on mobile, long-press to drag, or tap a team and then a slot). In the playoffs, tap the winners on the bracket. Your name is public; a PIN you set protects edits and deletes.
- **Every pick at a glance**: a check for a correct pick, a cross for a wrong one, and the chance to hit for picks still open.
- **Suggest picks**: fills in the picks with the best simulated odds in one tap.
- **Site's best picks**: before each stage locks, the site enters its own suggested picks on the leaderboard to play along.
- **What if**: for every live match, your odds if either team wins.
- **Live score adjustment**: mid-match win chances are adjusted for the current map and round score.
- **Odds over time**: recalculated after every map, so you can see how your odds moved through the stage.
- **Projected matchups**: before the next round is drawn, the most likely pairings from the simulations. A pairing the Swiss rules already settle says "Set".
- **Team odds**: each team's chances to go 3-0, advance or go 0-3, plus a rating.
- **Map scores**: click a finished or live match for each map's name and round score, overtime included.
- **Major Coin**: entries under the same name are linked across stages to track your coin from Bronze to Diamond (11 challenges).
- English and Traditional Chinese, dark and light themes, desktop and mobile.

### How the odds work

1. **Odds to ratings**: each match's bookmaker odds (mostly Pinnacle) are de-vigged into a win chance and turned into a single-map win chance. A Bradley–Terry model then fits a rating for every team. Newer prices count more (weight halves every 3 match days), and finished matches use closing odds.
2. **Monte Carlo**: the rest of the stage is simulated 1,000,000 times under Valve's Swiss rules (Buchholz and seed pairing, BO1/BO3), counting how often your picks pass. When you open the site, a quick 10,000-run pass shows up first and the full run replaces it in the background; after that, new data shows up once its full run is done.
   The simulation runs in your browser with a fixed random seed, so everyone sees the same numbers for the same data.
3. **Live matches**: the free data has no in-play odds, so the model works out a per-round win rate from the pre-match odds and computes the series win chance from the current map and round score. Rounds aren't fully independent (economy, momentum), so a lead counts for 80% of what the plain model says. The 0.8 was calibrated against the actual results of 143 matches.
4. **Auto-updates**: the server checks every minute and paces how often it fetches fixtures, scores and odds to fit its API quota.

### Good to know

- This is an unofficial fan project, not affiliated with Valve or PGL.
- The odds are model estimates, not guarantees. Bookmaker prices are only used to estimate win chances; there's no betting here.
- Picks entered here are for tracking only and don't sync with the game. Enter the picks you actually locked in-game.
- Teams that haven't played at this Major yet (like the Stage 3 invites) have no data until their odds are out. Their matches show "No data", projected matchups are hidden, and the odds in the meantime are rough.

### Data

- Fixtures, scores and odds: [OddsPapi](https://oddspapi.io/)
- Map names, per-map scores and Swiss seeding: [Liquipedia](https://liquipedia.net/counterstrike/) (CC BY-SA)

### Tech

Plain HTML, CSS and JavaScript on the front end, with no framework and no build step; the simulation runs in a Web Worker in your browser. The back end is a Cloudflare Worker with a D1 database.

Developer notes (in Chinese), including deployment and setting up the next Major: [DEVELOPMENT.md](DEVELOPMENT.md).
