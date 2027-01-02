import { describe, expect, it } from 'vitest';
import { TIMESTAMP_LIMIT } from '../schema/timestamp-columns';
import { valueOf } from '../testing/repository-test-kit';
import { checkPhotoInput, checkPhotoPatch, type PhotoInput, type PhotoPatch } from './photo';

// Synthetic data only. Every non-ASCII or control character is an escape.
const TAKEN_AT = 1_795_107_600_000;
const NOTE_NFD = ' Ku\u0308che vor dem Verputzen\n'; // u + combining diaeresis
const NOTE_NFC = 'K\u00fcche vor dem Verputzen';
const VERTICAL_TAB = '\u000b';
const LINE_SEPARATOR = '\u2028';

/** A property photo with only the required fields. */
const REQUIRED_ONLY: PhotoInput = {
  propertyId: 'property-1',
  filePath: 'photo/photo-1.jpg',
  widthPx: 4032,
  heightPx: 3024,
  stage: 'before_plaster',
  takenAt: TAKEN_AT,
};

/** A wall photo with every field. */
const INPUT: PhotoInput = {
  ...REQUIRED_ONLY,
  roomId: 'room-1',
  wallId: 'wall-1',
  note: 'Leitungen',
};

/** `INPUT` with `changes`, whatever their types: an untyped caller can pass anything. */
const inputWith = (changes: Record<string, unknown>): PhotoInput =>
  ({ ...INPUT, ...changes }) as PhotoInput;

describe('checkPhotoInput', () => {
  it('copies valid input field by field', () => {
    expect(checkPhotoInput(INPUT)).toStrictEqual({
      ok: true,
      value: {
        propertyId: 'property-1',
        roomId: 'room-1',
        wallId: 'wall-1',
        filePath: 'photo/photo-1.jpg',
        widthPx: 4032,
        heightPx: 3024,
        stage: 'before_plaster',
        takenAt: TAKEN_AT,
        note: 'Leitungen',
      },
    });
  });

  it('drops extra keys, so they never reach a stored row', () => {
    const input = inputWith({ id: 'forged-id', deletedAt: TAKEN_AT, coverPhotoId: 'photo-2' });

    const fields = valueOf(checkPhotoInput(input));

    expect(Object.keys(fields).sort()).toEqual([
      'filePath',
      'heightPx',
      'note',
      'propertyId',
      'roomId',
      'stage',
      'takenAt',
      'wallId',
      'widthPx',
    ]);
  });

  it('turns left-out or null roomId, wallId and note into null', () => {
    const nulled = inputWith({ roomId: null, wallId: null, note: null });

    for (const input of [REQUIRED_ONLY, nulled]) {
      expect(checkPhotoInput(input)).toMatchObject({
        ok: true,
        value: { roomId: null, wallId: null, note: null },
      });
    }
  });

  it('stores the note NFC and trimmed, and a blank note as null', () => {
    expect(checkPhotoInput(inputWith({ note: NOTE_NFD }))).toMatchObject({
      ok: true,
      value: { note: NOTE_NFC },
    });
    expect(checkPhotoInput(inputWith({ note: ' \n\t ' }))).toMatchObject({
      ok: true,
      value: { note: null },
    });
  });

  it('keeps tab, LF and U+2028 inside the note', () => {
    const note = `Steckdose\tlinks\nKabel${LINE_SEPARATOR}oben`;

    expect(checkPhotoInput(inputWith({ note }))).toMatchObject({ ok: true, value: { note } });
  });

  it('accepts a note of 5,000 code points and reports 5,001 as tooLong', () => {
    expect(checkPhotoInput(inputWith({ note: 'a'.repeat(5_000) })).ok).toBe(true);
    expect(checkPhotoInput(inputWith({ note: 'a'.repeat(5_001) }))).toEqual({
      ok: false,
      error: {
        kind: 'validation',
        issues: [{ field: 'note', code: 'tooLong', max: 5_000, actual: 5_001 }],
      },
    });
  });

  it('reports a vertical tab in the note as invalidCharacters', () => {
    expect(checkPhotoInput(inputWith({ note: `Kabel${VERTICAL_TAB}oben` }))).toEqual({
      ok: false,
      error: {
        kind: 'validation',
        issues: [{ field: 'note', code: 'invalidCharacters', codePoints: [0x0b] }],
      },
    });
  });

  it('passes the file path on unchanged: the write helpers check the path rule', () => {
    const checked = checkPhotoInput(inputWith({ filePath: '../home.db' }));

    expect(checked).toMatchObject({ ok: true, value: { filePath: '../home.db' } });
  });

  it.each([
    ['takenAt', -TIMESTAMP_LIMIT],
    ['takenAt', TIMESTAMP_LIMIT],
    ['widthPx', 1],
    ['heightPx', Number.MAX_SAFE_INTEGER],
  ])('accepts %s at its bound %d', (field, value) => {
    expect(checkPhotoInput(inputWith({ [field]: value }))).toMatchObject({
      ok: true,
      value: { [field]: value },
    });
  });

  it('stores a takenAt of -0 as 0', () => {
    const fields = valueOf(checkPhotoInput(inputWith({ takenAt: -0 })));

    expect(Object.is(fields.takenAt, 0)).toBe(true);
  });

  it('reports every invalid field at once, in field order', () => {
    const result = checkPhotoInput(
      inputWith({
        propertyId: ' ',
        roomId: '',
        wallId: '\t',
        widthPx: 0,
        heightPx: 1.5,
        stage: null,
        takenAt: TIMESTAMP_LIMIT + 1,
        note: 'a'.repeat(5_001),
      }),
    );

    expect(result).toEqual({
      ok: false,
      error: {
        kind: 'validation',
        issues: [
          { field: 'propertyId', code: 'required' },
          { field: 'roomId', code: 'required' },
          { field: 'wallId', code: 'required' },
          { field: 'widthPx', code: 'outOfRange', min: 1, max: Number.MAX_SAFE_INTEGER },
          { field: 'heightPx', code: 'notInteger' },
          { field: 'stage', code: 'required' },
          { field: 'takenAt', code: 'outOfRange', min: -TIMESTAMP_LIMIT, max: TIMESTAMP_LIMIT },
          { field: 'note', code: 'tooLong', max: 5_000, actual: 5_001 },
        ],
      },
    });
  });

  it('reports missing required fields from untyped callers as required', () => {
    const result = checkPhotoInput({ filePath: 'photo/photo-1.jpg' } as PhotoInput);

    expect(result).toEqual({
      ok: false,
      error: {
        kind: 'validation',
        issues: [
          { field: 'propertyId', code: 'required' },
          { field: 'widthPx', code: 'required' },
          { field: 'heightPx', code: 'required' },
          { field: 'stage', code: 'required' },
          { field: 'takenAt', code: 'required' },
        ],
      },
    });
  });

  it('reports NaN and -1 dimensions and a fractional moment by their issue', () => {
    const result = checkPhotoInput(inputWith({ widthPx: Number.NaN, heightPx: -1, takenAt: 1.5 }));

    expect(result).toEqual({
      ok: false,
      error: {
        kind: 'validation',
        issues: [
          { field: 'widthPx', code: 'notInteger' },
          { field: 'heightPx', code: 'outOfRange', min: 1, max: Number.MAX_SAFE_INTEGER },
          { field: 'takenAt', code: 'notInteger' },
        ],
      },
    });
  });

  // ADR-0062 §3: only setting the label of a material creates a label photo.
  it('refuses the stage label with the building stages as the allowed ones', () => {
    expect(checkPhotoInput(inputWith({ stage: 'label' }))).toEqual({
      ok: false,
      error: {
        kind: 'validation',
        issues: [
          {
            field: 'stage',
            code: 'unknownValue',
            allowed: ['shell', 'before_plaster', 'finished'],
          },
        ],
      },
    });
  });

  it('passes an unknown stage on: the write helpers refuse it as unknownEnumValue', () => {
    expect(checkPhotoInput(inputWith({ stage: 'rohbau' }))).toMatchObject({
      ok: true,
      value: { stage: 'rohbau' },
    });
  });

  it('does not mutate the input', () => {
    const input = Object.freeze({ ...INPUT, note: NOTE_NFD });

    checkPhotoInput(input);

    expect(input.note).toBe(NOTE_NFD);
  });
});

describe('checkPhotoPatch', () => {
  it('returns the given fields cleaned and the left-out ones as undefined', () => {
    expect(checkPhotoPatch({ note: NOTE_NFD })).toStrictEqual({
      ok: true,
      value: { stage: undefined, takenAt: undefined, note: NOTE_NFC },
    });
    expect(checkPhotoPatch({ stage: 'finished', takenAt: -1 })).toStrictEqual({
      ok: true,
      value: { stage: 'finished', takenAt: -1, note: undefined },
    });
  });

  it('clears the note with null or a blank text', () => {
    for (const note of [null, '  ']) {
      expect(checkPhotoPatch({ note })).toMatchObject({ ok: true, value: { note: null } });
    }
  });

  it('reports stage: null and takenAt: null as required, and every other invalid field', () => {
    const patch = {
      stage: null,
      takenAt: null,
      note: `Kabel${VERTICAL_TAB}oben`,
    } as unknown as PhotoPatch;

    expect(checkPhotoPatch(patch)).toEqual({
      ok: false,
      error: {
        kind: 'validation',
        issues: [
          { field: 'stage', code: 'required' },
          { field: 'takenAt', code: 'required' },
          { field: 'note', code: 'invalidCharacters', codePoints: [0x0b] },
        ],
      },
    });
  });

  it('reports a takenAt out of range', () => {
    expect(checkPhotoPatch({ takenAt: -TIMESTAMP_LIMIT - 1 })).toEqual({
      ok: false,
      error: {
        kind: 'validation',
        issues: [
          { field: 'takenAt', code: 'outOfRange', min: -TIMESTAMP_LIMIT, max: TIMESTAMP_LIMIT },
        ],
      },
    });
  });

  it('drops parents, the file, the dimensions and the sync fields from a patch', () => {
    const patch = {
      note: 'Neu',
      propertyId: 'property-2',
      roomId: 'room-2',
      wallId: 'wall-2',
      filePath: 'photo/other.jpg',
      widthPx: 1,
      heightPx: 1,
      id: 'forged-id',
      deletedAt: TAKEN_AT,
    } as PhotoPatch;

    expect(checkPhotoPatch(patch)).toStrictEqual({
      ok: true,
      value: { stage: undefined, takenAt: undefined, note: 'Neu' },
    });
  });
});
