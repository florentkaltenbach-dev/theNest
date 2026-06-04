// hub/src/index.js
//
// Main entry point. Wires router, auth middleware, WebSocket upgrade, page serving.
// Exports: nothing (entry point)
// Depends: node:http, ws, server.js, all route modules, HUB.md page table

import { createServer } from 'node:http';
import { existsSync, readFileSync, appendFileSync, statSync, renameSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';

import {
  createRouter, parseBody, sendJson, sendError, sendFile,
  signJwt, verifyJwt, handleCors, corsHeaders, parseQuery,
} from './server.js';

import { healthRoutes } from './routes/health.js';
import { serverRoutes } from './routes/servers.js';
import { authRoutes, loadTokens, saveTokens, hashToken, ensureJwtSecret } from './routes/auth.js';
import { webauthnRoutes } from './routes/webauthn.js';
import { scriptRoutes } from './routes/scripts.js';
import { secretRoutes } from './routes/secrets.js';
import { appendageRoutes } from './routes/appendages.js';
import { setupRoutes } from './routes/setup.js';
import { roadmapRoutes } from './routes/roadmap.js';
import { enhanceRoutes } from './routes/enhance.js';
import { deployRoutes } from './routes/deploy.js';
import { sessionRoutes } from './routes/sessions.js';
import { projectRoutes } from './routes/projects.js';
import { tokenRoutes } from './routes/tokens.js';
import { artifactRoutes } from './routes/artifacts.js';
import { canvasRoutes } from './routes/canvas.js';
import { observabilityRoutes } from './routes/observability.js';
import { hermesEvalRoutes } from './routes/hermesEval.js';
import { tokenHistoryRoutes } from './routes/tokenHistory.js';
import { mailRoutes } from './routes/mail.js';
import { pushRoutes } from './routes/push.js';
import { automationRoutes } from './routes/automation.js';
import { energyhackRoutes } from './routes/energyhack.js';
import { councilRoutes } from './routes/council.js';
import { routingRoutes } from './routes/routing.js';
import { keyRoutes } from './routes/keys.js';
import { caddyRoutes } from './routes/caddy.js';
import { webhookRoutes } from './routes/webhook.js';
import { startSshDiscovery } from './ssh-discovery.js';
import { startAlertWatchdog } from './alerts.js';
import { handleAgentWs, handleClientWs } from './ws/agentHandler.js';
import { createTerminalHandler } from './ws/terminal.js';
import { registerOpenClawProxy, handleOpenClawUpgrade } from './openclawProxy.js';
import { kanbanRoutes } from './routes/kanban.js';
import { registerHermesProxy, handleHermesUpgrade, isHermesProxyUrl } from './hermesProxy.js';
import { watchAppendages, handleAppendageHttp, handleAppendageUpgrade, isAppendageProxyUrl } from './appendageProxy.js';
import { scanNest, nestRoutes } from './nest.js';
import { reconcileAutoTls } from './autotls.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const STATIC_DIR = join(__dirname, '../static');
const XTERM_DIR = join(__dirname, '../node_modules/@xterm/xterm');
const NEST_ROOT = join(__dirname, '../..');

// ── JWT secret ──────────────────────────────────────────

const jwtSecret = ensureJwtSecret();
const jwt = {
  sign: (payload, expiresIn = '7d') => signJwt(payload, jwtSecret, expiresIn),
  verify: (token) => verifyJwt(token, jwtSecret),
};

// ── Parse HUB.md page table ─────────────────────────────

function parsePageTable() {
  const hubMdPath = join(NEST_ROOT, 'HUB.md');
  if (!existsSync(hubMdPath)) {
    console.warn('HUB.md not found — using fallback page table');
    return defaultPageTable();
  }

  try {
    const content = readFileSync(hubMdPath, 'utf-8');
    const pages = [];
    const lines = content.split('\n');
    let inPageTable = false;

    for (const line of lines) {
      // Detect start of page table (after "## 2. Pages" heading, look for table rows)
      if (line.startsWith('## 2.')) { inPageTable = true; continue; }
      if (inPageTable && line.startsWith('## ')) break; // next section

      if (!inPageTable) continue;
      // Parse markdown table row: | /path | file.html | Title | Topic | yes/no |
      const m = line.match(/^\|\s*`([^`]+)`\s*\|\s*`([^`]+)`\s*\|\s*([^|]+)\|\s*([^|]+)\|\s*(yes|no)\s*\|/);
      if (m) {
        const topic = m[4].trim();
        pages.push({
          path: m[1],
          file: m[2],
          title: m[3].trim(),
          topic: topic === '—' ? null : topic,
          auth: m[5] === 'yes',
        });
      }
    }

    if (pages.length > 0) {
      console.log(`Loaded ${pages.length} pages from HUB.md`);
      return pages;
    }
  } catch (e) {
    console.warn('Failed to parse HUB.md:', e.message);
  }

  return defaultPageTable();
}

function defaultPageTable() {
  return [
    { path: '/', file: 'index.html', title: 'Dashboard', topic: 'Live', auth: true },
    { path: '/servers', file: 'servers.html', title: 'Servers', topic: 'Live', auth: true },
    { path: '/observability', file: 'observability.html', title: 'Observability', topic: 'Live', auth: true },
    { path: '/journeys', file: 'journeys.html', title: 'Brood', topic: 'Live', auth: true },
    { path: '/terminal', file: 'terminal.html', title: 'Terminal', topic: 'Interact', auth: true },
    { path: '/tasks', file: 'tasks.html', title: 'Sessions', topic: 'Interact', auth: true },
    { path: '/scripts', file: 'scripts.html', title: 'Scripts', topic: 'Interact', auth: true },
    { path: '/sound', file: 'sound.html', title: 'Sound Lab', topic: 'Interact', auth: true },
    { path: '/inventory', file: 'inventory.html', title: 'Inventory Lab', topic: 'Interact', auth: true },
    { path: '/automation', file: 'automation.html', title: 'Auto Coder', topic: 'Interact', auth: true },
    { path: '/routing', file: 'routing.html', title: 'Agent Routing', topic: 'Interact', auth: true },
    { path: '/waves', file: 'waves.html', title: 'Waves', topic: 'Interact', auth: true },
    { path: '/nest', file: 'nest.html', title: 'Nest Explorer', topic: 'Inspect', auth: true },
    { path: '/routes', file: 'routes.html', title: 'Routes', topic: 'Inspect', auth: true },
    { path: '/projects', file: 'projects.html', title: 'Projects', topic: 'Inspect', auth: true },
    { path: '/artifacts', file: 'artifacts.html', title: 'Artifacts', topic: 'Inspect', auth: true },
    { path: '/settings', file: 'settings.html', title: 'Settings', topic: 'Configure', auth: true },
    { path: '/tokens', file: 'tokens.html', title: 'Tokens', topic: 'Configure', auth: true },
    { path: '/secrets', file: 'secrets.html', title: 'Secrets', topic: 'Configure', auth: true },
    { path: '/roadmap', file: 'roadmap.html', title: 'Roadmap', topic: 'Plan', auth: true },
    { path: '/server', file: 'server.html', title: 'Server Detail', topic: null, auth: true },
    { path: '/login', file: 'login.html', title: 'Login', topic: null, auth: false },
    { path: '/invite', file: 'invite.html', title: 'Invite', topic: null, auth: false },
    { path: '/onboarding', file: 'onboarding.html', title: 'Onboarding', topic: null, auth: false },
  ];
}

const pages = parsePageTable();

// ── Create router ───────────────────────────────────────

const router = createRouter();

// ── Public API routes ───────────────────────────────────

// /api/kanban must NEVER be listed here: the kanban service has no auth of its
// own — the authMiddleware in front of this proxy is its entire access control.
// Agent public keys and the conventions self-audit expose no secrets, so the
// vanilla client (and ops curls) can read them without a token.
// `/api/nest/health` is the self-audit summary only (status + convention checks),
// same disclosure tier as the already-public `/api/health` and `/api/routes`. The
// source-browsing `/api/nest/file|folder|graph` endpoints stay behind auth.
const PUBLIC_PREFIXES = ['/api/auth/', '/api/setup/', '/api/health', '/api/nest/health', '/api/roadmap', '/api/routes', '/api/direct-login', '/api/nest/keys', '/api/nest/health/conventions', '/api/webhook/'];

function isPublicRoute(url) {
  return PUBLIC_PREFIXES.some((p) => url.startsWith(p));
}

// ── Auth middleware ─────────────────────────────────────

function parseCookie(header, name) {
  if (!header) return null;
  const match = header.match(new RegExp(`(?:^|;)\\s*${name}=([^;]+)`));
  return match ? match[1] : null;
}

async function tryAuth(req, token) {
  if (!token) return false;
  // JWT
  if (!token.startsWith('nest_')) {
    try { req.user = jwt.verify(token); return true; } catch {}
    return false;
  }
  // API token
  const tokens = await loadTokens();
  const th = hashToken(token);
  const matched = tokens.find((t) => t.tokenHash === th);
  if (matched) {
    req.user = { id: matched.id, role: matched.role, name: matched.name };
    if (matched.scopes) req.user.scopes = matched.scopes;
    matched.lastUsed = Date.now();
    saveTokens(tokens).catch(() => {});
    return true;
  }
  return false;
}

async function authMiddleware(req, res) {
  const url = req.url.split('?')[0];

  // Extract token from: Bearer header > cookie
  const authHeader = req.headers.authorization;
  const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null;
  const cookieToken = parseCookie(req.headers.cookie, 'nest_token');
  const token = bearerToken || cookieToken;

  // Non-API routes: try to set req.user but don't block
  if (!url.startsWith('/api/')) {
    if (token) await tryAuth(req, token);
    return true;
  }

  // Try to authenticate (sets req.user if valid token)
  if (token) await tryAuth(req, token);

  // Public API routes — let through even without auth
  if (isPublicRoute(url)) return true;

  // Protected routes — require auth
  if (req.user) {
    // Scoped API tokens may only call their own /api prefixes.
    if (req.user.scopes && !req.user.scopes.some((p) => url.startsWith(p))) {
      sendError(res, 403, 'Token not scoped for this route');
      return false;
    }
    return true;
  }

  sendError(res, 401, 'Unauthorized');
  return false;
}

// ── Register API routes (all under /api prefix) ─────────

const api = router.withPrefix('/api');

authRoutes(api, jwt);
webauthnRoutes(api, jwt);
healthRoutes(api);
serverRoutes(api);
scriptRoutes(api);
secretRoutes(api);
appendageRoutes(api);
setupRoutes(api);
roadmapRoutes(api);
enhanceRoutes(api);
deployRoutes(api);
sessionRoutes(api);
projectRoutes(api);
tokenRoutes(api);
artifactRoutes(api);
canvasRoutes(api);
observabilityRoutes(api);
hermesEvalRoutes(api);
tokenHistoryRoutes(api);
mailRoutes(api);
pushRoutes(api);
automationRoutes(api);
energyhackRoutes(api);
councilRoutes(api);
routingRoutes(api);
kanbanRoutes(api);
keyRoutes(api);
caddyRoutes(api);
webhookRoutes(api);

// Authenticated OpenClaw WebChat and Hermes dashboard proxies. Must be
// registered before page routes.
registerOpenClawProxy(router);
registerHermesProxy(router);
// Auth-gated reverse proxies for each appendage's `routes` (e.g. /portainer →
// 127.0.0.1:9443). Resolved per-request from a watched cache, so a new
// appendage definition takes effect without a hub restart.
watchAppendages();

// SSH-driven brownfield discovery (Phase 5 follow-on). Polls hosts listed in
// config/ssh-hosts.json so /api/appendages can mark adopted stacks installed.
startSshDiscovery();

// Alert watchdog. Tracks host + appendage state; emails ALERT_RECIPIENTS on
// transition. First tick is silent so steady-state at boot doesn't spam.
startAlertWatchdog();

// Auto-TLS: reconcile the Caddy snippet from appendage route declarations before
// the self-audit scans for staleness. Best-effort — a write failure must not stop
// the hub from booting.
try {
  const tls = reconcileAutoTls();
  if (tls.changed) console.log(`Auto-TLS: reconciled ${tls.sites.length} appendage site(s) → ${tls.path}`);
  if (tls.rejected.length) console.warn(`Auto-TLS: rejected ${tls.rejected.length} unsafe declaration(s)`);
} catch (e) {
  console.warn('Auto-TLS reconcile failed:', e.message);
}

// Self-knowledge engine
const nestState = await scanNest(NEST_ROOT, { pages });
nestRoutes(api, nestState, router, pages);

// Route introspection
api.get('/routes', (req, res) => {
  const sorted = router.routes
    .map((r) => ({ method: r.method, url: r.pattern }))
    .sort((a, b) => a.url.localeCompare(b.url) || a.method.localeCompare(b.method));
  sendJson(res, { routes: sorted });
});

// ── Register page routes from page table ────────────────

for (const page of pages) {
  router.get(page.path, (req, res) => {
    // Always serve the file — client-side JS handles auth via localStorage
    sendFile(res, join(STATIC_DIR, page.file));
  });
}

// Static assets (icons, manifest, shared scripts)
router.get('/icon-192.png', (req, res) => sendFile(res, join(STATIC_DIR, 'icon-192.png')));
router.get('/icon-512.png', (req, res) => sendFile(res, join(STATIC_DIR, 'icon-512.png')));
router.get('/manifest.webmanifest', (req, res) => sendFile(res, join(STATIC_DIR, 'manifest.webmanifest')));
router.get('/sidebar.js', (req, res) => sendFile(res, join(STATIC_DIR, 'sidebar.js')));
router.get('/age-identity.js', (req, res) => sendFile(res, join(STATIC_DIR, 'age-identity.js')));
router.get('/push-sw.js', (req, res) => sendFile(res, join(STATIC_DIR, 'push-sw.js')));
router.get('/push-client.js', (req, res) => sendFile(res, join(STATIC_DIR, 'push-client.js')));
router.get('/sim/wave-core.js', (req, res) => sendFile(res, join(STATIC_DIR, 'sim/wave-core.js')));
router.get('/vendor/xterm/xterm.js', (req, res) => sendFile(res, join(XTERM_DIR, 'lib/xterm.js')));
router.get('/vendor/xterm/xterm.css', (req, res) => sendFile(res, join(XTERM_DIR, 'css/xterm.css')));

// ── Request logging ─────────────────────────────────────

const LOG_FILE = '/opt/nest/data/requests.jsonl';
const LOG_MAX_BYTES = 5 * 1024 * 1024; // 5MB — oldest lines lost on rotation

function logRequest(req, res, startTime) {
  try {
    const dir = join(LOG_FILE, '..');
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    const line = JSON.stringify({
      ts: Date.now(),
      method: req.method,
      path: req.url,
      status: res.statusCode,
      ms: Date.now() - startTime,
    }) + '\n';
    appendFileSync(LOG_FILE, line);
    // Rotate: when file exceeds max, keep the newest half
    try {
      const size = statSync(LOG_FILE).size;
      if (size > LOG_MAX_BYTES) {
        const content = readFileSync(LOG_FILE, 'utf-8');
        const lines = content.trim().split('\n');
        const keep = lines.slice(Math.floor(lines.length / 2));
        renameSync(LOG_FILE, LOG_FILE + '.old');
        appendFileSync(LOG_FILE, keep.join('\n') + '\n');
      }
    } catch {}
  } catch {}
}

// ── HTTP server ─────────────────────────────────────────

const server = createServer(async (req, res) => {
  const startTime = Date.now();
  res.on('finish', () => logRequest(req, res, startTime));

  // CORS
  if (handleCors(req, res)) return;
  corsHeaders(res);

  const url = req.url.split('?')[0];

  // Parse body for POST/PUT/DELETE. /claw, /hermes, and appendage proxies are
  // streamed straight to the upstream, so we must not consume the body here.
  // /api/webhook needs the raw bytes intact for HMAC signature verification.
  if (req.method !== 'GET' && req.method !== 'HEAD' && !url.startsWith('/claw') && !isHermesProxyUrl(url) && !isAppendageProxyUrl(url) && !url.startsWith('/api/webhook/')) {
    try {
      req.body = await parseBody(req);
    } catch {
      return sendError(res, 400, 'Invalid request body');
    }
  }

  // Auth middleware
  const allowed = await authMiddleware(req, res);
  if (!allowed) return;

  // Route matching
  const match = router.match(req.method, url);
  if (match) {
    req.params = match.params;
    req.query = parseQuery(req.url);
    try {
      await match.handler(req, res);
    } catch (err) {
      console.error(`Error handling ${req.method} ${req.url}:`, err);
      if (!res.writableEnded) sendError(res, 500, 'Internal server error');
    }
    return;
  }

  // Appendage proxies, resolved dynamically (no restart when a definition is
  // added). Checked after the static router misses so it can't shadow pages.
  if (isAppendageProxyUrl(url)) {
    await handleAppendageHttp(req, res);
    return;
  }

  // 404
  if (url.startsWith('/api/') || url.startsWith('/ws/')) {
    sendError(res, 404, 'Not found');
  } else {
    sendError(res, 404, 'Page not found');
  }
});

// ── WebSocket upgrade ───────────────────────────────────

const wss = new WebSocketServer({ noServer: true });
const handleTerminalWs = createTerminalHandler(jwtSecret);

// Heartbeat: ping each peer every 30s; terminate if 2 consecutive intervals
// pass without any liveness signal. Covers /ws/agent, /ws/client, /ws/terminal.
// Liveness = pong frame OR any incoming message. setupHeartbeat() must be
// called from each handleUpgrade callback so listeners are attached before
// any frames arrive (the wss 'connection' event fires too late for that).
const HEARTBEAT_MS = 30000;
const HEARTBEAT_MISS_LIMIT = 2;
function setupHeartbeat(ws) {
  ws.missCount = 0;
  const ack = () => { ws.missCount = 0; };
  ws.on('pong', ack);
  ws.on('message', ack);
}
const heartbeatTimer = setInterval(() => {
  for (const ws of wss.clients) {
    try {
      if ((ws.missCount ?? 0) >= HEARTBEAT_MISS_LIMIT) {
        try { ws.terminate(); } catch {}
        continue;
      }
      ws.missCount = (ws.missCount ?? 0) + 1;
      ws.ping();
    } catch {
      // One bad socket must not break heartbeat for the rest.
    }
  }
}, HEARTBEAT_MS);
heartbeatTimer.unref();

server.on('upgrade', async (req, socket, head) => {
  const url = req.url.split('?')[0];

  if (await handleOpenClawUpgrade(req, socket, head, async (upgradeReq) => {
    const authHeader = upgradeReq.headers.authorization;
    const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null;
    const cookieToken = parseCookie(upgradeReq.headers.cookie, 'nest_token');
    return tryAuth(upgradeReq, bearerToken || cookieToken);
  })) return;

  if (await handleHermesUpgrade(req, socket, head, async (upgradeReq) => {
    const authHeader = upgradeReq.headers.authorization;
    const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null;
    const cookieToken = parseCookie(upgradeReq.headers.cookie, 'nest_token');
    return tryAuth(upgradeReq, bearerToken || cookieToken);
  })) return;

  if (await handleAppendageUpgrade(req, socket, head, async (upgradeReq) => {
    const authHeader = upgradeReq.headers.authorization;
    const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null;
    const cookieToken = parseCookie(upgradeReq.headers.cookie, 'nest_token');
    return tryAuth(upgradeReq, bearerToken || cookieToken);
  })) return;

  if (url === '/ws/agent') {
    wss.handleUpgrade(req, socket, head, (ws) => { setupHeartbeat(ws); handleAgentWs(ws); });
    return;
  }

  if (url === '/ws/client') {
    wss.handleUpgrade(req, socket, head, (ws) => { setupHeartbeat(ws); handleClientWs(ws); });
    return;
  }

  if (url === '/ws/terminal') {
    wss.handleUpgrade(req, socket, head, (ws) => { setupHeartbeat(ws); handleTerminalWs(ws, req); });
    return;
  }

  socket.destroy();
});

// ── Listen ──────────────────────────────────────────────

const port = parseInt(process.env.NEST_PORT || process.env.PORT || '3000', 10);
const host = process.env.NEST_HOST || process.env.HOST || '0.0.0.0';

server.listen(port, host, () => {
  console.log(`Hub listening on ${host}:${port}`);
});
