// hub/test/deploy.test.js
//
// Tests the chat-triggered deploy route: command parsing plus allowed and
// rejected deploy paths (authorization + malformed input).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDeployCommand, deployRoutes } from '../src/routes/deploy.js';

// Minimal router that captures the POST handler deployRoutes registers.
function captureHandler(opts) {
  let handler = null;
  const router = { post: (_path, fn) => { handler = fn; } };
  deployRoutes(router, opts);
  return handler;
}

// Minimal res compatible with server.js sendJson.
function mockRes() {
  return {
    writableEnded: false,
    statusCode: null,
    body: null,
    writeHead(status) { this.statusCode = status; },
    end(body) { this.body = body; this.writableEnded = true; },
  };
}

async function invoke(handler, req) {
  const res = mockRes();
  await handler(req, res);
  return { status: res.statusCode, json: JSON.parse(res.body) };
}

test('parseDeployCommand recognizes "deploy latest" variants', () => {
  assert.equal(parseDeployCommand('deploy latest'), 'latest');
  assert.equal(parseDeployCommand('  Deploy   Latest  '), 'latest');
  assert.equal(parseDeployCommand('deploy the latest'), 'latest');
});

test('parseDeployCommand rejects unrelated or malformed input', () => {
  assert.equal(parseDeployCommand('deploy everything'), null);
  assert.equal(parseDeployCommand('rm -rf /'), null);
  assert.equal(parseDeployCommand(''), null);
  assert.equal(parseDeployCommand(undefined), null);
  assert.equal(parseDeployCommand({ message: 'deploy latest' }), null);
});

test('allowed path: admin "deploy latest" runs the deploy sequence', async () => {
  let called = 0;
  const deploy = async () => {
    called++;
    return { ok: true, steps: [{ step: 'git pull', ok: true, output: 'Already up to date.' }] };
  };
  const handler = captureHandler({ deploy });
  const { status, json } = await invoke(handler, {
    user: { role: 'admin' },
    body: { message: 'deploy latest' },
  });
  assert.equal(called, 1, 'deploy must run for an authorized request');
  assert.equal(status, 200);
  assert.equal(json.deployed, true);
  assert.equal(json.refused, false);
});

test('rejected path: non-admin is refused without running deploy', async () => {
  let called = 0;
  const deploy = async () => { called++; return { ok: true, steps: [] }; };
  const handler = captureHandler({ deploy });
  const { status, json } = await invoke(handler, {
    user: { role: 'viewer' },
    body: { message: 'deploy latest' },
  });
  assert.equal(called, 0, 'deploy must not run for an unauthorized request');
  assert.equal(status, 403);
  assert.equal(json.deployed, false);
  assert.equal(json.refused, true);
  assert.match(json.message, /refused/i);
});

test('rejected path: unauthenticated request is refused without side effects', async () => {
  let called = 0;
  const deploy = async () => { called++; return { ok: true, steps: [] }; };
  const handler = captureHandler({ deploy });
  const { status, json } = await invoke(handler, { body: { message: 'deploy latest' } });
  assert.equal(called, 0);
  assert.equal(status, 403);
  assert.equal(json.refused, true);
});

test('rejected path: malformed command from admin is refused without side effects', async () => {
  let called = 0;
  const deploy = async () => { called++; return { ok: true, steps: [] }; };
  const handler = captureHandler({ deploy });
  const { status, json } = await invoke(handler, {
    user: { role: 'admin' },
    body: { message: 'please nuke production' },
  });
  assert.equal(called, 0, 'deploy must not run for a malformed request');
  assert.equal(status, 400);
  assert.equal(json.deployed, false);
  assert.equal(json.refused, true);
  assert.match(json.message, /refused/i);
});

test('failed deploy surfaces a non-refusal failure with steps', async () => {
  const deploy = async () => ({
    ok: false,
    steps: [{ step: 'git pull', ok: false, output: 'fatal: not a git repository' }],
  });
  const handler = captureHandler({ deploy });
  const { status, json } = await invoke(handler, {
    user: { role: 'admin' },
    body: { message: 'deploy latest' },
  });
  assert.equal(status, 500);
  assert.equal(json.deployed, false);
  assert.equal(json.refused, false);
  assert.ok(Array.isArray(json.steps));
});
