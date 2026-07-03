// kanban/test/board.test.js
//
// Gate 1 tests (T1-T5) for lib/board.js against the frozen fixture.
// Run: node --test /opt/nest/kanban/test/ — fixture is immutable, fix the parser instead.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse, serialize, newId, addCard, moveCard, editCard } from '../lib/board.js';

const fixture = readFileSync(new URL('./fixture.md', import.meta.url), 'utf8');

const SETTINGS_BLOB = '%% kanban:settings\n```\n{"kanban-plugin":"board"}\n```\n%%\n';
const FRONTMATTER = '---\nkanban-plugin: board\n---\n';

test('T1 round-trip identity: serialize(parse(fixture)) === fixture byte-for-byte', () => {
  assert.equal(serialize(parse(fixture)), fixture);
});

test('T2 mutation stability: parse(serialize(x)) deep-equals x after add+move+edit', () => {
  const x = parse(fixture);
  addCard(x, 'Backlog', 'new card from test #t2 @{2026-08-01}');
  moveCard(x, 'p2serv', 'In Progress', 0);
  editCard(x, 'p5page', { text: 'Phase 5 — renamed by test #ui', done: true });
  assert.deepEqual(parse(serialize(x)), x);
});

test('T3 opaque preservation: frontmatter and settings blob byte-identical after a mutation', () => {
  assert.ok(fixture.startsWith(FRONTMATTER) && fixture.endsWith(SETTINGS_BLOB)); // fixture sanity
  const x = parse(fixture);
  editCard(x, 'p6wrap', { done: true });
  const out = serialize(x);
  assert.ok(out.startsWith(FRONTMATTER));
  assert.ok(out.endsWith(SETTINGS_BLOB));
});

test('T4 subtask adhesion: subtasks travel with a moved card, order intact', () => {
  const x = parse(fixture);
  const subtasks = x.columns.find((c) => c.name === 'In Progress').cards[0]
    .subtaskLines.filter((l) => l.trim() !== '');
  assert.equal(subtasks.length, 5); // fixture sanity: T1-T5 subtask lines
  moveCard(x, 'p1pars', 'Done', 1);
  assert.equal(x.columns.find((c) => c.name === 'In Progress').cards.length, 0);
  const lines = serialize(x).split('\n');
  const at = lines.findIndex((l) => l.endsWith('^p1pars'));
  assert.ok(at > lines.indexOf('## Done'), 'card sits under ## Done');
  assert.deepEqual(lines.slice(at + 1, at + 1 + subtasks.length), subtasks);
});

test('T5 id discipline: addCard assigns fresh non-colliding id; unknown id/column throws', () => {
  const x = parse(fixture);
  const before = new Set(x.columns.flatMap((c) => c.cards).map((c) => c.id));
  const card = addCard(x, 'Backlog', 'id test');
  assert.match(card.id, /^[a-z0-9]{6}$/);
  assert.ok(!before.has(card.id));
  assert.ok(serialize(x).includes(`id test ^${card.id}`));
  assert.throws(() => moveCard(x, 'zzzzzz', 'Done'), /unknown card id/);
  assert.throws(() => moveCard(x, 'p4hubr', 'No Such Column'), /unknown column/);
  assert.throws(() => addCard(x, 'No Such Column', 'x'), /unknown column/);
  for (let n = 0; n < 200; n++) assert.match(newId(before), /^[a-z0-9]{6}$/);
});
