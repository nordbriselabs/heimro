/**
 * The texts next to a field of the device form (`apps/heimro/CLAUDE.md` → "Error messages"): why
 * the value was refused and what now (#474). Never the raw issue, never the value itself.
 */
import type { TFunction } from 'i18next';

import type { Formatters } from '../../i18n/format';
import type { DeviceField, DeviceIssue } from './save-device';

/** What the text is built with: `t` of `useTranslation()` and `format`. */
export interface DeviceIssueTextDeps {
  readonly t: TFunction;
  readonly format: Pick<Formatters, 'number' | 'calendarDay'>;
}

/**
 * The text for the `issue` of `field`. A Device has no number, list value or second day, so their
 * codes get the general text; every code is listed, so one `home-core` adds fails the type check.
 * The rules shared with a contact share its texts.
 */
export function deviceIssueText(
  field: DeviceField,
  issue: DeviceIssue,
  { t, format }: DeviceIssueTextDeps,
): string {
  switch (issue.code) {
    case 'required':
      // Only the name is required.
      return t('deviceForm.issue.noName');
    case 'gone':
      return t(
        field === 'contactId' ? 'deviceForm.issue.contactGone' : 'deviceForm.issue.roomGone',
      );
    case 'unreadable':
      return t('deviceForm.issue.dayUnreadable');
    case 'shortYear':
      return t('deviceForm.issue.dayShortYear');
    case 'invalidDay':
      return t('deviceForm.issue.dayInvalid');
    case 'dayOutOfRange':
      return t('deviceForm.issue.dayOutOfRange', {
        min: format.calendarDay(issue.min),
        max: format.calendarDay(issue.max),
      });
    case 'tooLong':
      return t('contactForm.issue.tooLong', {
        actual: format.number(issue.actual),
        max: format.number(issue.max),
      });
    case 'invalidCharacters':
      return t('contactForm.issue.invalidCharacters');
    case 'notInteger':
    case 'outOfRange':
    case 'beforeDay':
    case 'unknownValue':
      return t('contactForm.issue.invalid');
  }
}
