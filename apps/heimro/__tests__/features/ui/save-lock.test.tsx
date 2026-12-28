// The shared rules of what may follow a save. The forms' own tests show them through the screens;
// here the rules themselves, including the paths no form reaches today.
import { describe, expect, it, jest } from '@jest/globals';
import { DatabaseError } from '@nordbrise/home-core';
import { act, renderHook } from '@testing-library/react-native';

import {
  needsRecheck,
  saveFailureKeys,
  useSaveLock,
  type SaveRecheck,
  type ShownOutcome,
} from '../../../features/ui/save-lock';
import { RestartRequiredError } from '../../../services/data-access/guarded-repositories';

/** The outcomes of a synthetic form. */
type Outcome =
  | { readonly kind: 'saved' }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'failed'; readonly error: unknown };

const uncertainCommit: Outcome = {
  kind: 'failed',
  error: new DatabaseError({ code: 'write-failed', step: 'commit', reason: 'error', entity: null }),
};
const rollbackFailed: Outcome = {
  kind: 'failed',
  error: new DatabaseError({ code: 'rollback-failed' }),
};
const writeFailed: Outcome = {
  kind: 'failed',
  error: new DatabaseError({
    code: 'write-failed',
    step: 'statement',
    reason: 'error',
    entity: null,
  }),
};
const readFailed: SaveRecheck = {
  kind: 'failed',
  error: new DatabaseError({ code: 'read-failed', entity: 'room' }),
};

async function renderLock(opensRecheck?: (outcome: ShownOutcome<Outcome> | null) => boolean) {
  const leave = jest.fn<() => void>();
  const { result } = await renderHook(() => useSaveLock<Outcome>({ leave, opensRecheck }));
  return { leave, result };
}

describe('saveFailureKeys', () => {
  it('maps only a failed outcome', () => {
    expect(saveFailureKeys(null)).toBeNull();
    expect(saveFailureKeys({ kind: 'invalid' })).toBeNull();
    expect(saveFailureKeys(rollbackFailed)?.title).toBe('dataAccess.error.restartRequiredTitle');
  });
});

describe('needsRecheck', () => {
  it('holds saving back only where the message offers "Neu laden"', () => {
    expect(needsRecheck(uncertainCommit)).toBe(true);
    expect(needsRecheck(writeFailed)).toBe(false);
    expect(needsRecheck(rollbackFailed)).toBe(false);
    expect(needsRecheck(null)).toBe(false);
  });
});

describe('useSaveLock', () => {
  it('starts open', async () => {
    const { result } = await renderLock();

    expect(result.current.outcome).toBeNull();
    expect(result.current.failure).toBeNull();
    expect(result.current.writesHidden).toBe(false);
    expect(result.current.mayWrite()).toBe(true);
  });

  it('keeps saving open after a failed write that offers "Erneut versuchen"', async () => {
    const { result } = await renderLock();

    await act(() => result.current.show(writeFailed));

    expect(result.current.failure?.action?.kind).toBe('retry');
    expect(result.current.recheckPending).toBe(false);
    expect(result.current.writesHidden).toBe(false);
    expect(result.current.mayWrite()).toBe(true);
  });

  it('locks after a failed rollback, also through a render from before it', async () => {
    const { result } = await renderLock();
    const lock = result.current;

    await act(() => lock.show(rollbackFailed));

    // The lock read through the render before still says no: it is a ref, set with the state.
    expect(lock.mayWrite()).toBe(false);
    expect(result.current.writesHidden).toBe(true);
    expect(result.current.recheckPending).toBe(false);
  });

  it('locks when the data access refused the save after a failed rollback elsewhere (#403)', async () => {
    const { result } = await renderLock();

    await act(() => result.current.show({ kind: 'failed', error: new RestartRequiredError() }));

    expect(result.current.failure?.title).toBe('dataAccess.error.restartRequiredTitle');
    expect(result.current.failure?.action).toBeNull();
    expect(result.current.writesHidden).toBe(true);
    expect(result.current.recheckPending).toBe(false);
    expect(result.current.mayWrite()).toBe(false);
  });

  it('says whether the save may have landed (#600)', async () => {
    const { result } = await renderLock();
    const maybeSavedAfter = async (shown: Outcome | null) => {
      await act(() => result.current.show(shown));
      return result.current.maybeSaved;
    };

    expect(result.current.maybeSaved).toBe(false);
    expect(await maybeSavedAfter({ kind: 'invalid' })).toBe(false);
    expect(await maybeSavedAfter(writeFailed)).toBe(false);
    // Refused before anything was written.
    expect(await maybeSavedAfter({ kind: 'failed', error: new RestartRequiredError() })).toBe(
      false,
    );
    expect(await maybeSavedAfter(rollbackFailed)).toBe(true);
    expect(await maybeSavedAfter(uncertainCommit)).toBe(true);
    await act(() => result.current.recheck(() => readFailed));
    expect(result.current.maybeSaved).toBe(true);
    await act(() => result.current.recheck(() => ({ kind: 'not-saved' })));
    expect(result.current.maybeSaved).toBe(false);
  });

  it('locks after an uncertain commit until "Neu laden" reads, and keeps the lock on a failed read', async () => {
    const { result } = await renderLock();

    await act(() => result.current.show(uncertainCommit));
    expect(result.current.recheckPending).toBe(true);
    expect(result.current.mayWrite()).toBe(false);

    await act(() => result.current.recheck(() => readFailed));

    expect(result.current.outcome).toBe(readFailed);
    expect(result.current.failure?.action?.kind).toBe('retry');
    expect(result.current.recheckPending).toBe(true);
    expect(result.current.writesHidden).toBe(true);
    expect(result.current.mayWrite()).toBe(false);
  });

  it('opens saving with a notice when "Neu laden" finds nothing saved', async () => {
    const { result, leave } = await renderLock();
    await act(() => result.current.show(uncertainCommit));

    await act(() => result.current.recheck(() => ({ kind: 'not-saved' })));

    expect(result.current.outcome).toEqual({ kind: 'not-saved' });
    expect(result.current.recheckPending).toBe(false);
    expect(result.current.mayWrite()).toBe(true);
    expect(leave).not.toHaveBeenCalled();
  });

  it('opens saving without a notice when "Neu laden" cannot tell', async () => {
    const { result } = await renderLock();
    await act(() => result.current.show(uncertainCommit));

    await act(() => result.current.recheck(() => ({ kind: 'stay' })));

    expect(result.current.outcome).toBeNull();
    expect(result.current.mayWrite()).toBe(true);
  });

  it.each<SaveRecheck>([{ kind: 'saved' }, { kind: 'leave' }])(
    'leaves once when "Neu laden" finds $kind, and then neither saves nor reads again',
    async (found) => {
      const { result, leave } = await renderLock();
      await act(() => result.current.show(uncertainCommit));

      await act(() => result.current.recheck(() => found));
      const read = jest.fn<() => SaveRecheck>(() => ({ kind: 'saved' }));
      await act(() => result.current.recheck(read));

      expect(leave).toHaveBeenCalledTimes(1);
      expect(read).not.toHaveBeenCalled();
      expect(result.current.mayWrite()).toBe(false);
    },
  );

  it('follows the strategy a form gives for what holds saving back', async () => {
    const { result } = await renderLock((outcome) => outcome?.kind === 'invalid');

    await act(() => result.current.show(uncertainCommit));
    expect(result.current.recheckPending).toBe(false);
    expect(result.current.mayWrite()).toBe(true);

    await act(() => result.current.show({ kind: 'invalid' }));
    expect(result.current.recheckPending).toBe(true);
    expect(result.current.writesHidden).toBe(true);
  });
});
