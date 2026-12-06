/**
 * D1 queries for the Goblin Grand Prix: one board, never reset, of the hundred
 * fastest connections. A line is one tester on one network (the ASN Cloudflare
 * reports, 0 when it does not say), so a tester qualifies separately from each
 * provider they race from. Everyone else rolls off the bottom.
 */

export const BOARD_SIZE = 100;

// Ties go to whoever got there first, so a new run has to beat a speed, not
// just match it, to knock it off.
const TOP_SQL = `
  SELECT name, title, down, up, ping, country, isp, created_at, asn, player = ?2 AS you
  FROM speed_bests
  WHERE hidden = 0
  ORDER BY down DESC, created_at ASC
  LIMIT ?1`;

const RUN_SQL = `
  INSERT INTO speed_runs (test, player, name, down, up, ping, jitter, down_bound, up_bound,
                          rtt, colo, country, asn, isp, created_at)
  VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)`;

// Only ever moves a line up. `hidden` is left alone, and a tester's first line
// on a new network starts out hidden if moderation hid them already, so a
// hidden tester stays hidden wherever they race from.
const BEST_SQL = `
  INSERT INTO speed_bests (player, asn, name, down, up, ping, colo, country, isp, created_at, hidden, title)
  VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10,
          COALESCE((SELECT MAX(hidden) FROM speed_bests WHERE player = ?1), 0), ?11)
  ON CONFLICT (player, asn) DO UPDATE SET
    name = excluded.name, down = excluded.down, up = excluded.up, ping = excluded.ping,
    colo = excluded.colo, country = excluded.country, isp = excluded.isp, title = excluded.title,
    created_at = excluded.created_at
  WHERE excluded.down > speed_bests.down`;

// A line's name is whatever the tester used last on that network, even when
// the run was slower.
const RENAME_SQL = 'UPDATE speed_bests SET name = ?3, title = ?4 WHERE player = ?1 AND asn = ?2 AND (name <> ?3 OR title IS NOT ?4)';

// What an earlier run on this network was called, for a result posted from
// another network, when Cloudflare has only named the network it was posted from.
const KNOWN_ISP_SQL = 'SELECT isp FROM speed_runs WHERE asn = ?1 AND isp IS NOT NULL ORDER BY id DESC LIMIT 1';

/** The name the board last gave network `asn`, or null. */
export async function knownIsp(db, asn) {
  const row = await db.prepare(KNOWN_ISP_SQL).bind(asn).first();
  return row ? row.isp : null;
}

/** The whole board, with the given player's lines marked. */
export function boardStatement(db, player) {
  return db.prepare(TOP_SQL).bind(BOARD_SIZE, player || '');
}

/** The run, the line's best, and the rename. Result 1 says whether the line moved. */
export function submitStatements(db, s) {
  const network = s.asn ?? 0;
  return [
    db.prepare(RUN_SQL).bind(
      s.test, s.player, s.name, s.down, s.up, s.ping, s.jitter, s.downBound, s.upBound,
      s.rtt, s.colo, s.country, s.asn, s.isp, s.now,
    ),
    db.prepare(BEST_SQL).bind(s.player, network, s.name, s.down, s.up, s.ping, s.colo, s.country, s.isp, s.now, s.title || null),
    db.prepare(RENAME_SQL).bind(s.player, network, s.name, s.title || null),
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
  if (row.title) e.title = row.title;
  if (row.you) e.you = true;
  return e;
}

/**
 * The API's board shape. `cutoff` is the download speed a new run has to beat
 * to get on: the hundredth place's, or 0 while there are still empty places.
 * `yours` is the given player's line wherever it is on the board: the one on
 * `network` when that is given, as after a post, or else their best.
 */
export function shapeBoard(result, limit = BOARD_SIZE, network = null) {
  const rows = result.results || [];
  const entries = rows.map(entry);
  const mine = rows.findIndex((r) => r.you && (network === null || r.asn === network));
  return {
    size: BOARD_SIZE,
    top: entries.slice(0, limit),
    cutoff: entries.length < BOARD_SIZE ? 0 : entries[BOARD_SIZE - 1].down,
    yours: mine === -1 ? null : entries[mine],
  };
}
