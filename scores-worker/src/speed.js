/**
 * The Goblin Grand Prix: the speed test leaderboard, and how a posted result
 * is checked before it goes on it.
 *
 * The speed test is measured in the browser (site/speedtest.js), so a posted
 * result is only a claim. While the test runs, the speed server signs receipts
 * for it (speed-worker/src/receipts.js): how many bytes it sent or received,
 * and when. A result is accepted when what it claims fits what the receipts
 * show the server doing.
 *
 *   Download, which the board ranks by, is checked hardest. The browser says
 *   how long a stretch of the test it measured (`window`), and the claimed
 *   speed has to fit inside what the server sent in its busiest stretch of
 *   that length. The server runs a few MB ahead of the browser, because
 *   Cloudflare buffers between them. That can only make this more lenient,
 *   never stricter, and less so as the window grows.
 *
 *   Upload is checked more loosely. Cloudflare holds an upload until all of it
 *   has arrived, so the server knows when each one finished but not how long
 *   it took. The bytes must really have arrived during the test; the timing
 *   is the browser's.
 *
 *   Latency cannot be much lower than the round trip Cloudflare measured to
 *   the browser, when Cloudflare reports one (over HTTP/3 it usually does not).
 *
 *   The network a result goes on the board under is the one the receipts say
 *   carried most of the download, not the one it was posted from, so a tester
 *   who switches networks before posting still lands on the right line.
 *
 * None of this stops a fast machine somewhere else, and the checks are
 * generous on purpose: turning away a real run is worse than letting an
 * optimistic one through. Moderation covers the rest.
 */

import { openReceipt } from './receipts.js';

const MiB = 1024 * 1024;

// What a real test does (site/speedtest.js): four streams per phase, each
// phase stopping at its time or its byte budget, whichever comes first.
const PHASES = {
  down: { kind: 'd', budget: 120 * MiB, ms: 8000 },
  up: { kind: 'u', budget: 48 * MiB, ms: 6000 },
};
const STREAMS = 4;

export const MAX_MBPS = 20_000;
export const MAX_PING_MS = 10_000;
export const MAX_RECEIPTS = 200;
export const TEST_RE = /^[A-Za-z0-9_-]{16,32}$/;

const FRESH_MS = 60 * 60 * 1000;
const SKEW_MS = 60 * 1000;
// Receipts span the download and upload phases: about 8s and 6s, plus a few
// seconds of overrun each.
const MAX_TEST_MS = 30_000;
// A multi-gigabit link can spend the whole 120 MiB in a fraction of a second.
const MIN_WINDOW_MS = 50;
// A phase stops at its deadline, but a request already out may land up to the
// browser's hard stop, three seconds later.
const OVERRUN_MS = 3500;
// The browser measures at least half of each phase (MIN_WINDOW_FRACTION in
// site/speedtest.js), and the receipts span no more of it than the browser saw.
const MIN_WINDOW_SHARE = 0.45;
const SLACK = 1.25;
const SLACK_MBPS = 1;
// The receipts must account for this much of what the claimed speed implies.
const COVER = 0.4;

const isNum = (v, min, max) => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
const round = (v, places) => Math.round(v * 10 ** places) / 10 ** places;

/** Mbps to bytes per millisecond. */
const bytesPerMs = (mbps) => mbps * 125;
const mbpsOf = (bytes, ms) => (bytes * 8) / ms / 1000;

/**
 * The measured parts of a posted result, tidied, or `{ error }` naming the
 * field that is wrong. Speeds are Mbps, times ms, windows seconds.
 */
export function readResult(body) {
  const { test, down, up, ping, jitter, window: win, receipts } = body;
  if (typeof test !== 'string' || !TEST_RE.test(test)) return { error: 'test' };
  if (!isNum(down, 0.01, MAX_MBPS)) return { error: 'down' };
  if (!isNum(up, 0, MAX_MBPS)) return { error: 'up' };
  if (!isNum(ping, 0.01, MAX_PING_MS)) return { error: 'ping' };
  if (!isNum(jitter, 0, MAX_PING_MS)) return { error: 'jitter' };
  if (!win || !isNum(win.down, 0, 60) || !isNum(win.up, 0, 60)) return { error: 'window' };
  if (!Array.isArray(receipts) || !receipts.length || receipts.length > MAX_RECEIPTS) return { error: 'receipts' };
  return {
    test,
    down: round(down, 2),
    up: round(up, 2),
    ping: round(ping, 1),
    jitter: round(jitter, 1),
    windowMs: { down: win.down * 1000, up: win.up * 1000 },
    receipts,
  };
}

/** The most intervals that overlap at any one moment. */
function mostAtOnce(spans) {
  const edges = [];
  for (const s of spans) edges.push([s.start, 1], [s.end, -1]);
  // An interval that ends exactly when another starts does not overlap it.
  edges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let now = 0;
  let most = 0;
  for (const [, d] of edges) {
    now += d;
    most = Math.max(most, now);
  }
  return most;
}

/**
 * The most bytes sent in any `ms`-long stretch, taking each response's bytes
 * as spread evenly over its interval. The answer sits where a window edge
 * meets an interval edge, so only those placements are tried.
 */
function busiestStretch(spans, ms) {
  let best = 0;
  for (const s of spans) {
    for (const from of [s.start, s.end, s.start - ms, s.end - ms]) {
      const to = from + ms;
      let bytes = 0;
      for (const t of spans) {
        const overlap = Math.min(to, t.end) - Math.max(from, t.start);
        if (overlap > 0) bytes += (t.bytes * overlap) / (t.end - t.start);
      }
      best = Math.max(best, bytes);
    }
  }
  return best;
}

/** The most bytes finishing within any `ms`-long stretch (inclusive). */
function busiestFinish(done, ms) {
  const sorted = [...done].sort((a, b) => a.at - b.at);
  let best = 0;
  let bytes = 0;
  let lo = 0;
  for (let hi = 0; hi < sorted.length; hi++) {
    bytes += sorted[hi].bytes;
    while (sorted[hi].at - sorted[lo].at > ms) bytes -= sorted[lo++].bytes;
    best = Math.max(best, bytes);
  }
  return best;
}

const fail = (error, why) => ({ error, why });

/** Enough receipts to vouch for `mbps` over a phase like `phase`? */
function covered(phase, total, mbps) {
  return total >= COVER * Math.min(phase.budget, bytesPerMs(mbps) * phase.ms);
}

function checkDown(receipts, mbps, ms) {
  if (!receipts.length) return fail('thin', 'no download receipts');
  const spans = receipts.map((r) => ({ start: r.t0, end: r.t0 + Math.max(r.dt, 1), bytes: r.bytes }));
  const span = Math.max(...spans.map((s) => s.end)) - Math.min(...spans.map((s) => s.start));
  const total = spans.reduce((n, s) => n + s.bytes, 0);

  if (mostAtOnce(spans) > STREAMS + 2) return fail('invalid', 'too many downloads at once');
  if (ms < MIN_WINDOW_MS || ms > PHASES.down.ms + OVERRUN_MS || ms < MIN_WINDOW_SHARE * span) {
    return fail('invalid', `download window ${ms}ms against a ${span}ms test`);
  }
  if (!covered(PHASES.down, total, mbps)) return fail('thin', `download receipts cover ${total} bytes`);

  const bound = mbpsOf(busiestStretch(spans, ms), ms);
  if (mbps > SLACK * bound + SLACK_MBPS) return fail('fast', `download ${mbps} over ${round(bound, 2)}`);
  return { bound };
}

function checkUp(receipts, mbps, ms) {
  if (mbps === 0) return { bound: 0 };
  if (!receipts.length) return fail('thin', 'no upload receipts');
  const done = receipts.map((r) => ({ at: r.t0 + r.dt, bytes: r.bytes }));
  const span = Math.max(...done.map((d) => d.at)) - Math.min(...done.map((d) => d.at));
  const total = done.reduce((n, d) => n + d.bytes, 0);

  if (ms < MIN_WINDOW_MS || ms > PHASES.up.ms + OVERRUN_MS || ms < MIN_WINDOW_SHARE * span) {
    return fail('invalid', `upload window ${ms}ms against ${span}ms of uploads`);
  }
  if (!covered(PHASES.up, total, mbps)) return fail('thin', `upload receipts cover ${total} bytes`);

  const bound = mbpsOf(busiestFinish(done, ms), ms);
  if (mbps > SLACK * bound + SLACK_MBPS) return fail('fast', `upload ${mbps} over ${round(bound, 2)}`);
  return { bound };
}

function mostCommon(values) {
  const counts = new Map();
  for (const v of values) if (v) counts.set(v, (counts.get(v) || 0) + 1);
  let best = null;
  for (const [v, n] of counts) if (!best || n > counts.get(best)) best = v;
  return best;
}

/**
 * The network a test ran over, as the speed server saw it: the one that
 * carried most of the download, since the board ranks by download. Null when
 * the receipts do not say, as version 1 receipts do not.
 */
function networkOf(receipts) {
  const downs = receipts.filter((r) => r.kind === 'd' && r.asn !== null);
  if (!downs.length) return { asn: null, country: null, networks: 0 };
  const bytes = new Map();
  for (const r of downs) bytes.set(r.asn, (bytes.get(r.asn) || 0) + r.bytes);
  let asn = null;
  for (const [a, n] of bytes) if (asn === null || n > bytes.get(asn)) asn = a;
  const country = mostCommon(downs.filter((r) => r.asn === asn).map((r) => r.country));
  return { asn, country, networks: bytes.size };
}

/**
 * Checks a result from readResult against its receipts. Returns
 * `{ downBound, upBound, rtt, colo, asn, country, networks }`, or
 * `{ error, why }` where `error` is one of 'invalid' (not a test this server
 * ran), 'stale', 'thin' (too little of the test to vouch for) or 'fast'
 * (claims more than the server saw), and `why` is for the logs. `asn` and
 * `country` are the network the test ran over, or null when the receipts do
 * not say; `networks` is how many networks its download used.
 */
export async function checkResult(secret, result, now) {
  const opened = await Promise.all(result.receipts.map((text) => openReceipt(secret, text)));
  if (opened.some((r) => !r || r.test !== result.test)) return fail('invalid', 'bad receipt');

  // A download leaves a receipt every 256 KiB, each covering everything
  // before it, so the newest one per request is the one that counts.
  const byRequest = new Map();
  for (const r of opened) {
    const seen = byRequest.get(r.req);
    if (seen && (seen.kind !== r.kind || seen.t0 !== r.t0 || seen.asn !== r.asn)) {
      return fail('invalid', 'inconsistent request');
    }
    if (!seen || r.bytes > seen.bytes) byRequest.set(r.req, r);
  }
  const receipts = [...byRequest.values()];

  const first = Math.min(...receipts.map((r) => r.t0));
  const last = Math.max(...receipts.map((r) => r.t0 + r.dt));
  if (first < now - FRESH_MS) return fail('stale', 'receipts over an hour old');
  if (last > now + SKEW_MS) return fail('invalid', 'receipts from the future');
  if (last - first > MAX_TEST_MS) return fail('invalid', `test took ${last - first}ms`);

  const down = checkDown(receipts.filter((r) => r.kind === 'd'), result.down, result.windowMs.down);
  if (down.error) return down;
  const up = checkUp(receipts.filter((r) => r.kind === 'u'), result.up, result.windowMs.up);
  if (up.error) return up;

  // Cloudflare's round trip is the network's floor. A browser timing a whole
  // request cannot beat it; the margin covers the edge measuring a moment later.
  const rtts = receipts.map((r) => r.rtt).filter((n) => n > 0);
  const rtt = rtts.length ? Math.min(...rtts) : null;
  if (rtt && result.ping < 0.4 * rtt - 3) return fail('fast', `ping ${result.ping} under rtt ${rtt}`);

  return {
    downBound: round(down.bound, 2),
    upBound: round(up.bound, 2),
    rtt,
    colo: mostCommon(receipts.map((r) => r.colo)),
    ...networkOf(receipts),
  };
}

// Where Cloudflare's name for a network is not what anyone calls it.
const ISP_ALIASES = { 14593: 'Starlink' };

/** A network name fit for the board: legal suffixes say nothing about speed. */
export function ispName(asn, org) {
  if (ISP_ALIASES[asn]) return ISP_ALIASES[asn];
  if (typeof org !== 'string') return null;
  let name = org.replace(/\s+/g, ' ').trim();
  for (let i = 0; i < 2; i++) {
    name = name.replace(
      /[,.]?\s+(inc|llc|l\.l\.c|ltd|limited|corp|corporation|co|company|gmbh|ag|s\.?a|b\.?v|plc|pty|s\.?r\.?l|oy|ab|sas|spa)\.?$/i,
      '',
    );
  }
  return name.slice(0, 40).trim() || null;
}
