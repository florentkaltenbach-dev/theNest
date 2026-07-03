// hub/src/routes/kanban.js
//
// Auth-gated HTTP proxy /api/kanban/* → nest-kanban service (127.0.0.1:3100). Exports: kanbanRoutes(router). Depends: HUB_KANBAN_UPSTREAM_HOST/PORT env

import { request as httpRequest } from 'node:http';
import { sendError } from '../server.js';

const UPSTREAM_HOST = process.env.HUB_KANBAN_UPSTREAM_HOST || '127.0.0.1';
const UPSTREAM_PORT = parseInt(process.env.HUB_KANBAN_UPSTREAM_PORT || '3100', 10);

/** Map /api/kanban/... (query included) to the upstream path. @param {string} url */
function upstreamPath(url = '/') {
  const suffix = url.slice('/api/kanban'.length) || '/';
  return suffix.startsWith('/') ? suffix : `/${suffix}`;
}

/** Register the kanban proxy on the /api-prefixed router. @param {Object} router */
export function kanbanRoutes(router) {
  router.all('/kanban', proxyKanban, 'kanban');
  router.all('/kanban/*', proxyKanban, 'kanban');
}

/** @param {import('node:http').IncomingMessage} req @param {import('node:http').ServerResponse} res */
async function proxyKanban(req, res) {
  // authMiddleware already rejects unauthenticated /api/* calls; hard-check anyway
  // because the upstream kanban service has no auth of its own.
  if (!req.user) return sendError(res, 401, 'Unauthorized');

  // The hub's global middleware already consumed and parsed the JSON body,
  // so re-serialize req.body instead of piping the request stream.
  const body = req.method === 'GET' || req.method === 'HEAD' ? null : JSON.stringify(req.body ?? {});
  const upstreamReq = httpRequest({
    host: UPSTREAM_HOST,
    port: UPSTREAM_PORT,
    method: req.method,
    path: upstreamPath(req.url),
    headers: body === null ? {} : {
      'content-type': 'application/json',
      'content-length': Buffer.byteLength(body),
    },
  }, (upstreamRes) => {
    res.writeHead(upstreamRes.statusCode || 502, upstreamRes.headers);
    upstreamRes.pipe(res);
  });

  upstreamReq.on('error', (err) => {
    console.error('Kanban proxy error:', err.message);
    if (!res.writableEnded) sendError(res, 503, 'kanban service down');
  });

  upstreamReq.end(body ?? undefined);
}
