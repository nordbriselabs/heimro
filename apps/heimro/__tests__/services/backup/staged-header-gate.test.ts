import { describe, expect, it } from '@jest/globals';
import type { BackupEntrySink, BackupManifestEntry } from '@nordbrise/home-core';

import {
  gatedByDatabaseHeader,
  StagedHeaderRefusedError,
} from '../../../services/backup/staged-header-gate';
import {
  craftDatabase,
  HEADER_OFFSETS,
  withoutWalMode,
} from '../../../test-support/crafted-backup';

const PHOTO = 'files/photo/0194f3a2-7c1e-7abc-8def-0123456789ab.jpg';
const entry = (path: string): BackupManifestEntry => ({ path, size: 0, sha256: '' });

/** A sink that records its calls and keeps what was written, by entry. */
function fakeSink(openError?: Error) {
  const calls: string[] = [];
  const written = new Map<string, number[]>();
  const sink: BackupEntrySink = {
    openEntry: async ({ path }) => {
      calls.push(`open ${path}`);
      if (openError !== undefined) throw openError;
      const bytes: number[] = [];
      written.set(path, bytes);
      return {
        write: async (chunk) => {
          calls.push(`write ${chunk.length}`);
          bytes.push(...chunk);
        },
        close: async () => void calls.push('close'),
      };
    },
  };
  return { sink, calls, written };
}

describe('gatedByDatabaseHeader', () => {
  it('opens the database only once 100 bytes have arrived, and writes every byte once', async () => {
    const { sink, calls, written } = fakeSink();
    const database = craftDatabase(250);
    const writer = await gatedByDatabaseHeader(sink).openEntry(entry('database.sqlite'));

    await writer.write(database.subarray(0, 60));
    await writer.write(database.subarray(60, 99));
    expect(calls).toEqual([]);
    await writer.write(database.subarray(99, 120));
    await writer.write(database.subarray(120));
    await writer.close();

    expect(calls).toEqual(['open database.sqlite', 'write 120', 'write 130', 'close']);
    expect(written.get('database.sqlite')).toEqual([...database]);
  });

  it('keeps its own copy of the first bytes: a chunk may be a view that changes', async () => {
    const { sink, written } = fakeSink();
    const database = craftDatabase(200);
    const shared = database.slice(0, 50);
    const writer = await gatedByDatabaseHeader(sink).openEntry(entry('database.sqlite'));

    await writer.write(shared);
    shared.fill(0xff);
    await writer.write(database.subarray(50));

    expect(written.get('database.sqlite')).toEqual([...database]);
  });

  it.each([
    ['with a number', craftDatabase(200, { [HEADER_OFFSETS.applicationId]: 1 })],
    ['that is not in WAL mode (#501)', withoutWalMode(craftDatabase(200))],
  ])('never opens a database %s, and closes quietly after the refusal', async (_case, database) => {
    const { sink, calls } = fakeSink();
    const writer = await gatedByDatabaseHeader(sink).openEntry(entry('database.sqlite'));

    await expect(writer.write(database)).rejects.toThrow(StagedHeaderRefusedError);
    await expect(writer.close()).resolves.toBeUndefined();
    expect(calls).toEqual([]);
  });

  it('refuses a database that ends before its header does', async () => {
    const { sink, calls } = fakeSink();
    const writer = await gatedByDatabaseHeader(sink).openEntry(entry('database.sqlite'));

    await writer.write(craftDatabase(100).subarray(0, 99));

    await expect(writer.close()).rejects.toThrow(StagedHeaderRefusedError);
    expect(calls).toEqual([]);
  });

  it('passes on a failed open and has nothing to close then', async () => {
    const openError = new Error('ENOSPC');
    const { sink, calls } = fakeSink(openError);
    const writer = await gatedByDatabaseHeader(sink).openEntry(entry('database.sqlite'));

    await expect(writer.write(craftDatabase(200))).rejects.toBe(openError);
    await expect(writer.close()).resolves.toBeUndefined();
    expect(calls).toEqual(['open database.sqlite']);
  });

  it('passes every other entry straight through', async () => {
    const { sink, calls } = fakeSink();
    const writer = await gatedByDatabaseHeader(sink).openEntry(entry(PHOTO));

    await writer.write(new Uint8Array(3));
    await writer.close();

    expect(calls).toEqual([`open ${PHOTO}`, 'write 3', 'close']);
  });
});
