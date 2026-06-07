// test/authenticator.js
//
// Software WebAuthn authenticator for tests: builds navigator.credentials.create()
// and .get() responses with a real ES256 (P-256) key. Not a test file itself.
// Exports: createAuthenticator(rpId), sha256(buf).

import { generateKeyPairSync, createHash, sign, randomBytes } from 'node:crypto';

export function sha256(buf) { return createHash('sha256').update(buf).digest(); }
function b64url(buf) { return Buffer.from(buf).toString('base64url'); }

// ── Minimal CBOR encoder (authenticator side only) ──────
function head(major, len) {
  if (len < 24) return Buffer.from([(major << 5) | len]);
  if (len < 256) return Buffer.from([(major << 5) | 24, len]);
  const b = Buffer.alloc(3); b[0] = (major << 5) | 25; b.writeUInt16BE(len, 1); return b;
}
const cUint = (n) => head(0, n);
const cNint = (n) => head(1, -1 - n);          // n is the negative value
const cBytes = (buf) => Buffer.concat([head(2, buf.length), buf]);
const cText = (s) => { const b = Buffer.from(s, 'utf8'); return Buffer.concat([head(3, b.length), b]); };
const cMap = (pairs) => Buffer.concat([head(5, pairs.length), ...pairs.flatMap(([k, v]) => [k, v])]);

function coseKey(jwk) {
  const x = Buffer.from(jwk.x, 'base64url'), y = Buffer.from(jwk.y, 'base64url');
  return cMap([
    [cUint(1), cUint(2)],     // kty: EC2
    [cUint(3), cNint(-7)],    // alg: ES256
    [cNint(-1), cUint(1)],    // crv: P-256
    [cNint(-2), cBytes(x)],   // x
    [cNint(-3), cBytes(y)],   // y
  ]);
}

/**
 * Create a fake authenticator bound to an RP ID.
 * @param {string} [rpId]
 */
export function createAuthenticator(rpId = 'localhost') {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const credentialId = randomBytes(16);
  const rpIdHash = sha256(Buffer.from(rpId));
  let counter = 0;

  function authData(flags, count, withCred) {
    const fixed = Buffer.alloc(37);
    rpIdHash.copy(fixed, 0);
    fixed[32] = flags;
    fixed.writeUInt32BE(count, 33);
    if (!withCred) return fixed;
    const aaguid = Buffer.alloc(16);
    const idLen = Buffer.alloc(2); idLen.writeUInt16BE(credentialId.length, 0);
    return Buffer.concat([fixed, aaguid, idLen, credentialId, coseKey(jwk)]);
  }

  return {
    credentialId: b64url(credentialId),
    register(challenge, origin) {
      const ad = authData(0x41, 0, true); // UP + AT
      const att = cMap([
        [cText('fmt'), cText('none')],
        [cText('attStmt'), cMap([])],
        [cText('authData'), cBytes(ad)],
      ]);
      const cd = Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge, origin, crossOrigin: false }), 'utf8');
      return { attestationObject: b64url(att), clientDataJSON: b64url(cd) };
    },
    authenticate(challenge, origin, opts = {}) {
      const flags = opts.flags ?? 0x01;        // UP
      const count = opts.count ?? ++counter;
      const ad = authData(flags, count, false);
      const cd = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge, origin, crossOrigin: false }), 'utf8');
      const signature = sign('sha256', Buffer.concat([ad, sha256(cd)]), privateKey);
      return {
        credentialId: b64url(credentialId),
        authenticatorData: b64url(ad),
        clientDataJSON: b64url(cd),
        signature: b64url(signature),
      };
    },
  };
}
