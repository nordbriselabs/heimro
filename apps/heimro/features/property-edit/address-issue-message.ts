/**
 * The text next to the address field when `home-core` refused the address
 * (`apps/heimro/CLAUDE.md` → "Error messages"): what is wrong with it and how to fix it, never the
 * raw issue.
 */
import type { ValidationIssue } from '@nordbrise/home-core';

import type { NameIssueTextDeps } from '../onboarding/name-issue-message';

/** What the text is built with: `t` of `useTranslation()` and `format.number`, as for the name. */
export type AddressIssueTextDeps = NameIssueTextDeps;

/**
 * The text for `issue`. An address is optional, so it only gets `tooLong` or `invalidCharacters`;
 * every other code gets a general text, so a code `home-core` adds fails the type check here.
 */
export function addressIssueText(issue: ValidationIssue, deps: AddressIssueTextDeps): string {
  const { t, formatNumber } = deps;
  switch (issue.code) {
    case 'tooLong':
      return t('propertyEdit.addressIssue.tooLong', {
        actual: formatNumber(issue.actual),
        max: formatNumber(issue.max),
      });
    case 'invalidCharacters':
      return t('propertyEdit.addressIssue.invalidCharacters');
    case 'required':
    case 'notInteger':
    case 'outOfRange':
    case 'invalidDay':
    case 'dayOutOfRange':
    case 'beforeDay':
    case 'unknownValue':
      return t('propertyEdit.addressIssue.invalid');
  }
}
