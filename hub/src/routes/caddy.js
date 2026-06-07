// hub/src/routes/caddy.js
//
// Dynamic Caddy route management. POST adds and DELETE removes reverse_proxy routes
// via Caddy's admin API (no static Caddyfile edits). Exports: caddyRoutes(router). Depends: ../caddy.js.

import { sendJson, sendError } from '../server.js';
import { addRoute, removeRoute, CaddyAdminError } from '../caddy.js';

const SRC = 'hub/src/routes/caddy.js';

/**
 * Register dynamic Caddy route endpoints (admin-only).
 * @param {{ post: Function, delete: Function }} router - the /api-prefixed router
 */
export function caddyRoutes(router) {
  // POST /api/caddy/routes — add a reverse_proxy route. Body: { id, host, upstream }
  router.post('/caddy/routes', async (req, res) => {
    if (req.user?.role !== 'admin') return sendError(res, 403, 'Admin only');
    const { id, host, upstream } = req.body || {};
    if (!id || !host || !upstream) {
      return sendError(res, 400, 'id, host, and upstream are required');
    }
    try {
      const route = await addRoute({ id, host, upstream });
      sendJson(res, { added: true, route }, 201);
    } catch (err) {
      return sendCaddyError(res, err);
    }
  }, SRC);

  // DELETE /api/caddy/routes/:id — remove a route by its @id
  router.delete('/caddy/routes/:id', async (req, res) => {
    if (req.user?.role !== 'admin') return sendError(res, 403, 'Admin only');
    const { id } = req.params;
    if (!id) return sendError(res, 400, 'route id is required');
    try {
      const result = await removeRoute(id);
      sendJson(res, { removed: true, ...result });
    } catch (err) {
      return sendCaddyError(res, err);
    }
  }, SRC);
}

/**
 * Translate a Caddy admin failure into a clear non-2xx hub response. The mutation
 * is never reported as successful when the admin API rejected or was unreachable.
 * @param {import('node:http').ServerResponse} res
 * @param {Error} err
 */
function sendCaddyError(res, err) {
  const detail = err instanceof CaddyAdminError ? err.message : `unexpected error: ${err.message}`;
  sendError(res, 502, `Caddy admin API error: ${detail}`);
}
