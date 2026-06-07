// hub/test/push-subscriptions.test.js
//
// AC3: authenticated subscription create/delete endpoints, persistence across
// restarts, VAPID-configured delivery, and pruning on provider 404/410.

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createECDH, randomBytes } from 'node:crypto';

import { generateVapidKeys } from '../src/webpush.js';
import {
  getVapidConfig, listSubscriptions, addSubscription, removeSubscription, deliverPush,
} from '../src/push.js';
import { pushRoutes } from '../src/routes/push.js';
import { createRouter } from '../src/server.js';

// Configure VAPID once for the whole file.
const keys = generateVapidKeys();
process.env.VAPID_PUBLIC_KEY = keys.publicKey;
process.env.VAPID_PRIVATE_KEY = keys.privateKey;
process.env.VAPID_SUBJECT = 'mailto:test@example.com';

// A valid client subscription (real P-256 key + 16-byte auth) so encryption runs.
function makeSub(endpoint) {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return { endpoint, keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') } };
}

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'nest-push-'));
  process.env.NEST_PUSH_STORE = join(dir, 'subs.json');
});

test('VAPID config reads env and never marks unconfigured when keys set', () => {
  const v = getVapidConfig();
  assert.equal(v.configured, true);
  assert.equal(v.publicKey, keys.publicKey);
});

test('addSubscription persists to disk and survives a restart (re-read)', () => {
  addSubscription({ endpoint: 'https://push.example/a', keys: { p256dh: 'x', auth: 'y' } });
  // Simulated restart: a fresh read from disk still sees it.
  const after = listSubscriptions();
  assert.equal(after.length, 1);
  assert.equal(after[0].endpoint, 'https://push.example/a');
  // And it is genuinely on disk.
  const onDisk = JSON.parse(readFileSync(process.env.NEST_PUSH_STORE, 'utf8'));
  assert.equal(onDisk[0].endpoint, 'https://push.example/a');
});

test('addSubscription upserts by endpoint (no duplicates)', () => {
  addSubscription({ endpoint: 'https://push.example/a', keys: { p256dh: 'x', auth: 'y' } });
  addSubscription({ endpoint: 'https://push.example/a', keys: { p256dh: 'z', auth: 'w' } });
  assert.equal(listSubscriptions().length, 1);
  assert.equal(listSubscriptions()[0].keys.p256dh, 'z');
});

test('removeSubscription deletes by endpoint', () => {
  addSubscription({ endpoint: 'https://push.example/a', keys: { p256dh: 'x', auth: 'y' } });
  assert.equal(removeSubscription('https://push.example/a'), 1);
  assert.equal(listSubscriptions().length, 0);
});

// ── HTTP endpoints ────────────────────────────────────────
function mockRes() {
  return {
    statusCode: 200,
    body: null,
    writableEnded: false,
    writeHead(status) { this.statusCode = status; },
    end(payload) { this.body = payload ? JSON.parse(payload) : null; this.writableEnded = true; },
  };
}

function handlerFor(method, pattern) {
  const router = createRouter();
  pushRoutes(router.withPrefix('/api'));
  const m = router.match(method, pattern);
  assert.ok(m, `${method} ${pattern} should be registered`);
  return m.handler;
}

test('POST /api/push/subscribe requires authentication', async () => {
  const res = mockRes();
  await handlerFor('POST', '/api/push/subscribe')({ user: null, body: {} }, res);
  assert.equal(res.statusCode, 401);
});

test('POST /api/push/subscribe creates a subscription for an authed user', async () => {
  const res = mockRes();
  await handlerFor('POST', '/api/push/subscribe')(
    { user: { id: 'admin', role: 'admin' }, body: makeSub('https://push.example/zzz') }, res,
  );
  assert.equal(res.statusCode, 201);
  assert.ok(listSubscriptions().some((s) => s.endpoint === 'https://push.example/zzz'));
});

test('POST /api/push/subscribe rejects malformed bodies', async () => {
  const res = mockRes();
  await handlerFor('POST', '/api/push/subscribe')(
    { user: { id: 'admin' }, body: { endpoint: 'https://x/y' } }, res,
  );
  assert.equal(res.statusCode, 400);
});

test('DELETE /api/push/subscribe removes by endpoint', async () => {
  addSubscription(makeSub('https://push.example/del'));
  const res = mockRes();
  await handlerFor('DELETE', '/api/push/subscribe')(
    { user: { id: 'admin' }, body: { endpoint: 'https://push.example/del' } }, res,
  );
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.removed, 1);
  assert.equal(listSubscriptions().length, 0);
});

test('config endpoint never exposes the private key', async () => {
  const res = mockRes();
  await handlerFor('GET', '/api/push/config')({ user: { id: 'admin' } }, res);
  assert.equal(res.body.configured, true);
  assert.equal(res.body.publicKey, keys.publicKey);
  assert.equal(res.body.privateKey, undefined);
});

test('deliverPush prunes subscriptions the provider reports 410/404', async () => {
  addSubscription(makeSub('https://push.example/gone-410'));
  addSubscription(makeSub('https://push.example/gone-404'));
  addSubscription(makeSub('https://push.example/alive'));
  const fetchImpl = async (url) => ({ status: url.includes('alive') ? 201 : url.includes('410') ? 410 : 404 });

  const result = await deliverPush({ title: 't', body: 'b' }, { fetchImpl });
  assert.equal(result.sent, 1);
  assert.equal(result.expired.length, 2);

  const remaining = listSubscriptions().map((s) => s.endpoint);
  assert.deepEqual(remaining, ['https://push.example/alive']);
});

test('deliverPush is a no-op when VAPID is not configured', async () => {
  const result = await deliverPush({ title: 't' }, { vapid: { configured: false } });
  assert.equal(result.skipped, true);
  assert.equal(result.sent, 0);
});
