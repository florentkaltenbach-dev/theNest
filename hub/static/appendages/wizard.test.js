// hub/static/appendages/wizard.test.js
//
// node --test coverage for the pure wizard step model.
// Exports: none (test file). Depends: node:test, node:assert, ./wizard.js

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createWizard,
  next,
  prev,
  canAdvance,
  isComplete,
  setField,
} from './wizard.js';

const STEPS = [
  { id: 'select', title: 'Select appendage', required: ['appendageId'] },
  { id: 'host', title: 'Choose host', required: ['hostname'] },
  { id: 'confirm', title: 'Confirm', required: ['confirm'] },
];

/** Fill every required field across all steps. */
function fillAll(state) {
  let s = state;
  s = setField(s, 'appendageId', 'hermes');
  s = setField(s, 'hostname', 'nest');
  s = setField(s, 'confirm', 'yes');
  return s;
}

test('createWizard starts at the first step with no values', () => {
  const s = createWizard(STEPS);
  assert.equal(s.index, 0);
  assert.deepEqual(s.values, {});
  assert.equal(s.steps.length, 3);
});

test('createWizard rejects empty/invalid step lists', () => {
  assert.throws(() => createWizard([]));
  assert.throws(() => createWizard(null));
});

test('canAdvance is false when required fields are unfilled, true when filled', () => {
  let s = createWizard(STEPS);
  assert.equal(canAdvance(s), false);
  s = setField(s, 'appendageId', 'hermes');
  assert.equal(canAdvance(s), true);
});

test('whitespace-only values do not satisfy required fields', () => {
  let s = createWizard(STEPS);
  s = setField(s, 'appendageId', '   ');
  assert.equal(canAdvance(s), false);
});

test('next refuses to advance past an incomplete step', () => {
  const s = createWizard(STEPS);
  const moved = next(s);
  assert.equal(moved.index, 0);
});

test('next advances when the current step is satisfied', () => {
  let s = createWizard(STEPS);
  s = setField(s, 'appendageId', 'hermes');
  s = next(s);
  assert.equal(s.index, 1);
});

test('next never goes past the last step', () => {
  let s = fillAll(createWizard(STEPS));
  s = next(s); // -> 1
  s = next(s); // -> 2
  s = next(s); // clamp at 2
  s = next(s);
  assert.equal(s.index, 2);
});

test('prev never goes before the first step', () => {
  let s = createWizard(STEPS);
  s = prev(s);
  assert.equal(s.index, 0);
});

test('prev steps back one at a time', () => {
  let s = fillAll(createWizard(STEPS));
  s = next(s);
  s = next(s);
  assert.equal(s.index, 2);
  s = prev(s);
  assert.equal(s.index, 1);
});

test('isComplete is only true on the final step with all required satisfied', () => {
  let s = fillAll(createWizard(STEPS));
  assert.equal(isComplete(s), false); // still on step 0
  s = next(s);
  assert.equal(isComplete(s), false); // step 1
  s = next(s);
  assert.equal(s.index, 2);
  assert.equal(isComplete(s), true); // final step, all filled
});

test('isComplete is false on the final step when a required field is missing', () => {
  let s = createWizard(STEPS);
  // Reach the final step with all fields filled...
  s = fillAll(s);
  s = next(s);
  s = next(s);
  assert.equal(isComplete(s), true);
  // ...then clear an earlier required field.
  s = setField(s, 'appendageId', '');
  assert.equal(isComplete(s), false);
});

test('transitions return new objects and never mutate their input', () => {
  const s0 = createWizard(STEPS);
  const s1 = setField(s0, 'appendageId', 'hermes');
  assert.notEqual(s0, s1);
  assert.deepEqual(s0.values, {}); // original untouched
  assert.equal(s1.values.appendageId, 'hermes');

  const s2 = next(s1);
  assert.notEqual(s1, s2);
  assert.equal(s1.index, 0); // original untouched

  const s3 = prev(s2);
  assert.notEqual(s2, s3);
  assert.equal(s2.index, 1); // original untouched
});

test('state objects are frozen (immutable)', () => {
  const s = createWizard(STEPS);
  assert.throws(() => {
    s.index = 5;
  }, TypeError);
  assert.throws(() => {
    s.values.appendageId = 'x';
  }, TypeError);
});
