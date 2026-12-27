/**
 * The text next to a field of "Foto bearbeiten" when `home-core` refused it
 * (`apps/heimro/CLAUDE.md` → "Error messages"): what is wrong and how to fix it, never the raw
 * issue.
 */
import type { ValidationIssue } from '@nordbrise/home-core';

import type { NameIssueTextDeps } from '../onboarding/name-issue-message';

/** What the text is built with: `t` of `useTranslation()` and `format.number`, as for a name. */
export type PhotoEditIssueTextDeps = NameIssueTextDeps;

/**
 * The text for an issue of the note. A note is optional, so it only gets `tooLong` or
 * `invalidCharacters`; every other code gets a general text, so a code `home-core` adds fails the
 * type check here.
 */
export function noteIssueText(issue: ValidationIssue, deps: PhotoEditIssueTextDeps): string {
  const { t, formatNumber } = deps;
  switch (issue.code) {
    case 'tooLong':
      return t('photoEdit.noteIssue.tooLong', {
        actual: formatNumber(issue.actual),
        max: formatNumber(issue.max),
      });
    case 'invalidCharacters':
      return t('photoEdit.noteIssue.invalidCharacters');
    case 'required':
    case 'notInteger':
    case 'outOfRange':
    case 'invalidDay':
    case 'dayOutOfRange':
    case 'beforeDay':
    case 'unknownValue':
      return t('photoEdit.noteIssue.invalid');
  }
}

/**
 * The text for an issue of the stage. The form always has one chosen, so only a caller without a
 * stage gets here; whatever the code, the text asks to choose one.
 */
export function stageIssueText(_issue: ValidationIssue, deps: PhotoEditIssueTextDeps): string {
  return deps.t('photoEdit.stageIssue');
}
