import { describe, expect, it } from '@jest/globals';
import type { ValidationIssue } from '@nordbrise/home-core';

import { floorNameIssueText } from '../../../features/floors/floor-name-issue';
import { format } from '../../../i18n/format';
import { i18n } from '../../../i18n';

const deps = { t: i18n.t, formatNumber: format.number };

describe('floorNameIssueText', () => {
  it.each<[ValidationIssue, string]>([
    [
      { field: 'name', code: 'required' },
      'Der Name fehlt. Einen Namen eingeben, zum Beispiel „Erdgeschoss“.',
    ],
    [
      { field: 'name', code: 'tooLong', max: 120, actual: 121 },
      'Der Name ist 121 Zeichen lang, erlaubt sind höchstens 120. Den Namen kürzen.',
    ],
    [
      { field: 'name', code: 'invalidCharacters', codePoints: [0x7] },
      'Der Name enthält unsichtbare Steuerzeichen, die Heimro nicht speichern kann, zum Beispiel aus einem kopierten Text. Den Namen neu eintippen.',
    ],
  ])('says what is wrong and how to fix it for %j', (issue, text) => {
    expect(floorNameIssueText(issue, deps)).toBe(text);
  });
});
