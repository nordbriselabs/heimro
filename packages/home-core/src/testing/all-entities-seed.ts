/**
 * Test-only: the synthetic data of A-Q-1 (#160) on the source device – a Property with every
 * entity that can be stored today, trash, `change_log`, events and their links included, plus its
 * stored files. The A-Q-1 round trip (`src/backup/round-trip.test.ts`) and the golden backups
 * (#163, `src/testing/golden-backup.ts`) seed the same data. Synthetic data only. Runs on Node
 * only; import it from `*.test.ts`, never from source or `src/index.ts`.
 *
 * Not stored today, so not part of the seed: `setting`. Its JSON column has no Zod schema until
 * M4 or M5, so R6 rejects every row (`packages/home-core/CLAUDE.md`). The PR that registers a
 * schema adds its rows here. A golden backup that is checked in keeps the data it was created
 * with; a change here reaches only the golden backups created after it.
 *
 * The drawing rows (schema version 5 on, ADR-0041) hold JSON of format version 1: every kind, the
 * edges 0 and 1, a value with more digits than a writer stores and one with extra keys, which R6
 * accepts and the restore keeps as stored text (ADR-0041 §4). The alignment rows (schema version 6
 * on, ADR-0043) do the same for `photo_alignment`.
 *
 * The trash group markers (`trash_group_id`, ADR-0026, point 1; schema version 4 on) are set by
 * hand: groups of one and a cascade as the write path leaves them, and markers only foreign or
 * damaged data holds – NULL on a trashed row, a stale one on an active row, the empty text and text
 * that is no ID. R6 checks the marker like any nullable TEXT, so every one of them must restore.
 *
 * The documents (schema version 7 on, ADR-0059) hold every value of `DOCUMENT_KINDS`, one of them
 * through the column default and one in the trash.
 *
 * The photos and materials hold every value added in schema version 8 (ADR-0062): the stage
 * `label`, active and in the trash, and the three new categories.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type Database from 'better-sqlite3';
import { insertRawRow, type RawRow } from './upgrade-fixtures';

/** When the seeded rows were created. */
export const CREATED_AT = Date.parse('2026-11-01T09:00:00.000Z');
/** When the seeded rows in the trash were deleted, one minute later. */
export const DELETED_AT = CREATED_AT + 60_000;

/** The source device's `device_id` in `device_local`: the device that wrote the backup. */
export const SOURCE_DEVICE_ID = '019a8f3c-5e2b-7d41-9c3a-0000000000a1';

/**
 * The stored files on the source device: an active and a trashed photo, a label photo, a
 * document, and an orphan no row references. `document/missing.pdf` is referenced but missing.
 */
export const SOURCE_FILES: Readonly<Record<string, Uint8Array>> = {
  'photo/wall.jpg': syntheticBytes(3_000, 1),
  'photo/trashed.jpg': syntheticBytes(2_000, 2),
  'photo/label.jpg': syntheticBytes(1_500, 3),
  'document/invoice.pdf': syntheticBytes(4_000, 4),
  'photo/orphan.jpg': syntheticBytes(500, 5),
  'photo/shell.jpg': syntheticBytes(2_500, 6),
  'document/quote.jpg': syntheticBytes(1_200, 7),
  'document/contract.pdf': syntheticBytes(1_800, 8),
  'document/manual.pdf': syntheticBytes(2_200, 9),
  'photo/label-trashed.jpg': syntheticBytes(1_600, 10),
};
/** The stored file of `SOURCE_FILES` that no row references, so no backup holds it. */
export const ORPHAN_FILE = 'photo/orphan.jpg';
/** The stored path a row references whose file is missing, so the manifest lists it (B4). */
export const MISSING_FILE = 'document/missing.pdf';

/** Every table the seed fills; the round trip checks each holds rows, so none is left out. */
export const SEEDED_TABLES = [
  'property',
  'floor',
  'room',
  'wall',
  'photo',
  'material',
  'contact',
  'device',
  'document',
  'reminder',
  'event',
  'event_photo',
  'event_material',
  'event_document',
  'annotation',
  'measurement',
  'calibration',
  'photo_alignment',
  'change_log',
] as const;

/** Writes every file of `SOURCE_FILES` below `filesDir`, the source device's `data/files/`. */
export function writeSourceFiles(filesDir: string): void {
  for (const [storedPath, data] of Object.entries(SOURCE_FILES)) {
    mkdirSync(dirname(join(filesDir, storedPath)), { recursive: true });
    writeFileSync(join(filesDir, storedPath), data);
  }
}

/** `size` bytes of a repeating synthetic pattern, different for each `seed`. */
function syntheticBytes(size: number, seed: number): Uint8Array {
  return Uint8Array.from({ length: size }, (_, index) => (index * seed + seed) % 256);
}

/** The sync fields of an active row, or of one in the trash. */
function syncFields(id: string, trashed = false): RawRow {
  return {
    id,
    created_at: CREATED_AT,
    updated_at: trashed ? DELETED_AT : CREATED_AT,
    deleted_at: trashed ? DELETED_AT : null,
  };
}

/**
 * A Property with every entity that can be stored today: hierarchy, photos (one as cover, one in
 * the trash), material, contacts, a device, documents (one whose file is missing), reminders,
 * events with a link of each kind (active and trashed), a trashed second Property, and a
 * `change_log` entry of each operation.
 */
export function fillPropertyWithAllEntities(client: Database.Database): void {
  insertRawRow(client, 'device_local', { key: 'device_id', value: SOURCE_DEVICE_ID });
  fillHierarchy(client);
  fillPhotos(client);
  fillRecords(client);
  fillEvents(client);
  fillDrawings(client);
  fillAlignments(client);
  fillChangeLog(client);
}

/**
 * Alignments of the wall photo (ADR-0043): the shell photo laid over it with the values of the
 * ADR's examples, and one with the trashed photo in that photo's trash group, as the cascade
 * leaves it – with a rotation of `-180` (read as `180`) and extra keys at every level, which R6
 * accepts and the restore keeps as stored text.
 */
function fillAlignments(client: Database.Database): void {
  insertRawRow(client, 'photo_alignment', {
    ...syncFields('alignment-1'),
    base_photo_id: 'photo-wall',
    overlay_photo_id: 'photo-shell',
    transform: '{"v":1,"tx":0.031,"ty":-0.0125,"scale":1.042,"rotation":-2.35}',
    control_points:
      '{"v":1,"pairs":[{"base":{"x":0.12,"y":0.4},"overlay":{"x":0.1,"y":0.42}},' +
      '{"base":{"x":0.88,"y":0.35},"overlay":{"x":0.9,"y":0.33}}]}',
    error_px: 0.37,
  });
  insertRawRow(client, 'photo_alignment', {
    ...syncFields('alignment-trashed', true),
    base_photo_id: 'photo-wall',
    overlay_photo_id: 'photo-trashed',
    transform: '{"v":1,"tx":-0.5,"ty":0,"scale":0.5,"rotation":-180,"shear":0}',
    control_points:
      '{"v":1,"pairs":[{"base":{"x":0,"y":1},"overlay":{"x":1,"y":0},"label":"Ecke"},' +
      '{"base":{"x":0.5,"y":0.5,"z":1},"overlay":{"x":0.25,"y":0.75}}],"tool":"pinch"}',
    error_px: 12.5,
    trash_group_id: 'photo-trashed',
  });
}

/**
 * Drawings on the wall photo (ADR-0041): a point, a line with a measurement, a polyline in the
 * trash with its measurement, and a calibration.
 */
function fillDrawings(client: Database.Database): void {
  const drawing = (id: string, kind: string, points: string, trashed = false): RawRow => ({
    ...syncFields(id, trashed),
    photo_id: 'photo-wall',
    kind,
    utility_type: 'power',
    points,
  });
  insertRawRow(client, 'annotation', {
    ...drawing('annotation-point', 'point', '{"v":1,"points":[{"x":0,"y":1}]}'),
    label: 'Steckdose',
  });
  // Extra keys at every level: R6 accepts them, reads ignore them (ADR-0041 §4).
  insertRawRow(client, 'annotation', {
    ...drawing(
      'annotation-line',
      'line',
      '{"v":1,"points":[{"x":0.125,"y":0.5,"pressure":0.3},{"x":0.75,"y":0.5}],"tool":"pen"}',
    ),
    utility_type: 'water_cold',
    note: 'Leitung hinter Fliesen',
  });
  insertRawRow(client, 'annotation', {
    ...drawing(
      'annotation-trashed',
      'polyline',
      '{"v":1,"points":[{"x":0.1,"y":0.2},{"x":0.123456789,"y":0.4},{"x":0.5,"y":0.4}]}',
      true,
    ),
    utility_type: 'heating',
    trash_group_id: 'annotation-trashed',
  });
  insertRawRow(client, 'measurement', {
    ...syncFields('measurement-1'),
    annotation_id: 'annotation-line',
    reference: 'floor',
    distance_cm: 30.5,
    is_estimated: 0,
  });
  insertRawRow(client, 'measurement', {
    ...syncFields('measurement-trashed', true),
    annotation_id: 'annotation-trashed',
    reference: 'ceiling',
    distance_cm: 12,
    is_estimated: 1,
    trash_group_id: 'annotation-trashed',
  });
  insertRawRow(client, 'calibration', {
    ...syncFields('calibration-1'),
    photo_id: 'photo-wall',
    point_a: '{"v":1,"x":0.1,"y":0.9}',
    point_b: '{"v":1,"x":0.9,"y":0.9}',
    real_length_cm: 100,
  });
}

function fillHierarchy(client: Database.Database): void {
  insertRawRow(client, 'property', {
    ...syncFields('property-1'),
    name: 'Haus am See',
    address: 'Musterweg 1\n12345 Köln',
  });
  insertRawRow(client, 'property', {
    ...syncFields('property-trashed', true),
    name: 'Altbau',
    trash_group_id: 'property-trashed',
  });
  insertRawRow(client, 'floor', {
    ...syncFields('floor-1'),
    property_id: 'property-1',
    name: 'Erdgeschoss',
    sort_order: 0,
  });
  insertRawRow(client, 'room', {
    ...syncFields('room-1'),
    floor_id: 'floor-1',
    name: 'Küche',
    notes: 'Fliesen bis 1,20 m',
    sort_order: 0,
  });
  insertRawRow(client, 'wall', {
    ...syncFields('wall-1'),
    room_id: 'room-1',
    name: 'Nordwand',
    width_cm: 420,
    height_cm: null,
  });
}

function fillPhotos(client: Database.Database): void {
  const photo = (id: string, filePath: string, trashed = false): RawRow => ({
    ...syncFields(id, trashed),
    property_id: 'property-1',
    room_id: 'room-1',
    wall_id: 'wall-1',
    file_path: filePath,
    width_px: 4000,
    height_px: 3000,
    stage: 'before_plaster',
    taken_at: CREATED_AT,
  });
  insertRawRow(client, 'photo', photo('photo-wall', 'photo/wall.jpg'));
  insertRawRow(client, 'photo', {
    ...photo('photo-trashed', 'photo/trashed.jpg', true),
    trash_group_id: 'photo-trashed',
  });
  // The label of `material-1`, and the one of a material in the trash, in that material's group
  // (ADR-0062 §3, §5): a label photo never has a wall.
  insertRawRow(client, 'photo', {
    ...photo('photo-label', 'photo/label.jpg'),
    wall_id: null,
    stage: 'label',
  });
  insertRawRow(client, 'photo', {
    ...photo('photo-label-trashed', 'photo/label-trashed.jpg', true),
    wall_id: null,
    stage: 'label',
    trash_group_id: 'material-trashed',
  });
  // The shell photo of the same wall, smaller and upright: the overlay of an alignment (F7).
  insertRawRow(client, 'photo', {
    ...photo('photo-shell', 'photo/shell.jpg'),
    width_px: 1500,
    height_px: 2000,
    stage: 'shell',
  });
  client
    .prepare('UPDATE "property" SET "cover_photo_id" = ? WHERE "id" = ?')
    .run('photo-wall', 'property-1');
}

function fillRecords(client: Database.Database): void {
  insertRawRow(client, 'material', {
    ...syncFields('material-1'),
    room_id: 'room-1',
    wall_id: 'wall-1',
    category: 'paint',
    product: 'Innenweiß matt',
    quantity: 2.5,
    unit: 'l',
    purchased_at: '2026-03-01',
    label_photo_id: 'photo-label',
  });
  fillMaterialCategories(client);
  insertRawRow(client, 'contact', {
    ...syncFields('contact-1'),
    property_id: 'property-1',
    name: 'Erika Beispiel',
    trade: 'electrical',
    email: 'kontakt@example.com',
  });
  insertRawRow(client, 'contact', {
    ...syncFields('contact-general'),
    property_id: null,
    name: 'Max Mustermann',
    trade: 'other',
    // A stale marker on an active row: ignored by every rule (ADR-0026, point 1).
    trash_group_id: 'property-trashed',
  });
  insertRawRow(client, 'device', {
    ...syncFields('device-1'),
    property_id: 'property-1',
    room_id: 'room-1',
    contact_id: 'contact-1',
    name: 'Gastherme',
    installed_at: '2019-05-15',
  });
  insertRawRow(client, 'document', {
    ...syncFields('document-1'),
    property_id: 'property-1',
    device_id: 'device-1',
    contact_id: 'contact-1',
    title: 'Rechnung Gastherme',
    amount_cents: Number.MAX_SAFE_INTEGER,
    warranty_until: '2028-11-02',
    file_path: 'document/invoice.pdf',
    file_type: 'pdf',
    kind: 'invoice',
  });
  // `kind` is left out: its DDL default stores 'other' (ADR-0059 §1), as for a row from before
  // migration 0007.
  insertRawRow(client, 'document', {
    ...syncFields('document-missing'),
    property_id: 'property-1',
    title: 'Kassenbon',
    file_path: MISSING_FILE,
    file_type: 'pdf',
    trash_group_id: 'Kein Schlüssel / ../ ✓',
  });
  fillDocumentKinds(client);
  insertRawRow(client, 'reminder', {
    ...syncFields('reminder-trashed', true),
    document_id: 'document-1',
    remind_at: '2027-10-02',
    done: 1,
    trash_group_id: '',
  });
  insertRawRow(client, 'reminder', {
    ...syncFields('reminder-1'),
    document_id: 'document-1',
    remind_at: '2028-10-02',
    done: 0,
  });
}

/**
 * A material of each category added in schema version 8 (ADR-0062), one of them in the trash with
 * its label photo.
 */
function fillMaterialCategories(client: Database.Database): void {
  insertRawRow(client, 'material', {
    ...syncFields('material-grout'),
    room_id: 'room-1',
    category: 'grout_sealant',
    product: 'Sanitärsilikon',
  });
  insertRawRow(client, 'material', {
    ...syncFields('material-plaster'),
    room_id: 'room-1',
    wall_id: 'wall-1',
    category: 'plaster',
    product: 'Kalkputz',
  });
  insertRawRow(client, 'material', {
    ...syncFields('material-trashed', true),
    room_id: 'room-1',
    category: 'wood_finish',
    product: 'Lasur',
    label_photo_id: 'photo-label-trashed',
    trash_group_id: 'material-trashed',
  });
}

/**
 * A document of each remaining kind (schema version 7 on, ADR-0059): a quote as an image, a
 * contract, and a manual of the device in the trash. With the invoice `document-1` and
 * `document-missing`, which holds the default `other`, every value of `DOCUMENT_KINDS` is stored.
 */
function fillDocumentKinds(client: Database.Database): void {
  insertRawRow(client, 'document', {
    ...syncFields('document-quote'),
    property_id: 'property-1',
    room_id: 'room-1',
    contact_id: 'contact-1',
    title: 'Angebot Küche streichen',
    vendor: 'Malerbetrieb Beispiel',
    date: '2026-02-10',
    amount_cents: 48_000,
    file_path: 'document/quote.jpg',
    file_type: 'image',
    kind: 'quote',
  });
  insertRawRow(client, 'document', {
    ...syncFields('document-contract'),
    property_id: 'property-1',
    contact_id: 'contact-general',
    title: 'Wartungsvertrag Gastherme',
    date: '2026-01-15',
    file_path: 'document/contract.pdf',
    file_type: 'pdf',
    kind: 'contract',
  });
  insertRawRow(client, 'document', {
    ...syncFields('document-manual', true),
    property_id: 'property-1',
    device_id: 'device-1',
    title: 'Bedienungsanleitung Gastherme',
    file_path: 'document/manual.pdf',
    file_type: 'pdf',
    kind: 'manual',
    trash_group_id: 'document-manual',
  });
}

function fillEvents(client: Database.Database): void {
  insertRawRow(client, 'event', {
    ...syncFields('event-1'),
    property_id: 'property-1',
    room_id: 'room-1',
    wall_id: 'wall-1',
    title: 'Küche gestrichen',
    kind: 'renovation',
    started_on: '2026-03-02',
    ended_on: '2026-03-03',
    cost_cents: 34_999,
    contact_id: 'contact-1',
    note: 'Zwei Anstriche',
  });
  insertRawRow(client, 'event', {
    ...syncFields('event-trashed', true),
    property_id: 'property-1',
    title: 'Wartung',
    kind: 'maintenance',
    started_on: '2026-04-01',
    trash_group_id: 'event-trashed',
  });
  const link = (id: string, eventId: string, trashed = false): RawRow => ({
    ...syncFields(id, trashed),
    event_id: eventId,
  });
  insertRawRow(client, 'event_photo', {
    ...link('event-photo-1', 'event-1'),
    photo_id: 'photo-wall',
  });
  // A trashed row without a marker: a group of its own (ADR-0026, point 1, robust reading).
  insertRawRow(client, 'event_photo', {
    ...link('event-photo-trashed', 'event-1', true),
    photo_id: 'photo-trashed',
  });
  insertRawRow(client, 'event_material', {
    ...link('event-material-1', 'event-1'),
    material_id: 'material-1',
  });
  insertRawRow(client, 'event_document', {
    ...link('event-document-1', 'event-1'),
    document_id: 'document-1',
  });
  // Taken to the trash by the cascade of `event-trashed`, so in its group.
  insertRawRow(client, 'event_document', {
    ...link('event-document-trashed', 'event-trashed', true),
    document_id: 'document-1',
    trash_group_id: 'event-trashed',
  });
}

function fillChangeLog(client: Database.Database): void {
  const change = (
    entity: string,
    entityId: string,
    op: string,
    changedFields?: string,
  ): RawRow => ({
    entity,
    entity_id: entityId,
    op,
    changed_fields: changedFields ?? null,
    changed_at: CREATED_AT,
    device_id: SOURCE_DEVICE_ID,
    synced_at: null,
  });
  insertRawRow(client, 'change_log', change('event', 'event-1', 'insert'));
  insertRawRow(client, 'change_log', change('event', 'event-1', 'update', '["note"]'));
  insertRawRow(client, 'change_log', change('event', 'event-trashed', 'delete'));
  insertRawRow(client, 'change_log', change('document', 'document-purged', 'purge'));
}
