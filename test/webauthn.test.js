// test/webauthn.test.js
//
// Happy-path passkey flow: registration + assertion round trip and the client
// state transitions the server backs (success vs verification-failure).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createChallenge, verifyRegistration, verifyAuthentication,
} from '../hub/src/lib/webauthn.js';
import { createAuthenticator } from './authenticator.js';

const ORIGIN = 'https://nest.example';
const RP_ID = 'nest.example';

function register(auth) {
  const challenge = createChallenge('user-1', 'create');
  const resp = auth.register(challenge, ORIGIN);
  return verifyRegistration(resp, { expectedChallenge: challenge, expectedOrigin: ORIGIN, expectedRpId: RP_ID });
}

test('registration yields a public credential and no secret key material', () => {
  const auth = createAuthenticator(RP_ID);
  const cred = register(auth);
  assert.equal(cred.credentialId, auth.credentialId);
  assert.equal(cred.counter, 0);
  assert.equal(cred.publicKey.kty, 'EC');
  assert.equal(cred.publicKey.crv, 'P-256');
  // Only public coordinates are present — never a private scalar (`d`).
  assert.ok(cred.publicKey.x && cred.publicKey.y);
  assert.equal(cred.publicKey.d, undefined);
});

test('create -> get round trip authenticates the user', () => {
  const auth = createAuthenticator(RP_ID);
  const cred = register(auth);

  const challenge = createChallenge(null, 'get');
  const resp = auth.authenticate(challenge, ORIGIN); // counter -> 1
  const result = verifyAuthentication(resp, cred,
    { expectedChallenge: challenge, expectedOrigin: ORIGIN, expectedRpId: RP_ID });
  assert.equal(result.counter, 1);
});

test('counter advances across successive unlocks', () => {
  const auth = createAuthenticator(RP_ID);
  const cred = register(auth);

  for (let expected = 1; expected <= 3; expected++) {
    const challenge = createChallenge(null, 'get');
    const resp = auth.authenticate(challenge, ORIGIN);
    const { counter } = verifyAuthentication(resp, cred,
      { expectedChallenge: challenge, expectedOrigin: ORIGIN, expectedRpId: RP_ID });
    assert.equal(counter, expected);
    cred.counter = counter;
  }
});

test('verification-failure state: wrong origin is rejected at registration', () => {
  const auth = createAuthenticator(RP_ID);
  const challenge = createChallenge('user-1', 'create');
  const resp = auth.register(challenge, 'https://phishing.example');
  assert.throws(
    () => verifyRegistration(resp, { expectedChallenge: challenge, expectedOrigin: ORIGIN, expectedRpId: RP_ID }),
    /Origin mismatch/,
  );
});

test('verification-failure state: challenge that was never issued is rejected', () => {
  const auth = createAuthenticator(RP_ID);
  const resp = auth.register('issued-challenge', ORIGIN);
  assert.throws(
    () => verifyRegistration(resp, { expectedChallenge: 'other-challenge', expectedOrigin: ORIGIN, expectedRpId: RP_ID }),
    /Challenge mismatch/,
  );
});
