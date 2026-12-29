/**
 * Synthetic finished backup ZIPs of format v1 for Jest, written with home-core's manifest writer and
 * ZIP records like the app writes them, so the manifest reads back and the end record is intact.
 * Outside `__tests__/`, because Jest runs every file there as a test file. Import it from tests
 * only.
 */
import {
  crc32,
  encodeBackupManifest,
  planBackupZip,
  storedZipCentralHeader,
  storedZipEndRecords,
  storedZipLocalHeader,
} from '@nordbrise/home-core';

/** What a synthetic backup holds besides its database. */
export interface StoredZipContent {
  /** The stored file paths of its photos and documents, as in `missingFiles` of a snapshot. */
  readonly files?: readonly string[];
  /** Stored file paths that were missing already when it was made. */
  readonly missingFiles?: readonly string[];
  /** The schema version of its database; 1 unless given. */
  readonly schemaVersion?: number;
  /** The time in its manifest, ms UTC; 1 unless given. */
  readonly createdAt?: number;
}

/** The synthetic content of every entry. No digest in the manifest fits it: no test here checks. */
const ENTRY_BYTES = Uint8Array.from([1, 2, 3]);

/** A synthetic backup whose manifest is valid and whose end record is intact. */
export function storedZip({
  files = [],
  missingFiles = [],
  schemaVersion = 1,
  createdAt = 1,
}: StoredZipContent = {}): Uint8Array {
  const paths = ['database.sqlite', ...files.map((path) => `files/${path}`)];
  const manifest = encodeBackupManifest({
    schemaVersion,
    createdAt,
    app: { id: 'test.synthetic', version: '1.0.0' },
    entries: paths.map((path) => ({
      path,
      size: ENTRY_BYTES.length,
      sha256: '0'.repeat(64),
    })),
    missingFiles,
  });
  if (!manifest.ok) throw new Error('test: manifest too large');
  return zipOf(manifest.value, paths);
}

/** A ZIP that ends intact, but whose `manifest.json` holds `text` (ASCII) instead of a manifest. */
export function storedZipWithManifest(text: string): Uint8Array {
  // ASCII only, so char codes are the UTF-8 bytes (the app's tsconfig has no TextEncoder).
  return zipOf(
    Uint8Array.from(text, (char) => char.charCodeAt(0)),
    ['database.sqlite'],
  );
}

function zipOf(manifest: Uint8Array, paths: readonly string[]): Uint8Array {
  const contents = new Map([
    ['manifest.json', manifest],
    ...paths.map((path) => [path, ENTRY_BYTES] as const),
  ]);
  const plan = planBackupZip(
    [...contents].map(([name, bytes]) => ({ name, size: bytes.length, crc32: crc32(bytes) })),
  );
  const parts: Uint8Array[] = [];
  for (const entry of plan.entries) {
    parts.push(storedZipLocalHeader(entry), contents.get(entry.name) ?? ENTRY_BYTES);
  }
  for (const entry of plan.entries) parts.push(storedZipCentralHeader(entry));
  parts.push(storedZipEndRecords(plan));
  const archive = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    archive.set(part, offset);
    offset += part.length;
  }
  return archive;
}

/** The same archive cut short by `bytes`, as a power loss after the rename can leave it. */
export function cutShortZip(bytes = 4, content: StoredZipContent = {}): Uint8Array {
  const archive = storedZip(content);
  return archive.slice(0, archive.length - bytes);
}
