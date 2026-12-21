/**
 * The control points of an alignment while the user sets them (#254, ADR-0043 §3): up to two per
 * photo, in the order set, so point 1 of one photo belongs to point 1 of the other. A tap sets the
 * next point of the shown photo, a drag moves one; with two set, a tap does nothing. Saving is one
 * `photoAlignment.set` (`save-alignment.ts`), and nothing is written before it.
 *
 * - The stored alignment is read once at the start, and its points are the first ones. One that
 *   cannot be read, or is damaged, is reported in `stored`; a retry of a failed read loads its
 *   points only while the user has set none, and otherwise keeps the user's.
 * - Missing points, and points home-core refuses, are explained and stay to be corrected; the
 *   screen shows the photo they belong to.
 * - A failed save keeps the points; what may follow is the forms' rule (`save-lock.ts`). While what
 *   is stored is open, or nothing may save any more, no point changes.
 *
 * The points are kept in a ref as well, set with the state, so two taps before the next render
 * never act on old points, and a double tap on save never saves twice.
 */
import type {
  ControlPointPair,
  EntityId,
  NormalizedPoint,
  PhotoAlignment,
} from '@nordbrise/home-core';
import { useRef, useState } from 'react';

import type { ReadyDataAccess } from '../../services/data-access/data-access';
import { useSaveLock, type SaveLock } from '../ui/save-lock';
import {
  readAlignment,
  type AlignmentRead,
  type OverlayPair,
  type OverlayRole,
} from './overlay-selection';
import { recheckAlignment, saveAlignment, type AlignmentSaveOutcome } from './save-alignment';

/** How many points each photo takes (ADR-0043 §3). */
export const POINTS_PER_PHOTO = 2;

/** The points set so far on each photo, in the order set; at most two. */
export type PointsByRole = Readonly<Record<OverlayRole, readonly NormalizedPoint[]>>;

/** What the last save led to, as the screen shows it. */
export type AlignmentOutcome =
  | AlignmentSaveOutcome
  /** The photo `photo` has fewer than two points; nothing was tried. */
  | { readonly kind: 'missing-points'; readonly photo: OverlayRole };

/**
 * What reading the stored alignment found, as the screen shows it; `kept`: a retry found one, but
 * the user had already set points, which stay.
 */
export type StoredAlignment = AlignmentRead | { readonly kind: 'kept' };

/** Options of `useAlignmentPoints`. */
export interface AlignmentPointsOptions {
  readonly access: ReadyDataAccess;
  readonly pair: OverlayPair;
  /** Leaves the screen; called at most once. */
  readonly leave: () => void;
}

/** What the screen reads and calls; see the file comment. */
export interface AlignmentPoints {
  /** The photo shown now. */
  readonly role: OverlayRole;
  readonly points: PointsByRole;
  readonly stored: StoredAlignment;
  /** Reads the stored alignment again after a failed read; never drops points the user set. */
  readonly retryStored: () => void;
  readonly lock: SaveLock<AlignmentOutcome>;
  /** Whether the points can be changed and saved now. */
  readonly editable: boolean;
  readonly showPhoto: (role: OverlayRole) => void;
  /** Sets the next point of the shown photo. */
  readonly addPoint: (point: NormalizedPoint) => void;
  /** Moves the point `index` of the shown photo. */
  readonly movePoint: (index: number, point: NormalizedPoint) => void;
  /** Removes the points of the shown photo. */
  readonly clearPoints: () => void;
  readonly save: () => void;
  /** "Neu laden": reads whether the last save landed. */
  readonly reload: () => void;
}

/** The control points of `pair`; see the file comment. */
export function useAlignmentPoints({
  access,
  pair,
  leave,
}: AlignmentPointsOptions): AlignmentPoints {
  const [role, setRole] = useState<OverlayRole>('base');
  const [stored, setStored] = useState<StoredAlignment>(() =>
    readAlignment(access.repositories.photoAlignment, pair),
  );
  // In a ref as well, as the points: a double tap on the retry reads once.
  const storedNow = useRef(stored);
  const [points, setPoints] = useState<PointsByRole>(() =>
    storedPoints(stored.kind === 'stored' ? stored.alignment : null),
  );
  const current = useRef(points);
  // Created on the first save and kept for every retry.
  const alignmentId = useRef<EntityId | null>(null);
  const lock = useSaveLock<AlignmentOutcome>({ leave });
  const { outcome } = lock;

  const replacePoints = (next: PointsByRole): void => {
    current.current = next;
    setPoints(next);
    // The message was about the old points; they are checked again on the next save.
    if (outcome?.kind === 'refused' || outcome?.kind === 'missing-points') lock.show(null);
  };

  const change = (next: readonly NormalizedPoint[]): void => {
    if (lock.mayWrite()) replacePoints({ ...current.current, [role]: next });
  };

  const retryStored = (): void => {
    if (storedNow.current.kind !== 'failed' || !lock.mayWrite()) return;
    const read = readAlignment(access.repositories.photoAlignment, pair);
    const { base, overlay } = current.current;
    const hasOwnPoints = base.length + overlay.length > 0;
    storedNow.current = read.kind === 'stored' && hasOwnPoints ? { kind: 'kept' } : read;
    setStored(storedNow.current);
    if (storedNow.current.kind === 'stored') {
      replacePoints(storedPoints(storedNow.current.alignment));
    }
  };

  const request = () => {
    alignmentId.current ??= access.newId();
    return {
      alignmentId: alignmentId.current,
      basePhotoId: pair.baseId,
      overlayPhotoId: pair.overlayId,
    };
  };

  const save = (): void => {
    if (!lock.mayWrite()) return;
    const controlPoints = pairsOf(current.current);
    if (controlPoints === null) {
      const photo = current.current.base.length < POINTS_PER_PHOTO ? 'base' : 'overlay';
      setRole(photo);
      lock.show({ kind: 'missing-points', photo });
      return;
    }
    const result = saveAlignment(access.repositories, { ...request(), controlPoints });
    lock.show(result);
    if (result.kind === 'saved') lock.leaveOnce();
    else if (result.kind === 'refused' && result.refusal.kind === 'points-too-close') {
      setRole(result.refusal.photo);
    }
  };

  return {
    role,
    points,
    stored,
    retryStored,
    lock,
    editable: !lock.writesHidden && !isFinal(outcome),
    showPhoto: setRole,
    addPoint: (point) => {
      const before = current.current[role];
      if (before.length < POINTS_PER_PHOTO) change([...before, point]);
    },
    movePoint: (index, point) => {
      change(current.current[role].map((kept, position) => (position === index ? point : kept)));
    },
    clearPoints: () => change([]),
    save,
    reload: () => lock.recheck(() => recheckAlignment(access.repositories, request())),
  };
}

/** Whether no other points can help: the photos themselves cannot be aligned (ADR-0043 §1). */
function isFinal(outcome: SaveLock<AlignmentOutcome>['outcome']): boolean {
  return (
    outcome?.kind === 'refused' &&
    (outcome.refusal.kind === 'invalid-photo-size' || outcome.refusal.kind === 'different-walls')
  );
}

function storedPoints(stored: PhotoAlignment | null): PointsByRole {
  const pairs = stored?.controlPoints ?? [];
  return { base: pairs.map(({ base }) => base), overlay: pairs.map(({ overlay }) => overlay) };
}

/** The points as the two pairs of ADR-0043 §3, or null while one is missing. */
function pairsOf({
  base: [base1, base2],
  overlay: [overlay1, overlay2],
}: PointsByRole): readonly [ControlPointPair, ControlPointPair] | null {
  if (base1 === undefined || base2 === undefined) return null;
  if (overlay1 === undefined || overlay2 === undefined) return null;
  return [
    { base: base1, overlay: overlay1 },
    { base: base2, overlay: overlay2 },
  ];
}
