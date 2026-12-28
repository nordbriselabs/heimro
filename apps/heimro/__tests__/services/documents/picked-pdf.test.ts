// The pick of a PDF and its copy in the cache (#477, ADR-0060 §7), over the real set of picked copies.
// Synthetic data only.
import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import { pickPdf, type PickPdfDeps, type PickedPdf } from '../../../services/documents/picked-pdf';
import type { PdfCheckResult, VerifiedPdf } from '../../../services/documents/verified-pdf';
import type { FilePick } from '../../../services/files/expo-document-picker';
import {
  createPickedCopies,
  type PickedCopies,
  type PickedCopy,
} from '../../../services/files/picked-copies';
import {
  createFakePipelineFolderFiles,
  type FakePipelineFolderFiles,
} from '../../../test-support/fake-pipeline-folder-files';

const CACHE = '/app/Caches';
const PDF = `${CACHE}/DocumentPicker/3b241101-e2bb-4255-8caf-4136c566a961.bin`;
const BACKUP = `${CACHE}/DocumentPicker/3b241101-e2bb-4255-8caf-4136c566a962.bin`;
const CHECKED = {
  ok: true,
  pdf: { path: PDF, size: 25, sha256: 'x' } as unknown as VerifiedPdf,
} as const;

let files: FakePipelineFolderFiles;
let copies: PickedCopies;
let isWanted: boolean;

/** A promise and the function that settles it. */
function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

async function copyAt(path: string): Promise<PickedCopy> {
  const copy = await copies.pick(async () => {
    files.addFile(path);
    return path;
  });
  if (copy === null) throw new Error('expected a copy');
  return copy;
}

const pickFile = async (): Promise<FilePick> => ({ kind: 'picked', copy: await copyAt(PDF) });
const pick = (over: Partial<PickPdfDeps> = {}) =>
  pickPdf(() => isWanted, { pickFile, check: () => Promise.resolve(CHECKED), ...over });

async function picked(): Promise<PickedPdf> {
  const result = await pick();
  if (result.kind !== 'picked') throw new Error(`expected a PDF, got ${result.kind}`);
  return result.picked;
}

beforeEach(() => {
  files = createFakePipelineFolderFiles(CACHE);
  copies = createPickedCopies({
    files: () => files,
    reportError: (error) => {
      throw error;
    },
  });
  isWanted = true;
});

describe('pickPdf', () => {
  it('keeps the copy of a checked PDF until it is released', async () => {
    const pdf = await picked();
    expect(pdf.pdf).toBe(CHECKED.pdf);
    copies.empty();
    expect(files.has(PDF)).toBe(true);

    pdf.release();
    pdf.release();

    expect(files.has(PDF)).toBe(false);
  });

  it.each<FilePick>([{ kind: 'cancelled' }, { kind: 'failed', failure: 'unreadable' }])(
    'hands on %j and checks nothing',
    async (result) => {
      const check = jest.fn<PickPdfDeps['check']>();

      await expect(pick({ pickFile: () => Promise.resolve(result), check })).resolves.toEqual(
        result,
      );
      expect(check).not.toHaveBeenCalled();
    },
  );

  it('deletes a refused file at once and says why', async () => {
    const failure = { kind: 'not-a-pdf' } as const;

    const result = await pick({ check: () => Promise.resolve({ ok: false, failure }) });

    expect(result).toEqual({ kind: 'refused', failure });
    expect(files.has(PDF)).toBe(false);
  });

  it.each<[string, PickPdfDeps['check']]>([
    [
      'throws',
      () => {
        throw new Error(`EIO: open '${PDF}'`);
      },
    ],
    ['rejects', () => Promise.reject(new Error(`EIO: open '${PDF}'`))],
  ])('reports a file as unreadable and deletes its copy when the check %s', async (_how, check) => {
    await expect(pick({ check })).resolves.toEqual({
      kind: 'refused',
      failure: { kind: 'read-failed' },
    });
    expect(files.has(PDF)).toBe(false);
  });

  it('deletes the copy unread if the user left as it arrived', async () => {
    const check = jest.fn<PickPdfDeps['check']>();
    const leaving = async (): Promise<FilePick> => {
      const result = await pickFile();
      isWanted = false;
      return result;
    };

    await expect(pick({ pickFile: leaving, check })).resolves.toEqual({ kind: 'cancelled' });

    expect(check).not.toHaveBeenCalled();
    expect(files.has(PDF)).toBe(false);
  });

  it.each<PdfCheckResult>([CHECKED, { ok: false, failure: { kind: 'empty' } }])(
    'keeps the copy during the check, and deletes it if the user left meanwhile (%#)',
    async (result) => {
      const check = deferred<PdfCheckResult>();
      const started = deferred<void>();
      const running = pick({
        check: () => {
          started.resolve();
          return check.promise;
        },
      });
      await started.promise;
      isWanted = false;
      copies.empty();
      expect(files.has(PDF)).toBe(true);

      check.resolve(result);

      await expect(running).resolves.toEqual({ kind: 'cancelled' });
      expect(files.has(PDF)).toBe(false);
    },
  );

  it('leaves a backup that waits for "Erneut versuchen" alone, and is left alone by it', async () => {
    const backup = await copyAt(BACKUP);
    const pdf = await picked();
    expect(files.has(BACKUP)).toBe(true);

    pdf.release();
    expect(files.has(PDF)).toBe(false);
    expect(files.has(BACKUP)).toBe(true);

    await picked();
    backup.release();
    expect(files.has(BACKUP)).toBe(false);
    expect(files.has(PDF)).toBe(true);
  });
});

describe('reading the copy', () => {
  it('protects it before the read starts, so a release right then deletes nothing', async () => {
    const pdf = await picked();
    const end = deferred<string>();

    const reading = pdf.whileKept(() => {
      pdf.release();
      // Synchronous: before any byte is read.
      expect(files.has(PDF)).toBe(true);
      return end.promise;
    });
    copies.empty();
    expect(files.has(PDF)).toBe(true);

    end.resolve('read');
    await expect(reading).resolves.toBe('read');
    expect(files.has(PDF)).toBe(false);
  });

  it('never starts once it was released', async () => {
    const pdf = await picked();
    pdf.release();
    const read = jest.fn(() => Promise.resolve());

    expect(pdf.whileKept(read)).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });
});
