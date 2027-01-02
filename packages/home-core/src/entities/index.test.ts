import { describe, expect, it } from 'vitest';
import * as publicApi from '../index';
import {
  createFloor,
  createProperty,
  createRoom,
  createWall,
  type Clock,
  type Result,
  type SyncDeps,
} from '../index';

const NOW = Date.parse('2026-01-01T10:00:00.000Z');
const clock: Clock = { now: () => new Date(NOW) };

function sequentialIds(): SyncDeps['newId'] {
  let next = 0;
  return () => {
    next += 1;
    return `id-${next}`;
  };
}

/** The value of a successful result; fails the test with the issues otherwise. */
function valueOf<T, E>(result: Result<T, E>): T {
  if (!result.ok) throw new Error(`expected success, got ${JSON.stringify(result.error)}`);
  return result.value;
}

const freshSyncFields = (id: string) => ({ id, createdAt: NOW, updatedAt: NOW, deletedAt: null });

describe('public API (src/index.ts)', () => {
  it('creates a property with a floor, a room on it and a wall in the room', () => {
    const deps: SyncDeps = { clock, newId: sequentialIds() };

    const property = valueOf(createProperty({ name: 'Haus am See' }, deps));
    const floor = valueOf(
      createFloor({ propertyId: property.id, name: 'Keller', sortOrder: 0 }, deps),
    );
    const room = valueOf(
      createRoom({ floorId: floor.id, name: 'Waschkeller', sortOrder: 0 }, deps),
    );
    const wall = valueOf(createWall({ roomId: room.id, name: 'Nordwand', widthCm: 300 }, deps));

    expect(property).toStrictEqual({
      name: 'Haus am See',
      address: null,
      coverPhotoId: null,
      ...freshSyncFields('id-1'),
    });
    expect(floor).toStrictEqual({
      propertyId: 'id-1',
      name: 'Keller',
      sortOrder: 0,
      ...freshSyncFields('id-2'),
    });
    expect(room).toStrictEqual({
      floorId: 'id-2',
      name: 'Waschkeller',
      notes: null,
      sortOrder: 0,
      ...freshSyncFields('id-3'),
    });
    expect(wall).toStrictEqual({
      roomId: 'id-3',
      name: 'Nordwand',
      widthCm: 300,
      heightCm: null,
      ...freshSyncFields('id-4'),
    });
  });

  // Every runtime export is public API (packages/home-core/CLAUDE.md). Listing them makes each
  // addition or removal a visible change in review; the field rule helpers stay internal.
  it('exports exactly the intended runtime values', () => {
    expect(Object.keys(publicApi).sort()).toEqual([
      'ALIGNMENT_SCALE_MAX',
      'ALIGNMENT_SCALE_MIN',
      'ALIGNMENT_TRANSLATION_LIMIT',
      'BUILDING_STAGES',
      'BackupError',
      'CHANGE_OPERATIONS',
      'CONTACT_TRADES',
      'DOCUMENT_KINDS',
      'DatabaseError',
      'END_RECORDS_MAX_LENGTH',
      'HINT_KEYS',
      'MEASUREMENT_DISTANCE_MAX_CM',
      'MEASUREMENT_REFERENCES',
      'SQLITE_HEADER_BYTES',
      'STORAGE_RESERVE_BYTES',
      'SYNCED_ENTITIES',
      'TRASH_RETENTION_MS',
      'ZIP_READ_CHUNK_BYTES',
      'adjustedAlignmentWarnings',
      'alignmentErrorPx',
      'alignmentWarnings',
      'applyAlignmentTransform',
      'checkBackupManifestCaps',
      'checkContactPatch',
      'checkDevicePatch',
      'checkDocumentPatch',
      'checkFloorPatch',
      'checkPhotoPatch',
      'checkPropertyPatch',
      'checkRestoreHeader',
      'checkRoomPatch',
      'checkStagedBackup',
      'checkWallPatch',
      'checkpointWal',
      'computeAlignmentTransform',
      'copyBackupEntries',
      'crc32',
      'createAnnotationRepository',
      'createBackupSnapshot',
      'createCalibrationRepository',
      'createContactRepository',
      'createDeviceRepository',
      'createDocumentRepository',
      'createEntity',
      'createFloor',
      'createFloorRepository',
      'createHintRepository',
      'createInMemoryPurgeSkipCounter',
      'createMeasurementRepository',
      'createPhotoAlignmentRepository',
      'createPhotoRepository',
      'createProperty',
      'createPropertyRepository',
      'createRoom',
      'createRoomRepository',
      'createTrashRepository',
      'createUuidV7Generator',
      'createWall',
      'createWallRepository',
      'emptyTrash',
      'encodeBackupManifest',
      'ensureDeviceId',
      'estimateLengthCm',
      'hasIntactEndRecord',
      'invertAlignmentTransform',
      'isAtLatestSchema',
      'isDeleted',
      'isStoredFilePath',
      'isUnusedStagingHeader',
      'measureBackupManifest',
      'planBackupZip',
      'planStoredZip',
      'purgeTrashGroup',
      'readBackupManifest',
      'readBackupManifestAtSchemaVersion',
      'readBackupManifestBytes',
      'readDeviceId',
      'readNewestStoredTime',
      'readReferencedStoredFiles',
      'readStoredRestoreNumber',
      'recordLastBackupAt',
      'restoreNumberOf',
      'runAutomaticPurge',
      'runMigrations',
      'selectPurgedFilesToDelete',
      'setUpConnection',
      'softDelete',
      'storedRestoreNumberOf',
      'storedZipCentralHeader',
      'storedZipEndRecords',
      'storedZipLocalHeader',
      'systemClock',
      'touch',
      'vendorOfContact',
      'writeRestoreNumber',
    ]);
  });

  // The app compares what is stored with the cleaned input after an uncertain save, by the same
  // rules `PropertyRepository.update` stores with (heimro, "Zuhause bearbeiten").
  it('cleans a property patch as the repository stores it', () => {
    expect(publicApi.checkPropertyPatch({ name: ' Haus am See\n', address: ' \n ' })).toStrictEqual(
      { ok: true, value: { name: 'Haus am See', address: null } },
    );
  });

  // The same for a Room's name (heimro, "Raum umbenennen").
  it('cleans a room patch as the repository stores it', () => {
    expect(publicApi.checkRoomPatch({ name: ' Bad\n' })).toStrictEqual({
      ok: true,
      value: { name: 'Bad', notes: undefined },
    });
    expect(publicApi.checkRoomPatch({ name: ' ' }).ok).toBe(false);
  });

  // The same for the name of a Floor and of a Wall just created (heimro, #760).
  it('cleans a floor patch and a wall patch as the repositories store them', () => {
    expect(publicApi.checkFloorPatch({ name: ' EG\n' })).toStrictEqual({
      ok: true,
      value: { name: 'EG' },
    });
    expect(publicApi.checkFloorPatch({ name: ' ' }).ok).toBe(false);
    expect(publicApi.checkWallPatch({ name: ' Ostwand\n' })).toStrictEqual({
      ok: true,
      value: { name: 'Ostwand', widthCm: undefined, heightCm: undefined },
    });
    expect(publicApi.checkWallPatch({ name: ' ' }).ok).toBe(false);
  });

  // The same for a Photo's note and stage (heimro, "Foto bearbeiten" in the wall detail, #190): a
  // blank note is stored as null. The stages are the form's choices, in the order of building.
  it('cleans a photo patch as the repository stores it, and lists the stages', () => {
    expect(publicApi.checkPhotoPatch({ stage: 'finished', note: ' \n ' })).toStrictEqual({
      ok: true,
      value: { stage: 'finished', takenAt: undefined, note: null },
    });
    expect(publicApi.checkPhotoPatch({ note: 'a'.repeat(5_001) }).ok).toBe(false);
    expect(publicApi.BUILDING_STAGES).toEqual(['shell', 'before_plaster', 'finished']);
    expect(Object.isFrozen(publicApi.BUILDING_STAGES)).toBe(true);
  });

  // The same for a Contact (heimro, "Kontakt anlegen" and "Kontakt bearbeiten", #472), which also
  // checks the texts of a form whose trade is not chosen yet.
  it('cleans a contact patch as the repository stores it, also without a trade', () => {
    expect(publicApi.checkContactPatch({ name: ' Muster\n', phone: ' ' })).toStrictEqual({
      ok: true,
      value: {
        name: 'Muster',
        company: undefined,
        trade: undefined,
        phone: null,
        email: undefined,
        website: undefined,
        note: undefined,
      },
    });
    expect(publicApi.checkContactPatch({ name: ' ' }).ok).toBe(false);
  });

  // The same for a Device (heimro, "Gerät anlegen" and "Gerät bearbeiten", #474), whose form also
  // checks the other fields while the typed day is unreadable.
  it('cleans a device patch as the repository stores it', () => {
    expect(publicApi.checkDevicePatch({ name: ' Therme\n', model: ' ' })).toMatchObject({
      ok: true,
      value: { name: 'Therme', model: null, installedAt: undefined },
    });
    expect(publicApi.checkDevicePatch({ installedAt: '2027-02-30' }).ok).toBe(false);
  });

  // The same for a Document (heimro, "Dokument bearbeiten", #475), whose form also checks a typed
  // day or amount before saving.
  it('cleans a document patch as the repository stores it', () => {
    expect(publicApi.checkDocumentPatch({ title: ' Rechnung\n', vendor: ' ' })).toMatchObject({
      ok: true,
      value: { title: 'Rechnung', vendor: null, date: undefined },
    });
    expect(
      publicApi.checkDocumentPatch({ date: '2027-02-03', warrantyUntil: '2027-02-02' }).ok,
    ).toBe(false);
  });

  // The form shows, before saving, the text that linking the contact will store.
  it('names the vendor a linked contact brings: its company, or its name without one', () => {
    expect(publicApi.vendorOfContact({ name: 'Erika', company: 'Muster GmbH' })).toBe(
      'Muster GmbH',
    );
    expect(publicApi.vendorOfContact({ name: 'Erika', company: null })).toBe('Erika');
  });

  // The references and the largest distance the photo editor offers and checks (heimro, #224).
  it('lists the references of a distance and its largest value', () => {
    expect(publicApi.MEASUREMENT_REFERENCES).toEqual(['floor', 'ceiling', 'left', 'right']);
    expect(Object.isFrozen(publicApi.MEASUREMENT_REFERENCES)).toBe(true);
    expect(publicApi.MEASUREMENT_DISTANCE_MAX_CM).toBe(10_000);
  });

  // The app reads at most 1 MiB at a time (Android reserves the requested size) and passes the
  // last 98 bytes of a ZIP to `hasIntactEndRecord`: ZIP64 end record, locator and end record.
  it('reads ZIPs in chunks of 1 MiB and checks their last 98 bytes', () => {
    expect(publicApi.ZIP_READ_CHUNK_BYTES).toBe(1024 * 1024);
    expect(publicApi.END_RECORDS_MAX_LENGTH).toBe(56 + 20 + 22);
  });

  // The app's `OpenCheckCopy` reads this many bytes of a copy before it opens it (ADR-0012 R4 (b)).
  it('reads the 100-byte SQLite header of a check copy', () => {
    expect(publicApi.SQLITE_HEADER_BYTES).toBe(100);
  });

  // ADR-0012 §7 and the spec's "Device storage almost full (< 200 MB)": decimal megabytes.
  it('keeps 200 MB of storage free in a backup', () => {
    expect(publicApi.STORAGE_RESERVE_BYTES).toBe(200 * 1000 * 1000);
  });
});
