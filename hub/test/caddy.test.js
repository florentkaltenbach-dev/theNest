// hub/test/caddy.test.js
//
// Integration boundary tests for the Caddy admin-API route client and the
// /api/caddy/routes hub endpoints. Runs against an in-process mock admin server
// (no real Caddy needed). Exercise: add appears in config, remove makes it
// absent, admin failures surface as non-2xx without reporting success.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

import {
  addRoute, removeRoute, getConfig, buildReverseProxyRoute,
  isDynamicRoutingConfigured, CaddyAdminError,
} from '../src/caddy.js';
import { caddyRoutes } from '../src/routes/caddy.js';
import { scanNest } from '../src/nest.js';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const NEST_ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');

// ── Mock Caddy admin server ────────────────────────────
// Implements just enough of the admin API: POST .../routes appends, DELETE
// /id/:id removes by @id, GET /config/ returns the live config. `failStatus`
// makes every mutation return that status to simulate admin failures.

function startMockCaddy({ failStatus = null } = {}) {
  const state = { routes: [] };
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const url = req.url;
      if (failStatus) {
        res.writeHead(failStatus, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'simulated admin failure' }));
      }
      if (req.method === 'POST' && /\/config\/apps\/http\/servers\/[^/]+\/routes$/.test(url)) {
        state.routes.push(JSON.parse(body || '{}'));
        res.writeHead(200); return res.end();
      }
      if (req.method === 'DELETE' && url.startsWith('/id/')) {
        const id = decodeURIComponent(url.slice('/id/'.length));
        const before = state.routes.length;
        state.routes = state.routes.filter((r) => r['@id'] !== id);
        res.writeHead(state.routes.length < before ? 200 : 404); return res.end();
      }
      if (req.method === 'GET' && url.startsWith('/config/')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ apps: { http: { servers: { srv0: { routes: state.routes } } } } }));
      }
      res.writeHead(404); res.end();
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, state, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

// ── client layer ───────────────────────────────────────

test('buildReverseProxyRoute produces a reverse_proxy route tagged with @id', () => {
  const route = buildReverseProxyRoute('demo', 'app.example.com', '127.0.0.1:8080');
  assert.equal(route['@id'], 'demo');
  assert.deepEqual(route.match, [{ host: ['app.example.com'] }]);
  assert.equal(route.handle[0].handler, 'reverse_proxy');
  assert.equal(route.handle[0].upstreams[0].dial, '127.0.0.1:8080');
});

test('addRoute then removeRoute: route appears in active config, then is absent', async () => {
  const mock = await startMockCaddy();
  try {
    await addRoute(
      { id: 'demo', host: 'app.example.com', upstream: '127.0.0.1:8080' },
      { adminUrl: mock.baseUrl, server: 'srv0' },
    );

    const cfg = await getConfig({ adminUrl: mock.baseUrl });
    const handlers = [];
    JSON.stringify(cfg, (k, v) => { if (v && v.handler) handlers.push(v.handler); return v; });
    assert.ok(handlers.includes('reverse_proxy'), 'reverse_proxy handler present after add');
    assert.equal(mock.state.routes.length, 1);

    await removeRoute('demo', { adminUrl: mock.baseUrl });
    assert.equal(mock.state.routes.length, 0, 'route absent after remove');
  } finally {
    mock.server.close();
  }
});

test('addRoute throws CaddyAdminError (with status) on a non-2xx admin response', async () => {
  const mock = await startMockCaddy({ failStatus: 500 });
  try {
    await assert.rejects(
      () => addRoute({ id: 'x', host: 'h', upstream: 'u' }, { adminUrl: mock.baseUrl }),
      (err) => err instanceof CaddyAdminError && err.status === 500,
    );
    assert.equal(mock.state.routes.length, 0, 'no route recorded on failure');
  } finally {
    mock.server.close();
  }
});

test('removeRoute throws CaddyAdminError when the admin endpoint is unreachable', async () => {
  // Port 1 is reserved/unbindable — connection will be refused.
  await assert.rejects(
    () => removeRoute('demo', { adminUrl: 'http://127.0.0.1:1' }),
    (err) => err instanceof CaddyAdminError && err.status === null,
  );
});

test('isDynamicRoutingConfigured reflects the CADDY_ADMIN_URL env var', () => {
  const prev = process.env.CADDY_ADMIN_URL;
  try {
    delete process.env.CADDY_ADMIN_URL;
    assert.equal(isDynamicRoutingConfigured(), false);
    process.env.CADDY_ADMIN_URL = 'http://localhost:2019';
    assert.equal(isDynamicRoutingConfigured(), true);
  } finally {
    if (prev === undefined) delete process.env.CADDY_ADMIN_URL;
    else process.env.CADDY_ADMIN_URL = prev;
  }
});

// ── route (hub endpoint) layer ─────────────────────────

function captureRouter() {
  const handlers = {};
  return {
    post: (p, h) => { handlers[`POST ${p}`] = h; },
    delete: (p, h) => { handlers[`DELETE ${p}`] = h; },
    handlers,
  };
}

function fakeRes() {
  return {
    statusCode: 200,
    body: null,
    writableEnded: false,
    setHeader() {},
    writeHead(status) { this.statusCode = status; return this; },
    end(body) { this.body = body ? JSON.parse(body) : null; this.writableEnded = true; },
  };
}

test('POST /caddy/routes returns 201 and reports success on a healthy admin', async () => {
  const mock = await startMockCaddy();
  const prev = process.env.CADDY_ADMIN_URL;
  process.env.CADDY_ADMIN_URL = mock.baseUrl;
  try {
    const r = captureRouter();
    caddyRoutes(r);
    const req = { user: { role: 'admin' }, body: { id: 'demo', host: 'h.example.com', upstream: '127.0.0.1:9000' } };
    const res = fakeRes();
    await r.handlers['POST /caddy/routes'](req, res);
    assert.equal(res.statusCode, 201);
    assert.equal(res.body.added, true);
    assert.equal(mock.state.routes.length, 1);
  } finally {
    mock.server.close();
    if (prev === undefined) delete process.env.CADDY_ADMIN_URL; else process.env.CADDY_ADMIN_URL = prev;
  }
});

test('POST /caddy/routes returns a non-2xx and does NOT report success when admin fails', async () => {
  const mock = await startMockCaddy({ failStatus: 500 });
  const prev = process.env.CADDY_ADMIN_URL;
  process.env.CADDY_ADMIN_URL = mock.baseUrl;
  try {
    const r = captureRouter();
    caddyRoutes(r);
    const req = { user: { role: 'admin' }, body: { id: 'demo', host: 'h.example.com', upstream: '127.0.0.1:9000' } };
    const res = fakeRes();
    await r.handlers['POST /caddy/routes'](req, res);
    assert.ok(res.statusCode >= 400, `expected non-2xx, got ${res.statusCode}`);
    assert.notEqual(res.body?.added, true, 'must not report the route as added on failure');
    assert.ok(res.body?.error, 'error message present');
  } finally {
    mock.server.close();
    if (prev === undefined) delete process.env.CADDY_ADMIN_URL; else process.env.CADDY_ADMIN_URL = prev;
  }
});

test('caddy endpoints reject non-admin callers with 403', async () => {
  const r = captureRouter();
  caddyRoutes(r);
  const res = fakeRes();
  await r.handlers['POST /caddy/routes']({ user: { role: 'member' }, body: {} }, res);
  assert.equal(res.statusCode, 403);

  const res2 = fakeRes();
  await r.handlers['DELETE /caddy/routes/:id']({ user: { role: 'member' }, params: { id: 'x' } }, res2);
  assert.equal(res2.statusCode, 403);
});

test('POST /caddy/routes validates required fields with 400', async () => {
  const r = captureRouter();
  caddyRoutes(r);
  const res = fakeRes();
  await r.handlers['POST /caddy/routes']({ user: { role: 'admin' }, body: { id: 'only-id' } }, res);
  assert.equal(res.statusCode, 400);
});

// ── conventions audit ──────────────────────────────────

test('conventions health includes a dynamic Caddy routing check, passing when configured', async () => {
  const prev = process.env.CADDY_ADMIN_URL;
  process.env.CADDY_ADMIN_URL = 'http://localhost:2019';
  try {
    const state = await scanNest(NEST_ROOT, { pages: [] });
    const check = state.conventions.checks.find((c) =>
      /caddy|dynamic route/i.test(c.id || '') || /caddy|dynamic route/i.test(c.name || ''));
    assert.ok(check, 'a dynamic Caddy routing convention check exists');
    assert.equal(check.pass, true, 'check passes when client + endpoints + CADDY_ADMIN_URL are present');
  } finally {
    if (prev === undefined) delete process.env.CADDY_ADMIN_URL; else process.env.CADDY_ADMIN_URL = prev;
  }
});
