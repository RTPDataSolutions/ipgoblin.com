import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';

import worker from '../src/index.js';
import { SEG, SLOT, MAX_SLOTS } from '../src/receipts.js';

const KEY = 'test-receipt-key';
const TEST = 'AbCdEfGhIjKlMnOp_-12';
const MiB = 1024 * 1024;

const call = (path, init, env = { RECEIPT_KEY: KEY }) =>
  worker.fetch(new Request(`https://speed.ipgoblin.com${path}`, init), env);

async function body(res) {
  return new Uint8Array(await res.arrayBuffer());
}

/** Splits a receipt into its fields, checking the signature the way scores-worker must. */
function open(receipt) {
  const at = receipt.lastIndexOf('.');
  const signed = receipt.slice(0, at);
  const sig = createHmac('sha256', KEY).update(`speed-receipt|${signed}`).digest().subarray(0, 16)
    .toString('base64url');
  assert.equal(receipt.slice(at + 1), sig, 'signature');
  const [v, kind, testId, req, bytes, t0, dt, rtt, colo] = signed.split('.');
  return { v, kind, test: testId, req, bytes: Number(bytes), t0: Number(t0), dt: Number(dt), rtt: Number(rtt), colo };
}

/**
 * The receipts in a download body, wherever they are, so the tests check the
 * layout rather than repeat it. Random filler matches `v1.d.` about once in a
 * terabyte.
 */
function slots(bytes) {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length);
  const out = [];
  for (let at = buf.indexOf('v1.d.'); at !== -1; at = buf.indexOf('v1.d.', at + 1)) {
    out.push({ end: at + SLOT, text: buf.subarray(at, at + SLOT).toString('latin1').trimEnd() });
  }
  return out;
}

const range = (n, step) => Array.from({ length: n }, (_, i) => (i + 1) * step);

test('without a test id the download is plain filler, as before', async () => {
  const res = await call('/down?bytes=1048576');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-length'), '1048576');
  const data = await body(res);
  assert.equal(data.length, MiB);
  assert.deepEqual(slots(data), [], 'no receipt expected');
});

test('a test id is ignored without RECEIPT_KEY, or when it is malformed', async () => {
  for (const [path, env] of [
    [`/down?bytes=1048576&test=${TEST}`, {}],
    ['/down?bytes=1048576&test=short', { RECEIPT_KEY: KEY }],
    ['/down?bytes=1048576&test=has.a.dot.in.it.xxxx', { RECEIPT_KEY: KEY }],
  ]) {
    const data = await body(await call(path, undefined, env));
    assert.equal(data.length, MiB);
    assert.deepEqual(slots(data), [], `${path} should carry no receipts`);
  }
});

test('a test download carries a signed, cumulative receipt in every slot', async () => {
  const before = Date.now();
  const res = await call(`/down?bytes=${MiB}&test=${TEST}`);
  assert.equal(res.headers.get('content-length'), String(MiB));
  const data = await body(res);
  assert.equal(data.length, MiB);

  const found = slots(data).map((s) => ({ end: s.end, ...open(s.text) }));
  assert.deepEqual(found.map((r) => r.end), [SEG, 2 * SEG, 3 * SEG, MiB]);
  for (const r of found) {
    assert.equal(r.v, 'v1');
    assert.equal(r.kind, 'd');
    assert.equal(r.test, TEST);
    assert.equal(r.bytes, r.end, 'a slot covers everything up to its end');
    assert.equal(r.colo, '-');
    assert.equal(r.rtt, 0);
    assert.ok(r.t0 >= before && r.t0 <= Date.now());
  }
  assert.equal(new Set(found.map((r) => r.req)).size, 1, 'one request id per response');
  assert.equal(new Set(found.map((r) => r.t0)).size, 1, 'one start time per response');
  const dts = found.map((r) => r.dt);
  assert.deepEqual(dts, [...dts].sort((a, b) => a - b), 'time only moves forward');
});

test('slots never collide: a short tail folds into the final slot', async () => {
  const cases = [
    [SLOT - 1, []],
    [SLOT, [SLOT]],
    [SEG + 100, [SEG + 100]],
    [SEG + SLOT, [SEG, SEG + SLOT]],
    [2 * SEG, [SEG, 2 * SEG]],
  ];
  for (const [n, ends] of cases) {
    const data = await body(await call(`/down?bytes=${n}&test=${TEST}`));
    assert.equal(data.length, n);
    const found = slots(data).map((s) => open(s.text).bytes);
    assert.deepEqual(found, ends, `bytes=${n}`);
  }
});

test('a big download spaces its receipts out, up to MAX_SLOTS of them', async () => {
  const cases = [
    [4 * MiB, [...range(15, SEG), 4 * MiB]],
    // One segment's worth past that, and they are twice as far apart.
    [4 * MiB + SLOT, [...range(8, 2 * SEG), 4 * MiB + SLOT]],
    // The largest download there is: every 1.75 MiB, not every 256 KiB.
    [26 * MiB, [...range(14, 7 * SEG), 26 * MiB]],
  ];
  for (const [n, ends] of cases) {
    const data = await body(await call(`/down?bytes=${n}&test=${TEST}`));
    assert.equal(data.length, n);
    const found = slots(data).map((s) => ({ end: s.end, ...open(s.text) }));
    assert.deepEqual(found.map((r) => r.end), ends, `bytes=${n}`);
    for (const r of found) assert.equal(r.bytes, r.end, 'a slot covers everything up to its end');
    assert.ok(found.length <= MAX_SLOTS);
  }
});

test('a test upload returns a receipt for what arrived', async () => {
  const sent = new Uint8Array(300_000);
  const res = await call(`/up?test=${TEST}`, { method: 'POST', body: sent });
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.received, sent.length);
  const r = open(json.receipt);
  assert.equal(r.kind, 'u');
  assert.equal(r.test, TEST);
  assert.equal(r.bytes, sent.length);

  const plain = await (await call('/up', { method: 'POST', body: sent })).json();
  assert.deepEqual(plain, { received: sent.length, colo: null });
});

test('the edge is readable from another origin', async () => {
  const res = await call('/ping');
  assert.equal(res.status, 204);
  assert.match(res.headers.get('access-control-expose-headers'), /x-goblin-colo/);
});
