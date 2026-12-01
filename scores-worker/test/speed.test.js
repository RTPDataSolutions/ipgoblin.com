import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';

import worker from '../src/index.js';
import { fakeD1 } from './d1.js';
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

const sign = (kind, testId, bytes, t0, dt, rtt = 30) =>
  signReceipt(KEY, { kind, test: testId, req: reqId(), bytes, t0: Math.round(t0), dt: Math.round(dt), rtt, colo: 'DFW' });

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
 */
async function simulate({ down = 200, up = 20, rtt = 30, testId = newTest(), start = clock - 20_000 } = {}) {
  const receipts = [];
  const perMs = (mbps) => (mbps * 125) / 4; // bytes per ms, per stream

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
      if (vouched > 0) receipts.push(await sign('d', testId, vouched, t, vouched / perMs(down), rtt));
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
        receipts.push(await sign('u', testId, size, t + ms, 2, rtt));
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

async function post(result, { player = playerId(), name = 'SPEEDY', origin = SITE, cf = STARLINK } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (origin) headers.origin = origin;
  const r = await call('/v1/speed/results', {
    method: 'POST', headers, body: JSON.stringify({ ...result, player, name }),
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
  assert.deepEqual(r.body.posted, { name: 'ZOE!', down: result.down, up: result.up, ping: 34, improved: true });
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
  forged.receipts[0] = forged.receipts[0].replace(/^(v1\.d\.[^.]+\.[^.]+\.)(\d+)/, (m, head, bytes) => head + (Number(bytes) * 4));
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
  const first = honest.receipts.filter((t) => t.startsWith('v1.d.')).slice(0, 1);
  const ups = honest.receipts.filter((t) => t.startsWith('v1.u.'));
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

test('a best only moves up, a new name follows the tester, and ties go to the first', async () => {
  const player = playerId();
  const best = await simulate({ down: 500 });
  await post(best, { player, name: 'MEL' });
  const slower = await post(await simulate({ down: 300 }), { player, name: 'MELLY' });
  assert.equal(slower.body.posted.improved, false);
  assert.deepEqual(slower.body.top.map((e) => [e.name, e.down]), [['MELLY', best.down]]);
  assert.equal(runCount(), 2);

  clock += 1000;
  await post(await simulate({ down: 500 }), { name: 'TWIN' });
  const lb = await board();
  assert.deepEqual(lb.body.top.map((e) => e.name), ['MELLY', 'TWIN']);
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

  // A hidden tester's next run does not bring them back.
  await post(await simulate({ down: 950 }), { player: env.DB.sqlite.prepare("SELECT player FROM speed_bests WHERE name = 'CHEAT'").get().player, name: 'CHEAT' });
  assert.deepEqual((await board()).body.top.map((e) => e.name), ['ME']);
});

test('the Grand Prix page lists the board and escapes what it shows', async () => {
  await post(await simulate({ down: 321 }), { name: '<B>OB' });
  const r = await call('/speed');
  assert.equal(r.status, 200);
  const html = await r.text();
  assert.match(html, /GOBLIN GRAND PRIX/);
  assert.match(html, /BOB/);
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
    .filter((text) => text.startsWith('v1.'));
}

test('receipts from the real speed worker are accepted', async () => {
  const testId = newTest();
  const speedEnv = { RECEIPT_KEY: KEY };
  const speed = (path, init) => speedWorker.fetch(new Request(`https://speed.ipgoblin.com${path}`, init), speedEnv);

  const receipts = [];
  for (let i = 0; i < 4; i++) {
    const body = new Uint8Array(await (await speed(`/down?bytes=${MiB}&test=${testId}`)).arrayBuffer());
    receipts.push(receiptsIn(body).at(-1));
  }
  for (let i = 0; i < 2; i++) {
    const res = await speed(`/up?test=${testId}`, { method: 'POST', body: new Uint8Array(512 * 1024) });
    receipts.push((await res.json()).receipt);
  }

  const r = await post({
    test: testId, down: 1.5, up: 1, ping: 20, jitter: 2, window: { down: 0.5, up: 0.5 }, receipts,
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.yours.rank, 1);
});
