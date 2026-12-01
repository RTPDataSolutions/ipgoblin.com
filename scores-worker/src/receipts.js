/**
 * Receipts from the speed test server (ipgoblin-speed), as posted with a
 * Goblin Grand Prix result. The format is defined, and signed, in
 * speed-worker/src/receipts.js:
 *
 *   v1.<kind>.<test>.<req>.<bytes>.<t0>.<dt>.<rtt>.<colo>.<sig>
 *
 * Both Workers hold the same RECEIPT_KEY.
 */

const RECEIPT_RE =
  /^v1\.([du])\.([A-Za-z0-9_-]{16,32})\.([A-Za-z0-9_-]{12})\.(\d{1,9})\.(\d{13})\.(\d{1,7})\.(\d{1,5})\.([A-Z]{3,4}|-)\.([A-Za-z0-9_-]{22})$/;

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

/** The fields of a well-signed receipt, or null. */
export async function openReceipt(secret, text) {
  if (typeof text !== 'string' || text.length > 200) return null;
  const m = RECEIPT_RE.exec(text);
  if (!m) return null;

  const signed = text.slice(0, text.lastIndexOf('.'));
  const mac = await crypto.subtle.sign('HMAC', await hmacKey(secret), enc.encode(`speed-receipt|${signed}`));
  if (!same(b64url(new Uint8Array(mac, 0, 16)), m[9])) return null;

  return {
    kind: m[1],
    test: m[2],
    req: m[3],
    bytes: Number(m[4]),
    t0: Number(m[5]),
    dt: Number(m[6]),
    rtt: Number(m[7]),
    colo: m[8] === '-' ? null : m[8],
  };
}
