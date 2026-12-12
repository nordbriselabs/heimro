import { describe, expect, it } from '@jest/globals';
import type { ParseKeys, ParseKeysWithoutVariables, TypeOptions } from 'i18next';

import { i18n, throwInitError, uiLanguage } from '../../i18n';

// Checked by `pnpm typecheck`, not at runtime: keys are typed from `de.ts`, so a typo fails tsc.
type Expect<T extends true> = T;
export type KeysAreTyped = [
  Expect<'routeEntity.room.title' extends ParseKeys ? true : false>,
  Expect<'routeEntity.room.titel' extends ParseKeys ? false : true>,
  // Without it a default value, `t('unknown.key', 'Hallo')`, skips the key check.
  Expect<TypeOptions['strictKeyChecks'] extends true ? true : false>,
];

describe('i18n', () => {
  it('is initialised synchronously in German', () => {
    expect(i18n.isInitialized).toBe(true);
    expect(i18n.language).toBe(uiLanguage);
    expect(i18n.t('routeEntity.room.title')).toBe('Raum');
    expect(i18n.t('supportContact.noMailApp.message', { address: 'a@example.org' })).toContain(
      ' eine E-Mail an a@example.org schreiben.',
    );
  });

  it('inserts values literally, never as nested translations', () => {
    // Guards `escapeValue: false` in i18n/index.ts: a value must not pull in other texts.
    expect(
      i18n.t('supportContact.noMailApp.message', { address: '$t(routeEntity.room.title)' }),
    ).toContain(' eine E-Mail an $t(routeEntity.room.title) schreiben.');
    expect(i18n.t('supportContact.noMailApp.message', { address: '{{address}}' })).toContain(
      ' eine E-Mail an {{address}} schreiben.',
    );
  });

  it('reports a key missing from de.ts to the test guard in jest.setup.ts', () => {
    const guard = i18n.options.missingKeyHandler;
    const reported: string[] = [];
    i18n.options.missingKeyHandler = (_languages, _namespace, key) => {
      reported.push(key);
    };
    try {
      // The cast is the point: it hides the missing key from tsc, so only the guard can catch it.
      expect(i18n.t('routeEntity.room.missing' as ParseKeysWithoutVariables)).toBe(
        'routeEntity.room.missing',
      );
    } finally {
      i18n.options.missingKeyHandler = guard;
    }
    expect(reported).toEqual(['routeEntity.room.missing']);
  });
});

describe('throwInitError', () => {
  it('accepts a successful init', () => {
    expect(() => throwInitError(null)).not.toThrow();
    expect(() => throwInitError(undefined)).not.toThrow();
  });

  it('throws the error i18next reports', () => {
    const error = new Error('backend failed');
    expect(() => throwInitError(error)).toThrow(error);
  });

  it('wraps an error that i18next reports as a string', () => {
    expect(() => throwInitError('no resources')).toThrow('i18n setup failed: no resources');
  });
});
