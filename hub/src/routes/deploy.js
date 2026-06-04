// hub/src/routes/deploy.js
//
// Chat-triggered deploy: recognizes "deploy latest" from OpenClaw, gates on admin
// auth, runs the local deploy sequence (git pull + hub restart). Returns a clear
// success/refusal result for chat. Exports: deployRoutes, parseDeployCommand, runDeploy.
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { sendJson } from '../server.js';

const pExecFile = promisify(execFile);

const NEST_ROOT = process.env.NEST_ROOT || '/opt/nest';
const RESTART_UNIT = process.env.NEST_HUB_UNIT || 'nest-hub';

// "deploy latest" (optionally "deploy the latest"), case/space-insensitive.
const DEPLOY_PATTERN = /^\s*deploy\s+(?:the\s+)?latest\s*$/i;

/**
 * Recognize a chat deploy command.
 * @param {unknown} message - raw chat text from OpenClaw
 * @returns {string|null} 'latest' if recognized, else null
 */
export function parseDeployCommand(message) {
  if (typeof message !== 'string') return null;
  return DEPLOY_PATTERN.test(message) ? 'latest' : null;
}

// Detached restart so the HTTP response can flush before the hub goes down.
function triggerRestart(unit) {
  const child = spawn('sudo', ['systemctl', 'restart', unit], {
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
}

/**
 * Run the local deploy sequence for the current checkout: update from git, then
 * restart the hub so it serves the updated revision. No build step (vanilla Node).
 * @param {{root?: string, unit?: string}} [opts]
 * @returns {Promise<{ok: boolean, steps: Array<{step: string, ok: boolean, output: string}>}>}
 */
export async function runDeploy({ root = NEST_ROOT, unit = RESTART_UNIT } = {}) {
  const steps = [];
  try {
    const { stdout, stderr } = await pExecFile('git', ['-C', root, 'pull', '--ff-only'], { timeout: 60000 });
    steps.push({ step: 'git pull', ok: true, output: `${stdout}${stderr}`.trim() });
  } catch (err) {
    const output = `${err.stdout || ''}${err.stderr || ''}`.trim() || err.message;
    steps.push({ step: 'git pull', ok: false, output });
    return { ok: false, steps };
  }
  try {
    triggerRestart(unit);
    steps.push({ step: 'restart', ok: true, output: `restart ${unit} triggered` });
  } catch (err) {
    steps.push({ step: 'restart', ok: false, output: err.message });
    return { ok: false, steps };
  }
  return { ok: true, steps };
}

/**
 * Register the chat-facing deploy route. `deploy` is injectable for tests.
 * @param {Object} router - the /api-prefixed router
 * @param {{deploy?: typeof runDeploy}} [opts]
 */
export function deployRoutes(router, { deploy = runDeploy } = {}) {
  router.post('/deploy', async (req, res) => {
    const command = parseDeployCommand(req.body?.message);

    // Authorization gate — only admins may trigger a deploy. Refuse clearly,
    // without running any deploy side effects.
    if (!req.user || req.user.role !== 'admin') {
      return sendJson(res, {
        deployed: false,
        refused: true,
        reason: 'unauthorized',
        message: 'Deploy refused: you are not authorized to deploy.',
      }, 403);
    }

    // Malformed / unrecognized request — refuse without side effects.
    if (!command) {
      return sendJson(res, {
        deployed: false,
        refused: true,
        reason: 'unrecognized',
        message: 'Deploy refused: I did not understand that. Say "deploy latest".',
      }, 400);
    }

    const result = await deploy();
    if (!result.ok) {
      return sendJson(res, {
        deployed: false,
        refused: false,
        reason: 'deploy-failed',
        message: 'Deploy failed. See steps for details.',
        steps: result.steps,
      }, 500);
    }
    sendJson(res, {
      deployed: true,
      refused: false,
      message: 'Deploy started: pulled latest and restarting the hub.',
      steps: result.steps,
    });
  });
}
