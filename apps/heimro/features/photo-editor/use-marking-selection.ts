/**
 * Selecting, moving and deleting a marking in the photo editor (#222). A tap picks the nearest
 * marking (`nearestMarking`), dragging it moves it, and the new points are saved when the finger
 * lifts (`save-move.ts`). "Markierung löschen" runs the shared delete flow (`useCascadeDelete`,
 * kind `'annotation'`): it asks first and moves the marking with its measurements to the trash as
 * one group, restorable from there (#216).
 *
 * - A failed move keeps the marking at its new place with the message and its button: "Erneut
 *   versuchen" saves the same points again, "Neu laden" reads what is stored. "Verschieben
 *   verwerfen" shows the marking where it is stored. Until then no other marking is selected,
 *   moved or deleted.
 * - After an error whose button is "Neu laden" (an uncertain commit, the marking gone) what is
 *   stored is open (`needsRecheck`): the move may have landed. Then there is no "Verschieben
 *   verwerfen", which would show the old place without knowing it; only "Neu laden" leads out.
 * - After an error without a button (a failed rollback, a restart needed) nothing saves again,
 *   as in the forms (`save-lock.ts`).
 * - Nothing else is touched: each move and each delete is its own transaction; the photo and its
 *   file are never written.
 *
 * The state is kept in a ref as well, set with it, so two gestures before the next render never
 * act on an old state.
 */
import type { Annotation, EntityId } from '@nordbrise/home-core';
import { useRef, useState } from 'react';

import type { ReadyDataAccess } from '../../services/data-access/data-access';
import type { RepositoryErrorKeys } from '../../services/data-access/repository-error-message';
import type { AskDialog } from '../../services/dialog';
import { useCascadeDelete } from '../trash/use-cascade-delete';
import { needsRecheck, saveFailureKeys, type FailedSave } from '../ui/save-lock';
import { saveMove, type MoveRequest } from './save-move';

interface SelectionState {
  /** The selected marking, or null. */
  readonly selectedId: EntityId | null;
  /** A move whose save failed or is open; null while none waits. */
  readonly pending: MoveRequest | null;
  /** What the last save of a move found, if it failed. */
  readonly outcome: FailedSave | null;
}

const INITIAL: SelectionState = { selectedId: null, pending: null, outcome: null };

/** Options of `useMarkingSelection`. */
export interface MarkingSelectionOptions {
  readonly access: ReadyDataAccess;
  /** A move was saved; the editor shows the marking with its stored points. */
  readonly onMoved: (annotation: Annotation) => void;
  /** A marking went to the trash, or what is stored is open: read the editor's data again. */
  readonly onReload: () => void;
  /** The dialogs of the delete flow; the platform's `Alert` unless a test passes its own. */
  readonly ask?: AskDialog;
}

/** What the editor reads and calls; see `useMarkingSelection`. */
export interface MarkingSelection {
  readonly selectedId: EntityId | null;
  /** The move that waits for its save, shown in place of the stored points; null for none. */
  readonly pendingMove: MoveRequest | null;
  /** The message keys of a failed move, or null. */
  readonly failure: RepositoryErrorKeys | null;
  /** Whether nothing may save any more (an error without a button). */
  readonly locked: boolean;
  /** Whether the selected marking may be dragged, deleted, or another one selected now. */
  readonly free: boolean;
  /**
   * Whether "Verschieben verwerfen" may drop the waiting move: one waits, and its failure leaves
   * nothing open (not after an error without a button, nor one whose button is "Neu laden").
   */
  readonly canDiscard: boolean;
  readonly select: (id: EntityId | null) => void;
  /** The finger lifted after dragging the marking `markingId` to `points`: save them. */
  readonly move: (request: MoveRequest) => void;
  /** "Erneut versuchen": saves the waiting move again. */
  readonly retry: () => void;
  /** "Neu laden": drops the waiting move and reads what is stored. */
  readonly reload: () => void;
  /** "Verschieben verwerfen": drops the waiting move. */
  readonly discardMove: () => void;
  /** "Markierung löschen": asks, then moves the selected marking, named `name`, to the trash. */
  readonly deleteSelected: (name: string) => void;
}

/** The selection of markings of the editor; see the file comment. */
export function useMarkingSelection({
  access,
  onMoved,
  onReload,
  ask,
}: MarkingSelectionOptions): MarkingSelection {
  const [state, setState] = useState<SelectionState>(INITIAL);
  const current = useRef(state);

  const update = (patch: Partial<SelectionState>): void => {
    current.current = { ...current.current, ...patch };
    setState(current.current);
  };

  const isLocked = (outcome: FailedSave | null): boolean =>
    saveFailureKeys(outcome)?.action === null;

  const isFree = ({ pending, outcome }: SelectionState): boolean =>
    pending === null && !isLocked(outcome);

  const mayDiscard = ({ pending, outcome }: SelectionState): boolean =>
    pending !== null && !isLocked(outcome) && !needsRecheck(outcome);

  const startDelete = useCascadeDelete({
    onDeleted: () => {
      update({ selectedId: null });
      onReload();
    },
    onReload,
    ask,
  });

  const save = (request: MoveRequest): void => {
    const outcome = saveMove(access.repositories, request);
    if (outcome.kind === 'saved') {
      update({ pending: null, outcome: null });
      onMoved(outcome.annotation);
      return;
    }
    update({ pending: request, outcome });
  };

  const { selectedId, pending, outcome } = state;
  const locked = isLocked(outcome);

  return {
    selectedId,
    pendingMove: pending,
    failure: saveFailureKeys(outcome),
    locked,
    free: isFree(state),
    canDiscard: mayDiscard(state),
    select: (id) => {
      if (!isFree(current.current)) return;
      update({ selectedId: id });
    },
    move: (request) => {
      if (!isFree(current.current) || request.markingId !== current.current.selectedId) return;
      save(request);
    },
    retry: () => {
      const now = current.current;
      if (now.pending === null || isLocked(now.outcome)) return;
      save(now.pending);
    },
    reload: () => {
      if (isLocked(current.current.outcome)) return;
      update({ pending: null, outcome: null });
      onReload();
    },
    discardMove: () => {
      if (!mayDiscard(current.current)) return;
      update({ pending: null, outcome: null });
    },
    deleteSelected: (name) => {
      const now = current.current;
      const id = now.selectedId;
      if (id === null || !isFree(now)) return;
      const root = { entity: 'annotation', id } as const;
      startDelete({
        kind: 'annotation',
        name,
        countCascade: () => access.repositories.trash.countCascade(root),
        moveToTrash: () => access.repositories.trash.moveToTrash(root),
      });
    },
  };
}
