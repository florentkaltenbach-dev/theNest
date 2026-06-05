// hub/test/conventions.test.js
//
// Tests the website extended-stack convention check (D2 / AI-42).
// Depends: node:test, hub/src/nest.js checkConventions

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, join } from 'node:path';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { checkConventions } from '../src/nest.js';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../..');

test('website-extended-stack check passes against the real shared compose', () => {
  const { checks } = checkConventions(new Map(), repoRoot, []);
  const stack = checks.find((c) => c.id === 'website-extended-stack');
  assert.ok(stack, 'website-extended-stack check is present');
  assert.equal(stack.pass, true, stack.detail);
  assert.equal(stack.status, 'pass');
});

test('every check carries a string status mirroring its boolean', () => {
  const { checks } = checkConventions(new Map(), repoRoot, []);
  for (const c of checks) {
    assert.equal(c.status, c.pass ? 'pass' : 'fail', `${c.id} status mirrors pass`);
  }
});

test('website-extended-stack fails when the compose lacks a required service', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nest-d2-'));
  try {
    // Only Matomo + MariaDB, no Caddy — must fail and name the gap.
    writeFileSync(
      join(dir, 'docker-compose.shared.yml'),
      'services:\n  matomo:\n    image: matomo:5\n  mariadb:\n    image: mariadb:11\n',
    );
    const { checks } = checkConventions(new Map(), dir, []);
    const stack = checks.find((c) => c.id === 'website-extended-stack');
    assert.equal(stack.pass, false);
    assert.equal(stack.status, 'fail');
    assert.match(stack.detail, /caddy/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('website-extended-stack fails when the compose is absent', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nest-d2-'));
  try {
    const { checks } = checkConventions(new Map(), dir, []);
    const stack = checks.find((c) => c.id === 'website-extended-stack');
    assert.equal(stack.pass, false);
    assert.equal(stack.status, 'fail');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
