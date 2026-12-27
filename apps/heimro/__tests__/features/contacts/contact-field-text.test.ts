import { describe, expect, it } from '@jest/globals';
import type { ValidationIssue } from '@nordbrise/home-core';

import { contactIssueText } from '../../../features/contacts/contact-field-text';
import { format } from '../../../i18n/format';
import { i18n } from '../../../i18n';

const deps = { t: i18n.t, formatNumber: format.number };

describe('contactIssueText', () => {
  it('names the limit with formatted numbers', () => {
    const issue: ValidationIssue = { field: 'note', code: 'tooLong', max: 5000, actual: 5001 };
    expect(contactIssueText('note', issue, deps)).toBe(
      'Der Text ist 5.001 Zeichen lang, erlaubt sind höchstens 5.000. Den Text kürzen.',
    );
  });

  it('says what to do about characters that cannot be stored', () => {
    const issue: ValidationIssue = { field: 'phone', code: 'invalidCharacters', codePoints: [7] };
    expect(contactIssueText('phone', issue, deps)).toMatch(/neu eintippen\.$/);
  });

  it('says that the name or the trade is missing', () => {
    const required = { field: 'name', code: 'required' } as const;
    expect(contactIssueText('name', required, deps)).toMatch(/^Der Name fehlt\./);
    expect(contactIssueText('trade', required, deps)).toMatch(/^Das Gewerk fehlt\./);
  });

  it.each<ValidationIssue>([
    { field: 'trade', code: 'unknownValue', allowed: [] },
    { field: 'trade', code: 'notInteger' },
    { field: 'trade', code: 'outOfRange', min: 0, max: 1 },
    { field: 'trade', code: 'invalidDay' },
    { field: 'trade', code: 'dayOutOfRange', min: '2026-01-01', max: '2026-01-02' },
    { field: 'trade', code: 'beforeDay', otherField: 'name' },
  ])('has a general text for the code $code, which a contact never gets', (issue) => {
    expect(contactIssueText('trade', issue, deps)).toMatch(/^Heimro kann diese Angabe nicht/);
  });
});
