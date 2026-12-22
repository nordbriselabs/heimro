/**
 * The transform of an alignment while the user adjusts it by hand (#255): it starts as stored,
 * every gesture and button changes it here only, and saving is one `photoAlignment.update`
 * (`save-fine-tuning.ts`). Nothing is written before it, so leaving keeps the stored alignment.
 *
 * A failed or refused save keeps the adjustment; what may follow is the forms' rule
 * (`save-lock.ts`). While what is stored is open, or nothing may save any more, nothing changes.
 *
 * The transform is kept in a ref as well, set with the state: zoom, turn and move of one gesture
 * come as separate events before the next render, and each builds on the one before.
 */
import type { AlignmentTransform, PhotoAlignment } from '@nordbrise/home-core';
import { useRef, useState } from 'react';

import type { ReadyDataAccess } from '../../services/data-access/data-access';
import type { PhotoPixelSize } from '../photo-editor/marking-geometry';
import { useSaveLock, type SaveLock } from '../ui/save-lock';
import { adjustTransform, type TransformChange } from './fine-tune-geometry';
import type { AlignmentSaveOutcome } from './save-alignment';
import { recheckFineTuning, saveFineTuning } from './save-fine-tuning';

/** Options of `useFineTuning`. */
export interface FineTuningOptions {
  readonly access: ReadyDataAccess;
  /** The alignment as stored when the screen opened. */
  readonly alignment: PhotoAlignment;
  readonly base: PhotoPixelSize;
  /** Leaves the screen; called at most once. */
  readonly leave: () => void;
}

/** What the screen reads and calls; see the file comment. */
export interface FineTuning {
  readonly transform: AlignmentTransform;
  readonly lock: SaveLock<AlignmentSaveOutcome>;
  /** Whether the alignment can be adjusted and saved now. */
  readonly editable: boolean;
  /** Applies a change; what it leaves out stays as it is, the pivot then is the photo's centre. */
  readonly adjust: (change: Partial<TransformChange>) => void;
  /** Back to the transform the screen opened with. */
  readonly reset: () => void;
  readonly save: () => void;
  /** "Neu laden": reads whether the last save landed. */
  readonly reload: () => void;
}

const NO_CHANGE: TransformChange = {
  scale: 1,
  degrees: 0,
  pivot: { x: 0.5, y: 0.5 },
  move: { x: 0, y: 0 },
};

/** Adjusting `alignment` by hand; see the file comment. */
export function useFineTuning({ access, alignment, base, leave }: FineTuningOptions): FineTuning {
  const [transform, setTransform] = useState(alignment.transform);
  const current = useRef(transform);
  const lock = useSaveLock<AlignmentSaveOutcome>({ leave });
  const { outcome } = lock;

  const replace = (next: AlignmentTransform): void => {
    if (!lock.mayWrite()) return;
    current.current = next;
    setTransform(next);
    // The message was about the old transform; the next save checks again.
    if (outcome?.kind === 'refused') lock.show(null);
  };

  return {
    transform,
    lock,
    editable: !lock.writesHidden && !isFinal(outcome),
    adjust: (change) => {
      replace(adjustTransform(current.current, { ...NO_CHANGE, ...change }, base));
    },
    reset: () => replace(alignment.transform),
    save: () => {
      if (!lock.mayWrite()) return;
      const result = saveFineTuning(access.repositories, alignment.id, current.current);
      lock.show(result);
      if (result.kind === 'saved') lock.leaveOnce();
    },
    reload: () =>
      lock.recheck(() => recheckFineTuning(access.repositories, alignment, current.current)),
  };
}

/** Whether no other transform can help: the photos or the stored points are the reason. */
function isFinal(outcome: SaveLock<AlignmentSaveOutcome>['outcome']): boolean {
  return (
    outcome?.kind === 'refused' &&
    (outcome.refusal.kind === 'invalid-photo-size' || outcome.refusal.kind === 'points-too-close')
  );
}
