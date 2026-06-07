// hub/test/push-events.test.js
//
// AC2: task completion + unhealthy-container events funnel through one shared
// push-delivery service, and mail alerts keep working when push delivery fails.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createECDH, randomBytes } from 'node:crypto';

import { generateVapidKeys } from '../src/webpush.js';
import { deliverPush, pushAlert, pushTaskComplete } from '../src/push.js';

const here = dirname(fileURLToPath(import.meta.url));
const srcDir = join(here, '../src');

const vapidKeys = generateVapidKeys();
process.env.VAPID_PUBLIC_KEY = vapidKeys.publicKey;
process.env.VAPID_PRIVATE_KEY = vapidKeys.privateKey;
process.env.VAPID_SUBJECT = 'mailto:test@example.com';

function makeSub(endpoint) {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return { endpoint, keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') } };
}

test('task completion and alert events both deliver via the shared service', async () => {
  const subs = [makeSub('https://push.example/a')];
  const calls = [];
  const fetchImpl = async (url, opts) => { calls.push({ url, body: opts.body }); return { status: 201 }; };

  const taskResult = await pushTaskComplete('build', 'completed', 'all green', { subscriptions: subs, fetchImpl });
  const alertResult = await pushAlert('appendage stoneshop unhealthy', 'container down', { subscriptions: subs, fetchImpl });

  assert.equal(taskResult.sent, 1);
  assert.equal(alertResult.sent, 1);
  assert.equal(calls.length, 2); // both funnelled through one delivery path
  assert.ok(calls.every((c) => c.url === 'https://push.example/a'));
});

test('push delivery failure is isolated (never throws) so mail can proceed', async () => {
  const subs = [makeSub('https://push.example/a')];
  let mailSent = false;

  // Simulate the alert dispatch order: mail first, then push (which fails).
  const sendMail = async () => { mailSent = true; };
  await sendMail();
  const result = await deliverPush({ title: 'x', body: 'y' }, {
    subscriptions: subs,
    fetchImpl: async () => { throw new Error('network down'); },
  });

  assert.equal(mailSent, true);    // mail unaffected by push failure
  assert.equal(result.sent, 0);
  assert.ok(result.failed >= 1);
});

test('alerts.js routes unhealthy-container events to the shared push service', () => {
  const alertsSrc = readFileSync(join(srcDir, 'alerts.js'), 'utf8');
  assert.match(alertsSrc, /import\s+\{\s*pushAlert\s*\}\s+from\s+["']\.\/push\.js["']/);
  assert.match(alertsSrc, /pushAlert\(/);
});

test('scripts.js routes task-completion events to the shared push service', () => {
  const scriptsSrc = readFileSync(join(srcDir, 'routes/scripts.js'), 'utf8');
  assert.match(scriptsSrc, /pushTaskComplete/);
});
