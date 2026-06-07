// test/age-identity.test.js
//
// AI-14 / E1: passphrase → age identity derivation + device storage.
// Verifies a valid age identity is derived and persisted, the passphrase is
// never stored, and an existing identity is reused rather than overwritten.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  deriveIdentity,
  getOrCreateIdentity,
  getStoredIdentity,
  resetIdentity,
  bech32Decode,
} from '../hub/static/age-identity.js';

// Minimal in-memory localStorage stand-in (the Web Storage API surface we use).
function makeStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    _values: () => [...map.values()],
    _keys: () => [...map.keys()],
  };
}

const PASS = 'correct horse battery staple';
const PKCS8_PREFIX = new Uint8Array([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04, 0x20]);

// Independently recompute the X25519 public key from a secret scalar.
async function publicFromScalar(scalar) {
  const der = new Uint8Array(PKCS8_PREFIX.length + 32);
  der.set(PKCS8_PREFIX, 0);
  der.set(scalar, PKCS8_PREFIX.length);
  const priv = await crypto.subtle.importKey('pkcs8', der, 'X25519', true, ['deriveBits']);
  const jwk = await crypto.subtle.exportKey('jwk', priv);
  const b = jwk.x.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(jwk.x.length / 4) * 4, '=');
  return new Uint8Array([...atob(b)].map((c) => c.charCodeAt(0)));
}

test('derives a valid, deterministic age identity with matching recipient', async () => {
  const a = await deriveIdentity(PASS);
  assert.match(a.identity, /^AGE-SECRET-KEY-1[0-9A-Z]+$/);
  assert.match(a.recipient, /^age1[0-9a-z]+$/);

  // Both halves decode to 32-byte keys.
  const secret = bech32Decode(a.identity).bytes;
  const pub = bech32Decode(a.recipient);
  assert.equal(secret.length, 32);
  assert.equal(pub.hrp, 'age');
  assert.equal(pub.bytes.length, 32);

  // The recipient is genuinely the X25519 public key of the secret scalar.
  const expectedPub = await publicFromScalar(secret);
  assert.deepEqual([...pub.bytes], [...expectedPub]);

  // Same passphrase → same identity (recoverable without the passphrase stored).
  const b = await deriveIdentity(PASS);
  assert.equal(b.identity, a.identity);
  assert.equal(b.recipient, a.recipient);

  // Different passphrase → different identity.
  const c = await deriveIdentity('a different secret');
  assert.notEqual(c.identity, a.identity);
});

test('first setup stores the private identity and recipient, never the passphrase', async () => {
  const storage = makeStorage();
  const rec = await getOrCreateIdentity(PASS, storage);

  assert.match(rec.identity, /^AGE-SECRET-KEY-1/);
  assert.match(rec.recipient, /^age1/);
  assert.deepEqual(getStoredIdentity(storage), rec);

  // The passphrase must not appear anywhere in persisted keys or values.
  const blob = [...storage._keys(), ...storage._values()].join('\n');
  assert.ok(!blob.includes(PASS), 'passphrase leaked into storage');
  assert.ok(!blob.toLowerCase().includes('passphrase'), 'passphrase key leaked into storage');
});

test('an existing identity is reused, not overwritten by a new passphrase', async () => {
  const storage = makeStorage();
  const first = await getOrCreateIdentity(PASS, storage);

  // Re-running setup with a different passphrase must return the original.
  const second = await getOrCreateIdentity('totally different passphrase', storage);
  assert.equal(second.identity, first.identity);
  assert.equal(second.recipient, first.recipient);
  assert.deepEqual(getStoredIdentity(storage), first);

  // Only an explicit reset lets a new passphrase take over.
  resetIdentity(storage);
  assert.equal(getStoredIdentity(storage), null);
  const third = await getOrCreateIdentity('totally different passphrase', storage);
  assert.notEqual(third.identity, first.identity);
});
