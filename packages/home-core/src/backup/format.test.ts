import { describe, expect, it } from 'vitest';
import {
  APP_ID_MAX_LENGTH,
  APP_VERSION_MAX_LENGTH,
  BACKUP_FORMAT,
  BACKUP_FORMAT_VERSION,
  DATABASE_ENTRY,
  ENTRY_PATH_MAX_LENGTH,
  FILES_PREFIX,
  MANIFEST_ENTRY,
  MANIFEST_MAX_BYTES,
  MAX_ENTRIES,
  MAX_MISSING_FILES,
  SHA256_HEX_LENGTH,
  SHA256_PATTERN,
  STORED_FILE_PATH_MAX_BYTES,
  STORED_FILE_PATH_MAX_SEGMENT_BYTES,
  STORED_FILE_PATH_MAX_SEGMENTS,
  TIMESTAMP_LIMIT,
} from './format';

// These values are part of backup format v1 and of every stored file path (ADR-0012, section 1).
// A failing test here means a format change: that needs a new format_version, not a new number.
describe('backup format v1 constants', () => {
  it('pins the stored file path limits', () => {
    expect(STORED_FILE_PATH_MAX_SEGMENTS).toBe(8);
    expect(STORED_FILE_PATH_MAX_SEGMENT_BYTES).toBe(100);
    expect(STORED_FILE_PATH_MAX_BYTES).toBe(200);
  });

  it('pins the format marker, the version and the entry names', () => {
    expect(BACKUP_FORMAT).toBe('nordbrise-home-backup');
    expect(BACKUP_FORMAT_VERSION).toBe(1);
    expect(MANIFEST_ENTRY).toBe('manifest.json');
    expect(DATABASE_ENTRY).toBe('database.sqlite');
    expect(FILES_PREFIX).toBe('files/');
  });

  it('pins the manifest caps', () => {
    expect(MANIFEST_MAX_BYTES).toBe(16_777_216);
    expect(MAX_ENTRIES).toBe(100_000);
    expect(MAX_MISSING_FILES).toBe(100_000);
    expect(APP_ID_MAX_LENGTH).toBe(255);
    expect(APP_VERSION_MAX_LENGTH).toBe(64);
    expect(TIMESTAMP_LIMIT).toBe(8_640_000_000_000_000);
    expect(ENTRY_PATH_MAX_LENGTH).toBe(206);
    expect(SHA256_HEX_LENGTH).toBe(64);
  });

  it('pins the digest pattern', () => {
    expect(SHA256_PATTERN.source).toBe('^[0-9a-f]{64}$');
    expect(SHA256_PATTERN.flags).toBe('');
  });
});
