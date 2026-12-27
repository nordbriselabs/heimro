import { describe, expect, it } from 'vitest';
import { TIMESTAMP_LIMIT } from '../schema/timestamp-columns';
import { TEXT_VALUE_MAX_BYTES } from '../schema/text-value-limit';
import {
  checkAddress,
  checkEmail,
  checkIfGiven,
  checkLabel,
  checkMoment,
  checkName,
  checkNotes,
  checkOptionalParentId,
  checkParentId,
  checkPhone,
  checkPixelDimension,
  checkSortOrder,
  checkWallDimension,
  checkWebsite,
  EMAIL_MAX_LENGTH,
  measureText,
  PHONE_MAX_LENGTH,
  validationFailure,
  WEBSITE_MAX_LENGTH,
  type FieldCheck,
} from './validation';

// Synthetic sample texts. Every non-ASCII character is an escape, so none can hide in the source.
const KUECHE_NFC = 'K\u00fcche';
const KUECHE_NFD = 'Ku\u0308che'; // u + combining diaeresis
const FAMILY_EMOJI = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}'; // 3 people + 2 joiners
const HOUSE_EMOJI = '\u{1F3E0}';
const FLAG_EMOJI = '\u{1F1E9}\u{1F1EA}'; // two regional indicators
const NBSP = '\u00a0';
const IDEOGRAPHIC_SPACE = '\u3000';
/** What a UTF-16 `maxLength` leaves of an emoji: its high surrogate, U+D83C. */
const CUT_EMOJI = HOUSE_EMOJI.slice(0, 1);
const LONE_LOW_SURROGATE = '\uDC00';
const ZERO_WIDTH_SPACE = '\u200B';
const LINE_SEPARATOR = '\u2028';
const PARAGRAPH_SEPARATOR = '\u2029';
const RIGHT_TO_LEFT_OVERRIDE = '\u202E';
const POP_DIRECTIONAL_ISOLATE = '\u2069';

/** What a UTF-8 store such as SQLite gives back for a text. */
const utf8RoundTrip = (text: string): string =>
  new TextDecoder().decode(new TextEncoder().encode(text));

/** Asserts the rule accepted the text as `expected` and that `expected` survives storage. */
function expectAccepted(check: FieldCheck<string | null, string>, expected: string | null): void {
  expect(check).toEqual({ ok: true, value: expected });
  if (expected !== null) expect(utf8RoundTrip(expected)).toBe(expected);
}

describe('checkName', () => {
  it.each(['', '   ', '\t\n', `${NBSP}${IDEOGRAPHIC_SPACE}`, null, undefined])(
    'reports %j as required',
    (value) => {
      expect(checkName('name', value)).toEqual({
        ok: false,
        error: { field: 'name', code: 'required' },
      });
    },
  );

  it('accepts a single character', () => {
    expectAccepted(checkName('name', 'a'), 'a');
  });

  it('accepts 120 code points and reports 121 as tooLong', () => {
    expectAccepted(checkName('name', 'a'.repeat(120)), 'a'.repeat(120));
    expect(checkName('name', 'a'.repeat(121))).toEqual({
      ok: false,
      error: { field: 'name', code: 'tooLong', max: 120, actual: 121 },
    });
  });

  it('counts code points, not UTF-16 units', () => {
    const houses = HOUSE_EMOJI.repeat(120);
    expect(houses.length).toBe(240);
    expectAccepted(checkName('name', houses), houses);
    expect(checkName('name', HOUSE_EMOJI.repeat(121))).toEqual({
      ok: false,
      error: { field: 'name', code: 'tooLong', max: 120, actual: 121 },
    });
  });

  it('counts a joined emoji as its 5 code points', () => {
    expect(FAMILY_EMOJI.length).toBe(8);
    const fits = 'a'.repeat(115) + FAMILY_EMOJI;
    expectAccepted(checkName('name', fits), fits);
    expect(checkName('name', 'a'.repeat(116) + FAMILY_EMOJI)).toEqual({
      ok: false,
      error: { field: 'name', code: 'tooLong', max: 120, actual: 121 },
    });
  });

  it.each([HOUSE_EMOJI, FAMILY_EMOJI, FLAG_EMOJI])('accepts the emoji %s', (emoji) => {
    expectAccepted(checkName('name', `Bad ${emoji}`), `Bad ${emoji}`);
  });

  it('stores NFC and counts the composed form', () => {
    expect(KUECHE_NFD).not.toBe(KUECHE_NFC);
    expectAccepted(checkName('name', KUECHE_NFD), KUECHE_NFC);
    // 115 + 6 code points in NFD, but 115 + 5 = 120 after NFC.
    expectAccepted(checkName('name', 'a'.repeat(115) + KUECHE_NFD), 'a'.repeat(115) + KUECHE_NFC);
  });

  it('trims spaces, NBSP and the ideographic space before measuring', () => {
    expectAccepted(checkName('name', `  ${KUECHE_NFC}  `), KUECHE_NFC);
    expectAccepted(checkName('name', `${NBSP}${KUECHE_NFC}${IDEOGRAPHIC_SPACE}`), KUECHE_NFC);
    expectAccepted(checkName('name', `  ${'a'.repeat(120)}\t `), 'a'.repeat(120));
  });

  it('keeps inner spaces and NBSP', () => {
    expectAccepted(checkName('name', `Wand${NBSP}mit Fenster`), `Wand${NBSP}mit Fenster`);
  });

  it.each([
    { label: 'LF', value: 'Haus\nam See', expected: 'Haus am See' },
    { label: 'CRLF', value: 'Haus\r\nam See', expected: 'Haus am See' },
    { label: 'CR', value: 'Haus\ram See', expected: 'Haus am See' },
    { label: 'TAB', value: 'Haus\tam See', expected: 'Haus am See' },
    { label: 'VT and FF', value: 'Haus\u000bam\u000cSee', expected: 'Haus am See' },
    { label: 'NEL', value: 'Haus\u0085am See', expected: 'Haus am See' },
    { label: 'CRLF followed by a space', value: 'Haus\r\n am See', expected: 'Haus am See' },
    { label: 'spaces around LF, LF, TAB', value: 'Haus \n\n\t am See', expected: 'Haus am See' },
    {
      label: 'leading CRLF and trailing LF, TAB',
      value: '\r\nHaus am See\n\t',
      expected: 'Haus am See',
    },
  ])('replaces $label in a name with one space', ({ value, expected }) => {
    expectAccepted(checkName('name', value), expected);
  });

  it('keeps runs of plain spaces and NBSP next to a replaced line break', () => {
    expectAccepted(checkName('name', 'Haus  am\nSee'), 'Haus  am See');
    expectAccepted(checkName('name', `Haus${NBSP}\nam See`), `Haus${NBSP} am See`);
  });

  it.each(['\n', '\r\n', '\t\u000b\u000c\u0085', ' \n \n '])(
    'reports a name of only line breaks %j as required',
    (value) => {
      expect(checkName('name', value)).toEqual({
        ok: false,
        error: { field: 'name', code: 'required' },
      });
    },
  );

  it('measures the cleaned name: a CRLF counts as one space', () => {
    const fits = `${'a'.repeat(60)}\r\n${'b'.repeat(59)}`;
    expectAccepted(checkName('name', fits), `${'a'.repeat(60)} ${'b'.repeat(59)}`);
    expect(checkName('name', `${'a'.repeat(60)}\r\n${'b'.repeat(60)}`)).toEqual({
      ok: false,
      error: { field: 'name', code: 'tooLong', max: 120, actual: 121 },
    });
  });

  it.each([
    { label: 'NUL', value: '\u0000', codePoints: [0x00] },
    { label: 'BEL', value: 'a\u0007b', codePoints: [0x07] },
    { label: 'U+001F', value: '\u001f', codePoints: [0x1f] },
    { label: 'DEL', value: '\u007f', codePoints: [0x7f] },
    { label: 'U+0084', value: '\u0084', codePoints: [0x84] },
    { label: 'U+009F', value: '\u009f', codePoints: [0x9f] },
    { label: 'NUL after replaced LFs', value: 'a\nb\n\u0000', codePoints: [0x00] },
  ])('reports $label in a name as invalidCharacters', ({ value, codePoints }) => {
    expect(checkName('name', value)).toEqual({
      ok: false,
      error: { field: 'name', code: 'invalidCharacters', codePoints },
    });
  });

  it.each([
    { label: 'a cut emoji', value: `Haus ${CUT_EMOJI}`, codePoints: [0xd83c] },
    { label: 'a lone low surrogate', value: LONE_LOW_SURROGATE, codePoints: [0xdc00] },
    {
      label: 'a low and a high surrogate',
      value: `${LONE_LOW_SURROGATE}${CUT_EMOJI}`,
      codePoints: [0xdc00, 0xd83c],
    },
  ])('reports $label in a name as invalidCharacters', ({ value, codePoints }) => {
    expect(utf8RoundTrip(value)).not.toBe(value);
    expect(checkName('name', value)).toEqual({
      ok: false,
      error: { field: 'name', code: 'invalidCharacters', codePoints },
    });
  });

  it.each([
    { label: 'LS (U+2028)', value: `Haus${LINE_SEPARATOR}am See`, codePoints: [0x2028] },
    { label: 'PS (U+2029)', value: `Haus${PARAGRAPH_SEPARATOR}am See`, codePoints: [0x2029] },
    {
      label: 'LRE, RLE, PDF, LRO, RLO',
      value: 'a\u202Ab\u202Bc\u202Cd\u202De\u202Ef',
      codePoints: [0x202a, 0x202b, 0x202c, 0x202d, 0x202e],
    },
    {
      label: 'LRI, RLI, FSI, PDI',
      value: 'a\u2066b\u2067c\u2068d\u2069e',
      codePoints: [0x2066, 0x2067, 0x2068, 0x2069],
    },
    {
      label: 'RLO and LS',
      value: `${RIGHT_TO_LEFT_OVERRIDE}Bad${LINE_SEPARATOR}1${RIGHT_TO_LEFT_OVERRIDE}`,
      codePoints: [0x202e, 0x2028],
    },
  ])('reports $label in a name as invalidCharacters', ({ value, codePoints }) => {
    expect(checkName('name', value)).toEqual({
      ok: false,
      error: { field: 'name', code: 'invalidCharacters', codePoints },
    });
  });

  it('accepts the characters right next to the bidi control ranges', () => {
    const neighbours = 'a\u2027b\u202Fc\u2065d\u206Ae';
    expectAccepted(checkName('name', neighbours), neighbours);
  });

  it('accepts zero-width characters, which emoji sequences need', () => {
    expectAccepted(checkName('name', `Bad${ZERO_WIDTH_SPACE}1`), `Bad${ZERO_WIDTH_SPACE}1`);
    expectAccepted(checkName('name', `Flur ${FAMILY_EMOJI}`), `Flur ${FAMILY_EMOJI}`);
  });

  it('accepts the characters right after the control ranges', () => {
    expectAccepted(checkName('name', 'a\u0020b\u00a0c'), 'a\u0020b\u00a0c');
  });

  it('reports invalidCharacters before tooLong', () => {
    expect(checkName('name', `a${POP_DIRECTIONAL_ISOLATE}b${'c'.repeat(119)}`)).toEqual({
      ok: false,
      error: { field: 'name', code: 'invalidCharacters', codePoints: [0x2069] },
    });
  });

  it('uses the given field name', () => {
    expect(checkName('title', '')).toEqual({
      ok: false,
      error: { field: 'title', code: 'required' },
    });
  });
});

describe.each([
  { rule: checkNotes, field: 'notes', max: 5_000 },
  { rule: checkAddress, field: 'address', max: 200 },
])('$field rule', ({ rule, field, max }) => {
  it(`accepts ${max} code points and reports ${max + 1} as tooLong`, () => {
    expectAccepted(rule(field, 'a'.repeat(max)), 'a'.repeat(max));
    expect(rule(field, 'a'.repeat(max + 1))).toEqual({
      ok: false,
      error: { field, code: 'tooLong', max, actual: max + 1 },
    });
  });

  it('counts code points after NFC', () => {
    const fits = 'a'.repeat(max - 5) + KUECHE_NFD;
    expectAccepted(rule(field, fits), 'a'.repeat(max - 5) + KUECHE_NFC);
    expectAccepted(rule(field, HOUSE_EMOJI.repeat(max)), HOUSE_EMOJI.repeat(max));
  });

  it('keeps tabs, line breaks and emoji inside the text', () => {
    const text = `Zeile 1\nZeile 2\r\nSpalte\tWert ${FAMILY_EMOJI}`;
    expectAccepted(rule(field, text), text);
  });

  it('keeps line and paragraph separators, which are line breaks in multi-line text', () => {
    const text = `Zeile 1${LINE_SEPARATOR}Zeile 2${PARAGRAPH_SEPARATOR}Absatz`;
    expectAccepted(rule(field, text), text);
  });

  it('trims the ends', () => {
    expectAccepted(rule(field, '\n  Text  \r\n'), 'Text');
  });

  it.each([null, undefined, '', '  ', '\n\t'])('turns %j into null', (value) => {
    expectAccepted(rule(field, value), null);
  });

  it.each([
    { label: 'NUL', value: '\u0000', codePoints: [0x00] },
    { label: 'VT', value: 'a\u000bb', codePoints: [0x0b] },
    { label: 'U+001F', value: 'a\u001fb', codePoints: [0x1f] },
    { label: 'DEL', value: 'a\u007fb', codePoints: [0x7f] },
    { label: 'NEL', value: 'a\u0085b', codePoints: [0x85] },
    { label: 'NUL and NEL', value: 'a\u0000b\u0085c\u0000', codePoints: [0x00, 0x85] },
    { label: 'a cut emoji', value: `Notiz ${CUT_EMOJI}`, codePoints: [0xd83c] },
    { label: 'a lone low surrogate', value: `a${LONE_LOW_SURROGATE}b`, codePoints: [0xdc00] },
    { label: 'RLO', value: `a${RIGHT_TO_LEFT_OVERRIDE}b`, codePoints: [0x202e] },
    { label: 'LRE and LRI', value: 'a\u202Ab\n\u2066c', codePoints: [0x202a, 0x2066] },
  ])('reports $label as invalidCharacters', ({ value, codePoints }) => {
    expect(rule(field, value)).toEqual({
      ok: false,
      error: { field, code: 'invalidCharacters', codePoints },
    });
  });

  it('reports invalidCharacters before tooLong', () => {
    expect(rule(field, `\u0000${'a'.repeat(max)}`)).toEqual({
      ok: false,
      error: { field, code: 'invalidCharacters', codePoints: [0x00] },
    });
  });
});

describe('checkLabel', () => {
  it('turns a missing, blank or line-break-only label into null', () => {
    for (const value of [undefined, null, '', '   ', '\r\n\t']) {
      expect(checkLabel('label', value)).toEqual({ ok: true, value: null });
    }
  });

  it('cleans a label like a name: line breaks become a space, NFC, trimmed', () => {
    expectAccepted(checkLabel('label', ` ${KUECHE_NFD}\r\nLeitung `), `${KUECHE_NFC} Leitung`);
  });

  it('refuses characters a name refuses, and more than 120 code points', () => {
    expect(checkLabel('label', `a${LINE_SEPARATOR}b`)).toEqual({
      ok: false,
      error: { field: 'label', code: 'invalidCharacters', codePoints: [0x2028] },
    });
    expectAccepted(checkLabel('label', HOUSE_EMOJI.repeat(120)), HOUSE_EMOJI.repeat(120));
    expect(checkLabel('label', 'a'.repeat(121))).toEqual({
      ok: false,
      error: { field: 'label', code: 'tooLong', max: 120, actual: 121 },
    });
  });
});

describe('the rules new entries reuse', () => {
  it('checkName is the rule of a required name or title', () => {
    expectAccepted(checkName('title', ' Rechnung\r\nHeizung '), 'Rechnung Heizung');
    expect(checkName('title', ' ')).toEqual({
      ok: false,
      error: { field: 'title', code: 'required' },
    });
    expect(checkName('title', 'a'.repeat(121))).toEqual({
      ok: false,
      error: { field: 'title', code: 'tooLong', max: 120, actual: 121 },
    });
  });

  it('checkLabel is the rule of an optional short text: blank becomes null', () => {
    expectAccepted(checkLabel('company', '  '), null);
    expectAccepted(checkLabel('company', ' Muster GmbH '), 'Muster GmbH');
    expect(checkLabel('serialNumber', 'a'.repeat(121))).toEqual({
      ok: false,
      error: { field: 'serialNumber', code: 'tooLong', max: 120, actual: 121 },
    });
  });

  it('checkNotes is the rule of a note: 5,000 code points, lines kept', () => {
    expectAccepted(checkNotes('note', ''), null);
    expectAccepted(checkNotes('note', 'a\nb'), 'a\nb');
    expectAccepted(checkNotes('note', 'a'.repeat(5_000)), 'a'.repeat(5_000));
    expect(checkNotes('note', 'a'.repeat(5_001))).toEqual({
      ok: false,
      error: { field: 'note', code: 'tooLong', max: 5_000, actual: 5_001 },
    });
  });
});

describe.each([
  { name: 'checkPhone', check: checkPhone, max: PHONE_MAX_LENGTH, expectedMax: 80 },
  { name: 'checkEmail', check: checkEmail, max: EMAIL_MAX_LENGTH, expectedMax: 254 },
  { name: 'checkWebsite', check: checkWebsite, max: WEBSITE_MAX_LENGTH, expectedMax: 2_000 },
])('$name', ({ check, max, expectedMax }) => {
  it(`allows up to ${expectedMax} code points`, () => {
    expect(max).toBe(expectedMax);
    expectAccepted(check('contact', 'a'.repeat(max)), 'a'.repeat(max));
    expectAccepted(check('contact', HOUSE_EMOJI.repeat(max)), HOUSE_EMOJI.repeat(max));
    expect(check('contact', 'a'.repeat(max + 1))).toEqual({
      ok: false,
      error: { field: 'contact', code: 'tooLong', max, actual: max + 1 },
    });
  });

  it('turns a missing, blank or line-break-only value into null', () => {
    for (const value of [undefined, null, '', '   ', '\r\n\t', NBSP]) {
      expect(check('contact', value)).toEqual({ ok: true, value: null });
    }
  });

  it('is a single line: line breaks become a space, NFC, trimmed', () => {
    expectAccepted(check('contact', ` ${KUECHE_NFD}\r\n12 `), `${KUECHE_NFC} 12`);
  });

  it('refuses control characters, line separators, bidi controls and lone surrogates', () => {
    for (const [text, codePoint] of [
      ['a\u0007b', 0x07],
      [`a${LINE_SEPARATOR}b`, 0x2028],
      [`a${PARAGRAPH_SEPARATOR}b`, 0x2029],
      [`a${RIGHT_TO_LEFT_OVERRIDE}b`, 0x202e],
      [`a${CUT_EMOJI}`, 0xd83c],
      ['a\u0000b', 0x00],
    ] as const) {
      expect(check('contact', text)).toEqual({
        ok: false,
        error: { field: 'contact', code: 'invalidCharacters', codePoints: [codePoint] },
      });
    }
  });

  it('throws a TypeError for a non-string from an untyped caller', () => {
    expect(() => check('contact', 42 as unknown as string)).toThrow(TypeError);
  });
});

describe('phone, e-mail and website are not judged by how they look', () => {
  it.each([
    '+49 30 1234567-89',
    '030/1234567 (ab 8 Uhr)',
    '0151 – 000 000 00, nur WhatsApp',
    'Durchwahl 12',
    'x',
  ])('stores the phone %j as typed', (phone) => {
    expectAccepted(checkPhone('phone', phone), phone);
  });

  it.each([
    'handwerk@example.com',
    'kein-at-zeichen',
    'a@b',
    'Erika Muster <erika@example.com>',
    'b\u00fcro@m\u00fcller.example',
    'eins@example.com; zwei@example.com',
  ])('stores the e-mail %j as typed', (email) => {
    expectAccepted(checkEmail('email', email), email);
  });

  it.each([
    'https://example.com',
    'example.com',
    'www.example.com/kontakt?x=1&y=2#oben',
    'siehe Visitenkarte',
    'ftp://example.com',
    'http://[2001:db8::1]:8080/',
  ])('stores the website %j as typed', (website) => {
    expectAccepted(checkWebsite('website', website), website);
  });

  it('has room for a usual long web address', () => {
    const longAddress = `https://shop.example.com/produkte/heizung?${'utm_source=newsletter&'.repeat(60)}id=1`;
    expect(longAddress.length).toBeGreaterThan(1_000);
    expectAccepted(checkWebsite('website', longAddress), longAddress);
  });

  it('keeps every accepted value far below the 1 MiB of a stored text', () => {
    const widest = '\u{1F3E0}'.repeat(WEBSITE_MAX_LENGTH);
    expect(new TextEncoder().encode(widest).length).toBeLessThan(TEXT_VALUE_MAX_BYTES);
  });
});

describe('measureText', () => {
  /** A rule as loose as possible: it forbids nothing of its own. */
  const forbidsNothing = (): boolean => false;

  it.each([
    { label: 'NUL alone', value: '\u0000', codePoints: [0x00] },
    { label: 'NUL inside text, twice', value: 'a\u0000b\u0000', codePoints: [0x00] },
    { label: 'a lone high surrogate', value: `a${CUT_EMOJI}`, codePoints: [0xd83c] },
    {
      label: 'NUL and a lone low surrogate',
      value: `\u0000${LONE_LOW_SURROGATE}`,
      codePoints: [0x00, 0xdc00],
    },
  ])('rejects $label even where the field rule allows everything', ({ value, codePoints }) => {
    expect(measureText(value, forbidsNothing).forbiddenCodePoints).toEqual(codePoints);
  });

  it('lets every other control character through a rule that allows it', () => {
    const text = '\u0001\u001f\u007f\u0085';

    expect(measureText(text, forbidsNothing)).toEqual({ length: 4, forbiddenCodePoints: [] });
  });

  it('counts code points, not UTF-16 code units, and adds the forbidden ones of the rule', () => {
    const text = `${HOUSE_EMOJI}a\u0000b`;

    expect(measureText(text, (codePoint) => codePoint === 0x62)).toEqual({
      length: 4,
      forbiddenCodePoints: [0x00, 0x62],
    });
  });
});

describe('checkParentId', () => {
  it.each(['', '  ', '\t', null, undefined])('reports %j as required', (value) => {
    expect(checkParentId('roomId', value)).toEqual({
      ok: false,
      error: { field: 'roomId', code: 'required' },
    });
  });

  it('stores the ID unchanged, without trimming', () => {
    expect(checkParentId('roomId', 'room-1')).toEqual({ ok: true, value: 'room-1' });
    expect(checkParentId('roomId', ' room-1 ')).toEqual({ ok: true, value: ' room-1 ' });
  });
});

describe('checkSortOrder', () => {
  it.each([0, 1, Number.MAX_SAFE_INTEGER])('accepts %d', (value) => {
    expect(checkSortOrder('sortOrder', value)).toEqual({ ok: true, value });
  });

  it('stores -0 as 0, because JSON and SQLite lose the sign', () => {
    expect(checkSortOrder('sortOrder', -0)).toEqual({ ok: true, value: 0 });
  });

  it.each([null, undefined])('reports %j as required', (value) => {
    expect(checkSortOrder('sortOrder', value)).toEqual({
      ok: false,
      error: { field: 'sortOrder', code: 'required' },
    });
  });

  it.each([1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    'reports %d as notInteger',
    (value) => {
      expect(checkSortOrder('sortOrder', value)).toEqual({
        ok: false,
        error: { field: 'sortOrder', code: 'notInteger' },
      });
    },
  );

  it.each([-1, Number.MAX_SAFE_INTEGER + 1])('reports %d as outOfRange', (value) => {
    expect(checkSortOrder('sortOrder', value)).toEqual({
      ok: false,
      error: { field: 'sortOrder', code: 'outOfRange', min: 0, max: Number.MAX_SAFE_INTEGER },
    });
  });
});

describe('checkWallDimension', () => {
  it.each([1, 250, 10_000])('accepts %d cm', (value) => {
    expect(checkWallDimension('widthCm', value)).toEqual({ ok: true, value });
  });

  it.each([null, undefined])('turns %j into null', (value) => {
    expect(checkWallDimension('widthCm', value)).toEqual({ ok: true, value: null });
  });

  it.each([250.5, Number.NaN, Number.POSITIVE_INFINITY])('reports %d as notInteger', (value) => {
    expect(checkWallDimension('heightCm', value)).toEqual({
      ok: false,
      error: { field: 'heightCm', code: 'notInteger' },
    });
  });

  it.each([0, -5, 10_001])('reports %d as outOfRange', (value) => {
    expect(checkWallDimension('heightCm', value)).toEqual({
      ok: false,
      error: { field: 'heightCm', code: 'outOfRange', min: 1, max: 10_000 },
    });
  });
});

describe('checkOptionalParentId', () => {
  it.each([null, undefined])('turns %j into null', (value) => {
    expect(checkOptionalParentId('wallId', value)).toEqual({ ok: true, value: null });
  });

  it.each(['', '  ', '\t'])('reports a given blank %j as required', (value) => {
    expect(checkOptionalParentId('wallId', value)).toEqual({
      ok: false,
      error: { field: 'wallId', code: 'required' },
    });
  });

  it('stores a given ID unchanged, without trimming', () => {
    expect(checkOptionalParentId('roomId', ' room-1 ')).toEqual({ ok: true, value: ' room-1 ' });
  });
});

describe('checkPixelDimension', () => {
  it.each([1, 4032, Number.MAX_SAFE_INTEGER])('accepts %d px', (value) => {
    expect(checkPixelDimension('widthPx', value)).toEqual({ ok: true, value });
  });

  it.each([null, undefined])('reports %j as required', (value) => {
    expect(checkPixelDimension('widthPx', value)).toEqual({
      ok: false,
      error: { field: 'widthPx', code: 'required' },
    });
  });

  it.each([1.5, Number.NaN, Number.POSITIVE_INFINITY])('reports %d as notInteger', (value) => {
    expect(checkPixelDimension('heightPx', value)).toEqual({
      ok: false,
      error: { field: 'heightPx', code: 'notInteger' },
    });
  });

  it.each([0, -0, -1, 2 ** 53])('reports %d as outOfRange', (value) => {
    expect(checkPixelDimension('heightPx', value)).toEqual({
      ok: false,
      error: { field: 'heightPx', code: 'outOfRange', min: 1, max: Number.MAX_SAFE_INTEGER },
    });
  });
});

describe('checkMoment', () => {
  it.each([-TIMESTAMP_LIMIT, -1, 0, 1_795_107_600_000, TIMESTAMP_LIMIT])('accepts %d', (value) => {
    expect(checkMoment('takenAt', value)).toEqual({ ok: true, value });
  });

  it('stores -0 as 0, because JSON and SQLite lose the sign', () => {
    expect(checkMoment('takenAt', -0)).toEqual({ ok: true, value: 0 });
  });

  it.each([null, undefined])('reports %j as required', (value) => {
    expect(checkMoment('takenAt', value)).toEqual({
      ok: false,
      error: { field: 'takenAt', code: 'required' },
    });
  });

  it.each([1.5, Number.NaN, Number.NEGATIVE_INFINITY])('reports %d as notInteger', (value) => {
    expect(checkMoment('takenAt', value)).toEqual({
      ok: false,
      error: { field: 'takenAt', code: 'notInteger' },
    });
  });

  it.each([-TIMESTAMP_LIMIT - 1, TIMESTAMP_LIMIT + 1])('reports %d as outOfRange', (value) => {
    expect(checkMoment('takenAt', value)).toEqual({
      ok: false,
      error: { field: 'takenAt', code: 'outOfRange', min: -TIMESTAMP_LIMIT, max: TIMESTAMP_LIMIT },
    });
  });
});

describe('untyped callers', () => {
  it('get a TypeError for a non-string text, not a validation issue', () => {
    const notAString = 42 as unknown as string;
    expect(() => checkName('name', notAString)).toThrow(TypeError);
    expect(() => checkNotes('notes', notAString)).toThrow(TypeError);
    expect(() => checkParentId('roomId', notAString)).toThrow(TypeError);
  });
});

describe('checkIfGiven', () => {
  it('passes a left-out field as undefined without running the check', () => {
    let checked = false;
    const result = checkIfGiven(undefined, (given: string) => {
      checked = true;
      return checkName('name', given);
    });

    expect(result).toEqual({ ok: true, value: undefined });
    expect(checked).toBe(false);
  });

  it('runs the check on a given value and returns its cleaned value or its issue', () => {
    expect(checkIfGiven(' Keller ', (given) => checkName('name', given))).toEqual({
      ok: true,
      value: 'Keller',
    });
    expect(checkIfGiven('', (given) => checkName('name', given))).toEqual({
      ok: false,
      error: { field: 'name', code: 'required' },
    });
  });

  it('hands null to the check, which decides whether the field may be cleared', () => {
    expect(checkIfGiven(null, (given) => checkAddress('address', given))).toEqual({
      ok: true,
      value: null,
    });
    expect(
      checkIfGiven<string | null, string, 'name'>(null, (given) => checkName('name', given)),
    ).toEqual({ ok: false, error: { field: 'name', code: 'required' } });
  });
});

describe('validationFailure', () => {
  it('collects the issues of the failed checks in the given order', () => {
    const failure = validationFailure([
      checkParentId('roomId', ''),
      checkName('name', 'Nordwand'),
      checkWallDimension('widthCm', 0),
      checkWallDimension('heightCm', 2.5),
    ]);
    expect(failure).toEqual({
      ok: false,
      error: {
        kind: 'validation',
        issues: [
          { field: 'roomId', code: 'required' },
          { field: 'widthCm', code: 'outOfRange', min: 1, max: 10_000 },
          { field: 'heightCm', code: 'notInteger' },
        ],
      },
    });
  });
});
