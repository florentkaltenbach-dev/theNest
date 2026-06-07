// test/webhook-deploy.test.mjs
//
// Unit tests for the webhook deploy engine: signature, target filter, serialized runner.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';

import {
  parseRepoFullName,
  resolveWebhookConfig,
  verifySignature,
  matchesTarget,
  createDeployer,
  defaultDeploySteps,
  runDeploy,
} from '../hub/src/webhook-deploy.js';

const SECRET = 'top-secret-value';
const sign = (body) => 'sha256=' + createHmac('sha256', SECRET).update(body).digest('hex');

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

test('parseRepoFullName handles https and ssh remotes', () => {
  assert.equal(parseRepoFullName('https://github.com/owner/theNest.git'), 'owner/theNest');
  assert.equal(parseRepoFullName('git@github.com:owner/theNest.git'), 'owner/theNest');
  assert.equal(parseRepoFullName('https://github.com/owner/theNest'), 'owner/theNest');
  assert.equal(parseRepoFullName(''), null);
});

test('resolveWebhookConfig derives repo/branch and prefers overrides', () => {
  const base = resolveWebhookConfig({ NEST_REPO: 'https://github.com/o/n.git', NEST_BRANCH: 'main' });
  assert.deepEqual(base, { secret: '', repo: 'o/n', branch: 'main' });
  const over = resolveWebhookConfig({
    GITHUB_WEBHOOK_SECRET: 's', GITHUB_WEBHOOK_REPO: 'x/y', GITHUB_WEBHOOK_BRANCH: 'release',
    NEST_REPO: 'https://github.com/o/n.git', NEST_BRANCH: 'main',
  });
  assert.deepEqual(over, { secret: 's', repo: 'x/y', branch: 'release' });
});

test('verifySignature accepts a valid HMAC and is timing-safe on mismatch', () => {
  const body = Buffer.from('{"hello":"world"}');
  assert.equal(verifySignature(SECRET, body, sign(body)), true);
  assert.equal(verifySignature(SECRET, body, 'sha256=deadbeef'), false);
  assert.equal(verifySignature(SECRET, body, sign(Buffer.from('other'))), false);
  assert.equal(verifySignature('', body, sign(body)), false);
  assert.equal(verifySignature(SECRET, body, undefined), false);
});

test('matchesTarget filters by repository and branch', () => {
  const target = { repo: 'o/n', branch: 'main' };
  assert.deepEqual(matchesTarget({ repository: { full_name: 'o/n' }, ref: 'refs/heads/main' }, target), { ok: true });
  assert.equal(matchesTarget({ repository: { full_name: 'evil/x' }, ref: 'refs/heads/main' }, target).reason, 'repo');
  assert.equal(matchesTarget({ repository: { full_name: 'o/n' }, ref: 'refs/heads/dev' }, target).reason, 'branch');
});

test('defaultDeploySteps produces pull → rebuild → restart in order', () => {
  const steps = defaultDeploySteps({ root: '/opt/nest', branch: 'main' });
  assert.equal(steps.length, 4);
  assert.deepEqual(steps.map((s) => s.cmd), ['git', 'git', 'npm', 'sudo']);
  assert.ok(steps[1].args.includes('origin/main'));
  assert.deepEqual(steps[3].args, ['systemctl', 'restart', 'nest-hub']);
});

test('createDeployer runs the deploy exactly once for an accepted delivery', async () => {
  let calls = 0;
  const deployer = createDeployer({ run: async () => { calls++; } });
  const r = deployer.handleDelivery('d1', {});
  assert.equal(r.accepted, true);
  await r.deployment;
  assert.equal(calls, 1);
  assert.equal(deployer.stats.runs, 1);
  assert.equal(deployer.isDeploying(), false);
});

test('createDeployer rejects duplicate delivery IDs without running', async () => {
  let calls = 0;
  const deployer = createDeployer({ run: async () => { calls++; } });
  const first = deployer.handleDelivery('dup', {});
  await first.deployment;
  const second = deployer.handleDelivery('dup', {});
  assert.deepEqual(second, { accepted: false, reason: 'duplicate' });
  assert.equal(calls, 1);
});

test('createDeployer rejects overlapping (concurrent) deliveries as busy', async () => {
  let calls = 0;
  const gate = deferred();
  const deployer = createDeployer({ run: async () => { calls++; await gate.promise; } });
  const first = deployer.handleDelivery('a', {});
  assert.equal(first.accepted, true);
  const second = deployer.handleDelivery('b', {});
  assert.deepEqual(second, { accepted: false, reason: 'busy' });
  assert.equal(deployer.isDeploying(), true);
  gate.resolve();
  await first.deployment;
  assert.equal(calls, 1);
  // Once the first finishes, a fresh delivery is accepted again.
  const third = deployer.handleDelivery('c', {});
  assert.equal(third.accepted, true);
  await third.deployment;
  assert.equal(calls, 2);
});

test('createDeployer records deploy-command failures and resets state', async () => {
  const deployer = createDeployer({ run: async () => { throw new Error('git pull failed'); } });
  const r = deployer.handleDelivery('x', {});
  assert.equal(r.accepted, true);
  await r.deployment; // must not reject — failures are swallowed and recorded
  assert.equal(deployer.stats.failures, 1);
  assert.equal(deployer.stats.lastError, 'git pull failed');
  assert.equal(deployer.isDeploying(), false);
});

test('runDeploy executes injected steps and throws on a failing command', async () => {
  const ran = [];
  const okExec = async (cmd, args) => { ran.push(`${cmd} ${args.join(' ')}`); };
  const out = await runDeploy({}, { steps: [{ cmd: 'echo', args: ['hi'], cwd: '/' }], exec: okExec });
  assert.equal(out.steps, 1);
  assert.deepEqual(ran, ['echo hi']);

  const failExec = async () => { throw new Error('boom'); };
  await assert.rejects(
    runDeploy({}, { steps: [{ cmd: 'false', args: [], cwd: '/' }], exec: failExec }),
    /boom/,
  );
});
