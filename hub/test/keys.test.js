// hub/test/keys.test.js
//
// Tests for the agent age public-key registry (E2 / AI-15).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Point the registry at a throwaway file before the module reads the env var.
const dir = mkdtempSync(join(tmpdir(), 'nest-keys-'));
process.env.NEST_KEYS_PATH = join(dir, 'agent-keys.json');

const { keyRoutes, isValidAgePublicKey } = await import('../src/routes/keys.js');

const KEY_A = 'age1r3xzxlqupdp2zxtwm3dhhfecnr7k2tgc8dwpej7kfesdxa5h4s2q72z53r';
const KEY_B = 'age1vzlnderlutatq00rz4sl5hgqg3vp9ajas845vg4dsn08ghs465eqjsgzsz';

// Capture the route handlers keyRoutes registers.
function handlers() {
  const map = {};
  keyRoutes({
    get: (p, h) => { map[`GET ${p}`] = h; },
    post: (p, h) => { map[`POST ${p}`] = h; },
  });
  return map;
}

function mockRes() {
  return {
    statusCode: 200,
    body: null,
    writableEnded: false,
    writeHead(status) { this.statusCode = status; return this; },
    end(b) { this.body = b; this.writableEnded = true; },
  };
}

function json(res) {
  return JSON.parse(res.body);
}

const routes = handlers();
const post = (req) => { const res = mockRes(); routes['POST /keys'](req, res); return res; };
const list = () => { const res = mockRes(); routes['GET /nest/keys']({}, res); return res; };

const agent = (name) => ({ user: { id: name, role: 'agent', name }, body: undefined });

test('isValidAgePublicKey accepts age keys and rejects junk', () => {
  assert.ok(isValidAgePublicKey(KEY_A));
  assert.ok(isValidAgePublicKey(KEY_B));
  assert.ok(!isValidAgePublicKey('not-a-key'));
  assert.ok(!isValidAgePublicKey('age1SHORT'));
  assert.ok(!isValidAgePublicKey('ssh-ed25519 AAAA'));
  assert.ok(!isValidAgePublicKey('AGE-SECRET-KEY-1ABC'));
  assert.ok(!isValidAgePublicKey(''));
  assert.ok(!isValidAgePublicKey(null));
  assert.ok(!isValidAgePublicKey(42));
});

test('authenticated agent registers a valid public key', () => {
  const res = post({ ...agent('alpha'), body: { hostname: 'alpha', publicKey: KEY_A } });
  assert.equal(res.statusCode, 201);
  const out = json(res);
  assert.equal(out.ok, true);
  assert.equal(out.hostname, 'alpha');
  assert.equal(out.publicKey, KEY_A);
  assert.equal(typeof out.updatedAt, 'number');
});

test('re-registration with the same key preserves the record idempotently', () => {
  const first = json(post({ ...agent('beta'), body: { hostname: 'beta', publicKey: KEY_A } }));
  const second = json(post({ ...agent('beta'), body: { hostname: 'beta', publicKey: KEY_A } }));
  assert.equal(second.publicKey, KEY_A);
  assert.equal(second.updatedAt, first.updatedAt); // unchanged on idempotent repeat
});

test('re-registration with a new key updates the record', () => {
  json(post({ ...agent('gamma'), body: { hostname: 'gamma', publicKey: KEY_A } }));
  const updated = json(post({ ...agent('gamma'), body: { hostname: 'gamma', publicKey: KEY_B } }));
  assert.equal(updated.publicKey, KEY_B);
  const keys = json(list()).keys.filter((k) => k.hostname === 'gamma');
  assert.equal(keys.length, 1); // updated, not duplicated
  assert.equal(keys[0].publicKey, KEY_B);
});

test('unauthenticated registration is rejected', () => {
  const res = post({ body: { hostname: 'rogue', publicKey: KEY_A } });
  assert.equal(res.statusCode, 401);
});

test('malformed registration is rejected', () => {
  assert.equal(post({ ...agent('x'), body: { publicKey: KEY_A } }).statusCode, 400); // no hostname
  assert.equal(post({ ...agent('x'), body: { hostname: 'x' } }).statusCode, 400); // no key
  assert.equal(post({ ...agent('x'), body: { hostname: 'x', publicKey: 'bogus' } }).statusCode, 400);
  assert.equal(post({ ...agent('x'), body: {} }).statusCode, 400);
});

test('GET /nest/keys returns a stable shape with no private material', () => {
  post({ ...agent('delta'), body: { hostname: 'delta', publicKey: KEY_B } });
  const out = json(list());
  assert.ok(Array.isArray(out.keys));
  const delta = out.keys.find((k) => k.hostname === 'delta');
  assert.deepEqual(Object.keys(delta).sort(), ['hostname', 'publicKey', 'updatedAt']);
  // Sorted by hostname for stability.
  const names = out.keys.map((k) => k.hostname);
  assert.deepEqual(names, [...names].sort());
  // No secret material anywhere in the serialized response.
  assert.ok(!/AGE-SECRET-KEY|privateKey|private_key/.test(JSON.stringify(out)));
});

test('registry persists to NEST_KEYS_PATH on disk', () => {
  post({ ...agent('epsilon'), body: { hostname: 'epsilon', publicKey: KEY_A } });
  assert.ok(existsSync(process.env.NEST_KEYS_PATH));
  const stored = JSON.parse(readFileSync(process.env.NEST_KEYS_PATH, 'utf-8'));
  assert.equal(stored.epsilon.publicKey, KEY_A);
});
