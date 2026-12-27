import { describe, expect, it } from '@jest/globals';
import type { ValidationIssue } from '@nordbrise/home-core';

import { format } from '../../../i18n/format';
import { i18n } from '../../../i18n';
import { roomNameIssueText } from '../../../features/rooms/room-name-issue';

const deps = { t: i18n.t, formatNumber: format.number };

describe('roomNameIssueText', () => {
  it.each<[ValidationIssue, string]>([
    [
      { field: 'name', code: 'required' },
      'Der Name fehlt. Einen Namen eingeben, zum Beispiel „Küche“.',
    ],
    [
      { field: 'name', code: 'tooLong', max: 120, actual: 1234 },
      'Der Name ist 1.234 Zeichen lang, erlaubt sind höchstens 120. Den Namen kürzen.',
    ],
    [
      { field: 'name', code: 'invalidCharacters', codePoints: [0x7] },
      'Der Name enthält unsichtbare Steuerzeichen, die Heimro nicht speichern kann, zum Beispiel aus einem kopierten Text. Den Namen neu eintippen.',
    ],
    [
      { field: 'name', code: 'notInteger' },
      'Heimro kann diesen Namen nicht speichern. Den Namen ändern und erneut versuchen.',
    ],
    [
      { field: 'name', code: 'outOfRange', min: 0, max: 1 },
      'Heimro kann diesen Namen nicht speichern. Den Namen ändern und erneut versuchen.',
    ],
  ])('says what is wrong and how to fix it for %j', (issue, text) => {
    expect(roomNameIssueText(issue, deps)).toBe(text);
  });

  it.each<ValidationIssue>([
    { field: 'name', code: 'invalidDay' },
    { field: 'name', code: 'dayOutOfRange', min: '1800-01-01', max: '2200-12-31' },
    { field: 'name', code: 'beforeDay', otherField: 'other' },
    { field: 'name', code: 'unknownValue', allowed: ['EUR'] },
  ])('gives the general text for $code, which no name gets', (issue) => {
    expect(roomNameIssueText(issue, deps)).toBe(
      'Heimro kann diesen Namen nicht speichern. Den Namen ändern und erneut versuchen.',
    );
  });
});
