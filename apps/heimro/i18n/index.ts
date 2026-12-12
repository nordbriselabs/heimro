import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';

import { de } from './de';

/** UI language. German is the only one at launch (ADR-0005). */
export const uiLanguage = 'de';

/**
 * Init callback for i18next. i18next reports setup problems only through this callback – the
 * promise `init()` returns never rejects – so a reported error is thrown, never dropped.
 */
export function throwInitError(error: unknown): void {
  if (!error) return;
  throw error instanceof Error ? error : new Error(`i18n setup failed: ${String(error)}`);
}

// Resources are bundled and `initAsync` is off, so `init()` finishes before it returns: `t()`
// works as soon as this module is imported, and an error thrown by `throwInitError` fails this
// import – in every test and at app start – instead of leaving raw keys on screen. The returned
// promise is already resolved and never rejects, so there is nothing to await.
void i18next.use(initReactI18next).init(
  {
    lng: uiLanguage,
    // i18next 27 has no fallback language by default.
    fallbackLng: uiLanguage,
    supportedLngs: [uiLanguage],
    resources: { [uiLanguage]: { translation: de } },
    initAsync: false,
    // React Native renders text, not HTML: nothing to escape. Safe only together with:
    // i18next >= 27.2.3 and react-i18next >= 17.1.10, which escape values inside `$t()` and
    // `Trans`; `skipOnVariables` left at its default (`true`), so a value that contains `$t(...)`
    // or `{{...}}` stays literal (tested in __tests__/i18n/i18n.test.ts); no `{{- }}` in de.ts
    // and no user data as a key or `defaultValue` (apps/heimro/CLAUDE.md).
    interpolation: { escapeValue: false },
  },
  throwInitError,
);

export { i18next as i18n };
