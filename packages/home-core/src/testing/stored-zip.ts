/**
 * Builds whole ZIP archives of stored entries in memory for tests, the way the app writes them to
 * a file: per entry its local header and data, then the central headers and the end records.
 * Node only (test code); never import it from source.
 */

import { crc32 } from '../backup/zip/crc32';
import {
  planZip,
  ZIP_FIELD_LIMITS,
  type StoredZipPlan,
  type ZipFieldLimits,
} from '../backup/zip/plan';
import {
  storedZipCentralHeader,
  storedZipEndRecords,
  storedZipLocalHeader,
} from '../backup/zip/records';

/** One entry with its data, as a test describes it. */
export interface TestZipFile {
  readonly name: string;
  readonly data: Uint8Array;
}

/**
 * The archive bytes for `plan` and the data of its entries, in plan order. Throws if a data
 * length differs from its planned size, so a test cannot build an archive the plan does not
 * describe.
 */
export function assembleStoredZip(plan: StoredZipPlan, data: readonly Uint8Array[]): Uint8Array {
  if (data.length !== plan.entries.length) throw new Error('one data array per planned entry');
  const parts: Uint8Array[] = [];
  plan.entries.forEach((entry, index) => {
    const entryData = data[index];
    if (entryData?.length !== entry.size) throw new Error(`data ${index} differs from its size`);
    parts.push(storedZipLocalHeader(entry), entryData);
  });
  parts.push(...plan.entries.map(storedZipCentralHeader), storedZipEndRecords(plan));
  return new Uint8Array(Buffer.concat(parts));
}

/** Plans and assembles an archive of `files`, with `limits` to force ZIP64 on small data. */
export function buildStoredZip(
  files: readonly TestZipFile[],
  limits: ZipFieldLimits = ZIP_FIELD_LIMITS,
): { readonly plan: StoredZipPlan; readonly bytes: Uint8Array } {
  const plan = planZip(
    files.map(({ name, data }) => ({ name, size: data.length, crc32: crc32(data) })),
    limits,
  );
  return {
    plan,
    bytes: assembleStoredZip(
      plan,
      files.map(({ data }) => data),
    ),
  };
}

/** UTF-8 bytes of `text`, for test data. */
export function textBytes(text: string): Uint8Array {
  return new Uint8Array(Buffer.from(text, 'utf8'));
}
