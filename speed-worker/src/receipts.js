/**
 * Signed receipts for the Goblin Grand Prix, the speed test leaderboard.
 *
 * A speed test is measured in the browser, so the result it posts is only a
 * claim. When a test passes `?test=<id>`, this Worker signs what it actually
 * did for that test: how many bytes it sent or received, and when.
 * scores.ipgoblin.com checks a posted result against these receipts and turns
 * away speeds the server never saw.
 *
 * A receipt is one line of ASCII, signed with RECEIPT_KEY, a secret shared
 * with the ipgoblin-scores Worker:
 *
 *   v1.<kind>.<test>.<req>.<bytes>.<t0>.<dt>.<rtt>.<colo>.<sig>
 *
 *   kind   d for a download, u for an upload
 *   test   the id the browser picked for this test
 *   req    random per request, so one response's receipts can be grouped
 *   bytes  bytes sent so far (download) or received (upload)
 *   t0     when the request reached the Worker, epoch milliseconds
 *   dt     milliseconds from t0 until `bytes` was reached
 *   rtt    Cloudflare's smoothed round trip to the client in ms, 0 if unknown
 *   colo   the Cloudflare edge that served the request
 *   sig    HMAC-SHA256 of everything before it: first 16 bytes, base64url
 *
 * Downloads carry their receipts inside the body, in fixed slots: the last
 * SLOT bytes of every segment, and the last SLOT bytes of the response. Each
 * slot covers everything sent up to its end, so a download the browser cuts
 * off part-way still leaves a receipt for what got through. The layout is
 * mirrored in site/speedtest.js, which has to find the slots.
 *
 * A segment is SEG bytes, or a multiple of it in a big response, so that no
 * response carries more than MAX_SLOTS receipts. Each one costs CPU: in
 * production, a 26 MiB response with a receipt every SEG took about twice the
 * CPU of plain filler.
 */

export const SEG = 262144;
export const SLOT = 160;
export const MAX_SLOTS = 16;

export const TEST_RE = /^[A-Za-z0-9_-]{16,32}$/;

const enc = new TextEncoder();
const PAD = 0x20;

let cachedSecret = null;
let cachedKey = null;

async function hmacKey(secret) {
  if (secret !== cachedSecret) {
    cachedKey = await crypto.subtle.importKey(
      'raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
    );
    cachedSecret = secret;
  }
  return cachedKey;
}

export function b64url(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** The segment length in a body of `total` bytes: SEG, or the least multiple of it that keeps to MAX_SLOTS. */
export function segFor(total) {
  return SEG * Math.max(1, Math.ceil(total / (SEG * MAX_SLOTS)));
}

/**
 * Where the slot after `end` ends, in a body of `total` bytes. The final slot
 * always ends at `total`; an intermediate one is skipped when it would leave
 * no room for the final slot after it.
 */
export function nextSlotEnd(end, total) {
  const seg = segFor(total);
  return end + seg + SLOT <= total ? end + seg : total;
}

/** The edge's round trip to the client: TCP for HTTP/1 and 2, QUIC for HTTP/3. */
export function clientRtt(request) {
  const cf = request.cf || {};
  const rtt = cf.clientTcpRtt ?? cf.clientQuicRtt;
  return Number.isFinite(rtt) && rtt > 0 ? Math.min(Math.round(rtt), 99999) : 0;
}

export function coloOf(request) {
  const colo = request.cf?.colo;
  return typeof colo === 'string' && /^[A-Z]{3,4}$/.test(colo) ? colo : '-';
}

export async function signReceipt(secret, { kind, test, req, bytes, t0, dt, rtt, colo }) {
  const body = `v1.${kind}.${test}.${req}.${bytes}.${t0}.${dt}.${rtt}.${colo}`;
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(secret), enc.encode(`speed-receipt|${body}`));
  return `${body}.${b64url(new Uint8Array(sig, 0, 16))}`;
}

/** A receipt padded with spaces to fill one slot. */
export function slotBytes(receipt) {
  const out = new Uint8Array(SLOT).fill(PAD);
  out.set(enc.encode(receipt).subarray(0, SLOT));
  return out;
}

/**
 * Signs receipts for one request. `t0` is taken now, so call this as soon as
 * the request arrives.
 */
export function receiptsFor(secret, request, test, kind) {
  const t0 = Date.now();
  const base = {
    kind,
    test,
    req: b64url(crypto.getRandomValues(new Uint8Array(9))),
    t0,
    rtt: clientRtt(request),
    colo: coloOf(request),
  };
  // Workers only move the clock forward on I/O, so Date.now() here is the time
  // of the last chunk read or written, which is exactly the moment we want.
  return (bytes) => signReceipt(secret, { ...base, bytes, dt: Date.now() - t0 });
}
