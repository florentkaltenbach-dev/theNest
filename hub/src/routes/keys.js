// hub/src/routes/keys.js
//
// Agent age public-key registry. Agents POST their public key; clients GET them.
// Exports: keyRoutes(router), isValidAgePublicKey(key). Depends: NEST_KEYS_PATH env
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { sendJson, sendError } from '../server.js';

const KEYS_PATH = process.env.NEST_KEYS_PATH || '/opt/nest/data/agent-keys.json';

// age public keys are Bech32 (HRP "age"): "age1" + 52 data + 6 checksum chars,
// drawn from the Bech32 charset (no 1/b/i/o). We never accept or store private
// identities (AGE-SECRET-KEY-...), so secret material can't enter the registry.
const AGE_PUBLIC_RE = /^age1[ac-hj-np-z02-9]{58}$/;

/**
 * Validate that a string is a well-formed age public key.
 * @param {unknown} key
 * @returns {boolean}
 */
export function isValidAgePublicKey(key) {
  return typeof key === 'string' && AGE_PUBLIC_RE.test(key);
}

/**
 * Load the hostname → record map from disk (empty object on any failure).
 * @returns {Object<string, {hostname: string, publicKey: string, updatedAt: number}>}
 */
function loadKeys() {
  try {
    if (existsSync(KEYS_PATH)) return JSON.parse(readFileSync(KEYS_PATH, 'utf-8'));
  } catch {}
  return {};
}

/**
 * Persist the hostname → record map to disk.
 * @param {Object} map
 */
function saveKeys(map) {
  const dir = dirname(KEYS_PATH);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(KEYS_PATH, JSON.stringify(map, null, 2), 'utf-8');
}

/**
 * Register key-exchange routes: POST /api/keys (agent registers its age public
 * key) and GET /api/nest/keys (public list of registered keys).
 * @param {{ get: Function, post: Function }} router - the /api-prefixed router
 */
export function keyRoutes(router) {
  router.post('/keys', (req, res) => {
    // Defensive: registration is agent-only. Middleware already blocks
    // unauthenticated /api/keys, but reject here too so the contract is local.
    if (!req.user) return sendError(res, 401, 'Unauthorized');

    const body = req.body || {};
    const hostname = typeof body.hostname === 'string' ? body.hostname.trim() : '';
    const publicKey = body.publicKey;
    if (!hostname) return sendError(res, 400, 'hostname required');
    if (!isValidAgePublicKey(publicKey)) return sendError(res, 400, 'invalid age public key');

    const map = loadKeys();
    const existing = map[hostname];
    // Idempotent: re-registering the same key preserves the original timestamp.
    const updatedAt = existing && existing.publicKey === publicKey ? existing.updatedAt : Date.now();
    map[hostname] = { hostname, publicKey, updatedAt };
    saveKeys(map);

    sendJson(res, { ok: true, hostname, publicKey, updatedAt }, existing ? 200 : 201);
  }, 'hub/src/routes/keys.js');

  router.get('/nest/keys', (req, res) => {
    const map = loadKeys();
    // Stable, sorted shape for the vanilla client. Only public fields exist in
    // the store, so no private-key material can leak here.
    const keys = Object.values(map)
      .map((k) => ({ hostname: k.hostname, publicKey: k.publicKey, updatedAt: k.updatedAt }))
      .sort((a, b) => a.hostname.localeCompare(b.hostname));
    sendJson(res, { keys });
  }, 'hub/src/routes/keys.js');
}
