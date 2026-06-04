// hub/src/logRetention.js
//
// Time-based retention for requests.jsonl per Nest.md: 7d detailed / 30d daily
// summaries / delete. Exports: applyRetention, summarize, rotateRequestLog,
// DETAIL_DAYS, SUMMARY_DAYS. Depends: node:fs.

import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';

const DAY_MS = 24 * 60 * 60 * 1000;

export const DETAIL_DAYS = 7;   // keep full per-request records for this long
export const SUMMARY_DAYS = 30; // keep daily summaries until this old, then delete

/**
 * UTC calendar-day key (YYYY-MM-DD) for an epoch-ms timestamp.
 * @param {number} ts epoch milliseconds
 * @returns {string} e.g. "2026-05-20"
 */
export function dayKey(ts) {
  return new Date(ts).toISOString().slice(0, 10);
}

/**
 * Fold detailed request records into one aggregate summary per UTC day.
 * @param {Array<Object>} records detailed records, each with ts/method/status/ms
 * @returns {Array<Object>} one summary object per day
 */
export function summarize(records) {
  const byDay = new Map();
  for (const r of records) {
    if (typeof r?.ts !== 'number') continue;
    const day = dayKey(r.ts);
    let s = byDay.get(day);
    if (!s) { s = { summary: true, day, count: 0, errors: 0, totalMs: 0, methods: {} }; byDay.set(day, s); }
    s.count++;
    if ((r.status || 0) >= 400) s.errors++;
    s.totalMs += r.ms || 0;
    s.methods[r.method] = (s.methods[r.method] || 0) + 1;
  }
  return [...byDay.values()].map(withAvg);
}

/**
 * Normalize a stored summary, reconstructing totalMs when only avgMs survives.
 * @param {Object} s a summary record
 * @returns {Object} summary with count/errors/totalMs/methods present
 */
function normalize(s) {
  const count = s.count || 0;
  const totalMs = typeof s.totalMs === 'number' ? s.totalMs : (s.avgMs || 0) * count;
  return { summary: true, day: s.day, count, errors: s.errors || 0, totalMs, methods: s.methods || {} };
}

/**
 * Merge two same-day summaries into one.
 * @param {Object} a summary
 * @param {Object} b summary
 * @returns {Object} combined summary
 */
function mergeOne(a, b) {
  const methods = { ...a.methods };
  for (const [k, v] of Object.entries(b.methods || {})) methods[k] = (methods[k] || 0) + v;
  return {
    summary: true, day: a.day,
    count: a.count + b.count,
    errors: a.errors + b.errors,
    totalMs: a.totalMs + b.totalMs,
    methods,
  };
}

/** Attach a rounded avgMs derived from totalMs/count. */
function withAvg(s) {
  return { ...s, avgMs: s.count ? Math.round(s.totalMs / s.count) : 0 };
}

/**
 * Apply 7d/30d/delete: <7d detailed; 7-30d daily summaries; >30d dropped.
 * @param {Array<Object>} detailed @param {Array<Object>} summaries @param {number} now
 * @returns {{ detailed: Array<Object>, summaries: Array<Object> }}
 */
export function applyRetention(detailed, summaries, now) {
  const detailCutoff = now - DETAIL_DAYS * DAY_MS;
  const deleteCutoff = now - SUMMARY_DAYS * DAY_MS;

  const keptDetailed = [];
  const toSummarize = [];
  for (const r of detailed) {
    if (typeof r?.ts !== 'number') continue;
    if (r.ts >= detailCutoff) keptDetailed.push(r);       // < 7d → detailed
    else if (r.ts >= deleteCutoff) toSummarize.push(r);   // 7-30d → summary
    // else (>30d) → deleted
  }

  // Merge existing summaries with the freshly-summarized days.
  const byDay = new Map();
  for (const s of [...summaries, ...summarize(toSummarize)]) {
    if (!s || typeof s.day !== 'string') continue;
    const cur = byDay.get(s.day);
    byDay.set(s.day, cur ? mergeOne(cur, normalize(s)) : normalize(s));
  }

  // Drop summary days that have fully aged past 30 days.
  const keptSummaries = [];
  for (const s of byDay.values()) {
    const dayEnd = Date.parse(s.day + 'T00:00:00Z') + DAY_MS;
    if (dayEnd > deleteCutoff) keptSummaries.push(withAvg(s));
  }
  keptSummaries.sort((a, b) => a.day.localeCompare(b.day));

  return { detailed: keptDetailed, summaries: keptSummaries };
}

/**
 * Read a JSONL file into an array of parsed objects (skips malformed lines).
 * @param {string} path file path
 * @returns {Array<Object>} parsed records
 */
function readJsonl(path) {
  if (!existsSync(path)) return [];
  const out = [];
  for (const line of readFileSync(path, 'utf-8').split('\n')) {
    const t = line.trim();
    if (!t) continue;
    try { out.push(JSON.parse(t)); } catch {}
  }
  return out;
}

/**
 * Atomically write records as JSONL (write temp, then rename).
 * @param {string} path destination file path
 * @param {Array<Object>} records records to serialize
 */
function writeJsonl(path, records) {
  const body = records.map((r) => JSON.stringify(r)).join('\n');
  const tmp = path + '.tmp';
  writeFileSync(tmp, records.length ? body + '\n' : '');
  renameSync(tmp, path);
}

/**
 * Rotate the log on disk: archive 7-30d detail to summary file, delete >30d.
 * @param {string} logFile @param {string} summaryFile @param {number} now
 * @returns {{ detailed: Array<Object>, summaries: Array<Object> }} retained data
 */
export function rotateRequestLog(logFile, summaryFile, now) {
  const result = applyRetention(readJsonl(logFile), readJsonl(summaryFile), now);
  writeJsonl(logFile, result.detailed);
  writeJsonl(summaryFile, result.summaries);
  return result;
}
