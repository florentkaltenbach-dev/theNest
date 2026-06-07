// hub/test/alerts.test.js
//
// AC2 (mail leg): the alert watchdog's classification logic stays correct and
// the push leg is wired without disturbing the existing mail path.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { classifyHost, classifyAppendage, startAlertWatchdog, stopAlertWatchdog } from '../src/alerts.js';

test('classifyHost distinguishes online, offline, and stale hosts', () => {
  assert.equal(classifyHost({ connected: false }), 'offline');
  assert.equal(classifyHost({ connected: true, lastSeen: Date.now() }), 'ok');
  assert.equal(classifyHost({ connected: true, lastSeen: Date.now() - 10 * 60 * 1000 }), 'offline');
});

test('classifyAppendage returns null when there is no signal yet', () => {
  // Greenfield with no connected host reporting containers → no signal.
  assert.equal(classifyAppendage({ installed: false }, [], false), null);
  // Discovery target host unreachable → no signal.
  assert.equal(classifyAppendage({ host: 'h', installed: false }, [], true), null);
});

test('classifyAppendage classifies health once a signal exists', () => {
  const hosts = [{ connected: true, containers: [{ name: 'x' }] }];
  assert.equal(classifyAppendage({ installed: true }, hosts, false), 'installed');
  assert.equal(classifyAppendage({ installed: false, status: 'partial' }, hosts, false), 'partial');
  assert.equal(classifyAppendage({ installed: false }, hosts, false), 'missing');
});

test('watchdog start/stop is clean and idempotent', () => {
  assert.doesNotThrow(() => { startAlertWatchdog(); startAlertWatchdog(); });
  assert.doesNotThrow(() => { stopAlertWatchdog(); stopAlertWatchdog(); });
});
