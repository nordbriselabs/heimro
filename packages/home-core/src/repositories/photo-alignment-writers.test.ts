/**
 * Fails while any source outside `photo-alignment-repository.ts` inserts or updates a
 * `photo_alignment` row (#249, ADR-0043 §4): the write helpers accept any finite `error_px` a
 * caller passes, so only the repository, which computes it from the values it writes, may call
 * them for this table. The trash's soft delete, restore and purge never change a value and use
 * their own helpers (`softDeleteEntity`, `restoreRow`, `moveToTrashGroup`, `purgeRow`).
 *
 * A text scan of the source (without tests and `src/testing/`): every call of `insertEntity` or
 * `updateEntity` names its entity as a string literal, except in the allowed files below, whose
 * entity type cannot be `photo_alignment`; and no source builds a Drizzle insert or update of
 * the `photoAlignment` table itself.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SOURCE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** The one file allowed to write `photo_alignment` values. */
const ALIGNMENT_REPOSITORY = 'repositories/photo-alignment-repository.ts';

/**
 * Files that call a helper with an entity from a variable, and why it is never `photo_alignment`.
 */
const VARIABLE_ENTITY_FILES: Readonly<Record<string, string>> = {
  // `OrderedEntity` is `'floor' | 'room'`.
  'repositories/sibling-order.ts': 'entity',
};

/** A call of a write helper: its name and its second argument (the entity), up to the comma. */
const HELPER_CALL = /\b(insertEntity|updateEntity)\(\s*[^,()]+,\s*([^,]+),/g;

/** A Drizzle insert or update of the `photoAlignment` table object. */
const DIRECT_WRITE = /\.(insert|update)\(\s*photoAlignment\s*\)/;

interface HelperCall {
  readonly file: string;
  readonly helper: string;
  readonly entity: string;
}

/** Every `.ts` source file below `src/`, as a path relative to it with `/`. */
function sourceFiles(): readonly string[] {
  return readdirSync(SOURCE_ROOT, { recursive: true, encoding: 'utf8' })
    .map((path) => path.split('\\').join('/'))
    .filter(
      (path) =>
        path.endsWith('.ts') &&
        !path.endsWith('.test.ts') &&
        !path.startsWith('testing/') &&
        path !== 'store/entity-writes.ts',
    )
    .sort();
}

function read(file: string): string {
  return readFileSync(join(SOURCE_ROOT, file), 'utf8');
}

function helperCalls(file: string): readonly HelperCall[] {
  return [...read(file).matchAll(HELPER_CALL)].map((match) => ({
    file,
    helper: match[1] ?? '',
    entity: (match[2] ?? '').trim(),
  }));
}

describe('photo_alignment is written only through its repository (#249)', () => {
  const files = sourceFiles();
  const calls = files.flatMap(helperCalls);

  it('finds the source and the calls it scans', () => {
    expect(files).toContain(ALIGNMENT_REPOSITORY);
    expect(calls.filter((call) => call.file === ALIGNMENT_REPOSITORY)).toEqual([
      { file: ALIGNMENT_REPOSITORY, helper: 'insertEntity', entity: "'photo_alignment'" },
      { file: ALIGNMENT_REPOSITORY, helper: 'updateEntity', entity: "'photo_alignment'" },
    ]);
  });

  it('has no insert or update of photo_alignment outside the repository', () => {
    const outside = calls.filter(
      (call) => call.entity === "'photo_alignment'" && call.file !== ALIGNMENT_REPOSITORY,
    );

    expect(outside).toEqual([]);
  });

  it('names the entity of every other call as a literal, except in the allowed files', () => {
    const variable = calls.filter(
      (call) =>
        !/^'[a-z_]+'$/.test(call.entity) && VARIABLE_ENTITY_FILES[call.file] !== call.entity,
    );

    expect(variable).toEqual([]);
  });

  it('builds no Drizzle insert or update of the photoAlignment table', () => {
    expect(files.filter((file) => DIRECT_WRITE.test(read(file)))).toEqual([]);
  });
});
