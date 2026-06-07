// hub/src/lib/webauthn.js
//
// WebAuthn passkey core: single-use expiring challenge store + registration/assertion
// verification. Stores only public credential data. Exports: createChallenge,
// consumeChallenge, verifyRegistration, verifyAuthentication, CHALLENGE_TTL_MS.
// Depends: node:crypto, ./cbor.js.

import { randomBytes, createHash, createPublicKey, verify as ecVerify } from 'node:crypto';
import { decodeCbor } from './cbor.js';

export const CHALLENGE_TTL_MS = 5 * 60 * 1000; // challenges expire fast

const challenges = new Map(); // challenge(b64url) -> { userId, type, expires }

function b64url(buf) { return Buffer.from(buf).toString('base64url'); }
function sha256(buf) { return createHash('sha256').update(buf).digest(); }

/**
 * Mint a fresh, short-lived challenge bound to a user + ceremony type.
 * @param {string|null} userId - owning user, or null for discoverable login
 * @param {'create'|'get'} type - ceremony type
 * @param {number} [ttlMs] - lifetime in ms
 * @returns {string} base64url challenge
 */
export function createChallenge(userId, type, ttlMs = CHALLENGE_TTL_MS) {
  const challenge = b64url(randomBytes(32));
  challenges.set(challenge, { userId, type, expires: Date.now() + ttlMs });
  return challenge;
}

/**
 * Redeem a challenge exactly once. Deletes on read (single-use); rejects unknown,
 * expired, reused, or wrong-type challenges by returning null.
 * @param {string} challenge - base64url challenge
 * @param {'create'|'get'} type - expected ceremony type
 * @param {number} [now] - clock override for testing
 * @returns {{ userId: string|null, type: string, expires: number }|null}
 */
export function consumeChallenge(challenge, type, now = Date.now()) {
  const entry = challenges.get(challenge);
  if (!entry) return null;
  challenges.delete(challenge); // single-use regardless of validity
  if (entry.type !== type) return null;
  if (entry.expires < now) return null;
  return entry;
}

function parseClientData(clientDataJSON, expectedType, expectedChallenge, expectedOrigin) {
  const data = JSON.parse(Buffer.from(clientDataJSON, 'base64url').toString('utf8'));
  if (data.type !== expectedType) throw new Error('Unexpected clientData type');
  if (data.challenge !== expectedChallenge) throw new Error('Challenge mismatch');
  if (data.origin !== expectedOrigin) throw new Error('Origin mismatch');
}

function parseAuthData(authData) {
  const rpIdHash = authData.subarray(0, 32);
  const flags = authData[32];
  const signCount = authData.readUInt32BE(33);
  const out = { rpIdHash, signCount, up: !!(flags & 0x01), at: !!(flags & 0x40) };
  if (out.at) {
    const credIdLen = authData.readUInt16BE(53);
    out.credentialId = authData.subarray(55, 55 + credIdLen);
    out.coseKey = decodeCbor(authData, 55 + credIdLen).value;
  }
  return out;
}

function coseToJwk(cose) {
  if (cose.get(1) !== 2) throw new Error('Unsupported key type (expected EC2)');
  if (cose.get(3) !== -7) throw new Error('Unsupported algorithm (expected ES256)');
  if (cose.get(-1) !== 1) throw new Error('Unsupported curve (expected P-256)');
  return { kty: 'EC', crv: 'P-256', x: b64url(cose.get(-2)), y: b64url(cose.get(-3)) };
}

/**
 * Verify a navigator.credentials.create() response. Validates clientData, RP ID
 * hash, and user-presence, then extracts the public credential to persist.
 * @param {{ attestationObject: string, clientDataJSON: string }} resp - base64url fields
 * @param {{ expectedChallenge: string, expectedOrigin: string, expectedRpId: string }} ctx
 * @returns {{ credentialId: string, publicKey: Object, counter: number }} public credential
 */
export function verifyRegistration(resp, { expectedChallenge, expectedOrigin, expectedRpId }) {
  parseClientData(resp.clientDataJSON, 'webauthn.create', expectedChallenge, expectedOrigin);
  const att = decodeCbor(Buffer.from(resp.attestationObject, 'base64url')).value;
  const parsed = parseAuthData(att.get('authData'));
  if (!parsed.up) throw new Error('User not present');
  if (!parsed.at) throw new Error('No attested credential data');
  if (!parsed.rpIdHash.equals(sha256(Buffer.from(expectedRpId)))) throw new Error('RP ID hash mismatch');
  return {
    credentialId: b64url(parsed.credentialId),
    publicKey: coseToJwk(parsed.coseKey),
    counter: parsed.signCount,
  };
}

/**
 * Verify a navigator.credentials.get() response against a stored credential.
 * Checks credential ID, clientData, RP ID hash, signature, and the monotonic
 * authenticator counter (clone detection).
 * @param {{ credentialId: string, authenticatorData: string, clientDataJSON: string, signature: string }} resp
 * @param {{ credentialId: string, publicKey: Object, counter: number }} credential - stored public credential
 * @param {{ expectedChallenge: string, expectedOrigin: string, expectedRpId: string }} ctx
 * @returns {{ counter: number }} the new authenticator counter to persist
 */
export function verifyAuthentication(resp, credential, { expectedChallenge, expectedOrigin, expectedRpId }) {
  if (resp.credentialId !== credential.credentialId) throw new Error('Unknown credential');
  parseClientData(resp.clientDataJSON, 'webauthn.get', expectedChallenge, expectedOrigin);
  const authData = Buffer.from(resp.authenticatorData, 'base64url');
  const parsed = parseAuthData(authData);
  if (!parsed.up) throw new Error('User not present');
  if (!parsed.rpIdHash.equals(sha256(Buffer.from(expectedRpId)))) throw new Error('RP ID hash mismatch');

  const key = createPublicKey({ key: credential.publicKey, format: 'jwk' });
  const signed = Buffer.concat([authData, sha256(Buffer.from(resp.clientDataJSON, 'base64url'))]);
  if (!ecVerify('sha256', signed, key, Buffer.from(resp.signature, 'base64url'))) {
    throw new Error('Signature verification failed');
  }

  const next = parsed.signCount;
  if (!(next === 0 && credential.counter === 0) && next <= credential.counter) {
    throw new Error('Counter did not increase (possible cloned authenticator)');
  }
  return { counter: next };
}
