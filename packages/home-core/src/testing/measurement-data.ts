/**
 * Test-only: the synthetic data set of ADR-0018 §3 (#54), so the on-device measurement of the
 * synchronous backup checks (R4 (d), R6, B3) can be repeated. It fills a migrated, empty database
 * with a chosen number of rows per table and writes a small synthetic file for every photo and
 * document. Synthetic data only. Runs on Node only; import it from `*.test.ts` or run it through
 * `measurement-backup.ts`, never from source or `src/index.ts`. How the measurement runs:
 * `docs/backup-check-measurement.md`.
 *
 * Deterministic: the same counts and seed give the same rows, IDs, timestamps and files. Nothing
 * reads the clock or `Math.random`; times come from fixed constants and every random choice from a
 * seeded generator.
 *
 * Not generated today, though ADR-0018 §3 lists them: `annotation` (200,000), `measurement`
 * (50,000), `calibration` (300), `photo_alignment` (20,000) and `setting`. The drawing columns of
 * `annotation` and `calibration` have their Zod schemas since schema version 5 (ADR-0041), so R6
 * accepts valid rows there, but this generator does not write them yet (#80). `photo_alignment`
 * (F7) and `setting.value` (M4 or M5) have no schema yet, and R6 rejects every row of those
 * tables (`packages/home-core/CLAUDE.md`). Until #80 adds the tables here, the database stays
 * smaller than the counts suggest, and `minimumDatabaseBytes` makes up the size with `change_log`
 * rows.
 *
 * Trash: in every table with `deleted_at`, a row whose parent is in the trash is in the trash too,
 * in the parent's trash group (ADR-0026, point 1), and further rows are trashed in their own group
 * until a tenth of the table (rounded down) is in the trash.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { CONTACT_TRADES } from '../entities/contact';
import { DOCUMENT_FILE_TYPES } from '../entities/document';
import { EVENT_KINDS } from '../entities/event';
import { MATERIAL_CATEGORIES } from '../entities/material';
import { BUILDING_STAGES } from '../entities/photo';
import { createUuidV7Generator, type RandomValues } from '../uuid';
import { quoted, type RawRow } from './upgrade-fixtures';

/** The tables the generator fills, parents first; `device_local` gets its two keys besides. */
export const MEASUREMENT_TABLES = Object.freeze([
  'property',
  'floor',
  'room',
  'wall',
  'photo',
  'contact',
  'device',
  'material',
  'document',
  'reminder',
  'event',
  'event_photo',
  'event_material',
  'event_document',
  'change_log',
] as const);

/** One of `MEASUREMENT_TABLES`. */
export type MeasurementTable = (typeof MEASUREMENT_TABLES)[number];

/** How many rows each table gets, trashed rows included. */
export type MeasurementCounts = Readonly<Record<MeasurementTable, number>>;

/** The row counts of ADR-0018 §3 for every table the generator fills today. */
export const REFERENCE_COUNTS: MeasurementCounts = Object.freeze({
  property: 1,
  floor: 4,
  room: 60,
  wall: 300,
  photo: 80_000,
  contact: 500,
  device: 500,
  material: 2_000,
  document: 15_000,
  reminder: 1_000,
  event: 10_000,
  event_photo: 30_000,
  event_material: 5_000,
  event_document: 10_000,
  change_log: 300_000,
});

/** ADR-0018 §3: the database is at least 256 MiB, measured as `page_count` × `page_size`. */
export const REFERENCE_MINIMUM_DATABASE_BYTES = 256 * 1024 * 1024;

/**
 * Phone numbers come from the Berlin block +49 30 23125 000–999, which the Bundesnetzagentur keeps
 * for fiction, so a generated contact never dials a real person.
 */
const FICTIONAL_PHONE_PREFIX = '+49 30 23125 ';

/** The seed of the reference data set. */
export const REFERENCE_SEED = 1;

/** What `generateMeasurementData` needs. */
export interface MeasurementDataOptions {
  /** The source device's `data/files/`; the stored files go below it. */
  readonly filesDir: string;
  /** Row counts that differ from `REFERENCE_COUNTS`. */
  readonly counts?: Partial<MeasurementCounts>;
  /** The seed of every random choice; `REFERENCE_SEED` by default. */
  readonly seed?: number;
  /**
   * If the database is smaller than this after the counts, `change_log` rows are added until it
   * is not (ADR-0018 §3); `REFERENCE_MINIMUM_DATABASE_BYTES` by default, 0 turns it off.
   */
  readonly minimumDatabaseBytes?: number;
}

/** What `generateMeasurementData` wrote. */
export interface GeneratedMeasurementData {
  /** The rows per table, `change_log` after the growth to `minimumDatabaseBytes`. */
  readonly counts: MeasurementCounts;
  /** Rows in the trash per table; `change_log` has no trash and is left out. */
  readonly trashed: Readonly<Partial<Record<MeasurementTable, number>>>;
  /** The database size as `page_count` × `page_size`. */
  readonly databaseBytes: number;
  /** How many stored files were written below `filesDir`. */
  readonly files: number;
}

/** The first row's `created_at`; each further row is created a fixed step later. */
const FIRST_CREATED_AT = Date.parse('2026-01-01T08:00:00.000Z');
/** When every trashed row went to the trash; after every `created_at`. */
const TRASHED_AT = Date.parse('2026-11-01T18:00:00.000Z');
/** `change_log` holds the 90 days before `TRASHED_AT` (ADR-0018 §3: "a 90-day state"). */
const CHANGE_LOG_DAYS = 90;
const DAY_MS = 86_400_000;
/** The last verified backup in `device_local`, a day before the data set ends. */
const LAST_BACKUP_AT = TRASHED_AT - DAY_MS;
/** One row in ten goes to the trash (ADR-0018 §3). */
const TRASH_EVERY = 10;
/** Size of each synthetic stored file; R4 (d) and R6 read the database, not the files. */
const FILE_BYTES = 256;
/** `change_log` rows added per transaction while the database grows to its minimum size. */
const GROWTH_BATCH = 10_000;
/** A contact without a Property (spec → F9) every this many contacts. */
const GENERAL_CONTACT_EVERY = 5;

/** The synthetic vocabulary of every text column. */
const WORDS = Object.freeze([
  'Wand',
  'Decke',
  'Boden',
  'Leitung',
  'Rohr',
  'Kabel',
  'Steckdose',
  'Fenster',
  'Tür',
  'Heizung',
  'Fliese',
  'Farbe',
  'Putz',
  'Estrich',
  'Dämmung',
  'neu',
  'alt',
  'geprüft',
  'erneuert',
  'gestrichen',
  'links',
  'rechts',
  'oben',
  'unten',
  'hinter',
  'neben',
  'bis',
  'mit',
  'ohne',
  'und',
  'nach',
  'vor',
  'der',
  'die',
  'das',
  'im',
  'am',
  'Küche',
  'Bad',
  'Flur',
] as const);

/** A trash group: the root row that went to the trash, and when. */
interface Trash {
  readonly groupId: string;
  readonly deletedAt: number;
}

/** A generated row as later tables see it. */
interface GeneratedRow {
  readonly id: string;
  /** The index of the row's Property, or null for a general contact. */
  readonly propertyIndex: number | null;
  readonly trash: Trash | null;
}

/** Where a new row goes: its Property and the trash it inherits from a parent. */
interface Placement {
  readonly propertyIndex: number | null;
  readonly inheritedTrash: Trash | null;
}

/** A row's own columns; its sync fields come from `addRows`. */
type ColumnsOf = (row: {
  readonly index: number;
  readonly createdAt: number;
  readonly id: string;
}) => RawRow;

/** The state of one generation run. */
interface Generation {
  readonly client: Database.Database;
  readonly random: SeededRandom;
  readonly newId: (at: number) => string;
  readonly insert: (table: string, row: RawRow) => void;
  readonly rows: Map<MeasurementTable, readonly GeneratedRow[]>;
  /** The source device's `device_id`, also in every `change_log` entry. */
  readonly deviceId: string;
  readonly createdAtStep: number;
  nextCreatedAt: number;
  /** The rows `change_log` names, round robin; filled once the synced tables are. */
  loggedRows: readonly { readonly table: MeasurementTable; readonly id: string }[];
}

/**
 * Fills `client`'s database – migrated to the app's latest schema and empty – with the synthetic
 * data set and writes its stored files below `options.filesDir`. The rows of the counts go in one
 * transaction; the growth to `minimumDatabaseBytes` follows in transactions of its own.
 *
 * @throws RangeError if a count is no non-negative safe integer, a table has rows but its parent
 *   table none, there are more reminders than documents, or an event would link one row twice.
 */
export function generateMeasurementData(
  client: Database.Database,
  options: MeasurementDataOptions,
): GeneratedMeasurementData {
  const counts = resolveCounts(options.counts ?? {});
  const random = createSeededRandom(options.seed ?? REFERENCE_SEED);
  const generation = startGeneration(client, random, counts);
  client.transaction(() => {
    fillDeviceLocal(generation);
    fillHierarchy(generation, counts);
    fillRecords(generation, counts);
    fillEvents(generation, counts);
    setCoverPhotos(generation);
    generation.loggedRows = MEASUREMENT_TABLES.flatMap((table) =>
      rowsOf(generation, table).map((row) => ({ table, id: row.id })),
    );
    appendChangeLog(generation, 0, counts.change_log);
  })();
  const changeLog = growToMinimumSize(
    generation,
    counts.change_log,
    options.minimumDatabaseBytes ?? REFERENCE_MINIMUM_DATABASE_BYTES,
  );
  const files = writeStoredFiles(generation, options.filesDir);
  return {
    counts: Object.freeze({ ...counts, change_log: changeLog }),
    trashed: trashedCounts(generation),
    databaseBytes: databaseBytes(client),
    files,
  };
}

/** `REFERENCE_COUNTS` with `overrides`, checked as `generateMeasurementData` documents. */
function resolveCounts(overrides: Partial<MeasurementCounts>): MeasurementCounts {
  const counts: MeasurementCounts = { ...REFERENCE_COUNTS, ...overrides };
  for (const table of MEASUREMENT_TABLES) {
    if (!Number.isSafeInteger(counts[table]) || counts[table] < 0) {
      throw new RangeError(`the count of ${table} must be a non-negative safe integer`);
    }
  }
  for (const [table, parent] of PARENT_TABLES) {
    if (counts[table] > 0 && counts[parent] === 0) {
      throw new RangeError(`${table} needs at least one ${parent}`);
    }
  }
  if (counts.reminder > counts.document) {
    throw new RangeError('reminder may not outnumber document: one active reminder per document');
  }
  return counts;
}

/** Each table with the parent table it cannot exist without. */
const PARENT_TABLES: readonly (readonly [MeasurementTable, MeasurementTable])[] = [
  ['floor', 'property'],
  ['room', 'floor'],
  ['wall', 'room'],
  ['photo', 'wall'],
  ['contact', 'property'],
  ['device', 'room'],
  ['material', 'room'],
  ['document', 'room'],
  ['reminder', 'document'],
  ['event', 'room'],
  ['event_photo', 'event'],
  ['event_photo', 'photo'],
  ['event_material', 'event'],
  ['event_material', 'material'],
  ['event_document', 'event'],
  ['event_document', 'document'],
  ['change_log', 'property'],
];

/** A generation run over `client` with cached statements and one `created_at` step per row. */
function startGeneration(
  client: Database.Database,
  random: SeededRandom,
  counts: MeasurementCounts,
): Generation {
  const syncedRows = MEASUREMENT_TABLES.reduce(
    (sum, table) => (table === 'change_log' ? sum : sum + counts[table]),
    0,
  );
  const createdAtStep = Math.max(1, Math.floor((TRASHED_AT - FIRST_CREATED_AT) / (syncedRows + 1)));
  let idTime = FIRST_CREATED_AT;
  const generateId = createUuidV7Generator({
    clock: { now: () => new Date(idTime) },
    randomValues: random.fill,
  });
  const newId = (at: number) => {
    idTime = at;
    return generateId();
  };
  return {
    client,
    random,
    newId,
    insert: createInserter(client),
    rows: new Map(),
    deviceId: newId(FIRST_CREATED_AT),
    createdAtStep,
    nextCreatedAt: FIRST_CREATED_AT,
    loggedRows: [],
  };
}

/** Inserts rows with bound parameters, one prepared statement per table and column list. */
function createInserter(client: Database.Database): (table: string, row: RawRow) => void {
  const statements = new Map<string, Database.Statement>();
  return (table, row) => {
    const columns = Object.keys(row);
    const key = `${table}(${columns.join(',')})`;
    let statement = statements.get(key);
    if (statement === undefined) {
      const placeholders = columns.map(() => '?').join(', ');
      statement = client.prepare(
        `INSERT INTO ${quoted(table)} (${columns.map(quoted).join(', ')}) VALUES (${placeholders})`,
      );
      statements.set(key, statement);
    }
    statement.run(...Object.values(row));
  };
}

/**
 * Template Method for one synced table: places every row (`place`), trashes further rows until a
 * tenth is in the trash (`ownTrashPicks`), then inserts each with its sync fields and `columns`.
 */
function addRows(
  generation: Generation,
  table: MeasurementTable,
  count: number,
  place: (index: number) => Placement,
  columns: ColumnsOf,
): readonly GeneratedRow[] {
  const placements = Array.from({ length: count }, (_, index) => place(index));
  const ownTrash = ownTrashPicks(placements.map(({ inheritedTrash }) => inheritedTrash !== null));
  const rows = placements.map((placement, index): GeneratedRow => {
    const createdAt = generation.nextCreatedAt;
    generation.nextCreatedAt += generation.createdAtStep;
    const id = generation.newId(createdAt);
    const trash =
      placement.inheritedTrash ??
      (ownTrash.has(index) ? { groupId: id, deletedAt: TRASHED_AT } : null);
    generation.insert(table, {
      id,
      created_at: createdAt,
      updated_at: trash?.deletedAt ?? createdAt,
      deleted_at: trash?.deletedAt ?? null,
      trash_group_id: trash?.groupId ?? null,
      ...columns({ index, createdAt, id }),
    });
    return { id, propertyIndex: placement.propertyIndex, trash };
  });
  generation.rows.set(table, rows);
  return rows;
}

/**
 * The rows that go to the trash in a group of their own: spread evenly over the rows whose parent
 * is active, as many as a tenth of the table needs beyond the rows that inherit their trash.
 */
function ownTrashPicks(inherited: readonly boolean[]): ReadonlySet<number> {
  const target = Math.floor(inherited.length / TRASH_EVERY);
  const candidates = inherited.flatMap((isInherited, index) => (isInherited ? [] : [index]));
  const needed = Math.max(0, target - (inherited.length - candidates.length));
  return new Set(
    candidates.filter(
      (_, position) =>
        Math.floor(((position + 1) * needed) / candidates.length) >
        Math.floor((position * needed) / candidates.length),
    ),
  );
}

/** The rows generated for `table`; empty if it has none. */
function rowsOf(generation: Generation, table: MeasurementTable): readonly GeneratedRow[] {
  return generation.rows.get(table) ?? [];
}

/** The `index`-th row of `rows`, round robin. Callers check that `rows` is not empty. */
function roundRobin<T>(rows: readonly T[], index: number): T {
  return rows[index % rows.length] as T;
}

/** The placement below `parent`: its Property and, if it is in the trash, its trash group. */
function below(parent: GeneratedRow): Placement {
  return { propertyIndex: parent.propertyIndex, inheritedTrash: parent.trash };
}

function fillDeviceLocal(generation: Generation): void {
  generation.insert('device_local', { key: 'device_id', value: generation.deviceId });
  generation.insert('device_local', { key: 'last_backup_at', value: String(LAST_BACKUP_AT) });
}

function fillHierarchy(generation: Generation, counts: MeasurementCounts): void {
  const { random } = generation;
  addRows(
    generation,
    'property',
    counts.property,
    (index) => ({ propertyIndex: index, inheritedTrash: null }),
    ({ index }) => ({
      name: `Haus ${index + 1} ${random.words(1, 3)}`,
      address: `Musterweg ${index + 1}\n${String(10_000 + random.int(89_999))} Musterstadt`,
    }),
  );
  const properties = rowsOf(generation, 'property');
  addRows(
    generation,
    'floor',
    counts.floor,
    (index) => below(roundRobin(properties, index)),
    ({ index }) => ({
      property_id: roundRobin(properties, index).id,
      name: `Geschoss ${index + 1}`,
      sort_order: Math.floor(index / properties.length),
    }),
  );
  const floors = rowsOf(generation, 'floor');
  addRows(
    generation,
    'room',
    counts.room,
    (index) => below(roundRobin(floors, index)),
    ({ index }) => ({
      floor_id: roundRobin(floors, index).id,
      name: `Raum ${index + 1} ${random.words(1, 2)}`,
      notes: random.chance(0.5) ? random.words(20, 60) : null,
      sort_order: Math.floor(index / floors.length),
    }),
  );
  const rooms = rowsOf(generation, 'room');
  addRows(
    generation,
    'wall',
    counts.wall,
    (index) => below(roundRobin(rooms, index)),
    ({ index }) => ({
      room_id: roundRobin(rooms, index).id,
      name: `Wand ${index + 1}`,
      width_cm: 100 + random.int(700),
      height_cm: random.chance(0.8) ? 230 + random.int(70) : null,
    }),
  );
  const walls = rowsOf(generation, 'wall');
  addRows(
    generation,
    'photo',
    counts.photo,
    (index) => below(roundRobin(walls, index)),
    ({ index, createdAt, id }) => {
      // Wall w belongs to room w % rooms, as placed above.
      const wallIndex = index % walls.length;
      return {
        property_id: propertyIdOf(generation, roundRobin(walls, index)),
        room_id: roundRobin(rooms, wallIndex).id,
        wall_id: roundRobin(walls, index).id,
        file_path: `photo/${id}.jpg`,
        width_px: 4032,
        height_px: 3024,
        stage: random.pick(BUILDING_STAGES),
        taken_at: createdAt - random.int(30 * DAY_MS),
        note: random.chance(0.3) ? random.words(5, 30) : null,
      };
    },
  );
}

/** The ID of the Property `row` belongs to. */
function propertyIdOf(generation: Generation, row: GeneratedRow): string {
  return roundRobin(rowsOf(generation, 'property'), row.propertyIndex ?? 0).id;
}

function fillRecords(generation: Generation, counts: MeasurementCounts): void {
  const { random } = generation;
  const properties = rowsOf(generation, 'property');
  const rooms = rowsOf(generation, 'room');
  const walls = rowsOf(generation, 'wall');
  const isGeneral = (index: number) => index % GENERAL_CONTACT_EVERY === 0;
  addRows(
    generation,
    'contact',
    counts.contact,
    (index) =>
      isGeneral(index)
        ? { propertyIndex: null, inheritedTrash: null }
        : below(roundRobin(properties, index)),
    ({ index }) => ({
      property_id: isGeneral(index) ? null : roundRobin(properties, index).id,
      name: `Kontakt ${index + 1}`,
      company: random.chance(0.7) ? `Firma ${random.words(1, 3)}` : null,
      trade: random.pick(CONTACT_TRADES),
      phone: `${FICTIONAL_PHONE_PREFIX}${String(random.int(1000)).padStart(3, '0')}`,
      email: `kontakt-${index + 1}@example.com`,
      website: random.chance(0.4) ? `https://example.com/kontakt-${index + 1}` : null,
      note: random.chance(0.4) ? random.words(5, 40) : null,
    }),
  );
  // Only active general contacts are linked: they fit every Property, and none is in the trash.
  const linkableContacts = rowsOf(generation, 'contact').filter(
    (contact) => contact.propertyIndex === null && contact.trash === null,
  );
  const someContactId = (index: number) =>
    linkableContacts.length > 0 && index % 2 === 0 ? roundRobin(linkableContacts, index).id : null;
  addRows(
    generation,
    'device',
    counts.device,
    (index) => below(roundRobin(rooms, index)),
    ({ index }) => ({
      property_id: propertyIdOf(generation, roundRobin(rooms, index)),
      room_id: roundRobin(rooms, index).id,
      contact_id: someContactId(index),
      name: `Gerät ${index + 1} ${random.words(1, 2)}`,
      manufacturer: random.chance(0.8) ? `Hersteller ${random.int(50)}` : null,
      model: random.chance(0.8) ? `Modell ${random.int(1000)}` : null,
      serial_number: random.chance(0.6) ? `SN-${String(random.int(1e9))}` : null,
      installed_at: random.chance(0.7) ? random.day() : null,
      note: random.chance(0.4) ? random.words(5, 40) : null,
    }),
  );
  addRows(
    generation,
    'material',
    counts.material,
    (index) => below(roundRobin(rooms, index)),
    ({ index }) => {
      // Wall r belongs to room r, so a material in room r < walls sits on it.
      const roomIndex = index % rooms.length;
      return {
        room_id: roundRobin(rooms, index).id,
        wall_id: roomIndex < walls.length ? roundRobin(walls, roomIndex).id : null,
        category: random.pick(MATERIAL_CATEGORIES),
        manufacturer: random.chance(0.8) ? `Hersteller ${random.int(50)}` : null,
        product: `Produkt ${random.words(1, 3)}`,
        color_code: random.chance(0.5) ? `RAL ${String(1000 + random.int(8999))}` : null,
        batch: random.chance(0.5) ? `Charge ${random.int(100_000)}` : null,
        quantity: 0.5 + random.int(200) / 4,
        unit: random.pick(['l', 'kg', 'm²', 'Stück'] as const),
        shop: random.chance(0.5) ? `Baumarkt ${random.int(20)}` : null,
        purchased_at: random.chance(0.7) ? random.day() : null,
        label_photo_id: null,
      };
    },
  );
  fillDocuments(generation, counts);
}

function fillDocuments(generation: Generation, counts: MeasurementCounts): void {
  const { random } = generation;
  const rooms = rowsOf(generation, 'room');
  const devices = rowsOf(generation, 'device');
  // Device r sits in room r, so a document in room r < devices may name it.
  const deviceOf = (index: number) => {
    const roomIndex = index % rooms.length;
    return roomIndex < devices.length && index % 3 === 0 ? roundRobin(devices, roomIndex) : null;
  };
  const linkableContacts = rowsOf(generation, 'contact').filter(
    (contact) => contact.propertyIndex === null && contact.trash === null,
  );
  addRows(
    generation,
    'document',
    counts.document,
    (index) => {
      const room = roundRobin(rooms, index);
      return { ...below(room), inheritedTrash: room.trash ?? deviceOf(index)?.trash ?? null };
    },
    ({ index, id }) => {
      const fileType = index % 4 === 0 ? DOCUMENT_FILE_TYPES[0] : DOCUMENT_FILE_TYPES[1];
      return {
        property_id: propertyIdOf(generation, roundRobin(rooms, index)),
        room_id: roundRobin(rooms, index).id,
        device_id: deviceOf(index)?.id ?? null,
        contact_id:
          linkableContacts.length > 0 && index % 2 === 1
            ? roundRobin(linkableContacts, index).id
            : null,
        title: `Beleg ${index + 1} ${random.words(1, 4)}`,
        vendor: random.chance(0.7) ? `Händler ${random.int(200)}` : null,
        date: random.day(),
        amount_cents: random.chance(0.8) ? random.int(500_000) : null,
        currency: 'EUR',
        warranty_until: random.chance(0.3) ? random.day() : null,
        file_path: `document/${id}.${fileType === 'pdf' ? 'pdf' : 'jpg'}`,
        file_type: fileType,
      };
    },
  );
  const documents = rowsOf(generation, 'document');
  addRows(
    generation,
    'reminder',
    counts.reminder,
    // One reminder per document at most, so the active ones never share a document.
    (index) => below(roundRobin(documents, index)),
    ({ index }) => ({
      document_id: roundRobin(documents, index).id,
      remind_at: random.day(),
      done: random.chance(0.3) ? 1 : 0,
    }),
  );
}

function fillEvents(generation: Generation, counts: MeasurementCounts): void {
  const { random } = generation;
  const rooms = rowsOf(generation, 'room');
  const walls = rowsOf(generation, 'wall');
  const linkableContacts = rowsOf(generation, 'contact').filter(
    (contact) => contact.propertyIndex === null && contact.trash === null,
  );
  addRows(
    generation,
    'event',
    counts.event,
    (index) => below(roundRobin(rooms, index)),
    ({ index }) => {
      const roomIndex = index % rooms.length;
      const startedOn = random.day();
      return {
        property_id: propertyIdOf(generation, roundRobin(rooms, index)),
        room_id: roundRobin(rooms, index).id,
        // Wall r belongs to room r.
        wall_id:
          roomIndex < walls.length && index % 2 === 0 ? roundRobin(walls, roomIndex).id : null,
        title: `Ereignis ${index + 1} ${random.words(1, 4)}`,
        kind: random.pick(EVENT_KINDS),
        started_on: startedOn,
        ended_on: random.chance(0.5) ? startedOn : null,
        cost_cents: random.chance(0.6) ? random.int(1_000_000) : null,
        currency: 'EUR',
        contact_id:
          linkableContacts.length > 0 && index % 3 === 0
            ? roundRobin(linkableContacts, index).id
            : null,
        note: random.chance(0.6) ? random.words(10, 80) : null,
      };
    },
  );
  fillEventLinks(generation, 'event_photo', 'photo', counts.event_photo);
  fillEventLinks(generation, 'event_material', 'material', counts.event_material);
  fillEventLinks(generation, 'event_document', 'document', counts.event_document);
}

/**
 * The links of one kind, round robin over the events. Each links a row of the event's Property:
 * an active one while the event is active, any one once it is in the trash. A link is in the trash
 * with its event.
 */
function fillEventLinks(
  generation: Generation,
  table: 'event_photo' | 'event_material' | 'event_document',
  targetTable: 'photo' | 'material' | 'document',
  count: number,
): void {
  const events = rowsOf(generation, 'event');
  const targets = rowsOf(generation, targetTable);
  // The candidates depend only on the event's Property and whether it is in the trash.
  const candidatesByKey = new Map<string, readonly GeneratedRow[]>();
  const candidatesOf = (event: GeneratedRow): readonly GeneratedRow[] => {
    const key = `${String(event.propertyIndex)}:${String(event.trash !== null)}`;
    const cached = candidatesByKey.get(key);
    if (cached !== undefined) return cached;
    const candidates = targets.filter(
      (target) =>
        target.propertyIndex === event.propertyIndex &&
        (event.trash !== null || target.trash === null),
    );
    candidatesByKey.set(key, candidates);
    return candidates;
  };
  const targetOf = (index: number): GeneratedRow => {
    const eventIndex = index % events.length;
    const candidates = candidatesOf(roundRobin(events, index));
    const linkNumber = Math.floor(index / events.length);
    if (linkNumber >= candidates.length) {
      throw new RangeError(`${table}: an event would link one ${targetTable} twice`);
    }
    return candidates[(eventIndex + linkNumber) % candidates.length] as GeneratedRow;
  };
  addRows(
    generation,
    table,
    count,
    (index) => below(roundRobin(events, index)),
    ({ index }) => ({
      event_id: roundRobin(events, index).id,
      [`${targetTable}_id`]: targetOf(index).id,
    }),
  );
}

/** Every active Property gets its first active photo as cover photo (#132). */
function setCoverPhotos(generation: Generation): void {
  const photos = rowsOf(generation, 'photo');
  const update = generation.client.prepare(
    'UPDATE "property" SET "cover_photo_id" = ? WHERE "id" = ?',
  );
  rowsOf(generation, 'property').forEach((property, propertyIndex) => {
    if (property.trash !== null) return;
    const cover = photos.find(
      (photo) => photo.propertyIndex === propertyIndex && photo.trash === null,
    );
    if (cover !== undefined) update.run(cover.id, property.id);
  });
}

/** The columns an `update` entry may name, per table: names only, never values. */
const CHANGED_FIELDS: Readonly<Partial<Record<MeasurementTable, readonly string[]>>> = {
  property: ['name', 'address', 'cover_photo_id'],
  room: ['name', 'notes', 'sort_order'],
  photo: ['note', 'stage', 'wall_id'],
  document: ['title', 'vendor', 'amount_cents', 'warranty_until'],
  event: ['title', 'note', 'ended_on', 'cost_cents'],
};
const DEFAULT_CHANGED_FIELDS: readonly string[] = ['name'];

/**
 * `count` `change_log` entries numbered from `first`, each naming a generated row: four in ten
 * `insert`, five `update` with one to three changed fields, one `delete`, spread over the last
 * `CHANGE_LOG_DAYS` days and not yet synced.
 */
function appendChangeLog(generation: Generation, first: number, count: number): void {
  const { random } = generation;
  const changeLogStart = TRASHED_AT - CHANGE_LOG_DAYS * DAY_MS;
  for (let number = first; number < first + count; number += 1) {
    const { table, id } = roundRobin(generation.loggedRows, number);
    const kind = number % 10;
    const op = kind < 4 ? 'insert' : kind < 9 ? 'update' : 'delete';
    const fields = CHANGED_FIELDS[table] ?? DEFAULT_CHANGED_FIELDS;
    generation.insert('change_log', {
      entity: table,
      entity_id: id,
      op,
      changed_fields:
        op === 'update' ? JSON.stringify(fields.slice(0, 1 + random.int(fields.length))) : null,
      changed_at: changeLogStart + random.int(CHANGE_LOG_DAYS * DAY_MS),
      device_id: generation.deviceId,
      synced_at: null,
    });
  }
}

/**
 * Adds `change_log` entries in batches until the database holds `minimumBytes`; returns the
 * number of entries then.
 *
 * @throws RangeError if the database is too small but there is no row an entry could name.
 */
function growToMinimumSize(generation: Generation, entries: number, minimumBytes: number): number {
  let total = entries;
  while (databaseBytes(generation.client) < minimumBytes) {
    if (generation.loggedRows.length === 0) {
      throw new RangeError('the database can only grow to its minimum size with a property');
    }
    const first = total;
    generation.client.transaction(() => appendChangeLog(generation, first, GROWTH_BATCH))();
    total += GROWTH_BATCH;
  }
  return total;
}

/** The size of `client`'s database as `page_count` × `page_size` (ADR-0018 §3). */
export function databaseBytes(client: Database.Database): number {
  const pageCount = client.pragma('page_count', { simple: true }) as number;
  const pageSize = client.pragma('page_size', { simple: true }) as number;
  return pageCount * pageSize;
}

/** Writes a synthetic file for every photo and document, trashed ones included. */
function writeStoredFiles(generation: Generation, filesDir: string): number {
  const paths = generation.client
    .prepare('SELECT "file_path" FROM "photo" UNION ALL SELECT "file_path" FROM "document"')
    .pluck()
    .all() as string[];
  mkdirSync(join(filesDir, 'photo'), { recursive: true });
  mkdirSync(join(filesDir, 'document'), { recursive: true });
  for (const storedPath of paths) {
    writeFileSync(join(filesDir, storedPath), generation.random.fill(new Uint8Array(FILE_BYTES)), {
      flag: 'wx',
    });
  }
  return paths.length;
}

function trashedCounts(generation: Generation): Partial<Record<MeasurementTable, number>> {
  return Object.fromEntries(
    [...generation.rows].map(([table, rows]) => [
      table,
      rows.filter((row) => row.trash !== null).length,
    ]),
  );
}

/** The seeded random source of one run; never `Math.random`. */
export interface SeededRandom {
  /** A number in [0, 1). */
  next(): number;
  /** A whole number in [0, `bound`). */
  int(bound: number): number;
  /** True with probability `probability`. */
  chance(probability: number): boolean;
  /** One of `values`. */
  pick<T>(values: readonly T[]): T;
  /** `min` to `max` words of the synthetic vocabulary, joined by spaces. */
  words(min: number, max: number): string;
  /** A calendar day `YYYY-MM-DD` from 2015 to 2026. */
  day(): string;
  /** Fills `bytes` in place, as `RandomValues` asks. */
  fill: RandomValues;
}

/** The first day `day()` may return, and how many days it spans. */
const FIRST_DAY = Date.parse('2015-01-01T00:00:00.000Z');
const DAY_SPAN = 12 * 365;

/**
 * A `SeededRandom` over mulberry32, a small 32-bit generator: the same `seed` gives the same
 * sequence on every machine. Not for anything secret.
 */
export function createSeededRandom(seed: number): SeededRandom {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
  const int = (bound: number) => Math.floor(next() * bound);
  const pick = <T>(values: readonly T[]): T => values[int(values.length)] as T;
  return {
    next,
    int,
    chance: (probability) => next() < probability,
    pick,
    words: (min, max) =>
      Array.from({ length: min + int(max - min + 1) }, () => pick(WORDS)).join(' '),
    day: () => new Date(FIRST_DAY + int(DAY_SPAN) * DAY_MS).toISOString().slice(0, 10),
    fill: <T extends Uint8Array>(bytes: T): T => {
      for (let index = 0; index < bytes.length; index += 1) bytes[index] = int(256);
      return bytes;
    },
  };
}
