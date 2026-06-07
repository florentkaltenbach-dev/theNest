// hub/src/routes/push.js
//
// Authenticated push subscription endpoints. GET /push/config exposes the public
// VAPID key (never the secret); POST/DELETE /push/subscribe manage the store;
// POST /push/test fires a delivery (admin). Exports: pushRoutes(router).
// Depends: ../push.js, ../server.js.

import { sendJson, sendError } from '../server.js';
import { getVapidConfig, addSubscription, removeSubscription, listSubscriptions, deliverPush } from '../push.js';

/**
 * Register push subscription routes under the /api prefix.
 * @param {{ get: Function, post: Function, delete: Function }} router
 */
export function pushRoutes(router) {
  router.get('/push/config', (req, res) => {
    if (!req.user) return sendError(res, 401, 'Unauthorized');
    const vapid = getVapidConfig();
    sendJson(res, { configured: vapid.configured, publicKey: vapid.publicKey });
  });

  router.post('/push/subscribe', (req, res) => {
    if (!req.user) return sendError(res, 401, 'Unauthorized');
    const sub = req.body || {};
    if (!sub.endpoint || !sub.keys || !sub.keys.p256dh || !sub.keys.auth) {
      return sendError(res, 400, 'endpoint and keys{p256dh,auth} required');
    }
    addSubscription({ endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } });
    sendJson(res, { ok: true, count: listSubscriptions().length }, 201);
  });

  router.delete('/push/subscribe', (req, res) => {
    if (!req.user) return sendError(res, 401, 'Unauthorized');
    const endpoint = (req.body && req.body.endpoint) || req.query?.endpoint;
    if (!endpoint) return sendError(res, 400, 'endpoint required');
    const removed = removeSubscription(endpoint);
    sendJson(res, { ok: true, removed });
  });

  router.post('/push/test', async (req, res) => {
    if (req.user?.role !== 'admin') return sendError(res, 403, 'Admin only');
    const result = await deliverPush({ title: 'Nest test push', body: 'Push channel is working.', tag: 'nest-test' });
    sendJson(res, { ok: true, ...result });
  });
}
