/**
 * The save of a new document with its file (#476; ADR-0060 §1): stored whole or not at all, first
 * the file `document/<id>.jpg` or `document/<id>.pdf`, then its row with `DocumentRepository.create`.
 * The order, the retry table of ADR-0058, the locks and the end of a save are those of
 * `stored-file-save.ts`; here is only what a document is. The live wiring is
 * `expo-save-new-document.ts`, the texts are `document-save-message.ts`.
 *
 * Unlike a photo's, the details are given to each attempt: the user may have to change one, such as
 * a contact that was deleted meanwhile, and a retry must not cost the photo.
 *
 * A PDF (#477, ADR-0060 §3) is copied from the copy the file dialog made, not from memory. The save
 * reads that copy only while it is kept and never releases it: that is up to whoever picked it, once
 * the save is over (`picked-pdf.ts`).
 */
import {
  checkDocumentPatch,
  type DocumentInput,
  type DocumentPatch,
  type DocumentRepository,
  type EntityId,
  type ValidationIssue,
} from '@nordbrise/home-core';

import type { VerifiedJpeg } from '../../domain/photos/verified-jpeg';
import {
  openStoredFileSave,
  type StoredFileSaveDeps,
  type StoredFileSaveNotDone,
  type StoredFileSaveSubject,
} from '../files/stored-file-save';
import {
  checkPdfSource,
  writeStoredDocumentPdf,
  writeStoredDocumentPhoto,
  type StoredPdfDeps,
} from '../files/stored-files';
import type { PickedPdf } from './picked-pdf';

/** What is fixed for the whole save: the home, and the one file of the document. */
export type NewDocumentRequest = { readonly propertyId: EntityId } & (
  | {
      /** The processed photo (ADR-0027 §2–§3): it holds no EXIF and no GPS. */
      readonly photo: VerifiedJpeg;
    }
  | { readonly picked: PickedPdf }
);

/** What the user entered (#475); `home-core` checks and cleans it. */
export type NewDocumentDetails = Readonly<
  Omit<DocumentInput, 'propertyId' | 'filePath' | 'fileType'>
>;

/** What a save needs. */
export interface NewDocumentSaveDeps extends StoredFileSaveDeps {
  readonly documents: Pick<DocumentRepository, 'create'>;
  readonly pdfFiles: StoredPdfDeps;
}

/** The outcome of one attempt. */
export type NewDocumentOutcome =
  /** The document is stored; the save has ended. */
  | { readonly kind: 'saved'; readonly documentId: EntityId }
  /** The details break `home-core`'s rules. This attempt wrote nothing, and the save is still open. */
  | { readonly kind: 'invalid'; readonly issues: readonly ValidationIssue<keyof DocumentPatch>[] }
  | StoredFileSaveNotDone;

/** One open save. Whoever holds it must call `end()` when its screen goes away. */
export interface NewDocumentSave {
  /**
   * Runs one attempt with `details`, the first or a retry. Never rejects. While an attempt runs, a
   * second call gets that one's outcome; once saved, every call gets `saved` again. Neither looks at
   * the `details` it is given.
   */
  save(details: NewDocumentDetails): Promise<NewDocumentOutcome>;
  /**
   * Whether an attempt may have stored the document with the details it had (ADR-0058). The next
   * one then uses those again, whatever it is given, so the form must not let the user change them.
   */
  readonly areDetailsFixed: boolean;
  /**
   * Stores `picked` instead of the PDF so far, after `source-gone` or `content-mismatch`. The save
   * stays open and still knows whether an earlier attempt may have stored the document. False, and
   * nothing changes, for a photo, while an attempt runs, while a stored file waits for its row, and
   * once the save is over. Releases neither copy.
   */
  replacePdf(picked: PickedPdf): boolean;
  /**
   * Ends the save: the confirmed discard or the lost screen (ADR-0035 "When an open save ends").
   * Drops the photo. Idempotent, and without effect once the document is saved.
   */
  end(): void;
}

/** The outcome of `openNewDocumentSave`. */
export type NewDocumentSaveStart =
  | { readonly kind: 'open'; readonly save: NewDocumentSave }
  | { readonly kind: 'refused'; readonly failure: 'restore-running' };

/** Opens a save for the file of `request`, or refuses. Writes nothing yet: `save()` does. */
export function openNewDocumentSave(
  request: NewDocumentRequest,
  deps: NewDocumentSaveDeps,
): NewDocumentSaveStart {
  const createRow =
    (fileType: DocumentInput['fileType']) =>
    (id: EntityId, filePath: string, details: NewDocumentDetails) =>
      deps.documents.create(id, {
        ...details,
        propertyId: request.propertyId,
        filePath,
        fileType,
      });
  const pdfSave =
    'picked' in request
      ? openStoredFileSave(pdfSubject(request.picked, deps, createRow('pdf')), deps)
      : null;
  const save =
    'picked' in request
      ? pdfSave
      : openStoredFileSave(
          {
            content: request.photo,
            writeFile: writeStoredDocumentPhoto,
            createRow: createRow('image'),
          },
          deps,
        );
  if (save === null) return { kind: 'refused', failure: 'restore-running' };
  return {
    kind: 'open',
    save: {
      save: async (details) => {
        // Before anything is written, so a detail that is refused costs no file. Details that this
        // call does not use must not hide what it answers instead.
        const checked = save.usesNextRow ? checkDocumentPatch(details) : null;
        if (checked?.ok === false) return { kind: 'invalid', issues: checked.error.issues };
        // A copy: what an unclear attempt may have stored is kept, and must not change afterwards.
        const outcome = await save.save({ ...details });
        return outcome.kind === 'saved' ? { kind: 'saved', documentId: outcome.id } : outcome;
      },
      get areDetailsFixed() {
        return save.isRowFixed;
      },
      replacePdf: (picked) => pdfSave?.replaceContent(picked) ?? false,
      end: save.end,
    },
  };
}

/** How `picked` is stored: copied while its copy is kept, and never once it was released. */
function pdfSubject(
  picked: PickedPdf,
  { files, pdfFiles }: NewDocumentSaveDeps,
  createRow: StoredFileSaveSubject<PickedPdf, NewDocumentDetails>['createRow'],
): StoredFileSaveSubject<PickedPdf, NewDocumentDetails> {
  return {
    createRow,
    content: picked,
    source: {
      sizeOf: ({ pdf }) => pdf.size,
      check: ({ pdf }) => checkPdfSource(files, pdfFiles, pdf),
    },
    writeFile: async (open, storedFiles, id, { pdf, whileKept }) => {
      const written = whileKept(() => writeStoredDocumentPdf(open, storedFiles, pdfFiles, id, pdf));
      return (await written) ?? { ok: false, failure: 'source-gone' };
    },
  };
}
