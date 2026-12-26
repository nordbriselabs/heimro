import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { APP_SCHEMA_VERSION } from '../migrations/bundle-version';
import { bundledMigrations } from '../migrations/bundle.generated';
import { applyMigrations } from '../migrations/runner';
import type { Clock } from '../sync';
import { memorySource, recordedData, recordingSink } from '../testing/backup-archive';
import { nodeCheckCopies } from '../testing/check-copy';
import { openFileDatabase, type TestDatabase } from '../testing/file-database';
import { fixtureMigration } from '../testing/fixture-migrations';
import { nodeBackupFiles } from '../testing/node-backup-files';
import { openNodeScratchDatabase } from '../testing/scratch-database';
import { buildStoredZip } from '../testing/stored-zip';
import { checkRestoreHeader, SQLITE_HEADER_BYTES } from './checks/header';
import { readBackupManifest, readBackupManifestAtSchemaVersion } from './manifest';
import { checkBackupManifestCaps, encodeBackupManifest } from './manifest-writer';
import { createBackupSnapshot } from './snapshot';
import { copyBackupEntries, readBackupManifestBytes } from './zip/backup-reader';

// #149 (gap in B8, review of PR #143 on #58): in safe mode the live database can be newer than
// the app (`database-newer-than-app`). A backup of it is written at the snapshot's schema version
// and must read back in full – manifest, every entry and its digest – at that version, even though
// a restore by this app would refuse it as `backup-newer`. Synthetic data only.

const NOW = Date.parse('2026-11-27T06:00:00.000Z');
const clock: Clock = { now: () => new Date(NOW) };
const noCopy = { clock, copyBeforeMigrating: { kind: 'none' } } as const;
const APP = { id: 'de.nordbriselabs.wallory', version: '0.1.0' } as const;
const NEWER_SCHEMA_VERSION = APP_SCHEMA_VERSION + 1;

/** A photo whose file exists and a document whose file is missing. */
const ROWS: readonly string[] = [
  `INSERT INTO property (id, name, created_at, updated_at) VALUES ('p1', 'Haus', 1, 1)`,
  `INSERT INTO floor (id, property_id, name, sort_order, created_at, updated_at)
    VALUES ('f1', 'p1', 'EG', 0, 1, 1)`,
  `INSERT INTO room (id, floor_id, name, sort_order, created_at, updated_at)
    VALUES ('r1', 'f1', 'Küche', 0, 1, 1)`,
  `INSERT INTO wall (id, room_id, name, width_cm, height_cm, created_at, updated_at)
    VALUES ('w1', 'r1', 'Nord', NULL, 250, 1, 1)`,
  `INSERT INTO photo (id, property_id, room_id, wall_id, file_path, width_px, height_px, stage,
      taken_at, created_at, updated_at)
    VALUES ('ph1', 'p1', 'r1', 'w1', 'photo/a.jpg', 4000, 3000, 'shell', 1, 1, 1)`,
  `INSERT INTO document (id, property_id, title, amount_cents, file_path, file_type,
      created_at, updated_at)
    VALUES ('d1', 'p1', 'Rechnung', 12999, 'document/r.pdf', 'pdf', 1, 1)`,
];

/** A migration this app does not bundle: a new file path column, filled for the photo. */
const NEWER_MIGRATION = fixtureMigration(NEWER_SCHEMA_VERSION, 'thumbnails', [
  'ALTER TABLE photo ADD COLUMN thumbnail_file_path text',
  "UPDATE photo SET thumbnail_file_path = 'photo/a-thumb.jpg' WHERE id = 'ph1'",
]);

/** The stored files that exist, with synthetic bytes. */
const PRESENT_FILES: Readonly<Record<string, Uint8Array>> = {
  'photo/a.jpg': Uint8Array.from({ length: 3_000 }, (_, index) => index % 251),
  'photo/a-thumb.jpg': Uint8Array.from({ length: 500 }, (_, index) => (index * 7) % 256),
};

let directory: string;
let filesDir: string;
let copyPath: string;
let live: TestDatabase;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'home-core-safe-mode-read-back-'));
  filesDir = join(directory, 'data', 'files');
  copyPath = join(directory, 'backup-work', 'database.sqlite');
  mkdirSync(dirname(copyPath), { recursive: true });
  for (const [storedPath, data] of Object.entries(PRESENT_FILES)) {
    mkdirSync(dirname(join(filesDir, storedPath)), { recursive: true });
    writeFileSync(join(filesDir, storedPath), data);
  }
  live = openFileDatabase(join(directory, 'data', 'home.db'));
  applyMigrations(live, bundledMigrations, noCopy);
  for (const statement of ROWS) live.$client.exec(statement);
  applyMigrations(live, [...bundledMigrations, NEWER_MIGRATION], noCopy);
});

afterEach(() => {
  live.$client.close();
  rmSync(directory, { recursive: true, force: true });
});

const sha256Of = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

/** B2–B7 in short: the snapshot, its manifest with real digests, and the stored archive. */
async function writeBackup() {
  const snapshot = await createBackupSnapshot(live, {
    snapshotPath: copyPath,
    clock,
    files: nodeBackupFiles({ filesDir }),
    openCheckCopy: nodeCheckCopies().open,
    openScratchDatabase: openNodeScratchDatabase,
  });
  const database = new Uint8Array(readFileSync(copyPath));
  const files = snapshot.files.map(({ storedPath }) => ({
    name: `files/${storedPath}`,
    data: new Uint8Array(readFileSync(join(filesDir, storedPath))),
  }));
  const entryData = [{ name: 'database.sqlite', data: database }, ...files];
  const input = {
    schemaVersion: snapshot.schemaVersion,
    createdAt: snapshot.createdAt,
    app: APP,
    entries: entryData.map(({ name, data }) => ({
      path: name,
      size: data.length,
      sha256: sha256Of(data),
    })),
    missingFiles: snapshot.missingFiles,
  };
  expect(checkBackupManifestCaps(snapshot, APP, database.length)).toBeNull();
  const manifest = encodeBackupManifest(input);
  if (!manifest.ok) throw new Error('the test manifest is too large');
  const { bytes, plan } = buildStoredZip([
    { name: 'manifest.json', data: manifest.value },
    ...entryData,
  ]);
  return { snapshot, input, entryData, archive: bytes, plan };
}

describe('B8 read-back of a safe-mode backup newer than the app', () => {
  // #501: the newer app that restores it accepts only the file format versions 2 and 2.
  it('holds a database in WAL mode, whose header a restore accepts', async () => {
    const { snapshot, entryData } = await writeBackup();
    expect(snapshot.checks).toBe('reduced');

    const header = entryData[0]?.data.subarray(0, SQLITE_HEADER_BYTES) ?? new Uint8Array(0);

    expect([header[18], header[19]]).toEqual([2, 2]);
    expect(checkRestoreHeader(header)).toBeNull();
  });

  it('reads back the manifest, every entry and its digest at the snapshot schema version', async () => {
    const { snapshot, input, entryData, archive } = await writeBackup();
    expect(snapshot.checks).toBe('reduced');
    expect(snapshot.schemaVersion).toBe(NEWER_SCHEMA_VERSION);

    const source = memorySource(archive);
    const manifestBytes = await readBackupManifestBytes(source);
    if (!manifestBytes.ok) throw new Error('expected the manifest bytes');

    // What a restore by this app sees: no manifest to compare with.
    expect(readBackupManifest(manifestBytes.value, { fileSize: archive.length })).toStrictEqual({
      ok: false,
      error: {
        code: 'backup-newer',
        formatVersion: 1,
        schemaVersion: NEWER_SCHEMA_VERSION,
        appVersion: APP.version,
      },
    });

    const manifest = readBackupManifestAtSchemaVersion(manifestBytes.value, {
      fileSize: archive.length,
      schemaVersion: snapshot.schemaVersion,
    });
    expect(manifest).toStrictEqual({ ok: true, value: { formatVersion: 1, ...input } });
    if (!manifest.ok) throw new Error('expected the manifest');
    expect(manifest.value.missingFiles).toStrictEqual(['document/r.pdf']);

    const sink = recordingSink();
    const copied = await copyBackupEntries({
      source,
      manifestBytes: manifestBytes.value,
      entries: manifest.value.entries,
      sink,
    });
    expect(copied).toStrictEqual({ ok: true, value: null });
    expect(sink.entries.map((entry) => entry.path)).toStrictEqual(
      entryData.map(({ name }) => name),
    );
    for (const [index, entry] of sink.entries.entries()) {
      expect(entry.closed).toBe(true);
      expect(sha256Of(recordedData(entry))).toBe(manifest.value.entries[index]?.sha256);
    }
  });

  // `copyBackupEntries` catches the flipped byte by the entry's CRC-32 (reason `hash`), before
  // B8 would compare any SHA-256 digest.
  it('finds a flipped byte in an entry by its CRC-32 when reading back', async () => {
    const { snapshot, archive, plan } = await writeBackup();
    const source = memorySource(archive);
    const manifestBytes = await readBackupManifestBytes(source);
    if (!manifestBytes.ok) throw new Error('expected the manifest bytes');
    const manifest = readBackupManifestAtSchemaVersion(manifestBytes.value, {
      fileSize: archive.length,
      schemaVersion: snapshot.schemaVersion,
    });
    if (!manifest.ok) throw new Error('expected the manifest');

    const flipped = archive.slice();
    // The central directory starts right after the last entry's data.
    const lastDataByte = plan.centralDirectoryOffset - 1;
    flipped[lastDataByte] = (flipped[lastDataByte] ?? 0) ^ 0xff;

    const copied = await copyBackupEntries({
      source: memorySource(flipped),
      manifestBytes: manifestBytes.value,
      entries: manifest.value.entries,
      sink: recordingSink(),
    });
    expect(copied).toStrictEqual({
      ok: false,
      error: { code: 'backup-corrupted', reason: 'hash' },
    });
  });
});
