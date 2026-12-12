/**
 * Test-only: the app's side of a backup round trip on Node, for A-Q-1 (#160): writing the archive
 * of a checked snapshot (B6, B7) and staging an archive into `restore-staging/` (R1–R3), the
 * stand-ins for the app's adapters around home-core's ZIP writer and strict reader, plus hash
 * digests of what a database and a files folder store. Runs on Node only; import it from
 * `*.test.ts`, never from source or `src/index.ts`.
 *
 * Left out, because they are the app's and need no stand-in here: the data lock, the space checks
 * (B5, R1), B8's read-back, the cleanup of the folders (B9, R9) and everything after R7.
 */
import { createHash } from 'node:crypto';
import { closeSync, mkdirSync, openSync, readdirSync, readFileSync, readSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import type Database from 'better-sqlite3';
import type { Result } from '../entities/validation';
import { SQLITE_HEADER_BYTES } from '../backup/checks/header';
import type { BackupErrorDetail } from '../backup/errors';
import { DATABASE_ENTRY, FILES_PREFIX, MANIFEST_ENTRY } from '../backup/format';
import { readBackupManifest, type ManifestVerdict } from '../backup/manifest';
import type { BackupManifestEntry } from '../backup/manifest-types';
import { encodeBackupManifest } from '../backup/manifest-writer';
import type { BackupSnapshot } from '../backup/snapshot';
import type { ReadStagedHeader } from '../backup/staged-backup';
import { planBackupZip } from '../backup/zip/backup-order';
import {
  copyBackupEntries,
  readBackupManifestBytes,
  type BackupEntrySink,
} from '../backup/zip/backup-reader';
import type { ZipByteSource } from '../backup/zip/byte-source';
import { crc32 } from '../backup/zip/crc32';
import type { StoredZipPlan } from '../backup/zip/plan';
import { assembleStoredZip, type TestZipFile } from './stored-zip';
import { quoted } from './upgrade-fixtures';

/** The app the test backups claim to come from; informational only (ADR-0012 §1). */
export const TEST_BACKUP_APP = Object.freeze({ id: 'de.nordbriselabs.wallory', version: '1.0.0' });

/** The staged name of `database.sqlite` in `restore-staging/` (ADR-0012 R2). */
export const STAGED_DATABASE_NAME = 'home.db';

/** Where the staged stored files go in `restore-staging/` (ADR-0012 R2). */
const STAGED_FILES_FOLDER = 'files';

/** What `writeBackupArchive` needs besides the snapshot. */
export interface WriteBackupArchiveOptions {
  /** The folder the snapshot's stored paths are relative to: the source device's `data/files/`. */
  readonly filesDir: string;
  /**
   * The manifest's `schema_version`; by default the snapshot's. A test sets a newer one to stand
   * for a backup of a newer app.
   */
  readonly schemaVersion?: number;
}

/** A written backup archive with its layout, the manifest entry first. */
export interface WrittenBackupArchive {
  readonly bytes: Uint8Array;
  readonly plan: StoredZipPlan;
}

/**
 * B6 and B7 as the app does them for a checked `snapshot`: the SHA-256 and CRC-32 of the working
 * copy and of every present referenced file, the manifest from `encodeBackupManifest`, the layout
 * from `planBackupZip` and the archive in memory, entry by entry.
 */
export function writeBackupArchive(
  snapshot: BackupSnapshot,
  options: WriteBackupArchiveOptions,
): WrittenBackupArchive {
  const entryFiles: TestZipFile[] = [
    { name: DATABASE_ENTRY, data: readFileSync(snapshot.databasePath) },
    ...snapshot.files.map(({ storedPath }) => ({
      name: `${FILES_PREFIX}${storedPath}`,
      data: readFileSync(join(options.filesDir, storedPath)),
    })),
  ];
  const manifest = encodeBackupManifest({
    schemaVersion: options.schemaVersion ?? snapshot.schemaVersion,
    createdAt: snapshot.createdAt,
    app: TEST_BACKUP_APP,
    entries: entryFiles.map(({ name, data }) => ({
      path: name,
      size: data.length,
      sha256: sha256Hex(data),
    })),
    missingFiles: snapshot.missingFiles,
  });
  if (!manifest.ok) throw new Error('the test backup exceeds a cap of format v1');
  const archiveFiles = [{ name: MANIFEST_ENTRY, data: manifest.value }, ...entryFiles];
  const plan = planBackupZip(
    archiveFiles.map(({ name, data }) => ({ name, size: data.length, crc32: crc32(data) })),
  );
  return {
    plan,
    bytes: assembleStoredZip(
      plan,
      archiveFiles.map(({ data }) => data),
    ),
  };
}

/** A backup staged by `stageBackupArchive`. */
export interface StagedBackupArchive {
  /** R1's verdict: the checked manifest and whether R5 will migrate. */
  readonly verdict: ManifestVerdict;
  /** `restore-staging/home.db`. */
  readonly stagedPath: string;
}

/**
 * R1–R3 as the app does them: the manifest's bytes (`readBackupManifestBytes`) and its verdict
 * (`readBackupManifest`), then every entry into `stagingDir` (`copyBackupEntries`), each created
 * new as a regular file and hashed while it is written, then every SHA-256 against the manifest.
 * `stagingDir` must exist and be empty. The first failure ends it; what was staged until then
 * stays for the caller to delete (R9).
 */
export async function stageBackupArchive(
  source: ZipByteSource,
  stagingDir: string,
): Promise<Result<StagedBackupArchive, BackupErrorDetail>> {
  const manifestBytes = await readBackupManifestBytes(source);
  if (!manifestBytes.ok) return manifestBytes;
  const verdict = readBackupManifest(manifestBytes.value, { fileSize: source.size });
  if (!verdict.ok) return verdict;
  const { entries } = verdict.value.manifest;
  const sink = hashingStagingSink(stagingDir);
  const copied = await copyBackupEntries({
    source,
    manifestBytes: manifestBytes.value,
    entries,
    sink,
  });
  if (!copied.ok) return copied;
  // R3: SQLite never opens a file whose digest differs from the manifest's.
  if (!entries.every((entry) => sink.digests.get(entry.path) === entry.sha256)) {
    return { ok: false, error: { code: 'backup-corrupted', reason: 'hash' } };
  }
  return {
    ok: true,
    value: { verdict: verdict.value, stagedPath: join(stagingDir, STAGED_DATABASE_NAME) },
  };
}

/** A sink that also keeps the SHA-256 of every entry it wrote, by manifest path. */
interface HashingSink extends BackupEntrySink {
  readonly digests: ReadonlyMap<string, string>;
}

/**
 * The staging sink of R2: `database.sqlite` → `home.db`, `files/<p>` → `files/<p>`, each created
 * with `wx`, so an existing file or link is never written through; hashes what it writes.
 */
function hashingStagingSink(stagingDir: string): HashingSink {
  const digests = new Map<string, string>();
  return {
    digests,
    async openEntry(entry: BackupManifestEntry) {
      const target = join(stagingDir, stagedName(entry.path));
      mkdirSync(dirname(target), { recursive: true });
      const handle = await open(target, 'wx');
      const hash = createHash('sha256');
      return {
        async write(chunk) {
          hash.update(chunk);
          await handle.write(chunk);
        },
        async close() {
          await handle.close();
          digests.set(entry.path, hash.digest('hex'));
        },
      };
    },
  };
}

/** The staged name of an entry path of a checked manifest. */
function stagedName(entryPath: string): string {
  return entryPath === DATABASE_ENTRY
    ? STAGED_DATABASE_NAME
    : join(STAGED_FILES_FOLDER, entryPath.slice(FILES_PREFIX.length));
}

/** The `ReadStagedHeader` port on Node: the first bytes of the closed file, fewer if shorter. */
export const readNodeStagedHeader: ReadStagedHeader = (path) => {
  const header = new Uint8Array(SQLITE_HEADER_BYTES);
  const descriptor = openSync(path, 'r');
  try {
    return Promise.resolve(header.subarray(0, readSync(descriptor, header, 0, header.length, 0)));
  } finally {
    closeSync(descriptor);
  }
};

/** The columns of a table by table name, each list in `cid` order. */
export type TableColumns = Readonly<Record<string, readonly string[]>>;

/**
 * The columns of every table of `client`'s database, `sqlite_sequence` and `schema_migration`
 * included, by table name.
 */
export function tableColumns(client: Database.Database): TableColumns {
  const tables = client
    .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name")
    .pluck()
    .all() as string[];
  return Object.fromEntries(
    tables.map((table) => [
      table,
      client.prepare('SELECT name FROM pragma_table_info(?) ORDER BY cid').pluck().all(table),
    ]),
  ) as TableColumns;
}

/**
 * The SHA-256 of each table in `columns` – by default every table of `client`'s database with all
 * its columns – by table name. A table's digest covers every row with the storage type (`typeof`)
 * and value of each of its listed columns, in an order of its own, so it ignores row order and
 * rowids but not a value that reads equal while its type changed (`1` vs `1.0`, ADR-0012 R6).
 * Passing the columns of an older database compares only what that one stored, so a column a
 * later migration added does not count. Throws if a listed table or column is missing.
 */
export function tableDigests(
  client: Database.Database,
  columns: TableColumns = tableColumns(client),
): Readonly<Record<string, string>> {
  return Object.fromEntries(
    Object.entries(columns).map(([table, names]) => [table, tableDigest(client, table, names)]),
  );
}

/** The digest of one table over `columns`, as `tableDigests` describes it. */
function tableDigest(client: Database.Database, table: string, columns: readonly string[]): string {
  const selectList = columns
    .flatMap((column) => [`typeof(${quoted(column)})`, quoted(column)])
    .join(', ');
  const rows = client
    .prepare(`SELECT ${selectList} FROM ${quoted(table)}`)
    .raw()
    .all()
    .map((row) => JSON.stringify(row))
    .sort();
  return sha256Hex(new TextEncoder().encode(JSON.stringify([columns, rows])));
}

/** The SHA-256 of every regular file below `dir`, by its path relative to `dir` with `/`. */
export function fileDigests(dir: string): Readonly<Record<string, string>> {
  const digests: Record<string, string> = {};
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    digests[relative(dir, path).split(sep).join('/')] = sha256Hex(readFileSync(path));
  }
  return digests;
}

/** The SHA-256 of `data`, lowercase hex, as the manifest writes it. */
export function sha256Hex(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}
