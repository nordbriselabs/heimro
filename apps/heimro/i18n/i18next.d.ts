// Types the keys of `t()` from the German resource, the source of truth (ADR-0005).
// A key or `{{variable}}` that is not in `de.ts` fails `tsc`. `strictKeyChecks` keeps that true
// when a default value is passed: without it `t('unknown.key', 'Hallo')` compiles, and German
// text could live outside `de.ts`.
import type { de } from './de';

declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: 'translation';
    resources: { translation: typeof de };
    strictKeyChecks: true;
  }
}
