/**
 * Reader of manifest format v1 (ADR-0012, section 1): the Zod schema with a cap on every string
 * and array, then the structural rules a schema cannot express. Pure; it never sees the archive.
 */

import * as z from 'zod/mini';
import type { Result } from '../entities/validation';
import type { BackupCorruptedReason } from './errors';
import {
  APP_ID_MAX_LENGTH,
  APP_VERSION_MAX_LENGTH,
  BACKUP_FORMAT,
  DATABASE_ENTRY,
  ENTRY_PATH_MAX_LENGTH,
  FILES_PREFIX,
  MAX_ENTRIES,
  MAX_MISSING_FILES,
  SHA256_PATTERN,
  STORED_FILE_PATH_MAX_BYTES,
  TIMESTAMP_LIMIT,
} from './format';
import type { BackupManifest, BackupManifestEntry } from './manifest-types';
import { isStoredFilePath } from './path-rule';
import { NameRegister } from './zip/entry-name';

const V1 = 1;

/**
 * A string of `min` to `max` characters. Zod 4 counts Unicode code points here, not UTF-16 code
 * units, so an emoji counts once; `manifest-v1.test.ts` pins that, so a Zod upgrade cannot
 * tighten the permanent v1 caps unnoticed.
 */
const boundedString = (min: number, max: number) =>
  z.string().check(z.minLength(min), z.maxLength(max));

/**
 * A path of at most `max` characters. Only capped here; the path rule decides what is valid, so an
 * empty or malformed path fails with the reason `path`.
 */
const cappedPath = (max: number) => z.string().check(z.maxLength(max));

const entrySchema = z.object({
  path: cappedPath(ENTRY_PATH_MAX_LENGTH),
  size: z.int().check(z.gte(0)),
  sha256: z.string().check(z.regex(SHA256_PATTERN)),
});

/** A missing file: a stored file path, only capped here like an entry path. */
const missingFileSchema = cappedPath(STORED_FILE_PATH_MAX_BYTES);

/**
 * The v1 manifest without its two large arrays. `z.object` strips unknown fields everywhere, so a
 * field added later that an older reader may ignore is ignored; `z.int()` accepts safe integers
 * only.
 *
 * `entries` and `missing_files` are left out on purpose: Zod collects every issue of an array's
 * elements and copies them into the parent with a spread, which overflows the stack for tens of
 * thousands of bad elements. `readManifestV1` checks those arrays element by element instead and
 * stops at the first bad one.
 *
 * A v1 manifest is judged by v1 rules only. A newer app may add v1 fields, but never remove,
 * retype or re-cap one: a change an older reader would get wrong needs a new `format_version`
 * (ADR-0012, section 1).
 */
const manifestV1HeaderSchema = z.object({
  format: z.literal(BACKUP_FORMAT),
  format_version: z.literal(V1),
  schema_version: z.int().check(z.gte(0)),
  app: z.object({
    id: boundedString(1, APP_ID_MAX_LENGTH),
    version: boundedString(1, APP_VERSION_MAX_LENGTH),
  }),
  created_at: z.int().check(z.gte(-TIMESTAMP_LIMIT), z.lte(TIMESTAMP_LIMIT)),
});

type ManifestV1Header = z.infer<typeof manifestV1HeaderSchema>;

/** The parts of a v1 manifest that passed the schema. */
interface ManifestV1 {
  readonly header: ManifestV1Header;
  readonly entries: readonly BackupManifestEntry[];
  readonly missingFiles: readonly string[];
}

/**
 * Reads a parsed v1 manifest. `fileSize` is the size of the picked backup file in bytes; the
 * entries must fit into it. On failure, only the reason comes back – never a Zod issue, which
 * could quote a value from the file.
 */
export function readManifestV1(
  json: unknown,
  fileSize: number,
): Result<BackupManifest, BackupCorruptedReason> {
  if (exceedsArrayCaps(json)) return { ok: false, error: 'manifest' };
  const manifest = parseManifestV1(json);
  if (manifest === null) return { ok: false, error: 'manifest' };

  const failure =
    checkEntryPaths(manifest.entries) ??
    checkMissingFiles(manifest.missingFiles, manifest.entries) ??
    checkSizes(manifest.entries, fileSize);
  if (failure !== null) return { ok: false, error: failure };
  return { ok: true, value: toBackupManifest(manifest) };
}

/** The manifest's fields checked against the v1 schema, or `null` at the first that fails. */
function parseManifestV1(json: unknown): ManifestV1 | null {
  const header = safeParse(manifestV1HeaderSchema, json);
  if (header === null) return null;
  const entries = parseEach(field(json, 'entries'), entrySchema);
  if (entries === null || entries.length === 0) return null;
  const missingFiles = parseEach(field(json, 'missing_files'), missingFileSchema);
  if (missingFiles === null) return null;
  return { header, entries, missingFiles };
}

/** The value of `key` in `json`, or `undefined` if `json` is no object or lacks the key. */
function field(json: unknown, key: string): unknown {
  if (typeof json !== 'object' || json === null) return undefined;
  return Reflect.get(json, key) as unknown;
}

/**
 * Every element of `items` parsed by `schema`, or `null` if `items` is no array or an element
 * fails. Stops at the first failure, so no issues pile up however many elements are bad.
 */
function parseEach<T>(items: unknown, schema: z.ZodMiniType<T>): T[] | null {
  if (!Array.isArray(items)) return null;
  const parsed: T[] = [];
  for (const item of items) {
    const value = safeParse(schema, item);
    if (value === null) return null;
    parsed.push(value);
  }
  return parsed;
}

/**
 * `schema.safeParse` without throwing for bad input: a `RangeError` (a stack overflow on input we
 * did not foresee) counts as a failed parse. Anything else is a bug and is rethrown.
 */
function safeParse<T>(schema: z.ZodMiniType<T>, value: unknown): T | null {
  try {
    const result = schema.safeParse(value);
    return result.success ? result.data : null;
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
}

/**
 * Whether `entries` or `missing_files` is an array longer than its cap. Checked before anything
 * else, so a 16 MiB manifest of millions of `{}` is rejected without reading one element. Anything
 * that is not an array is left to the element checks, which reject it.
 */
function exceedsArrayCaps(json: unknown): boolean {
  const entries = field(json, 'entries');
  const missingFiles = field(json, 'missing_files');
  return (
    (Array.isArray(entries) && entries.length > MAX_ENTRIES) ||
    (Array.isArray(missingFiles) && missingFiles.length > MAX_MISSING_FILES)
  );
}

/**
 * `database.sqlite` comes first and only there; every other path is `files/` plus a valid stored
 * file path, and no path clashes with another by the ZIP writer's rules (`NameRegister`): none
 * repeats, none equals another after lower-casing (reason `manifest`), and none is a file and a
 * folder at once (`files/a` and `files/a/b`, reason `path`). So R1 rejects a manifest the writer
 * could not have written.
 *
 * The file-and-folder check covers entries only, which are all present files: such a backup
 * fails R2 anyway, so rejecting it early restores no fewer backups. Missing files are never part
 * of it (`checkMissingFiles`): a restore never creates them, so a backup where one lies below
 * another file restores today, and rejecting it would tighten the permanent v1 rules (decision of
 * the `architect` on #57).
 */
function checkEntryPaths(entries: readonly BackupManifestEntry[]): BackupCorruptedReason | null {
  const databaseOnlyFirst = entries.every(
    (entry, index) => (entry.path === DATABASE_ENTRY) === (index === 0),
  );
  if (!databaseOnlyFirst) return 'manifest';

  const names = new NameRegister();
  for (const { path } of entries.slice(1)) {
    if (!path.startsWith(FILES_PREFIX) || !isStoredFilePath(path.slice(FILES_PREFIX.length))) {
      return 'path';
    }
    const clash = names.clashOf(path);
    if (clash === 'fileFolderClash') return 'path';
    if (clash !== null) return 'manifest';
    names.add(path);
  }
  return null;
}

/** Every missing file is a valid stored file path, listed once and not also an entry. */
function checkMissingFiles(
  missingFiles: readonly string[],
  entries: readonly BackupManifestEntry[],
): BackupCorruptedReason | null {
  const entryPaths = new Set(entries.map((entry) => entry.path));
  const seen = new Set<string>();
  for (const path of missingFiles) {
    if (!isStoredFilePath(path)) return 'path';
    if (seen.has(path) || entryPaths.has(FILES_PREFIX + path)) return 'manifest';
    seen.add(path);
  }
  return null;
}

/**
 * The entries fit into the picked file. Counts down a budget instead of summing, so no sum ever
 * leaves the safe integer range, and stops at the first entry that does not fit.
 */
function checkSizes(
  entries: readonly BackupManifestEntry[],
  fileSize: number,
): BackupCorruptedReason | null {
  let remaining = fileSize;
  for (const { size } of entries) {
    if (size > remaining) return 'size';
    remaining -= size;
  }
  return null;
}

/** Copies the checked manifest into the camelCase model, deeply frozen. */
function toBackupManifest({ header, entries, missingFiles }: ManifestV1): BackupManifest {
  return Object.freeze({
    formatVersion: V1,
    schemaVersion: header.schema_version,
    app: Object.freeze({ id: header.app.id, version: header.app.version }),
    createdAt: header.created_at,
    entries: Object.freeze(
      entries.map(({ path, size, sha256 }) => Object.freeze({ path, size, sha256 })),
    ),
    missingFiles: Object.freeze([...missingFiles]),
  });
}
