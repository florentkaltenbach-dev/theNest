// kanban/server.js
//
// Kanban HTTP service: binds 127.0.0.1:3100, JSON API over one Obsidian board.md.
// No auth — the hub proxy is the only caller. Depends: KANBAN_HOST/PORT/BOARD env.

import { createServer } from 'node:http';
import { readFile, writeFile, rename } from 'node:fs/promises';
import { parse, serialize, addCard, moveCard, editCard, deleteCard } from './lib/board.js';

const HOST = process.env.KANBAN_HOST ?? '127.0.0.1';
const PORT = Number(process.env.KANBAN_PORT ?? 3100);
const BOARD = process.env.KANBAN_BOARD ?? '/opt/nest/data/kanban/board.md';

// All mutations chain onto this promise — the entire concurrency model.
let queue = Promise.resolve();

/** @param {import('node:http').ServerResponse} res */
function send(res, status, body, type = 'application/json') {
  const data = type === 'application/json' ? JSON.stringify(body) : body;
  res.writeHead(status, { 'content-type': type });
  res.end(data);
}

/** Read + parse the board file fresh (no cache). Returns null after replying 503. */
async function loadBoard(res) {
  try {
    return parse(await readFile(BOARD, 'utf8'));
  } catch {
    send(res, 503, { error: 'board unparseable' });
    return null;
  }
}

/** Atomic write: temp file in same dir, then rename over board.md. @param {string} text */
async function writeBoard(text) {
  await writeFile(`${BOARD}.tmp`, text);
  await rename(`${BOARD}.tmp`, BOARD);
}

/** Collect request body; replies 400 and returns null on malformed JSON. */
async function jsonBody(req, res) {
  try {
    const raw = await new Promise((resolve, reject) => {
      let data = '';
      req.on('data', (c) => { data += c; if (data.length > 1e6) reject(new Error('too large')); });
      req.on('end', () => resolve(data));
      req.on('error', reject);
    });
    const body = JSON.parse(raw || '{}');
    if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new Error('not an object');
    return body;
  } catch {
    send(res, 400, { error: 'malformed JSON body' });
    return null;
  }
}

/** Queue a mutation: read fresh, apply fn(board), atomic-write, reply. Unknown id/column → 404. */
function mutate(res, fn, status = 200) {
  const run = queue.then(async () => {
    const board = await loadBoard(res);
    if (!board) return; // 503 already sent, nothing written
    let out;
    try {
      out = fn(board);
    } catch (e) {
      return send(res, /^unknown /.test(e.message) ? 404 : 500, { error: e.message });
    }
    await writeBoard(serialize(board));
    send(res, status, out);
  });
  queue = run.catch(() => {}); // keep the chain alive after failures
  return run;
}

/** @param {import('node:http').IncomingMessage} req */
async function handle(req, res) {
  const path = new URL(req.url, 'http://localhost').pathname;

  if (req.method === 'GET' && path === '/health') return send(res, 200, { ok: true });
  if (req.method === 'GET' && path === '/raw')
    return send(res, 200, await readFile(BOARD, 'utf8'), 'text/markdown');
  if (req.method === 'GET' && path === '/board') {
    const board = await loadBoard(res);
    if (board) send(res, 200, board);
    return;
  }

  if (req.method === 'POST' && path === '/cards') {
    const body = await jsonBody(req, res);
    if (!body) return;
    if (typeof body.column !== 'string' || typeof body.text !== 'string' || !body.text.trim())
      return send(res, 400, { error: 'need {column, text}' });
    return mutate(res, (b) => addCard(b, body.column, body.text.trim()), 201);
  }

  const card = path.match(/^\/cards\/([a-z0-9]{6})$/);
  if (card && req.method === 'PATCH') {
    const body = await jsonBody(req, res);
    if (!body) return;
    const { column, position, text, done } = body;
    if ((column !== undefined && typeof column !== 'string') ||
        (position !== undefined && !Number.isInteger(position)) ||
        (text !== undefined && (typeof text !== 'string' || !text.trim())) ||
        (done !== undefined && typeof done !== 'boolean'))
      return send(res, 400, { error: 'bad field type in {column?, position?, text?, done?}' });
    if (column === undefined && position === undefined && text === undefined && done === undefined)
      return send(res, 400, { error: 'empty patch' });
    return mutate(res, (b) => {
      let c = null;
      if (text !== undefined || done !== undefined) c = editCard(b, card[1], { text: text?.trim(), done });
      if (column !== undefined || position !== undefined) {
        const cur = b.columns.find((col) => col.cards.some((k) => k.id === card[1]));
        c = moveCard(b, card[1], column ?? cur?.name ?? '', position);
      }
      return c;
    });
  }
  if (card && req.method === 'DELETE')
    return mutate(res, (b) => (deleteCard(b, card[1]), { ok: true }));

  send(res, 404, { error: 'not found' });
}

createServer((req, res) => {
  handle(req, res).catch((e) => {
    console.error(e);
    if (!res.headersSent) send(res, 500, { error: 'internal error' });
  });
}).listen(PORT, HOST, () => console.log(`nest-kanban listening on ${HOST}:${PORT}, board=${BOARD}`));
