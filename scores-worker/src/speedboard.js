/**
 * D1 queries for the Goblin Grand Prix: one board, never reset, of the hundred
 * fastest testers by their best download. Everyone else rolls off the bottom.
 */

export const BOARD_SIZE = 100;

// Ties go to whoever got there first, so a new run has to beat a speed, not
// just match it, to knock it off.
const TOP_SQL = `
  SELECT name, down, up, ping, country, isp, created_at, player = ?2 AS you
  FROM speed_bests
  WHERE hidden = 0
  ORDER BY down DESC, created_at ASC
  LIMIT ?1`;

const RUN_SQL = `
  INSERT INTO speed_runs (test, player, name, down, up, ping, jitter, down_bound, up_bound,
                          rtt, colo, country, asn, isp, created_at)
  VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)`;

// Only ever moves a best up. `hidden` is left alone, so a hidden tester stays hidden.
const BEST_SQL = `
  INSERT INTO speed_bests (player, name, down, up, ping, colo, country, asn, isp, created_at)
  VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
  ON CONFLICT (player) DO UPDATE SET
    name = excluded.name, down = excluded.down, up = excluded.up, ping = excluded.ping,
    colo = excluded.colo, country = excluded.country, asn = excluded.asn, isp = excluded.isp,
    created_at = excluded.created_at
  WHERE excluded.down > speed_bests.down`;

// A tester's name is whatever they used last, even when the run was slower.
const RENAME_SQL = 'UPDATE speed_bests SET name = ?2 WHERE player = ?1 AND name <> ?2';

/** The whole board, with the given player's line marked. */
export function boardStatement(db, player) {
  return db.prepare(TOP_SQL).bind(BOARD_SIZE, player || '');
}

/** The run, the tester's best, and the rename. Result 1 says whether the best moved. */
export function submitStatements(db, s) {
  return [
    db.prepare(RUN_SQL).bind(
      s.test, s.player, s.name, s.down, s.up, s.ping, s.jitter, s.downBound, s.upBound,
      s.rtt, s.colo, s.country, s.asn, s.isp, s.now,
    ),
    db.prepare(BEST_SQL).bind(s.player, s.name, s.down, s.up, s.ping, s.colo, s.country, s.asn, s.isp, s.now),
    db.prepare(RENAME_SQL).bind(s.player, s.name),
  ];
}

function entry(row, i) {
  const e = {
    rank: i + 1,
    name: row.name,
    down: row.down,
    up: row.up,
    ping: row.ping,
    country: row.country || null,
    isp: row.isp || null,
    at: new Date(row.created_at).toISOString(),
  };
  if (row.you) e.you = true;
  return e;
}

/**
 * The API's board shape. `cutoff` is the download speed a new run has to beat
 * to get on: the hundredth place's, or 0 while there are still empty places.
 * `yours` is the given player's line wherever it is on the board.
 */
export function shapeBoard(result, limit = BOARD_SIZE) {
  const rows = (result.results || []).map(entry);
  return {
    size: BOARD_SIZE,
    top: rows.slice(0, limit),
    cutoff: rows.length < BOARD_SIZE ? 0 : rows[BOARD_SIZE - 1].down,
    yours: rows.find((e) => e.you) || null,
  };
}
