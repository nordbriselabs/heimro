/**
 * The Wall of a new photo as the save step holds it (#296), over `assign-wall.ts`. The home is read
 * again when the user comes back to the step, such as from "Raum anlegen" or from the trash. The
 * choice and the photo stay whatever a read or a new Wall comes to.
 */
import type { EntityId, Wall } from '@nordbrise/home-core';
import { useCallback, useRef, useState } from 'react';

import type { ReadyDataAccess } from '../../services/data-access/data-access';
import { useReloadOnReturn } from '../navigation/use-reload-on-return';
import {
  addWall,
  chooseRoom,
  chooseWall,
  isPickerOpen,
  newWallKey,
  readPlaces,
  startWallChoice,
  withAddedWall,
  withPlaces,
  type NewWall,
  type NewWallIds,
  type WallChoice,
} from './assign-wall';

/** The choice as the step uses it. */
export interface WallChoiceControl {
  readonly choice: WallChoice;
  /** Why the last new Wall was not created, or null. */
  readonly addFailure: {
    readonly error: unknown;
    /** Tries the same Wall again. */
    readonly retry: () => void;
    /** Looks whether it is stored after all, and chooses it then. */
    readonly recheck: () => void;
  } | null;
  readonly chooseRoom: (roomId: EntityId) => void;
  readonly chooseWall: (wallId: EntityId) => void;
  /** "Andere Wand wählen". */
  readonly change: () => void;
  /** Creates a Wall and chooses it. */
  readonly add: (wall: NewWall) => void;
  /** Reads the home again; stable. */
  readonly refresh: () => void;
}

/** A new Wall that was not created, and why. */
interface FailedWall {
  readonly error: unknown;
  readonly wall: NewWall;
}

/** The choice with the failed Wall of its open Room, so one never changes without the other. */
interface WallChoiceState {
  readonly choice: WallChoice;
  readonly failed: FailedWall | null;
}

/**
 * @param wall The Wall the photo was taken for; null chooses the last used one.
 * @param inRoomId Without a `wall`: the Room whose Walls are offered instead, or null.
 * @param mayChange Whether the choice may change now; stable.
 */
export function useWallChoice(
  { repositories, newId }: ReadyDataAccess,
  wall: Wall | null,
  inRoomId: EntityId | null,
  mayChange: () => boolean,
): WallChoiceControl {
  const [{ choice: first, propertyId }] = useState(() =>
    startWallChoice(repositories, wall, inRoomId),
  );
  const [{ choice, failed }, setState] = useState<WallChoiceState>({ choice: first, failed: null });
  const setFailed = (next: FailedWall | null): void =>
    setState((previous) => ({ ...previous, failed: next }));
  const ids = useRef<NewWallIds>(new Map());

  const refresh = useCallback(() => {
    const read = readPlaces(repositories, propertyId);
    // While the save holds its Wall, only the names may change.
    const isFree = mayChange();
    setState((previous) => {
      const next = isFree ? withPlaces(previous.choice, read) : { ...previous.choice, read };
      // The read can open another Room or choose a Wall: the failed Wall was not meant for that.
      const isStillAsked = isPickerOpen(next) && next.roomId === previous.choice.roomId;
      return { choice: next, failed: isStillAsked ? previous.failed : null };
    });
  }, [repositories, propertyId, mayChange]);
  useReloadOnReturn(refresh);

  const update = (next: WallChoice): void => {
    if (!mayChange()) return;
    setState({ choice: next, failed: null });
  };

  const showAdded = (wallId: EntityId, added: NewWall): void =>
    update(withAddedWall(choice, readPlaces(repositories, propertyId), wallId, added));

  const tryAdd = (added: NewWall): void => {
    if (!mayChange()) return;
    const result = addWall(repositories, newId, ids.current, added);
    if (result.kind === 'added') return showAdded(result.wallId, added);
    setFailed({ error: result.error, wall: added });
  };

  const recheckAdd = (added: NewWall): void => {
    const wallId = ids.current.get(newWallKey(added));
    try {
      const isStored = wallId !== undefined && repositories.wall.findById(wallId) !== null;
      if (isStored) return showAdded(wallId, added);
      setFailed(null);
      refresh();
    } catch (error: unknown) {
      setFailed({ error, wall: added });
    }
  };

  return {
    choice,
    addFailure:
      failed === null
        ? null
        : {
            error: failed.error,
            retry: () => tryAdd(failed.wall),
            recheck: () => recheckAdd(failed.wall),
          },
    chooseRoom: (roomId) => update(chooseRoom(choice, roomId)),
    chooseWall: (wallId) => update(chooseWall(choice, wallId)),
    change: () => update({ ...choice, isChanging: true }),
    add: tryAdd,
    refresh,
  };
}
