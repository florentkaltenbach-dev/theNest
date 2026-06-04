// hub/static/appendages/logFormat.test.js
//
// node --test coverage for formatLogLines. Exports: nothing. Depends: ./logFormat.js, node:test, node:assert.
import { test } from "node:test";
import assert from "node:assert/strict";
import { formatLogLines } from "./logFormat.js";

test("caps output to limit, keeping the most recent lines", () => {
  const raw = Array.from({ length: 500 }, (_, i) => `line ${i}`).join("\n");
  const out = formatLogLines(raw, { limit: 10 });
  assert.equal(out.length, 10);
  assert.equal(out[0].text, "line 490");
  assert.equal(out[9].text, "line 499");
});

test("defaults to a 200-line cap", () => {
  const raw = Array.from({ length: 1000 }, (_, i) => `l${i}`).join("\n");
  assert.equal(formatLogLines(raw).length, 200);
});

test("invalid limit falls back to the default", () => {
  const raw = Array.from({ length: 300 }, (_, i) => `l${i}`).join("\n");
  assert.equal(formatLogLines(raw, { limit: 0 }).length, 200);
  assert.equal(formatLogLines(raw, { limit: -5 }).length, 200);
  assert.equal(formatLogLines(raw, { limit: NaN }).length, 200);
  assert.equal(formatLogLines(raw, { limit: "nope" }).length, 200);
});

test("HTML-escapes the message text", () => {
  const out = formatLogLines('2026-06-04T12:00:00Z INFO <script>alert("x")</script> & done');
  assert.equal(out.length, 1);
  assert.equal(out[0].text, '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; done');
  assert.ok(!out[0].text.includes("<script>"));
});

test("parses timestamp and level from well-formed docker --timestamps lines", () => {
  const out = formatLogLines("2026-06-04T12:00:00.123456789Z ERROR boom happened");
  assert.deepEqual(out[0], {
    ts: "2026-06-04T12:00:00.123456789Z",
    level: "error",
    text: "boom happened",
  });
});

test("normalizes level aliases and bracketed forms", () => {
  assert.equal(formatLogLines("2026-06-04T12:00:00Z WARNING x")[0].level, "warn");
  assert.equal(formatLogLines("2026-06-04T12:00:00Z [ERR] x")[0].level, "error");
  assert.equal(formatLogLines("2026-06-04T12:00:00Z crit x")[0].level, "fatal");
});

test("malformed lines pass through with safe defaults, not dropped", () => {
  // No timestamp, no level.
  const a = formatLogLines("just some text without structure");
  assert.equal(a.length, 1);
  assert.deepEqual(a[0], { ts: "", level: "info", text: "just some text without structure" });

  // Timestamp but no level keyword.
  const b = formatLogLines("2026-06-04T12:00:00Z plain message here");
  assert.equal(b[0].ts, "2026-06-04T12:00:00Z");
  assert.equal(b[0].level, "info");
  assert.equal(b[0].text, "plain message here");
});

test("drops blank lines but keeps every non-empty line", () => {
  const out = formatLogLines("a\n\n  \nb\n");
  assert.deepEqual(out.map((l) => l.text), ["a", "b"]);
});

test("never throws on empty, null, or non-string input", () => {
  assert.deepEqual(formatLogLines(""), []);
  assert.deepEqual(formatLogLines(null), []);
  assert.deepEqual(formatLogLines(undefined), []);
  assert.deepEqual(formatLogLines("   \n  \n"), []);
  assert.doesNotThrow(() => formatLogLines(12345));
  assert.doesNotThrow(() => formatLogLines({ weird: true }));
  assert.doesNotThrow(() => formatLogLines([null, "2026-06-04T12:00:00Z INFO ok", undefined]));
});

test("accepts an array of chunks, splitting embedded newlines", () => {
  const out = formatLogLines(["line one\nline two", "line three"]);
  assert.deepEqual(out.map((l) => l.text), ["line one", "line two", "line three"]);
});

test("calling with no arguments returns an empty array", () => {
  assert.deepEqual(formatLogLines(), []);
});
