// tests/webhook-route.test.mjs
//
// Tests for processWebhook: signed pushes, bad signatures, filtering, dedup, concurrency, failures.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';

import { processWebhook } from '../hub/src/routes/webhook.js';
import { createDeployer } from '../hub/src/webhook-deploy.js';

const CONFIG = { secret: 'hook-secret', repo: 'o/n', branch: 'main' };
const sign = (body) => 'sha256=' + createHmac('sha256', CONFIG.secret).update(body).digest('hex');

const pushBody = (repo = 'o/n', ref = 'refs/heads/main') =>
  Buffer.from(JSON.stringify({ repository: { full_name: repo }, ref }));

function pushHeaders(rawBody, extra = {}) {
  return {
    'x-github-event': 'push',
    'x-github-delivery': 'delivery-1',
    'x-hub-signature-256': sign(rawBody),
    ...extra,
  };
}

function spyDeployer() {
  let calls = 0;
  const deployer = createDeployer({ run: async () => { calls++; } });
  return { deployer, calls: () => calls };
}

test('valid signed push for the configured repo/branch is accepted and deploys once', async () => {
  const rawBody = pushBody();
  const { deployer, calls } = spyDeployer();
  const res = await processWebhook({ rawBody, headers: pushHeaders(rawBody), config: CONFIG, deployer });
  assert.equal(res.status, 202);
  assert.equal(res.body.accepted, true);
  // allow the microtask deploy to settle
  await new Promise((r) => setImmediate(r));
  assert.equal(calls(), 1);
});

test('missing signature is rejected and never deploys', async () => {
  const rawBody = pushBody();
  const { deployer, calls } = spyDeployer();
  const headers = pushHeaders(rawBody);
  delete headers['x-hub-signature-256'];
  const res = await processWebhook({ rawBody, headers, config: CONFIG, deployer });
  assert.equal(res.status, 401);
  assert.match(res.body.error, /signature/i);
  assert.equal(calls(), 0);
});

test('invalid signature is rejected and never deploys', async () => {
  const rawBody = pushBody();
  const { deployer, calls } = spyDeployer();
  const res = await processWebhook({
    rawBody, headers: pushHeaders(rawBody, { 'x-hub-signature-256': 'sha256=bad' }), config: CONFIG, deployer,
  });
  assert.equal(res.status, 401);
  assert.equal(calls(), 0);
});

test('signature computed over a tampered body fails verification', async () => {
  const signed = pushBody();
  const tampered = pushBody('o/n', 'refs/heads/main');
  tampered.write('Z', 0); // mutate first byte -> signature no longer matches
  const { deployer, calls } = spyDeployer();
  const res = await processWebhook({
    rawBody: tampered, headers: { ...pushHeaders(signed) }, config: CONFIG, deployer,
  });
  assert.equal(res.status, 401);
  assert.equal(calls(), 0);
});

test('wrong repository is ignored without deploying', async () => {
  const rawBody = pushBody('evil/fork');
  const { deployer, calls } = spyDeployer();
  const res = await processWebhook({ rawBody, headers: pushHeaders(rawBody), config: CONFIG, deployer });
  assert.equal(res.status, 202);
  assert.equal(res.body.accepted, false);
  assert.equal(res.body.ignored, 'repo');
  assert.equal(calls(), 0);
});

test('wrong branch is ignored without deploying', async () => {
  const rawBody = pushBody('o/n', 'refs/heads/dev');
  const { deployer, calls } = spyDeployer();
  const res = await processWebhook({ rawBody, headers: pushHeaders(rawBody), config: CONFIG, deployer });
  assert.equal(res.status, 202);
  assert.equal(res.body.ignored, 'branch');
  assert.equal(calls(), 0);
});

test('non-push events (ping) acknowledge without deploying', async () => {
  const rawBody = pushBody();
  const { deployer, calls } = spyDeployer();
  const res = await processWebhook({
    rawBody, headers: pushHeaders(rawBody, { 'x-github-event': 'ping' }), config: CONFIG, deployer,
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.pong, true);
  assert.equal(calls(), 0);
});

test('unconfigured secret returns 503 and never deploys', async () => {
  const rawBody = pushBody();
  const { deployer, calls } = spyDeployer();
  const res = await processWebhook({ rawBody, headers: pushHeaders(rawBody), config: { ...CONFIG, secret: '' }, deployer });
  assert.equal(res.status, 503);
  assert.equal(calls(), 0);
});

test('malformed JSON body with a valid signature is a 400', async () => {
  const rawBody = Buffer.from('{not json');
  const { deployer, calls } = spyDeployer();
  const headers = { 'x-github-event': 'push', 'x-github-delivery': 'd', 'x-hub-signature-256': sign(rawBody) };
  const res = await processWebhook({ rawBody, headers, config: CONFIG, deployer });
  assert.equal(res.status, 400);
  assert.equal(calls(), 0);
});

test('duplicate delivery ID does not trigger a second deploy', async () => {
  const rawBody = pushBody();
  const { deployer, calls } = spyDeployer();
  const headers = pushHeaders(rawBody, { 'x-github-delivery': 'same' });
  const first = await processWebhook({ rawBody, headers, config: CONFIG, deployer });
  assert.equal(first.body.accepted, true);
  await new Promise((r) => setImmediate(r));
  const second = await processWebhook({ rawBody, headers, config: CONFIG, deployer });
  assert.equal(second.body.accepted, false);
  assert.equal(second.body.reason, 'duplicate');
  assert.equal(calls(), 1);
});

test('overlapping deliveries while a deploy is in flight are rejected as busy', async () => {
  const rawBody = pushBody();
  let resolveRun;
  const deployer = createDeployer({ run: () => new Promise((r) => { resolveRun = r; }) });
  const first = await processWebhook({
    rawBody, headers: pushHeaders(rawBody, { 'x-github-delivery': 'a' }), config: CONFIG, deployer,
  });
  assert.equal(first.body.accepted, true);
  const second = await processWebhook({
    rawBody, headers: pushHeaders(rawBody, { 'x-github-delivery': 'b' }), config: CONFIG, deployer,
  });
  assert.equal(second.body.accepted, false);
  assert.equal(second.body.reason, 'busy');
  resolveRun();
});

test('a deploy-command failure does not surface the secret or crash the handler', async () => {
  const rawBody = pushBody();
  const deployer = createDeployer({ run: async () => { throw new Error('restart failed'); } });
  const res = await processWebhook({
    rawBody, headers: pushHeaders(rawBody), config: CONFIG, deployer,
  });
  assert.equal(res.status, 202);
  assert.equal(res.body.accepted, true);
  await new Promise((r) => setImmediate(r));
  assert.equal(deployer.stats.failures, 1);
  assert.equal(JSON.stringify(res.body).includes(CONFIG.secret), false);
});
