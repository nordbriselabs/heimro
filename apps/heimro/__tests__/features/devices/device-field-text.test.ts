import { describe, expect, it } from '@jest/globals';
import type { ValidationIssue } from '@nordbrise/home-core';

import { deviceIssueText } from '../../../features/devices/device-field-text';
import { i18n } from '../../../i18n';
import { createFormatters } from '../../../i18n/format';

const deps = { t: i18n.t, format: createFormatters('de-DE') };

describe('deviceIssueText', () => {
  it('names the limits with formatted values', () => {
    const tooLong = { field: 'note', code: 'tooLong', max: 5000, actual: 5001 } as const;
    expect(deviceIssueText('note', tooLong, deps)).toMatch(/5\.001 Zeichen .* 5\.000\./);
    const early = {
      field: 'installedAt',
      code: 'dayOutOfRange',
      min: '1800-01-01',
      max: '2200-12-31',
    } as const;
    expect(deviceIssueText('installedAt', early, deps)).toBe(
      'Das Datum liegt nicht zwischen 01.01.1800 und 31.12.2200. Das Jahr prüfen.',
    );
  });

  it('says what is gone and what to choose instead', () => {
    expect(deviceIssueText('roomId', { code: 'gone' }, deps)).toMatch(/^Diesen Raum .*„Kein Raum“/);
    expect(deviceIssueText('contactId', { code: 'gone' }, deps)).toMatch(
      /^Diesen Kontakt .*„Kein Kontakt“/,
    );
  });

  it('says what to do about characters that cannot be stored', () => {
    const issue: ValidationIssue = { field: 'model', code: 'invalidCharacters', codePoints: [7] };
    expect(deviceIssueText('model', issue, deps)).toMatch(/neu eintippen\.$/);
  });

  it.each<ValidationIssue>([
    { field: 'name', code: 'unknownValue', allowed: [] },
    { field: 'name', code: 'notInteger' },
    { field: 'name', code: 'outOfRange', min: 0, max: 1 },
    { field: 'name', code: 'beforeDay', otherField: 'note' },
  ])('has a general text for the code $code, which a device never gets', (issue) => {
    expect(deviceIssueText('name', issue, deps)).toMatch(/^Heimro kann diese Angabe nicht/);
  });
});
