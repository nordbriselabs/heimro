import { describe, expect, it } from '@jest/globals';

import { documentIssueText } from '../../../features/documents/document-field-text';
import type { DocumentField, DocumentIssue } from '../../../features/documents/save-document';
import { i18n } from '../../../i18n';
import { createFormatters } from '../../../i18n/format';

const deps = { t: i18n.t, format: createFormatters('de-DE') };

describe('documentIssueText', () => {
  it.each<[DocumentField, DocumentIssue, RegExp]>([
    ['title', { field: 'title', code: 'required' }, /^Der Titel fehlt\. Einen Titel eingeben/],
    ['title', { field: 'title', code: 'tooLong', max: 1200, actual: 1201 }, /1\.201 .* 1\.200\./],
    ['vendor', { field: 'vendor', code: 'invalidCharacters', codePoints: [7] }, /neu eintippen\.$/],
    ['amountCents', { code: 'ambiguous' }, /^Dieser Betrag lässt sich verschieden lesen/],
    ['amountCents', { code: 'unreadable' }, /^Heimro kann diesen Betrag nicht lesen/],
    [
      'amountCents',
      { field: 'amountCents', code: 'outOfRange', min: -100_000, max: 100_000 },
      /zwischen -1\.000,00\s€ und 1\.000,00\s€/,
    ],
    ['date', { code: 'unreadable' }, /^Heimro kann dieses Datum nicht lesen/],
    ['date', { code: 'shortYear' }, /^Das Jahr hat nur zwei Ziffern/],
    ['date', { field: 'date', code: 'invalidDay' }, /im Kalender nicht/],
    [
      'date',
      { field: 'date', code: 'dayOutOfRange', min: '1800-01-01', max: '2200-12-31' },
      /zwischen 01\.01\.1800 und 31\.12\.2200/,
    ],
    [
      'warrantyUntil',
      { field: 'warrantyUntil', code: 'beforeDay', otherField: 'date' },
      /^Das Garantieende liegt vor dem Datum des Dokuments\./,
    ],
    ['contactId', { code: 'gone' }, /^Diesen Kontakt gibt es nicht mehr/],
    ['roomId', { code: 'gone' }, /^Diesen Raum gibt es nicht mehr/],
    ['deviceId', { code: 'gone' }, /^Dieses Gerät gibt es nicht mehr.*„Kein Gerät“\.$/],
    ['roomId', { code: 'otherRoom' }, /^Das Gerät steht in einem anderen Raum/],
    // No input of the form leads to these two.
    ['amountCents', { field: 'amountCents', code: 'notInteger' }, /^Heimro kann diese Angabe/],
    ['kind', { field: 'kind', code: 'unknownValue', allowed: [] }, /^Heimro kann diese Angabe/],
  ])('explains at "%s" the issue %j', (field, issue, text) => {
    expect(documentIssueText(field, issue, deps)).toMatch(text);
  });
});
