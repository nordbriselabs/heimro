/**
 * Test-only: raw-SQL seeds and snapshots for the upgrade tests of migrations (ADR-0011; the
 * "Data migrations are safe" rule in `packages/home-core/CLAUDE.md`). Runs on Node only; import it
 * from `*.test.ts`, never from source or `src/index.ts`.
 *
 * The seeds insert through plain SQL with the column lists of the version they fill, never through
 * today's Drizzle tables. A Drizzle insert writes every column the table has today, so it would
 * break as soon as a later migration adds one. Later migrations only add nullable or defaulted
 * columns (ADR-0011, point 11), so these column lists stay valid in every later version.
 *
 * Frozen once merged, like a migration: an upgrade test relies on exactly these rows. A seed builds
 * on the one before: `fillVersionOne` calls `fillVersionZero`, and `fillVersionThree` calls
 * `fillVersionTwo` and then inserts into the tables of version 3. Only `fillVersionTwo` fills
 * versions 0 and 1 itself: it was merged before the two older seeds and stays as it is.
 * `fillVersionSix` calls `fillVersionThree` and adds rows that use `trash_group_id` (0004); the
 * migrations 0004 to 0006 added no table. `fillVersionSeven` calls `fillVersionSix`. A later
 * migration adds its seed the same way. Synthetic data only.
 *
 * Not golden-backup fixtures for #58: the seeds of versions 1 and 2 fill the JSON columns of the
 * drawing tables, which have no registered Zod schema yet, so the R6 check of a backup would
 * reject those rows. Their IDs are readable names, not UUID v7 either.
 */
import type Database from 'better-sqlite3';

/** Every table of schema version 0 (migration 0000), except `schema_migration`. */
export const VERSION_0_TABLES = Object.freeze([
  'change_log',
  'device_local',
  'property',
  'floor',
  'room',
  'wall',
  'photo',
] as const);

/** Every table of schema version 1 (migrations 0000–0001), except `schema_migration`. */
export const VERSION_1_TABLES = Object.freeze([
  ...VERSION_0_TABLES,
  'annotation',
  'measurement',
  'calibration',
  'photo_alignment',
] as const);

/** Every table of schema version 2 (migrations 0000–0002), except `schema_migration`. */
export const VERSION_2_TABLES = Object.freeze([
  'change_log',
  'device_local',
  'property',
  'floor',
  'room',
  'wall',
  'photo',
  'annotation',
  'measurement',
  'calibration',
  'photo_alignment',
  'material',
  'contact',
  'device',
  'document',
  'reminder',
] as const);

/** Every table of schema version 3 (migrations 0000–0003), except `schema_migration`. */
export const VERSION_3_TABLES = Object.freeze([
  ...VERSION_2_TABLES,
  'event',
  'event_photo',
  'event_material',
  'event_document',
  'setting',
] as const);

/**
 * The IDs of the version-2 rows that later tests link to. Each is the ID of exactly one seeded
 * row; `trashedPhoto` is in the trash.
 */
export const VERSION_2_SEED_IDS = Object.freeze({
  property: 'property-1',
  room: 'room-1',
  wall: 'wall-1',
  wallPhoto: 'photo-wall-1',
  trashedPhoto: 'photo-trashed',
  material: 'material-1',
  contact: 'contact-1',
  document: 'document-1',
});

/**
 * A value as the seeds bind it. No booleans: better-sqlite3 refuses a JavaScript boolean, so a
 * boolean column gets 0 or 1, exactly as stored.
 */
export type RawValue = string | number | null;

/** One row to insert, by stored column name. A column left out gets its DDL default or NULL. */
export type RawRow = Readonly<Record<string, RawValue>>;

/** The device that wrote the seeded `change_log` entries: a synthetic lowercase UUID v7. */
const SEED_DEVICE_ID = '019a8f3c-5e2b-7d41-9c3a-00000000d001';

/** When the seeded rows were created: 2026-11-25T09:00:00.000Z. */
const CREATED_AT = 1_795_597_200_000;

/** When the seeded rows in the trash were deleted, one minute later. */
const DELETED_AT = CREATED_AT + 60_000;

/**
 * SQLite's quoting of an identifier: in double quotes, each double quote doubled. For table and
 * column names the tests pick themselves; values are always bound, never quoted.
 */
export function quoted(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`;
}

/**
 * Inserts `row` into `table` with one bound parameter per column. The table and column names are
 * the caller's own literals, never data; the values are always bound.
 */
export function insertRawRow(client: Database.Database, table: string, row: RawRow): void {
  const columns = Object.keys(row);
  const columnList = columns.map(quoted).join(', ');
  const placeholders = columns.map(() => '?').join(', ');
  client
    .prepare(`INSERT INTO ${quoted(table)} (${columnList}) VALUES (${placeholders})`)
    .run(...Object.values(row));
}

/** The sync fields of an active row, or of a row in the trash. */
function syncFields(id: string, trashed = false): RawRow {
  return {
    id,
    created_at: CREATED_AT,
    updated_at: trashed ? DELETED_AT : CREATED_AT,
    deleted_at: trashed ? DELETED_AT : null,
  };
}

/**
 * Fills a database at schema version 0 with synthetic rows in every table of `VERSION_0_TABLES`:
 * a property ↔ cover-photo cycle, photos at wall, room and property level, a trashed photo with
 * every nullable column NULL, and `change_log` entries of each operation version 0 knew of.
 */
export function fillVersionZero(client: Database.Database): void {
  insertRawRow(client, 'device_local', { key: 'device_id', value: SEED_DEVICE_ID });
  fillVersionZeroHierarchy(client);
  fillVersionZeroPhotos(client);
  const changes: readonly SeedChange[] = [
    { entity: 'property', entityId: 'property-1', op: 'insert', changedAt: CREATED_AT },
    {
      entity: 'property',
      entityId: 'property-1',
      op: 'update',
      changedAt: DELETED_AT,
      changedFields: '["address","cover_photo_id"]',
    },
    { entity: 'photo', entityId: 'photo-trashed', op: 'delete', changedAt: DELETED_AT },
  ];
  for (const change of changes) insertRawRow(client, 'change_log', changeLogRow(change));
}

/** A property, a floor, a room with notes and a wall with both sizes. */
function fillVersionZeroHierarchy(client: Database.Database): void {
  // The cover photo comes after its photo exists (`fillVersionZeroPhotos`): the two tables
  // reference each other.
  insertRawRow(client, 'property', {
    ...syncFields('property-1'),
    name: 'Haus',
    address: 'Musterweg 1',
    cover_photo_id: null,
  });
  insertRawRow(client, 'floor', {
    ...syncFields('floor-1'),
    property_id: 'property-1',
    name: 'EG',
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
    height_cm: 250,
  });
}

/** Two wall photos, a room photo, a property photo and a trashed one; the cover photo cycle. */
function fillVersionZeroPhotos(client: Database.Database): void {
  const photo = (id: string, level: { room: string | null; wall: string | null }): RawRow => ({
    ...syncFields(id),
    property_id: 'property-1',
    room_id: level.room,
    wall_id: level.wall,
    file_path: `photos/${id}.jpg`,
    width_px: 4000,
    height_px: 3000,
    stage: 'shell',
    taken_at: CREATED_AT,
    note: null,
  });
  const onWall = { room: 'room-1', wall: 'wall-1' };
  insertRawRow(client, 'photo', photo('photo-1', onWall));
  insertRawRow(client, 'photo', photo('photo-2', onWall));
  const finished = { width_px: 3000, height_px: 4000, stage: 'finished', note: 'Notiz' };
  insertRawRow(client, 'photo', {
    ...photo('photo-room', { room: 'room-1', wall: null }),
    ...finished,
  });
  insertRawRow(client, 'photo', {
    ...photo('photo-property', { room: null, wall: null }),
    ...finished,
  });
  insertRawRow(client, 'photo', {
    ...photo('photo-trashed', { room: null, wall: null }),
    ...finished,
    ...syncFields('photo-trashed', true),
    note: null,
  });
  client
    .prepare('UPDATE "property" SET "cover_photo_id" = ? WHERE "id" = ?')
    .run('photo-1', 'property-1');
}

/**
 * Fills a database at schema version 1 with synthetic rows in every table of `VERSION_1_TABLES`:
 * the rows of `fillVersionZero`, then a plain and a transferred annotation, an estimated
 * measurement and one whose whole number goes into a REAL column with `is_estimated` left to its
 * DDL default, a calibration, an active and a trashed alignment of one photo pair, and the
 * `change_log` entries of an update and a purge.
 */
export function fillVersionOne(client: Database.Database): void {
  fillVersionZero(client);
  fillVersionOneDrawings(client);
  const changes: readonly SeedChange[] = [
    {
      entity: 'annotation',
      entityId: 'annotation-2',
      op: 'update',
      changedAt: DELETED_AT,
      changedFields: '["label"]',
    },
    { entity: 'measurement', entityId: 'measurement-purged', op: 'purge', changedAt: CREATED_AT },
  ];
  for (const change of changes) insertRawRow(client, 'change_log', changeLogRow(change));
}

/** The drawing rows of `fillVersionOne`, on the two wall photos of `fillVersionZero`. */
function fillVersionOneDrawings(client: Database.Database): void {
  insertRawRow(client, 'annotation', {
    ...syncFields('annotation-1'),
    photo_id: 'photo-1',
    kind: 'line',
    utility_type: 'power',
    points: '[{"x":0.1,"y":0.2},{"x":0.3,"y":0.4}]',
    label: null,
    note: null,
    source_annotation_id: null,
    is_transferred: 0,
  });
  insertRawRow(client, 'annotation', {
    ...syncFields('annotation-2'),
    photo_id: 'photo-2',
    kind: 'polyline',
    utility_type: 'water_cold',
    points: '[{"x":0.1,"y":0.2},{"x":0.3,"y":0.4},{"x":0.5,"y":0.4}]',
    label: 'Steckdose',
    note: 'hinter dem Regal',
    source_annotation_id: 'annotation-1',
    is_transferred: 1,
  });
  insertRawRow(client, 'measurement', {
    ...syncFields('measurement-1'),
    annotation_id: 'annotation-1',
    reference: 'floor',
    distance_cm: 30.5,
    is_estimated: 1,
  });
  // Bound as the integer 120: the REAL column stores it as a real. `is_estimated` is left out: its
  // DDL default stores 0.
  insertRawRow(client, 'measurement', {
    ...syncFields('measurement-2'),
    annotation_id: 'annotation-2',
    reference: 'left',
    distance_cm: 120,
  });
  insertRawRow(client, 'calibration', {
    ...syncFields('calibration-1'),
    photo_id: 'photo-1',
    point_a: '{"x":0.1,"y":0.5}',
    point_b: '{"x":0.9,"y":0.5}',
    real_length_cm: 100,
  });
  const alignment = (id: string, trashed: boolean): RawRow => ({
    ...syncFields(id, trashed),
    base_photo_id: 'photo-1',
    overlay_photo_id: 'photo-2',
    transform: '{"tx":1.5,"ty":-2,"scale":1.01,"rotation":0.02}',
    control_points: '[{"base":{"x":0.1,"y":0.1},"overlay":{"x":0.11,"y":0.12}}]',
    error_px: 1.25,
  });
  insertRawRow(client, 'photo_alignment', alignment('alignment-old', true));
  insertRawRow(client, 'photo_alignment', alignment('alignment-1', false));
}

/**
 * Fills a database at schema version 2 with synthetic rows in every table of `VERSION_2_TABLES`,
 * with traps for an upgrade on purpose: a property ↔ photo cycle, rows in the trash, NULLs next to
 * values, non-ASCII and multi-line text, a whole number in a REAL column, the largest safe integer,
 * a column filled by its DDL default, and every `change_log` operation.
 */
export function fillVersionTwo(client: Database.Database): void {
  insertRawRow(client, 'device_local', { key: 'device_id', value: SEED_DEVICE_ID });
  fillHierarchy(client);
  fillPhotos(client);
  fillDrawings(client);
  fillRecords(client);
  fillChangeLog(client);
}

/** Two properties (one in the trash), a floor, a room with notes and a wall without a height. */
function fillHierarchy(client: Database.Database): void {
  // The cover photo comes after its photo exists (`fillPhotos`): the two tables reference each
  // other.
  insertRawRow(client, 'property', {
    ...syncFields('property-1'),
    name: 'Haus am See',
    address: 'Musterweg 1\n12345 Köln',
    cover_photo_id: null,
  });
  insertRawRow(client, 'property', {
    ...syncFields('property-trashed', true),
    name: 'Altbau',
    address: null,
    cover_photo_id: null,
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
    notes: 'Fliesen bis 1,20 m\nSteckdosen erneuert',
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

/** One photo of property 1 at the given level; `trashed` puts it in the trash. */
function photoRow(
  id: string,
  level: { room: string | null; wall: string | null },
  trashed = false,
) {
  return {
    ...syncFields(id, trashed),
    property_id: 'property-1',
    room_id: level.room,
    wall_id: level.wall,
    file_path: `photo/${id}.jpg`,
    width_px: 4000,
    height_px: 3000,
    stage: 'before_plaster',
    taken_at: CREATED_AT,
    note: null,
  };
}

/** Two wall photos, a room photo, a property photo and a trashed one; the cover photo cycle. */
function fillPhotos(client: Database.Database): void {
  const onWall = { room: 'room-1', wall: 'wall-1' };
  insertRawRow(client, 'photo', photoRow('photo-wall-1', onWall));
  insertRawRow(client, 'photo', {
    ...photoRow('photo-wall-2', onWall),
    stage: 'finished',
    note: 'Nach dem Verputzen',
  });
  insertRawRow(client, 'photo', photoRow('photo-room', { room: 'room-1', wall: null }));
  insertRawRow(client, 'photo', photoRow('photo-property', { room: null, wall: null }));
  insertRawRow(client, 'photo', photoRow('photo-trashed', { room: null, wall: null }, true));
  client
    .prepare('UPDATE "property" SET "cover_photo_id" = ? WHERE "id" = ?')
    .run('photo-wall-1', 'property-1');
}

/**
 * A plain and a transferred annotation, a measurement whose whole number goes into a REAL column,
 * an estimated one, a calibration, and an active and a trashed alignment of one photo pair.
 */
function fillDrawings(client: Database.Database): void {
  insertRawRow(client, 'annotation', {
    ...syncFields('annotation-1'),
    photo_id: 'photo-wall-1',
    kind: 'line',
    utility_type: 'power',
    points: '[{"x":0.1,"y":0.2},{"x":0.3,"y":0.4}]',
    label: null,
    note: null,
    source_annotation_id: null,
    is_transferred: 0,
  });
  insertRawRow(client, 'annotation', {
    ...syncFields('annotation-2'),
    photo_id: 'photo-wall-2',
    kind: 'polyline',
    utility_type: 'water_cold',
    points: '[{"x":0.1,"y":0.2},{"x":0.3,"y":0.4},{"x":0.5,"y":0.4}]',
    label: 'Zuleitung',
    note: 'hinter dem Regal',
    source_annotation_id: 'annotation-1',
    is_transferred: 1,
  });
  // Bound as the integer 120: the REAL column stores it as a real.
  insertRawRow(client, 'measurement', {
    ...syncFields('measurement-1'),
    annotation_id: 'annotation-1',
    reference: 'floor',
    distance_cm: 120,
    is_estimated: 0,
  });
  insertRawRow(client, 'measurement', {
    ...syncFields('measurement-2'),
    annotation_id: 'annotation-2',
    reference: 'left',
    distance_cm: 30.5,
    is_estimated: 1,
  });
  insertRawRow(client, 'calibration', {
    ...syncFields('calibration-1'),
    photo_id: 'photo-wall-1',
    point_a: '{"x":0.1,"y":0.5}',
    point_b: '{"x":0.9,"y":0.5}',
    real_length_cm: 100,
  });
  const alignment = (id: string, trashed: boolean): RawRow => ({
    ...syncFields(id, trashed),
    base_photo_id: 'photo-wall-1',
    overlay_photo_id: 'photo-wall-2',
    transform: '{"tx":1.5,"ty":-2,"scale":1.01,"rotation":0.02}',
    control_points: '[{"base":{"x":0.1,"y":0.1},"overlay":{"x":0.11,"y":0.12}}]',
    error_px: 1.25,
  });
  insertRawRow(client, 'photo_alignment', alignment('alignment-trashed', true));
  insertRawRow(client, 'photo_alignment', alignment('alignment-1', false));
}

/**
 * A full material, a contact with and one without a property, a device, a full and a minimal
 * document, and an active and a trashed reminder of one document.
 */
function fillRecords(client: Database.Database): void {
  insertRawRow(client, 'material', {
    ...syncFields('material-1'),
    room_id: 'room-1',
    wall_id: 'wall-1',
    category: 'paint',
    manufacturer: 'Farbwerk Nord',
    product: 'Innenweiß matt',
    color_code: 'RAL 9010',
    batch: 'CH-2026-114',
    quantity: 2.5,
    unit: 'l',
    shop: 'Baumarkt Mitte',
    purchased_at: '2026-03-01',
    label_photo_id: 'photo-room',
  });
  insertRawRow(client, 'contact', {
    ...syncFields('contact-1'),
    property_id: 'property-1',
    name: 'Erika Beispiel',
    company: 'Elektro Beispiel GmbH',
    trade: 'electrical',
    phone: '+49 30 0000000',
    email: 'kontakt@example.com',
    website: 'https://example.com',
    note: 'Hat die Unterverteilung erneuert',
  });
  insertRawRow(client, 'contact', {
    ...syncFields('contact-2'),
    property_id: null,
    name: 'Max Mustermann',
    company: null,
    trade: 'other',
    phone: null,
    email: null,
    website: null,
    note: null,
  });
  insertRawRow(client, 'device', {
    ...syncFields('device-1'),
    property_id: 'property-1',
    room_id: 'room-1',
    contact_id: 'contact-1',
    name: 'Gastherme',
    manufacturer: 'Thermo Beispiel',
    model: 'TB 24',
    serial_number: 'SN-0000-1234',
    installed_at: '2019-05-15',
    note: 'Wartung jährlich',
  });
  fillDocuments(client);
}

/** A full document with the largest safe amount, a minimal one, and two reminders. */
function fillDocuments(client: Database.Database): void {
  insertRawRow(client, 'document', {
    ...syncFields('document-1'),
    property_id: 'property-1',
    room_id: 'room-1',
    device_id: 'device-1',
    contact_id: 'contact-1',
    title: 'Rechnung Gastherme',
    vendor: 'Elektro Beispiel GmbH',
    date: '2026-11-02',
    amount_cents: Number.MAX_SAFE_INTEGER,
    currency: 'EUR',
    warranty_until: '2028-11-02',
    file_path: 'document/document-1.pdf',
    file_type: 'pdf',
  });
  // `currency` is left out: its DDL default stores 'EUR'.
  insertRawRow(client, 'document', {
    ...syncFields('document-2'),
    property_id: 'property-1',
    title: 'Kassenbon',
    file_path: 'document/document-2.jpg',
    file_type: 'image',
  });
  insertRawRow(client, 'reminder', {
    ...syncFields('reminder-trashed', true),
    document_id: 'document-1',
    remind_at: '2027-10-02',
    done: 1,
  });
  insertRawRow(client, 'reminder', {
    ...syncFields('reminder-1'),
    document_id: 'document-1',
    remind_at: '2028-10-02',
    done: 0,
  });
}

/** One seeded `change_log` entry; `changedFields` only for an update. */
interface SeedChange {
  readonly entity: string;
  readonly entityId: string;
  readonly op: string;
  readonly changedAt: number;
  readonly changedFields?: string;
}

function changeLogRow(change: SeedChange): RawRow {
  return {
    entity: change.entity,
    entity_id: change.entityId,
    op: change.op,
    changed_fields: change.changedFields ?? null,
    changed_at: change.changedAt,
    device_id: SEED_DEVICE_ID,
    synced_at: null,
  };
}

/**
 * One `change_log` entry of each operation, across the record entities of 0002. The purged
 * document has no row: its entry outlives it.
 */
function fillChangeLog(client: Database.Database): void {
  const changes: readonly SeedChange[] = [
    { entity: 'material', entityId: 'material-1', op: 'insert', changedAt: CREATED_AT },
    {
      entity: 'material',
      entityId: 'material-1',
      op: 'update',
      changedAt: DELETED_AT,
      changedFields: '["color_code"]',
    },
    { entity: 'reminder', entityId: 'reminder-trashed', op: 'delete', changedAt: DELETED_AT },
    { entity: 'document', entityId: 'document-purged', op: 'purge', changedAt: DELETED_AT },
  ];
  for (const change of changes) insertRawRow(client, 'change_log', changeLogRow(change));
}

/**
 * Fills a database at schema version 3: everything of `fillVersionTwo`, then rows in every table
 * migration 0003 added – an active and a trashed event, active and trashed links of each kind
 * (one to a trashed photo), an active and a trashed setting of one key – and their `change_log`
 * entries.
 */
export function fillVersionThree(client: Database.Database): void {
  fillVersionTwo(client);
  fillEvents(client);
  fillSettings(client);
  const changes: readonly SeedChange[] = [
    { entity: 'event', entityId: 'event-1', op: 'insert', changedAt: CREATED_AT },
    { entity: 'event', entityId: 'event-trashed', op: 'delete', changedAt: DELETED_AT },
  ];
  for (const change of changes) insertRawRow(client, 'change_log', changeLogRow(change));
}

/**
 * An event on wall 1 with every column filled, a trashed one with only the required columns, and
 * links to version-2 rows: active ones of each kind, a trashed photo link to the trashed photo, a
 * trashed material link next to the active one and a trashed document link of the trashed event.
 */
function fillEvents(client: Database.Database): void {
  insertRawRow(client, 'event', {
    ...syncFields('event-1'),
    property_id: 'property-1',
    room_id: 'room-1',
    wall_id: 'wall-1',
    title: 'Bad saniert',
    kind: 'renovation',
    started_on: '2027-03-01',
    ended_on: '2027-03-19',
    cost_cents: 1_250_000,
    currency: 'EUR',
    contact_id: 'contact-1',
    note: 'Inklusive Abdichtung\nFugen neu',
  });
  insertRawRow(client, 'event', {
    ...syncFields('event-trashed', true),
    property_id: 'property-1',
    title: 'Wartung',
    kind: 'maintenance',
    started_on: '2027-04-01',
  });
  const link = (id: string, eventId: string, trashed = false): RawRow => ({
    ...syncFields(id, trashed),
    event_id: eventId,
  });
  insertRawRow(client, 'event_photo', {
    ...link('event-photo-1', 'event-1'),
    photo_id: 'photo-wall-1',
  });
  insertRawRow(client, 'event_photo', {
    ...link('event-photo-trashed', 'event-1', true),
    photo_id: 'photo-trashed',
  });
  insertRawRow(client, 'event_material', {
    ...link('event-material-1', 'event-1'),
    material_id: 'material-1',
  });
  insertRawRow(client, 'event_material', {
    ...link('event-material-trashed', 'event-1', true),
    material_id: 'material-1',
  });
  insertRawRow(client, 'event_document', {
    ...link('event-document-1', 'event-1'),
    document_id: 'document-1',
  });
  insertRawRow(client, 'event_document', {
    ...link('event-document-trashed', 'event-trashed', true),
    document_id: 'document-1',
  });
}

/** An active and a trashed setting of the same key: the partial unique index allows both. */
function fillSettings(client: Database.Database): void {
  insertRawRow(client, 'setting', {
    ...syncFields('setting-1'),
    key: 'reminder.lead_days',
    value: '14',
  });
  insertRawRow(client, 'setting', {
    ...syncFields('setting-trashed', true),
    key: 'reminder.lead_days',
    value: '7',
  });
}

/**
 * Every table of schema version 6 (migrations 0000–0006), except `schema_migration`: the tables of
 * version 3, since 0004 added a column and 0005 and 0006 hold only comments.
 */
export const VERSION_6_TABLES = VERSION_3_TABLES;

/**
 * Fills a database at schema version 6: everything of `fillVersionThree`, then what the upgrade
 * test of migration 0007 (`document.kind`, ADR-0059) needs on top – a contact, a device and a
 * document in the trash, in one trash group as a cascade from the device leaves them, with the
 * document's trashed reminder; and an active document whose title names another kind than its
 * vendor, so a migration that guessed a kind from the text would show. With `fillVersionTwo`'s
 * two documents that makes four: a PDF and an image, full and minimal, active and trashed.
 */
export function fillVersionSix(client: Database.Database): void {
  fillVersionThree(client);
  insertRawRow(client, 'contact', {
    ...syncFields('contact-trashed', true),
    property_id: 'property-1',
    name: 'Dachdeckerei Beispiel',
    company: null,
    trade: 'roofing',
    phone: null,
    email: null,
    website: null,
    note: null,
    trash_group_id: 'contact-trashed',
  });
  insertRawRow(client, 'device', {
    ...syncFields('device-trashed', true),
    property_id: 'property-1',
    room_id: null,
    contact_id: 'contact-trashed',
    name: 'Alter Boiler',
    trash_group_id: 'device-trashed',
  });
  insertRawRow(client, 'document', {
    ...syncFields('document-trashed', true),
    property_id: 'property-1',
    room_id: null,
    device_id: 'device-trashed',
    contact_id: 'contact-trashed',
    title: 'Angebot Boiler – „Tausch“',
    vendor: 'Rechnung & Söhne',
    date: '2025-02-28',
    amount_cents: 0,
    currency: 'EUR',
    warranty_until: null,
    file_path: 'document/document-trashed.jpg',
    file_type: 'image',
    trash_group_id: 'device-trashed',
  });
  insertRawRow(client, 'reminder', {
    ...syncFields('reminder-of-trashed-document', true),
    document_id: 'document-trashed',
    remind_at: '2026-02-28',
    done: 0,
    trash_group_id: 'device-trashed',
  });
  insertRawRow(client, 'document', {
    ...syncFields('document-3'),
    property_id: 'property-1',
    contact_id: 'contact-2',
    title: 'Wartungsvertrag\nGastherme',
    vendor: 'Anleitung Rechnung Angebot',
    date: '2026-12-01',
    amount_cents: 12_900,
    file_path: 'document/document-3.pdf',
    file_type: 'pdf',
  });
  const changes: readonly SeedChange[] = [
    { entity: 'document', entityId: 'document-3', op: 'insert', changedAt: CREATED_AT },
    { entity: 'device', entityId: 'device-trashed', op: 'delete', changedAt: DELETED_AT },
    { entity: 'document', entityId: 'document-trashed', op: 'delete', changedAt: DELETED_AT },
  ];
  for (const change of changes) insertRawRow(client, 'change_log', changeLogRow(change));
}

/** Every table of schema version 7 (migrations 0000–0007), except `schema_migration`. */
export const VERSION_7_TABLES = VERSION_6_TABLES;

/**
 * Fills a database at schema version 7: everything of `fillVersionSix`, whose documents get the
 * kind `other` by the DDL default, then what the upgrade test of migration 0008 (ADR-0062) needs
 * on top – a wall photo in the stage `shell`, so every stage of version 7 is stored; a material of
 * every category version 7 knew, with texts that name one of the later categories, so a migration
 * that guessed from them would show; a material linked to a photo of a building stage, which stays
 * one; and a material in the trash with its linked photo, each its own trash group; and an
 * invoice.
 */
export function fillVersionSeven(client: Database.Database): void {
  fillVersionSix(client);
  insertRawRow(client, 'photo', {
    ...photoRow('photo-shell', { room: 'room-1', wall: 'wall-1' }),
    stage: 'shell',
    note: 'Etikett der Farbe',
  });
  insertRawRow(client, 'photo', {
    ...photoRow('photo-of-trashed-material', { room: 'room-1', wall: null }, true),
    stage: 'finished',
    trash_group_id: 'photo-of-trashed-material',
  });
  const material = (id: string, category: string, trashed = false): RawRow => ({
    ...syncFields(id, trashed),
    room_id: 'room-1',
    wall_id: null,
    category,
    product: null,
    label_photo_id: null,
  });
  insertRawRow(client, 'material', {
    ...material('material-tile', 'tile'),
    wall_id: 'wall-1',
    product: 'Fliese mit Fugenmasse',
    label_photo_id: 'photo-shell',
  });
  insertRawRow(client, 'material', material('material-flooring', 'flooring'));
  insertRawRow(client, 'material', material('material-wallpaper', 'wallpaper'));
  insertRawRow(client, 'material', {
    ...material('material-other', 'other'),
    product: 'Silikon, Putz und Lasur',
  });
  insertRawRow(client, 'material', {
    ...material('material-trashed', 'other', true),
    product: 'Holzschutz',
    label_photo_id: 'photo-of-trashed-material',
    trash_group_id: 'material-trashed',
  });
  insertRawRow(client, 'document', {
    ...syncFields('document-invoice'),
    property_id: 'property-1',
    title: 'Rechnung Fugen',
    file_path: 'document/document-invoice.pdf',
    file_type: 'pdf',
    kind: 'invoice',
  });
  const changes: readonly SeedChange[] = [
    { entity: 'material', entityId: 'material-other', op: 'insert', changedAt: CREATED_AT },
    { entity: 'material', entityId: 'material-trashed', op: 'delete', changedAt: DELETED_AT },
  ];
  for (const change of changes) insertRawRow(client, 'change_log', changeLogRow(change));
}

/** What `contentsOf` returns: everything an upgrade must leave as it was. */
export interface StoredContents {
  /** Every row of each table, in rowid order. */
  readonly rows: Readonly<Record<string, readonly unknown[]>>;
  /** The storage type (`typeof`) of every column of every row, in the same order. */
  readonly types: Readonly<Record<string, readonly unknown[]>>;
  /** The objects of `sqlite_schema` that belong to the tables, ordered by type and name. */
  readonly schema: readonly unknown[];
  /** The rows of `schema_migration` up to the given version. */
  readonly history: readonly unknown[];
  /** Every row of `sqlite_sequence` (the AUTOINCREMENT counters). */
  readonly sequence: readonly unknown[];
}

/**
 * Everything stored in `tables`, for an equality check before and after a migration: every row
 * and the storage type of each value, the schema objects of the tables, the history up to
 * `maxVersion` and the AUTOINCREMENT counters. A value can compare equal after reading while its
 * storage type changed (`1` vs `1.0`); ADR-0012 R6 checks storage types, so an upgrade must keep
 * them. The table names are the caller's own literals; the column names come from the schema.
 */
export function contentsOf(
  client: Database.Database,
  tables: readonly string[],
  maxVersion: number,
): StoredContents {
  const rows: Record<string, readonly unknown[]> = {};
  const types: Record<string, readonly unknown[]> = {};
  for (const table of tables) {
    rows[table] = client.prepare(`SELECT * FROM ${quoted(table)} ORDER BY rowid`).all();
    types[table] = storageTypes(client, table);
  }
  const placeholders = tables.map(() => '?').join(', ');
  return {
    rows,
    types,
    schema: client
      .prepare(
        `SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE tbl_name IN (${placeholders}) ORDER BY type, name`,
      )
      .all(...tables),
    history: client
      .prepare('SELECT * FROM schema_migration WHERE version <= ? ORDER BY version')
      .all(maxVersion),
    sequence: client.prepare('SELECT * FROM sqlite_sequence ORDER BY name').all(),
  };
}

/** The storage type of every column of every row of `table`, in rowid order. */
function storageTypes(client: Database.Database, table: string): unknown[] {
  const columns = client
    .prepare('SELECT name FROM pragma_table_info(?) ORDER BY cid')
    .pluck()
    .all(table) as string[];
  const selectList = columns
    .map((column) => `typeof(${quoted(column)}) AS ${quoted(column)}`)
    .join(', ');
  return client.prepare(`SELECT ${selectList} FROM ${quoted(table)} ORDER BY rowid`).all();
}

/** `StoredContents` without `schema`: what a migration that adds a column must keep. */
export type StoredData = Omit<StoredContents, 'schema'>;

/**
 * `contents` without the column `column` in any row or storage type, and without the schema
 * objects: what a migration that only adds `column` must leave exactly as it was. Compare it with
 * the contents before the migration, and check the added column's values on their own. With
 * `onlyTable`, the column is dropped from that table alone: for a migration that adds to one table
 * a column name other tables already have (`document.kind` next to `annotation.kind`).
 */
export function withoutColumn(
  contents: StoredContents,
  column: string,
  onlyTable?: string,
): StoredData {
  const strip = (tables: StoredContents['rows']): StoredContents['rows'] =>
    Object.fromEntries(
      Object.entries(tables).map(([table, rows]) => [
        table,
        onlyTable !== undefined && table !== onlyTable
          ? rows
          : rows.map((row) => {
              const { [column]: _removed, ...rest } = row as Readonly<Record<string, unknown>>;
              return rest;
            }),
      ]),
    );
  return {
    rows: strip(contents.rows),
    types: strip(contents.types),
    history: contents.history,
    sequence: contents.sequence,
  };
}
