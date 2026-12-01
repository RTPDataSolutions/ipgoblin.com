-- The Goblin Grand Prix: one line per tester per network, so a tester who
-- races from more than one provider qualifies on each. A network is the ASN
-- Cloudflare reports for the post, 0 when it does not say.
--
-- speed_bests is rebuilt from speed_runs, which holds every accepted run:
-- each tester's fastest run on each network (the earliest, on a tie), under
-- the name they last used there. A hidden tester stays hidden.

CREATE TABLE speed_bests_by_network (
  player     TEXT    NOT NULL,
  asn        INTEGER NOT NULL DEFAULT 0,
  name       TEXT    NOT NULL,
  down       REAL    NOT NULL,
  up         REAL    NOT NULL,
  ping       REAL    NOT NULL,
  colo       TEXT,
  country    TEXT,
  isp        TEXT,
  created_at INTEGER NOT NULL,
  hidden     INTEGER NOT NULL DEFAULT 0,  -- moderation; see the README
  PRIMARY KEY (player, asn)
);

INSERT INTO speed_bests_by_network (player, asn, name, down, up, ping, colo, country, isp, created_at, hidden)
SELECT r.player, COALESCE(r.asn, 0),
       (SELECT l.name FROM speed_runs l
        WHERE l.player = r.player AND COALESCE(l.asn, 0) = COALESCE(r.asn, 0)
        ORDER BY l.id DESC LIMIT 1),
       r.down, r.up, r.ping, r.colo, r.country, r.isp, r.created_at,
       COALESCE((SELECT MAX(b.hidden) FROM speed_bests b WHERE b.player = r.player), 0)
FROM speed_runs r
WHERE r.id = (SELECT f.id FROM speed_runs f
              WHERE f.player = r.player AND COALESCE(f.asn, 0) = COALESCE(r.asn, 0)
              ORDER BY f.down DESC, f.created_at, f.id LIMIT 1);

DROP TABLE speed_bests;
ALTER TABLE speed_bests_by_network RENAME TO speed_bests;

-- The board is a walk down this index, reading only the rows it returns.
CREATE INDEX speed_bests_by_rank ON speed_bests (hidden, down DESC, created_at);
