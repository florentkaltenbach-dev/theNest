// hub/src/webhook-deploy.js
//
// GitHub webhook deploy engine: signature check, target filter, serialized runner.
// Exports: resolveWebhookConfig, parseRepoFullName, verifySignature, matchesTarget, createDeployer, defaultDeploySteps, runDeploy
// Depends: node:crypto (HMAC), node:child_process (execFile), GITHUB_WEBHOOK_SECRET/NEST_REPO/NEST_BRANCH env

import { createHmac, timingSafeEqual } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const pExecFile = promisify(execFile);
const NEST_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/**
 * Derive the `owner/name` slug from a git remote URL (https or ssh form).
 * @param {string} url - e.g. https://github.com/owner/name.git
 * @returns {string|null}
 */
export function parseRepoFullName(url) {
  if (!url) return null;
  const m = url.match(/[:/]([^/:]+\/[^/]+?)(?:\.git)?\/?$/);
  return m ? m[1] : null;
}

/**
 * Read webhook config from the environment. Secret stays in memory only.
 * @param {Object} [env] - defaults to process.env
 * @returns {{ secret: string, repo: string, branch: string }}
 */
export function resolveWebhookConfig(env = process.env) {
  return {
    secret: env.GITHUB_WEBHOOK_SECRET || '',
    repo: env.GITHUB_WEBHOOK_REPO || parseRepoFullName(env.NEST_REPO) || '',
    branch: env.GITHUB_WEBHOOK_BRANCH || env.NEST_BRANCH || 'main',
  };
}

/** Timing-safe HMAC-SHA256 verification of a signature over the raw request body. @param {string} secret @param {Buffer|string} rawBody @param {string} signatureHeader @returns {boolean} */
export function verifySignature(secret, rawBody, signatureHeader) {
  if (!secret || !signatureHeader) return false;
  const expected = 'sha256=' + createHmac('sha256', secret).update(rawBody).digest('hex');
  const a = Buffer.from(signatureHeader);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** True when the push payload targets the configured repo + branch. @param {Object} payload @param {{repo:string,branch:string}} target @returns {{ok:boolean,reason?:string}} */
export function matchesTarget(payload, target) {
  const repo = payload?.repository?.full_name;
  const ref = payload?.ref;
  if (target.repo && repo !== target.repo) return { ok: false, reason: 'repo' };
  if (target.branch && ref !== `refs/heads/${target.branch}`) return { ok: false, reason: 'branch' };
  return { ok: true };
}

/** Serialized deploy runner: dedups delivery IDs, rejects overlap as `busy`, runs each accepted delivery once. @param {{run:Function,log?:Function,maxSeen?:number}} opts @returns {Object} */
export function createDeployer({ run, log = () => {}, maxSeen = 500 }) {
  const seen = new Set();
  let deploying = false;
  const stats = { runs: 0, failures: 0, lastError: null };

  function handleDelivery(deliveryId, payload) {
    if (deliveryId) {
      if (seen.has(deliveryId)) return { accepted: false, reason: 'duplicate' };
      seen.add(deliveryId);
      if (seen.size > maxSeen) seen.delete(seen.values().next().value);
    }
    if (deploying) return { accepted: false, reason: 'busy' };
    deploying = true;
    stats.runs++;
    const deployment = Promise.resolve()
      .then(() => run(payload))
      .then(() => { stats.lastError = null; })
      .catch((err) => { stats.failures++; stats.lastError = err.message; log(`deploy failed: ${err.message}`); })
      .finally(() => { deploying = false; });
    return { accepted: true, reason: 'started', deployment };
  }

  return { handleDelivery, isDeploying: () => deploying, stats };
}

/**
 * Default pull/rebuild/restart command list for a branch.
 * @param {{ root: string, branch: string }} opts
 * @returns {Array<{ cmd: string, args: string[], cwd: string }>}
 */
export function defaultDeploySteps({ root, branch }) {
  return [
    { cmd: 'git', args: ['fetch', '--prune', 'origin'], cwd: root },
    { cmd: 'git', args: ['reset', '--hard', `origin/${branch}`], cwd: root },
    { cmd: 'npm', args: ['ci', '--omit=dev'], cwd: join(root, 'hub') },
    { cmd: 'sudo', args: ['systemctl', 'restart', 'nest-hub'], cwd: root },
  ];
}

/** Run deploy steps in order; throws on the first failing command so the deployer records it. Commands receive no secret. @param {Object} _payload @param {Object} [opts] @returns {Promise<{steps:number}>} */
export async function runDeploy(_payload, opts = {}) {
  const root = opts.root || NEST_ROOT;
  const branch = opts.branch || 'main';
  const log = opts.log || (() => {});
  const exec = opts.exec || pExecFile;
  const steps = opts.steps || defaultDeploySteps({ root, branch });
  for (const step of steps) {
    log(`deploy: ${step.cmd} ${step.args.join(' ')}`);
    await exec(step.cmd, step.args, { cwd: step.cwd, timeout: opts.timeout || 600000, maxBuffer: 10 * 1024 * 1024 });
  }
  log('deploy: complete');
  return { steps: steps.length };
}
