// The PDF write of the file service (#477): guard 3 of ADR-0060 §9 up to the sync; the row and the
// retry are in `save-new-document.test.ts`. What every write shares is in `stored-files.test.ts`.
// Synthetic data only.
import { describe, expect, it } from '@jest/globals';

import type { VerifiedJpeg } from '../../../domain/photos/verified-jpeg';
import { MAX_PDF_BYTES, type VerifiedPdf } from '../../../services/documents/verified-pdf';
import { createFileSaveGuard } from '../../../services/files/file-save-guard';
import { writeStoredDocumentPdf, type StoredFilesDeps } from '../../../services/files/stored-files';
import { createFakeFileStat } from '../../../test-support/fake-file-stat';
import { createFakeFileSync } from '../../../test-support/fake-file-sync';
import {
  addVerifiedPdf,
  CACHE,
  fakePdfFiles,
  PDF_TEXT,
  PICKED_PDF_PATH,
} from '../../../test-support/fake-picked-pdf';
import { createFakeStoredFileWrites } from '../../../test-support/fake-stored-file-writes';

const DATA = '/doc/data';
const ID = '01890a5d-ac96-774b-bcce-b302099a8057';
const STORED = `${DATA}/files/document/${ID}.pdf`;
const UUID = '3b241101-e2bb-4255-8caf-4136c566a96f';
const PICKER_FOLDER = `${CACHE}/DocumentPicker`;
const SECRET = new Error(`EIO: i/o error, open '${PICKED_PDF_PATH}'`);

async function setUp(path?: string) {
  const tree = createFakeFileStat();
  tree.addDirectory(`${DATA}/files`);
  const pdf = await addVerifiedPdf(tree, path);
  const writes = createFakeStoredFileWrites(tree);
  const sync = createFakeFileSync();
  const log: string[] = [];
  const names = new Map([
    [pdf.path, 'copy'],
    [STORED, 'stored'],
  ]);
  writes.onWrite(() => log.push('copyNewFile'));
  sync.onCall(() => log.push('sync'));
  const deps: StoredFilesDeps = {
    dataDirectory: DATA,
    loadFileStat: () => ({
      lstat: (entry) => {
        if (names.has(entry)) log.push(`lstat ${names.get(entry)}`);
        return tree.lstat(entry);
      },
      realpath: (entry) => {
        if (names.has(entry)) log.push(`realpath ${names.get(entry)}`);
        return tree.realpath(entry);
      },
    }),
    loadFileSync: () => sync,
    writes,
  };
  const files = fakePdfFiles(tree);
  const pdfDeps = {
    ...files,
    openForReading: (entry: string) => {
      log.push(`read ${names.get(entry)}`);
      return files.openForReading(entry);
    },
  };
  const save = createFileSaveGuard().openSave();
  if (save === null) throw new Error('expected an open save');
  return {
    tree,
    pdf,
    writes,
    sync,
    log,
    save,
    deps,
    pdfDeps,
    write: (of: VerifiedPdf = pdf) => writeStoredDocumentPdf(save, deps, pdfDeps, ID, of),
    copies: () => writes.calls.filter((call) => !call.startsWith('createDirectory')),
  };
}

/** A `VerifiedPdf` no check made, as only a wrong cast could. */
const forged = (path: string): VerifiedPdf =>
  ({ path, size: PDF_TEXT.length, sha256: 'x' }) as unknown as VerifiedPdf;

describe('writeStoredDocumentPdf', () => {
  it('copies, checks, compares and then syncs, in this order', async () => {
    const test = await setUp();

    await expect(test.write()).resolves.toEqual({
      ok: true,
      filePath: `document/${ID}.pdf`,
      size: PDF_TEXT.length,
    });

    expect(test.log).toEqual([
      'lstat stored',
      'lstat copy',
      'realpath copy',
      'copyNewFile',
      'lstat stored',
      'realpath stored',
      'read stored',
      'sync',
    ]);
    // Never as bytes in memory (ADR-0060 §3).
    expect(test.copies()).toEqual([`copyNewFile ${PICKED_PDF_PATH} ${STORED} ${PDF_TEXT.length}`]);
    expect(test.tree.textAt(STORED)).toBe(PDF_TEXT);
    expect(test.tree.textAt(PICKED_PDF_PATH)).toBe(PDF_TEXT);
    expect(test.sync.calls).toEqual([
      { filePath: STORED, topDirectory: DATA, expectedSize: PDF_TEXT.length },
    ]);
  });

  it('takes nothing but a VerifiedPdf', () => {
    type Accepts<T> = T extends Parameters<typeof writeStoredDocumentPdf>[4] ? true : false;
    const plain: Accepts<{ path: string; size: number; sha256: string }> = false;
    const jpeg: Accepts<VerifiedJpeg> = false;
    const text: Accepts<string> = false;
    const verified: Accepts<VerifiedPdf> = true;
    expect([plain, jpeg, text, verified]).toEqual([false, false, false, true]);
  });

  it.each([`${UUID}.a b`, `${UUID}.tar.gz`, `${UUID}.pdf~`, UUID, UUID.toUpperCase()])(
    'takes a copy named %s',
    async (name) => {
      const test = await setUp(`${PICKER_FOLDER}/${name}`);
      await expect(test.write()).resolves.toMatchObject({ ok: true });
    },
  );

  it.each([
    ['outside the folder', `${CACHE}/${UUID}.pdf`],
    ['in a subfolder', `${PICKER_FOLDER}/sub/${UUID}.pdf`],
    ['without a UUID', `${PICKER_FOLDER}/contract.pdf`],
    ['among the stored data', `${DATA}/home.db`],
  ])('hands no source %s to the native copy', async (_name, path) => {
    const test = await setUp();
    test.tree.addTextFile(path, PDF_TEXT);

    await expect(test.write(forged(path))).resolves.toEqual({ ok: false, failure: 'source-gone' });

    expect(test.copies()).toEqual([]);
    expect(test.tree.lstat(STORED)).toBeNull();
  });

  it.each<[string, (test: Awaited<ReturnType<typeof setUp>>) => void]>([
    ['is gone', ({ tree }) => tree.remove(PICKED_PDF_PATH)],
    ['has another size', ({ tree }) => tree.addTextFile(PICKED_PDF_PATH, `${PDF_TEXT}x`)],
    // A pipe would block `open` before `fstat` could refuse it.
    ['is a pipe', ({ tree }) => tree.addOther(PICKED_PDF_PATH)],
    ['is a link', ({ tree }) => tree.addSymlink(PICKED_PDF_PATH, `${DATA}/home.db`)],
  ])('never opens a copy that %s', async (_name, change) => {
    const test = await setUp();
    change(test);

    await expect(test.write()).resolves.toEqual({ ok: false, failure: 'source-gone' });
    expect(test.copies()).toEqual([]);
  });

  it.each(['lstat', 'realpath'] as const)('writes nothing if %s fails', async (call) => {
    const test = await setUp();
    test.tree.failOn(call, PICKED_PDF_PATH, SECRET);

    await expect(test.write()).resolves.toEqual({ ok: false, failure: 'write-failed' });
    expect(test.copies()).toEqual([]);
  });

  it('syncs nothing whose bytes are not the checked ones, also at the same size', async () => {
    const test = await setUp();
    test.tree.addTextFile(PICKED_PDF_PATH, PDF_TEXT.replace('synthetic', 'exchanged'));

    await expect(test.write()).resolves.toEqual({ ok: false, failure: 'content-mismatch' });

    expect(test.sync.calls).toEqual([]);
    // Left for the orphan cleanup.
    expect(test.tree.lstat(STORED)).not.toBeNull();
  });

  it.each<[string, string, (test: Awaited<ReturnType<typeof setUp>>) => void]>([
    ['a failed copy', 'write-failed', ({ writes }) => writes.failNextWrite(SECRET, 3)],
    ['a short copy', 'size-mismatch', ({ writes }) => writes.shortenNextWrite(3)],
    [
      'a stored file that cannot be read',
      'write-failed',
      // At the write, so the stored file has a size and no bytes.
      ({ writes, tree }) => writes.onWrite(() => tree.addFile(PICKED_PDF_PATH, PDF_TEXT.length)),
    ],
  ])('syncs nothing after %s', async (_name, failure, arrange) => {
    const test = await setUp();
    arrange(test);

    await expect(test.write()).resolves.toEqual({ ok: false, failure });
    expect(test.sync.calls).toEqual([]);
  });

  it('does not sync once the save ended while the stored file was read', async () => {
    const test = await setUp();
    const { save, deps, pdf, sync } = test;
    const pdfDeps = {
      ...test.pdfDeps,
      openForReading: (path: string) => {
        save.end();
        return test.pdfDeps.openForReading(path);
      },
    };

    const result = await writeStoredDocumentPdf(save, deps, pdfDeps, ID, pdf);

    expect(result).toEqual({ ok: false, failure: 'save-ended' });
    expect(sync.calls).toEqual([]);
  });
});

it('the limit of a PDF is never lowered (ADR-0060 §3)', () => {
  expect(MAX_PDF_BYTES).toBeGreaterThanOrEqual(52_428_800);
});
