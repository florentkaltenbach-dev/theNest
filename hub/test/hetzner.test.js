// hub/test/hetzner.test.js
//
// Verifies the client Hetzner module calls api.hetzner.cloud directly and
// sends the provider token only to that host (E6). Run: node --test
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  HETZNER_API,
  hetznerHeaders,
  mapServer,
  hetznerRequest,
  listServers,
  serverAction,
} from "../static/hetzner.js";

const TOKEN = "test-provider-token";

/** Build a fake fetch that records calls and replies with `payload`. */
function recordingFetch(payload = {}, ok = true, status = 200) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, init });
    return { ok, status, json: async () => payload };
  };
  return { fetchImpl, calls };
}

const RAW_SERVER = {
  id: 42,
  name: "web-1",
  status: "running",
  public_net: { ipv4: { ip: "1.2.3.4" }, ipv6: { ip: "::1" } },
  server_type: { name: "cx22", description: "CX22", cores: 2, memory: 4, disk: 40 },
  datacenter: { name: "fsn1-dc14", location: { city: "Falkenstein", country: "DE" } },
  image: { description: "Ubuntu 24.04" },
  created: "2026-01-01T00:00:00Z",
  labels: {},
};

test("base URL targets api.hetzner.cloud", () => {
  assert.equal(HETZNER_API, "https://api.hetzner.cloud/v1");
});

test("hetznerHeaders carries the token as a Bearer credential", () => {
  const h = hetznerHeaders(TOKEN, true);
  assert.equal(h.Authorization, `Bearer ${TOKEN}`);
  assert.equal(h["Content-Type"], "application/json");
});

test("hetznerRequest hits api.hetzner.cloud directly with the token", async () => {
  const { fetchImpl, calls } = recordingFetch({ ok: true });
  await hetznerRequest("/servers", { token: TOKEN, fetchImpl });

  assert.equal(calls.length, 1);
  const { url, init } = calls[0];
  assert.equal(url, "https://api.hetzner.cloud/v1/servers");
  assert.ok(url.startsWith("https://api.hetzner.cloud/"), "request must go to Hetzner host");
  assert.equal(init.headers.Authorization, `Bearer ${TOKEN}`);
});

test("the provider token is only ever sent to api.hetzner.cloud", async () => {
  const { fetchImpl, calls } = recordingFetch({ servers: [RAW_SERVER] });
  await listServers({ token: TOKEN, fetchImpl });
  await serverAction(42, "reboot", { token: TOKEN, fetchImpl });

  assert.ok(calls.length >= 2);
  for (const { url, init } of calls) {
    if (init.headers?.Authorization) {
      assert.ok(
        new URL(url).host === "api.hetzner.cloud",
        `token leaked to non-Hetzner host: ${url}`
      );
    }
  }
});

test("listServers maps raw Hetzner servers and requests /servers", async () => {
  const { fetchImpl, calls } = recordingFetch({ servers: [RAW_SERVER] });
  const servers = await listServers({ token: TOKEN, fetchImpl });

  assert.equal(calls[0].url, "https://api.hetzner.cloud/v1/servers");
  assert.equal(servers.length, 1);
  assert.deepEqual(
    { id: servers[0].id, name: servers[0].name, ip: servers[0].ip, type: servers[0].type },
    { id: 42, name: "web-1", ip: "1.2.3.4", type: "cx22" }
  );
});

test("serverAction POSTs to the action endpoint", async () => {
  const { fetchImpl, calls } = recordingFetch({ action: { id: 7, status: "running" } });
  const action = await serverAction(42, "reboot", { token: TOKEN, fetchImpl });

  assert.equal(calls[0].url, "https://api.hetzner.cloud/v1/servers/42/actions/reboot");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(action.id, 7);
});

test("requests fail fast when no token is configured", async () => {
  const { fetchImpl } = recordingFetch();
  await assert.rejects(() => hetznerRequest("/servers", { token: null, fetchImpl }), /token not configured/);
});

test("mapServer flattens nested Hetzner fields", () => {
  const m = mapServer(RAW_SERVER);
  assert.equal(m.ipv6, "::1");
  assert.equal(m.location, "Falkenstein, DE");
  assert.equal(m.image, "Ubuntu 24.04");
  assert.equal(m.cores, 2);
});
