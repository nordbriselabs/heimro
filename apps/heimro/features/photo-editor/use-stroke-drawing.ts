/**
 * The state of drawing a stroke in the photo editor (#220): the chosen utility and shape, the
 * points set so far, and the save of each finished stroke with what may follow it. The rules of a
 * stroke live in `stroke-drawing.ts`, the save in `save-stroke.ts`. A point (#221) is a stroke of
 * one tap; it needs a chosen label first, whose German text is stored as its `label`.
 *
 * - Each finished stroke is saved at once, with one repository call under an ID created when it
 *   is finished. A failed save keeps the stroke on the photo with the message and its button:
 *   "Erneut versuchen" saves it again under the same ID, "Neu laden" reads whether it landed
 *   first (an uncertain commit, `entity-exists`). Until then no tap sets a point.
 * - After an error without a button (a failed rollback, a restart needed, an unreadable stored
 *   value) nothing saves again, as in the forms (`save-lock.ts`).
 * - Nothing saved before is touched by a failed save: each save is its own transaction.
 *
 * The state is kept in a ref as well, set with it, so two taps or presses before the next render
 * never act on an old state (a second "Fertig" never saves the stroke twice).
 */
import type { Annotation, EntityId, NormalizedPoint } from '@nordbrise/home-core';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { ReadyDataAccess } from '../../services/data-access/data-access';
import type { RepositoryErrorKeys } from '../../services/data-access/repository-error-message';
import { needsRecheck, saveFailureKeys, type FailedSave, type NotSaved } from '../ui/save-lock';
import type { DraftStroke } from './marking-layer';
import { recheckStroke, saveStroke, type StrokeRequest } from './save-stroke';
import {
  addStrokePoint,
  canFinishStroke,
  canSwitchStrokeKind,
  type PointLabel,
  type StrokeKind,
} from './stroke-drawing';
import type { UtilityType } from './utility-colors';

/** What the drawing state holds. */
interface DrawingState {
  /** The utility of the next stroke; null until the user picks one, and no tap draws before. */
  readonly utility: UtilityType | null;
  readonly kind: StrokeKind;
  /** The label of the next point (#221); null until the user picks one, and no tap sets one before. */
  readonly pointLabel: PointLabel | null;
  /** The points of the stroke being drawn. */
  readonly points: readonly NormalizedPoint[];
  /** A finished stroke whose save failed or is open; null while none waits. */
  readonly pending: StrokeRequest | null;
  /** What the last save or "Neu laden" found, if it failed or did not land. */
  readonly outcome: FailedSave | NotSaved | null;
  /** Set while what is stored is open: "Erneut versuchen" then reads instead of saving. */
  readonly recheckPending: boolean;
}

const INITIAL: DrawingState = {
  utility: null,
  kind: 'line',
  pointLabel: null,
  points: [],
  pending: null,
  outcome: null,
  recheckPending: false,
};

/** Options of `useStrokeDrawing`. */
export interface StrokeDrawingOptions {
  readonly access: ReadyDataAccess;
  readonly photoId: EntityId;
  /** A stroke was saved; the editor shows it with the stored markings. */
  readonly onSaved: (annotation: Annotation) => void;
  /** "Neu laden" found the stroke stored, or the Photo gone: read the editor's data again. */
  readonly onReload: () => void;
}

/** What the editor reads and calls; see `useStrokeDrawing`. */
export interface StrokeDrawing {
  readonly utility: UtilityType | null;
  readonly kind: StrokeKind;
  /** The label of the next point, or null while none is chosen. */
  readonly pointLabel: PointLabel | null;
  /** The points of the stroke being drawn, or of the finished stroke that waits for its save. */
  readonly points: readonly NormalizedPoint[];
  /** What the drawing layer shows above the markings; null while nothing is drawn. */
  readonly draft: DraftStroke | null;
  /** Whether a finished stroke waits for its save (after a failed or uncertain one). */
  readonly waiting: boolean;
  /** The message keys of a failed save or read, or null. */
  readonly failure: RepositoryErrorKeys | null;
  /** Whether "Neu laden" found the waiting stroke not stored. */
  readonly notSaved: boolean;
  /** Whether nothing may save any more (an error without a button). */
  readonly locked: boolean;
  /** Whether a tap on the photo sets a point now. */
  readonly drawing: boolean;
  readonly canFinish: boolean;
  /** Whether "Verwerfen" may drop the stroke now. */
  readonly canDiscard: boolean;
  readonly canSwitchTo: (kind: StrokeKind) => boolean;
  readonly selectUtility: (utility: UtilityType) => void;
  readonly selectKind: (kind: StrokeKind) => void;
  readonly selectPointLabel: (label: PointLabel) => void;
  readonly tapPoint: (point: NormalizedPoint) => void;
  readonly finish: () => void;
  readonly discard: () => void;
  /** "Erneut versuchen": saves the waiting stroke again, or reads again after a failed read. */
  readonly retry: () => void;
  /** "Neu laden": reads whether the waiting stroke is stored. */
  readonly reload: () => void;
}

/** The drawing of strokes on the Photo `photoId`; see the file comment. */
export function useStrokeDrawing({
  access,
  photoId,
  onSaved,
  onReload,
}: StrokeDrawingOptions): StrokeDrawing {
  const { t } = useTranslation();
  const [state, setState] = useState<DrawingState>(INITIAL);
  const current = useRef(state);

  const update = (patch: Partial<DrawingState>): void => {
    current.current = { ...current.current, ...patch };
    setState(current.current);
  };

  const isLocked = (outcome: DrawingState['outcome']): boolean =>
    saveFailureKeys(outcome)?.action === null;

  /** Drops the stroke and every message: after a save that landed, or by "Verwerfen". */
  const clearStroke = (): void => {
    update({ points: [], pending: null, outcome: null, recheckPending: false });
  };

  const save = (request: StrokeRequest): void => {
    const outcome = saveStroke(access.repositories, request);
    if (outcome.kind === 'saved') {
      clearStroke();
      onSaved(outcome.annotation);
      return;
    }
    update({ pending: request, outcome, recheckPending: needsRecheck(outcome) });
  };

  const finishWith = (points: readonly NormalizedPoint[]): void => {
    const { utility, kind, pointLabel } = current.current;
    if (utility === null) return;
    // The text is fixed here and kept in the request, so every retry stores the same label.
    const label =
      kind === 'point' && pointLabel !== null
        ? t(`photoEditor.draw.pointLabel.${pointLabel}`)
        : null;
    save({ strokeId: access.newId(), photoId, stroke: { kind, utility, points, label } });
  };

  const recheck = (): void => {
    const { pending } = current.current;
    if (pending === null) return;
    const found = recheckStroke(access.repositories, pending);
    switch (found.kind) {
      case 'saved':
      case 'photo-gone':
        clearStroke();
        onReload();
        return;
      case 'not-saved':
        // Nothing of the stroke is stored: saving it again is the step.
        update({ outcome: found, recheckPending: false });
        return;
      case 'failed':
        // What is stored is still open until a read succeeds.
        update({ outcome: found, recheckPending: true });
        return;
    }
  };

  /** Whether a point would miss its label: in point mode, no point is set before one is chosen. */
  const missesLabel = ({ kind, pointLabel }: DrawingState): boolean =>
    kind === 'point' && pointLabel === null;

  const mayDraw = (): boolean => {
    const { utility, pending, outcome } = current.current;
    return (
      utility !== null && pending === null && !isLocked(outcome) && !missesLabel(current.current)
    );
  };

  const { utility, kind, pointLabel, points, pending, outcome, recheckPending } = state;
  const locked = isLocked(outcome);
  const shownPoints = pending?.stroke.points ?? points;
  const shownUtility = pending?.stroke.utility ?? utility;

  return {
    utility,
    kind,
    pointLabel,
    points: shownPoints,
    draft:
      shownUtility === null || shownPoints.length === 0
        ? null
        : { utility: shownUtility, points: shownPoints },
    waiting: pending !== null,
    failure: saveFailureKeys(outcome),
    notSaved: outcome?.kind === 'not-saved',
    locked,
    drawing: utility !== null && pending === null && !locked && !missesLabel(state),
    canFinish: pending === null && !locked && canFinishStroke(kind, points),
    canDiscard: shownPoints.length > 0 && !recheckPending && !locked,
    canSwitchTo: (to) => pending === null && canSwitchStrokeKind(to, points),
    selectUtility: (next) => {
      if (current.current.pending !== null) return;
      update({ utility: next });
    },
    selectKind: (next) => {
      const now = current.current;
      if (now.pending !== null || !canSwitchStrokeKind(next, now.points)) return;
      update({ kind: next });
    },
    selectPointLabel: (next) => {
      if (current.current.pending !== null) return;
      update({ pointLabel: next });
    },
    tapPoint: (point) => {
      if (!mayDraw()) return;
      const added = addStrokePoint(current.current.kind, current.current.points, point);
      if (added.finished) {
        update({ points: [] });
        finishWith(added.points);
        return;
      }
      update({ points: added.points });
    },
    finish: () => {
      const now = current.current;
      if (!mayDraw() || !canFinishStroke(now.kind, now.points)) return;
      const finished = now.points;
      update({ points: [] });
      finishWith(finished);
    },
    discard: () => {
      const now = current.current;
      if (now.recheckPending || isLocked(now.outcome)) return;
      clearStroke();
    },
    retry: () => {
      const now = current.current;
      if (now.pending === null || isLocked(now.outcome)) return;
      if (now.recheckPending) {
        recheck();
        return;
      }
      save(now.pending);
    },
    reload: recheck,
  };
}
