import { describe, expect, it } from '@jest/globals';
import { isStoredFilePath } from '@nordbrise/home-core';

import {
  InvalidStoredFileNameError,
  STORED_FILE_EXTENSIONS,
  STORED_FILE_KINDS,
  storedFilePathFor,
  type StoredFileKind,
  type StoredFileMimeType,
} from '../../../services/files/stored-file-path';

const ID = '01890a5d-ac96-774b-bcce-b302099a8057';

function reasonOf(build: () => unknown): string | null {
  try {
    build();
  } catch (error) {
    if (error instanceof InvalidStoredFileNameError) return error.reason;
    throw error;
  }
  return null;
}

describe('the permanent lists (#34 AC 2)', () => {
  it('keeps the kinds photo and document, frozen', () => {
    expect(STORED_FILE_KINDS).toEqual(['photo', 'document']);
    expect(Object.isFrozen(STORED_FILE_KINDS)).toBe(true);
  });

  it('keeps the lowercase extensions by MIME type, frozen (#10 rule 1)', () => {
    expect(STORED_FILE_EXTENSIONS).toEqual({
      'image/jpeg': 'jpg',
      'image/heic': 'heic',
      'image/png': 'png',
      'application/pdf': 'pdf',
    });
    expect(Object.isFrozen(STORED_FILE_EXTENSIONS)).toBe(true);
  });
});

describe('storedFilePathFor', () => {
  it.each([
    ['photo', 'image/jpeg', `photo/${ID}.jpg`],
    ['photo', 'image/heic', `photo/${ID}.heic`],
    ['photo', 'image/png', `photo/${ID}.png`],
    ['document', 'application/pdf', `document/${ID}.pdf`],
  ] as const)('builds %s with %s as <kind>/<id>.<ext>', (kind, mimeType, expected) => {
    const path = storedFilePathFor(kind, ID, mimeType);

    expect(path).toBe(expected);
    expect(isStoredFilePath(path)).toBe(true);
  });

  it.each([
    ['an upper-case UUID', ID.toUpperCase()],
    ['a UUID v4', '0f8fad5b-d9cb-469f-a165-70867728950e'],
    ['a name from input', 'IMG_0001'],
    ['a path', '../home'],
    ['the empty string', ''],
  ])('refuses %s as the ID (#10 rule 7)', (_name, id) => {
    expect(reasonOf(() => storedFilePathFor('photo', id, 'image/jpeg'))).toBe('id');
  });

  it('refuses an ID that is no string', () => {
    expect(reasonOf(() => storedFilePathFor('photo', 7 as unknown as string, 'image/jpeg'))).toBe(
      'id',
    );
  });

  it.each(['photos', 'Photo', '..', 'home.db'])('refuses the kind %s', (kind) => {
    expect(reasonOf(() => storedFilePathFor(kind as StoredFileKind, ID, 'image/jpeg'))).toBe(
      'kind',
    );
  });

  it.each(['image/HEIC', 'image/gif', 'toString', '__proto__', 'IMG_0001.HEIC'])(
    'refuses the MIME type %s',
    (mimeType) => {
      expect(reasonOf(() => storedFilePathFor('photo', ID, mimeType as StoredFileMimeType))).toBe(
        'mime-type',
      );
    },
  );

  it('names no value or path in its error', () => {
    try {
      storedFilePathFor('photo', '../../home.db', 'image/jpeg');
    } catch (error) {
      expect(error).toBeInstanceOf(InvalidStoredFileNameError);
      expect((error as Error).message).not.toContain('home.db');
      expect((error as InvalidStoredFileNameError).code).toBe('invalidStoredFileName');
      return;
    }
    throw new Error('expected a refusal');
  });
});
