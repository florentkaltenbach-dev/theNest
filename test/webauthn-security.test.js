// test/webauthn-security.test.js
//
// Adversarial passkey checks: expired/reused/wrong-type challenges, and assertion
// rejection on origin, RP ID, credential ID, signature, and counter regression.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createChallenge, consumeChallenge, verifyRegistration, verifyAuthentication,
} from '../hub/src/lib/webauthn.js';
import { createAuthenticator } from './authenticator.js';

const ORIGIN = 'https://nest.example';
const RP_ID = 'nest.example';

function enroll(auth, rpId = RP_ID) {
  const challenge = createChallenge('user-1', 'create');
  const resp = auth.register(challenge, ORIGIN);
  return verifyRegistration(resp, { expectedChallenge: challenge, expectedOrigin: ORIGIN, expectedRpId: rpId });
}

// ── Challenge protections ───────────────────────────────

test('expired challenge is rejected', () => {
  const challenge = createChallenge('user-1', 'get', -1); // already expired
  assert.equal(consumeChallenge(challenge, 'get'), null);
});

test('reused challenge is rejected (single-use)', () => {
  const challenge = createChallenge('user-1', 'get');
  assert.notEqual(consumeChallenge(challenge, 'get'), null);
  assert.equal(consumeChallenge(challenge, 'get'), null); // second use fails
});

test('challenge minted for one ceremony cannot be used for another', () => {
  const challenge = createChallenge('user-1', 'create');
  assert.equal(consumeChallenge(challenge, 'get'), null);
});

test('unknown challenge is rejected', () => {
  assert.equal(consumeChallenge('never-issued', 'get'), null);
});

// ── Assertion verification ──────────────────────────────

test('registration with mismatched RP ID is rejected', () => {
  const auth = createAuthenticator(RP_ID);
  assert.throws(() => enroll(auth, 'attacker.example'), /RP ID hash mismatch/);
});

test('assertion against an unknown credential ID is rejected', () => {
  const auth = createAuthenticator(RP_ID);
  const cred = enroll(auth);
  const challenge = createChallenge(null, 'get');
  const resp = auth.authenticate(challenge, ORIGIN);
  resp.credentialId = 'some-other-credential';
  assert.throws(
    () => verifyAuthentication(resp, cred, { expectedChallenge: challenge, expectedOrigin: ORIGIN, expectedRpId: RP_ID }),
    /Unknown credential/,
  );
});

test('assertion with the wrong origin is rejected', () => {
  const auth = createAuthenticator(RP_ID);
  const cred = enroll(auth);
  const challenge = createChallenge(null, 'get');
  const resp = auth.authenticate(challenge, 'https://phishing.example');
  assert.throws(
    () => verifyAuthentication(resp, cred, { expectedChallenge: challenge, expectedOrigin: ORIGIN, expectedRpId: RP_ID }),
    /Origin mismatch/,
  );
});

test('assertion whose RP ID hash does not match is rejected', () => {
  const auth = createAuthenticator(RP_ID);
  const cred = enroll(auth);
  const challenge = createChallenge(null, 'get');
  const resp = auth.authenticate(challenge, ORIGIN); // signed over RP_ID's hash
  assert.throws(
    () => verifyAuthentication(resp, cred, { expectedChallenge: challenge, expectedOrigin: ORIGIN, expectedRpId: 'attacker.example' }),
    /RP ID hash mismatch/,
  );
});

test('tampered authenticator data breaks the signature', () => {
  const auth = createAuthenticator(RP_ID);
  const cred = enroll(auth);
  const challenge = createChallenge(null, 'get');
  const resp = auth.authenticate(challenge, ORIGIN);
  // Flip a counter byte: RP ID hash stays valid, but the signature no longer matches.
  const ad = Buffer.from(resp.authenticatorData, 'base64url');
  ad[36] ^= 0xff;
  resp.authenticatorData = ad.toString('base64url');
  assert.throws(
    () => verifyAuthentication(resp, cred, { expectedChallenge: challenge, expectedOrigin: ORIGIN, expectedRpId: RP_ID }),
    /Signature verification failed/,
  );
});

test('non-increasing counter is rejected (cloned authenticator)', () => {
  const auth = createAuthenticator(RP_ID);
  const cred = enroll(auth);
  cred.counter = 5; // pretend we have seen counter 5 before
  const challenge = createChallenge(null, 'get');
  const resp = auth.authenticate(challenge, ORIGIN, { count: 4 }); // regression
  assert.throws(
    () => verifyAuthentication(resp, cred, { expectedChallenge: challenge, expectedOrigin: ORIGIN, expectedRpId: RP_ID }),
    /Counter did not increase/,
  );
});
