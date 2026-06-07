// hub/src/push.js
//
// Shared push-delivery service: VAPID config, file-backed subscription store, and
// deliverPush() which encrypts+sends to every subscription and prunes ones the
// provider reports gone (404/410). Task completion and alert events both funnel
// through here. Exports: getVapidConfig, listSubscriptions, addSubscription,
// removeSubscription, deliverPush, pushAlert, pushTaskComplete.
// Depends: ./webpush.js, NEST_PUSH_STORE + VAPID_* env vars.

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { sendWebPush } from './webpush.js';

const storePath = () => process.env.NEST_PUSH_STORE || '/opt/nest/data/push-subscriptions.json';

/**
 * Read VAPID credentials from the environment.
 * @returns {{ publicKey: string, privateKey: string, subject: string, configured: boolean }}
 */
export function getVapidConfig() {
  const publicKey = process.env.VAPID_PUBLIC_KEY || '';
  const privateKey = process.env.VAPID_PRIVATE_KEY || '';
  const subject = process.env.VAPID_SUBJECT || 'mailto:ausfragezeichen@gmail.com';
  return { publicKey, privateKey, subject, configured: !!(publicKey && privateKey) };
}

function readStore() {
  try {
    const path = storePath();
    if (!existsSync(path)) return [];
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeStore(list) {
  const path = storePath();
  const dir = dirname(path);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(path, JSON.stringify(list, null, 2));
}

/**
 * @returns {Array<{ endpoint: string, keys: { p256dh: string, auth: string }, added: number }>}
 */
export function listSubscriptions() {
  return readStore();
}

/**
 * Upsert a subscription by endpoint and persist to disk.
 * @param {{ endpoint: string, keys: { p256dh: string, auth: string } }} sub
 * @returns {Object} the stored record
 */
export function addSubscription(sub) {
  const list = readStore();
  const idx = list.findIndex((s) => s.endpoint === sub.endpoint);
  const record = { endpoint: sub.endpoint, keys: sub.keys, added: list[idx]?.added || Date.now() };
  if (idx >= 0) list[idx] = record; else list.push(record);
  writeStore(list);
  return record;
}

/**
 * Remove a subscription by endpoint and persist.
 * @param {string} endpoint
 * @returns {number} count removed (0 or 1)
 */
export function removeSubscription(endpoint) {
  const list = readStore();
  const next = list.filter((s) => s.endpoint !== endpoint);
  writeStore(next);
  return list.length - next.length;
}

/**
 * Send one notification to every subscription. Best-effort: never throws.
 * Subscriptions the provider reports as 404/410 are pruned from the store.
 * @param {{ title?: string, body?: string, tag?: string, url?: string }} notification
 * @param {{ subscriptions?: Array, fetchImpl?: Function, vapid?: Object }} [opts]
 * @returns {Promise<{ sent: number, failed: number, expired: string[], skipped?: boolean }>}
 */
export async function deliverPush(notification, opts = {}) {
  const vapid = opts.vapid || getVapidConfig();
  if (!vapid.configured) return { sent: 0, failed: 0, expired: [], skipped: true };

  const subs = opts.subscriptions || readStore();
  const payload = JSON.stringify({
    title: notification.title || 'Nest',
    body: notification.body || '',
    tag: notification.tag,
    url: notification.url || '/',
    ts: Date.now(),
  });

  let sent = 0, failed = 0;
  const expired = [];
  for (const sub of subs) {
    try {
      const status = await sendWebPush(sub, payload, vapid, { fetchImpl: opts.fetchImpl });
      if (status === 404 || status === 410) expired.push(sub.endpoint);
      else if (status >= 200 && status < 300) sent++;
      else failed++;
    } catch {
      failed++;
    }
  }
  // Only mutate the real store when we read it ourselves (not a test override).
  if (!opts.subscriptions) for (const endpoint of expired) removeSubscription(endpoint);
  return { sent, failed, expired };
}

/**
 * Alert event source (host offline, appendage/container unhealthy, etc.).
 * @param {string} title
 * @param {string} body
 * @param {Object} [opts] forwarded to deliverPush (test injection)
 * @returns {Promise<Object>}
 */
export function pushAlert(title, body, opts = {}) {
  return deliverPush({ title, body, tag: 'nest-alert' }, opts);
}

/**
 * Task-completion event source (script/run finished).
 * @param {string} name task name
 * @param {string} status "completed" | "failed" | ...
 * @param {string} [detail]
 * @param {Object} [opts] forwarded to deliverPush (test injection)
 * @returns {Promise<Object>}
 */
export function pushTaskComplete(name, status, detail = '', opts = {}) {
  return deliverPush({
    title: `Task ${status}: ${name}`,
    body: detail || `Task "${name}" ${status}.`,
    tag: 'nest-task',
    url: '/scripts',
  }, opts);
}
