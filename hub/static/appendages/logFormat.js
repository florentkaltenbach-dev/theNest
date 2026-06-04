// hub/static/appendages/logFormat.js
//
// Pure, DOM-free parser for appendage container logs. Exports: formatLogLines(raw, opts). Depends: nothing (browser + node --test).

/** @typedef {{ ts: string, level: string, text: string }} LogLine */

const DEFAULT_LIMIT = 200;

// Leading RFC3339 timestamp as emitted by `docker logs --timestamps`.
const TS_RE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)\s+([\s\S]*)$/;

// Optional severity token (bare or bracketed) at the start of the message.
const LEVEL_RE = /^\[?(ERROR|ERR|WARNING|WARN|INFO|DEBUG|TRACE|FATAL|CRITICAL|CRIT)\]?[:\-]?\s+([\s\S]*)$/i;

const LEVEL_CANON = {
  err: "error", error: "error",
  warn: "warn", warning: "warn",
  info: "info",
  debug: "debug",
  trace: "trace",
  fatal: "fatal", crit: "fatal", critical: "fatal",
};

/**
 * HTML-escape a string so it is safe to inject into innerHTML.
 * @param {string} s
 * @returns {string}
 */
function esc(s) {
  return String(s ?? "").replace(/[&<>"]/g, (m) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[m]));
}

/**
 * Parse a single raw log line into a structured entry. Never throws; lines
 * missing a timestamp or level fall back to safe defaults rather than being
 * dropped.
 * @param {string} line
 * @returns {LogLine}
 */
function parseLine(line) {
  let rest = String(line ?? "");
  let ts = "";
  const tsMatch = TS_RE.exec(rest);
  if (tsMatch) {
    ts = tsMatch[1];
    rest = tsMatch[2];
  }
  let level = "info";
  const lvlMatch = LEVEL_RE.exec(rest);
  if (lvlMatch) {
    level = LEVEL_CANON[lvlMatch[1].toLowerCase()] || "info";
    rest = lvlMatch[2];
  }
  return { ts, level, text: esc(rest) };
}

/**
 * Parse raw container log output into structured, HTML-escaped lines, capped
 * to the most recent `limit` entries. Tolerates empty, null, or malformed
 * input — it never throws and never silently drops a non-empty line.
 * @param {string|string[]} raw - log text (or array of lines/chunks)
 * @param {{ limit?: number }} [opts]
 * @returns {LogLine[]}
 */
export function formatLogLines(raw, opts = {}) {
  let limit = Number(opts && opts.limit);
  if (!Number.isFinite(limit) || limit <= 0) limit = DEFAULT_LIMIT;
  limit = Math.floor(limit);

  const chunks = Array.isArray(raw) ? raw : [raw];
  const lines = [];
  for (const chunk of chunks) {
    const s = chunk == null ? "" : String(chunk);
    for (const line of s.split(/\r?\n/)) {
      if (line.trim() !== "") lines.push(line);
    }
  }

  const recent = lines.slice(-limit);
  return recent.map(parseLine);
}

export default formatLogLines;
