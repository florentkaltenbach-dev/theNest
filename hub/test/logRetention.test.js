// hub/test/logRetention.test.js
//
// Tests the 7d/30d/delete request-log retention policy.
// Exports: nothing (node:test suite). Depends: node:test, ../src/logRetention.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyRetention, summarize, dayKey, DETAIL_DAYS, SUMMARY_DAYS,
} from '../src/logRetention.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-06-04T12:00:00Z');
const rec = (ageDays, over = {}) => ({
  ts: NOW - ageDays * DAY, method: 'GET', path: '/x', status: 200, ms: 10, ...over,
});

test('records younger than 7 days stay detailed', () => {
  const detailed = [rec(0), rec(3), rec(DETAIL_DAYS - 0.01)];
  const out = applyRetention(detailed, [], NOW);
  assert.equal(out.detailed.length, 3);
  assert.equal(out.summaries.length, 0);
});

test('7-day cutoff: records older than 7d leave detailed and become summaries', () => {
  const young = rec(2);
  const old = rec(DETAIL_DAYS + 1); // 8 days → summary window
  const out = applyRetention([young, old], [], NOW);
  assert.deepEqual(out.detailed, [young], 'only the young record stays detailed');
  assert.equal(out.summaries.length, 1, 'the 8-day-old record is summarized');
  assert.equal(out.summaries[0].day, dayKey(old.ts));
  assert.equal(out.summaries[0].count, 1);
});

test('detailed → summary transition aggregates same-day records', () => {
  const base = NOW - (DETAIL_DAYS + 2) * DAY; // ~9 days old, same UTC day
  const day = dayKey(base);
  const detailed = [
    { ts: base, method: 'GET', path: '/a', status: 200, ms: 10 },
    { ts: base + 1000, method: 'POST', path: '/a', status: 500, ms: 30 },
    { ts: base + 2000, method: 'GET', path: '/b', status: 404, ms: 20 },
  ];
  const out = applyRetention(detailed, [], NOW);
  assert.equal(out.detailed.length, 0);
  assert.equal(out.summaries.length, 1);
  const s = out.summaries[0];
  assert.equal(s.day, day);
  assert.equal(s.count, 3);
  assert.equal(s.errors, 2, '500 and 404 count as errors');
  assert.equal(s.avgMs, 20, '(10+30+20)/3');
  assert.deepEqual(s.methods, { GET: 2, POST: 1 });
});

test('30-day cutoff: records older than 30 days are deleted, not summarized', () => {
  const stale = rec(SUMMARY_DAYS + 5); // 35 days old
  const summaryAge = rec(15);          // 15 days → summary window
  const out = applyRetention([stale, summaryAge], [], NOW);
  assert.equal(out.detailed.length, 0);
  assert.equal(out.summaries.length, 1, 'only the in-window record survives as a summary');
  assert.equal(out.summaries[0].day, dayKey(summaryAge.ts));
  assert.ok(
    !out.summaries.some((s) => s.day === dayKey(stale.ts)),
    'the 35-day-old record leaves no summary',
  );
});

test('summary days older than 30 days are pruned', () => {
  const oldSummary = { summary: true, day: dayKey(NOW - 40 * DAY), count: 9, errors: 0, totalMs: 90, methods: { GET: 9 } };
  const freshSummary = { summary: true, day: dayKey(NOW - 10 * DAY), count: 2, errors: 0, totalMs: 20, methods: { GET: 2 } };
  const out = applyRetention([], [oldSummary, freshSummary], NOW);
  assert.equal(out.summaries.length, 1);
  assert.equal(out.summaries[0].day, freshSummary.day);
});

test('existing summary for a day merges with newly-summarized records of that day', () => {
  const ts = NOW - (DETAIL_DAYS + 1) * DAY; // 8 days old
  const day = dayKey(ts);
  const existing = { summary: true, day, count: 5, errors: 1, totalMs: 50, methods: { GET: 5 } };
  const out = applyRetention([{ ts, method: 'POST', path: '/y', status: 500, ms: 30 }], [existing], NOW);
  assert.equal(out.summaries.length, 1);
  const s = out.summaries[0];
  assert.equal(s.count, 6);
  assert.equal(s.errors, 2);
  assert.deepEqual(s.methods, { GET: 5, POST: 1 });
  assert.equal(s.avgMs, Math.round(80 / 6));
});

test('boundary: exactly 30 days old is summarized, older is deleted', () => {
  const exactly30 = rec(SUMMARY_DAYS);  // ts === deleteCutoff → kept as summary
  const past31 = rec(SUMMARY_DAYS + 1); // clearly past 30d, different day → deleted
  const out = applyRetention([exactly30, past31], [], NOW);
  const days = out.summaries.map((s) => s.day);
  assert.ok(days.includes(dayKey(exactly30.ts)), '30-day-old record is summarized');
  assert.ok(!days.includes(dayKey(past31.ts)), '31-day-old record is deleted, no summary');
});

test('summarize ignores records without a numeric ts', () => {
  const out = summarize([{ method: 'GET' }, { ts: NOW, method: 'GET', status: 200, ms: 1 }]);
  assert.equal(out.length, 1);
  assert.equal(out[0].count, 1);
});

test('retention policy constants match the Nest.md spec', () => {
  assert.equal(DETAIL_DAYS, 7);
  assert.equal(SUMMARY_DAYS, 30);
});
