import { describe, expect, it } from 'vitest';
import { valueOf } from '../testing/repository-test-kit';
import {
  checkContactInput,
  checkContactPatch,
  CONTACT_TRADES,
  type ContactInput,
  type ContactPatch,
} from './contact';
import { EMAIL_MAX_LENGTH, PHONE_MAX_LENGTH, WEBSITE_MAX_LENGTH } from './validation';

// Synthetic data only. Every non-ASCII or control character is an escape.
const NAME_NFD = ' Mu\u0308ller\r\n'; // u + combining diaeresis
const NAME_NFC = 'M\u00fcller';
const LINE_SEPARATOR = '\u2028';
const RIGHT_TO_LEFT_OVERRIDE = '\u202e';

/** A general contact with only the required fields. */
const REQUIRED_ONLY: ContactInput = { name: 'Erika Beispiel', trade: 'electrical' };

/** A contact of a Property with every field. */
const INPUT: ContactInput = {
  propertyId: 'property-1',
  name: 'Erika Beispiel',
  company: 'Beispiel Elektro GmbH',
  trade: 'electrical',
  phone: '+49 30 0000000 (ab 8 Uhr)',
  email: 'erika@beispiel.example',
  website: 'https://beispiel.example/kontakt?quelle=flyer',
  note: 'Hat den Z\u00e4hlerschrank gesetzt.\nRuft zur\u00fcck.',
};

/** `INPUT` with `changes`, whatever their types: an untyped caller can pass anything. */
const inputWith = (changes: Record<string, unknown>): ContactInput =>
  ({ ...INPUT, ...changes }) as ContactInput;

describe('checkContactInput', () => {
  it('copies valid input field by field', () => {
    expect(checkContactInput(INPUT)).toStrictEqual({ ok: true, value: INPUT });
  });

  it('stores everything left out as null: a general contact without details', () => {
    expect(checkContactInput(REQUIRED_ONLY)).toStrictEqual({
      ok: true,
      value: {
        propertyId: null,
        name: 'Erika Beispiel',
        company: null,
        trade: 'electrical',
        phone: null,
        email: null,
        website: null,
        note: null,
      },
    });
  });

  it('cleans every text and turns blank optional ones into null', () => {
    const fields = valueOf(
      checkContactInput({
        propertyId: null,
        name: NAME_NFD,
        company: ' \n ',
        trade: 'other',
        phone: ' 030\t0000000 ',
        email: '  ',
        website: ' beispiel.example ',
        note: ' Zeile 1\nZeile 2 ',
      }),
    );

    expect(fields).toStrictEqual({
      propertyId: null,
      name: NAME_NFC,
      company: null,
      trade: 'other',
      phone: '030 0000000',
      email: null,
      website: 'beispiel.example',
      note: 'Zeile 1\nZeile 2',
    });
  });

  it('drops extra keys, so they never reach a stored row', () => {
    const input = inputWith({ id: 'forged-id', deletedAt: 1, trashGroupId: 'group-1' });

    expect(Object.keys(valueOf(checkContactInput(input))).sort()).toEqual([
      'company',
      'email',
      'name',
      'note',
      'phone',
      'propertyId',
      'trade',
      'website',
    ]);
  });

  it.each(CONTACT_TRADES)('accepts the trade %s', (trade) => {
    expect(valueOf(checkContactInput({ ...REQUIRED_ONLY, trade })).trade).toBe(trade);
  });

  it('stores unusual spellings of phone, email and website as typed', () => {
    const fields = valueOf(
      checkContactInput(
        inputWith({ phone: 'nur WhatsApp', email: 'ohne-at-zeichen', website: 'siehe Flyer' }),
      ),
    );

    expect(fields).toMatchObject({
      phone: 'nur WhatsApp',
      email: 'ohne-at-zeichen',
      website: 'siehe Flyer',
    });
  });

  it('reports every invalid field at once, in field order', () => {
    const result = checkContactInput({
      propertyId: ' ',
      name: ' \n',
      company: 'a'.repeat(121),
      trade: 'gardening',
      phone: '1'.repeat(PHONE_MAX_LENGTH + 1),
      email: 'a'.repeat(EMAIL_MAX_LENGTH + 1),
      website: 'a'.repeat(WEBSITE_MAX_LENGTH + 1),
      note: `a${RIGHT_TO_LEFT_OVERRIDE}b`,
    } as unknown as ContactInput);

    expect(result).toStrictEqual({
      ok: false,
      error: {
        kind: 'validation',
        issues: [
          { field: 'propertyId', code: 'required' },
          { field: 'name', code: 'required' },
          { field: 'company', code: 'tooLong', max: 120, actual: 121 },
          { field: 'trade', code: 'unknownValue', allowed: [...CONTACT_TRADES] },
          { field: 'phone', code: 'tooLong', max: PHONE_MAX_LENGTH, actual: PHONE_MAX_LENGTH + 1 },
          { field: 'email', code: 'tooLong', max: EMAIL_MAX_LENGTH, actual: EMAIL_MAX_LENGTH + 1 },
          {
            field: 'website',
            code: 'tooLong',
            max: WEBSITE_MAX_LENGTH,
            actual: WEBSITE_MAX_LENGTH + 1,
          },
          { field: 'note', code: 'invalidCharacters', codePoints: [0x202e] },
        ],
      },
    });
  });

  it('accepts every text at its maximum length', () => {
    const atLimit = inputWith({
      name: 'n'.repeat(120),
      company: 'c'.repeat(120),
      phone: '1'.repeat(PHONE_MAX_LENGTH),
      email: 'e'.repeat(EMAIL_MAX_LENGTH),
      website: 'w'.repeat(WEBSITE_MAX_LENGTH),
      note: 'x'.repeat(5_000),
    });

    expect(checkContactInput(atLimit).ok).toBe(true);
  });

  it.each([null, undefined])('reports a trade of %s as required', (trade) => {
    expect(checkContactInput(inputWith({ trade }))).toStrictEqual({
      ok: false,
      error: { kind: 'validation', issues: [{ field: 'trade', code: 'required' }] },
    });
  });

  it.each([
    ['another spelling', 'Electrical'],
    ['an empty text', ''],
    ['a property of every object', 'constructor'],
  ])('reports %s as an unknown trade and never maps it to other', (_case, trade) => {
    const result = checkContactInput(inputWith({ trade }));

    expect(result).toStrictEqual({
      ok: false,
      error: {
        kind: 'validation',
        issues: [{ field: 'trade', code: 'unknownValue', allowed: [...CONTACT_TRADES] }],
      },
    });
  });

  it('hands out a copy of the allowed trades, so no caller can change the list', () => {
    const result = checkContactInput(inputWith({ trade: 'gardening' }));
    if (result.ok) throw new Error('expected a validation error');
    const [issue] = result.error.issues;
    if (issue?.code !== 'unknownValue') throw new Error('expected unknownValue');

    expect(issue.allowed).not.toBe(CONTACT_TRADES);
    expect(Object.isFrozen(CONTACT_TRADES)).toBe(true);
  });

  it('throws a TypeError for a trade that is no string: a bug, not user input', () => {
    expect(() => checkContactInput(inputWith({ trade: 7 }))).toThrow(TypeError);
  });

  it('reports a single-line field with a line separator as invalidCharacters', () => {
    const result = checkContactInput(inputWith({ name: `Erika${LINE_SEPARATOR}Beispiel` }));

    expect(result).toStrictEqual({
      ok: false,
      error: {
        kind: 'validation',
        issues: [{ field: 'name', code: 'invalidCharacters', codePoints: [0x2028] }],
      },
    });
  });
});

describe('checkContactPatch', () => {
  it('returns the given fields cleaned and the left-out ones as undefined', () => {
    expect(checkContactPatch({ name: NAME_NFD, phone: ' 030 0000000 ' })).toStrictEqual({
      ok: true,
      value: {
        name: NAME_NFC,
        company: undefined,
        trade: undefined,
        phone: '030 0000000',
        email: undefined,
        website: undefined,
        note: undefined,
      },
    });
  });

  it('clears every optional field with null or a blank text', () => {
    const patch: ContactPatch = { company: null, phone: ' ', email: null, website: '', note: null };

    expect(valueOf(checkContactPatch(patch))).toStrictEqual({
      name: undefined,
      company: null,
      trade: undefined,
      phone: null,
      email: null,
      website: null,
      note: null,
    });
  });

  it('never returns a propertyId: a contact stays where it was created', () => {
    const patch = { name: 'Erika Beispiel', propertyId: 'property-2', id: 'forged-id' };

    const checked = valueOf(checkContactPatch(patch as ContactPatch));

    expect(Object.keys(checked).sort()).toEqual([
      'company',
      'email',
      'name',
      'note',
      'phone',
      'trade',
      'website',
    ]);
  });

  it('reports every invalid given field at once, in field order', () => {
    const result = checkContactPatch({
      name: null,
      company: `a${RIGHT_TO_LEFT_OVERRIDE}`,
      trade: null,
      phone: '1'.repeat(PHONE_MAX_LENGTH + 1),
      email: `a${LINE_SEPARATOR}b`,
      website: 'a'.repeat(WEBSITE_MAX_LENGTH + 1),
      note: 'a'.repeat(5_001),
    } as unknown as ContactPatch);

    expect(result).toStrictEqual({
      ok: false,
      error: {
        kind: 'validation',
        issues: [
          { field: 'name', code: 'required' },
          { field: 'company', code: 'invalidCharacters', codePoints: [0x202e] },
          { field: 'trade', code: 'required' },
          { field: 'phone', code: 'tooLong', max: PHONE_MAX_LENGTH, actual: PHONE_MAX_LENGTH + 1 },
          { field: 'email', code: 'invalidCharacters', codePoints: [0x2028] },
          {
            field: 'website',
            code: 'tooLong',
            max: WEBSITE_MAX_LENGTH,
            actual: WEBSITE_MAX_LENGTH + 1,
          },
          { field: 'note', code: 'tooLong', max: 5_000, actual: 5_001 },
        ],
      },
    });
  });

  it('reports an unknown trade with the allowed ones', () => {
    expect(checkContactPatch({ trade: 'gardening' } as unknown as ContactPatch)).toStrictEqual({
      ok: false,
      error: {
        kind: 'validation',
        issues: [{ field: 'trade', code: 'unknownValue', allowed: [...CONTACT_TRADES] }],
      },
    });
  });
});
