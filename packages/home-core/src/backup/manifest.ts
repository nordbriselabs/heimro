/**
 * Reads `manifest.json` of a backup as untrusted input and decides whether it can be restored
 * (ADR-0012, sections 1 and 2). Two stages: first only `format` and `format_version`, so a newer
 * manifest with other fields reads as `backup-newer` and not as corrupted; then the full schema of
 * that format version. Pure: bytes in, a verdict out; the app reads the bytes from the archive.
 */

import * as z from 'zod/mini';
import type { Result } from '../entities/validation';
import { APP_SCHEMA_VERSION } from '../migrations/bundle-version';
import { APP_VERSION_PATTERN } from './app-fields';
import type { BackupErrorDetail } from './errors';
import { BACKUP_FORMAT, BACKUP_FORMAT_VERSION, MANIFEST_MAX_BYTES } from './format';
import type { BackupManifest } from './manifest-types';
import { readManifestV1 } from './manifest-v1';
import { decodeUtf8 } from './utf8';

/** What restoring the backup takes, if it can be restored. */
export type ManifestVerdict =
  /** The backup has the app's schema version. */
  | { readonly kind: 'current'; readonly manifest: BackupManifest }
  /** The backup is older: the staged copy is migrated from `fromVersion` to `toVersion` (R5). */
  | {
      readonly kind: 'needs-migration';
      readonly manifest: BackupManifest;
      readonly fromVersion: number;
      readonly toVersion: number;
    };

/** Input of `readBackupManifest` besides the bytes. */
export interface ReadBackupManifestOptions {
  /** Size of the picked backup file in bytes; the manifest's entries must fit into it. */
  readonly fileSize: number;
}

/** Input of `readManifest`: also the schema version to compare with, injected for tests. */
export interface ReadManifestOptions extends ReadBackupManifestOptions {
  readonly appSchemaVersion: number;
}

/**
 * Stage 1: only what every format version, present and future, keeps readable (ADR-0012,
 * section 2), plus what a `backup-newer` message shows, read leniently: an invalid value becomes
 * null instead of failing.
 */
const envelopeSchema = z.object({
  format: z.optional(z.unknown()),
  format_version: z.optional(z.unknown()),
  schema_version: z.catch(z.nullable(z.int().check(z.gte(0))), null),
  app: z.catch(z.object({ version: z.catch(z.nullable(z.string()), null) }), () => ({
    version: null,
  })),
});

const CORRUPTED_MANIFEST: BackupErrorDetail = { code: 'backup-corrupted', reason: 'manifest' };

/**
 * Reads the bytes of `manifest.json` and checks them against the app's schema version: either the
 * checked manifest with what a restore has to do, or why the backup cannot be restored
 * (`backup-not-recognized`, `backup-corrupted`, `backup-newer`). Never throws for bad input.
 *
 * @throws {RangeError} if `fileSize` is not a non-negative safe integer (a bug in the caller).
 */
export function readBackupManifest(
  bytes: Uint8Array,
  options: ReadBackupManifestOptions,
): Result<ManifestVerdict, BackupErrorDetail> {
  return readManifest(bytes, { ...options, appSchemaVersion: APP_SCHEMA_VERSION });
}

/** Input of `readBackupManifestAtSchemaVersion` besides the bytes. */
export interface ReadBackupManifestAtSchemaVersionOptions extends ReadBackupManifestOptions {
  /** The schema version to judge the manifest by: the snapshot's `schemaVersion`. */
  readonly schemaVersion: number;
}

/**
 * B8 (ADR-0012, section 3): reads back the manifest of a backup this app just wrote, judged by
 * the schema version of its own snapshot instead of the app's. In safe mode the snapshot can be
 * newer than the app (`database-newer-than-app`); `readBackupManifest` would then return
 * `backup-newer` without the manifest, and B8 could not compare names, sizes and digests. Every
 * other rule of the manifest's format version applies unchanged.
 *
 * Never for a picked file and never to decide on a restore, which judges a backup by the app's
 * schema version (`readBackupManifest`). For B8, pass the `schemaVersion` of the snapshot result the
 * backup was written from. It may also list the files of a backup on the device that
 * `readBackupManifest` calls newer (ADR-0048 §1); pass the `schemaVersion` of that `backup-newer`.
 * The caller names the version this manifest must have, so anything else than exactly that is a
 * broken backup: a `schema_version` other than `schemaVersion` (older or newer) and a
 * `format_version` above the supported one both fail as `backup-corrupted` (reason `manifest`);
 * there is no migration and no `backup-newer` outcome.
 *
 * @throws {RangeError} if `fileSize` or `schemaVersion` is not a non-negative safe integer (a bug
 *   in the caller).
 */
export function readBackupManifestAtSchemaVersion(
  bytes: Uint8Array,
  { fileSize, schemaVersion }: ReadBackupManifestAtSchemaVersionOptions,
): Result<BackupManifest, BackupErrorDetail> {
  if (!Number.isSafeInteger(schemaVersion) || schemaVersion < 0) {
    throw new RangeError('schemaVersion must be a non-negative safe integer');
  }
  const result = readManifest(bytes, { fileSize, appSchemaVersion: schemaVersion });
  if (!result.ok) {
    // Here `backup-newer` means a higher format or schema version than B8 wrote.
    return result.error.code === 'backup-newer' ? failure(CORRUPTED_MANIFEST) : result;
  }
  if (result.value.kind !== 'current') return failure(CORRUPTED_MANIFEST);
  return { ok: true, value: result.value.manifest };
}

/**
 * `readBackupManifest` against an injected schema version. Internal; tests and the read-back of
 * `encodeBackupManifest` use it, B8 goes through `readBackupManifestAtSchemaVersion`.
 */
export function readManifest(
  bytes: Uint8Array,
  { fileSize, appSchemaVersion }: ReadManifestOptions,
): Result<ManifestVerdict, BackupErrorDetail> {
  if (!Number.isSafeInteger(fileSize) || fileSize < 0) {
    throw new RangeError('fileSize must be a non-negative safe integer');
  }
  // Checked before decoding, so an oversized manifest costs no work (ADR-0012, section 1).
  if (bytes.length > MANIFEST_MAX_BYTES) return failure(CORRUPTED_MANIFEST);

  const text = decodeUtf8(bytes);
  if (text === null) return failure(CORRUPTED_MANIFEST);
  const json = parseJson(text);
  if (!json.ok) return failure(CORRUPTED_MANIFEST);

  const envelope = envelopeSchema.safeParse(json.value);
  if (!envelope.success || envelope.data.format !== BACKUP_FORMAT) {
    return failure({ code: 'backup-not-recognized' });
  }
  const formatVersion = envelope.data.format_version;
  if (!isFormatVersion(formatVersion)) return failure(CORRUPTED_MANIFEST);
  if (formatVersion > BACKUP_FORMAT_VERSION) {
    return failure(
      backupNewer(formatVersion, envelope.data.schema_version, envelope.data.app.version),
    );
  }

  // Only v1 exists. A later version adds its reader here and keeps this one.
  const manifest = readManifestV1(json.value, fileSize);
  if (!manifest.ok) return failure({ code: 'backup-corrupted', reason: manifest.error });
  return verdictFor(manifest.value, appSchemaVersion);
}

/** Compares a checked manifest with the app's schema version. */
function verdictFor(
  manifest: BackupManifest,
  appSchemaVersion: number,
): Result<ManifestVerdict, BackupErrorDetail> {
  if (manifest.schemaVersion > appSchemaVersion) {
    return failure(
      backupNewer(manifest.formatVersion, manifest.schemaVersion, manifest.app.version),
    );
  }
  if (manifest.schemaVersion < appSchemaVersion) {
    return {
      ok: true,
      value: {
        kind: 'needs-migration',
        manifest,
        fromVersion: manifest.schemaVersion,
        toVersion: appSchemaVersion,
      },
    };
  }
  return { ok: true, value: { kind: 'current', manifest } };
}

function backupNewer(
  formatVersion: number,
  schemaVersion: number | null,
  appVersion: string | null,
): BackupErrorDetail {
  return {
    code: 'backup-newer',
    formatVersion,
    schemaVersion,
    appVersion: appVersion !== null && APP_VERSION_PATTERN.test(appVersion) ? appVersion : null,
  };
}

/** A format version is a safe integer from 1 up; anything else is a broken manifest. */
function isFormatVersion(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

/**
 * `JSON.parse` without throwing for bad input: a `SyntaxError` (not JSON) or a `RangeError` (an
 * engine's nesting limit) is a broken manifest. Anything else is a bug and is rethrown.
 */
function parseJson(text: string): Result<unknown, null> {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof RangeError) {
      return { ok: false, error: null };
    }
    throw error;
  }
}

function failure(error: BackupErrorDetail): {
  readonly ok: false;
  readonly error: BackupErrorDetail;
} {
  return { ok: false, error };
}
