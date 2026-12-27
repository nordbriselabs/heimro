import { describe, expect, it } from '@jest/globals';
import type { ValidationIssue } from '@nordbrise/home-core';

import { noteIssueText, stageIssueText } from '../../../features/photos/photo-edit-issue';
import { i18n } from '../../../i18n';

const deps = { t: i18n.t, formatNumber: (value: number) => `#${value}` };

describe('noteIssueText', () => {
  it('names both lengths of a too long note, formatted, and says to shorten it', () => {
    expect(noteIssueText({ field: 'note', code: 'tooLong', max: 5_000, actual: 5_001 }, deps)).toBe(
      'Die Notiz ist #5001 Zeichen lang, erlaubt sind höchstens #5000. Die Notiz kürzen.',
    );
  });

  it('says to type the note again when it holds control characters, without quoting them', () => {
    const text = noteIssueText(
      { field: 'note', code: 'invalidCharacters', codePoints: [0x202e] },
      deps,
    );

    expect(text).toBe(
      'Die Notiz enthält unsichtbare Steuerzeichen, die Heimro nicht speichern kann, zum Beispiel aus einem kopierten Text. Die Notiz neu eintippen.',
    );
  });

  it.each<ValidationIssue>([
    { field: 'note', code: 'required' },
    { field: 'note', code: 'notInteger' },
    { field: 'note', code: 'outOfRange', min: 0, max: 1 },
    { field: 'note', code: 'invalidDay' },
    { field: 'note', code: 'dayOutOfRange', min: '1800-01-01', max: '2200-12-31' },
    { field: 'note', code: 'beforeDay', otherField: 'other' },
    { field: 'note', code: 'unknownValue', allowed: ['EUR'] },
  ])('gives a general text with a next step for $code', (issue) => {
    expect(noteIssueText(issue, deps)).toBe(
      'Heimro kann diese Notiz nicht speichern. Die Notiz ändern und erneut versuchen.',
    );
  });
});

describe('stageIssueText', () => {
  it('asks to choose a stage', () => {
    expect(stageIssueText({ field: 'stage', code: 'required' }, deps)).toBe(
      'Heimro kann das Foto ohne Stufe nicht speichern. Eine Stufe wählen.',
    );
  });
});
