// hub/src/caddy.js
//
// Caddy admin API client. Dynamic route add/remove without editing a static Caddyfile.
// Exports: caddyAdminUrl, caddyServerName, isDynamicRoutingConfigured, buildReverseProxyRoute,
//          addRoute, removeRoute, getConfig, CaddyAdminError. Depends: CADDY_ADMIN_URL, CADDY_SERVER env vars, global fetch.

const DEFAULT_ADMIN_URL = 'http://localhost:2019';
const DEFAULT_SERVER = 'srv0';

/** Error from a non-2xx Caddy admin API response (or an unreachable admin endpoint). */
export class CaddyAdminError extends Error {
  /**
   * @param {string} message
   * @param {number|null} status - upstream HTTP status, or null if the request never completed
   * @param {string} [body] - upstream response body, for diagnostics
   */
  constructor(message, status = null, body = '') {
    super(message);
    this.name = 'CaddyAdminError';
    this.status = status;
    this.body = body;
  }
}

/** @returns {string} Caddy admin base URL (env CADDY_ADMIN_URL or the well-known default), no trailing slash. */
export function caddyAdminUrl() {
  return (process.env.CADDY_ADMIN_URL || DEFAULT_ADMIN_URL).replace(/\/+$/, '');
}

/** @returns {string} Caddy server name to target (env CADDY_SERVER or Caddy's default 'srv0'). */
export function caddyServerName() {
  return process.env.CADDY_SERVER || DEFAULT_SERVER;
}

/** @returns {boolean} Whether the admin API base URL is supplied outside source code (env var set). */
export function isDynamicRoutingConfigured() {
  return Boolean(process.env.CADDY_ADMIN_URL);
}

/**
 * Build a Caddy reverse_proxy route object tagged with a stable @id for later removal.
 * @param {string} id - unique route identifier (becomes Caddy's @id handle)
 * @param {string} host - request host to match (e.g. "app.example.com")
 * @param {string} upstream - dial address (e.g. "127.0.0.1:8080")
 * @returns {Object} Caddy route config
 */
export function buildReverseProxyRoute(id, host, upstream) {
  return {
    '@id': id,
    match: [{ host: [host] }],
    handle: [{ handler: 'reverse_proxy', upstreams: [{ dial: upstream }] }],
  };
}

/**
 * Append a reverse_proxy route to Caddy's active config via the admin API.
 * @param {{ id: string, host: string, upstream: string }} spec
 * @param {{ adminUrl?: string, server?: string }} [opts]
 * @returns {Promise<Object>} the route object that was added
 * @throws {CaddyAdminError} on any non-2xx response or unreachable admin endpoint
 */
export async function addRoute({ id, host, upstream }, opts = {}) {
  const base = (opts.adminUrl || caddyAdminUrl()).replace(/\/+$/, '');
  const server = opts.server || caddyServerName();
  const route = buildReverseProxyRoute(id, host, upstream);
  const url = `${base}/config/apps/http/servers/${encodeURIComponent(server)}/routes`;
  const res = await request(url, { method: 'POST', body: JSON.stringify(route) });
  await assertOk(res, `POST ${url}`);
  return route;
}

/**
 * Remove a previously added route by its @id via the admin API.
 * @param {string} id - the @id used when the route was added
 * @param {{ adminUrl?: string }} [opts]
 * @returns {Promise<{ removed: string }>}
 * @throws {CaddyAdminError} on any non-2xx response or unreachable admin endpoint
 */
export async function removeRoute(id, opts = {}) {
  const base = (opts.adminUrl || caddyAdminUrl()).replace(/\/+$/, '');
  const url = `${base}/id/${encodeURIComponent(id)}`;
  const res = await request(url, { method: 'DELETE' });
  await assertOk(res, `DELETE ${url}`);
  return { removed: id };
}

/**
 * Fetch Caddy's active JSON config (or a subpath).
 * @param {{ adminUrl?: string, path?: string }} [opts] - path defaults to "/config/"
 * @returns {Promise<Object>} parsed config
 * @throws {CaddyAdminError} on any non-2xx response or unreachable admin endpoint
 */
export async function getConfig(opts = {}) {
  const base = (opts.adminUrl || caddyAdminUrl()).replace(/\/+$/, '');
  const url = `${base}${opts.path || '/config/'}`;
  const res = await request(url, { method: 'GET' });
  await assertOk(res, `GET ${url}`);
  return res.json();
}

// ── internals ──────────────────────────────────────────

async function request(url, init) {
  try {
    // Caddy's admin API enforces an Origin check on mutating requests. Node's
    // fetch sends an empty Origin on POST/DELETE, which Caddy rejects (403), so
    // set Origin to the admin endpoint itself (an always-allowed loopback origin).
    return await fetch(url, {
      ...init,
      headers: { 'Content-Type': 'application/json', Origin: new URL(url).origin, ...(init.headers || {}) },
    });
  } catch (err) {
    // Network-level failure (admin endpoint down): surface as a CaddyAdminError too.
    throw new CaddyAdminError(`Caddy admin unreachable: ${err.message}`, null);
  }
}

async function assertOk(res, what) {
  if (res.ok) return;
  const body = await res.text().catch(() => '');
  throw new CaddyAdminError(`Caddy admin ${what} failed: ${res.status}`, res.status, body);
}
