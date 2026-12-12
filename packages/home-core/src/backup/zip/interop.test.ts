/**
 * Standard tools read what the writer writes (#58, #148): Info-ZIP `unzip -t` tests every entry
 * (CRC-32 included), and Python's `zipfile` reads every entry back. Both tools are required, not
 * optional: CI (ubuntu-latest) has them, and a machine without them fails here with a message that
 * names the missing tool instead of passing silently.
 */

import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  assembleStoredZip,
  buildStoredZip,
  textBytes,
  type TestZipFile,
} from '../../testing/stored-zip';
import { planBackupZip } from './backup-order';
import { crc32 } from './crc32';
import type { ZipFieldLimits } from './plan';

/** An entry whose data holds the local header, data descriptor and central header signatures. */
const SIGNATURES = new Uint8Array([
  ...[0x50, 0x4b, 0x03, 0x04],
  ...textBytes('between'),
  ...[0x50, 0x4b, 0x07, 0x08],
  ...[0x50, 0x4b, 0x01, 0x02],
  ...[0x50, 0x4b, 0x05, 0x06],
  ...textBytes('end'),
]);

const FILES: readonly TestZipFile[] = [
  { name: 'manifest.json', data: textBytes('{"format":"nordbrise-home-backup"}') },
  { name: 'database.sqlite', data: new Uint8Array(randomBytes(70_000)) },
  { name: 'files/photo/signatures.jpg', data: SIGNATURES },
  { name: 'files/document/empty.pdf', data: new Uint8Array() },
  { name: 'files/photo/a/b/c/d/e/f/deep.jpg', data: new Uint8Array(randomBytes(1000)) },
];

/** Every field of the records goes to ZIP64. */
const ALL_ZIP64: ZipFieldLimits = { field32: 0, field16: 0 };

/** Some entries, the entry count and the central directory offset go to ZIP64, others not. */
const SOME_ZIP64: ZipFieldLimits = { field32: 70_100, field16: 5 };

/** Reads the archive given as argument and prints name, size and SHA-256 of every entry. */
const PYTHON_READER = `
import hashlib, json, sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as archive:
    bad = archive.testzip()
    entries = []
    for info in archive.infolist():
        data = archive.read(info)
        entries.append({
            "name": info.filename,
            "size": len(data),
            "sha256": hashlib.sha256(data).hexdigest(),
            "method": info.compress_type,
            "flags": info.flag_bits,
            "date_time": list(info.date_time),
            "extra": info.extra.hex(),
            "comment": info.comment.hex(),
        })
    print(json.dumps({"bad": bad, "comment": archive.comment.hex(), "entries": entries}))
`;

const workDirectory = mkdtempSync(join(tmpdir(), 'home-core-zip-'));
afterAll(() => rmSync(workDirectory, { recursive: true, force: true }));

function writeArchive(fileName: string, bytes: Uint8Array): string {
  const path = join(workDirectory, fileName);
  writeFileSync(path, bytes);
  return path;
}

function run(command: string, args: readonly string[]): string {
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (result.error) {
    throw new Error(
      `${command} could not run (${result.error.message}); install it to run this test`,
    );
  }
  expect(result.stderr, `${command} wrote to stderr`).toBe('');
  expect(result.status, `${command} failed: ${result.stdout}`).toBe(0);
  return result.stdout;
}

function sha256(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

/** What Python reads back for an entry: its data unchanged and nothing that varies by writer. */
function expectedPythonEntry({ name, data }: TestZipFile) {
  return {
    name,
    size: data.length,
    sha256: sha256(data),
    method: 0,
    flags: 0,
    date_time: [1980, 1, 1, 0, 0, 0],
    comment: '',
  };
}

describe.each([
  ['without ZIP64', undefined],
  ['with every field forced to ZIP64', ALL_ZIP64],
  ['with some fields forced to ZIP64', SOME_ZIP64],
])('an archive %s', (label, limits) => {
  const { plan, bytes } = buildStoredZip(FILES, limits);
  const path = writeArchive(`${label.replaceAll(' ', '-')}.zip`, bytes);

  it('passes unzip -t, CRC-32 of every entry included', () => {
    const output = run('unzip', ['-t', path]);

    expect(output).toContain('No errors detected');
    for (const { name } of FILES) expect(output).toMatch(new RegExp(`testing: ${name}\\s+OK`));
  });

  it('comes back whole through unzip -p, the entry with ZIP signatures included', () => {
    const signatures = spawnSync('unzip', ['-p', path, 'files/photo/signatures.jpg']);

    expect(signatures.status).toBe(0);
    expect(new Uint8Array(signatures.stdout)).toEqual(SIGNATURES);
  });

  it('is read back by Python zipfile in order, every entry whole', () => {
    const read = JSON.parse(run('python3', ['-I', '-c', PYTHON_READER, path])) as {
      bad: string | null;
      comment: string;
      entries: { extra: string }[];
    };

    expect(read.bad).toBeNull();
    expect(read.comment).toBe('');
    expect(read.entries).toEqual(
      FILES.map((file) => expect.objectContaining(expectedPythonEntry(file))),
    );
    // No extra field except ZIP64 (header ID 0x0001), and only where a field needs it.
    read.entries.forEach((entry, index) => {
      const planned = plan.entries[index];
      const zip64 = planned?.sizesNeedZip64 === true || planned?.offsetNeedsZip64 === true;
      expect(entry.extra.startsWith('0100')).toBe(zip64);
      expect(entry.extra === '').toBe(!zip64);
    });
  });
});

describe('a forced ZIP64 archive', () => {
  it('uses ZIP64 in every place the test limits reach', () => {
    const { plan } = buildStoredZip(FILES, SOME_ZIP64);
    const [manifest, database, ...rest] = plan.entries;

    expect(manifest).toMatchObject({ sizesNeedZip64: false, offsetNeedsZip64: false });
    expect(database).toMatchObject({ sizesNeedZip64: false, offsetNeedsZip64: false });
    expect(rest.every((entry) => entry.offsetNeedsZip64 && !entry.sizesNeedZip64)).toBe(true);
    expect(plan.countNeedsZip64).toBe(true);
    expect(plan.centralDirectoryOffsetNeedsZip64).toBe(true);
    expect(plan.centralDirectorySizeNeedsZip64).toBe(false);

    const all = buildStoredZip(FILES, ALL_ZIP64).plan;
    expect(all.entries.every((entry) => entry.sizesNeedZip64 && entry.offsetNeedsZip64)).toBe(true);
  });
});

describe('a backup archive planned in the order of format v1', () => {
  it('passes unzip -t', () => {
    const plan = planBackupZip(
      FILES.map(({ name, data }) => ({ name, size: data.length, crc32: crc32(data) })),
    );
    const bytes = assembleStoredZip(
      plan,
      FILES.map(({ data }) => data),
    );

    expect(bytes.length).toBe(plan.archiveSize);
    expect(run('unzip', ['-t', writeArchive('backup.zip', bytes)])).toContain('No errors detected');
  });
});
