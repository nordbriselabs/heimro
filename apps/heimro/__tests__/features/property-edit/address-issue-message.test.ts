import { describe, expect, it, jest } from '@jest/globals';
import type { ValidationIssue } from '@nordbrise/home-core';

import { addressIssueText } from '../../../features/property-edit/address-issue-message';
import { i18n } from '../../../i18n';

const deps = { t: i18n.t, formatNumber: (value: number) => `#${value}` };

describe('addressIssueText', () => {
  it('names both lengths of a too long address, formatted, and says to shorten it', () => {
    const formatNumber = jest.fn((value: number) => `#${value}`);

    const text = addressIssueText(
      { field: 'address', code: 'tooLong', max: 200, actual: 1234 },
      { t: i18n.t, formatNumber },
    );

    expect(text).toBe(
      'Die Adresse ist #1234 Zeichen lang, erlaubt sind höchstens #200. Die Adresse kürzen.',
    );
    expect(formatNumber.mock.calls).toEqual([[1234], [200]]);
  });

  it('says to type the address again when it holds control characters, without quoting them', () => {
    const text = addressIssueText(
      { field: 'address', code: 'invalidCharacters', codePoints: [0x202e] },
      deps,
    );

    expect(text).toContain('Steuerzeichen');
    expect(text).toContain('Die Adresse neu eintippen.');
    expect(text).not.toContain('‮');
  });

  it.each<ValidationIssue>([
    { field: 'address', code: 'required' },
    { field: 'address', code: 'notInteger' },
    { field: 'address', code: 'outOfRange', min: 0, max: 1 },
    { field: 'address', code: 'invalidDay' },
    { field: 'address', code: 'dayOutOfRange', min: '1800-01-01', max: '2200-12-31' },
    { field: 'address', code: 'beforeDay', otherField: 'other' },
    { field: 'address', code: 'unknownValue', allowed: ['EUR'] },
  ])('gives the general text for $code, which no address gets', (issue) => {
    expect(addressIssueText(issue, deps)).toBe(
      'Heimro kann diese Adresse nicht speichern. Die Adresse ändern und erneut versuchen.',
    );
  });
});
