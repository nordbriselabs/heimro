/**
 * Typing in the distances of the selected marking in the photo editor (#224): the reference
 * (floor, ceiling, left or right wall edge), the typed text, and the save with what may follow it.
 * Reading the text lives in `distance-input.ts`, the save in `save-distance.ts`.
 *
 * - The text is checked before anything is saved (`parseDistance`); a refused one keeps the text
 *   and names what is wrong next to the field.
 * - Each save is one repository call in its own transaction: a reference with a stored distance
 *   gets it changed, any other a new one under an ID created before the first try.
 * - A failed save keeps the text with the message and its button: "Erneut versuchen" saves the
 *   same request again, "Neu laden" reads what is stored. Until then nothing else is saved and
 *   the editor selects, moves or deletes no marking (`free`).
 * - After an error without a button (a failed rollback, a restart needed) nothing saves again, as
 *   in the forms (`save-lock.ts`).
 *
 * The text belongs to the marking it was typed for: another selected marking starts empty. The
 * state is kept in a ref as well, set with it, so two presses before the next render never save
 * twice.
 */
import type { EntityId, Measurement, MeasurementReference } from '@nordbrise/home-core';
import { useRef, useState } from 'react';

import type { ReadyDataAccess } from '../../services/data-access/data-access';
import type { RepositoryErrorKeys } from '../../services/data-access/repository-error-message';
import { saveFailureKeys, type FailedSave } from '../ui/save-lock';
import { parseDistance, type DistanceProblem } from './distance-input';
import { saveDistance, type DistanceRequest } from './save-distance';

interface DistancesState {
  /** The marking `text` was typed for; null before any input. */
  readonly annotationId: EntityId | null;
  readonly reference: MeasurementReference;
  readonly text: string;
  /** Why the typed text was refused, or null. */
  readonly problem: DistanceProblem | null;
  /** A save that failed or is open; null while none waits. */
  readonly pending: DistanceRequest | null;
  readonly outcome: FailedSave | null;
}

const INITIAL: DistancesState = {
  annotationId: null,
  reference: 'floor',
  text: '',
  problem: null,
  pending: null,
  outcome: null,
};

/** Options of `useMarkingDistances`. */
export interface MarkingDistancesOptions {
  readonly access: ReadyDataAccess;
  /** The selected marking, or null while none is selected. */
  readonly annotationId: EntityId | null;
  /** The shown distances of the selected marking, one per reference (`latestByReference`). */
  readonly stored: readonly Measurement[];
  /** A distance was saved, or what is stored is open: read the editor's data again. */
  readonly onReload: () => void;
}

/** What the editor reads and calls; see `useMarkingDistances`. */
export interface MarkingDistances {
  readonly reference: MeasurementReference;
  /** The typed text for the selected marking. */
  readonly text: string;
  readonly problem: DistanceProblem | null;
  /** The message keys of a failed save, or null. */
  readonly failure: RepositoryErrorKeys | null;
  /** Whether nothing may save any more (an error without a button). */
  readonly locked: boolean;
  /** Whether no save waits and none is locked: input, a save and other markings are open. */
  readonly free: boolean;
  readonly selectReference: (reference: MeasurementReference) => void;
  readonly changeText: (text: string) => void;
  /** "Abstand speichern": checks the text and saves it for the chosen reference. */
  readonly save: () => void;
  /** "Erneut versuchen": saves the waiting request again. */
  readonly retry: () => void;
  /** "Neu laden": drops the waiting request, keeps the text, and reads what is stored. */
  readonly reload: () => void;
}

/** The distances input of the selected marking; see the file comment. */
export function useMarkingDistances({
  access,
  annotationId,
  stored,
  onReload,
}: MarkingDistancesOptions): MarkingDistances {
  const [state, setState] = useState<DistancesState>(INITIAL);
  const current = useRef(state);

  const update = (patch: Partial<DistancesState>): void => {
    current.current = { ...current.current, ...patch };
    setState(current.current);
  };

  const isLocked = (outcome: FailedSave | null): boolean =>
    saveFailureKeys(outcome)?.action === null;

  const isFree = ({ pending, outcome }: DistancesState): boolean =>
    pending === null && !isLocked(outcome);

  const run = (request: DistanceRequest): void => {
    const outcome = saveDistance(access.repositories, request);
    if (outcome.kind === 'saved') {
      update({ text: '', problem: null, pending: null, outcome: null });
      onReload();
      return;
    }
    update({ pending: request, outcome });
  };

  const { pending, outcome } = state;
  // Input typed for another marking is not shown for this one.
  const own = state.annotationId === annotationId;

  return {
    reference: state.reference,
    text: own ? state.text : '',
    problem: own ? state.problem : null,
    failure: saveFailureKeys(outcome),
    locked: isLocked(outcome),
    free: isFree(state),
    selectReference: (reference) => {
      if (!isFree(current.current)) return;
      update({ reference, problem: null });
    },
    changeText: (text) => {
      if (!isFree(current.current) || annotationId === null) return;
      update({ annotationId, text, problem: null });
    },
    save: () => {
      const now = current.current;
      if (!isFree(now) || annotationId === null) return;
      const text = now.annotationId === annotationId ? now.text : '';
      const parsed = parseDistance(text);
      if (!parsed.ok) {
        update({ annotationId, text, problem: parsed.problem });
        return;
      }
      const existing = stored.find((measurement) => measurement.reference === now.reference);
      run({
        measurementId: existing?.id ?? access.newId(),
        stored: existing !== undefined,
        annotationId,
        reference: now.reference,
        distanceCm: parsed.distanceCm,
      });
    },
    retry: () => {
      const now = current.current;
      if (now.pending === null || isLocked(now.outcome)) return;
      run(now.pending);
    },
    reload: () => {
      if (isLocked(current.current.outcome)) return;
      update({ pending: null, outcome: null });
      onReload();
    },
  };
}
