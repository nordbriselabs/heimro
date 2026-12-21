/**
 * Setting the reference measure of a photo in the editor (#223, spec F4): two taps on the photo
 * mark the ends of a known length (a folding rule, a tile), the user types that length in cm and
 * saves. A third tap starts the two points anew. The typed length is checked before saving
 * (`parseReferenceLength`); home-core checks its range and that both points differ before any SQL.
 * Each issue is shown next to what caused it, and the input is never lost.
 *
 * - Saving is one `calibration.set` (`save-calibration.ts`): it replaces an active calibration of
 *   the photo in one transaction, or writes nothing.
 * - A failed save keeps points and length with the message and its button: "Erneut versuchen"
 *   saves again under the same ID, "Neu laden" reads whether it landed first (an uncertain commit,
 *   `entity-exists`). Until then the photo takes no tap for the reference measure.
 * - After an error without a button (a failed rollback, a restart needed) nothing saves again, as
 *   in the forms (`save-lock.ts`).
 *
 * The state is kept in a ref as well, set with it, so two taps or presses before the next render
 * never act on an old state (a second "Speichern" never saves twice).
 */
import type { Calibration, EntityId, NormalizedPoint } from '@nordbrise/home-core';
import { useRef, useState } from 'react';

import type { ReadyDataAccess } from '../../services/data-access/data-access';
import type { RepositoryErrorKeys } from '../../services/data-access/repository-error-message';
import { needsRecheck, saveFailureKeys, type FailedSave, type NotSaved } from '../ui/save-lock';
import { parseReferenceLength, type ReferenceLengthIssue } from './reference-length';
import {
  recheckCalibration,
  saveCalibration,
  type CalibrationRejection,
  type CalibrationRequest,
} from './save-calibration';

/** Why the reference measure was not saved, shown next to its cause; nothing was written. */
export type CalibrationIssue =
  /** Fewer than two points are set. */
  | { readonly kind: 'points' }
  /** The typed length: shown next to the field. */
  | { readonly kind: ReferenceLengthIssue }
  | CalibrationRejection;

interface CalibrationState {
  /** The points set so far, at most two. */
  readonly points: readonly NormalizedPoint[];
  /** The length as typed. */
  readonly lengthText: string;
  readonly issue: CalibrationIssue | null;
  /** A reference measure whose save failed or is open; null while none waits. */
  readonly pending: CalibrationRequest | null;
  /** What the last save or "Neu laden" found, if it failed or did not land. */
  readonly outcome: FailedSave | NotSaved | null;
  /** Set while what is stored is open: "Erneut versuchen" then reads instead of saving. */
  readonly recheckPending: boolean;
}

const INITIAL: CalibrationState = {
  points: [],
  lengthText: '',
  issue: null,
  pending: null,
  outcome: null,
  recheckPending: false,
};

/** Options of `useCalibration`. */
export interface CalibrationOptions {
  readonly access: ReadyDataAccess;
  readonly photoId: EntityId;
  /** A reference measure was saved; the editor shows it and estimates lengths with it. */
  readonly onSaved: (calibration: Calibration) => void;
  /** "Neu laden" found it stored, or the Photo gone: read the editor's data again. */
  readonly onReload: () => void;
}

/** What the editor reads and calls; see `useCalibration`. */
export interface CalibrationEditing {
  /** The points set, or those of the reference measure that waits for its save. */
  readonly points: readonly NormalizedPoint[];
  readonly lengthText: string;
  readonly issue: CalibrationIssue | null;
  /** Whether a reference measure waits for its save (after a failed or uncertain one). */
  readonly waiting: boolean;
  /** The message keys of a failed save or read, or null. */
  readonly failure: RepositoryErrorKeys | null;
  /** Whether "Neu laden" found the waiting reference measure not stored. */
  readonly notSaved: boolean;
  /** Whether nothing may save any more (an error without a button). */
  readonly locked: boolean;
  /** Whether a tap on the photo sets a point now. */
  readonly tapping: boolean;
  /** Whether "Verwerfen" may drop points and length now. */
  readonly canDiscard: boolean;
  readonly tapPoint: (point: NormalizedPoint) => void;
  readonly setLengthText: (text: string) => void;
  /** "Referenzmaß speichern". */
  readonly save: () => void;
  readonly discard: () => void;
  /** "Erneut versuchen": saves the waiting reference measure again, or reads again. */
  readonly retry: () => void;
  /** "Neu laden": reads whether the waiting reference measure is stored. */
  readonly reload: () => void;
}

/** The reference measure of the Photo `photoId`; see the file comment. */
export function useCalibration({
  access,
  photoId,
  onSaved,
  onReload,
}: CalibrationOptions): CalibrationEditing {
  const [state, setState] = useState<CalibrationState>(INITIAL);
  const current = useRef(state);

  const update = (patch: Partial<CalibrationState>): void => {
    current.current = { ...current.current, ...patch };
    setState(current.current);
  };

  const isLocked = (outcome: CalibrationState['outcome']): boolean =>
    saveFailureKeys(outcome)?.action === null;

  const clear = (): void => {
    update(INITIAL);
  };

  const store = (request: CalibrationRequest): void => {
    const outcome = saveCalibration(access.repositories, request);
    switch (outcome.kind) {
      case 'saved':
        clear();
        onSaved(outcome.calibration);
        return;
      case 'rejected':
        // Refused before any SQL: nothing is stored, the input stays to be corrected.
        update({ pending: null, outcome: null, recheckPending: false, issue: outcome.rejection });
        return;
      case 'failed':
        update({ pending: request, outcome, recheckPending: needsRecheck(outcome) });
        return;
    }
  };

  const recheck = (): void => {
    const { pending } = current.current;
    if (pending === null) return;
    const found = recheckCalibration(access.repositories, pending);
    switch (found.kind) {
      case 'saved':
      case 'photo-gone':
        clear();
        onReload();
        return;
      case 'not-saved':
        update({ outcome: found, recheckPending: false });
        return;
      case 'failed':
        update({ outcome: found, recheckPending: true });
        return;
    }
  };

  const mayEdit = (): boolean => {
    const { pending, outcome } = current.current;
    return pending === null && !isLocked(outcome);
  };

  const { points, lengthText, issue, pending, outcome, recheckPending } = state;
  const locked = isLocked(outcome);
  const shownPoints = pending === null ? points : [pending.pointA, pending.pointB];

  return {
    points: shownPoints,
    lengthText,
    issue,
    waiting: pending !== null,
    failure: saveFailureKeys(outcome),
    notSaved: outcome?.kind === 'not-saved',
    locked,
    tapping: pending === null && !locked,
    canDiscard: (shownPoints.length > 0 || lengthText !== '') && !recheckPending && !locked,
    tapPoint: (point) => {
      if (!mayEdit()) return;
      const before = current.current.points;
      const next = before.length >= 2 ? [point] : [...before, point];
      const kept = current.current.issue;
      // An issue about the points is answered by the new point; one about the length stays.
      const pointIssue = kept?.kind === 'points' || kept?.kind === 'samePoints';
      update({ points: next, issue: pointIssue ? null : kept });
    },
    setLengthText: (text) => {
      if (!mayEdit()) return;
      const kept = current.current.issue;
      const pointIssue = kept?.kind === 'points' || kept?.kind === 'samePoints';
      update({ lengthText: text, issue: pointIssue ? kept : null });
    },
    save: () => {
      if (!mayEdit()) return;
      const now = current.current;
      const [pointA, pointB] = now.points;
      if (pointA === undefined || pointB === undefined) {
        update({ issue: { kind: 'points' } });
        return;
      }
      const length = parseReferenceLength(now.lengthText);
      if (!length.ok) {
        update({ issue: { kind: length.issue } });
        return;
      }
      update({ issue: null });
      store({
        calibrationId: access.newId(),
        photoId,
        pointA,
        pointB,
        realLengthCm: length.value,
      });
    },
    discard: () => {
      const now = current.current;
      if (now.recheckPending || isLocked(now.outcome)) return;
      clear();
    },
    retry: () => {
      const now = current.current;
      if (now.pending === null || isLocked(now.outcome)) return;
      if (now.recheckPending) {
        recheck();
        return;
      }
      store(now.pending);
    },
    reload: recheck,
  };
}
