// hub/src/routes/webauthn.js
//
// Passkey endpoints: register + authenticate options/verify. Additive to password
// login — only public credential data is persisted, never secret key material.
// Exports: webauthnRoutes(router, jwt). Depends: NEST_WEBAUTHN_FILE, NEST_RP_ID, NEST_ORIGIN.

import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { sendJson, sendError } from '../server.js';
import { loadUsers } from './auth.js';
import { createChallenge, consumeChallenge, verifyRegistration, verifyAuthentication } from '../lib/webauthn.js';

const CREDS_FILE = process.env.NEST_WEBAUTHN_FILE || '/opt/nest/webauthn.json';

async function loadCreds() {
  try {
    if (existsSync(CREDS_FILE)) return JSON.parse(await readFile(CREDS_FILE, 'utf-8'));
  } catch {}
  return [];
}

async function saveCreds(creds) {
  await writeFile(CREDS_FILE, JSON.stringify(creds, null, 2), 'utf-8');
}

// Relying-party identity, derived per request so it matches the browser's origin.
function rpInfo(req) {
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'localhost:3000';
  const hostname = host.split(':')[0];
  const rpId = process.env.NEST_RP_ID || hostname;
  const local = ['localhost', '127.0.0.1'].includes(hostname);
  const proto = req.headers['x-forwarded-proto'] || (local ? 'http' : 'https');
  const origin = process.env.NEST_ORIGIN || `${proto}://${host}`;
  return { rpId, origin };
}

function setTokenCookie(req, res, token) {
  const host = req.headers.host?.split(':')[0] || '';
  const secure = !['localhost', '127.0.0.1'].includes(host);
  const parts = [`nest_token=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=604800'];
  if (secure) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

/**
 * Register passkey + assertion routes. All live under /api/auth/webauthn/*.
 * @param {{ post: Function }} router - the /api-prefixed router
 * @param {{ sign: Function }} jwt - JWT signer for issuing session tokens
 */
export function webauthnRoutes(router, jwt) {
  // Registration options (must be logged in to enroll a passkey)
  router.post('/auth/webauthn/register/options', async (req, res) => {
    if (!req.user) return sendError(res, 401, 'Unauthorized');
    const { rpId } = rpInfo(req);
    const challenge = createChallenge(req.user.id, 'create');
    const creds = await loadCreds();
    sendJson(res, {
      challenge,
      rp: { id: rpId, name: 'Nest' },
      user: { id: req.user.id, name: req.user.name, displayName: req.user.name },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
      excludeCredentials: creds.filter((c) => c.userId === req.user.id).map((c) => ({ type: 'public-key', id: c.credentialId })),
      authenticatorSelection: { userVerification: 'preferred', residentKey: 'preferred' },
      timeout: 60000,
    });
  }, 'hub/src/routes/webauthn.js');

  // Registration verify — persists only the public credential
  router.post('/auth/webauthn/register/verify', async (req, res) => {
    if (!req.user) return sendError(res, 401, 'Unauthorized');
    const { challenge, attestationObject, clientDataJSON, transports } = req.body || {};
    const entry = consumeChallenge(challenge, 'create');
    if (!entry || entry.userId !== req.user.id) return sendError(res, 400, 'Invalid or expired challenge');
    const { rpId, origin } = rpInfo(req);
    try {
      const cred = verifyRegistration({ attestationObject, clientDataJSON },
        { expectedChallenge: challenge, expectedOrigin: origin, expectedRpId: rpId });
      const creds = await loadCreds();
      if (creds.some((c) => c.credentialId === cred.credentialId)) return sendError(res, 409, 'Credential already registered');
      creds.push({
        id: `cred-${randomBytes(4).toString('hex')}`,
        userId: req.user.id,
        credentialId: cred.credentialId,
        publicKey: cred.publicKey,
        counter: cred.counter,
        transports: Array.isArray(transports) ? transports : [],
        createdAt: Date.now(),
      });
      await saveCreds(creds);
      sendJson(res, { registered: true }, 201);
    } catch (e) {
      sendError(res, 400, e.message);
    }
  }, 'hub/src/routes/webauthn.js');

  // Authentication options (public — used before a session exists)
  router.post('/auth/webauthn/authenticate/options', async (req, res) => {
    const { rpId } = rpInfo(req);
    const { name } = req.body || {};
    const challenge = createChallenge(null, 'get');
    let allowCredentials = [];
    if (name) {
      const users = await loadUsers();
      const user = users.find((u) => u.name.toLowerCase() === String(name).toLowerCase());
      if (user) {
        const creds = await loadCreds();
        allowCredentials = creds.filter((c) => c.userId === user.id)
          .map((c) => ({ type: 'public-key', id: c.credentialId, transports: c.transports }));
      }
    }
    sendJson(res, { challenge, rpId, allowCredentials, userVerification: 'preferred', timeout: 60000 });
  }, 'hub/src/routes/webauthn.js');

  // Authentication verify — issues a session token on success
  router.post('/auth/webauthn/authenticate/verify', async (req, res) => {
    const { challenge, credentialId, authenticatorData, clientDataJSON, signature } = req.body || {};
    const entry = consumeChallenge(challenge, 'get');
    if (!entry) return sendError(res, 400, 'Invalid or expired challenge');
    const creds = await loadCreds();
    const cred = creds.find((c) => c.credentialId === credentialId);
    if (!cred) return sendError(res, 400, 'Unknown credential');
    const users = await loadUsers();
    const user = users.find((u) => u.id === cred.userId);
    if (!user) return sendError(res, 400, 'Credential owner missing');
    const { rpId, origin } = rpInfo(req);
    try {
      const { counter } = verifyAuthentication(
        { credentialId, authenticatorData, clientDataJSON, signature }, cred,
        { expectedChallenge: challenge, expectedOrigin: origin, expectedRpId: rpId });
      cred.counter = counter;
      cred.lastUsed = Date.now();
      await saveCreds(creds);
      const token = jwt.sign({ id: user.id, role: user.role, name: user.name }, '7d');
      setTokenCookie(req, res, token);
      sendJson(res, { token, role: user.role, name: user.name });
    } catch (e) {
      sendError(res, 401, e.message);
    }
  }, 'hub/src/routes/webauthn.js');
}
