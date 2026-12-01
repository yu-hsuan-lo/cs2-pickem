CREATE TABLE IF NOT EXISTS fixtures (
  id TEXT PRIMARY KEY,          -- OddsPapi fixtureId
  p1 TEXT, p2 TEXT,             -- team names (participant1 / participant2)
  p1_id TEXT, p2_id TEXT,
  start_time TEXT NOT NULL,     -- ISO UTC
  true_start TEXT,
  true_end TEXT,                -- when the match ended (OddsPapi trueEndTime)
  status INTEGER,               -- 0 not started, 1 live, 2 finished, 3 cancelled
  winner INTEGER,               -- 1 | 2 | NULL
  wsrc TEXT,                    -- 'api' | 'admin' | NULL
  score TEXT,                   -- maps, e.g. '2:1'
  detail TEXT,                  -- best-of-one round score, e.g. '13:6'
  maps TEXT,                    -- round score of every map of a longer series, e.g. '13:8,9:13,13:11'
  map_names TEXT,               -- every map's name in order, from Liquipedia, e.g. 'Inferno,Mirage,Ancient'
  o1 REAL, o2 REAL,             -- decimal match-winner odds for p1 / p2
  odds_at TEXT, odds_book TEXT,
  odds_kind TEXT,               -- 'closing' | 'latest' | NULL
  hist_tries INTEGER DEFAULT 0,
  score_tries INTEGER DEFAULT 0,
  score_tried_at TEXT,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS entries (
  id TEXT PRIMARY KEY,
  stage TEXT NOT NULL,          -- 's1' | 's2' | 's3' | 'po'
  name TEXT NOT NULL,
  picks TEXT NOT NULL,          -- JSON
  pin TEXT NOT NULL,            -- 'salt:sha256hex'
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS entries_stage_name ON entries (stage, name COLLATE NOCASE);

CREATE TABLE IF NOT EXISTS logos (
  k TEXT PRIMARY KEY,           -- normalised team key, e.g. 'natusvincere'
  data TEXT NOT NULL,           -- base64 PNG, 128x128
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS kv (
  k TEXT PRIMARY KEY,
  v TEXT
);

-- History for replaying the pass chances (/api/history): every match-winner price the cron saw, and every live score.
CREATE TABLE IF NOT EXISTS odds_hist (
  fixture_id TEXT NOT NULL,
  at TEXT NOT NULL,             -- when the price was quoted (ISO UTC)
  o1 REAL NOT NULL, o2 REAL NOT NULL,
  kind TEXT,                    -- 'latest' | 'closing' | 'backfill'
  PRIMARY KEY (fixture_id, at)
);

CREATE TABLE IF NOT EXISTS live_hist (
  fixture_id TEXT NOT NULL,
  at TEXT NOT NULL,             -- time of the newest score update in the response (else of the poll)
  s1 INTEGER, s2 INTEGER,       -- maps won
  r1 INTEGER, r2 INTEGER,       -- rounds in the current map
  PRIMARY KEY (fixture_id, at)
);

-- abuse counters (src/guard.js): wrong PINs / admin passwords and new entries, per key, in a fixed window
CREATE TABLE IF NOT EXISTS guard (
  k TEXT PRIMARY KEY,
  n INTEGER NOT NULL,
  until INTEGER NOT NULL
);

-- OddsPapi keys added on the admin page (spent before the secrets ODDSPAPI_KEY…; within each group each request uses the key with the most left)
CREATE TABLE IF NOT EXISTS api_keys (
  k TEXT PRIMARY KEY,
  added_at TEXT NOT NULL,
  removed_at TEXT
);
