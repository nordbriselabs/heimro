import { describe, expect, it } from 'vitest';
import { asciiLowerCase, isFilePathColumnName, isStoredFilePath } from './path-rule';

/** A path of `count` segments, each `segment`. */
const segments = (count: number, segment = 'a') =>
  Array.from({ length: count }, () => segment).join('/');

describe('isStoredFilePath', () => {
  it.each([
    ['a photo path with a UUID v7 file name', 'photo/0194f3a2-7c1e-7abc-8def-0123456789ab.jpg'],
    ['a single one-character segment', 'a'],
    ['a segment starting with a digit', '0/9.pdf'],
    ['inner dots, underscores and hyphens', 'a.b_c-d/e..f'],
    ['a segment ending in a dot', 'a./b-'],
    ['exactly 8 segments', segments(8)],
    ['a segment of exactly 100 bytes', 'a'.repeat(100)],
    ['exactly 200 bytes in total', `${'a'.repeat(100)}/${'b'.repeat(99)}`],
    // Deliberately valid: Windows reserved names and trailing dots (see `isStoredFilePath`).
    ['the Windows reserved name `con`', 'con'],
    ['the Windows reserved name `nul` with an extension', 'nul.jpg'],
    ['a bare segment ending in a dot', 'a.'],
  ])('accepts %s', (_case, path) => {
    expect(isStoredFilePath(path)).toBe(true);
  });

  it.each([
    ['an empty string', ''],
    ['a `..` segment', '..'],
    ['a `.` segment', '.'],
    ['`..` as a middle segment', 'photo/../home.db'],
    ['`.` as a middle segment', 'photo/./a.jpg'],
    ['an empty middle segment', 'a//b'],
    ['a trailing `/`', 'photo/'],
    ['a leading `/`', '/photo/a.jpg'],
    ['a lone backslash', '\\'],
    ['a backslash inside a segment', 'a\\b'],
    ['upper case', 'Photo/a.jpg'],
    ['an umlaut in NFC', 'bäd.jpg'],
    ['an umlaut in NFD', 'bäd.jpg'],
    ['a control character', 'a\nb'],
    ['a trailing line break', 'a.jpg\n'],
    ['a NUL character', 'a\u0000.jpg'],
    ['a space', 'a b.jpg'],
    ['percent-encoded dots', '%2e%2e/a'],
    ['9 segments', segments(9)],
    ['a segment of 101 bytes', 'a'.repeat(101)],
    ['201 bytes in total', `${'a'.repeat(100)}/${'b'.repeat(100)}`],
    ['a segment starting with `.`', 'photo/.hidden'],
    ['a segment starting with `-`', '-a'],
    ['a segment starting with `_`', '_a'],
    ['a lone surrogate', 'a\uD800.jpg'],
    ['a Cyrillic look-alike of `a`', '\u0430.jpg'],
    ['a full-width letter', '\uFF41'],
    ['a Windows drive letter', 'C:/a'],
    ['`..` behind a mixed separator', 'a/..\\b'],
  ])('rejects %s', (_case, path) => {
    expect(isStoredFilePath(path)).toBe(false);
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['a number', 1],
    ['an array of segments', ['photo', 'a.jpg']],
    ['a String object', new String('a')],
  ])('rejects %s, which is not a string', (_case, value) => {
    expect(isStoredFilePath(value)).toBe(false);
  });
});

describe('isFilePathColumnName', () => {
  it.each([
    ['the name itself', 'file_path'],
    ['a name ending in `_file_path`', 'thumbnail_file_path'],
    ['a name of several words ending in `_file_path`', 'floor_plan_file_path'],
    // SQLite compares names ASCII case-insensitively, so these name the same columns.
    ['upper case', 'FILE_PATH'],
    ['mixed case after a prefix', 'Thumbnail_File_Path'],
    ['upper case after a prefix', 'thumbnail_FILE_PATH'],
  ])('accepts %s', (_case, name) => {
    expect(isFilePathColumnName(name)).toBe(true);
  });

  it.each([
    ['a name without `file_path`', 'note'],
    ['a name with `path` only', 'label_path'],
    ['`file_path` at the start', 'file_path_note'],
    ['`file_path` in the middle', 'old_file_path_note'],
    ['the plural', 'file_paths'],
    ['the plural after a prefix', 'photo_file_paths'],
    ['`file_path` without a `_` before it', 'photofile_path'],
    ['`filepath` without the `_`', 'filepath'],
    ['camelCase, the field key rather than the column name', 'filePath'],
    ['`File_Path_Note` in mixed case', 'File_Path_Note'],
    ['a trailing space', 'file_path '],
    ['the empty name', ''],
  ])('refuses %s', (_case, name) => {
    expect(isFilePathColumnName(name)).toBe(false);
  });
});

describe('asciiLowerCase', () => {
  // `toLowerCase` would turn the Kelvin sign U+212A into `k`; SQLite folds A to Z only.
  it('folds A to Z only, as SQLite does', () => {
    expect(asciiLowerCase('CREATE vIRTUAL Table @[`{')).toBe('create virtual table @[`{');
    expect(asciiLowerCase('\u212A\u00C4\u0130Z')).toBe('\u212A\u00C4\u0130z');
    expect('\u212A\u00C4'.toLowerCase()).toBe('k\u00E4');
  });
});
