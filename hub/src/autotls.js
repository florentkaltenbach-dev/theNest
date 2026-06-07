// hub/src/autotls.js
//
// Derives Caddy auto-TLS routing from validated appendage route declarations and
// reconciles a hub-owned managed snippet (operator config outside the markers is
// never touched). Exports: deriveSites, generateCaddyConfig, reconcileCaddyText,
// reconcileAutoTls, checkAutoTls, isSafeLabel, isSafeDomain, isSafeHost,
// isSafePath. Depends: ./appendages.js, NEST_TLS_BASE_DOMAIN (falls back to
// NEST_DOMAIN), NEST_TLS_UPSTREAM_HOST, NEST_CADDY_SNIPPET env.

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadAppendages } from './appendages.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const NEST_ROOT = join(__dirname, '../..');
const DEFAULT_SNIPPET = join(NEST_ROOT, 'data/caddy/appendages.caddy');

// Managed region markers. Only the text between them is hub-owned; anything an
// operator writes outside the markers survives reconciliation untouched.
const BEGIN = '# >>> nest-auto-tls (managed — do not edit) >>>';
const END = '# <<< nest-auto-tls (managed) <<<';

// A single DNS label (appendage name) and a full domain. Both deliberately
// exclude whitespace and `{}` so a malicious declaration cannot break out of
// its Caddy site block and inject unrelated directives.
const LABEL_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const DOMAIN_RE = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i;
const PATH_RE = /^\/[A-Za-z0-9/_-]*$/;

/** @param {*} s @returns {boolean} valid single DNS label */
export function isSafeLabel(s) {
  return typeof s === 'string' && LABEL_RE.test(s);
}

/** @param {*} s @returns {boolean} valid fully-qualified domain, no injection chars */
export function isSafeDomain(s) {
  return typeof s === 'string' && s.length <= 253 && !/[\s{}]/.test(s) && DOMAIN_RE.test(s);
}

/** @param {*} s @returns {boolean} valid Caddy site host */
export function isSafeHost(s) {
  return isSafeDomain(s);
}

/** @param {*} s @returns {boolean} valid route path, no injection chars */
export function isSafePath(s) {
  return typeof s === 'string' && !/[\s{}]/.test(s) && PATH_RE.test(s);
}

/**
 * Reduce validated appendage defs to safe site descriptors; unsafe host/path/
 * port entries are excluded and recorded. opts: baseDomain, upstreamHost.
 * @param {Object[]} definitions @returns {{ sites: Object[], rejected: Object[] }}
 */
export function deriveSites(definitions, opts = {}) {
  // Base domain for minted hosts: explicit opt → NEST_TLS_BASE_DOMAIN → the
  // hub's own NEST_DOMAIN (so appendages land at <name>.<hub-fqdn>). Null = no
  // base configured → no auto-TLS hosts are generated.
  const baseDomain = opts.baseDomain ?? process.env.NEST_TLS_BASE_DOMAIN ?? process.env.NEST_DOMAIN ?? null;
  const upstream = opts.upstreamHost ?? process.env.NEST_TLS_UPSTREAM_HOST ?? '127.0.0.1';
  const sites = [];
  const rejected = [];
  for (const def of definitions || []) {
    const routes = Array.isArray(def?.routes) ? def.routes : [];
    if (routes.length === 0) continue;
    if (!isSafeLabel(def?.name)) { rejected.push({ name: def?.name ?? null, reason: 'unsafe appendage name' }); continue; }
    if (!baseDomain) continue; // no base domain configured → no auto-TLS host to mint
    if (!isSafeDomain(baseDomain)) { rejected.push({ name: def.name, reason: `unsafe base domain "${baseDomain}"` }); continue; }
    const host = `${def.name}.${baseDomain}`;
    if (!isSafeHost(host)) { rejected.push({ name: def.name, reason: `unsafe host "${host}"` }); continue; }
    let bad = null;
    const safeRoutes = [];
    for (const r of routes) {
      if (!isSafePath(r?.path)) { bad = `unsafe path "${r?.path}"`; break; }
      if (!Number.isInteger(r?.port) || r.port < 1 || r.port > 65535) { bad = `unsafe port "${r?.port}"`; break; }
      safeRoutes.push({ path: r.path, port: r.port });
    }
    if (bad) { rejected.push({ name: def.name, reason: bad }); continue; }
    safeRoutes.sort((a, b) => a.path.localeCompare(b.path) || a.port - b.port);
    sites.push({ name: def.name, host, upstream, routes: safeRoutes });
  }
  sites.sort((a, b) => a.host.localeCompare(b.host));
  return { sites, rejected };
}

function renderSite(s) {
  const lines = [`${s.host} {`];
  for (const r of s.routes) {
    if (r.path === '/') {
      lines.push(`\treverse_proxy ${s.upstream}:${r.port}`);
    } else {
      lines.push(`\thandle ${r.path}* {`);
      lines.push(`\t\treverse_proxy ${s.upstream}:${r.port}`);
      lines.push('\t}');
    }
  }
  lines.push('}');
  return lines.join('\n');
}

/**
 * Generate the managed Caddy block body. Deterministic (sites/routes sorted) so
 * identical input yields byte-identical output — the basis for idempotency.
 * @param {Object[]} definitions @returns {{ body, sites, rejected }}
 */
export function generateCaddyConfig(definitions, opts = {}) {
  const { sites, rejected } = deriveSites(definitions, opts);
  return { body: sites.map(renderSite).join('\n'), sites, rejected };
}

/**
 * Splice the managed block (carrying `body`) into `existing`: replaces a marked
 * region in place else appends; text outside markers preserved. Idempotent.
 * @param {string} existing @param {string} body @returns {string}
 */
export function reconcileCaddyText(existing, body) {
  const block = `${BEGIN}\n${body ? body + '\n' : ''}${END}\n`;
  const b = existing.indexOf(BEGIN);
  const e = existing.indexOf(END);
  if (b !== -1 && e !== -1 && e > b) {
    const before = existing.slice(0, b);
    const after = existing.slice(e + END.length).replace(/^\n/, '');
    return before + block + after;
  }
  if (existing.length === 0) return block;
  return existing + (existing.endsWith('\n') ? '' : '\n') + '\n' + block;
}

function extractBlock(text) {
  const b = text.indexOf(BEGIN);
  const e = text.indexOf(END);
  if (b === -1 || e === -1 || e < b) return null;
  return text.slice(b + BEGIN.length, e).replace(/^\n/, '').replace(/\n$/, '');
}

function snippetPath(opts = {}) {
  return opts.path || process.env.NEST_CADDY_SNIPPET || DEFAULT_SNIPPET;
}

/**
 * Regenerate the snippet from current declarations; write only if the managed
 * block changed. Operator config outside the markers is preserved.
 * @param {Object} [opts] baseDomain, upstreamHost, path @returns {Object} result
 */
export function reconcileAutoTls(opts = {}) {
  const { definitions } = loadAppendages();
  const { body, sites, rejected } = generateCaddyConfig(definitions, opts);
  const path = snippetPath(opts);
  let existing = '';
  try { existing = readFileSync(path, 'utf-8'); } catch {}
  const next = reconcileCaddyText(existing, body);
  let changed = false;
  if (next !== existing) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, next);
    changed = true;
  }
  return { changed, path, body, sites, rejected };
}

/**
 * Convention check: active snippet must match what current route declarations
 * generate; fails when missing or stale.
 * @param {Object} [opts] @returns {{ id, pass, status, detail }}
 */
export function checkAutoTls(opts = {}) {
  const { definitions } = loadAppendages();
  const { body, rejected } = generateCaddyConfig(definitions, opts);
  const path = snippetPath(opts);
  let active = null;
  try { active = extractBlock(readFileSync(path, 'utf-8')); } catch {}
  let pass, detail;
  if (active === null) {
    pass = body === '';
    detail = pass ? 'No appendage routes declared; no auto-TLS config required'
                  : `Auto-TLS config missing at ${path} for declared appendage routes`;
  } else if (active === body) {
    pass = true;
    detail = body === '' ? 'No appendage routes; managed block present and empty'
                         : 'Auto-TLS config up to date for declared appendage routes';
  } else {
    pass = false;
    detail = `Auto-TLS config at ${path} is stale; re-run reconciliation`;
  }
  if (rejected.length) detail += ` (rejected: ${rejected.map((r) => r.name).join(', ')})`;
  return { id: 'appendageAutoTls', pass, status: pass ? 'pass' : 'fail', detail };
}
