/**
 * A synthetic finished backup ZIP for Jest: one stored entry, written with home-core's ZIP records
 * like the app writes it, so its end record is intact. Outside `__tests__/`, because Jest runs
 * every file there as a test file. Import it from tests only.
 */
import {
  crc32,
  planStoredZip,
  storedZipCentralHeader,
  storedZipEndRecords,
  storedZipLocalHeader,
} from '@nordbrise/home-core';

/** A synthetic one-entry archive whose end record is intact. */
export function storedZip(): Uint8Array {
  // ASCII only, so char codes are the UTF-8 bytes (the app's tsconfig has no TextEncoder).
  const data = Uint8Array.from('{"format":"nordbrise-home-backup"}', (char) => char.charCodeAt(0));
  const plan = planStoredZip([{ name: 'manifest.json', size: data.length, crc32: crc32(data) }]);
  const parts: Uint8Array[] = [];
  for (const entry of plan.entries) parts.push(storedZipLocalHeader(entry), data);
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
export function cutShortZip(bytes = 4): Uint8Array {
  const archive = storedZip();
  return archive.slice(0, archive.length - bytes);
}
