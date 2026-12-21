import { randomFillSync } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ControlPointPair } from '../entities/alignment-geometry';
import type { AnnotationInput } from '../entities/annotation';
import { runMigrations } from '../migrations/runner';
import { createAnnotationRepository } from '../repositories/annotation-repository';
import type { RepositoryContext } from '../repositories/context';
import { createFloorRepository } from '../repositories/floor-repository';
import { createMeasurementRepository } from '../repositories/measurement-repository';
import { createPhotoAlignmentRepository } from '../repositories/photo-alignment-repository';
import { createPhotoRepository } from '../repositories/photo-repository';
import { createPropertyRepository } from '../repositories/property-repository';
import { createRoomRepository } from '../repositories/room-repository';
import { createWallRepository } from '../repositories/wall-repository';
import { ensureDeviceId } from '../store/device-id';
import type { EntityId } from '../sync';
import { memorySource } from '../testing/backup-archive';
import {
  fileDigests,
  readNodeStagedHeader,
  stageBackupArchive,
  tableDigests,
  writeBackupArchive,
} from '../testing/backup-round-trip';
import { nodeCheckCopies, type CheckCopyDriver } from '../testing/check-copy';
import { openFileDatabase, type TestDatabase } from '../testing/file-database';
import { nodeBackupFiles } from '../testing/node-backup-files';
import { steppingClock, trashRow, valueOf } from '../testing/repository-test-kit';
import { openNodeScratchDatabase } from '../testing/scratch-database';
import { createUuidV7Generator } from '../uuid';
import { createBackupSnapshot } from './snapshot';
import { checkStagedBackup } from './staged-backup';

// The round trip of alignments and transferred markings (#259, ADR-0043): unlike the round trips
// over raw seed rows, every row here is written by the repositories, as the app writes it. One wall
// with two photos, a fine-tuned alignment and markings transferred with it are backed up, the data
// folder is lost, and a fresh install restores the ZIP. Synthetic data only.

const id = (suffix: string): EntityId => `019a8f3c-5e2b-7d41-9c3a-${suffix.padStart(12, '0')}`;
const PROPERTY_ID = id('1');
const FLOOR_ID = id('11');
const ROOM_ID = id('31');
const WALL_ID = id('51');
/** The finished wall. */
const BASE_ID = id('a1');
/** The shell ("Rohbau"), laid over the base photo. */
const OVERLAY_ID = id('a2');
const REPLACED_ALIGNMENT_ID = id('e01');
const ALIGNMENT_ID = id('e02');
const LINE_ID = id('b01');
const POLYLINE_ID = id('b02');
const POINT_ID = id('b03');
const MEASUREMENT_ID = id('c01');

const FIRST_PAIRS: readonly [ControlPointPair, ControlPointPair] = [
  { base: { x: 0.2, y: 0.5 }, overlay: { x: 0.2, y: 0.5 } },
  { base: { x: 0.8, y: 0.5 }, overlay: { x: 0.8, y: 0.5 } },
];
/** Both photos turned and scaled a little against each other, so no value of the transform is 0. */
const PAIRS: readonly [ControlPointPair, ControlPointPair] = [
  { base: { x: 0.1, y: 0.5 }, overlay: { x: 0.2, y: 0.4 } },
  { base: { x: 0.9, y: 0.5 }, overlay: { x: 0.8, y: 0.45 } },
];

/** R1's estimate for the whole restore; only `insufficient-storage` would report it. */
const BYTES_NEEDED = 50_000_000;

const clock = steppingClock();
const newId = createUuidV7Generator({ clock, randomValues: (bytes) => randomFillSync(bytes) });

let documentDir: string;
let dataDir: string;
let filesDir: string;
let databasePath: string;

beforeEach(() => {
  documentDir = mkdtempSync(join(tmpdir(), 'home-core-alignment-round-trip-'));
  dataDir = join(documentDir, 'data');
  filesDir = join(dataDir, 'files');
  databasePath = join(dataDir, 'home.db');
  mkdirSync(join(documentDir, 'backup-work'));
  mkdirSync(dataDir);
});

afterEach(() => {
  rmSync(documentDir, { recursive: true, force: true });
});

/** The app's start on `data/home.db`, then `use`; the connection is closed afterwards. */
async function onDevice<T>(
  use: (live: TestDatabase, context: RepositoryContext) => T | Promise<T>,
): Promise<T> {
  const live = openFileDatabase(databasePath);
  try {
    const { database } = runMigrations(live, { clock, copyBeforeMigrating: { kind: 'none' } });
    if (database === null) throw new Error('the bundled migrations did not run to the end');
    return await use(live, { db: database, clock, deviceId: ensureDeviceId(database, newId) });
  } finally {
    live.$client.close();
  }
}

/** One wall with the finished and the shell photo, different in size, each with its file. */
function fillWallWithTwoPhotos(context: RepositoryContext): void {
  valueOf(createPropertyRepository(context).create(PROPERTY_ID, { name: 'Haus am See' }));
  valueOf(createFloorRepository(context).create(FLOOR_ID, { propertyId: PROPERTY_ID, name: 'EG' }));
  valueOf(createRoomRepository(context).create(ROOM_ID, { floorId: FLOOR_ID, name: 'Bad' }));
  valueOf(createWallRepository(context).create(WALL_ID, { roomId: ROOM_ID, name: 'Nordwand' }));
  mkdirSync(join(filesDir, 'photo'), { recursive: true });
  const addPhoto = (
    photoId: EntityId,
    stage: 'shell' | 'finished',
    size: { readonly widthPx: number; readonly heightPx: number },
  ): void => {
    const filePath = `photo/${photoId}.jpg`;
    writeFileSync(join(filesDir, filePath), `synthetic ${stage} photo`);
    valueOf(
      createPhotoRepository(context).create(photoId, {
        propertyId: PROPERTY_ID,
        roomId: ROOM_ID,
        wallId: WALL_ID,
        filePath,
        ...size,
        stage,
        takenAt: 1_790_000_000_000,
      }),
    );
  };
  addPhoto(BASE_ID, 'finished', { widthPx: 4032, heightPx: 3024 });
  addPhoto(OVERLAY_ID, 'shell', { widthPx: 3000, heightPx: 2000 });
}

/**
 * An alignment set twice (the first one is then in the trash) and fine-tuned by hand, a marking of
 * each kind on the shell photo, one measured, and their transfer to the finished photo. The copy
 * of the point was moved to the trash and transferred again, so a trashed copy is stored too.
 */
function alignAndTransfer(context: RepositoryContext): void {
  const alignments = createPhotoAlignmentRepository(context);
  const pair = { basePhotoId: BASE_ID, overlayPhotoId: OVERLAY_ID };
  valueOf(alignments.set(REPLACED_ALIGNMENT_ID, { ...pair, controlPoints: FIRST_PAIRS }));
  const { transform } = valueOf(alignments.set(ALIGNMENT_ID, { ...pair, controlPoints: PAIRS }));
  valueOf(
    alignments.update(ALIGNMENT_ID, {
      transform: { ...transform, rotation: transform.rotation + 0.25 },
    }),
  );

  const annotations = createAnnotationRepository(context);
  const draw = (annotationId: EntityId, drawing: Pick<AnnotationInput, 'kind' | 'points'>) => {
    valueOf(
      annotations.create(annotationId, {
        photoId: OVERLAY_ID,
        utilityType: 'power',
        label: 'Steckdose Bad',
        note: null,
        ...drawing,
      }),
    );
  };
  draw(LINE_ID, {
    kind: 'line',
    points: [
      { x: 0.3, y: 0.35 },
      { x: 0.7, y: 0.35 },
    ],
  });
  draw(POLYLINE_ID, {
    kind: 'polyline',
    points: [
      { x: 0.4, y: 0.3 },
      { x: 0.4, y: 0.6 },
      { x: 0.6, y: 0.6 },
    ],
  });
  draw(POINT_ID, { kind: 'point', points: [{ x: 0.5, y: 0.5 }] });
  valueOf(
    createMeasurementRepository(context).create(MEASUREMENT_ID, {
      annotationId: LINE_ID,
      reference: 'floor',
      distanceCm: 30.5,
    }),
  );

  const first = valueOf(alignments.transferAnnotations(ALIGNMENT_ID, newId));
  expect(first.transferred).toHaveLength(3);
  const pointCopy = first.transferred.find(
    ({ annotation }) => annotation.sourceAnnotationId === POINT_ID,
  );
  if (pointCopy === undefined) throw new Error('the point was not transferred');
  trashRow(context, 'annotation', pointCopy.annotation.id);
  expect(valueOf(alignments.transferAnnotations(ALIGNMENT_ID, newId))).toMatchObject({
    transferred: [{ annotation: { sourceAnnotationId: POINT_ID } }],
    alreadyTransferred: 2,
  });
}

/** A stored marking, as far as this test names its columns. */
interface StoredAnnotation {
  readonly photo_id: string;
  readonly source_annotation_id: string | null;
  readonly is_transferred: number;
  readonly deleted_at: number | null;
}

/** What the database stores (trash included), and what the repositories read from it. */
function contents(client: Database.Database, context: RepositoryContext) {
  // R7: `device_local` is the device's own, never the backup's (ADR-0012).
  const { device_local: _deviceLocal, ...tables } = tableDigests(client);
  const annotations = createAnnotationRepository(context);
  return {
    tables,
    alignments: client.prepare('SELECT * FROM photo_alignment ORDER BY id').all(),
    annotations: client.prepare('SELECT * FROM annotation ORDER BY id').all() as StoredAnnotation[],
    measurements: client.prepare('SELECT * FROM measurement ORDER BY id').all(),
    readAlignment: createPhotoAlignmentRepository(context).getByPair(BASE_ID, OVERLAY_ID),
    readOnBase: annotations.listByPhoto(BASE_ID),
    readOnOverlay: annotations.listByPhoto(OVERLAY_ID),
  };
}

/** B2–B7 on the running device: the bytes of the backup ZIP. */
async function backUp(live: TestDatabase, driver: CheckCopyDriver): Promise<Uint8Array> {
  const snapshot = await createBackupSnapshot(live, {
    snapshotPath: join(documentDir, 'backup-work', 'database.sqlite'),
    clock,
    files: nodeBackupFiles({ filesDir }),
    openCheckCopy: nodeCheckCopies({ driver }).open,
    openScratchDatabase: openNodeScratchDatabase,
  });
  return writeBackupArchive(snapshot, { filesDir }).bytes;
}

/** R1–R7 on the fresh install in `data/`, then the swap of R11. */
async function restore(zipPath: string, driver: CheckCopyDriver): Promise<void> {
  const stagingDir = join(documentDir, 'restore-staging');
  mkdirSync(stagingDir);
  await onDevice(async (live) => {
    const staged = valueOf(
      await stageBackupArchive(memorySource(new Uint8Array(readFileSync(zipPath))), stagingDir),
    );
    await checkStagedBackup({
      stagedPath: staged.stagedPath,
      manifest: staged.verdict.manifest,
      live,
      readStagedHeader: readNodeStagedHeader,
      openCheckCopy: nodeCheckCopies({ driver }).open,
      openScratchDatabase: openNodeScratchDatabase,
      clock,
      bytesNeeded: BYTES_NEEDED,
    });
  });
  rmSync(dataDir, { recursive: true });
  renameSync(stagingDir, dataDir);
}

describe.each<CheckCopyDriver>(['better-sqlite3', 'expo-like'])(
  'backup → empty data folder → restore of alignments (#259, %s)',
  (driver) => {
    it('restores the alignments and the transferred markings identically', async () => {
      const zipPath = join(documentDir, 'heimro-backup.zip');
      const before = await onDevice(async (live, context) => {
        fillWallWithTwoPhotos(context);
        alignAndTransfer(context);
        writeFileSync(zipPath, await backUp(live, driver));
        return contents(live.$client, context);
      });
      const filesBefore = fileDigests(filesDir);
      // What is compared below really holds alignments and transferred markings.
      expect(before.alignments).toMatchObject([
        { id: REPLACED_ALIGNMENT_ID, deleted_at: expect.any(Number) },
        { id: ALIGNMENT_ID, deleted_at: null },
      ]);
      expect(before.readAlignment?.id).toBe(ALIGNMENT_ID);
      expect(before.readAlignment?.errorPx).toBeGreaterThan(0);
      const copies = before.annotations.filter((row) => row.photo_id === BASE_ID);
      expect(
        copies.map((row) => [
          row.source_annotation_id,
          row.is_transferred,
          row.deleted_at !== null,
        ]),
      ).toEqual(
        expect.arrayContaining([
          [LINE_ID, 1, false],
          [POLYLINE_ID, 1, false],
          [POINT_ID, 1, true],
          [POINT_ID, 1, false],
        ]),
      );
      expect(copies).toHaveLength(4);
      expect(before.measurements).toHaveLength(2);

      rmSync(dataDir, { recursive: true });
      mkdirSync(dataDir);
      expect(readdirSync(dataDir)).toEqual([]);
      await restore(zipPath, driver);

      await onDevice((live, context) => {
        const after = contents(live.$client, context);
        // Row by row first, for a readable failure; then every table by hash, types included.
        expect(after.alignments).toEqual(before.alignments);
        expect(after.annotations).toEqual(before.annotations);
        expect(after.measurements).toEqual(before.measurements);
        expect(after).toEqual(before);
        expect(fileDigests(filesDir)).toEqual(filesBefore);

        // The restored links still work: every marking counts as transferred, none is doubled.
        const again = createPhotoAlignmentRepository(context).transferAnnotations(
          ALIGNMENT_ID,
          newId,
        );
        expect(valueOf(again)).toEqual({
          transferred: [],
          alreadyTransferred: 3,
          skippedOutside: 0,
          skippedInvalid: 0,
        });
      });
    });
  },
);
