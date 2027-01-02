import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DOCUMENT_KINDS } from '../entities/document';
import { APP_SCHEMA_VERSION } from '../migrations/bundle-version';
import { runMigrations } from '../migrations/runner';
import { SYNCED_ENTITIES, type Clock } from '../sync';
import { MISSING_FILE, ORPHAN_FILE, SEEDED_TABLES } from '../testing/all-entities-seed';
import { memorySource } from '../testing/backup-archive';
import {
  fileDigests,
  readNodeStagedHeader,
  sha256Hex,
  stageBackupArchive,
  tableColumns,
  tableDigests,
  type TableColumns,
} from '../testing/backup-round-trip';
import { nodeCheckCopies, type CheckCopyDriver } from '../testing/check-copy';
import { openFileDatabase, type TestDatabase } from '../testing/file-database';
import {
  createGoldenBackup,
  FIRST_GOLDEN_SCHEMA_VERSION,
  GOLDEN_BACKUP_FOLDER,
  goldenBackupFileName,
} from '../testing/golden-backup';
import { openNodeScratchDatabase } from '../testing/scratch-database';
import { insertRawRow } from '../testing/upgrade-fixtures';
import { checkRestoreHeader } from './checks/header';
import { FILES_PREFIX } from './format';
import { readManifest } from './manifest';
import { checkStagedBackup } from './staged-backup';
import { readBackupManifestBytes } from './zip/backup-reader';

// Golden backups (ADR-0012 §12, #163): one synthetic backup of format v1 per schema version,
// written by the real writer (`createGoldenBackup`), checked in under `src/backup/golden/` and
// never changed. Every app version restores each of them through the A-Q-1 path – strict reader,
// staging, `checkStagedBackup` with R4 (d), R5 and R6 under `trusted_schema = OFF` – onto a fresh
// install, so a change to the format, the reader, the checks, a migration or SQLite that would
// make an older backup unrestorable fails here. Synthetic data only.

/** A checked-in golden backup: `goldenBackupFileName(schemaVersion)` in `GOLDEN_BACKUP_FOLDER`. */
interface GoldenBackup {
  readonly schemaVersion: number;
  /** The SHA-256 of the whole file, lowercase hex. */
  readonly sha256: string;
}

/**
 * The checked-in golden backups and the SHA-256 of each file. Append-only: an entry and its file
 * are never changed or removed. A migration adds the golden backup of its version; the first test
 * below fails until it does and says how.
 */
const GOLDEN_BACKUPS: readonly GoldenBackup[] = Object.freeze([
  {
    schemaVersion: 3,
    sha256: 'e4bf1051e6423d7cb32b3dfd185a3945bf3265f366c5e7dea4300628b126767f',
  },
  {
    schemaVersion: 4,
    sha256: 'df158e492e89e6cc3151084ed4dad931af8bebf2286018260c243c307bcaf617',
  },
  {
    schemaVersion: 5,
    sha256: '396f594df932e97845d356aa4549a7eb90c8897683eee295c7cf0e766e7d159c',
  },
  {
    schemaVersion: 6,
    sha256: '270879f4a58af3eb49dd4481b0a9ba30e3efbe13893737af3699cf9668f673fe',
  },
  {
    schemaVersion: 7,
    sha256: '57c2fd60d498d4bef5adf28a9e9d29f6963abdfd581d27b718f6cd9253086b8b',
  },
  {
    schemaVersion: 8,
    sha256: '541a21a0d8607ab9014e3db232d33a76907566633d82f57bed8686c0d2521f09',
  },
]);

const PACKAGE_ROOT = join(import.meta.dirname, '..', '..');

const NOW = Date.parse('2026-11-28T18:00:00.000Z');
const clock: Clock = { now: () => new Date(NOW) };

/** The fresh install the golden backup is restored onto. */
const TARGET_DEVICE_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000c3';

/** The schema version whose migration (0004) added `trash_group_id` (ADR-0026, point 1). */
const TRASH_GROUP_SCHEMA_VERSION = 4;

/** The schema version whose migration (0005) fixed the drawing JSON format (ADR-0041). */
const DRAWING_FORMAT_SCHEMA_VERSION = 5;

/** The schema version whose migration (0006) fixed the alignment JSON format (ADR-0043). */
const ALIGNMENT_FORMAT_SCHEMA_VERSION = 6;

/** The schema version whose migration (0007) added `document.kind` (ADR-0059). */
const DOCUMENT_KIND_SCHEMA_VERSION = 7;

/** The schema version whose migration (0008) allowed label photos and new categories (ADR-0062). */
const LABEL_STAGE_SCHEMA_VERSION = 8;

/** R1's estimate for the whole restore; only `insufficient-storage` would report it. */
const BYTES_NEEDED = 50_000_000;

/** Tables a restore changes on purpose, compared on their own: R7 and R5. */
const DEVICE_LOCAL = 'device_local';
const SCHEMA_MIGRATION = 'schema_migration';

/** Every whole number from `first` to `last`, both included. */
function versionsFrom(first: number, last: number): number[] {
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, index) => first + index);
}

let directory: string;
let target: TestDatabase;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'home-core-golden-'));
  mkdirSync(join(directory, 'target', 'data'), { recursive: true });
  mkdirSync(join(directory, 'target', 'restore-staging'));
  // The fresh install after "delete app → reinstall": the app's schema, its own device ID.
  target = openFileDatabase(join(directory, 'target', 'data', 'home.db'));
  runMigrations(target, { clock, copyBeforeMigrating: { kind: 'none' } });
  insertRawRow(target.$client, DEVICE_LOCAL, { key: 'device_id', value: TARGET_DEVICE_ID });
});

afterEach(() => {
  target.$client.close();
  rmSync(directory, { recursive: true, force: true });
});

/** Reads `path` read-only on a connection of its own, closed afterwards. */
function readDatabase<T>(path: string, read: (client: Database.Database) => T): T {
  const client = new Database(path, { readonly: true, fileMustExist: true });
  try {
    return read(client);
  } finally {
    client.close();
  }
}

/** Every table of `columns` but those a restore changes on purpose. */
function withoutRestoreTables(columns: TableColumns): TableColumns {
  const { [DEVICE_LOCAL]: _deviceLocal, [SCHEMA_MIGRATION]: _history, ...rest } = columns;
  return rest;
}

/** `schema_migration` of `client`, oldest version first. */
function migrationHistory(client: Database.Database): unknown[] {
  return client.prepare(`SELECT * FROM "${SCHEMA_MIGRATION}" ORDER BY version`).all();
}

/** What the backed-up database held, read from its staged copy before R4 opened it. */
interface BackedUp {
  readonly columns: TableColumns;
  readonly digests: Readonly<Record<string, string>>;
  readonly history: unknown[];
  readonly rowCounts: Readonly<Record<string, number>>;
  /** The manifest's `missing_files`. */
  readonly missingFiles: readonly string[];
}

function readBackedUp(path: string): Omit<BackedUp, 'missingFiles'> {
  return readDatabase(path, (client) => {
    const columns = withoutRestoreTables(tableColumns(client));
    return {
      columns,
      digests: tableDigests(client, columns),
      history: migrationHistory(client),
      rowCounts: Object.fromEntries(
        Object.keys(columns).map((table) => [
          table,
          client.prepare(`SELECT count(*) FROM "${table}"`).pluck().get() as number,
        ]),
      ),
    };
  });
}

/** A row of a synced table with a trash group marker, as `trashGroupMarkers` reads it. */
interface MarkedRow {
  readonly entity: string;
  readonly id: string;
  /** 1 if the row is in the trash, 0 if it is active. */
  readonly trashed: number;
  readonly marker: string;
}

/** Every row of a synced table in `client` whose `trash_group_id` is set, by table and ID. */
function trashGroupMarkers(client: Database.Database): MarkedRow[] {
  return SYNCED_ENTITIES.flatMap(
    (table) =>
      client
        .prepare(
          `SELECT ? AS entity, id, deleted_at IS NOT NULL AS trashed, trash_group_id AS marker
           FROM "${table}" WHERE trash_group_id IS NOT NULL ORDER BY id`,
        )
        .all(table) as MarkedRow[],
  );
}

/** What `expectRestoredAsBackedUp` found: the backed-up database and the restored markers. */
interface RestoredBackup {
  readonly backedUp: BackedUp;
  /** `trashGroupMarkers` of the restored database, after R5 migrated it. */
  readonly restoredMarkers: readonly MarkedRow[];
}

/**
 * Restores `archive` onto the fresh install as the app does (R1–R7) and checks that it comes out
 * as it was backed up: every table, trash and `change_log` included, identical by hash on the
 * columns the backup has; `schema_migration` keeps its rows and gains only the versions R5
 * applied; `device_local` is the device's own (R7); every file of the manifest is staged; the
 * live data is unchanged. Returns what the backed-up database held and the trash group markers of
 * the restored one.
 */
async function expectRestoredAsBackedUp(
  archive: Uint8Array,
  driver: CheckCopyDriver,
): Promise<RestoredBackup> {
  const stagingDir = join(directory, 'target', 'restore-staging');
  const liveBefore = tableDigests(target.$client);

  const staged = await stageBackupArchive(memorySource(archive), stagingDir);
  if (!staged.ok) throw new Error(`staging failed: ${JSON.stringify(staged.error)}`);
  const { manifest } = staged.value.verdict;
  const backedUpCopy = join(directory, 'backed-up.sqlite');
  copyFileSync(staged.value.stagedPath, backedUpCopy);
  const backedUp = { ...readBackedUp(backedUpCopy), missingFiles: manifest.missingFiles };
  const checked = await checkStagedBackup({
    stagedPath: staged.value.stagedPath,
    manifest,
    live: target,
    readStagedHeader: readNodeStagedHeader,
    openCheckCopy: nodeCheckCopies({ driver }).open,
    openScratchDatabase: openNodeScratchDatabase,
    clock,
    bytesNeeded: BYTES_NEEDED,
  });

  const appliedVersions = versionsFrom(manifest.schemaVersion + 1, APP_SCHEMA_VERSION);
  expect(staged.value.verdict.kind).toBe(
    appliedVersions.length === 0 ? 'current' : 'needs-migration',
  );
  expect(checked).toEqual({ appliedVersions, unreferencedPaths: [], deviceLocalRows: 1 });
  const restored = readDatabase(staged.value.stagedPath, (client) => ({
    digests: tableDigests(client, backedUp.columns),
    history: migrationHistory(client) as { version: number }[],
    deviceLocal: client.prepare(`SELECT key, value FROM "${DEVICE_LOCAL}"`).all(),
    markers: trashGroupMarkers(client),
  }));
  expect(restored.digests).toEqual(backedUp.digests);
  expect(restored.history.slice(0, backedUp.history.length)).toEqual(backedUp.history);
  expect(restored.history.slice(backedUp.history.length).map(({ version }) => version)).toEqual(
    appliedVersions,
  );
  expect(restored.deviceLocal).toEqual([{ key: 'device_id', value: TARGET_DEVICE_ID }]);
  const manifestFiles = manifest.entries
    .filter(({ path }) => path.startsWith(FILES_PREFIX))
    .map(({ path, sha256 }) => [path.slice(FILES_PREFIX.length), sha256]);
  expect(fileDigests(join(stagingDir, 'files'))).toEqual(Object.fromEntries(manifestFiles));
  expect(tableDigests(target.$client)).toEqual(liveBefore);
  return { backedUp, restoredMarkers: restored.markers };
}

const DRIVERS: readonly CheckCopyDriver[] = ['better-sqlite3', 'expo-like'];

describe('golden backups (ADR-0012 §12)', () => {
  it('has one for every schema version from the first on, the latest included', async () => {
    const checkedIn = GOLDEN_BACKUPS.map(({ schemaVersion }) => schemaVersion);
    const expected = versionsFrom(FIRST_GOLDEN_SCHEMA_VERSION, APP_SCHEMA_VERSION);
    if (!expected.every((version) => checkedIn.includes(version))) {
      // The candidate goes to a folder of its own outside the package, so nothing in the source
      // tree is ever written; a person checks it in.
      const workDir = join(directory, 'candidate');
      mkdirSync(workDir);
      const candidate = await createGoldenBackup(workDir);
      const candidateDir = mkdtempSync(join(tmpdir(), 'home-core-golden-candidate-'));
      const candidatePath = join(candidateDir, goldenBackupFileName(candidate.schemaVersion));
      writeFileSync(candidatePath, candidate.bytes, { flag: 'wx' });
      expect.fail(
        `No golden backup for schema version ${APP_SCHEMA_VERSION}. The real writer created one at ` +
          `${candidatePath}: move it to ${GOLDEN_BACKUP_FOLDER}/ and append ` +
          `{ schemaVersion: ${candidate.schemaVersion}, sha256: '${candidate.sha256}' } to ` +
          'GOLDEN_BACKUPS. Never change one that is checked in.',
      );
    }
    expect(checkedIn).toEqual(expected);
  });

  describe.each(GOLDEN_BACKUPS)('schema version $schemaVersion', ({ schemaVersion, sha256 }) => {
    const read = () =>
      readFileSync(join(PACKAGE_ROOT, GOLDEN_BACKUP_FOLDER, goldenBackupFileName(schemaVersion)));

    it('is unchanged since it was checked in', () => {
      expect(sha256Hex(read())).toBe(sha256);
    });

    // #501: a restore accepts only the file format versions 2 and 2, so every backup needs them.
    it('has the header of a database in WAL mode, which a restore accepts', async () => {
      const stagingDir = join(directory, 'target', 'restore-staging');
      const staged = await stageBackupArchive(memorySource(read()), stagingDir);
      if (!staged.ok) throw new Error(`staging failed: ${JSON.stringify(staged.error)}`);

      const header = await readNodeStagedHeader(staged.value.stagedPath);

      expect([header[18], header[19]]).toEqual([2, 2]);
      expect(checkRestoreHeader(header)).toBeNull();
    });

    it.each(DRIVERS)('restores onto a fresh install as it was backed up (%s)', async (driver) => {
      const { backedUp } = await expectRestoredAsBackedUp(read(), driver);

      const totalRows = Object.values(backedUp.rowCounts).reduce((sum, rows) => sum + rows, 0);
      expect(totalRows).toBeGreaterThan(0);
    });
  });
});

// Migration 0004 adds `trash_group_id` as NULL to every row of an older backup (R5): no restored row
// may come out in a trash group it was never put in.
describe.each(
  GOLDEN_BACKUPS.filter(({ schemaVersion }) => schemaVersion < TRASH_GROUP_SCHEMA_VERSION),
)(
  'the golden backup at schema version $schemaVersion, before the trash group markers',
  ({ schemaVersion }) => {
    it.each(DRIVERS)('restores with no trash group marker on any row (%s)', async (driver) => {
      const archive = readFileSync(
        join(PACKAGE_ROOT, GOLDEN_BACKUP_FOLDER, goldenBackupFileName(schemaVersion)),
      );

      const { restoredMarkers } = await expectRestoredAsBackedUp(archive, driver);

      expect(restoredMarkers).toEqual([]);
    });
  },
);

// ADR-0026, "Backup": R6 checks `trash_group_id` like any nullable TEXT, never its form or the
// consistency of a group, so a backup with odd markers stays restorable. The golden backup at
// version 4 holds such markers (`all-entities-seed.ts`); its restore above compares them by hash,
// and this pins that the restored database holds them.
describe('the trash group markers of the golden backup at version 4', () => {
  it.each(DRIVERS)('keeps markers of any form in the restored database (%s)', async (driver) => {
    const archive = readFileSync(
      join(PACKAGE_ROOT, GOLDEN_BACKUP_FOLDER, goldenBackupFileName(TRASH_GROUP_SCHEMA_VERSION)),
    );

    const { restoredMarkers } = await expectRestoredAsBackedUp(archive, driver);

    expect(restoredMarkers).toEqual([
      { entity: 'property', id: 'property-trashed', trashed: 1, marker: 'property-trashed' },
      { entity: 'photo', id: 'photo-trashed', trashed: 1, marker: 'photo-trashed' },
      { entity: 'document', id: 'document-missing', trashed: 0, marker: 'Kein Schlüssel / ../ ✓' },
      { entity: 'reminder', id: 'reminder-trashed', trashed: 1, marker: '' },
      { entity: 'contact', id: 'contact-general', trashed: 0, marker: 'property-trashed' },
      { entity: 'event', id: 'event-trashed', trashed: 1, marker: 'event-trashed' },
      {
        entity: 'event_document',
        id: 'event-document-trashed',
        trashed: 1,
        marker: 'event-trashed',
      },
    ]);
  });
});

// ADR-0041 §7: the golden backup at version 5 holds drawing rows of format version 1, one with
// extra keys. R6 accepts them, and the restore keeps the stored text exactly (ADR-0041 §4).
describe('the drawing rows of the golden backup at version 5', () => {
  it.each(DRIVERS)('restores them with their JSON text unchanged (%s)', async (driver) => {
    const archive = readFileSync(
      join(PACKAGE_ROOT, GOLDEN_BACKUP_FOLDER, goldenBackupFileName(DRAWING_FORMAT_SCHEMA_VERSION)),
    );

    const { backedUp } = await expectRestoredAsBackedUp(archive, driver);

    expect(backedUp.rowCounts).toMatchObject({ annotation: 3, measurement: 2, calibration: 1 });
    const restored = readDatabase(
      join(directory, 'target', 'restore-staging', 'home.db'),
      (client) => ({
        points: client.prepare('SELECT id, points FROM annotation ORDER BY id').all(),
        calibration: client.prepare('SELECT point_a, point_b FROM calibration').all(),
      }),
    );
    expect(restored.points).toContainEqual({
      id: 'annotation-line',
      points:
        '{"v":1,"points":[{"x":0.125,"y":0.5,"pressure":0.3},{"x":0.75,"y":0.5}],"tool":"pen"}',
    });
    expect(restored.calibration).toEqual([
      { point_a: '{"v":1,"x":0.1,"y":0.9}', point_b: '{"v":1,"x":0.9,"y":0.9}' },
    ]);
  });
});

// ADR-0043 §8: the golden backup at version 6 holds photo_alignment rows of format version 1, one in
// the trash with a rotation of -180 and extra keys. R6 accepts them, and the restore keeps the
// stored text and error_px exactly (ADR-0041 §4, ADR-0043 §6).
describe('the alignment rows of the golden backup at version 6', () => {
  it.each(DRIVERS)('restores them with their JSON text unchanged (%s)', async (driver) => {
    const archive = readFileSync(
      join(
        PACKAGE_ROOT,
        GOLDEN_BACKUP_FOLDER,
        goldenBackupFileName(ALIGNMENT_FORMAT_SCHEMA_VERSION),
      ),
    );

    const { backedUp } = await expectRestoredAsBackedUp(archive, driver);

    expect(backedUp.rowCounts).toMatchObject({ photo_alignment: 2 });
    const restored = readDatabase(
      join(directory, 'target', 'restore-staging', 'home.db'),
      (client) =>
        client
          .prepare(
            `SELECT id, transform, control_points, error_px, typeof(error_px) AS error_px_type,
               deleted_at IS NOT NULL AS trashed
             FROM photo_alignment ORDER BY id`,
          )
          .all(),
    );
    expect(restored).toEqual([
      {
        id: 'alignment-1',
        transform: '{"v":1,"tx":0.031,"ty":-0.0125,"scale":1.042,"rotation":-2.35}',
        control_points:
          '{"v":1,"pairs":[{"base":{"x":0.12,"y":0.4},"overlay":{"x":0.1,"y":0.42}},' +
          '{"base":{"x":0.88,"y":0.35},"overlay":{"x":0.9,"y":0.33}}]}',
        error_px: 0.37,
        error_px_type: 'real',
        trashed: 0,
      },
      {
        id: 'alignment-trashed',
        transform: '{"v":1,"tx":-0.5,"ty":0,"scale":0.5,"rotation":-180,"shear":0}',
        control_points:
          '{"v":1,"pairs":[{"base":{"x":0,"y":1},"overlay":{"x":1,"y":0},"label":"Ecke"},' +
          '{"base":{"x":0.5,"y":0.5,"z":1},"overlay":{"x":0.25,"y":0.75}}],"tool":"pinch"}',
        error_px: 12.5,
        error_px_type: 'real',
        trashed: 1,
      },
    ]);
  });
});

// #259: a backup from before the alignment format holds no alignment and no transferred marking. It
// restores as it was backed up, and the migrations up to today's schema add neither.
describe.each(
  GOLDEN_BACKUPS.filter(({ schemaVersion }) => schemaVersion < ALIGNMENT_FORMAT_SCHEMA_VERSION),
)('the golden backup at schema version $schemaVersion, before alignments', ({ schemaVersion }) => {
  it.each(DRIVERS)('restores with no alignment and no transferred marking (%s)', async (driver) => {
    const archive = readFileSync(
      join(PACKAGE_ROOT, GOLDEN_BACKUP_FOLDER, goldenBackupFileName(schemaVersion)),
    );

    const { backedUp } = await expectRestoredAsBackedUp(archive, driver);

    expect(backedUp.rowCounts).toMatchObject({ photo_alignment: 0 });
    const restored = readDatabase(
      join(directory, 'target', 'restore-staging', 'home.db'),
      (client) => ({
        alignments: client.prepare('SELECT id FROM photo_alignment').all(),
        transferred: client
          .prepare(
            'SELECT id FROM annotation WHERE is_transferred <> 0 OR source_annotation_id IS NOT NULL',
          )
          .all(),
      }),
    );
    expect(restored).toEqual({ alignments: [], transferred: [] });
  });
});

/** `document.kind` of every restored document with its storage type, by ID. */
function restoredDocumentKinds(): unknown[] {
  return readDatabase(join(directory, 'target', 'restore-staging', 'home.db'), (client) =>
    client
      .prepare(
        `SELECT id, kind, typeof(kind) AS kind_type, deleted_at IS NOT NULL AS trashed
         FROM document ORDER BY id`,
      )
      .all(),
  );
}

// ADR-0059 §7: the golden backup at version 7 holds a document of each kind, one through the
// column default and one in the trash. R6 accepts them, and the restore keeps each value.
describe('the documents of the golden backup at version 7', () => {
  it.each(DRIVERS)('restores a document of every kind (%s)', async (driver) => {
    const archive = readFileSync(
      join(PACKAGE_ROOT, GOLDEN_BACKUP_FOLDER, goldenBackupFileName(DOCUMENT_KIND_SCHEMA_VERSION)),
    );

    const { backedUp } = await expectRestoredAsBackedUp(archive, driver);

    expect(backedUp.rowCounts).toMatchObject({ document: 5, contact: 2, device: 1 });
    expect(backedUp.columns['document']).toContain('kind');
    const restored = restoredDocumentKinds();
    expect(restored).toEqual([
      { id: 'document-1', kind: 'invoice', kind_type: 'text', trashed: 0 },
      { id: 'document-contract', kind: 'contract', kind_type: 'text', trashed: 0 },
      { id: 'document-manual', kind: 'manual', kind_type: 'text', trashed: 1 },
      { id: 'document-missing', kind: 'other', kind_type: 'text', trashed: 0 },
      { id: 'document-quote', kind: 'quote', kind_type: 'text', trashed: 0 },
    ]);
    expect(restored.map((row) => (row as { kind: string }).kind).sort()).toEqual(
      [...DOCUMENT_KINDS].sort(),
    );
  });
});

// ADR-0059 §2, §7: a backup from before `document.kind` has no such column. R5 adds it, and every
// document in it, trashed ones included, reads `other` – never a kind guessed from its text.
describe.each(
  GOLDEN_BACKUPS.filter(({ schemaVersion }) => schemaVersion < DOCUMENT_KIND_SCHEMA_VERSION),
)(
  'the golden backup at schema version $schemaVersion, before the document kind',
  ({ schemaVersion }) => {
    it.each(DRIVERS)('restores with every document as other (%s)', async (driver) => {
      const archive = readFileSync(
        join(PACKAGE_ROOT, GOLDEN_BACKUP_FOLDER, goldenBackupFileName(schemaVersion)),
      );

      const { backedUp } = await expectRestoredAsBackedUp(archive, driver);

      expect(backedUp.columns['document']).not.toContain('kind');
      expect(backedUp.rowCounts).toMatchObject({ document: 2 });
      expect(restoredDocumentKinds()).toEqual([
        { id: 'document-1', kind: 'other', kind_type: 'text', trashed: 0 },
        { id: 'document-missing', kind: 'other', kind_type: 'text', trashed: 0 },
      ]);
    });
  },
);

/** The stage of every restored photo and the category and label link of every restored material. */
function restoredStagesAndCategories(): {
  readonly photos: readonly { readonly stage: string }[];
  readonly materials: readonly { readonly category: string }[];
} {
  return readDatabase(join(directory, 'target', 'restore-staging', 'home.db'), (client) => ({
    photos: client
      .prepare(
        `SELECT id, stage, wall_id, deleted_at IS NOT NULL AS trashed FROM photo
         WHERE id LIKE 'photo-label%' OR stage = 'label' ORDER BY id`,
      )
      .all() as { stage: string }[],
    materials: client
      .prepare(
        `SELECT id, category, label_photo_id, deleted_at IS NOT NULL AS trashed
         FROM material ORDER BY id`,
      )
      .all() as { category: string }[],
  }));
}

// ADR-0062 §2: the golden backup at version 8 holds label photos and a material of every new
// category, one of each in the trash. R6 accepts them, and the restore keeps each value.
describe('the label photos and materials of the golden backup at version 8', () => {
  const read = () =>
    readFileSync(
      join(PACKAGE_ROOT, GOLDEN_BACKUP_FOLDER, goldenBackupFileName(LABEL_STAGE_SCHEMA_VERSION)),
    );

  it.each(DRIVERS)('restores every new value (%s)', async (driver) => {
    await expectRestoredAsBackedUp(read(), driver);

    expect(restoredStagesAndCategories()).toEqual({
      photos: [
        { id: 'photo-label', stage: 'label', wall_id: null, trashed: 0 },
        { id: 'photo-label-trashed', stage: 'label', wall_id: null, trashed: 1 },
      ],
      materials: [
        { id: 'material-1', category: 'paint', label_photo_id: 'photo-label', trashed: 0 },
        { id: 'material-grout', category: 'grout_sealant', label_photo_id: null, trashed: 0 },
        { id: 'material-plaster', category: 'plaster', label_photo_id: null, trashed: 0 },
        {
          id: 'material-trashed',
          category: 'wood_finish',
          label_photo_id: 'photo-label-trashed',
          trashed: 1,
        },
      ],
    });
  });

  // The manifest alone decides, before any entry is read, so nothing on the device changes.
  it('is refused as newer by an app that knows the schema up to version 7', async () => {
    const source = memorySource(read());
    const bytes = await readBackupManifestBytes(source);
    if (!bytes.ok) throw new Error(`no manifest: ${JSON.stringify(bytes.error)}`);

    const verdict = readManifest(bytes.value, { fileSize: source.size, appSchemaVersion: 7 });

    expect(verdict).toMatchObject({
      ok: false,
      error: { code: 'backup-newer', schemaVersion: LABEL_STAGE_SCHEMA_VERSION },
    });
  });
});

// ADR-0062 §2: a backup from before holds no label photo. Its photo that a material names keeps its
// building stage, and its material its category.
describe.each(
  GOLDEN_BACKUPS.filter(({ schemaVersion }) => schemaVersion < LABEL_STAGE_SCHEMA_VERSION),
)('the golden backup at schema version $schemaVersion, before label photos', (golden) => {
  it.each(DRIVERS)('restores with every stage and category as it was (%s)', async (driver) => {
    const archive = readFileSync(
      join(PACKAGE_ROOT, GOLDEN_BACKUP_FOLDER, goldenBackupFileName(golden.schemaVersion)),
    );

    await expectRestoredAsBackedUp(archive, driver);

    expect(restoredStagesAndCategories()).toEqual({
      photos: [{ id: 'photo-label', stage: 'before_plaster', wall_id: null, trashed: 0 }],
      materials: [
        { id: 'material-1', category: 'paint', label_photo_id: 'photo-label', trashed: 0 },
      ],
    });
  });
});

describe('createGoldenBackup', () => {
  it.each(DRIVERS)(
    'writes a fully checked backup at the latest schema with every seeded entity, restorable as it was backed up (%s)',
    async (driver) => {
      const workDir = join(directory, 'source');
      mkdirSync(workDir);

      const candidate = await createGoldenBackup(workDir);

      expect(candidate.schemaVersion).toBe(APP_SCHEMA_VERSION);
      expect(candidate.checks).toBe('full');
      expect(candidate.sha256).toBe(sha256Hex(candidate.bytes));
      const { backedUp } = await expectRestoredAsBackedUp(candidate.bytes, driver);
      for (const table of SEEDED_TABLES) expect(backedUp.rowCounts[table]).toBeGreaterThan(0);
      const staged = fileDigests(join(directory, 'target', 'restore-staging', 'files'));
      expect(Object.keys(staged)).not.toContain(ORPHAN_FILE);
      expect(backedUp.missingFiles).toEqual([MISSING_FILE]);
    },
  );

  it('names the file of a golden backup by format and schema version', () => {
    expect(goldenBackupFileName(3)).toBe('format-v1-schema-v3.zip');
  });
});
