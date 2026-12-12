import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { assembleStoredZip, buildStoredZip, textBytes } from '../../testing/stored-zip';
import { planBackupZip } from './backup-order';
import { crc32 } from './crc32';

/**
 * The bytes of backup format v1 are permanent (ADR-0012, section 12): every backup written today
 * must stay readable, and equal input must keep giving identical bytes. These two SHA-256 values
 * pin the writer's output for fixed synthetic input. If one changes, the writer changed format v1
 * – that is never a test to update, it is a bug or a new format version.
 */
const SMALL_V1_ARCHIVE_SHA256 = '6d6b0de8640252decb767a5bd392ffc9ac7d475310f2d3dd4db229a761ea63a0';
const ALL_ZIP64_ARCHIVE_SHA256 = 'bc4db0cf350cd7d165223f331b2eba17b14b8ddb08712c27de47c6ca3a08f086';

/** Fixed synthetic entries in the order of format v1. */
const FILES = [
  {
    name: 'manifest.json',
    data: textBytes('{"format":"nordbrise-home-backup","format_version":1}'),
  },
  { name: 'database.sqlite', data: textBytes('SQLite format 3\u0000synthetic') },
  {
    name: 'files/photo/0194f3a2-7c1e-7abc-8def-0123456789ab.jpg',
    data: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
  },
  { name: 'files/document/0194f3a2-7c1e-7abc-8def-0123456789ac.pdf', data: new Uint8Array() },
];

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

describe('format v1 bytes', () => {
  it('gives the pinned bytes for a small backup planned by planBackupZip', () => {
    const plan = planBackupZip(
      FILES.map(({ name, data }) => ({ name, size: data.length, crc32: crc32(data) })),
    );
    const bytes = assembleStoredZip(
      plan,
      FILES.map(({ data }) => data),
    );

    expect(sha256(bytes)).toBe(SMALL_V1_ARCHIVE_SHA256);
  });

  it('gives the pinned bytes with ZIP64 forced on every field', () => {
    const { plan, bytes } = buildStoredZip(FILES, { field32: 0, field16: 0 });

    expect(plan.countNeedsZip64).toBe(true);
    expect(plan.centralDirectorySizeNeedsZip64).toBe(true);
    expect(plan.centralDirectoryOffsetNeedsZip64).toBe(true);
    expect(
      plan.entries.every(
        ({ sizesNeedZip64, offsetNeedsZip64 }) => sizesNeedZip64 && offsetNeedsZip64,
      ),
    ).toBe(true);
    expect(sha256(bytes)).toBe(ALL_ZIP64_ARCHIVE_SHA256);
  });
});
