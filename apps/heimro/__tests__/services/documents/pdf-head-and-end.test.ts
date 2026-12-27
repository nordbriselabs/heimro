import { describe, expect, it } from '@jest/globals';

import {
  checkPdfHeadAndEnd,
  hasPdfEnd,
  hasPdfHeader,
  PDF_END_BYTES,
  PDF_HEADER_BYTES,
} from '../../../services/documents/pdf-head-and-end';

const ascii = (text: string): Uint8Array => Uint8Array.from(text, (char) => char.charCodeAt(0));

describe('hasPdfHeader', () => {
  it.each(['1.0', '1.1', '1.2', '1.3', '1.4', '1.5', '1.6', '1.7', '1.9', '2.0', '2.9'])(
    'accepts version %s',
    (version) => {
      expect(hasPdfHeader(ascii(`%PDF-${version}`))).toBe(true);
      expect(hasPdfHeader(ascii(`%PDF-${version}\nmore`))).toBe(true);
    },
  );

  it.each([
    ['nothing', ''],
    ['a cut-off header', '%PDF-1.'],
    ['a byte before the header', ' %PDF-1.7'],
    ['a line before the header', '\n%PDF-1.7'],
    ['a byte order mark before the header', '\u00ef\u00bb\u00bf%PDF-1.7'],
    ['lower case letters', '%pdf-1.7'],
    ['major version 0', '%PDF-0.7'],
    ['major version 3', '%PDF-3.0'],
    ['no dot', '%PDF-1,7'],
    ['the character before 0 as minor version', '%PDF-1./'],
    ['the character after 9 as minor version', '%PDF-1.:'],
    ['another format', 'PK\u0003\u0004 synthetic'],
  ])('refuses %s', (_, text) => {
    expect(hasPdfHeader(ascii(text))).toBe(false);
  });
});

describe('hasPdfEnd', () => {
  it.each([
    ['only the marker', '%%EOF'],
    ['the marker and a line break', 'x\n%%EOF\r\n'],
    ['the marker as the first of the last 1024 bytes', `%%EOF${'x'.repeat(PDF_END_BYTES - 5)}`],
    ['the marker after a lone percent sign', '%%%EOF'],
  ])('accepts %s', (_, text) => {
    expect(hasPdfEnd(ascii(text))).toBe(true);
  });

  it.each([
    ['nothing', ''],
    ['no marker', 'x'.repeat(2000)],
    ['a cut-off marker', 'x%%EO'],
    ['lower case letters', '%%eof'],
    ['a marker one byte too early', `%%EOF${'x'.repeat(PDF_END_BYTES - 4)}`],
  ])('refuses %s', (_, text) => {
    expect(hasPdfEnd(ascii(text))).toBe(false);
  });
});

describe('checkPdfHeadAndEnd', () => {
  it('names the constants of ADR-0060 §2', () => {
    expect([PDF_HEADER_BYTES, PDF_END_BYTES]).toEqual([8, 1024]);
  });

  it.each([
    ['a header and an end', '%PDF-1.7\n%%EOF', null],
    ['no header', 'text\n%%EOF', 'not-a-pdf'],
    ['no end', '%PDF-1.7\ntext', 'incomplete'],
    ['neither', 'text', 'not-a-pdf'],
  ])('answers for %s', (_, text, expected) => {
    expect(checkPdfHeadAndEnd(ascii(text), ascii(text))).toBe(expected);
  });
});
