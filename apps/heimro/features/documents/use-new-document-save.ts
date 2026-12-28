/**
 * The save of the form of a new document (#476) over `openNewDocumentSave` (ADR-0060 §1). It is open
 * from the moment the form shows until the document is stored, the user gives it up or the screen is
 * lost, so no restore replaces the data under a photo and typed details. Every retry goes to that
 * same save, so no retry and no double tap stores the document twice.
 */
import type { DocumentPatch, EntityId, ValidationIssue } from '@nordbrise/home-core';
import { useCallback, useEffect, useRef, useState } from 'react';

import type { VerifiedJpeg } from '../../domain/photos/verified-jpeg';
import type { ReadyDataAccess } from '../../services/data-access/data-access';
import type {
  NewDocumentDetails,
  NewDocumentRequest,
  NewDocumentSave,
  NewDocumentSaveStart,
} from '../../services/documents/save-new-document';
import type { StoredFileSaveProblem } from '../../services/files/stored-file-save-message';

/** Opens the save on the device (`openNewDocumentSaveOnDevice`). */
export type OpenNewDocumentSave = (
  request: NewDocumentRequest,
  access: ReadyDataAccess,
) => NewDocumentSaveStart;

/** Where the save stands. */
export type NewDocumentSaveView =
  /** Nothing was tried yet. */
  | { readonly kind: 'editing' }
  /** `maybeSaved`: an earlier attempt may have stored the document (ADR-0058). */
  | { readonly kind: 'saving'; readonly maybeSaved: boolean }
  | {
      readonly kind: 'failed';
      readonly problem: StoredFileSaveProblem;
      /** Whether the next attempt uses the details of an earlier one (`areDetailsFixed`). */
      readonly areDetailsFixed: boolean;
    };

/** What the save needs; the photo, the home and the access stay the same for one form. */
export interface NewDocumentSaveOptions {
  readonly photo: VerifiedJpeg;
  readonly propertyId: EntityId;
  readonly access: ReadyDataAccess;
  readonly openSave: OpenNewDocumentSave;
  /** Called once, after the document is stored. */
  readonly onSaved: () => void;
  /** An attempt wrote nothing because `home-core` refuses these fields. */
  readonly onInvalid: (issues: readonly ValidationIssue<keyof DocumentPatch>[]) => void;
}

/** The save as the form uses it. */
export interface NewDocumentSaveControl {
  readonly view: NewDocumentSaveView;
  /** Saves with `details`, or tries again; does nothing while an attempt runs. */
  readonly save: (details: NewDocumentDetails) => void;
  /** Whether the details may change now; reads the save itself, not the last render's view. */
  readonly mayEdit: () => boolean;
  /** The confirmed discard: no later step stores the document. */
  readonly end: () => void;
}

export function useNewDocumentSave(options: NewDocumentSaveOptions): NewDocumentSaveControl {
  const { photo, propertyId, access, openSave, onSaved, onInvalid } = options;
  const [view, setView] = useState<NewDocumentSaveView>({ kind: 'editing' });
  /** Null once the save has ended, or while a restore refused it. */
  const open = useRef<NewDocumentSave | null>(null);
  const isSaving = useRef(false);

  const end = useCallback(() => {
    open.current?.end();
    open.current = null;
  }, []);
  // The lost screen ends the save as well (ADR-0035 "When an open save ends").
  useEffect(() => {
    const start = openSave({ photo, propertyId }, access);
    if (start.kind === 'open') open.current = start.save;
    else setView({ kind: 'failed', problem: { failure: start.failure }, areDetailsFixed: false });
    return end;
  }, [photo, propertyId, access, openSave, end]);

  const save = (details: NewDocumentDetails): void => {
    const current = open.current;
    if (current === null || isSaving.current) return;
    isSaving.current = true;
    const maybeSaved = view.kind === 'failed' && view.problem.maybeSaved === true;
    setView({ kind: 'saving', maybeSaved });
    void current.save(details).then((outcome) => {
      isSaving.current = false;
      // Ended meanwhile: the form is gone or going.
      if (open.current !== current) return;
      switch (outcome.kind) {
        case 'saved':
          return onSaved();
        case 'invalid':
          setView(view);
          return onInvalid(outcome.issues);
        case 'failed':
          setView({
            kind: 'failed',
            problem: outcome,
            areDetailsFixed: current.areDetailsFixed,
          });
      }
    });
  };

  return {
    view,
    save,
    mayEdit: () => !isSaving.current && open.current?.areDetailsFixed === false,
    end,
  };
}
