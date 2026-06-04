// hub/static/i18n/strings.js
//
// No-build i18n string tables (en/de) + t() lookup and persisted locale.
// Exports: en, de, LOCALES, t(key, locale?), getLocale(), setLocale(loc).
// Depends: globalThis.localStorage (browser native; stubbable in node --test).

/** Persisted-locale storage key. */
export const STORAGE_KEY = 'nest-locale';

/** Default locale when none is persisted or an unknown one is requested. */
export const DEFAULT_LOCALE = 'en';

/**
 * English string table. Every key here MUST also exist in `de` (parity is
 * asserted by strings.test.js).
 * @type {Record<string, string>}
 */
export const en = {
  'nav.dashboard': 'Dashboard',
  'nav.servers': 'Servers',
  'nav.scripts': 'Scripts',
  'nav.settings': 'Settings',
  'dashboard.title': 'Dashboard',
  'dashboard.fleet': 'Fleet',
  'dashboard.activity': 'Activity (last 24h)',
  'dashboard.loading': 'Loading…',
  'locale.label': 'Language',
  'locale.toggle': 'DE',
};

/**
 * German string table. Keys must match `en` exactly.
 * @type {Record<string, string>}
 */
export const de = {
  'nav.dashboard': 'Übersicht',
  'nav.servers': 'Server',
  'nav.scripts': 'Skripte',
  'nav.settings': 'Einstellungen',
  'dashboard.title': 'Übersicht',
  'dashboard.fleet': 'Flotte',
  'dashboard.activity': 'Aktivität (letzte 24 h)',
  'dashboard.loading': 'Lädt…',
  'locale.label': 'Sprache',
  'locale.toggle': 'EN',
};

/** Locale code → string table. */
export const LOCALES = { en, de };

/**
 * Read the active locale from localStorage, defaulting to DEFAULT_LOCALE.
 * Safe to call where localStorage is absent (returns the default).
 * @returns {string}
 */
export function getLocale() {
  try {
    const loc = globalThis.localStorage?.getItem(STORAGE_KEY);
    return loc && LOCALES[loc] ? loc : DEFAULT_LOCALE;
  } catch {
    return DEFAULT_LOCALE;
  }
}

/**
 * Persist the active locale. Unknown locales fall back to DEFAULT_LOCALE.
 * @param {string} loc
 * @returns {string} the locale actually stored
 */
export function setLocale(loc) {
  const next = LOCALES[loc] ? loc : DEFAULT_LOCALE;
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, next);
  } catch {
    /* no localStorage (e.g. private mode): in-memory caller falls back */
  }
  return next;
}

/**
 * Look up a translated string.
 * - Unknown locale falls back to the English table.
 * - Unknown key returns the key itself (so missing strings are visible).
 * @param {string} key
 * @param {string} [locale] defaults to the persisted active locale
 * @returns {string}
 */
export function t(key, locale = getLocale()) {
  const table = LOCALES[locale] || en;
  return key in table ? table[key] : key;
}
