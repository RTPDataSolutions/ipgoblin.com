-- The Goblin Grand Prix: the speed test leaderboard.

-- Every accepted result, one row per test. This is the audit trail: what to
-- read when a result looks wrong, with what the speed server's receipts
-- allowed next to what the browser claimed.
CREATE TABLE speed_runs (
  id         INTEGER PRIMARY KEY,
  test       TEXT    NOT NULL UNIQUE,  -- the id the receipts were signed for, so a test posts once
  player     TEXT    NOT NULL,         -- random id the browser made up; not an account
  name       TEXT    NOT NULL,
  down       REAL    NOT NULL,         -- Mbps, as the browser measured it
  up         REAL    NOT NULL,         -- Mbps
  ping       REAL    NOT NULL,         -- ms
  jitter     REAL    NOT NULL,         -- ms
  down_bound REAL    NOT NULL,         -- the most download the receipts allowed, Mbps
  up_bound   REAL    NOT NULL,         -- the same for upload
  rtt        INTEGER,                  -- Cloudflare's round trip to the browser, ms
  colo       TEXT,                     -- the Cloudflare edge that ran the test
  country    TEXT,                     -- these three are from Cloudflare, when the result was posted
  asn        INTEGER,
  isp        TEXT,
  created_at INTEGER NOT NULL          -- epoch milliseconds
);

CREATE INDEX speed_runs_by_time ON speed_runs (created_at);

-- Each tester's best run, by download speed. A row only ever gets faster. The
-- board is the top hundred of these and is never reset.
CREATE TABLE speed_bests (
  player     TEXT    PRIMARY KEY,
  name       TEXT    NOT NULL,
  down       REAL    NOT NULL,
  up         REAL    NOT NULL,
  ping       REAL    NOT NULL,
  colo       TEXT,
  country    TEXT,
  asn        INTEGER,
  isp        TEXT,
  created_at INTEGER NOT NULL,
  hidden     INTEGER NOT NULL DEFAULT 0  -- moderation; see the README
);

-- The board is a walk down this index, reading only the rows it returns.
CREATE INDEX speed_bests_by_rank ON speed_bests (hidden, down DESC, created_at);
