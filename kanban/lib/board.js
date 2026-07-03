// kanban/lib/board.js
//
// Obsidian Kanban markdown: line-based parse/serialize + pure mutation helpers.
// Exports: parse, serialize, newId, addCard, moveCard, editCard, deleteCard. Depends: nothing.

// Line placement rules (applied consistently, see checklist 1.2):
// - preamble  = everything before the first "## " line, verbatim.
// - postamble = everything from the first line starting "%%" onward (settings
//   blob, archive, trailing newline), verbatim.
// - Unrecognized lines inside a column (subtasks, blanks, comments) attach to
//   the previous card's subtaskLines; lines before the first card of a column
//   go to that column's otherLines. Blank separator lines therefore travel
//   with the card above them.
// Card.raw is the exact source line; mutations regenerate it via renderCard,
// so serialize() always emits raw — untouched cards stay byte-identical.

const CARD_RE = /^- \[( |x)\] (.*)$/;
const ID_RE = / \^([a-z0-9]{6})$/;
const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';

/** Parse one raw card line into a card object. @param {string} line */
function parseCardLine(line) {
  const m = line.match(CARD_RE);
  let text = m[2];
  let id = null;
  const idm = text.match(ID_RE);
  if (idm) { id = idm[1]; text = text.slice(0, idm.index); }
  return {
    id,
    text,
    done: m[1] === 'x',
    tags: [...text.matchAll(/(?:^|\s)#([\w/-]+)/g)].map((t) => t[1]),
    due: text.match(/@\{(\d{4}-\d{2}-\d{2})\}/)?.[1] ?? null,
    subtaskLines: [],
    raw: line,
  };
}

/** Regenerate a card line from its fields. @param {Object} card */
function renderCard(card) {
  return `- [${card.done ? 'x' : ' '}] ${card.text}${card.id ? ` ^${card.id}` : ''}`;
}

/** Parse board markdown into { preamble, columns, postamble }. @param {string} text */
export function parse(text) {
  const lines = text.split('\n');
  let i = 0;
  while (i < lines.length && !lines[i].startsWith('## ')) i++;
  if (i === lines.length) return { preamble: text, columns: [], postamble: '' };
  const preamble = lines.slice(0, i).join('\n') + '\n';
  let postStart = lines.findIndex((l, n) => n >= i && l.startsWith('%%'));
  // no settings blob: a trailing '' split artifact stands for the final newline
  if (postStart === -1) postStart = lines.at(-1) === '' ? lines.length - 1 : lines.length;
  const columns = [];
  let col = null;
  let card = null;
  for (; i < postStart; i++) {
    const line = lines[i];
    if (line.startsWith('## ')) {
      col = { name: line.slice(3), otherLines: [], cards: [] };
      columns.push(col);
      card = null;
    } else if (CARD_RE.test(line)) {
      card = parseCardLine(line);
      col.cards.push(card);
    } else if (card) {
      card.subtaskLines.push(line);
    } else {
      col.otherLines.push(line);
    }
  }
  return { preamble, columns, postamble: lines.slice(postStart).join('\n') };
}

/** Reassemble board markdown from verbatim parts. @param {Object} board */
export function serialize(board) {
  let out = board.preamble;
  for (const col of board.columns) {
    out += `## ${col.name}\n`;
    for (const l of col.otherLines) out += l + '\n';
    for (const c of col.cards) {
      out += c.raw + '\n';
      for (const l of c.subtaskLines) out += l + '\n';
    }
  }
  return out + board.postamble;
}

/** Fresh 6-char base36 id, collision-checked. @param {Iterable<string>} existingIds */
export function newId(existingIds) {
  const taken = new Set(existingIds);
  let id;
  do {
    id = Array.from({ length: 6 }, () => ALPHABET[(Math.random() * 36) | 0]).join('');
  } while (taken.has(id));
  return id;
}

/** @param {Object} board @param {string} name */
function findColumn(board, name) {
  const col = board.columns.find((c) => c.name === name);
  if (!col) throw new Error(`unknown column: ${name}`);
  return col;
}

/** @param {Object} board @param {string} id */
function findCard(board, id) {
  for (const col of board.columns) {
    const index = col.cards.findIndex((c) => c.id === id);
    if (index !== -1) return { col, index, card: col.cards[index] };
  }
  throw new Error(`unknown card id: ${id}`);
}

/** Pop trailing blank separator lines off a line array. @param {string[]} lines */
function takeTrailingBlanks(lines) {
  const blanks = [];
  while (lines.length && lines.at(-1).trim() === '') blanks.unshift(lines.pop());
  return blanks;
}

/** Push blanks onto dest unless it already ends in a blank (avoid doubling gaps). @param {string[]} dest @param {string[]} blanks */
function giveBackBlanks(dest, blanks) {
  if (blanks.length && !(dest.length && dest.at(-1).trim() === '')) dest.push(...blanks);
}

/** Append a card to a column; returns the created card. @param {Object} board @param {string} column @param {string} text */
export function addCard(board, column, text) {
  const col = findColumn(board, column);
  const ids = board.columns.flatMap((c) => c.cards).map((c) => c.id).filter(Boolean);
  const card = parseCardLine(`- [ ] ${text} ^${newId(ids)}`);
  const prev = col.cards.at(-1);
  // take over the previous card's trailing blank separator so the new card lands
  // inside the column gap; first card in an empty column synthesizes the gap
  if (prev) card.subtaskLines = takeTrailingBlanks(prev.subtaskLines);
  else if (col.otherLines.at(-1)?.trim() === '') card.subtaskLines = [''];
  col.cards.push(card);
  return card;
}

/** Move a card; real subtaskLines travel with it, blank separator lines stay at the gaps. @param {Object} board @param {string} id @param {string} column @param {number} [position] */
export function moveCard(board, id, column, position) {
  const { col: from, index, card } = findCard(board, id);
  const to = findColumn(board, column);
  from.cards.splice(index, 1);
  giveBackBlanks(index > 0 ? from.cards[index - 1].subtaskLines : from.otherLines,
    takeTrailingBlanks(card.subtaskLines));
  const pos = Math.max(0, Math.min(position ?? to.cards.length, to.cards.length));
  if (pos === to.cards.length) {
    const donor = to.cards.at(-1);
    if (donor) card.subtaskLines.push(...takeTrailingBlanks(donor.subtaskLines));
    else if (to.otherLines.at(-1)?.trim() === '' && card.subtaskLines.at(-1)?.trim() !== '')
      card.subtaskLines.push('');
  }
  to.cards.splice(pos, 0, card);
  return card;
}

/** Edit text/done; tags, due and raw are re-derived. @param {Object} board @param {string} id @param {{text?: string, done?: boolean}} patch */
export function editCard(board, id, { text, done } = {}) {
  const { card } = findCard(board, id);
  if (text !== undefined) card.text = text;
  if (done !== undefined) card.done = done;
  const fresh = parseCardLine(renderCard(card));
  Object.assign(card, { tags: fresh.tags, due: fresh.due, raw: fresh.raw });
  return card;
}

/** Remove a card; returns the removed card. @param {Object} board @param {string} id */
export function deleteCard(board, id) {
  const { col, index, card } = findCard(board, id);
  col.cards.splice(index, 1);
  // hand trailing blank separator lines back to the previous card / column so the gap survives
  giveBackBlanks(index > 0 ? col.cards[index - 1].subtaskLines : col.otherLines,
    takeTrailingBlanks(card.subtaskLines));
  return card;
}
