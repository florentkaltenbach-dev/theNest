// hub/src/webpush.js
//
// Web Push payload encryption (RFC 8291, aes128gcm) + VAPID request signing
// (RFC 8292, ES256), built on node:crypto only — no web-push dependency.
// Exports: generateVapidKeys, buildVapidHeaders, encryptPayload, sendWebPush.
// Depends: node:crypto, global fetch.

import {
  createECDH, hkdfSync, createCipheriv, randomBytes,
  generateKeyPairSync, createPrivateKey, sign as cryptoSign,
} from 'node:crypto';

const b64url = (buf) => Buffer.from(buf).toString('base64url');
const fromB64url = (str) => Buffer.from(str, 'base64url');

/**
 * Generate a fresh VAPID keypair as base64url strings (public = 65-byte point).
 * @returns {{ publicKey: string, privateKey: string }}
 */
export function generateVapidKeys() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pub = publicKey.export({ format: 'jwk' });
  const prv = privateKey.export({ format: 'jwk' });
  const raw = Buffer.concat([Buffer.from([4]), fromB64url(pub.x), fromB64url(pub.y)]);
  return { publicKey: raw.toString('base64url'), privateKey: prv.d };
}

/**
 * Reconstruct a P-256 private KeyObject from base64url VAPID public+private keys.
 * @param {string} publicKey base64url uncompressed point (65 bytes)
 * @param {string} privateKey base64url scalar (32 bytes)
 * @returns {import('node:crypto').KeyObject}
 */
function importKey(publicKey, privateKey) {
  const pub = fromB64url(publicKey);
  const jwk = {
    kty: 'EC', crv: 'P-256',
    x: b64url(pub.subarray(1, 33)),
    y: b64url(pub.subarray(33, 65)),
    d: b64url(fromB64url(privateKey)),
  };
  return createPrivateKey({ key: jwk, format: 'jwk' });
}

/**
 * Build the VAPID Authorization header for a push endpoint audience.
 * @param {string} audience scheme://host of the push endpoint
 * @param {{ publicKey: string, privateKey: string, subject: string }} vapid
 * @returns {{ Authorization: string }}
 */
export function buildVapidHeaders(audience, vapid) {
  const header = b64url(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const payload = b64url(JSON.stringify({
    aud: audience,
    exp: Math.floor(Date.now() / 1000) + 12 * 3600,
    sub: vapid.subject,
  }));
  const data = `${header}.${payload}`;
  const key = importKey(vapid.publicKey, vapid.privateKey);
  const sig = cryptoSign('sha256', Buffer.from(data), { key, dsaEncoding: 'ieee-p1363' });
  const jwt = `${data}.${sig.toString('base64url')}`;
  return { Authorization: `vapid t=${jwt}, k=${vapid.publicKey}` };
}

/**
 * Encrypt a payload for one subscription as an aes128gcm content-coding body.
 * @param {string} payload UTF-8 plaintext
 * @param {string} p256dh base64url client public key (65 bytes)
 * @param {string} auth base64url client auth secret (16 bytes)
 * @returns {Buffer} the encrypted message body (header || ciphertext)
 */
export function encryptPayload(payload, p256dh, auth) {
  const clientPub = fromB64url(p256dh);
  const authSecret = fromB64url(auth);

  const ecdh = createECDH('prime256v1');
  const serverPub = ecdh.generateKeys();
  const shared = ecdh.computeSecret(clientPub);
  const salt = randomBytes(16);

  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), clientPub, serverPub]);
  const ikm = Buffer.from(hkdfSync('sha256', shared, authSecret, keyInfo, 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));

  const record = Buffer.concat([Buffer.from(payload, 'utf8'), Buffer.from([0x02])]);
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const ciphertext = Buffer.concat([cipher.update(record), cipher.final(), cipher.getAuthTag()]);

  const header = Buffer.alloc(21 + serverPub.length);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16);          // record size
  header.writeUInt8(serverPub.length, 20); // key id length
  serverPub.copy(header, 21);
  return Buffer.concat([header, ciphertext]);
}

/**
 * Encrypt + POST a notification to one subscription. Returns the HTTP status.
 * @param {{ endpoint: string, keys: { p256dh: string, auth: string } }} subscription
 * @param {string} payload JSON string to deliver
 * @param {{ publicKey: string, privateKey: string, subject: string }} vapid
 * @param {{ fetchImpl?: Function, ttl?: number }} [opts]
 * @returns {Promise<number>} push provider HTTP status code
 */
export async function sendWebPush(subscription, payload, vapid, opts = {}) {
  const fetchImpl = opts.fetchImpl || fetch;
  const ttl = opts.ttl ?? 2419200;
  const audience = new URL(subscription.endpoint).origin;
  const body = encryptPayload(payload, subscription.keys.p256dh, subscription.keys.auth);
  const res = await fetchImpl(subscription.endpoint, {
    method: 'POST',
    headers: {
      ...buildVapidHeaders(audience, vapid),
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      'TTL': String(ttl),
    },
    body,
  });
  return res.status;
}
