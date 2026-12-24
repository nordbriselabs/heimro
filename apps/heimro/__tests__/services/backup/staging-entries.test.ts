import { describe, expect, it } from '@jest/globals';

import {
  stagingMayHoldEntries,
  type StagingEntriesFiles,
} from '../../../services/backup/staging-entries';
import { headerWith } from '../../../test-support/fake-restore-swap';

const STAGING = '/doc/restore-staging';
const DATABASE = `${STAGING}/home.db`;
const LOG = `${STAGING}/home.db-wal`;

const NUMBERED = headerWith(1_798_761_600_000);
const PLAIN = headerWith(undefined);

/** `restore-staging/` with these files. */
function filesWith(
  content: Readonly<Record<string, Uint8Array>>,
  overrides: Partial<StagingEntriesFiles> = {},
): StagingEntriesFiles {
  const bytesOf = (path: string): Uint8Array => {
    const bytes = content[path];
    if (bytes === undefined) throw new Error('test: no file');
    return bytes;
  };
  return {
    documentDirectory: '/doc',
    list: () => Object.keys(content),
    exists: (path) => content[path] !== undefined,
    size: (path) => bytesOf(path).length,
    readHeader: async (path) => bytesOf(path).slice(0, 100),
    ...overrides,
  };
}

const failing = (): never => {
  throw new Error('EIO /private/secret');
};

describe('stagingMayHoldEntries', () => {
  it.each<[string, Readonly<Record<string, Uint8Array>>, boolean]>([
    ['the number of a passed restore', { [DATABASE]: NUMBERED }, true],
    ['a log that is not empty', { [DATABASE]: PLAIN, [LOG]: new Uint8Array([1]) }, true],
    ['a log without a database', { [LOG]: new Uint8Array([1]) }, true],
    ['neither', { [DATABASE]: PLAIN }, false],
    ['an empty log', { [DATABASE]: PLAIN, [LOG]: new Uint8Array() }, false],
    ['a database that is cut short', { [DATABASE]: PLAIN.slice(0, 10) }, false],
    ['nothing', {}, false],
  ])('with %s: %s', async (_label, content, expected) => {
    expect(await stagingMayHoldEntries(filesWith(content))).toBe(expected);
  });

  it.each<[string, Partial<StagingEntriesFiles>]>([
    ['the folder cannot be listed', { list: failing }],
    ['a size cannot be read', { size: failing }],
    ['the header cannot be read', { readHeader: async () => failing() }],
    ['fewer header bytes came than the file has', { readHeader: async () => PLAIN.slice(0, 50) }],
  ])('is true if %s, since nothing is known then', async (_label, overrides) => {
    expect(await stagingMayHoldEntries(filesWith({ [DATABASE]: PLAIN }, overrides))).toBe(true);
  });
});
