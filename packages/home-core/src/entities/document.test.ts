import { describe, expect, it } from 'vitest';
import {
  checkDocumentInput,
  checkDocumentPatch,
  checkPatchedDays,
  DOCUMENT_FILE_TYPES,
  DOCUMENT_KINDS,
  type DocumentInput,
  type DocumentPatch,
} from './document';
import { AMOUNT_CENTS_LIMIT } from './money';

// Synthetic data only. Every non-ASCII character is an escape.
const PROPERTY_ID = '019a8f3c-5e2b-7d41-9c3a-000000000001';
const ROOM_ID = '019a8f3c-5e2b-7d41-9c3a-000000000031';
const CONTACT_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000c1';
const DEVICE_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000d1';
const FILE_PATH = 'document/019a8f3c-5e2b-7d41-9c3a-0000000000e1.pdf';

/** Bidi override, which no text field accepts. */
const RLO = '\u202e';

/** The smallest valid input; `fields` changes or adds fields, of any type. */
const inputWith = (fields: Record<string, unknown> = {}): DocumentInput =>
  ({
    propertyId: PROPERTY_ID,
    title: 'Rechnung',
    filePath: FILE_PATH,
    fileType: 'pdf',
    ...fields,
  }) as DocumentInput;

const failure = (...issues: unknown[]) => ({ ok: false, error: { kind: 'validation', issues } });

describe('checkDocumentInput', () => {
  it('cleans the texts and keeps everything else as given', () => {
    const result = checkDocumentInput({
      propertyId: PROPERTY_ID,
      roomId: ROOM_ID,
      deviceId: DEVICE_ID,
      contactId: CONTACT_ID,
      title: ' Rechnung\nHeizung ',
      kind: 'invoice',
      vendor: ' Beispiel GmbH ',
      date: '2024-02-29',
      amountCents: -1_250,
      currency: 'EUR',
      warrantyUntil: '2024-02-29',
      filePath: FILE_PATH,
      fileType: 'pdf',
    });

    expect(result).toStrictEqual({
      ok: true,
      value: {
        propertyId: PROPERTY_ID,
        roomId: ROOM_ID,
        deviceId: DEVICE_ID,
        contactId: CONTACT_ID,
        title: 'Rechnung Heizung',
        kind: 'invoice',
        vendor: 'Beispiel GmbH',
        date: '2024-02-29',
        amountCents: -1_250,
        currency: 'EUR',
        warrantyUntil: '2024-02-29',
        filePath: FILE_PATH,
        fileType: 'pdf',
      },
    });
  });

  it('needs a title only: kind other, currency EUR, the rest null; extra keys are dropped', () => {
    expect(checkDocumentInput(inputWith({ deletedAt: 1, trashGroupId: 'x' }))).toStrictEqual({
      ok: true,
      value: {
        propertyId: PROPERTY_ID,
        roomId: null,
        deviceId: null,
        contactId: null,
        title: 'Rechnung',
        kind: 'other',
        vendor: null,
        date: null,
        amountCents: null,
        currency: 'EUR',
        warrantyUntil: null,
        filePath: FILE_PATH,
        fileType: 'pdf',
      },
    });
  });

  it('names every invalid field at once, in field order', () => {
    const result = checkDocumentInput(
      inputWith({
        propertyId: ' ',
        roomId: '',
        deviceId: ' ',
        contactId: '',
        title: ' \n ',
        kind: 'receipt',
        vendor: `B${RLO}`,
        date: '29.02.2024',
        amountCents: 12.5,
        currency: 'CHF',
        warrantyUntil: '2023-02-29',
        fileType: 'docx',
      }),
    );

    expect(result).toStrictEqual(
      failure(
        { field: 'propertyId', code: 'required' },
        { field: 'roomId', code: 'required' },
        { field: 'deviceId', code: 'required' },
        { field: 'contactId', code: 'required' },
        { field: 'title', code: 'required' },
        { field: 'kind', code: 'unknownValue', allowed: [...DOCUMENT_KINDS] },
        { field: 'vendor', code: 'invalidCharacters', codePoints: [0x202e] },
        { field: 'date', code: 'invalidDay' },
        { field: 'amountCents', code: 'notInteger' },
        { field: 'currency', code: 'unknownValue', allowed: ['EUR'] },
        { field: 'warrantyUntil', code: 'invalidDay' },
        { field: 'fileType', code: 'unknownValue', allowed: [...DOCUMENT_FILE_TYPES] },
      ),
    );
  });

  it('refuses a warranty that ends before the date, next to other invalid fields', () => {
    expect(
      checkDocumentInput(
        inputWith({
          amountCents: AMOUNT_CENTS_LIMIT + 1,
          date: '2024-03-01',
          warrantyUntil: '2024-02-29',
        }),
      ),
    ).toStrictEqual(
      failure(
        {
          field: 'amountCents',
          code: 'outOfRange',
          min: -AMOUNT_CENTS_LIMIT,
          max: AMOUNT_CENTS_LIMIT,
        },
        { field: 'warrantyUntil', code: 'beforeDay', otherField: 'date' },
      ),
    );
  });

  it.each(['kind', 'currency', 'fileType'])('refuses null as %s: only leaving it out', (field) => {
    expect(checkDocumentInput(inputWith({ [field]: null }))).toStrictEqual(
      failure({ field, code: 'required' }),
    );
  });

  it('throws for a kind that is no string, a bug and no user input', () => {
    expect(() => checkDocumentInput(inputWith({ kind: 1 }))).toThrow(TypeError);
  });
});

describe('checkDocumentPatch', () => {
  it('cleans the given fields and drops the parents, the contact and the file', () => {
    const patch = {
      title: ' Angebot ',
      vendor: ' ',
      propertyId: PROPERTY_ID,
      roomId: ROOM_ID,
      deviceId: DEVICE_ID,
      contactId: CONTACT_ID,
      filePath: FILE_PATH,
      fileType: 'image',
    } as DocumentPatch;

    expect(checkDocumentPatch(patch)).toStrictEqual({
      ok: true,
      value: {
        title: 'Angebot',
        kind: undefined,
        vendor: null,
        date: undefined,
        amountCents: undefined,
        currency: undefined,
        warrantyUntil: undefined,
      },
    });
  });

  it('names every invalid field at once, a cleared title, kind or currency as required', () => {
    const patch = {
      title: null,
      kind: null,
      vendor: 'a'.repeat(121),
      date: '2024-03-01',
      amountCents: 0.5,
      currency: null,
      warrantyUntil: '2024-02-29',
    } as unknown as DocumentPatch;

    expect(checkDocumentPatch(patch)).toStrictEqual(
      failure(
        { field: 'title', code: 'required' },
        { field: 'kind', code: 'required' },
        { field: 'vendor', code: 'tooLong', max: 120, actual: 121 },
        { field: 'amountCents', code: 'notInteger' },
        { field: 'currency', code: 'required' },
        { field: 'warrantyUntil', code: 'beforeDay', otherField: 'date' },
      ),
    );
  });
});

describe('checkPatchedDays', () => {
  const stored = { date: '2024-03-01', warrantyUntil: '2026-03-01' };
  const beforeDay = {
    ok: false,
    error: { field: 'warrantyUntil', code: 'beforeDay', otherField: 'date' },
  };

  it('compares a changed day with the stored other one', () => {
    expect(checkPatchedDays(stored, { warrantyUntil: '2024-02-29' })).toEqual(beforeDay);
    expect(checkPatchedDays(stored, { date: '2026-03-02' })).toEqual(beforeDay);
    expect(checkPatchedDays(stored, { warrantyUntil: '2024-03-01' }).ok).toBe(true);
    expect(checkPatchedDays(stored, { date: '2026-03-01' }).ok).toBe(true);
    expect(checkPatchedDays(stored, { date: '2027-01-01', warrantyUntil: null }).ok).toBe(true);
  });

  it('leaves stored days in the wrong order alone while the patch changes neither', () => {
    expect(checkPatchedDays({ date: '2024-03-01', warrantyUntil: '2020-01-01' }, {}).ok).toBe(true);
  });
});
