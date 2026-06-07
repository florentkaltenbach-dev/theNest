// hub/test/autotls.test.js
//
// Tests for auto-TLS Caddy config derivation, safe reconciliation, and the
// conventions self-audit. Run: `node --test`. Depends: ../src/autotls.js.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// loadAppendages() reads NEST_APPENDAGES_DIR at module-load time, so the env
// must be set before autotls.js (which imports appendages.js) is imported.
const APPDIR = mkdtempSync(join(tmpdir(), 'nest-app-'));
const SNIPDIR = mkdtempSync(join(tmpdir(), 'nest-caddy-'));
process.env.NEST_APPENDAGES_DIR = APPDIR;
process.env.NEST_TLS_BASE_DOMAIN = 'example.com';

const {
  deriveSites, generateCaddyConfig, reconcileCaddyText, reconcileAutoTls,
  checkAutoTls, isSafeHost, isSafePath, isSafeLabel, isSafeDomain,
} = await import('../src/autotls.js');

const BASE = { baseDomain: 'example.com', upstreamHost: '127.0.0.1' };

function clearAppdir() {
  for (const f of readdirSync(APPDIR)) rmSync(join(APPDIR, f));
}

function writeAppendage(name, routes) {
  writeFileSync(join(APPDIR, `${name}.json`), JSON.stringify({
    name, version: '1.0.0', description: 'test appendage', category: 'service',
    container: { image: 'nginx:alpine' }, routes,
  }));
}

// ── Pure generation ──────────────────────────────────────

test('generateCaddyConfig renders a site block per appendage with routes', () => {
  const defs = [{ name: 'gitea', routes: [{ path: '/git', port: 3002 }] }];
  const { body, sites } = generateCaddyConfig(defs, BASE);
  assert.equal(sites.length, 1);
  assert.match(body, /gitea\.example\.com \{/);
  assert.match(body, /handle \/git\* \{/);
  assert.match(body, /reverse_proxy 127\.0\.0\.1:3002/);
});

test('root path "/" uses a bare reverse_proxy (no handle wrapper)', () => {
  const { body } = generateCaddyConfig([{ name: 'web', routes: [{ path: '/', port: 8080 }] }], BASE);
  assert.match(body, /web\.example\.com \{\n\treverse_proxy 127\.0\.0\.1:8080\n\}/);
  assert.doesNotMatch(body, /handle/);
});

test('output is deterministic and sorted by host', () => {
  const defs = [
    { name: 'zeta', routes: [{ path: '/', port: 1 }] },
    { name: 'alpha', routes: [{ path: '/', port: 2 }] },
  ];
  const a = generateCaddyConfig(defs, BASE).body;
  const b = generateCaddyConfig([...defs].reverse(), BASE).body;
  assert.equal(a, b);
  assert.ok(a.indexOf('alpha.example.com') < a.indexOf('zeta.example.com'));
});

test('appendages without routes produce no config', () => {
  const { body, sites } = generateCaddyConfig([{ name: 'noroutes' }], BASE);
  assert.equal(body, '');
  assert.equal(sites.length, 0);
});

// ── Safety / validation ──────────────────────────────────

test('safety predicates reject injection and malformed values', () => {
  assert.ok(isSafeHost('gitea.example.com'));
  assert.ok(!isSafeHost('evil.example.com { } injected'));
  assert.ok(!isSafeHost('no-tld'));
  assert.ok(isSafePath('/git'));
  assert.ok(!isSafePath('/git { reverse_proxy evil:80 }'));
  assert.ok(!isSafePath('relative'));
  assert.ok(isSafeLabel('gitea'));
  assert.ok(!isSafeLabel('Gitea'));
  assert.ok(isSafeDomain('a.b.example.com'));
  assert.ok(!isSafeDomain('bad domain.com'));
});

test('deriveSites rejects unsafe host, path, and port; excludes them from output', () => {
  const defs = [
    { name: 'good', routes: [{ path: '/ok', port: 80 }] },
    { name: 'BadName', routes: [{ path: '/x', port: 80 }] },
    { name: 'badpath', routes: [{ path: '/x { }', port: 80 }] },
    { name: 'badport', routes: [{ path: '/x', port: 99999 }] },
  ];
  const { sites, rejected } = deriveSites(defs, BASE);
  assert.deepEqual(sites.map((s) => s.name), ['good']);
  assert.equal(rejected.length, 3);
});

test('an unsafe base domain rejects all sites and never reaches output', () => {
  const { sites, rejected, body } = generateCaddyConfig(
    [{ name: 'web', routes: [{ path: '/', port: 80 }] }],
    { baseDomain: 'evil.com { }' },
  ) ;
  assert.equal(sites.length, 0);
  assert.equal(body, '');
  assert.equal(rejected.length, 1);
});

// ── reconcileCaddyText: preserve operator config, idempotent ─────────────

test('reconcileCaddyText preserves operator config outside the markers', () => {
  const operator = 'nest.example.com {\n\treverse_proxy 127.0.0.1:3000\n}\n';
  const out = reconcileCaddyText(operator, 'web.example.com {\n\treverse_proxy 127.0.0.1:80\n}');
  assert.ok(out.startsWith(operator), 'operator block preserved at the top');
  assert.match(out, /web\.example\.com/);
});

test('reconcileCaddyText is idempotent', () => {
  const body = 'web.example.com {\n\treverse_proxy 127.0.0.1:80\n}';
  const once = reconcileCaddyText('operator {\n}\n', body);
  const twice = reconcileCaddyText(once, body);
  assert.equal(once, twice);
});

test('reconcileCaddyText replaces a stale managed block in place', () => {
  const first = reconcileCaddyText('op {\n}\n', 'a.example.com {\n\treverse_proxy 127.0.0.1:1\n}');
  const second = reconcileCaddyText(first, 'a.example.com {\n\treverse_proxy 127.0.0.1:2\n}');
  assert.match(second, /127\.0\.0\.1:2/);
  assert.doesNotMatch(second, /127\.0\.0\.1:1/);
  assert.ok(second.startsWith('op {\n}\n'));
});

// ── reconcileAutoTls: create / change / remove a declaration (AC1) ────────

test('create, change, and remove a route declaration reconciles idempotently', () => {
  const path = join(SNIPDIR, 'create.caddy');
  clearAppdir();

  // create
  writeAppendage('gitea', [{ path: '/git', port: 3002 }]);
  let r = reconcileAutoTls({ ...BASE, path });
  assert.equal(r.changed, true);
  assert.match(readFileSync(path, 'utf-8'), /gitea\.example\.com/);

  // idempotent: second reconcile with no declaration change writes nothing
  r = reconcileAutoTls({ ...BASE, path });
  assert.equal(r.changed, false);

  // change
  writeAppendage('gitea', [{ path: '/git', port: 4002 }]);
  r = reconcileAutoTls({ ...BASE, path });
  assert.equal(r.changed, true);
  assert.match(readFileSync(path, 'utf-8'), /127\.0\.0\.1:4002/);

  // remove
  clearAppdir();
  r = reconcileAutoTls({ ...BASE, path });
  assert.equal(r.changed, true);
  assert.doesNotMatch(readFileSync(path, 'utf-8'), /gitea/);
});

// ── checkAutoTls: conventions self-audit (AC2) ───────────────────────────

test('checkAutoTls passes when the snippet matches current declarations', () => {
  const path = join(SNIPDIR, 'check-ok.caddy');
  clearAppdir();
  writeAppendage('web', [{ path: '/', port: 8080 }]);
  reconcileAutoTls({ ...BASE, path });
  const c = checkAutoTls({ ...BASE, path });
  assert.equal(c.pass, true);
  assert.equal(c.status, 'pass');
  assert.match(c.id, /tls/i);
});

test('checkAutoTls fails when the snippet is missing for declared routes', () => {
  const path = join(SNIPDIR, 'check-missing.caddy');
  clearAppdir();
  writeAppendage('web', [{ path: '/', port: 8080 }]);
  assert.equal(existsSync(path), false);
  const c = checkAutoTls({ ...BASE, path });
  assert.equal(c.pass, false);
  assert.equal(c.status, 'fail');
});

test('checkAutoTls fails when the active snippet is stale', () => {
  const path = join(SNIPDIR, 'check-stale.caddy');
  clearAppdir();
  writeAppendage('web', [{ path: '/', port: 8080 }]);
  reconcileAutoTls({ ...BASE, path });
  writeAppendage('web', [{ path: '/', port: 9090 }]); // declaration drifts past the snippet
  const c = checkAutoTls({ ...BASE, path });
  assert.equal(c.pass, false);
});

test('checkAutoTls passes when there are no declared routes', () => {
  const path = join(SNIPDIR, 'check-empty.caddy');
  clearAppdir();
  const c = checkAutoTls({ ...BASE, path });
  assert.equal(c.pass, true);
});
