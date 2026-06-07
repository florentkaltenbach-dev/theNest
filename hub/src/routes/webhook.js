// hub/src/routes/webhook.js
//
// GitHub push webhook → serialized pull/rebuild/restart. Exports: webhookRoutes(router, opts).
// Depends: webhook-deploy.js, GITHUB_WEBHOOK_SECRET env. Public route; auth is the HMAC signature.

import { sendJson, sendError } from '../server.js';
import { resolveWebhookConfig, verifySignature, matchesTarget, createDeployer, runDeploy } from '../webhook-deploy.js';

/** Collect the raw request body bytes (needed intact for signature checking). */
function readRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/**
 * Pure webhook decision logic over raw bytes + headers. Never echoes the secret.
 * @param {{ rawBody: Buffer, headers: Object, config: Object, deployer: Object }} input
 * @returns {Promise<{ status: number, body: Object }>}
 */
export async function processWebhook({ rawBody, headers, config, deployer }) {
  if (!config.secret) return { status: 503, body: { error: 'Webhook not configured' } };

  const signature = headers['x-hub-signature-256'];
  if (!signature) return { status: 401, body: { error: 'Missing signature' } };
  if (!verifySignature(config.secret, rawBody, signature)) {
    return { status: 401, body: { error: 'Invalid signature' } };
  }

  const event = headers['x-github-event'];
  if (event === 'ping') return { status: 200, body: { ok: true, pong: true } };
  if (event !== 'push') return { status: 202, body: { ok: true, ignored: 'event' } };

  let payload;
  try { payload = JSON.parse(rawBody.toString('utf-8')); }
  catch { return { status: 400, body: { error: 'Invalid JSON' } }; }

  const target = matchesTarget(payload, config);
  if (!target.ok) return { status: 202, body: { ok: true, accepted: false, ignored: target.reason } };

  const result = deployer.handleDelivery(headers['x-github-delivery'], payload);
  if (!result.accepted) {
    return { status: 202, body: { ok: true, accepted: false, reason: result.reason } };
  }
  return { status: 202, body: { ok: true, accepted: true } };
}

/** HTTP adapter: read raw body, run processWebhook, send the verdict. @param {*} req @param {*} res @param {{config:Object,deployer:Object}} ctx */
export async function handleGithubWebhook(req, res, ctx) {
  let rawBody;
  try { rawBody = await readRawBody(req); }
  catch { return sendError(res, 400, 'Invalid request body'); }
  const result = await processWebhook({ rawBody, headers: req.headers, config: ctx.config, deployer: ctx.deployer });
  sendJson(res, result.body, result.status);
}

/**
 * Register POST /webhook/github. Deps are injectable for testing.
 * @param {Object} router - the /api-prefixed router
 * @param {{ config?: Object, deployer?: Object, run?: Function, log?: Function }} [opts]
 */
export function webhookRoutes(router, opts = {}) {
  const config = opts.config || resolveWebhookConfig(process.env);
  const log = opts.log || ((m) => console.log(`[webhook] ${m}`));
  const run = opts.run || ((payload) => runDeploy(payload, { branch: config.branch, log }));
  const deployer = opts.deployer || createDeployer({ run, log });
  router.post('/webhook/github', (req, res) => handleGithubWebhook(req, res, { config, deployer }));
}
