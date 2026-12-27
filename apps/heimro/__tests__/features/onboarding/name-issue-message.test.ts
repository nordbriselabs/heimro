import { describe, expect, it, jest } from '@jest/globals';
import type { ValidationIssue } from '@nordbrise/home-core';

import { nameIssueText } from '../../../features/onboarding/name-issue-message';
import { i18n } from '../../../i18n';

const deps = { t: i18n.t, formatNumber: (value: number) => `#${value}` };

describe('nameIssueText', () => {
  it('asks for a name when it is missing', () => {
    expect(nameIssueText({ field: 'name', code: 'required' }, deps)).toBe(
      'Der Name fehlt. Einen Namen eingeben, zum Beispiel „Unser Haus“.',
    );
  });

  it('names both lengths of a too long name, formatted, and says to shorten it', () => {
    const formatNumber = jest.fn((value: number) => `#${value}`);

    const text = nameIssueText(
      { field: 'name', code: 'tooLong', max: 120, actual: 1234 },
      { t: i18n.t, formatNumber },
    );

    expect(text).toBe(
      'Der Name ist #1234 Zeichen lang, erlaubt sind höchstens #120. Den Namen kürzen.',
    );
    expect(formatNumber.mock.calls).toEqual([[1234], [120]]);
  });

  it('says to type the name again when it holds control characters, without quoting them', () => {
    const text = nameIssueText(
      { field: 'name', code: 'invalidCharacters', codePoints: [0x202e] },
      deps,
    );

    expect(text).toContain('Steuerzeichen');
    expect(text).toContain('Den Namen neu eintippen.');
    expect(text).not.toContain('‮');
  });

  it.each<ValidationIssue>([
    { field: 'name', code: 'notInteger' },
    { field: 'name', code: 'outOfRange', min: 0, max: 1 },
    { field: 'name', code: 'invalidDay' },
    { field: 'name', code: 'dayOutOfRange', min: '1800-01-01', max: '2200-12-31' },
    { field: 'name', code: 'beforeDay', otherField: 'other' },
    { field: 'name', code: 'unknownValue', allowed: ['EUR'] },
  ])('gives the general text for $code, which no name gets', (issue) => {
    expect(nameIssueText(issue, deps)).toBe(
      'Heimro kann diesen Namen nicht speichern. Den Namen ändern und erneut versuchen.',
    );
  });
});
