// hub/static/appendages/wizard.js
//
// Pure, DOM-free step model for the /appendages install wizard.
// Exports: createWizard, next, prev, canAdvance, isComplete, setField. Depends: none

/**
 * @typedef {Object} WizardStep
 * @property {string} id          Stable step identifier.
 * @property {string} [title]     Human-readable step title.
 * @property {string[]} [required] Field names that must be filled to advance.
 * @property {Array<Object>} [fields] Optional field descriptors for rendering.
 */

/**
 * @typedef {Object} WizardState
 * @property {WizardStep[]} steps           The (frozen) step definitions.
 * @property {number} index                 Current step index.
 * @property {Object<string,*>} values      Collected field values.
 */

/**
 * A value counts as "filled" when it is present and not blank/whitespace.
 * @param {*} v
 * @returns {boolean}
 */
function isFilled(v) {
  return v !== undefined && v !== null && String(v).trim() !== '';
}

/**
 * Are every required field of `step` satisfied by `values`?
 * @param {WizardStep} step
 * @param {Object<string,*>} values
 * @returns {boolean}
 */
function requiredFilled(step, values) {
  const required = (step && step.required) || [];
  return required.every((name) => isFilled(values[name]));
}

/**
 * Build a frozen state object. Inputs are copied so transitions never mutate
 * the caller's state.
 * @param {WizardStep[]} steps
 * @param {number} index
 * @param {Object<string,*>} values
 * @returns {WizardState}
 */
function makeState(steps, index, values) {
  return Object.freeze({
    steps,
    index,
    values: Object.freeze({ ...values }),
  });
}

/**
 * Create the initial wizard state from a static step definition.
 * @param {WizardStep[]} steps
 * @returns {WizardState}
 */
export function createWizard(steps) {
  if (!Array.isArray(steps) || steps.length === 0) {
    throw new Error('createWizard: steps must be a non-empty array');
  }
  return makeState(Object.freeze([...steps]), 0, {});
}

/**
 * Can the current step be advanced past? True iff its required fields are filled.
 * @param {WizardState} state
 * @returns {boolean}
 */
export function canAdvance(state) {
  return requiredFilled(state.steps[state.index], state.values);
}

/**
 * Advance to the next step. Stays in bounds and refuses to advance past an
 * incomplete step. Always returns a new state object.
 * @param {WizardState} state
 * @returns {WizardState}
 */
export function next(state) {
  const last = state.steps.length - 1;
  const index = canAdvance(state) && state.index < last ? state.index + 1 : state.index;
  return makeState(state.steps, index, state.values);
}

/**
 * Step back. Never goes before the first step. Always returns a new state.
 * @param {WizardState} state
 * @returns {WizardState}
 */
export function prev(state) {
  const index = Math.max(0, state.index - 1);
  return makeState(state.steps, index, state.values);
}

/**
 * Set a field value, returning a new state. Never mutates the input.
 * @param {WizardState} state
 * @param {string} name
 * @param {*} value
 * @returns {WizardState}
 */
export function setField(state, name, value) {
  return makeState(state.steps, state.index, { ...state.values, [name]: value });
}

/**
 * Complete only on the final step with every step's required fields satisfied.
 * @param {WizardState} state
 * @returns {boolean}
 */
export function isComplete(state) {
  const last = state.steps.length - 1;
  if (state.index !== last) return false;
  return state.steps.every((step) => requiredFilled(step, state.values));
}
