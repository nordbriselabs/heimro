import { describe, expect, expectTypeOf, it } from 'vitest';
import type { SnapshotCheck } from '../../database/errors';
import { checkFailure, reportableName, type DatabaseCheck } from './check-failure';

describe('DatabaseCheck', () => {
  it('names the same checks as the public SnapshotCheck, besides its three steps', () => {
    expectTypeOf<
      Exclude<SnapshotCheck, 'snapshot' | 'setup' | 'statistics'>
    >().toEqualTypeOf<DatabaseCheck>();
  });
});

describe('checkFailure', () => {
  it('builds a frozen failure with null for every part not given', () => {
    const failure = checkFailure('header');

    expect(failure).toStrictEqual({ check: 'header', table: null, column: null, count: null });
    expect(Object.isFrozen(failure)).toBe(true);
  });

  it('keeps reportable names and the count', () => {
    expect(checkFailure('storage-type', { table: 'photo', column: 'file_path', count: 3 })).toEqual(
      { check: 'storage-type', table: 'photo', column: 'file_path', count: 3 },
    );
  });

  it('turns names that are not reportable into null and keeps the rest', () => {
    expect(checkFailure('enum', { table: 'Photo', column: 'stage', count: 1 })).toEqual({
      check: 'enum',
      table: null,
      column: 'stage',
      count: 1,
    });
  });
});

describe('reportableName', () => {
  it.each(['photo', 'schema_migration', 'a', 'event_photo', 'x1', `a${'b'.repeat(62)}`])(
    'reports %s',
    (name) => {
      expect(reportableName(name)).toBe(name);
    },
  );

  // Names a crafted file could carry: case, quotes, SQL, a leading digit or underscore, more than
  // 63 characters, a bidi override, U+0000, a non-ASCII letter, a space.
  it.each([
    '',
    'Photo',
    'FILE_PATH',
    'x"; DROP TABLE photo; --',
    '1photo',
    '_photo',
    `a${'b'.repeat(63)}`,
    'photo\u202e',
    'photo\u0000',
    'k\u00fcche',
    'event photo',
    'photo-1',
  ])('reports no name for %j', (name) => {
    expect(reportableName(name)).toBeNull();
  });

  it('reports no name for null', () => {
    expect(reportableName(null)).toBeNull();
  });
});
