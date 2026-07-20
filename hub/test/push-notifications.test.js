// hub/test/push-notifications.test.js
//
// AC1: explicit permission-based subscribe/unsubscribe flow, a registered
// service worker, and notification rendering for open/closed pages.
// AC4: the conventions self-audit reports push handling healthy without leaking
// the VAPID private key or subscription auth secrets.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { scanNest } from '../src/nest.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '../..');
const read = (p) => readFileSync(join(root, p), 'utf8');

test('service worker renders notifications and handles clicks', () => {
  const sw = read('hub/static/push-sw.js');
  assert.match(sw, /addEventListener\(\s*['"]push['"]/);
  assert.match(sw, /showNotification/);
  assert.match(sw, /addEventListener\(\s*['"]notificationclick['"]/);
});

test('client flow registers a SW, asks permission, subscribes and unsubscribes', () => {
  const client = read('hub/static/push-client.js');
  assert.match(client, /serviceWorker\.register\(\s*['"]\/push-sw\.js['"]/);
  assert.match(client, /Notification\.requestPermission\(/);
  assert.match(client, /pushManager\.subscribe/);
  assert.match(client, /applicationServerKey/);
  assert.match(client, /getSubscription/);
  assert.match(client, /\.unsubscribe\(/);
  // Syncs the subscription with the hub via both create and delete.
  assert.match(client, /\/api\/push\/subscribe[\s\S]*method:\s*['"]POST['"]/);
  assert.match(client, /method:\s*['"]DELETE['"]/);
});

test('settings page exposes explicit subscribe/unsubscribe controls', () => {
  const settings = read('hub/static/settings.html');
  assert.match(settings, /src=["']\/push-client\.js["']/);
  assert.match(settings, /id="pushSubscribe"/);
  assert.match(settings, /id="pushUnsubscribe"/);
});

test('the service worker is served from root scope', () => {
  const index = read('hub/src/index.js');
  assert.match(index, /['"]\/push-sw\.js['"]/);
  assert.match(index, /pushRoutes\(api\)/);
});

test('conventions self-audit reports push-notifications healthy', async () => {
  const state = await scanNest(root, { pages: [] });
  const check = state.conventions.checks.find((c) => c.name === 'push-notifications');
  assert.ok(check, 'push-notifications check should exist');
  assert.equal(check.status, 'pass');
});

test('the VAPID private key is never returned by the HTTP route layer', () => {
  const route = read('hub/src/routes/push.js');
  assert.doesNotMatch(route, /private/i);
});
