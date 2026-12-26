/**
 * Backup archives of format v1 for Jest whose entries hold real bytes and fitting digests, and whose
 * records a test can make deviate from them. `stored-zip.ts` is the short form for tests that never
 * read the entries. Outside `__tests__/`, because Jest runs every file there as a test file. Import
 * it from tests only.
 */
import {
  crc32,
  encodeBackupManifest,
  planStoredZip,
  storedZipCentralHeader,
  storedZipEndRecords,
  storedZipLocalHeader,
  type BackupManifestEntry,
} from '@nordbrise/home-core';

import { createNobleSha256 } from '../services/backup/sha256';

/** One entry of a test archive: its data and how its manifest entry or ZIP records deviate. */
export interface ArchiveEntry {
  readonly name: string;
  readonly data: Uint8Array;
  /** Listed in the manifest; false for an entry only the ZIP holds. */
  readonly listed?: boolean;
  /** The SHA-256 the manifest states, if not the data's. */
  readonly sha256?: string;
  /** The CRC-32 the ZIP records state, if not the data's. */
  readonly crc32?: number;
  /** The name the ZIP records state, if not `name`, the manifest's. */
  readonly zipName?: string;
}

/** What the manifest of a test archive states besides its entries. */
export interface CraftedManifest {
  readonly schemaVersion: number;
  readonly missingFiles?: readonly string[];
}

/** The fields of an SQLite header that `craftDatabase` can set, by their offsets. */
export const HEADER_OFFSETS = { userVersion: 60, applicationId: 68 } as const;

/** Offset of the file format write version; the read version follows it, one byte each. */
const FILE_FORMAT_VERSIONS_OFFSET = 18;

/**
 * `length` bytes, at least 100, that start with a database header every rule of R4 (b) accepts and
 * go on with zeros. `fields` sets 4-byte fields by offset. No database: SQLite cannot open it.
 */
export function craftDatabase(
  length: number,
  fields: Readonly<Record<number, number>> = {},
): Uint8Array {
  const bytes = new Uint8Array(length);
  bytes.set(Uint8Array.from('SQLite format 3', (character) => character.charCodeAt(0)));
  // The file format write and read versions: WAL mode.
  bytes.set([2, 2], FILE_FORMAT_VERSIONS_OFFSET);
  const view = new DataView(bytes.buffer);
  // The schema format and the text encoding (UTF-8).
  view.setUint32(44, 4);
  view.setUint32(56, 1);
  for (const [offset, value] of Object.entries(fields)) view.setUint32(Number(offset), value);
  return bytes;
}

/** A copy of `database` with the file format versions 1 and 1, as outside WAL mode. */
export function withoutWalMode(database: Uint8Array): Uint8Array {
  return withFileFormatVersions(database, 1);
}

/**
 * A copy of `database`, the bytes of a closed `VACUUM INTO` output, in WAL mode. SQLite writes that
 * output with a rollback journal; in a backup, B3 has switched it.
 */
export function inWalMode(database: Uint8Array): Uint8Array {
  return withFileFormatVersions(database, 2);
}

function withFileFormatVersions(database: Uint8Array, version: number): Uint8Array {
  const bytes = Uint8Array.from(database);
  bytes.set([version, version], FILE_FORMAT_VERSIONS_OFFSET);
  return bytes;
}

/** A backup archive in format v1 for `entries`, written with home-core's record functions. */
export function craftBackup(
  entries: readonly ArchiveEntry[],
  { schemaVersion, missingFiles = [] }: CraftedManifest,
): Uint8Array {
  const manifestEntries: BackupManifestEntry[] = entries
    .filter((entry) => entry.listed !== false)
    .map((entry) => ({
      path: entry.name,
      size: entry.data.length,
      sha256: entry.sha256 ?? sha256Of(entry.data),
    }));
  const manifest = encodeBackupManifest({
    schemaVersion,
    createdAt: 1_700_000_000_000,
    app: { id: 'test.heimro', version: '1.0.0' },
    entries: manifestEntries,
    missingFiles,
  });
  if (!manifest.ok) throw new Error('test setup: manifest');
  const all: ArchiveEntry[] = [{ name: 'manifest.json', data: manifest.value }, ...entries];
  // planStoredZip, not planBackupZip: a crafted archive may hold a name format v1 refuses.
  const plan = planStoredZip(
    all.map((entry) => ({
      name: entry.zipName ?? entry.name,
      size: entry.data.length,
      crc32: entry.crc32 ?? crc32(entry.data),
    })),
  );
  const parts = plan.entries.flatMap((planned, index) => [
    storedZipLocalHeader(planned),
    all[index]?.data ?? new Uint8Array(0),
  ]);
  parts.push(...plan.entries.map(storedZipCentralHeader), storedZipEndRecords(plan));
  return concat(parts);
}

function sha256Of(data: Uint8Array): string {
  const hash = createNobleSha256();
  hash.update(data);
  return hash.digestHex();
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const result = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  parts.reduce((offset, part) => {
    result.set(part, offset);
    return offset + part.length;
  }, 0);
  return result;
}
