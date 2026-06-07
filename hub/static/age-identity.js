// hub/static/age-identity.js
//
// Derive an age identity from a passphrase and persist it in device storage.
// Isomorphic ES module (browser + node:test). Uses Web Crypto (PBKDF2 + X25519)
// and a pure-JS bech32 codec. The passphrase is never stored, returned, or logged.
// Exports: deriveIdentity, getOrCreateIdentity, getStoredIdentity, resetIdentity, bech32Decode
// Depends: globalThis.crypto.subtle, globalThis.localStorage (browser) — storage is injectable for tests

// ── bech32 (BIP173) ────────────────────────────────────
const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];

function polymod(values) {
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= GEN[i];
  }
  return chk;
}

function hrpExpand(hrp) {
  const out = [];
  for (let i = 0; i < hrp.length; i++) out.push(hrp.charCodeAt(i) >>> 5);
  out.push(0);
  for (let i = 0; i < hrp.length; i++) out.push(hrp.charCodeAt(i) & 31);
  return out;
}

function createChecksum(hrp, data) {
  const values = hrpExpand(hrp).concat(data, [0, 0, 0, 0, 0, 0]);
  const mod = polymod(values) ^ 1;
  const out = [];
  for (let i = 0; i < 6; i++) out.push((mod >>> (5 * (5 - i))) & 31);
  return out;
}

function convertBits(data, from, to, pad) {
  let acc = 0, bits = 0;
  const out = [];
  const maxv = (1 << to) - 1;
  for (const b of data) {
    acc = (acc << from) | b;
    bits += from;
    while (bits >= to) { bits -= to; out.push((acc >>> bits) & maxv); }
  }
  if (pad && bits > 0) out.push((acc << (to - bits)) & maxv);
  else if (!pad && (bits >= from || ((acc << (to - bits)) & maxv))) throw new Error('bech32: invalid padding');
  return out;
}

function bech32Encode(hrp, bytes) {
  const data = convertBits(bytes, 8, 5, true);
  const combined = data.concat(createChecksum(hrp, data));
  let s = hrp + '1';
  for (const d of combined) s += CHARSET[d];
  return s;
}

/**
 * Decode a bech32 string back to its human-readable part and raw bytes.
 * @param {string} str - a bech32-encoded string (case-insensitive)
 * @returns {{ hrp: string, bytes: Uint8Array }}
 */
export function bech32Decode(str) {
  if (str !== str.toLowerCase() && str !== str.toUpperCase()) throw new Error('bech32: mixed case');
  str = str.toLowerCase();
  const pos = str.lastIndexOf('1');
  if (pos < 1 || pos + 7 > str.length) throw new Error('bech32: bad separator');
  const hrp = str.slice(0, pos);
  const data = [];
  for (const c of str.slice(pos + 1)) {
    const v = CHARSET.indexOf(c);
    if (v === -1) throw new Error('bech32: bad char');
    data.push(v);
  }
  if (polymod(hrpExpand(hrp).concat(data)) !== 1) throw new Error('bech32: bad checksum');
  return { hrp, bytes: new Uint8Array(convertBits(data.slice(0, -6), 5, 8, false)) };
}

// ── X25519 key derivation ──────────────────────────────
// PKCS#8 DER prefix for a 32-byte X25519 private scalar (RFC 8410).
const PKCS8_PREFIX = new Uint8Array([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04, 0x20]);
const SALT = new TextEncoder().encode('nest-age-identity-v1');
const ITERATIONS = 210000;
const STORE_KEY = 'nest.age.identity';

function b64uToBytes(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function deriveScalar(passphrase) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: SALT, iterations: ITERATIONS, hash: 'SHA-256' }, base, 256);
  return new Uint8Array(bits);
}

async function publicKey(scalar) {
  const der = new Uint8Array(PKCS8_PREFIX.length + 32);
  der.set(PKCS8_PREFIX, 0);
  der.set(scalar, PKCS8_PREFIX.length);
  const priv = await crypto.subtle.importKey('pkcs8', der, 'X25519', true, ['deriveBits']);
  const jwk = await crypto.subtle.exportKey('jwk', priv);
  return b64uToBytes(jwk.x);
}

/**
 * Deterministically derive an age identity from a passphrase.
 * @param {string} passphrase - the user's setup passphrase (never persisted)
 * @returns {Promise<{ identity: string, recipient: string }>} age secret key + recipient
 */
export async function deriveIdentity(passphrase) {
  if (!passphrase || typeof passphrase !== 'string') throw new Error('passphrase required');
  const scalar = await deriveScalar(passphrase);
  const pub = await publicKey(scalar);
  return {
    identity: bech32Encode('age-secret-key-', scalar).toUpperCase(),
    recipient: bech32Encode('age', pub),
  };
}

// ── Device storage (localStorage for web v1) ───────────

/**
 * Read the persisted age identity record, if any.
 * @param {Storage} [storage] - storage backend (defaults to localStorage)
 * @returns {{ identity: string, recipient: string }|null}
 */
export function getStoredIdentity(storage = globalThis.localStorage) {
  if (!storage) return null;
  const raw = storage.getItem(STORE_KEY);
  if (!raw) return null;
  try {
    const rec = JSON.parse(raw);
    return rec && rec.identity ? rec : null;
  } catch { return null; }
}

/**
 * Return the existing stored identity, or derive one from the passphrase and
 * persist it. An existing identity is reused as-is — it is never overwritten by
 * a freshly entered passphrase (use resetIdentity for an explicit reset).
 * @param {string} passphrase - the user's setup passphrase (never persisted)
 * @param {Storage} [storage] - storage backend (defaults to localStorage)
 * @returns {Promise<{ identity: string, recipient: string }>}
 */
export async function getOrCreateIdentity(passphrase, storage = globalThis.localStorage) {
  const existing = getStoredIdentity(storage);
  if (existing) return existing;
  const { identity, recipient } = await deriveIdentity(passphrase);
  const record = { identity, recipient };
  if (storage) storage.setItem(STORE_KEY, JSON.stringify(record));
  return record;
}

/**
 * Explicitly remove the stored identity so a new passphrase can derive a fresh one.
 * @param {Storage} [storage] - storage backend (defaults to localStorage)
 */
export function resetIdentity(storage = globalThis.localStorage) {
  if (storage) storage.removeItem(STORE_KEY);
}
