import { describe, expect, it } from 'vitest';
import { checkFileReferences, type ColumnFileReferences } from './file-references';
import type { BackupManifestEntry } from './manifest-types';

// The file reference rules of ADR-0012 R6 on synthetic manifests and references.

const SHA256 = 'a'.repeat(64);

/** A manifest with the database entry and a file entry for each of `files`. */
function manifestWith(files: readonly string[], missingFiles: readonly string[] = []) {
  const entries: BackupManifestEntry[] = [
    { path: 'database.sqlite', size: 4096, sha256: SHA256 },
    ...files.map((path, index) => ({ path: `files/${path}`, size: index, sha256: SHA256 })),
  ];
  return { entries, missingFiles };
}

const photos = (...paths: string[]): ColumnFileReferences => ({
  table: 'photo',
  column: 'file_path',
  paths,
});

const documents = (...paths: string[]): ColumnFileReferences => ({
  table: 'document',
  column: 'file_path',
  paths,
});

describe('checkFileReferences', () => {
  it('passes when every reference is staged and returns no unreferenced path', () => {
    const result = checkFileReferences(
      [photos('photo/a.jpg'), documents('document/b.pdf')],
      manifestWith(['photo/a.jpg', 'document/b.pdf']),
    );

    expect(result).toEqual({ ok: true, value: [] });
  });

  it('returns the staged paths no column references, sorted, without the database entry', () => {
    const result = checkFileReferences(
      [photos('photo/b.jpg')],
      manifestWith(['photo/z.jpg', 'photo/b.jpg', 'photo/a.jpg']),
    );

    expect(result).toEqual({ ok: true, value: ['photo/a.jpg', 'photo/z.jpg'] });
  });

  it('passes a reference that is in missing_files instead of staged', () => {
    const result = checkFileReferences(
      [photos('photo/a.jpg', 'photo/lost.jpg')],
      manifestWith(['photo/a.jpg'], ['photo/lost.jpg']),
    );

    expect(result).toEqual({ ok: true, value: [] });
  });

  it('passes a database without file path references and a manifest without files', () => {
    expect(checkFileReferences([], manifestWith([]))).toEqual({ ok: true, value: [] });
  });

  it('fails a reference that is neither staged nor missing, with table, column and count', () => {
    const result = checkFileReferences(
      [photos('photo/a.jpg'), documents('document/x.pdf', 'document/y.pdf', 'document/b.pdf')],
      manifestWith(['photo/a.jpg', 'document/b.pdf']),
    );

    expect(result).toEqual({
      ok: false,
      error: {
        code: 'backup-corrupted',
        reason: 'file-reference',
        table: 'document',
        column: 'file_path',
        count: 2,
      },
    });
  });

  it('names the first column in the order given that has an unknown reference', () => {
    const result = checkFileReferences(
      [documents('document/x.pdf'), photos('photo/x.jpg')],
      manifestWith([]),
    );

    expect(result).toMatchObject({ ok: false, error: { table: 'document', count: 1 } });
  });

  it('fails a missing_files path that no column references, with the count and no column', () => {
    const result = checkFileReferences(
      [photos('photo/lost.jpg')],
      manifestWith([], ['photo/lost.jpg', 'photo/other.jpg', 'document/gone.pdf']),
    );

    expect(result).toEqual({
      ok: false,
      error: { code: 'backup-corrupted', reason: 'file-reference', count: 2 },
    });
  });

  it('checks the references before missing_files', () => {
    const result = checkFileReferences([photos('photo/x.jpg')], manifestWith([], ['photo/y.jpg']));

    expect(result).toMatchObject({ ok: false, error: { table: 'photo', count: 1 } });
  });

  it('counts a missing_files path referenced by any column as referenced', () => {
    const result = checkFileReferences(
      [photos(), documents('document/lost.pdf')],
      manifestWith([], ['document/lost.pdf']),
    );

    expect(result).toEqual({ ok: true, value: [] });
  });

  it('leaves out a table or column name that is not reportable', () => {
    const result = checkFileReferences(
      [{ table: 'Photo‮', column: 'file_path', paths: ['photo/x.jpg'] }],
      manifestWith([]),
    );

    expect(result).toEqual({
      ok: false,
      error: { code: 'backup-corrupted', reason: 'file-reference', column: 'file_path', count: 1 },
    });
  });

  it('never names a path in a failure', () => {
    const result = checkFileReferences(
      [photos('photo/secret-name.jpg')],
      manifestWith([], ['photo/other-secret.jpg']),
    );

    expect(JSON.stringify(result)).not.toContain('secret');
  });

  it('returns frozen data', () => {
    const passed = checkFileReferences([], manifestWith(['photo/a.jpg']));
    const failed = checkFileReferences([photos('photo/x.jpg')], manifestWith([]));

    expect(passed.ok && Object.isFrozen(passed.value)).toBe(true);
    expect(!failed.ok && Object.isFrozen(failed.error)).toBe(true);
  });
});
