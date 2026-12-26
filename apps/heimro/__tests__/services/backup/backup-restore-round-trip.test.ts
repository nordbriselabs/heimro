// A whole round trip as the app is wired for the device (#369): the manual backup and the restore, over
// real files and real SQLite in a temp folder (`test-support/node-expo-platform.ts`). Every row and
// every file is compared. The data are the golden backups of home-core, which hold every entity, the
// trash included. Only the platform modules are replaced. Synthetic data.
import { afterAll, afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { sql } from 'drizzle-orm';

import type { LiveRestoreRequest } from '../../../services/backup/expo-restore';
import type { RestoreSource } from '../../../services/backup/restore-swap';
import { heldDatabase } from '../../../services/database/live-database-slot';
import { craftBackup } from '../../../test-support/crafted-backup';
import {
  makeFolder,
  readBytesOf,
  removeTree,
  writeBytes,
  type NodeContainer,
} from '../../../test-support/node-expo-platform';
import { storedZipWithManifest } from '../../../test-support/stored-zip';

type Platform = typeof import('../../../test-support/node-expo-platform');

/** The container of the tests; the module mocks below read it on every call. */
const mockCurrent: { container: NodeContainer | null } = { container: null };

jest.mock('expo', () => {
  const actual = jest.requireActual<typeof import('expo')>('expo');
  return {
    ...actual,
    requireNativeModule: (name: string) => {
      if (name !== 'StoredFileStat' && name !== 'BackupExclusion') {
        return actual.requireNativeModule(name);
      }
      const platform = jest.requireActual<Platform>('../../../test-support/node-expo-platform');
      if (mockCurrent.container === null) throw new Error('test: no container');
      const native = platform.createNodeNativeModules(mockCurrent.container)(name);
      return { ...(native as object), countJavaScriptRuntimes: () => 1 };
    },
  };
});
jest.mock('expo-file-system', () => {
  const platform = jest.requireActual<Platform>('../../../test-support/node-expo-platform');
  mockCurrent.container ??= platform.createNodeContainer();
  return platform.createNodeFileSystem(mockCurrent.container);
});
jest.mock('expo-sqlite', () => {
  const platform = jest.requireActual<Platform>('../../../test-support/node-expo-platform');
  mockCurrent.container ??= platform.createNodeContainer();
  return platform.createNodeSqlite(mockCurrent.container);
});
jest.mock('expo-crypto', () => ({
  getRandomValues: (array: Uint8Array) => array.fill(0x5a),
}));
jest.mock('expo-constants', () => ({
  __esModule: true,
  default: { expoConfig: { version: '1.4.0' } },
}));

const { runLiveRestore } = jest.requireActual<
  typeof import('../../../services/backup/expo-restore')
>('../../../services/backup/expo-restore');
const { createLiveManualBackup } = jest.requireActual<
  typeof import('../../../services/backup/expo-manual-backup')
>('../../../services/backup/expo-manual-backup');
const { copyLiveSafetyBackup } = jest.requireActual<
  typeof import('../../../services/backup/expo-safety-backup-copy')
>('../../../services/backup/expo-safety-backup-copy');
const { startLiveDatabase } = jest.requireActual<
  typeof import('../../../services/database/live-database')
>('../../../services/database/live-database');
const { File, FileMode } =
  jest.requireMock<ReturnType<Platform['createNodeFileSystem']>>('expo-file-system');
const { openDatabaseSync } =
  jest.requireMock<ReturnType<Platform['createNodeSqlite']>>('expo-sqlite');
const { readdirSync } = jest.requireActual<{ readdirSync(path: string): string[] }>('node:fs');

declare const __dirname: string;
const GOLDEN_FOLDER = `${__dirname}/../../../../../packages/home-core/src/backup/golden`;
/** The schema versions with a golden backup, oldest first; the last is this app's (home-core). */
const GOLDEN_VERSIONS = readdirSync(GOLDEN_FOLDER)
  .flatMap((name) => /^format-v1-schema-v([0-9]+)[.]zip$/.exec(name)?.[1] ?? [])
  .map(Number)
  .sort((a, b) => a - b);
const LATEST = GOLDEN_VERSIONS.at(-1) ?? 0;
const golden = (version: number): Uint8Array =>
  readBytesOf(`${GOLDEN_FOLDER}/format-v1-schema-v${version}.zip`);

function container(): NodeContainer {
  if (mockCurrent.container === null) throw new Error('test: no container');
  return mockCurrent.container;
}

const inDocuments = (path: string): string => `${container().documents}/${path}`;
const bytesOf = (text: string): Uint8Array => Uint8Array.from(text, (char) => char.charCodeAt(0));

/** Creates `path` below `root`, and the folders above it that are missing. */
function addFile(root: string, path: string, bytes: Uint8Array): void {
  const names = path.split('/');
  for (let depth = 1; depth < names.length; depth += 1) {
    const parent = `${root}/${names.slice(0, depth).join('/')}`;
    if (!isFolder(parent)) makeFolder(parent);
  }
  writeBytes(`${root}/${path}`, bytes);
}

function isFolder(path: string): boolean {
  try {
    readdirSync(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * The entries of a stored ZIP by name, read here from its local headers alone and not with the reader
 * under test.
 */
function entriesOf(zip: Uint8Array): Map<string, Uint8Array> {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.length);
  const entries = new Map<string, Uint8Array>();
  let at = 0;
  while (view.getUint32(at, true) === 0x04034b50) {
    const nameAt = at + 30;
    const dataAt = nameAt + view.getUint16(at + 26, true) + view.getUint16(at + 28, true);
    const name = String.fromCharCode(
      ...zip.subarray(nameAt, nameAt + view.getUint16(at + 26, true)),
    );
    const end = dataAt + view.getUint32(at + 18, true);
    entries.set(name, zip.slice(dataAt, end));
    at = end;
  }
  return entries;
}

/** The entry `name` of a backup. */
function entryOf(zip: Uint8Array, name: string): Uint8Array {
  const data = entriesOf(zip).get(name);
  if (data === undefined) throw new Error(`test: no entry ${name}`);
  return data;
}

/** The stored files of a backup by their path below `files/`. */
const filesIn = (zip: Uint8Array): Map<string, Uint8Array> =>
  new Map(
    [...entriesOf(zip)].flatMap(([name, data]) =>
      name.startsWith('files/') ? [[name.slice('files/'.length), data] as const] : [],
    ),
  );

/** The columns of every table by its name. */
type Columns = Readonly<Record<string, readonly string[]>>;
/** Every row of every table, in stored order, each value as an SQL literal: `12.0` is not `12`. */
type Rows = Readonly<Record<string, readonly Readonly<Record<string, string>>[]>>;

interface Stored {
  readonly columns: Columns;
  readonly rows: Rows;
}

const quoted = (name: string): string => `"${name}"`;

/** Reads the database `name` in `folder` on a connection of its own; `only` limits what is read. */
async function readStored(folder: string, name: string, only?: Columns): Promise<Stored> {
  const client = openDatabaseSync(name, undefined, folder);
  const all = async <Row>(source: string) => (await client.getAllAsync(source)) as Row[];
  try {
    const columns: Record<string, readonly string[]> = {};
    const rows: Record<string, Readonly<Record<string, string>>[]> = {};
    const tables =
      only === undefined
        ? (
            await all<{ name: string }>(
              "SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name",
            )
          ).map((table) => table.name)
        : Object.keys(only);
    for (const table of tables) {
      const names =
        only?.[table] ??
        (await all<{ name: string }>(`PRAGMA table_info(${quoted(table)})`)).map(
          (column) => column.name,
        );
      const values = names.map((column) => `quote("t".${quoted(column)}) AS ${quoted(column)}`);
      columns[table] = names;
      rows[table] = await all(
        `SELECT ${values.join(', ')} FROM ${quoted(table)} AS "t" ORDER BY "t".rowid`,
      );
    }
    return { columns, rows };
  } finally {
    client.closeSync();
  }
}

const readLive = (only?: Columns): Promise<Stored> =>
  readStored(inDocuments('data'), 'home.db', only);

/** The database in a backup, opened as a copy outside the app's folders. */
async function readDatabaseIn(zip: Uint8Array): Promise<Stored> {
  const folder = `${container().root}/unpacked`;
  makeFolder(folder);
  try {
    writeBytes(`${folder}/database.sqlite`, entryOf(zip, 'database.sqlite'));
    return await readStored(folder, 'database.sqlite');
  } finally {
    removeTree(folder);
  }
}

/** `rows` without the tables in `names`. */
const without = (rows: Rows, ...names: string[]): Rows =>
  Object.fromEntries(Object.entries(rows).filter(([table]) => !names.includes(table)));

/** Every file below the folder `path` of the document directory, with its bytes. */
function filesBelow(path: string): Map<string, Uint8Array> {
  const prefix = `${path}/`;
  return new Map(
    container()
      .documentEntries()
      .filter((entry) => entry.startsWith(prefix) && !isFolder(inDocuments(entry)))
      .map((entry) => [entry.slice(prefix.length), readBytesOf(inDocuments(entry))]),
  );
}

/** What the user has on the device: every row of every table and every stored file. */
const readDevice = async () => ({
  rows: (await readLive()).rows,
  files: filesBelow('data/files'),
});

/** Runs `statement` on the live database. */
function execute(statement: ReturnType<typeof sql>): void {
  const connection = heldDatabase()?.connection;
  if (connection == null) throw new Error('test: no connection');
  connection.database.all(statement);
}

function start(): void {
  startLiveDatabase();
  expect(heldDatabase()?.status.kind).toBe('ready');
}

/** The process ends: connections close, and nothing in memory is left. */
function endApp(): void {
  for (const close of [...container().connections]) close();
  container().latchHeld = false;
  globalThis.__nordbriseWalloryLiveDatabase = undefined;
  globalThis.__nordbriseWalloryDataLock = undefined;
  globalThis.__nordbriseHeimroDataAccess = undefined;
  globalThis.__nordbriseHeimroFileSaveGuard = undefined;
  globalThis.__nordbriseHeimroRestoreRecovery = undefined;
  globalThis.__nordbriseHeimroStuckCheck = undefined;
}

/** Starts the app on the data of the newest golden backup, put in place without a restore. */
function startWithData(): void {
  addFile(container().documents, 'data/home.db', entryOf(golden(LATEST), 'database.sqlite'));
  for (const [path, data] of filesIn(golden(LATEST))) {
    addFile(inDocuments('data'), `files/${path}`, data);
  }
  start();
}

/** Makes a manual backup as the backup screen does, and returns its ZIP. */
async function backUp(): Promise<Uint8Array> {
  const outcome = await createLiveManualBackup({
    signal: { aborted: false },
    onPhase: () => undefined,
    onStuck: () => undefined,
    ask: () => {
      throw new Error('test: no dialog expected');
    },
  });
  if (outcome.status !== 'created') throw new Error(`test: ended ${JSON.stringify(outcome)}`);
  return readBytesOf(outcome.backup.zipPath);
}

/** The user edits, adds, trashes, brings back and deletes rows, and the same for files. */
function changeData(): void {
  execute(sql`UPDATE property SET name = 'Changed since' WHERE id = 'property-1'`);
  execute(
    sql`INSERT INTO property (id, name, created_at, updated_at) VALUES ('property-new', 'Added since', 2, 2)`,
  );
  execute(
    sql`INSERT INTO photo (id, property_id, file_path, width_px, height_px, stage, taken_at, created_at, updated_at) VALUES ('photo-new', 'property-new', 'photo/new.jpg', 4, 3, 'shell', 2, 2, 2)`,
  );
  execute(
    sql`UPDATE contact SET deleted_at = 3, updated_at = 3, trash_group_id = id WHERE id = 'contact-general'`,
  );
  execute(
    sql`UPDATE photo SET deleted_at = NULL, trash_group_id = NULL WHERE id = 'photo-trashed'`,
  );
  execute(sql`DELETE FROM reminder`);
  execute(sql`DELETE FROM change_log`);
  addFile(inDocuments('data/files'), 'photo/new.jpg', bytesOf('added since'));
  removeTree(inDocuments('data/files/photo/wall.jpg'));
  addFile(inDocuments('data/files'), 'photo/wall.jpg', bytesOf('replaced since'));
  removeTree(inDocuments('data/files/document/invoice.pdf'));
}

/** Restores `zip` as the restore screen does: from a copy in the cache. */
async function restore(zip: Uint8Array, source: RestoreSource = 'other') {
  const picked = `${container().caches}/picked.zip`;
  writeBytes(picked, zip);
  const request: LiveRestoreRequest = {
    picked: { open: () => new File(`file://${picked}`).open(FileMode.ReadOnly) as never },
    source,
    signal: new AbortController().signal,
    questions: {
      'no-handle': () => Promise.resolve(false),
      unreadable: () => Promise.resolve(false),
    },
    onWaitingForSave: () => undefined,
    onProgress: () => undefined,
    onCommitting: () => undefined,
    onStuck: () => undefined,
  };
  try {
    return (await runLiveRestore(request)).outcome;
  } finally {
    removeTree(picked);
  }
}

const safetyZip = (): Uint8Array => readBytesOf(inDocuments('backups/safety/safety.zip'));

/** Every line the app logged. */
let logged: unknown[][];

beforeEach(() => {
  logged = [];
  for (const method of ['warn', 'error'] as const) {
    jest.spyOn(console, method).mockImplementation((...line: unknown[]) => void logged.push(line));
  }
});

afterEach(() => {
  endApp();
  container().excluded.length = 0;
  for (const name of container().documentEntries()) {
    if (!name.includes('/')) removeTree(inDocuments(name));
  }
  for (const name of container().cacheEntries()) {
    if (!name.includes('/')) removeTree(`${container().caches}/${name}`);
  }
  jest.restoreAllMocks();
});

afterAll(() => container().remove());

describe('a backup and its restore', () => {
  it('starts from data in every table, in the trash too, at the schema of this app', async () => {
    startWithData();

    const { rows, files } = await readDevice();

    // `setting` has no writer yet, so home-core's data hold none.
    const empty = Object.keys(rows).filter((table) => rows[table]?.length === 0);
    expect(empty.filter((table) => table !== 'setting')).toEqual([]);
    expect(rows.photo?.filter((row) => row.deleted_at !== 'NULL')).toHaveLength(1);
    expect(rows.schema_migration?.at(-1)?.version).toBe(String(LATEST));
    expect([...files.keys()]).toContain('photo/trashed.jpg');
  });

  it('brings back every row and every file as they were at the backup', async () => {
    startWithData();
    const atBackup = await readDevice();
    const zip = await backUp();
    changeData();
    const changed = await readDevice();
    for (const table of ['property', 'photo', 'contact', 'reminder', 'change_log']) {
      expect(changed.rows[table]).not.toEqual(atBackup.rows[table]);
    }
    expect(changed.files).not.toEqual(atBackup.files);
    // Stored after the backup was made, so only the device has it.
    expect(changed.rows.device_local).not.toEqual(atBackup.rows.device_local);

    expect(await restore(zip)).toMatchObject({ status: 'restored', missingFiles: 1 });

    const expected = {
      // ADR-0012 §4, R7: `device_local` stays the one of the device.
      rows: { ...atBackup.rows, device_local: changed.rows.device_local },
      files: atBackup.files,
    };
    expect(await readDevice()).toEqual(expected);
    expect(logged).toEqual([]);

    endApp();
    start();
    expect(await readDevice()).toEqual(expected);
  });

  it('keeps the replaced data in safety.zip, which can be restored itself', async () => {
    startWithData();
    const atBackup = await readDevice();
    const zip = await backUp();
    changeData();
    const replaced = await readDevice();

    expect((await restore(zip)).status).toBe('restored');

    const safety = safetyZip();
    expect((await readDatabaseIn(safety)).rows).toEqual(replaced.rows);
    expect(filesIn(safety)).toEqual(replaced.files);

    // As the screen does it: from the verified copy (ADR-0044).
    const copy = await copyLiveSafetyBackup('safety', { aborted: false });
    if (copy === null) throw new Error('test: no copy');
    const outcome = await restore(readBytesOf(copy), 'safety-zip');

    // The invoice deleted since, and the file that was missing from the start.
    expect(outcome).toMatchObject({ status: 'restored', missingFiles: 2 });
    expect(await readDevice()).toEqual(replaced);
    // Now safety.zip holds the data of the backup, and the one restored from is kept (ADR-0055 §4).
    expect(filesIn(safetyZip())).toEqual(atBackup.files);
    const kept = [...filesBelow('backups/safety')].filter(([name]) => name.startsWith('kept-'));
    expect(kept.map(([, bytes]) => bytes)).toEqual([safety]);
    expect(logged).toEqual([]);
  });

  it.each(GOLDEN_VERSIONS.filter((version) => version !== LATEST))(
    'migrates a backup of the older schema version %i and keeps every row and file of it',
    async (version) => {
      start();
      execute(
        sql`INSERT INTO property (id, name, created_at, updated_at) VALUES ('property-live', 'Live', 1, 1)`,
      );
      const before = await readDevice();
      const zip = golden(version);
      const backup = await readDatabaseIn(zip);
      expect(backup.rows.schema_migration?.at(-1)?.version).toBe(String(version));

      expect((await restore(zip)).status).toBe('restored');

      const changedOnPurpose = ['device_local', 'schema_migration'];
      // The columns the backup has; a migration only adds to them.
      const restored = await readLive(backup.columns);
      expect(without(restored.rows, ...changedOnPurpose)).toEqual(
        without(backup.rows, ...changedOnPurpose),
      );
      expect(restored.rows.device_local).toEqual(before.rows.device_local);
      expect(restored.rows.device_local).not.toEqual(backup.rows.device_local);
      const history = restored.rows.schema_migration ?? [];
      const appliedBefore = backup.rows.schema_migration ?? [];
      expect(history.slice(0, appliedBefore.length)).toEqual(appliedBefore);
      expect(history.slice(appliedBefore.length).map((row) => Number(row.version))).toEqual(
        Array.from({ length: LATEST - version }, (_, index) => version + 1 + index),
      );
      expect((await readLive()).columns).toEqual((await readDatabaseIn(golden(LATEST))).columns);
      expect(filesBelow('data/files')).toEqual(filesIn(zip));
      expect((await readDatabaseIn(safetyZip())).rows).toEqual(before.rows);
    },
  );
});

describe('a backup that cannot be restored', () => {
  /** The newest golden backup, written anew with fitting digests. */
  const rewritten = (
    schemaVersion: number,
    database = (bytes: Uint8Array): Uint8Array => bytes,
  ): Uint8Array =>
    craftBackup(
      [...entriesOf(golden(LATEST))].flatMap(([name, data]) => {
        if (name === 'manifest.json') return [];
        return [{ name, data: name === 'database.sqlite' ? database(data) : data }];
      }),
      { schemaVersion, missingFiles: ['document/missing.pdf'] },
    );

  /** Changes the first byte of the last stored file. */
  function withChangedFile(): Uint8Array {
    const zip = golden(LATEST);
    const last = [...filesIn(zip).values()].at(-1);
    if (last === undefined) throw new Error('test: no file');
    const isAt = (start: number): boolean =>
      last.every((byte, index) => zip[start + index] === byte);
    const at = zip.findIndex((_, start) => isAt(start));
    zip[at] = (zip[at] ?? 0) ^ 0xff;
    return zip;
  }

  /** Overwrites the pages after the first one, so only the checks of the database find it. */
  const withDamagedPages = (bytes: Uint8Array): Uint8Array => bytes.fill(0xa5, 4096);

  const text = (manifest: object): Uint8Array => storedZipWithManifest(JSON.stringify(manifest));

  const refused: [string, () => Uint8Array, string][] = [
    ['damaged: a byte of a file changed', withChangedFile, 'backup-corrupted'],
    ['damaged: its end is cut off', () => golden(LATEST).slice(0, -5_000), 'backup-corrupted'],
    [
      'damaged: pages of its database, with fitting digests',
      () => rewritten(LATEST, withDamagedPages),
      'backup-corrupted',
    ],
    ['foreign: no ZIP', () => bytesOf('a synthetic text file'), 'backup-not-recognized'],
    [
      'foreign: a ZIP of another app',
      () => text({ format: 'synthetic-other-app', format_version: 1 }),
      'backup-not-recognized',
    ],
    ['newer: its schema', () => rewritten(LATEST + 1), 'backup-newer'],
    [
      'newer: its format',
      () => text({ format: 'nordbrise-home-backup', format_version: 2 }),
      'backup-newer',
    ],
  ];

  /** The app with a manual and a safety backup next to its data; every file with its bytes. */
  async function arrange() {
    startWithData();
    await backUp();
    addFile(container().documents, 'backups/safety/safety.zip', golden(LATEST));
    return everything();
  }

  /** One character per byte: Jest compares arrays of this size slowly. */
  const asText = (bytes: Uint8Array): string =>
    Array.from(bytes, (byte) => String.fromCharCode(byte)).join('');

  const everything = () => ({
    entries: container().documentEntries(),
    files: new Map(
      container()
        .documentEntries()
        .filter((entry) => !isFolder(inDocuments(entry)))
        .map((entry) => [entry, asText(readBytesOf(inDocuments(entry)))]),
    ),
  });

  it.each(refused)('changes no file of the app: %s', async (_case, build, code) => {
    const before = await arrange();
    container().changes.length = 0;

    const outcome = await restore(build());

    expect(outcome).toMatchObject({ status: 'failed', step: 'R1-R7', failure: { code } });
    expect(everything()).toEqual(before);
    // Not even for a moment: only names that were not there before were written or deleted.
    const touched = container().changes.filter((path) =>
      before.entries.some((entry) => inDocuments(entry) === path),
    );
    expect(touched).toEqual([]);
  });

  it('is restored when nothing in it was changed, so the cases above fail for their reason', async () => {
    startWithData();

    expect((await restore(rewritten(LATEST))).status).toBe('restored');
  });
});
