import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';

import worker from '../src/index.js';
import { fakeD1 } from './d1.js';
import { openReceipt } from '../src/receipts.js';
import speedWorker from '../../speed-worker/src/index.js';
import { signReceipt, b64url, nextSlotEnd, SLOT } from '../../speed-worker/src/receipts.js';

const SITE = 'https://ipgoblin.com';
const KEY = 'test-receipt-key';
const MiB = 1024 * 1024;
const T0 = Date.parse('2026-11-30T19:00:00Z');

let env;
let clock;
const realNow = Date.now;
Date.now = () => clock;
after(() => { Date.now = realNow; });

beforeEach(() => {
  env = { DB: fakeD1(), RUN_KEY: 'run-key', RECEIPT_KEY: KEY };
  clock = T0;
});

let serial = 0;
const playerId = (n = ++serial) => `tester-${String(n).padStart(6, '0')}-xxxxxxxxxx`;
const newTest = () => b64url(crypto.getRandomValues(new Uint8Array(16)));
const reqId = () => b64url(crypto.getRandomValues(new Uint8Array(9)));

const sign = (kind, testId, bytes, t0, dt, rtt = 30, asn = 14593, cc = 'US') =>
  signReceipt(KEY, {
    kind, test: testId, req: reqId(), bytes, t0: Math.round(t0), dt: Math.round(dt), rtt, colo: 'DFW', asn, cc,
  });

/** A version 1 receipt, as the speed worker signed them before it stamped the network in. */
function signV1(kind, testId, bytes, t0, dt, rtt = 30) {
  const body = `v1.${kind}.${testId}.${reqId()}.${bytes}.${Math.round(t0)}.${Math.round(dt)}.${rtt}.DFW`;
  return `${body}.${createHmac('sha256', KEY).update(`speed-receipt|${body}`).digest().subarray(0, 16).toString('base64url')}`;
}

/** The receipt slot ends in a `total`-byte download, as the speed worker lays them out. */
function slotEnds(total) {
  const ends = [];
  for (let end = total >= SLOT ? nextSlotEnd(0, total) : null; end !== null;
    end = end === total ? null : nextSlotEnd(end, total)) ends.push(end);
  return ends;
}

/** What the newest receipt vouches for once `got` bytes of a `size`-byte download have arrived. */
const vouchedAfter = (got, size) => slotEnds(size).filter((end) => end <= got).at(-1) ?? 0;

/** Bytes received by time `t`, each interval's bytes arriving evenly. */
function bytesBy(intervals, t) {
  let n = 0;
  for (const iv of intervals) {
    if (t >= iv.end) n += iv.bytes;
    else if (t > iv.start) n += (iv.bytes * (t - iv.start)) / (iv.end - iv.start);
  }
  return n;
}

const warmup = (run) => Math.min(1200, 0.4 * run);
const round2 = (v) => Math.round(v * 100) / 100;

/**
 * A browser test on a link of these speeds, run the way site/speedtest.js
 * runs one: four streams per phase, chunks doubling while they finish fast,
 * stopping at the phase's time or byte budget. `down` and `up` are the link in
 * Mbps; the result reports what the browser would measure on it, which is
 * lower on very fast links because each stream idles a round trip between
 * requests. Returns what the browser would post.
 *
 * `asn` is the network the speed server sees the test on, or one per download
 * stream; `v1` signs receipts the way the speed server did before it stamped
 * the network in.
 */
async function simulate({
  down = 200, up = 20, rtt = 30, testId = newTest(), start = clock - 20_000, asn = 14593, v1 = false,
} = {}) {
  const receipts = [];
  const perMs = (mbps) => (mbps * 125) / 4; // bytes per ms, per stream
  const asnOf = (stream) => (Array.isArray(asn) ? asn[stream] : asn);
  const signed = (kind, bytes, t0, dt, stream) =>
    (v1 ? signV1(kind, testId, bytes, t0, dt, rtt) : sign(kind, testId, bytes, t0, dt, rtt, asnOf(stream)));

  // Download. Each response leaves receipts in slots; the browser keeps the
  // newest it read, so one cut off at the deadline counts to its last slot.
  const downEnd = start + 8000;
  const received = [];
  for (let s = 0; s < 4; s++) {
    let t = start + 10;
    let size = MiB;
    let budget = 30 * MiB;
    while (t < downEnd && budget > 0) {
      const ms = size / perMs(down);
      const finished = t + ms <= downEnd;
      const got = finished ? size : (downEnd - t) * perMs(down);
      received.push({ start: t, end: t + got / perMs(down), bytes: got });
      const vouched = finished ? size : vouchedAfter(got, size);
      if (vouched > 0) receipts.push(await signed('d', vouched, t, vouched / perMs(down), s));
      budget -= got;
      if (ms < 1200 && size < 26 * MiB) size = Math.min(size * 2, 26 * MiB);
      t += ms + rtt;
    }
  }
  const downLast = Math.max(...received.map((r) => r.end));
  const downCut = start + warmup(downLast - start);
  const downMs = downLast - downCut;
  const downMbps = ((bytesBy(received, downLast) - bytesBy(received, downCut)) * 8) / downMs / 1000;

  // Upload. Cloudflare hands the Worker an upload once it has all arrived, so
  // each receipt is stamped when its upload finished, which is also when the
  // browser counts it.
  const upStart = downEnd + 200;
  const upEnd = upStart + 6000;
  const finished = [];
  if (up > 0) {
    for (let s = 0; s < 4; s++) {
      let t = upStart;
      let size = 256 * 1024;
      let budget = 12 * MiB;
      while (t < upEnd && budget > 0) {
        const ms = size / perMs(up);
        if (t + ms > upEnd + 3000) break;
        receipts.push(await signed('u', size, t + ms, 2, 0));
        finished.push({ at: t + ms, bytes: size });
        budget -= size;
        if (ms < 1200 && size < 8 * MiB) size = Math.min(size * 2, 8 * MiB);
        t += ms + rtt;
      }
    }
  }
  finished.sort((a, b) => a.at - b.at);
  let upMbps = 0;
  let upMs = 0;
  if (finished.length) {
    const last = finished.at(-1).at;
    const base = finished.find((f) => f.at >= upStart + warmup(last - upStart));
    // Like the browser, fall back to the whole run when the window is a thin slice of it.
    const steady = base && last > base.at && last - base.at >= 0.5 * (last - upStart);
    const counted = steady ? finished.filter((f) => f.at > base.at) : finished;
    upMs = steady ? last - base.at : last - upStart;
    upMbps = (counted.reduce((n, f) => n + f.bytes, 0) * 8) / upMs / 1000;
  }

  return {
    test: testId,
    down: round2(downMbps),
    up: round2(upMbps),
    ping: rtt + 4,
    jitter: 1.5,
    window: { down: downMs / 1000, up: upMs / 1000 },
    receipts,
  };
}

function request(path, init = {}, cf) {
  const req = new Request(`https://scores.ipgoblin.com${path}`, init);
  if (cf) Object.defineProperty(req, 'cf', { value: cf });
  return req;
}

const call = (path, init, cf) => worker.fetch(request(path, init, cf), env);

const STARLINK = { country: 'US', asn: 14593, asOrganization: 'Space Exploration Technologies Corporation' };
const ATT = { country: 'US', asn: 7018, asOrganization: 'AT&T Enterprises, LLC' };
const STARLINK_ASN = STARLINK.asn;
const ATT_ASN = ATT.asn;

async function post(result, { player = playerId(), name = 'SPEEDY', title, origin = SITE, cf = STARLINK } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (origin) headers.origin = origin;
  const r = await call('/v1/speed/results', {
    method: 'POST', headers, body: JSON.stringify({ ...result, player, name, ...(title === undefined ? {} : { title }) }),
  }, cf);
  return { status: r.status, headers: r.headers, body: await r.json() };
}

async function board(query = '') {
  const r = await call(`/v1/speed/leaderboard${query}`);
  return { status: r.status, headers: r.headers, body: await r.json() };
}

const runCount = () => env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM speed_runs').get().n;

test('an honest result goes on the board, once, with where it came from', async () => {
  const result = await simulate({ down: 300, up: 25, rtt: 30 });
  const player = playerId();
  const r = await post(result, { player, name: 'zoë!' });

  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.headers.get('access-control-allow-origin'), SITE);
  assert.deepEqual(r.body.posted, {
    name: 'ZOE!', down: result.down, up: result.up, ping: 34, improved: true, isp: 'Starlink',
  });
  assert.equal(r.body.size, 100);
  assert.equal(r.body.cutoff, 0);
  assert.deepEqual(r.body.yours, {
    rank: 1, name: 'ZOE!', down: result.down, up: result.up, ping: 34, country: 'US', isp: 'Starlink',
    at: new Date(clock).toISOString(), you: true,
  });
  assert.deepEqual(r.body.top, [r.body.yours]);

  const again = await post(result, { player });
  assert.equal(again.status, 409);
  assert.equal(runCount(), 1);

  const row = env.DB.sqlite.prepare('SELECT down_bound, up_bound, rtt, colo, asn FROM speed_runs').get();
  assert.ok(row.down_bound >= result.down / 1.25, `bound ${row.down_bound}`);
  assert.deepEqual({ rtt: row.rtt, colo: row.colo, asn: row.asn }, { rtt: 30, colo: 'DFW', asn: 14593 });
});

test('allowed titles are shown on the board and follow the tester name', async () => {
  const player = playerId();
  const first = await post(await simulate({ down: 300, up: 25 }), { player, title: 'Edge Sprinter' });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.posted.title, 'Edge Sprinter');
  assert.equal(first.body.yours.title, 'Edge Sprinter');

  const slower = await post(await simulate({ down: 200, up: 20 }), { player, name: 'SNEAKY', title: 'Packet Plodder' });
  assert.equal(slower.status, 200, JSON.stringify(slower.body));
  assert.equal(slower.body.yours.name, 'SNEAKY');
  assert.equal(slower.body.yours.title, 'Packet Plodder');
  assert.equal(env.DB.sqlite.prepare('SELECT title FROM speed_bests WHERE player = ?').get(player).title, 'Packet Plodder');
});

test('unknown leaderboard titles are rejected before a result is stored', async () => {
  const result = await simulate({ down: 300, up: 25 });
  const r = await post(result, { title: '<script>nope</script>' });
  assert.equal(r.status, 422);
  assert.match(r.body.error, /earned goblin title/);
  assert.equal(runCount(), 0);
});

test('slow and fast honest tests both get on', async () => {
  const posted = [];
  for (const [down, up] of [[3, 1], [25, 5], [120, 12], [940, 40], [2400, 900], [10000, 5000]]) {
    const result = await simulate({ down, up });
    const r = await post(result);
    assert.equal(r.status, 200, `${down}/${up}: ${JSON.stringify(r.body)}`);
    posted.push(result.down);
  }
  const lb = await board();
  assert.deepEqual(lb.body.top.map((e) => e.down), posted.reverse());
});

test('only the speed test on ipgoblin.com may post', async () => {
  const result = await simulate();
  assert.equal((await post(result, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await post(result, { origin: null })).status, 403);
  assert.equal((await post(result, { origin: 'http://127.0.0.1:8799' })).status, 403);

  env.ALLOW_LOCAL_ORIGINS = 'true';
  assert.equal((await post(result, { origin: 'http://127.0.0.1:8799' })).status, 200);

  const pre = await call('/v1/speed/results', {
    method: 'OPTIONS', headers: { origin: SITE, 'access-control-request-method': 'POST' },
  });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-origin'), SITE);
});

test('a result needs receipts that are real, for this test, and recent', async () => {
  const result = await simulate();

  const forged = structuredClone(result);
  forged.receipts[0] = forged.receipts[0].replace(/^(v\d\.d\.[^.]+\.[^.]+\.)(\d+)/, (m, head, bytes) => head + (Number(bytes) * 4));
  assert.notEqual(forged.receipts[0], result.receipts[0]);
  assert.match((await post(forged)).body.error, /not measured here/);

  const other = await simulate();
  const borrowed = { ...result, receipts: [...result.receipts, other.receipts[0]] };
  assert.match((await post(borrowed)).body.error, /not measured here/);

  const old = await simulate({ start: clock - 2 * 60 * 60 * 1000 });
  assert.match((await post(old)).body.error, /too old/);

  assert.equal((await post({ ...result, receipts: [] })).status, 422);
  assert.equal(runCount(), 0);
});

test('a download faster than the server saw is refused', async () => {
  const honest = await simulate({ down: 100 });
  assert.match((await post({ ...honest, down: honest.down * 2 })).body.error, /does not add up/);
  // A little optimism is let through: the browser and server never agree exactly.
  assert.equal((await post({ ...honest, down: round2(honest.down * 1.15) })).status, 200);
});

test('a window the browser could not have measured is refused', async () => {
  const honest = await simulate({ down: 100 });
  const r = await post({ ...honest, window: { ...honest.window, down: 0.5 } });
  assert.match(r.body.error, /not measured here/);
});

test('too little of a test cannot vouch for a big number', async () => {
  const honest = await simulate({ down: 100 });
  const first = honest.receipts.filter((t) => /^v\d\.d\./.test(t)).slice(0, 1);
  const ups = honest.receipts.filter((t) => /^v\d\.u\./.test(t));
  assert.ok(first.length && ups.length);
  const r = await post({ ...honest, receipts: [...first, ...ups], window: { ...honest.window, down: 0.3 } });
  assert.equal(r.status, 422);
});

test('upload is held to the uploads that really arrived, and may be zero', async () => {
  const honest = await simulate({ down: 100, up: 20 });
  assert.match((await post({ ...honest, up: round2(honest.up * 2) })).body.error, /does not add up/);
  // Claiming far more also runs out of uploaded bytes to vouch for it.
  assert.match((await post({ ...honest, up: round2(honest.up * 10) })).body.error, /could not count enough/);

  const none = await simulate({ down: 100, up: 0 });
  const r = await post(none);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.posted.up, 0);
});

test('a ping faster than the network allows is refused', async () => {
  const honest = await simulate({ rtt: 50 });
  assert.match((await post({ ...honest, ping: 5 })).body.error, /does not add up/);
  assert.equal((await post({ ...honest, ping: 48 })).status, 200);
});

test('a line only moves up, takes the name used last, and ties go to the first', async () => {
  const player = playerId();
  const best = await simulate({ down: 500 });
  await post(best, { player, name: 'MEL' });
  const slower = await post(await simulate({ down: 300 }), { player, name: 'MELLY' });
  assert.equal(slower.body.posted.improved, false);
  assert.deepEqual(slower.body.top.map((e) => [e.name, e.down]), [['MELLY', best.down]]);
  assert.equal(slower.body.yours.rank, 1);
  assert.equal(runCount(), 2);

  clock += 1000;
  await post(await simulate({ down: 500 }), { name: 'TWIN' });
  const lb = await board();
  assert.deepEqual(lb.body.top.map((e) => e.name), ['MELLY', 'TWIN']);
});

test('a tester qualifies separately on each network they race from', async () => {
  // Launch day: Starlink, then a faster run on AT&T, then a slower one on
  // Starlink, all from one browser. Each network keeps its own line and name.
  const player = playerId();
  const starlink = await simulate({ down: 120 });
  assert.equal((await post(starlink, { player, name: 'MJSC' })).body.yours.rank, 1);

  const att = await post(await simulate({ down: 200, asn: ATT_ASN }), { player, name: 'MJSA', cf: ATT });
  assert.equal(att.status, 200, JSON.stringify(att.body));
  assert.equal(att.body.posted.improved, true);
  assert.deepEqual(att.body.top.map((e) => [e.name, e.isp, e.you]), [
    ['MJSA', 'AT&T Enterprises', true],
    ['MJSC', 'Starlink', true],
  ]);
  assert.equal(att.body.yours.isp, 'AT&T Enterprises');

  const slower = await post(await simulate({ down: 80 }), { player, name: 'MJSC' });
  assert.equal(slower.body.posted.improved, false);
  // After a post, `yours` is the line for the network the run came from.
  assert.deepEqual(
    [slower.body.yours.rank, slower.body.yours.name, slower.body.yours.down, slower.body.yours.isp],
    [2, 'MJSC', starlink.down, 'Starlink'],
  );
  assert.deepEqual(slower.body.top.map((e) => e.name), ['MJSA', 'MJSC']);

  // Reading the board, it is the tester's best line.
  assert.equal((await board(`?player=${player}`)).body.yours.name, 'MJSA');
  assert.equal(runCount(), 3);
});

test('the board holds a hundred, and a faster run knocks the hundredth off', async () => {
  const speeds = [];
  for (let i = 1; i <= 100; i++) {
    const result = await simulate({ down: 10 + i, up: 2 });
    speeds.push(result.down);
    const r = await post(result, { player: playerId(1000 + i), name: `G${i}` });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  }
  let lb = await board('?limit=100');
  assert.equal(lb.body.top.length, 100);
  assert.equal(lb.body.cutoff, speeds[0]);
  assert.equal(lb.body.top[99].name, 'G1');

  // Matching the hundredth is not enough.
  const tie = await post(await simulate({ down: 11 }), { name: 'TIE' });
  assert.equal(tie.status, 200);
  assert.equal(tie.body.yours, null);

  const fast = await post(await simulate({ down: 400 }), { name: 'ZOOM' });
  assert.equal(fast.body.yours.rank, 1);
  assert.equal(fast.body.top.length, 10, 'a post returns the top ten');
  lb = await board('?limit=100');
  assert.equal(lb.body.cutoff, speeds[1]);
  assert.ok(!lb.body.top.some((e) => e.name === 'G1'));
});

test('the board is open to read, marks your line, and hides who moderation hid', async () => {
  const me = playerId();
  await post(await simulate({ down: 50 }), { player: me, name: 'ME' });
  await post(await simulate({ down: 900 }), { name: 'CHEAT' });

  let lb = await board(`?limit=1&player=${me}`);
  assert.equal(lb.status, 200);
  assert.equal(lb.headers.get('access-control-allow-origin'), '*');
  assert.deepEqual(lb.body.top.map((e) => e.name), ['CHEAT']);
  assert.equal(lb.body.yours.rank, 2);

  env.DB.sqlite.prepare("UPDATE speed_bests SET hidden = 1 WHERE name = 'CHEAT'").run();
  lb = await board(`?player=${me}`);
  assert.deepEqual(lb.body.top.map((e) => [e.rank, e.name, !!e.you]), [[1, 'ME', true]]);

  // A hidden tester's next run does not bring them back, from any network.
  const cheat = env.DB.sqlite.prepare("SELECT player FROM speed_bests WHERE name = 'CHEAT'").get().player;
  await post(await simulate({ down: 950 }), { player: cheat, name: 'CHEAT' });
  await post(await simulate({ down: 960, asn: ATT_ASN }), { player: cheat, name: 'CHEAT', cf: ATT });
  assert.deepEqual((await board()).body.top.map((e) => e.name), ['ME']);
});

test('the Grand Prix page lists the board and escapes what it shows', async () => {
  await post(await simulate({ down: 321 }), { name: '<B>OB', title: 'Edge Sprinter' });
  const r = await call('/speed');
  assert.equal(r.status, 200);
  const html = await r.text();
  assert.match(html, /GOBLIN GRAND PRIX/);
  assert.match(html, /BOB/);
  assert.match(html, /Edge Sprinter/);
  assert.doesNotMatch(html, /<B>OB/);
  assert.match(html, /Starlink/);

  const arcade = await (await call('/')).text();
  assert.match(arcade, /href="\/speed"/);
});

test('names follow the arcade rules', async () => {
  const result = await simulate();
  assert.match((await post(result, { name: '   ' })).body.error, /name/);
  const rude = 'shpx'.replace(/[a-z]/g, (c) => String.fromCharCode(((c.charCodeAt(0) - 84) % 26) + 97));
  assert.match((await post(result, { name: rude })).body.error, /refuse/);
});

/** Reads the receipts out of a download body the way the browser does. */
function receiptsIn(body) {
  return slotEnds(body.length)
    .map((end) => Buffer.from(body.subarray(end - SLOT, end)).toString('latin1').trimEnd())
    .filter((text) => /^v\d\./.test(text));
}

test('receipts from the real speed worker are accepted, with the network it saw', async () => {
  const testId = newTest();
  const speedEnv = { RECEIPT_KEY: KEY };
  const speed = (path, init) => {
    const req = new Request(`https://speed.ipgoblin.com${path}`, init);
    Object.defineProperty(req, 'cf', { value: { ...ATT, colo: 'ATL' } });
    return speedWorker.fetch(req, speedEnv);
  };

  const receipts = [];
  for (let i = 0; i < 4; i++) {
    const body = new Uint8Array(await (await speed(`/down?bytes=${MiB}&test=${testId}`)).arrayBuffer());
    receipts.push(receiptsIn(body).at(-1));
  }
  for (let i = 0; i < 2; i++) {
    const res = await speed(`/up?test=${testId}`, { method: 'POST', body: new Uint8Array(512 * 1024) });
    receipts.push((await res.json()).receipt);
  }

  // Posted from Starlink, but the speed server saw the test on AT&T.
  const r = await post({
    test: testId, down: 1.5, up: 1, ping: 20, jitter: 2, window: { down: 0.5, up: 0.5 }, receipts,
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.yours.rank, 1);
  const row = env.DB.sqlite.prepare('SELECT asn, colo, country FROM speed_runs').get();
  assert.deepEqual({ ...row }, { asn: ATT_ASN, colo: 'ATL', country: 'US' });
});

test('a result goes on the line for the network it was measured on, wherever it is posted from', async () => {
  const player = playerId();
  const line = (asn) => env.DB.sqlite.prepare('SELECT name, isp, country FROM speed_bests WHERE player = ? AND asn = ?')
    .get(player, asn);

  // Measured on Starlink, then posted after switching to AT&T.
  const switched = await post(await simulate({ down: 150, asn: STARLINK_ASN }), { player, name: 'SKY', cf: ATT });
  assert.equal(switched.status, 200, JSON.stringify(switched.body));
  assert.equal(switched.body.posted.isp, 'Starlink');
  assert.deepEqual(
    [switched.body.yours.isp, switched.body.yours.down],
    ['Starlink', switched.body.posted.down],
  );
  assert.equal(line(ATT_ASN), undefined, 'nothing goes on the AT&T line');

  // Cloudflare only names the network a result is posted from, so a network
  // measured from elsewhere takes the name the board already knows it by...
  await post(await simulate({ down: 400, asn: ATT_ASN }), { player: playerId(), name: 'FIBRE', cf: ATT });
  await post(await simulate({ down: 300, asn: ATT_ASN }), { player, name: 'WIRE', cf: STARLINK });
  assert.deepEqual({ ...line(ATT_ASN) }, { name: 'WIRE', isp: 'AT&T Enterprises', country: 'US' });

  // ...or its number, when the board has never seen it.
  const unknown = await post(await simulate({ down: 50, asn: 64500 }), { player, name: 'ODD', cf: STARLINK });
  assert.equal(unknown.body.posted.isp, 'AS64500');
});

test('a test split across networks goes on the one that carried most of its download', async () => {
  const player = playerId();
  const r = await post(await simulate({ down: 300, asn: [ATT_ASN, ATT_ASN, ATT_ASN, STARLINK_ASN] }), { player, cf: STARLINK });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(env.DB.sqlite.prepare('SELECT asn FROM speed_bests WHERE player = ?').all(player).map((row) => row.asn), [ATT_ASN]);
});

test('version 1 receipts still go on the network they are posted from', async () => {
  const player = playerId();
  const r = await post(await simulate({ down: 220, v1: true }), { player, name: 'OLDIE', cf: ATT });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.posted.isp, 'AT&T Enterprises');
  assert.equal(env.DB.sqlite.prepare('SELECT asn FROM speed_bests WHERE player = ?').get(player).asn, ATT_ASN);

  // Each version has exactly its own fields.
  const testId = newTest();
  const v2 = await sign('d', testId, MiB, clock - 5000, 100);
  const v1 = signV1('d', testId, MiB, clock - 5000, 100);
  assert.equal((await openReceipt(KEY, v2)).asn, STARLINK_ASN);
  assert.equal((await openReceipt(KEY, v1)).asn, null);
  const resign = (body) => `${body}.${createHmac('sha256', KEY).update(`speed-receipt|${body}`).digest().subarray(0, 16).toString('base64url')}`;
  const v2Fields = v2.split('.');
  assert.equal(await openReceipt(KEY, resign(['v1', ...v2Fields.slice(1, -1)].join('.'))), null, 'v1 with a network');
  assert.equal(await openReceipt(KEY, resign(['v2', ...v1.split('.').slice(1, -1)].join('.'))), null, 'v2 without one');
});

test('migration 0003 rebuilds the board from the runs, one line per tester per network', () => {
  const db = new DatabaseSync(':memory:');
  const dir = new URL('../migrations/', import.meta.url);
  const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  const at = files.indexOf('0003_speed_by_network.sql');
  assert.ok(at > 0);
  for (const f of files.slice(0, at)) db.exec(readFileSync(new URL(f, dir), 'utf8'));

  // Launch day under one line per tester: the AT&T run replaced the Starlink
  // line, then a slower Starlink run renamed it. Plus a hidden tester and one
  // whose network Cloudflare did not report.
  const run = db.prepare(`
    INSERT INTO speed_runs (test, player, name, down, up, ping, jitter, down_bound, up_bound,
                            rtt, colo, country, asn, isp, created_at)
    VALUES (?, ?, ?, ?, 5, 30, 2, ?, 6, NULL, 'IAD', 'US', ?, ?, ?)`);
  run.run('test-0000000000001', 'mel', 'MJSC', 128.75, 144.09, 14593, 'Starlink', 1000);
  run.run('test-0000000000002', 'mel', 'MJSA', 130.68, 153.43, 7018, 'AT&T Enterprises', 2000);
  run.run('test-0000000000003', 'mel', 'MJSC', 82.95, 78.43, 14593, 'Starlink', 3000);
  run.run('test-0000000000004', 'hid', 'CHEAT', 900, 950, 14593, 'Starlink', 4000);
  run.run('test-0000000000005', 'anon', 'NOWHERE', 10, 12, null, null, 5000);
  const best = db.prepare(`
    INSERT INTO speed_bests (player, name, down, up, ping, colo, country, asn, isp, created_at, hidden)
    VALUES (?, ?, ?, 5, 30, 'IAD', 'US', ?, ?, ?, ?)`);
  best.run('mel', 'MJSC', 130.68, 7018, 'AT&T Enterprises', 2000, 0);
  best.run('hid', 'CHEAT', 900, 14593, 'Starlink', 4000, 1);
  best.run('anon', 'NOWHERE', 10, null, null, 5000, 0);

  for (const f of files.slice(at)) db.exec(readFileSync(new URL(f, dir), 'utf8'));

  const lines = db.prepare('SELECT player, asn, name, down, isp, created_at, hidden FROM speed_bests ORDER BY down DESC')
    .all().map((r) => ({ ...r }));
  assert.deepEqual(lines, [
    { player: 'hid', asn: 14593, name: 'CHEAT', down: 900, isp: 'Starlink', created_at: 4000, hidden: 1 },
    { player: 'mel', asn: 7018, name: 'MJSA', down: 130.68, isp: 'AT&T Enterprises', created_at: 2000, hidden: 0 },
    { player: 'mel', asn: 14593, name: 'MJSC', down: 128.75, isp: 'Starlink', created_at: 1000, hidden: 0 },
    { player: 'anon', asn: 0, name: 'NOWHERE', down: 10, isp: null, created_at: 5000, hidden: 0 },
  ]);
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'speed_bests_by_rank'").get());
});
