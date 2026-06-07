// hub/static/hetzner.js
//
// Client-side Hetzner Cloud API. The browser holds the provider token and
// calls api.hetzner.cloud directly — the hub never sees the token.
// Exports: HETZNER_API, getToken, setToken, clearToken, hetznerHeaders,
// mapServer, hetznerRequest, listServers, getServer, getServerMetrics, serverAction.

export const HETZNER_API = "https://api.hetzner.cloud/v1";
const TOKEN_KEY = "hetzner_token";

/** @returns {string|null} the provider token from browser storage, or null. */
export function getToken() {
  return typeof localStorage === "undefined" ? null : localStorage.getItem(TOKEN_KEY);
}

/** @param {string} token - provider token to persist in browser storage. */
export function setToken(token) {
  if (typeof localStorage !== "undefined") localStorage.setItem(TOKEN_KEY, token);
}

/** Remove the stored provider token. */
export function clearToken() {
  if (typeof localStorage !== "undefined") localStorage.removeItem(TOKEN_KEY);
}

/**
 * @param {string} token - provider token
 * @param {boolean} [json=false] - add a JSON Content-Type header
 * @returns {Object} request headers for the Hetzner API
 */
export function hetznerHeaders(token, json = false) {
  const h = { Authorization: `Bearer ${token}` };
  if (json) h["Content-Type"] = "application/json";
  return h;
}

/**
 * Flatten a raw Hetzner server object into the shape the UI renders.
 * @param {Object} s - raw Hetzner server
 * @returns {Object} UI server model
 */
export function mapServer(s) {
  return {
    id: s.id,
    name: s.name,
    status: s.status,
    ip: s.public_net.ipv4?.ip ?? null,
    ipv6: s.public_net.ipv6?.ip ?? null,
    type: s.server_type.name,
    typeDescription: s.server_type.description,
    cores: s.server_type.cores,
    memory: s.server_type.memory,
    disk: s.server_type.disk,
    location: `${s.datacenter.location.city}, ${s.datacenter.location.country}`,
    datacenter: s.datacenter.name,
    image: s.image?.description ?? "Unknown",
    created: s.created,
    inTraffic: s.ingoing_traffic,
    outTraffic: s.outgoing_traffic,
    includedTraffic: s.included_traffic,
    rescue: s.rescue_enabled,
    backups: !!s.backup_window,
    labels: s.labels,
  };
}

/**
 * Make a request straight to api.hetzner.cloud with the provider token.
 * The token is attached only here, so it never travels through the hub.
 * @param {string} path - path under the Hetzner API root (e.g. "/servers")
 * @param {{ method?: string, body?: Object, token?: string, fetchImpl?: Function }} [opts]
 * @returns {Promise<Object>} parsed JSON body
 */
export async function hetznerRequest(path, opts = {}) {
  const { method = "GET", body, token = getToken(), fetchImpl = fetch } = opts;
  if (!token) throw new Error("Hetzner API token not configured");

  const res = await fetchImpl(`${HETZNER_API}${path}`, {
    method,
    headers: hetznerHeaders(token, body !== undefined),
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error?.message || `Hetzner API error ${res.status}`);
  return data;
}

/**
 * @param {Object} [opts] - forwarded to hetznerRequest
 * @returns {Promise<Object[]>} UI server models
 */
export async function listServers(opts) {
  const data = await hetznerRequest("/servers", opts);
  return (data.servers || []).map(mapServer);
}

/**
 * @param {string|number} id - server id
 * @param {Object} [opts] - forwarded to hetznerRequest
 * @returns {Promise<{server: Object, metrics: Object|null}>}
 */
export async function getServer(id, opts) {
  const start = new Date(Date.now() - 3600000).toISOString();
  const end = new Date().toISOString();
  const [serverData, metricsData] = await Promise.all([
    hetznerRequest(`/servers/${id}`, opts),
    hetznerRequest(
      `/servers/${id}/metrics?type=cpu,disk,network&start=${start}&end=${end}`,
      opts
    ).catch(() => null),
  ]);
  return { server: mapServer(serverData.server), metrics: metricsData?.metrics ?? null };
}

/**
 * @param {string|number} id - server id
 * @param {string} type - metric types (e.g. "cpu,disk,network")
 * @param {string} start - ISO start time
 * @param {string} end - ISO end time
 * @param {Object} [opts] - forwarded to hetznerRequest
 * @returns {Promise<Object>} Hetzner metrics object
 */
export async function getServerMetrics(id, type, start, end, opts) {
  const q = `type=${encodeURIComponent(type)}&start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`;
  const data = await hetznerRequest(`/servers/${id}/metrics?${q}`, opts);
  return data.metrics;
}

/**
 * Run a power action (reboot, shutdown, poweron, reset) on a server.
 * @param {string|number} id - server id
 * @param {string} action - one of reboot|shutdown|poweron|reset
 * @param {Object} [opts] - forwarded to hetznerRequest
 * @returns {Promise<Object>} Hetzner action object
 */
export async function serverAction(id, action, opts) {
  const data = await hetznerRequest(`/servers/${id}/actions/${action}`, { ...opts, method: "POST" });
  return data.action;
}
