// scripts/kanban-mcp-server.mjs
//
// Stdio MCP server exposing the Nest kanban board as tools. Zero npm deps:
// JSON-RPC 2.0 over newline-delimited stdin/stdout, one fetch per tool call to
// ${NEST_HUB_URL}/api/kanban/*. Depends: NEST_KANBAN_TOKEN (required),
// NEST_HUB_URL (default https://nest.kaltenbach.dev). Launched by
// run-kanban-mcp.sh. Exports: nothing (entrypoint).

import { createInterface } from 'node:readline';

const HUB_URL = (process.env.NEST_HUB_URL || 'https://nest.kaltenbach.dev').replace(/\/$/, '');
const TOKEN = process.env.NEST_KANBAN_TOKEN;
if (!TOKEN) {
  process.stderr.write('kanban-mcp-server: NEST_KANBAN_TOKEN unset\n');
  process.exit(1);
}

const PROTOCOL_VERSION = '2024-11-05';
const SERVER_INFO = { name: 'nest-kanban', version: '1.0.0' };

const TOOLS = [
  {
    name: 'list_cards',
    description: 'List kanban board cards, optionally filtered to one column.',
    inputSchema: { type: 'object', properties: { column: { type: 'string', description: 'Column name to filter by (e.g. Backlog, In Progress, Done)' } } },
  },
  {
    name: 'create_card',
    description: 'Create a new card in a kanban column.',
    inputSchema: {
      type: 'object',
      properties: {
        column: { type: 'string', description: 'Target column name' },
        text: { type: 'string', description: 'Card text' },
      },
      required: ['column', 'text'],
    },
  },
  {
    name: 'move_card',
    description: 'Move a card to another column, optionally at a specific position.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Card id (6-char block id, without ^)' },
        column: { type: 'string', description: 'Target column name' },
        position: { type: 'number', description: 'Zero-based position within the target column' },
      },
      required: ['id', 'column'],
    },
  },
  {
    name: 'complete_card',
    description: 'Mark a card as done.',
    inputSchema: { type: 'object', properties: { id: { type: 'string', description: 'Card id' } }, required: ['id'] },
  },
  {
    name: 'edit_card',
    description: 'Replace the text of a card.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Card id' },
        text: { type: 'string', description: 'New card text' },
      },
      required: ['id', 'text'],
    },
  },
];

/** HTTP failure carrying the response body for the tool error result. */
class HttpError extends Error {
  /** @param {number} status @param {string} body */
  constructor(status, body) {
    super(`HTTP ${status}: ${body}`);
    this.status = status;
    this.body = body;
  }
}

/**
 * One authenticated request to the hub kanban API.
 * @param {string} method HTTP method
 * @param {string} path path under the hub origin, e.g. /api/kanban/board
 * @param {Object} [body] JSON body for mutations
 * @returns {Promise<any>} parsed JSON response
 */
async function api(method, path, body) {
  const res = await fetch(HUB_URL + path, {
    method,
    headers: {
      authorization: `Bearer ${TOKEN}`,
      ...(body !== undefined && { 'content-type': 'application/json' }),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new HttpError(res.status, text);
  return text ? JSON.parse(text) : {};
}

/**
 * Render board JSON as compact readable text, optionally one column only.
 * @param {{columns: Array<{name: string, cards: Array<Object>}>}} board
 * @param {string} [column] case-insensitive column name filter
 * @returns {string}
 */
function formatBoard(board, column) {
  const cols = column
    ? board.columns.filter((c) => c.name.toLowerCase() === column.toLowerCase())
    : board.columns;
  if (column && cols.length === 0) {
    const names = board.columns.map((c) => c.name).join(', ');
    return `No column named "${column}". Columns: ${names}`;
  }
  return cols
    .map((c) => {
      const cards = c.cards.map((k) => `- [${k.done ? 'x' : ' '}] ${k.text}${k.id ? ` ^${k.id}` : ''}`);
      return [`${c.name} (${c.cards.length})`, ...cards].join('\n');
    })
    .join('\n\n');
}

/**
 * Execute one tool call against the hub.
 * @param {string} name tool name
 * @param {Object} args tool arguments
 * @returns {Promise<string>} human-readable result text
 */
async function runTool(name, args) {
  switch (name) {
    case 'list_cards':
      return formatBoard(await api('GET', '/api/kanban/board'), args.column);
    case 'create_card': {
      const card = await api('POST', '/api/kanban/cards', { column: args.column, text: args.text });
      return `Created in ${args.column}: ${card.text} ^${card.id}`;
    }
    case 'move_card': {
      const body = { column: args.column };
      if (args.position !== undefined) body.position = args.position;
      const card = await api('PATCH', `/api/kanban/cards/${args.id}`, body);
      return `Moved ^${args.id} to ${args.column}: ${card.text}`;
    }
    case 'complete_card': {
      const card = await api('PATCH', `/api/kanban/cards/${args.id}`, { done: true });
      return `Completed ^${args.id}: ${card.text}`;
    }
    case 'edit_card': {
      const card = await api('PATCH', `/api/kanban/cards/${args.id}`, { text: args.text });
      return `Edited ^${args.id}: ${card.text}`;
    }
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

/** Write one JSON-RPC message to stdout, newline-delimited. @param {Object} msg */
function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

/**
 * Dispatch one parsed JSON-RPC request; replies via send() when id is present.
 * @param {{jsonrpc: string, id?: any, method: string, params?: Object}} req
 */
async function handle(req) {
  const { id, method, params } = req;
  if (method === 'notifications/initialized' || (id === undefined && method?.startsWith('notifications/'))) return;
  if (method === 'initialize') {
    return send({ jsonrpc: '2.0', id, result: { protocolVersion: PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo: SERVER_INFO } });
  }
  if (method === 'ping') return send({ jsonrpc: '2.0', id, result: {} });
  if (method === 'tools/list') return send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
  if (method === 'tools/call') {
    try {
      const text = await runTool(params?.name, params?.arguments ?? {});
      return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }] } });
    } catch (err) {
      const text = err instanceof HttpError ? err.body : String(err?.message ?? err);
      return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }], isError: true } });
    }
  }
  if (id !== undefined) {
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
  }
}

const rl = createInterface({ input: process.stdin });
let inFlight = Promise.resolve();
rl.on('line', (line) => {
  if (!line.trim()) return;
  let req;
  try {
    req = JSON.parse(line);
  } catch {
    return send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
  }
  const p = handle(req).catch((err) => process.stderr.write(`kanban-mcp-server: ${err}\n`));
  inFlight = inFlight.then(() => p);
});
// stdin closed: drain in-flight tool calls before exiting so piped batches get all replies
rl.on('close', () => { inFlight.then(() => process.exit(0)); });
