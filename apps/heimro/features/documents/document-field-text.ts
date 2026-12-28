/**
 * The texts next to a field of the document form (`apps/heimro/CLAUDE.md` → "Error messages"): why
 * the value was refused and what now (#475). Never the raw issue, never the value itself.
 */
import type { TFunction } from 'i18next';

import type { Formatters } from '../../i18n/format';
import type { DocumentField, DocumentIssue } from './save-document';

/** What the text is built with: `t` of `useTranslation()` and `format`. */
export interface DocumentIssueTextDeps {
  readonly t: TFunction;
  readonly format: Pick<Formatters, 'number' | 'calendarDay' | 'money'>;
}

/**
 * The text for the `issue` of `field`. Every code is listed, so one `home-core` adds fails the
 * type check. The rules shared with a contact or a device share its texts.
 */
export function documentIssueText(
  field: DocumentField,
  issue: DocumentIssue,
  { t, format }: DocumentIssueTextDeps,
): string {
  switch (issue.code) {
    case 'required':
      // Only the title is required; the kind always has a value.
      return t('documentForm.issue.noTitle');
    case 'gone':
      if (field === 'roomId') return t('deviceForm.issue.roomGone');
      return t(
        field === 'contactId' ? 'deviceForm.issue.contactGone' : 'documentForm.issue.deviceGone',
      );
    case 'otherRoom':
      return t('documentForm.issue.otherRoom');
    case 'ambiguous':
      return t('documentForm.issue.amountAmbiguous');
    case 'unreadable':
      return t(
        field === 'amountCents'
          ? 'documentForm.issue.amountUnreadable'
          : 'deviceForm.issue.dayUnreadable',
      );
    case 'outOfRange':
      // Only the amount has a range of numbers.
      return t('documentForm.issue.amountOutOfRange', {
        min: format.money(issue.min),
        max: format.money(issue.max),
      });
    case 'beforeDay':
      return t('documentForm.issue.warrantyBeforeDate');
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
    case 'unknownValue':
      return t('contactForm.issue.invalid');
  }
}
