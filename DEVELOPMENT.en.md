# Developer notes

Development, deployment and maintenance notes for [CS2 Pick'Em Odds](README.md). For what the site does, see the [README](README.md).

This is the English version of [DEVELOPMENT.md](DEVELOPMENT.md). When you change one, change the other too.

## URLs and deployment

- Site: <https://cs2-pickem.yu-hsuan-lo.workers.dev/>
- Admin page: <https://cs2-pickem.yu-hsuan-lo.workers.dev/admin>
  - The `admin.html` link in the footer redirects to `/admin`.
  - The admin page is kept out of search engines (`X-Robots-Tag` in `_headers`, and `robots.txt`).
- Names on Cloudflare:
  - The Worker is `cs2-pickem`; the URL is `<Worker name>.<subdomain>.workers.dev`.
  - The account's workers.dev subdomain is `yu-hsuan-lo` (the same account's Wikipedia battle game is at `wikibattle.yu-hsuan-lo.workers.dev`).
  - The D1 database is `cs2-pickem`.
- The old URLs no longer work:
  - `cs2-pickem.cs2-pickem.workers.dev` stopped when the subdomain changed on 2026-12-01. That `cs2-pickem` Worker was deleted; today's `cs2-pickem` is a different one.
  - `cs2.majorpickem.workers.dev` stopped when the subdomain became `yu-hsuan-lo` on 2026-12-06.
  - `cs2.yu-hsuan-lo.workers.dev` stopped when the Worker was renamed from `cs2` to `cs2-pickem` on 2026-12-06.
- To change the URL, rename the Worker. Don't just change `name` in `wrangler.jsonc` and deploy: that creates a second Worker with no secrets, and its cron syncs the same D1.
  - Rename it in the Cloudflare dashboard or through the API: `PATCH /accounts/<account id>/workers/workers/<Worker id>` with `{"name": "new-name"}`. Secrets, cron, D1 and the other bindings move with it.
  - Then update `name` in `wrangler.jsonc`, the URLs in the docs and `public/index.html`, the URL on `public/og.png`, and the Turnstile widget's allowed domains (otherwise the human check fails when adding picks).

Deploying:

```bash
git status                                    # make sure there are no unrelated changes first
npm run deploy                                # needs npx wrangler login first
set -a; . ./.env; set +a; npx wrangler deploy # or use CLOUDFLARE_API_TOKEN from .env (Edit Cloudflare Workers permission)
```

After a deploy, anyone with the site open sees "The site was updated"; clicking it reloads the page (see [Security and traffic](#security-and-traffic)).

## Architecture

- **Front end**: `public/`, plain HTML/CSS/JS, no framework and no build step.
  - The simulation runs in Web Workers in the browser (`sim-core.js`, `sim-worker.js`). Two workers take turns: a new run goes to the idle one, and the one holding the results on screen handles the recalculation while dragging picks, suggested picks and the trend replay.
  - When the page opens, a 10,000-run pass shows first, then a 1,000,000-run pass replaces it. After that, a new 1,000,000-run pass runs only when matches, odds and so on change; the old results stay on screen until it's done.
  - When only entries change (added, edited, deleted), nothing is simulated again: the entries are rescored on the samples behind what's on screen (`rescoreEntries`), so a saved entry shows up almost at once.
  - For language and dark/light, see [Language and theme](#language-and-theme).
  - Rounding never turns an unsettled chance into 100% or 0% (`pct`, `ratio` in `app.js`): 99.6% shows as ">99%", and a match's win chances as "99:1". Only a decided result reads 100%.
  - Whether an entry has already passed or failed is decided in `sim-core.js` (the `sure` that `evalSwiss` and `evalPO` return):
    - Swiss (`swissSure`): every outcome of the drawn, unfinished matches is tried. If every outcome leaves it with at least 5 correct, it has passed; if no outcome gets it to 5 (even with all its other open picks coming good), it has failed.
    - This catches results earlier than only counting "5 correct or 6 wrong". Example: the site's best picks for Stage 3 on 2026-12-05 had 1 correct and 5 wrong, and needed all 4 remaining Advance picks to come good. But two of them, NAVI and BetBoom, played each other in the 1-2 pool, and the loser was out at 1-3, so the entry had already failed.
    - Rounds not drawn yet count as open: every team can still win or lose. So a result is sometimes recognized a little late, but an entry that still has a chance is never called settled.
    - Playoffs: failed as soon as one of its three challenges is out of reach; passed once all three are done. The page shows the playoffs in terms of the coin instead (see the Major Coin under "Known limitations"), so `evalPO` also returns each challenge's state (`chs`) and the chance of completing 0 to 3 of them (`dist`), from which the page works out its own `sure`.
    - The two outcomes in "Live now" (`whatIf`) and every point of the trend chart (`stageHistory`) carry the same `sure`:
      - "Live now": when a team winning would settle the entry, the row shows "Passed" (orange) or "Failed" (grey), as on the leaderboard, still with its ▲▼ change.
      - Trend chart: 0% or 100% only when settled.
      - When not settled, both show a chance such as "<0.1%".
  - Whether a Swiss projected matchup is already settled is also decided in `sim-core.js` (`swissProjSure`; the result is the `sure` on each pairing in `proj`):
    - The first 12 undecided matches (drawn, or still to be paired by the rules), in the order they come up, are replayed through the pairing rules for every outcome (4,096 replays). A pairing that every replay gives is settled: it shows "Set" with no chance.
    - Example: Stage 3 round 5 on 2026-12-05. Two of the three matches in the six-team 2:2 pool were drawn, so the remaining NAVI and Aurora could only play each other, though the schedule didn't list that match yet.
    - A pairing that only comes after those 12 matches is never settled. Nor is any pairing while fewer than 16 teams are listed (round 1 not fully listed yet), because the missing teams would change every pairing.
    - A pairing that isn't settled shows ">99%" even when every simulated run had it, because its other outcomes may just be too rare for the simulation to come across.
    - Checked against replays of all three stages: every pairing marked settled came up in 100% of simulated runs and was later played.
- **Back end**: `src/worker.js`, a Cloudflare Worker with a D1 database.
  - Static files are served by Cloudflare directly, not through the Worker; the Worker only handles `/api/*` and `/logos/*`.
  - A cron runs every minute and decides from the quota whether to fetch fixtures, scores and odds from OddsPapi this time.
- **Data sources**:
  - OddsPapi free plan: 250 requests per key per month, reset on the 1st at 00:00 UTC. `/v4/historical-odds` doesn't count against the quota but only covers finished matches, so it's used to fill in closing odds. The code spreads the remaining quota over the remaining match days automatically.
  - Liquipedia: map names, results of stuck matches, Swiss seeding; see [Map scores](#map-scores).

| Path | Contents |
|---|---|
| `src/worker.js` | API, per-minute cron, quota allocation; event settings at the top |
| `src/oddspapi.js` | Parses OddsPapi fixtures, scores and odds |
| `src/liquipedia.js` | Parses Liquipedia pages (map names, results, seeding) |
| `src/guard.js` | Rate limits, lockouts, cross-site checks, Turnstile, security headers |
| `public/index.html`, `app.js`, `style.css` | Main page |
| `public/sim-core.js`, `sim-worker.js` | The simulation engine, and the Web Worker that runs it in the background |
| `public/i18n.js` | Language and theme |
| `public/admin.html`, `admin.js` | Admin page |
| `public/_headers` | Security headers for static files |
| `schema.sql` | D1 tables |
| `scripts/` | Backfill, calibration and test scripts |
| `team_logo/` | Full backup of every team logo (same as D1); see [Team logos](#team-logos) |
| `docs/` | README screenshots (entry names replaced with neutral placeholders) |

Not committed: `.dev.vars`, `.env` (keys), `seed/` (downloaded and looked-up data), `.tools/` (test browser), `node_modules/`, `.wrangler/`.

D1 tables (`schema.sql`):

- `fixtures`: matches.
- `entries`: Pick'Em entries; PINs are stored hashed.
- `logos`: team logos.
- `odds_hist`, `live_hist`: history for the trend chart.
- `guard`: lockout counters.
- `api_keys`: keys added on the admin page.
- `kv`: other state. The main keys:
  - `state`, `state_ver`, `state_cfg`: the snapshot for the front end.
  - `meta`: sync log, quota, speed.
  - `live`: live-score fetch log.
  - `overrides`: settings entered by hand on the admin page.
  - `lp`, `lp_alias`, `lp_seeds`: Liquipedia.
  - `keys_off`: disabled Worker-secret keys (first 8 characters only).

## Common commands

```bash
npm run dev                 # local testing (http://localhost:8787); the cron can be triggered by hand
npm run db:init:local       # create the local D1 tables; npm run db:seed:local loads seed/seed.sql
node scripts/test-sim.mjs   # test the simulation engine on the seed data
node scripts/browser-check.mjs out/ --live --tab s2 [--lang en] [--theme light]
                            # open the live site in headless Chromium, screenshot desktop and phone widths, check the trend chart and errors (setup at the top of the script)
node scripts/browser-check.mjs out/ --state state.json [--history history.json]
                            # same, but with the local public/ and a saved /api/state
```

Backfills (all use quota; keys are read from `.dev.vars`):

```bash
npm run backfill                   # refetch winners and closing odds of finished matches, writes seed/seed.sql
node scripts/backfill-detail.mjs   # fill in BO1 round scores (e.g. 13:6), writes seed/detail.sql
node scripts/backfill-history.mjs out.sql [fixtures.json]   # fill in trend-chart history from the calibration downloads (no quota)
```

Load the generated SQL into the live D1 with `npx wrangler d1 execute cs2-pickem --remote --file <file>`.

## Passwords and keys

| Name | Purpose | Where |
|---|---|---|
| `ODDSPAPI_KEY`, `ODDSPAPI_KEY_2`…`_10` | OddsPapi keys | Worker secret |
| `ADMIN_PASSWORD` | Admin page password | Worker secret |
| `LIQUIPEDIA_UA` | User-Agent for Liquipedia requests; must include contact details. Liquipedia isn't fetched without it | Worker secret |
| `TURNSTILE_SECRET` | Bot check when adding an entry | Worker secret |
| `TURNSTILE_SITEKEY` | Turnstile's public site key | `vars` in `wrangler.jsonc` |
| `CLOUDFLARE_API_TOKEN` | Deploying | `.env` |

- Local keys and passwords go in `.dev.vars`, which is not committed.
- Set Worker secrets with `npx wrangler secret put <name>`, or several at once with `npx wrangler secret bulk`.
- OddsPapi keys:
  - Their quotas add up, and the total is used to plan how many requests each day gets.
  - Keys added on the admin page are used first, and Worker secrets only once those are all used up (`pickKey` in `spend()`). Within a group, every request that costs quota goes to the key with the most left, so keys in the same group run down evenly. Each key keeps 2 requests in reserve (`KEY_MARGIN`).
  - The free `/historical-odds` follows the same order, picking a key that still has quota.
  - The admin page lists each key's usage.
- Keys can also be added on the admin page under "OddsPapi keys", without a deploy:
  - Before a key is added, the free `/account` is called to check that it works; it's stored in D1's `api_keys` table.
  - These are used before the secret keys (see above).
  - The admin page shows only the first and last 4 characters.
- Any key can be disabled on the admin page, Worker secrets included. Disabling is only a flag and can be undone at any time:
  - Admin-page keys: recorded in `api_keys.removed_at`.
  - Worker-secret keys: the first 8 characters are recorded in kv `keys_off`; the secret itself is never copied into D1. To really remove or replace a secret, use wrangler.
  - A disabled key sends no requests, and its quota isn't counted in the daily plan.
  - Keep at least one key in use, or the cron can't fetch anything.
- Turnstile is only on when both the site key and the secret are set; without them, adding an entry has no bot check.

## API

| Path | Description |
|---|---|
| `GET /api/state` | Snapshot of the event, matches, entries and logo versions, plus sync status and `cfg` (`build`, Turnstile site key) |
| `GET /api/history` | Odds and live-score history for the trend chart (loaded only when the trend chart opens) |
| `POST /api/entries` | Add an entry (needs Turnstile) |
| `PUT` / `DELETE /api/entries/<id>` | Edit / delete an entry (needs the PIN or the admin password) |
| `GET /logos/<slug>.png` | Team logo |
| `/api/admin/*` | For the admin page; needs the `x-admin-password` header |

## Language and theme

- `public/i18n.js` loads in `<head>` and handles language and dark/light; `index.html` and `admin.html` share it.
- Text in the code is written in Chinese and wrapped as `_t('中文 {n}', { n })`. The English comes from the `EN` table in `i18n.js`, falling back to the Chinese when a string is missing. When you change a Chinese string, change its key in `EN` too.
  - The English is localized for CS2 players (the in-game Pick'Em's 3-0 / Advance / 0-3, Major Coin and so on), not translated word for word.
  - Fixed text in HTML is marked with `data-i18n`, `data-i18n-title`, `data-i18n-aria` and `data-i18n-ph` (placeholder).
  - Server error messages are in Chinese; the front end translates them with the same table (they also carry a `code` field), the admin page's included. A value that varies (such as a status code from OddsPapi) goes in a separate `detail` field, shown after the translated message, so that the message itself can be looked up.
  - Map numbers read "Map 3" in both languages, as CS players say it.
- Defaults: the language follows the browser (Chinese systems get Chinese, everything else English) and the theme follows the system. The buttons at the top right switch them, and the choice is saved in localStorage.
- The admin page has the same language button at the top right, sharing the main page's choice; it has no theme button and follows the main page's saved choice or the system.
  - The Worker writes the sync log. Besides the Chinese text (`note`), each entry is stored in `parts` (`[Chinese with {name} slots, values]`), which the admin page translates one by one (`log` in `sync`). Entries stored before this change only have the Chinese, and are pushed out as new ones come in (at most 80 are kept).
  - Logo uploads use the page's own "Upload" button, because the browser's built-in file button and "no file chosen" are in the browser's language.
  - The confirmation dialogs before a delete (`window.confirm`) have buttons in the browser's language, as on the main page.
- The light theme's colors are in `:root[data-theme="light"]` in `style.css`.
- Switching language or theme cross-fades the whole page (View Transitions; browsers without them just switch), and no other animation on the page plays then.

## Animations

- Every section is redrawn whole with `innerHTML`, so `paint()` in `app.js` decides what should animate. It remembers the "view" each section (bracket, left column, right column) last showed: the stage, the mode, and which entry is being viewed.
  - A new view plays entrances. On a stage change (or the first display), the bracket fades in column by column, the panels one by one, and the leaderboard fills row by row. For another entry in the same stage, entering or leaving edit mode, or toggling "Show actual results", only the picked teams pop in.
  - A data update within the same view (the per-minute update, dropping in a team) only moves what changed.
- Elements opt in with three attributes:
  - `data-k`: a key that stays the same across redraws.
  - `data-sig`: what it shows; it only animates when this changes.
  - `data-fx`: how it animates (`FX`).
  - Elements with `data-flip` also slide when they change position (leaderboard rows).
- The `FX` kinds:
  - `num`: the pass chance counts from the old number to the new one, and its bar moves with it; the word pops in when the entry has passed or failed for sure.
  - `draw`: the trend line draws from left to right, then the last dot appears.
  - `coin`: the coin flips once, and completed challenges light up one by one.
  - `fill`: the leaderboard fill slides to the new chance. It uses `@property --p` in `style.css`; browsers without it just jump.
  - `pop`: a team dropped into a slot pops in; if the team didn't change, a newly appeared ✓ ✕ pops in instead.
  - `flash`: a match that just ended or whose live score changed, or a playoff row that changed, lights up briefly and fades. A change in odds alone doesn't flash.
- The first three also play on a new view; the last three only within the same view, because a new view already has its entrances.
- Opening (`#intro` in `index.html`; `introOut`, `revealFirst` in `app.js`):
  - When the page opens, a spinning Major coin sits in the middle of the screen with "Loading…" under it, which becomes "Calculating…" once the simulation starts. This covers fetching the data and the first 10,000-run pass.
  - When the first pass is done, the coin flies into the logo at the top left, the backdrop fades out, and the page's entrances play next (`lead` makes this entrance wait for the opening to clear).
  - It shows for at least 0.7 s from page open (`INTRO_MIN`), so it doesn't just flash by when things are quick. Past 0.7 s it only stays until the first pass is done, so it never makes the numbers show up later.
  - It also clears when fetching or simulating fails, so the error message and the refresh button show.
  - If `app.js` never runs at all, `style.css` fades it out by itself after 15 s (`intro-bail`), so it can't block the page forever.
  - With reduced motion, the coin doesn't spin and only fades out at the end.
- Other animations:
  - The stage tab's background slides over from the previous tab (`renderTabs`, using `::before`). On first display, the tabs fade in one after another.
  - A stage with a match being played has a dot on its tab that keeps pulsing outward. Redraws use a negative `animation-delay` to stay on the beat.
  - The map-score card, "The site was updated" and dragging teams on mobile use CSS animations.
- Nothing plays with the system's reduced-motion setting (`prefers-reduced-motion`), in a background tab, or while switching language or theme. CSS animations are only written inside `@media (prefers-reduced-motion: no-preference)`.

## Security and traffic

- `src/guard.js`:
  - Each IP gets at most 300 reads and 20 writes per minute (Workers Rate Limiting, counted per data center, so a burst gets some through).
  - D1's `guard` table holds longer lockouts, one hour from the first failure:
    - 10 wrong PINs for one entry.
    - 30 wrong PINs from one IP.
    - 10 wrong admin passwords from one IP.
    - Also, each IP can add at most 15 entries an hour, and each stage takes at most 500 entries.
  - Writes must be same-origin JSON requests (against CSRF), request bodies are capped at 16 KB (except logo uploads on the admin page), and the admin password is compared in constant time.
  - To lift lockouts after testing: `DELETE FROM guard;` (the cron also clears expired records).
- `public/_headers`: CSP, anti-framing, HSTS and other headers for static files. The Worker's own responses (`/api/*`, logos) get their headers from `guard.js`.
- `/api/history` is cached per Worker isolate until the state version changes (at most 5 minutes), to save D1 reads.
- `/api/state` returns `cfg.build` (a hash of the static files' ETags). After a new deploy, an open page shows "The site was updated" once two updates in a row see the new `build`; clicking it reloads.
- `public/og.png` is the preview image for sharing on Discord, LINE and so on (1200×630).

## Site's best picks

- "Site's best picks" on the leaderboard (網站最佳預測 in Chinese) is the site's own entry: worked out once per stage with "Suggest picks" (`suggestSwiss` / `suggestPO`), and not changed after that.
- The cron adds it (`siteEntryStep` in `src/worker.js`, every minute after the sync):
  - In the 30 minutes before the stage's first match, from the data at that moment (`SITE_LEAD`).
  - If that was missed (say the cron didn't run), it's rebuilt after the first match from what was known before it: for each match only the last price in `odds_hist` before the first match, and only the stage's first-round matches, with no results (`stateAt` in `sim-core.js`). Its `updated_at` is then later than the first match, and the page's explanation says it was rebuilt from pre-lock data.
  - Only while the stage is on (before its `to` in `STAGES`), so finished stages aren't filled in.
  - The Cloudflare free plan gives an invocation 10 ms of CPU (a little more now and then is tolerated), so:
    - The playoffs aren't simulated: the 128 ways the 7 matches can go are each given their exact chance (`exactPO`), which gives the exact best picks, the same as a 1,000,000-run pass chose.
    - A Swiss stage uses 4,000 runs (`SITE_N`). On the data from before Stage 3 started it chose the same picks as 1,000,000 runs.
    - An invocation that goes over the CPU limit is cut off, so each stage gets up to 3 tries (counted in kv `site_pick` before the work), each with a quarter of the runs of the last.
  - Its PIN is random and never shown; to edit or delete it, use the admin password. The sync log gets a line "Site's best picks: …".
- The name is reserved for the site (`RESERVED_NAMES` in `src/worker.js`; Traditional Chinese, Simplified Chinese and English all count): a new entry can't use it, and an edit can't rename an entry to it.
- How it's shown depends on the language (`SITE_ENTRY`, `entryName` in `public/app.js`). Its card title is just the name, without the usual "’s picks".
- It has a coin like the players (the user asked for this on 2026-12-10): its leaderboard row shows its coin, and selecting it shows the "Major Coin" panel, linked across stages by its name.
- It isn't a player's entry, only a reference:
  - The leaderboard sorts it among the players by its chance, but it has no rank (player ranks skip it) and isn't counted in the number of entries.
  - Its row is grey with a dashed border, matching its dashed line on the trend chart; hovering explains that it isn't ranked.
  - Selecting it shows no "Edit", only a line of explanation.
- The Stage 3 one was written into D1 by hand on 2026-12-01 (with the odds of that moment, about 7 hours before the first match). The playoffs one was rebuilt on 2026-12-10, after the first match, from the data as it stood before it.

## Admin page

Log in to [`/admin`](https://cs2-pickem.yu-hsuan-lo.workers.dev/admin) with `ADMIN_PASSWORD`; the button at the top right switches between English and Chinese (see [Language and theme](#language-and-theme)). It can:

- **Data sync**: see the quota, speed and sync log; "Sync now" (uses quota); "Update from Liquipedia".
- **OddsPapi keys**: see each key's usage, add keys, disable or restore any key (Worker secrets included).
- **Match results**: enter or clear a winner by hand.
- **Seed order**, **Playoff bracket order**: manual overrides (optional).
- **Team logos**: upload or delete.
- **Entries**: delete entries.

## Setting up the next Major

Change the settings at the top of `src/worker.js`:

- `TOURNAMENT_ID`: look up OddsPapi's tournament ID with `/v4/tournaments?sportId=17`.
- `EVENT`: the event name.
- `STAGES`: each stage's date range (UTC) and Liquipedia page (`lp`). Whether Stage 3 is all BO3 is set by `allBo3`.
- `EVENT_END` and `MATCH_DAYS`: when the event ends, and its match days.

The coin's upgrade thresholds are in `COIN_TIERS` in `public/app.js`. They can differ between Majors, so check them against the in-game Major page. They currently follow PGL Singapore 2026:

- 11 challenges in all: 1 for activating the coin, 2 per Swiss stage, 4 for the playoffs.
- Activating it gives Bronze; 4 completed challenges upgrade it to Silver, 8 to Gold, and all 11 to Diamond.

Also update the event name and the screenshots (`docs/`) in the README.

## Map scores

- Clicking a match on the bracket (or pressing Enter or Space on a keyboard) opens a card with every map: the two teams and the series score on top, then one row per map with its name and round score. Maps that went to overtime are marked "OT".
  - Finished BO3s and BO5s: every map.
  - Live matches (with a live score): the finished maps plus the one being played (marked "Live"; nothing is listed between maps). A BO1 has a single row.
  - A live match's finished map scores come from `p1`, `p2`… in that live `/v4/scores` call (`maps` in `parseLive`, used only when they agree with the series score). When they're missing, that map shows only its name, with "–" for the score.
- Scores come from each map's `p1`, `p2`, `p3`… in `/v4/scores` and are stored in `fixtures.maps` (e.g. `13:8,9:13,13:11`). They aren't stored when they don't agree with the series score.
- The 22 matches that ended by 2026-11-30 were filled in afterwards: 19 from `seed/maps.json`, and 3 by fetching `/scores` again.
- Map names come from Liquipedia (`src/liquipedia.js`) and are stored in `fixtures.map_names` (e.g. `Inferno,Mirage,Ancient`):
  - They show on the map-score card, in BO1 results (instead of "BO1"), in live scores ("Series 1:1, Map 1 Anubis 13:7, Map 2 Ancient 9:13, Map 3 Mirage 12:9") and in "Map by map" in the trend panel.
  - The source is the MediaWiki API wikitext of each stage's page (`lp` in `STAGES`), where every `{{Match}}` has each map's name and half scores.
  - Teams appear there as codes (nip, navi…). Matching each map's round scores of finished matches against ours teaches which code is which team (stored in kv `lp_alias`), so live matches can be matched afterwards too.
  - Teams that only join in Stage 3 haven't played yet, so their codes are learned from upcoming matches: when one side is a known team, the other side is that team's opponent in our match at the same time (`lpLearnPairs`).
- The Worker fetches at most one page per cron run; how often each page is fetched is set by `lpGap`:
  - Every 10 minutes (`LP_GAP`): a match is live, a match that ended in the last 30 hours still lacks map names, or a Swiss stage in progress doesn't have official seeding yet.
  - Hourly: a match is stuck without a result (see [Known limitations](#known-limitations)).
  - Every 6 hours: only older matches lack names, or an earlier stage lacks seeding.
- The cron runs in whichever Cloudflare data center it lands in, and the shared outbound IPs of some data centers occasionally get a 429 from Liquipedia.
  - After a failure it retries in 5 minutes (usually from another data center); repeated failures double the wait, up to 40 minutes (`lpRetry`).
  - Each stage's last fetch time and consecutive failures are stored in kv `lp`.
- "Update from Liquipedia" on the admin page fetches every stage that needs it right away (missing map names, a live match, a stuck result or missing seeding).
  - The request goes out from the data center nearest the admin, as a fallback when the cron keeps getting blocked.
  - In the log, the data center that sent the request is in brackets, e.g. "Stage 2 (ORD)".
- The official Swiss seed order is read from the same page:
  - Each team's `tiebreaker` in `{{SwissStandings}}` is its seed rank counted from the bottom (16 = seed 1).
  - It's only used when it matches every round-1 pairing (seed k vs seed k+8) (`lpSeeds`). It's stored in kv `lp_seeds` and put into the state as `lpSeeds`.
  - The simulation's order of preference: set by hand on the admin page > Liquipedia > worked out from round 1 and the ratings (`seedOrder` in `sim-core.js`).
  - Verified on 2026-12-01: 8/8 for both Stage 1 and Stage 2.
- Liquipedia's API rules:
  - At most 1 request every 2 seconds.
  - Requests must accept gzip, or it returns 406.
  - The User-Agent must include contact details (Worker secret `LIQUIPEDIA_UA`).
  - Results should be cached as much as possible, and HTML pages must not be scraped.
  - The content is CC-BY-SA and must be credited: the footer's "Data" line lists Liquipedia (text only, with no link or license note, at the owner's request).

## Live matches: what if

- When an entry is being viewed, "Live now" in the left column lists every live match with the entry's pass chance if either team wins. (Clicking a live match on the bracket opens its map scores instead; see [Map scores](#map-scores).)
- How it works (`whatIf` in `public/sim-core.js`): the match's winner is fixed to each team in turn, and the stage is simulated again with the same team ratings and random stream as the main run, 100,000 runs per side (`WHATIF_N`).
- The two numbers, weighted by the current win chances, average out to the current pass chance (within simulation error).
- When the difference from now is under two standard errors (for this run's count), only "±size" is shown, without ▲▼, because the direction could just be noise.
- Entries that have already passed or failed aren't shown.
- If one team winning would settle the entry, that row shows "Passed" or "Failed" with no chance (see the note on settled entries in [Architecture](#architecture)).

## Known limitations

- The free plan has no in-play odds (historical odds only cover finished matches), so live matches are adjusted from the live score instead:
  - The Worker fetches `/v4/scores` during live matches, and keeps part of the day's quota for new pairings and final scores (`LIVE_RESERVE`).
  - Base pace: the first fetch in the minute the match starts (the actual start `true_start` if known, otherwise the scheduled time), then every 50 minutes with no cap, until the match has a result or 6 hours have passed since the start (`LIVE_WINDOW`). With quota to spare it speeds up by the current speed; see the update pace below.
  - The front end works out a per-round win rate from the pre-match chance, then the series chance from the current map and round score (`liveSeriesP` in `public/sim-core.js`).
  - Rounds aren't really independent (economy, streaks), so a lead within a map counts for 80% (`LIVE_DAMP = 0.8`). The damping pulls toward the chance at a tied score at the same point, not toward the pre-match chance, so a favorite only keeps the edge its remaining rounds can still give it.
  - 0.8 was validated on 2026-11-30 against 143 matches (49 from this Major's Stages 1–2, plus 94 from other 2026 events, mostly PGL); see [Calibrating live win chances](#calibrating-live-win-chances). Anything between 0.7 and 1 is within error.
- The update pace adjusts to the quota automatically (`BASE`, `FLOOR`, `pickSpeed` in `src/worker.js`):
  - The cron runs every minute. Each run estimates what today's remaining matches would cost at each speed (`costAt`) and picks the highest speed (1× to 25×) that today's remaining quota can pay for.
  - Every interval is its base interval ÷ the speed, but never below its floor: fixtures, live scores and post-match score checks are at most every 2 minutes. For the estimate, a match's live scores count up to 3 hours after its start (`MATCH_LEN`); a match still unfinished after 3 hours counts up to 6, so stuck matches bring the speed down by themselves.
  - When the fixture list is fetched (`wantFx` in `sync`):
    - A match started more than `fxDue` ago without a result: every `fxGap`.
    - Waiting for pairings: there are no scheduled matches at all, or a stage's match count is stuck between two round totals (`partialRound`, `ROUND_TOTALS`: Swiss 8, 16, 24, 30, 33; playoffs 4, 6, 7). It starts at `awaitGap` and doubles while nothing new appears, up to 6 hours.
    - A match starts within 6 hours: every `odds6h` (at most every 30 minutes), to catch late changes to start times.
    - Otherwise at least every 6 hours.
    - On 2026-12-01, before the first two rules existed, only 5 matches of Stage 3 round 1 showed up, and it took almost 6 hours to fill in the rest.
  - Only 70% of today's remaining quota is planned (`PACE_SHARE`); the rest is kept for the next Swiss round, which isn't drawn yet. Whatever a day doesn't use goes to the later match days.
  - Adding keys speeds things up automatically; when quota runs short it falls back to the base pace.
  - The free but slower calls still run every 5 minutes: the quota check (`/account`, with the Worker's own request count added in between) and closing odds (`/historical-odds`).
  - The admin page shows the current speed and intervals.
- OddsPapi occasionally leaves a match's status stuck, with no score either.
  - For a match still without a result 3 hours after its start (up to 3 days), the Worker reads Liquipedia hourly, and once the match is marked finished there, fills in the winner, score and map scores (`lpResults`, `wsrc = 'lp'`, shown as "Liquipedia" on the admin page). Checked against the 27 results OddsPapi already had: all matched.
  - Until then, the Swiss stage infers the winner from the next round's pairings (shown as "inferred").
  - Matches that neither source has must be entered on the admin page.
- OddsPapi can also mark a match finished before its score is complete (2026-12-02 Aurora vs 1win: a BO3 that ended 0:2 came back as 0:1, and the page took it for a BO1).
  - So a final score is only taken when it's complete enough (`fullScore` in `sync`):
    - In the stages that are mostly BO3 (Stage 3, playoffs), the winner must have won at least 2 maps.
    - The number of maps can't be lower than the maps the live score has already seen played or in progress.
  - Otherwise it counts as one attempt and is checked again later; once out of attempts, it becomes a stuck match for Liquipedia to fill in.
  - On the page, an `allBo3` stage treats even a 1:0 as a BO3.
- Team ratings are fitted only from this Major's matches with odds. A team that hasn't played a match with odds at this Major yet (like the Stage 3 invites) has a rating of 0, which is an average team.
  - Until such a match has odds, its bracket slot shows "No data" instead of a chance, and the tooltip names the team (`noData` in `matchesView` in `sim-core.js`). Playoff slots show "—".
  - If a stage has any such team, the whole stage shows no projected matchups: not in the Swiss empty slots, not as projected playoff pairings, and no "favorite" champion. Even whether two teams with data meet depends on the matches without data (`stageNoData` in `app.js`).
  - The simulation still has to use the default rating, so pass chances in this period are rough. Once odds are out they're used automatically, and the ratings update too.
- A team picked to Advance that goes 3-0 counts as wrong. This follows the in-game rules, but no official documentation confirms it.
- The coin links entries across stages by name (case-insensitive, ignoring leading and trailing spaces).
  - If a stage has no entry under the same name, that stage's challenges count as not done.
  - The coin always counts as activated.
  - The playoffs number is "the chance the coin reaches its next tier", not all three challenges (the user asked for this on 2026-12-10): in the game each of the three playoffs challenges counts on its own.
    - The target is the next tier above where the person stands without the playoffs' three (their other stages' challenges, activating the coin, filling in the playoffs picks). The number is the chance of completing at least as many of the three as that takes (`coinTarget`, `coinChance`, `coinR` in `app.js`).
    - The big number on the left, the leaderboard (also sorted by it), "Live now" and the trend chart all use it; a settled result reads "Upgraded" or "No upgrade". Everyone's target is different, so the leaderboard numbers don't compare like for like.
    - In the playoffs, "Suggest picks" aims at the target of whoever is filling in the picks (the user asked for this on 2026-12-10): it chooses the picks most likely to complete at least as many challenges as the upgrade takes (`k` from `coinTarget`, `suggestPO(C, k)`). The person is the entry being edited, or for a new entry the name typed in the form; when no picks can get them there, it goes for all three as before. In a Swiss stage passing is the only challenge left to add, so it still chooses the best pass odds.
    - The site's best picks still go for all three (`siteSuggest` passes no `k`).
- OddsPapi has marked matches cancelled days after they were played (`status` 3, two Stage 2 matches on 2026-12-07). A match with a winner always counts; only a cancelled match without one is left out (`dropped` in `sim-core.js` and `worker.js`).

## Odds over time and history data

- "Odds over time" in the left column is replayed in the browser (`stageHistory` in `public/sim-core.js`):
  - Each finished map is a step (BO3 and BO5 map end times are estimated within the match in proportion to rounds played, or taken from when the live score first showed them). Live round scores are only used for the final "now" point.
  - "Map by map" lists every step, newest first.
  - When someone else's entry is being viewed and the stage has "Site's best picks", the chart adds a grey dashed line for it, with a legend, and the hover readout (a tap on mobile) also lists its chance at the same point. It isn't drawn when the site's best picks themselves are being viewed. The "Map by map" list only covers the viewed entry.
  - Each step runs 6,000 simulations (`N_HIST` in `app.js`). The last point (or the "now" point during a live match) uses the main simulation's chance.
  - When a point differs from the previous one by less than two standard errors, only "±size" is shown, without ▲▼ or color: the same rule as in "Live now" (`deltaParts`). The standard error comes from each point's own run count. The points share one random stream, but in tests that only made the error of a step's change about a tenth smaller, so they're treated as two independent runs.
  - The replay takes a second or two in the browser (longer on phones) and has to be redone on every data update. The latest finished one is saved in localStorage: the previous one shows while it recomputes, and it shows at once on the next visit, so "Calculating…" only appears on the very first visit.
  - A stuck match whose winner can be inferred from the next round's pairings counts as finished in the replay too.
  - Each step uses only the results known at the time, the pairings drawn by then, the latest odds at the time and the map scores of live matches; it refits the team ratings, then simulates.
- The Worker stores the history for the replay in D1 and serves it at `/api/history`:
  - `odds_hist`: every odds fetch, plus closing odds.
  - `live_hist`: every live-score fetch.
  - `fixtures.true_end`: when a match actually ended.
- Stage 1–2 odds were filled in afterwards from the Pinnacle history downloaded for calibration: `node scripts/backfill-history.mjs out.sql fixtures.json`, then imported with `wrangler d1 execute --remote --file`.
  - Live scores have only been stored since 2026-11-30, so for earlier matches the trend chart only has a point at the end of each match.
- Without history, the replay uses the current odds.

## Team logos

- The site uses the `logos` table in D1, at `/logos/<slug>.png?v=<version>`. The URL changes with the logo version, so browsers can cache it forever.
- `team_logo/<slug>.png` in the repo is a full backup of D1, identical in content. Both are 128×128 PNGs named by team slug.
- The slug: the team name in lower case, without team, esports, e-sports, gaming or club, then without symbols. For example, `Team Vitality` → `vitality`.
- To add or replace a logo, upload it on the admin page under "Team logos"; any image is resized to a 128×128 PNG (300 KB max). Then export it so the backup stays in sync:

  ```bash
  node scripts/logos.mjs export          # D1 → team_logo/ (D1 wins: logos deleted from D1 are deleted from the folder too)
  node scripts/logos.mjs check           # compare team_logo/ with D1, changes nothing
  node scripts/logos.mjs import [slug…]  # team_logo/ → D1, uploads only the files that differ from D1 (needs ADMIN_PASSWORD in .dev.vars)
  ```

  - The script reads and writes through the site's own API, like the admin page. `import` only takes 128×128 PNGs and waits 3.5 seconds between uploads, to stay under the limit of 20 writes per minute.
  - Add `--base http://localhost:8787` to target a local `npm run dev`; in a sandbox, add `NODE_USE_ENV_PROXY=1`.
- The first 21 teams' logos came from their official sites; the rest were uploaded on the admin page. Since 2026-12-01, `team_logo/` holds D1's 32 logos; the earlier originals, with garbled file names and mixed formats, can still be found in the git history.
- Teams without a logo show an abbreviation of their name.

## Calibrating live win chances

Pinnacle's historical odds for finished matches (including in-play prices) can be looked up for free (`/v4/historical-odds`, no quota, one request every 5 seconds). Pinnacle suspends the market when each round starts and reopens it when the round ends, so the prices reveal the score at the end of every round and the market's chance at that moment.

```bash
# 0. (optional) add other events: fetch the matches finished since the start of 2026 into seed/extra.json (1 request of quota per event)
node scripts/calib-discover.mjs 31621 2392 46101 50238 50240 42047 45911 46105 46107 49212 46097
# 1. export this Major's finished matches
npx wrangler d1 execute cs2-pickem --remote --json --command "SELECT id, p1, p2, start_time, true_start, score, detail, o1, o2, odds_kind, winner FROM fixtures WHERE winner IS NOT NULL ORDER BY start_time" > seed/finished.json
# 2. download historical odds into seed/hist/ (free, about 11 s per match, skips what's already downloaded)
node scripts/calib-fetch.mjs
# 3. look up results into seed/results.json (matches with per-map scores also go into seed/maps.json; 1 request of quota per match)
CALIB_KEYS=ODDSPAPI_KEY_3,ODDSPAPI_KEY_2 CALIB_FLOOR=50 node scripts/calib-maps.mjs
# 4. rebuild the score after every round, writes seed/calib.json
node scripts/calib-build.mjs
# 5. compare damping factors
node scripts/calib-fit.mjs
```

- In a WSL sandbox, add `NODE_USE_ENV_PROXY=1` so that Node's `fetch` goes through the proxy.
- To choose the damping, look at the two columns of `calib-fit.mjs` scored on actual results (map Brier, series Brier), not at "Pinnacle RMSE".
  - In the 2026 Stage 1–2 data, Pinnacle's in-play prices react cautiously to a lead (a damping of about 0.5), but predict the actual results worse than the model does.
- Pinnacle often closes the market early, at around a 90% win chance, so only the first part of those matches is usable.
- For most 2026 ESL, BLAST and IEM events, in-play prices update sparsely and miss many rounds, so those events are excluded automatically; PGL events have data as good as this Major's.
  - The exclusion criteria: the first round must appear within 6 minutes of the start, with at least 0.2 rounds per minute and at least 8 score states.
- Other events' `/scores` mostly only have the series score, without per-map round scores, so the map Brier column only covers this Major.
- `calib-maps-fit.mjs` checks how winning a map of a BO3 affects the next one:
  - On 2026-11-30, estimated from the sweep rate of 374 BO3s: about +0.21 (logit) per map ahead, with a 95% interval of [0, 0.42].
  - Pinnacle's prices actually move the other way between maps, so the model leaves this effect out for now.
- Downloaded data and looked-up results are in `seed/`, which isn't committed. The results cost quota, so keep them.
- The market doesn't reopen after a match's final round, so that round is never seen; the rebuild adds it automatically.
