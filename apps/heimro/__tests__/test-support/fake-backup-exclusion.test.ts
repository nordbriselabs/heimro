import { describe, expect, it } from '@jest/globals';

import {
  createFakeBackupExclusion,
  fileStatOverKind,
} from '../../test-support/fake-backup-exclusion';

const FOLDER = '/doc/backups';

describe('createFakeBackupExclusion', () => {
  it('keeps the attribute per path and records every call in order', () => {
    const log = ['before'];
    const fake = createFakeBackupExclusion(log);

    fake.setExcluded(FOLDER, true);
    const afterSet = fake.isExcluded(FOLDER);
    fake.setExcluded(FOLDER, false);

    expect(afterSet).toBe(true);
    expect(fake.isExcluded(FOLDER)).toBe(false);
    expect(fake.calls).toBe(log);
    expect(log).toEqual([
      'before',
      `set ${FOLDER} true`,
      `read ${FOLDER}`,
      `set ${FOLDER} false`,
      `read ${FOLDER}`,
    ]);
  });

  it('throws the given value for a failed operation, after recording the call', () => {
    const fake = createFakeBackupExclusion();
    fake.failOn('set', FOLDER, 'boom');
    fake.failOn('read', FOLDER, new Error('read failed'));

    expect(() => fake.setExcluded(FOLDER, true)).toThrow('boom');
    expect(() => fake.isExcluded(FOLDER)).toThrow('read failed');
    expect(fake.excluded.has(FOLDER)).toBe(false);
    expect(fake.calls).toEqual([`set ${FOLDER} true`, `read ${FOLDER}`]);
  });

  it('returns a forced read whatever was set', () => {
    const fake = createFakeBackupExclusion();
    fake.readAs(FOLDER, true);

    fake.setExcluded(FOLDER, false);

    expect(fake.isExcluded(FOLDER)).toBe(true);
  });
});

describe('fileStatOverKind', () => {
  it('maps each kind to an lstat result and returns the path as its realpath', () => {
    const kinds: Record<string, 'missing' | 'file' | 'directory'> = {
      '/a': 'missing',
      '/b': 'file',
      '/c': 'directory',
    };
    const stat = fileStatOverKind((path) => kinds[path] ?? 'missing');

    expect(stat.lstat('/a')).toBeNull();
    expect(stat.lstat('/b')).toEqual({ type: 'file', size: 0 });
    expect(stat.lstat('/c')).toEqual({ type: 'directory' });
    expect(stat.realpath('/c')).toBe('/c');
  });
});
