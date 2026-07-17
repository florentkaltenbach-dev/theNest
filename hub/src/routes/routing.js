// hub/src/routes/routing.js
//
// Agent routing cockpit API: presets, lanes, policy rules, and live capacity.
// Exports: routingRoutes(router). Depends: config/agent-routing.json, token ledger, Hermes eval.

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { promisify } from 'node:util';
import { sendJson, sendError, requireAdmin } from '../server.js';
import { peekTokenLedger } from './observability.js';

const execFileAsync = promisify(execFile);

const ROUTING_FILE = process.env.NEST_AGENT_ROUTING_FILE || '/opt/nest/config/agent-routing.json';
const HERMES_CONFIG = process.env.HERMES_CONFIG || '/home/claude/.hermes/config.yaml';
const HERMES_EVAL_LATEST = process.env.NEST_HERMES_EVAL_LATEST || '/opt/nest/data/hermes-eval/latest.json';

const DEFAULT_CONFIG = {
  version: 1,
  activePreset: 'mixed-autonomous',
  autonomy: {
    mode: 'directed',
    enabled: true,
    precision: 'front-loaded',
    verification: 'narrow',
    humanGate: ['external-action', 'secret-change', 'billing-change'],
  },
  budgets: {
    openrouterFreeDailyReserve: 120,
    claudeSoftCapPct: 75,
    codexSoftCapPct: 80,
    maxBackgroundWorkers: 4,
  },
  presets: [
    {
      id: 'all-free',
      label: 'All Free',
      posture: 'cheap scouting only',
      autonomy: 'background',
      lanes: ['scout-free', 'review-free'],
      rules: [
        'No repo writes',
        'No secrets/auth work',
        'Summaries, triage, spec drafts, first-pass review',
      ],
    },
    {
      id: 'all-codex',
      label: 'All Codex',
      posture: 'implementation-first',
      autonomy: 'directed',
      lanes: ['codex-coder'],
      rules: [
        'Codex handles repo edits by default',
        'Free scouts disabled except explicit compare tasks',
      ],
    },
    {
      id: 'all-claude',
      label: 'All Claude',
      posture: 'deep reasoning',
      autonomy: 'directed',
      lanes: ['claude-architect', 'claude-coder'],
      rules: [
        'Claude can plan, review, and implement',
        'Use when architecture is more important than quota preservation',
      ],
    },
    {
      id: 'mixed-autonomous',
      label: 'Mixed Autonomous',
      posture: 'maximum useful background work',
      autonomy: 'full',
      lanes: ['scout-free', 'review-free', 'codex-coder', 'claude-architect', 'human-review'],
      rules: [
        'Free scouts inspect, summarize, triage, and draft',
        'Codex closes implementation by default',
        'Claude helps with architecture, review, and overflow',
        'Human lane catches external actions and trust-boundary changes',
      ],
    },
    {
      id: 'night-burn',
      label: 'Night Burn',
      posture: 'spend idle free capacity',
      autonomy: 'background',
      lanes: ['scout-free', 'review-free'],
      rules: [
        'Use only spare OpenRouter free capacity',
        'Generate summaries, test ideas, docs drafts, and backlog triage',
      ],
    },
  ],
  lanes: [
    {
      id: 'scout-free',
      label: 'Free Scout',
      kind: 'hermes-profile',
      engine: 'hermes',
      provider: 'openrouter',
      model: 'cohere/north-mini-code:free',
      maxConcurrent: 2,
      writable: false,
      bestFor: ['triage', 'summaries', 'spec drafts', 'log digestion'],
      guardrails: ['no file edits', 'no secrets', 'cite uncertainty'],
    },
    {
      id: 'review-free',
      label: 'Free Reviewer',
      kind: 'hermes-profile',
      engine: 'hermes',
      provider: 'openrouter',
      model: 'poolside/laguna-m.1:free',
      maxConcurrent: 1,
      writable: false,
      bestFor: ['first-pass review', 'bug spotting', 'alternate plan'],
      guardrails: ['review only', 'escalate risky calls'],
    },
    {
      id: 'codex-coder',
      label: 'Codex Coder',
      kind: 'external-lane',
      engine: 'codex-cli',
      provider: 'openai',
      model: 'gpt-5.5',
      maxConcurrent: 1,
      writable: true,
      bestFor: ['repo edits', 'tests', 'commits', 'Nest workflow'],
      guardrails: ['scoped diffs', 'narrow checks', 'no public/external action'],
    },
    {
      id: 'claude-architect',
      label: 'Claude Architect',
      kind: 'external-lane',
      engine: 'claude-code',
      provider: 'anthropic',
      model: 'sonnet',
      maxConcurrent: 1,
      writable: true,
      bestFor: ['architecture', 'large refactor planning', 'second opinion', 'overflow implementation'],
      guardrails: ['prefer review/planning', 'implement when clearly better fit'],
    },
    {
      id: 'human-review',
      label: 'Human Review',
      kind: 'manual',
      engine: 'human',
      provider: null,
      model: null,
      maxConcurrent: 99,
      writable: true,
      bestFor: ['external actions', 'billing', 'secrets', 'final judgment'],
      guardrails: ['explicit attention required'],
    },
  ],
  routingRules: [
    { match: 'secrets/auth/billing/public posting', route: 'human-review', reason: 'trust boundary' },
    { match: 'small docs/spec/triage', route: 'scout-free', reason: 'cheap reversible work' },
    { match: 'code implementation', route: 'codex-coder', reason: 'default closer for repo changes' },
    { match: 'architecture/refactor ambiguity', route: 'claude-architect', reason: 'deeper design pass' },
    { match: 'first-pass review', route: 'review-free', reason: 'free model is enough to catch obvious issues' },
  ],
};

function cloneDefault() {
  return JSON.parse(JSON.stringify(DEFAULT_CONFIG));
}

async function readJson(path, fallback = null) {
  try {
    if (!existsSync(path)) return fallback;
    return JSON.parse(await readFile(path, 'utf-8'));
  } catch {
    return fallback;
  }
}

async function readRoutingConfig() {
  const existing = await readJson(ROUTING_FILE);
  if (!existing) return cloneDefault();
  return {
    ...cloneDefault(),
    ...existing,
    autonomy: { ...cloneDefault().autonomy, ...(existing.autonomy || {}) },
    budgets: { ...cloneDefault().budgets, ...(existing.budgets || {}) },
    presets: Array.isArray(existing.presets) ? existing.presets : cloneDefault().presets,
    lanes: Array.isArray(existing.lanes) ? existing.lanes : cloneDefault().lanes,
    routingRules: Array.isArray(existing.routingRules) ? existing.routingRules : cloneDefault().routingRules,
  };
}

async function writeRoutingConfig(config) {
  await mkdir(dirname(ROUTING_FILE), { recursive: true });
  await writeFile(ROUTING_FILE, JSON.stringify(config, null, 2) + '\n', 'utf-8');
}

function summarizeLedger(ledger) {
  const sources = Array.isArray(ledger?.sources) ? ledger.sources : [];
  return sources.map((s) => {
    const cap = s.cap || {};
    const usage = s.usage || {};
    return {
      id: s.id,
      label: s.label,
      engine: s.engine || s.kind || 'unknown',
      used: usage.used ?? usage.requests ?? usage.totalTokens ?? null,
      remaining: cap.remaining ?? null,
      limit: cap.limit ?? cap.total ?? null,
      unit: cap.unit || usage.unit || null,
      status: s.status || 'ok',
      warnings: s.warnings || [],
    };
  });
}

function summarizeBench(latest) {
  const cases = Array.isArray(latest?.cases) ? latest.cases : [];
  const summary = new Map();
  for (const c of cases) {
    const model = c.model || 'unknown';
    const failed = Boolean(c.transportFailure) || /API call failed|HTTP 429|Provider returned error/i.test(String(c.output || ''));
    const row = summary.get(model) || {
      model,
      attempts: 0,
      ok: 0,
      scoreTotal: 0,
      secondsTotal: 0,
    };
    row.attempts += 1;
    if (!failed) {
      row.ok += 1;
      row.scoreTotal += Number(c.score || 0);
    }
    row.secondsTotal += Number(c.seconds || 0);
    summary.set(model, row);
  }
  const models = [...summary.values()].map((m) => ({
    model: m.model,
    attempts: m.attempts,
    ok: m.ok,
    failurePct: m.attempts ? Math.round(((m.attempts - m.ok) / m.attempts) * 1000) / 10 : null,
    avgScore: m.attempts ? Math.round((m.scoreTotal / m.attempts) * 100) / 100 : null,
    avgSeconds: m.attempts ? Math.round((m.secondsTotal / m.attempts) * 10) / 10 : null,
  })).sort((a, b) => (b.avgScore - a.avgScore) || (a.failurePct - b.failurePct));
  return {
    runId: latest?.runId || null,
    day: latest?.day || null,
    generatedAt: latest?.generatedAt || null,
    benchmarkCalls: latest?.budget?.benchmarkCallsThisRun ?? null,
    models,
  };
}

async function serviceStatus(name) {
  const commands = [
    ['systemctl', ['--user', 'is-active', name], { XDG_RUNTIME_DIR: '/run/user/1000' }],
    ['systemctl', ['--machine=claude@.host', '--user', 'is-active', name]],
    ['systemctl', ['--user', 'is-active', name], {}],
  ];
  for (const [cmd, args, env] of commands) {
    try {
      const { stdout } = await execFileAsync(cmd, args, { timeout: 2500, env: { ...process.env, ...env } });
      return stdout.trim();
    } catch {
      // Try the next context.
    }
  }
  return 'unknown';
}

function inferRecommendations(config, bench, ledger) {
  const stable = (bench.models || [])
    .filter((m) => m.ok >= 6 && m.failurePct <= 25 && m.avgScore >= 8.4)
    .slice(0, 5)
    .map((m) => m.model);
  const openrouter = (ledger || []).find((s) => s.id === 'openrouter-hermes');
  const remaining = typeof openrouter?.remaining === 'number' ? openrouter.remaining : null;
  const budget = config.budgets?.openrouterFreeDailyReserve ?? 0;
  const canBurnFree = remaining === null || remaining > budget;
  return {
    stableFreeModels: stable,
    activePreset: config.activePreset,
    canBurnFree,
    note: canBurnFree
      ? 'Free scout lanes may run background work.'
      : 'Free scout lanes should stay quiet until the daily reserve recovers.',
  };
}

export function routingRoutes(router) {
  router.get('/routing/state', async (req, res) => {
    try {
      const [config, latest, ledgerResult, hermesGateway, hermesDashboard] = await Promise.all([
        readRoutingConfig(),
        readJson(HERMES_EVAL_LATEST, {}),
        peekTokenLedger().catch(() => ({ payload: null })),
        serviceStatus('hermes-gateway.service'),
        serviceStatus('hermes-dashboard.service'),
      ]);
      const ledger = summarizeLedger(ledgerResult?.payload);
      const bench = summarizeBench(latest);
      sendJson(res, {
        config,
        paths: { routing: ROUTING_FILE, hermesConfig: HERMES_CONFIG, hermesEvalLatest: HERMES_EVAL_LATEST },
        services: {
          hermesGateway,
          hermesDashboard,
          configPresent: existsSync(HERMES_CONFIG),
        },
        ledger,
        bench,
        recommendations: inferRecommendations(config, bench, ledger),
      });
    } catch (err) {
      sendError(res, 500, `Routing state failed: ${err.message}`);
    }
  });

  router.put('/routing/config', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const incoming = req.body || {};
    const base = await readRoutingConfig();
    const next = {
      ...base,
      ...incoming,
      updatedAt: new Date().toISOString(),
    };
    await writeRoutingConfig(next);
    sendJson(res, { ok: true, config: next });
  });

  router.post('/routing/preset/:id', async (req, res) => {
    if (!requireAdmin(req, res)) return;
    const config = await readRoutingConfig();
    const id = req.params.id;
    if (!config.presets.some((p) => p.id === id)) return sendError(res, 404, 'Unknown preset');
    config.activePreset = id;
    config.updatedAt = new Date().toISOString();
    await writeRoutingConfig(config);
    sendJson(res, { ok: true, activePreset: id, config });
  });
}
