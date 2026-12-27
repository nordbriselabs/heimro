/**
 * The text next to the name field when `home-core` refused the name (`apps/heimro/CLAUDE.md` →
 * "Error messages"): what is wrong with the name and how to fix it, never the raw issue.
 */
import type { ValidationIssue } from '@nordbrise/home-core';
import type { TFunction } from 'i18next';

/** What the text is built with: the screen passes `t` of `useTranslation()` and `format`. */
export interface NameIssueTextDeps {
  readonly t: TFunction;
  /** `format.number` (`i18n/format.ts`), so numbers follow the format locale. */
  readonly formatNumber: (value: number) => string;
}

/**
 * The text for `issue`. A name only gets `required`, `tooLong` or `invalidCharacters`; the codes
 * of number, day and enum fields get a general text, so a code `home-core` adds fails the type
 * check here.
 */
export function nameIssueText(issue: ValidationIssue, deps: NameIssueTextDeps): string {
  const { t, formatNumber } = deps;
  switch (issue.code) {
    case 'required':
      return t('onboarding.nameIssue.required');
    case 'tooLong':
      return t('onboarding.nameIssue.tooLong', {
        actual: formatNumber(issue.actual),
        max: formatNumber(issue.max),
      });
    case 'invalidCharacters':
      return t('onboarding.nameIssue.invalidCharacters');
    case 'notInteger':
    case 'outOfRange':
    case 'invalidDay':
    case 'dayOutOfRange':
    case 'beforeDay':
    case 'unknownValue':
      return t('onboarding.nameIssue.invalid');
  }
}
