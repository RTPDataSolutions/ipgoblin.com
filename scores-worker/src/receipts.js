/**
 * Receipts from the speed test server (ipgoblin-speed), as posted with a
 * Goblin Grand Prix result. The format is defined, and signed, in
 * speed-worker/src/receipts.js:
 *
 *   v2.<kind>.<test>.<req>.<bytes>.<t0>.<dt>.<rtt>.<colo>.<asn>.<cc>.<sig>
 *
 * Version 1 receipts, from before the network was stamped in, end at <colo>.
 * Both Workers hold the same RECEIPT_KEY.
 */

const RECEIPT_RE =
  /^v([12])\.([du])\.([A-Za-z0-9_-]{16,32})\.([A-Za-z0-9_-]{12})\.(\d{1,9})\.(\d{13})\.(\d{1,7})\.(\d{1,5})\.([A-Z]{3,4}|-)(?:\.(\d{1,10})\.([A-Z][A-Z0-9]|-))?\.([A-Za-z0-9_-]{22})$/;

const enc = new TextEncoder();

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

function b64url(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Compares without an early return, so timing says nothing about the signature. */
function same(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * The fields of a well-signed receipt, or null. `asn` and `country` are the
 * network the speed server saw, null when it did not say or the receipt
 * predates them.
 */
export async function openReceipt(secret, text) {
  if (typeof text !== 'string' || text.length > 200) return null;
  const m = RECEIPT_RE.exec(text);
  // A version 2 receipt has the network fields and a version 1 receipt has none.
  if (!m || (m[1] === '2') !== (m[10] !== undefined)) return null;

  const signed = text.slice(0, text.lastIndexOf('.'));
  const mac = await crypto.subtle.sign('HMAC', await hmacKey(secret), enc.encode(`speed-receipt|${signed}`));
  if (!same(b64url(new Uint8Array(mac, 0, 16)), m[12])) return null;

  const asn = m[10] === undefined ? 0 : Number(m[10]);
  return {
    kind: m[2],
    test: m[3],
    req: m[4],
    bytes: Number(m[5]),
    t0: Number(m[6]),
    dt: Number(m[7]),
    rtt: Number(m[8]),
    colo: m[9] === '-' ? null : m[9],
    asn: asn > 0 ? asn : null,
    country: m[11] === undefined || m[11] === '-' ? null : m[11],
  };
}
