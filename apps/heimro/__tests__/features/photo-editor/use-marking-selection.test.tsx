// The rules of selecting, moving and deleting a marking (#222) on the hook itself: the paths the
// editor's buttons never reach because it hides them (a retry with nothing waiting, a move of a
// marking that is not selected, every write after a failed rollback). The screen's own test
// shows the rest. Synthetic data only.
import { describe, expect, it, jest } from '@jest/globals';
import { DatabaseError } from '@nordbrise/home-core';
import { act, renderHook } from '@testing-library/react-native';

import { useMarkingSelection } from '../../../features/photo-editor/use-marking-selection';
import type { ReadyDataAccess } from '../../../services/data-access/data-access';
import type { Repositories } from '../../../services/data-access/guarded-repositories';
import type { AskDialog } from '../../../services/dialog';
import { syntheticAnnotation } from '../../../test-support/fake-read-access';

const PHOTO_ID = '01900000-0000-7000-8000-0000000000a1';
const LINE = syntheticAnnotation('01900000-0000-7000-8000-0000000000b1', PHOTO_ID);
const OTHER_ID = '01900000-0000-7000-8000-0000000000b2';
const POINTS = [
  { x: 0, y: 0.6 },
  { x: 1, y: 0.6 },
];

function setUp(update: () => unknown) {
  const updateSpy = jest.fn(update);
  const countCascade = jest.fn(() => ({}));
  const ask = jest.fn(() => Promise.resolve('cancel')) as unknown as AskDialog;
  const access: ReadyDataAccess = {
    kind: 'ready',
    // Only the listed methods exist; the cast is the point of a partial fake.
    repositories: {
      annotation: { update: updateSpy },
      trash: { countCascade, moveToTrash: jest.fn() },
    } as unknown as Repositories,
    newId: () => OTHER_ID,
  };
  const onMoved = jest.fn();
  const onReload = jest.fn();
  const hook = renderHook(() => useMarkingSelection({ access, onMoved, onReload, ask }));
  return { hook, updateSpy, countCascade, onMoved, onReload };
}

describe('useMarkingSelection', () => {
  it('ignores a retry, a reload and a discard while no move waits, and a move of another marking', async () => {
    const { hook, updateSpy, onReload } = setUp(() => ({ ok: true, value: LINE }));
    const { result } = await hook;

    await act(() => {
      result.current.retry();
      result.current.discardMove();
      result.current.move({ markingId: LINE.id, points: POINTS });
    });
    expect(updateSpy).not.toHaveBeenCalled();

    await act(() => {
      result.current.select(LINE.id);
    });
    await act(() => {
      result.current.move({ markingId: OTHER_ID, points: POINTS });
    });
    expect(updateSpy).not.toHaveBeenCalled();

    await act(() => {
      result.current.reload();
    });
    expect(onReload).toHaveBeenCalledTimes(1);
  });

  it('asks nothing for a delete without a selection', async () => {
    const { hook, countCascade } = setUp(() => ({ ok: true, value: LINE }));
    const { result } = await hook;

    await act(() => {
      result.current.deleteSelected('Strom, Linie');
    });

    expect(countCascade).not.toHaveBeenCalled();
  });

  it('writes and reads nothing more after a failed rollback', async () => {
    const { hook, updateSpy, countCascade, onReload, onMoved } = setUp(() => {
      throw new DatabaseError({ code: 'rollback-failed' });
    });
    const { result } = await hook;
    await act(() => {
      result.current.select(LINE.id);
    });
    await act(() => {
      result.current.move({ markingId: LINE.id, points: POINTS });
    });
    expect(result.current.locked).toBe(true);
    expect(result.current.free).toBe(false);

    await act(() => {
      result.current.retry();
      result.current.reload();
      result.current.discardMove();
      result.current.select(null);
      result.current.deleteSelected('Strom, Linie');
      result.current.move({ markingId: LINE.id, points: POINTS });
    });

    expect(updateSpy).toHaveBeenCalledTimes(1);
    expect(countCascade).not.toHaveBeenCalled();
    expect(onReload).not.toHaveBeenCalled();
    expect(onMoved).not.toHaveBeenCalled();
    expect(result.current.selectedId).toBe(LINE.id);
    expect(result.current.pendingMove).toEqual({ markingId: LINE.id, points: POINTS });
  });
});
