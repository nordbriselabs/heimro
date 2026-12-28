/**
 * A picked PDF over the fake `FileStat` tree, checked by the real `verifyPickedPdf`, for tests of its
 * save. Synthetic bytes, never a real document. Outside `__tests__/`, because Jest runs every file
 * there as a test file. Import it from tests only.
 */
import type { ReadableFile } from '../services/backup/backup-archive';
import { createNobleSha256 } from '../services/backup/sha256';
import type { PickedPdf } from '../services/documents/picked-pdf';
import { verifyPickedPdf, type VerifiedPdf } from '../services/documents/verified-pdf';
import type { StoredPdfDeps } from '../services/files/stored-files';
import type { FakeFileStat } from './fake-file-stat';

export const CACHE = '/app/Caches';
export const PICKED_PDF_PATH = `${CACHE}/DocumentPicker/3b241101-e2bb-4255-8caf-4136c566a961.bin`;
export const PDF_TEXT = '%PDF-1.7\nsynthetic\n%%EOF\n';

/** Opens the files `tree` has a text for; every other one throws an error that names it. */
export function fakePdfFiles(tree: FakeFileStat): StoredPdfDeps {
  return {
    cacheDirectory: CACHE,
    openForReading: (path) => {
      const text = tree.textAt(tree.realpath(path));
      if (text === null) throw new Error(`EIO: i/o error, open '${path}'`);
      const handle: ReadableFile = {
        offset: 0,
        size: text.length,
        readBytes: async (length) => {
          const offset = handle.offset ?? 0;
          const chunk = Uint8Array.from(text.slice(offset, offset + length), (char) =>
            char.charCodeAt(0),
          );
          handle.offset = offset + chunk.length;
          return chunk;
        },
        close: () => undefined,
      };
      return handle;
    },
    createSha256: createNobleSha256,
  };
}

/** Puts a copy of `text` at `path` and checks it. */
export async function addVerifiedPdf(
  tree: FakeFileStat,
  path: string = PICKED_PDF_PATH,
  text: string = PDF_TEXT,
): Promise<VerifiedPdf> {
  tree.addTextFile(path, text);
  const result = await verifyPickedPdf({ ...fakePdfFiles(tree), fileStat: tree }, { path });
  if (!result.ok) throw new Error('synthetic PDF did not verify');
  return result.pdf;
}

/** `pdf` with a copy that nothing deletes until `release`, which only stops later reads. */
export function keptPdf(pdf: VerifiedPdf): PickedPdf {
  let isReleased = false;
  return {
    pdf,
    whileKept: (read) => (isReleased ? null : read()),
    release: () => {
      isReleased = true;
    },
  };
}
