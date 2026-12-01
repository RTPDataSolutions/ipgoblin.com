/**
 * IP Goblin speed test backend — speed.ipgoblin.com
 *
 * Three endpoints, no state:
 *
 *   GET  /ping            204, empty. Latency and jitter come from round trips.
 *   GET  /down?bytes=N    N bytes of incompressible filler.
 *   POST /up              reads the body, discards it, reports the byte count.
 *
 * This measures the connection between the visitor and their nearest Cloudflare
 * edge, which is the same thing every browser-based speed test measures. It is
 * not a measure of the wider internet, and the /colo value says which edge
 * answered.
 *
 * Adding `?test=<id>` to /down or /up makes the Worker sign receipts for what it
 * really sent and received, which is how the Goblin Grand Prix leaderboard
 * tells a real result from a typed-in one. See receipts.js. Without the
 * RECEIPT_KEY secret, or without the parameter, the responses are unchanged.
 *
 * Two limits shape the implementation:
 *
 *   * 10ms CPU per request on the free plan. The response body is therefore
 *     never generated per request. A fixed pool of random blocks is built once
 *     per isolate and streamed out repeatedly, so serving 100MB costs about the
 *     same CPU as serving 100KB. Receipts cost one HMAC each, and there are
 *     at most MAX_SLOTS of them in a response.
 *   * Bandwidth is not metered but is not unlimited either. MAX_CHUNK caps a
 *     single response; the client caps the whole test.
 */

import { SLOT, TEST_RE, nextSlotEnd, receiptsFor, slotBytes } from './receipts.js';

const BLOCK = 65536; // crypto.getRandomValues refuses anything larger
const POOL = 16; // 1 MB of distinct random data, cycled
const MAX_CHUNK = 26 * 1024 * 1024;
const MAX_UPLOAD = 26 * 1024 * 1024;

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'content-type',
  // Without this a browser on another origin cannot read the edge from /ping.
  'access-control-expose-headers': 'x-goblin-colo',
  'access-control-max-age': '86400',
  'timing-allow-origin': '*',
};

const NO_STORE = {
  'cache-control': 'no-store, no-transform',
  'x-robots-tag': 'noindex, nofollow',
};

const USAGE = `IP Goblin speed test backend

  GET  /ping          204 No Content, for latency and jitter
  GET  /down?bytes=N  N bytes of random filler (max ${MAX_CHUNK})
  POST /up            reads and discards the body, returns the byte count

Add &test=<id> to /down or /up for signed receipts, which the Goblin Grand
Prix leaderboard uses to check a result was really measured here.

Measures your link to the nearest Cloudflare edge. Run it from the goblins at
https://ipgoblin.com, or drive it yourself:

  curl -o /dev/null -s -w '%{speed_download} B/s\\n' \\
    'https://speed.ipgoblin.com/down?bytes=10000000'
`;

/**
 * Distinct random blocks, built once per isolate and reused for every request.
 *
 * They must be distinct: a single block repeated would sit well inside a gzip
 * window and compress away to nothing, which would inflate the measured speed.
 * A 1 MB cycle of random data is far wider than any compression window and is
 * incompressible anyway, so what crosses the wire is what we counted.
 */
let pool = null;

function blocks() {
  if (!pool) {
    pool = [];
    for (let i = 0; i < POOL; i++) {
      pool.push(crypto.getRandomValues(new Uint8Array(BLOCK)));
    }
  }
  return pool;
}

/**
 * `bytes` of filler. With `sign`, the last SLOT bytes of every segment, and of
 * the whole body, are a signed receipt instead of filler (see receipts.js).
 */
function filler(bytes, sign = null) {
  const src = blocks();
  let sent = 0;
  let i = 0;
  // Where the next receipt slot ends; never reached without `sign`.
  let slotEnd = sign && bytes >= SLOT ? nextSlotEnd(0, bytes) : Infinity;

  return new ReadableStream({
    // Pull rather than push, so a slow client applies backpressure instead of
    // making us buffer the whole response in memory.
    pull(controller) {
      if (sent >= bytes) {
        controller.close();
        return undefined;
      }

      const slotStart = slotEnd - SLOT;
      if (sent === slotStart) {
        // Only a receipt has to wait (for its HMAC); filler never does.
        return sign(slotEnd).then((receipt) => {
          controller.enqueue(slotBytes(receipt));
          sent = slotEnd;
          slotEnd = slotEnd >= bytes ? Infinity : nextSlotEnd(slotEnd, bytes);
        });
      }

      const block = src[i++ % POOL];
      const left = Math.min(bytes, slotStart) - sent;
      // Blocks are enqueued by reference, never copied, which is what keeps
      // this inside the CPU budget. A short run is a view onto one.
      controller.enqueue(left >= BLOCK ? block : block.subarray(0, left));
      sent += Math.min(BLOCK, left);
      return undefined;
    },
  });
}

function clamp(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

function headers(extra) {
  return { ...CORS, ...NO_STORE, ...extra };
}

/** The test id to sign receipts for, or null when this request gets none. */
function testOf(url, env) {
  const test = url.searchParams.get('test');
  return env.RECEIPT_KEY && test && TEST_RE.test(test) ? test : null;
}

export default {
  async fetch(request, env = {}) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: headers({}) });
    }

    if (path === '/ping') {
      return new Response(null, {
        status: 204,
        headers: headers({ 'x-goblin-colo': request.cf?.colo ?? 'unknown' }),
      });
    }

    if (path === '/down') {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return new Response('Use GET.\n', { status: 405, headers: headers({ allow: 'GET, HEAD' }) });
      }
      const bytes = clamp(url.searchParams.get('bytes'), 0, MAX_CHUNK, 1048576);
      const test = testOf(url, env);
      const sign = test ? receiptsFor(env.RECEIPT_KEY, request, test, 'd') : null;
      return new Response(request.method === 'HEAD' ? null : filler(bytes, sign), {
        headers: headers({
          'content-type': 'application/octet-stream',
          'content-length': String(bytes),
        }),
      });
    }

    if (path === '/up') {
      if (request.method !== 'POST') {
        return new Response('Use POST.\n', { status: 405, headers: headers({ allow: 'POST' }) });
      }

      const test = testOf(url, env);
      const sign = test ? receiptsFor(env.RECEIPT_KEY, request, test, 'u') : null;

      let received = 0;
      if (request.body) {
        const reader = request.body.getReader();
        // Count and drop, never buffer, so the size of the upload costs no
        // memory. The body is always drained to the end even once it is over
        // the limit: abandoning a request body mid-flight leaves the connection
        // in a broken state and the *next* request on it fails. The client has
        // already put these bytes on the wire either way.
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          received += value.byteLength;
        }
      }

      if (received > MAX_UPLOAD) {
        return new Response(JSON.stringify({ error: 'too large', max: MAX_UPLOAD, received }), {
          status: 413,
          headers: headers({ 'content-type': 'application/json; charset=utf-8' }),
        });
      }

      const body = { received, colo: request.cf?.colo ?? null };
      if (sign) body.receipt = await sign(received);
      return new Response(JSON.stringify(body), {
        headers: headers({ 'content-type': 'application/json; charset=utf-8' }),
      });
    }

    if (path === '/') {
      return new Response(USAGE, {
        headers: headers({ 'content-type': 'text/plain; charset=utf-8' }),
      });
    }

    return new Response('No such goblin. Try /\n', {
      status: 404,
      headers: headers({ 'content-type': 'text/plain; charset=utf-8' }),
    });
  },
};
