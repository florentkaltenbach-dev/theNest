// hub/static/i18n/strings.test.js
//
// node --test coverage for the i18n layer: t() lookup/fallbacks, en/de key
// parity, and getLocale()/setLocale() round-trip via a localStorage stub.

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  en,
  de,
  t,
  getLocale,
  setLocale,
  STORAGE_KEY,
  DEFAULT_LOCALE,
} from './strings.js';

/** Minimal localStorage stub mirroring the Web Storage getItem/setItem API. */
function installStorageStub() {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  };
}

beforeEach(() => {
  installStorageStub();
});

test('t() returns the string for the active locale', () => {
  setLocale('de');
  assert.equal(t('dashboard.title'), 'Übersicht');
  setLocale('en');
  assert.equal(t('dashboard.title'), 'Dashboard');
});

test('t() honours an explicit locale argument', () => {
  assert.equal(t('dashboard.fleet', 'de'), 'Flotte');
  assert.equal(t('dashboard.fleet', 'en'), 'Fleet');
});

test('t() falls back to en for an unknown locale', () => {
  assert.equal(t('dashboard.title', 'fr'), en['dashboard.title']);
});

test('t() returns the key itself for an unknown key', () => {
  assert.equal(t('does.not.exist'), 'does.not.exist');
  assert.equal(t('does.not.exist', 'de'), 'does.not.exist');
});

test('every key in en exists in de (parity)', () => {
  const enKeys = Object.keys(en).sort();
  const deKeys = Object.keys(de).sort();
  const missingInDe = enKeys.filter((k) => !(k in de));
  const extraInDe = deKeys.filter((k) => !(k in en));
  assert.deepEqual(missingInDe, [], `keys missing from de: ${missingInDe}`);
  assert.deepEqual(extraInDe, [], `keys not present in en: ${extraInDe}`);
  assert.deepEqual(enKeys, deKeys);
});

test('getLocale() defaults to en', () => {
  assert.equal(getLocale(), DEFAULT_LOCALE);
  assert.equal(DEFAULT_LOCALE, 'en');
});

test('getLocale()/setLocale() round-trip via localStorage', () => {
  assert.equal(setLocale('de'), 'de');
  assert.equal(globalThis.localStorage.getItem(STORAGE_KEY), 'de');
  assert.equal(getLocale(), 'de');
  setLocale('en');
  assert.equal(getLocale(), 'en');
});

test('setLocale() rejects unknown locales, falling back to en', () => {
  assert.equal(setLocale('fr'), DEFAULT_LOCALE);
  assert.equal(getLocale(), 'en');
});
