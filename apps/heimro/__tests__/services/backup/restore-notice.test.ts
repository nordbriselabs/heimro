import { afterEach, describe, expect, it, jest } from '@jest/globals';

import {
  endInterruptedRestoreNoticeHold,
  holdInterruptedRestoreNotice,
  keepNoticeTrueAfterRestore,
  needsInterruptedRestoreNotice,
  raiseInterruptedRestoreNotice,
  type RestoreNoticeScope,
  showInterruptedRestoreNotice,
} from '../../../services/backup/restore-notice';

describe('needsInterruptedRestoreNotice', () => {
  it.each<[string, string[], boolean]>([
    ['restore-staging/ without the notice file', ['data', 'restore-staging'], true],
    [
      'restore-staging/ with the notice file',
      ['data', 'restore-staging', 'restore-interrupted.noticed'],
      false,
    ],
    ['the notice file without restore-staging/', ['data', 'restore-interrupted.noticed'], false],
    ['neither', ['data', 'backups'], false],
    ['a name that only starts like restore-staging', ['restore-staging.partial'], false],
  ])('is %s → %s', (_label, names, expected) => {
    expect(needsInterruptedRestoreNotice(names)).toBe(expected);
  });
});

describe('showInterruptedRestoreNotice', () => {
  afterEach(() => {
    delete globalThis.__nordbriseHeimroRestoreNotice;
  });

  it('shows the notice when it is raised and records it only after showing it', () => {
    const scope: RestoreNoticeScope = {};
    const order: string[] = [];
    showInterruptedRestoreNotice({
      show: (notice) => order.push(`show ${notice}`),
      recordShown: () => order.push('record'),
      scope,
    });
    expect(order).toEqual([]);

    raiseInterruptedRestoreNotice('entries-aside', scope);

    expect(order).toEqual(['show entries-aside', 'record']);
  });

  it('shows a notice raised before the layout subscribed', () => {
    const scope: RestoreNoticeScope = {};
    const show = jest.fn();
    raiseInterruptedRestoreNotice('unchanged', scope);

    showInterruptedRestoreNotice({ show, recordShown: () => undefined, scope });

    expect(show.mock.calls).toEqual([['unchanged']]);
  });

  it('shows it once, also when the layout subscribes again (Fast Refresh, Strict Mode)', () => {
    const scope: RestoreNoticeScope = {};
    const show = jest.fn();
    const recordShown = jest.fn();
    raiseInterruptedRestoreNotice('unchanged', scope);

    const unsubscribe = showInterruptedRestoreNotice({ show, recordShown, scope });
    unsubscribe();
    showInterruptedRestoreNotice({ show, recordShown, scope });
    showInterruptedRestoreNotice({ show, recordShown, scope });

    expect(show).toHaveBeenCalledTimes(1);
    expect(recordShown).toHaveBeenCalledTimes(1);
  });

  it('does not record the notice when showing it fails, so the next start shows it again', () => {
    const scope: RestoreNoticeScope = {};
    const recordShown = jest.fn();
    showInterruptedRestoreNotice({
      show: () => {
        throw new Error('no window');
      },
      recordShown,
      scope,
    });

    expect(() => raiseInterruptedRestoreNotice('unchanged', scope)).toThrow('no window');
    expect(recordShown).not.toHaveBeenCalled();
  });

  it('no longer tells a layout that unsubscribed', () => {
    const scope: RestoreNoticeScope = {};
    const show = jest.fn();
    const unsubscribe = showInterruptedRestoreNotice({ show, recordShown: () => undefined, scope });

    unsubscribe();
    raiseInterruptedRestoreNotice('unchanged', scope);

    expect(show).not.toHaveBeenCalled();
  });

  // The file would outlive the folder it speaks of and hide the notice of a later restore.
  it('records nothing for a notice that speaks of no restore-staging/', () => {
    const scope: RestoreNoticeScope = {};
    const show = jest.fn();
    const recordShown = jest.fn();
    raiseInterruptedRestoreNotice('earlier-entries-aside', scope);

    showInterruptedRestoreNotice({ show, recordShown, scope });

    expect(show.mock.calls).toEqual([['earlier-entries-aside']]);
    expect(recordShown).not.toHaveBeenCalled();
  });

  // Not recorded, it would come at every start while restore-staging/ cannot be moved (#524).
  it('shows "unclear" once, and records it', () => {
    const scope: RestoreNoticeScope = {};
    const show = jest.fn();
    const recordShown = jest.fn();
    raiseInterruptedRestoreNotice('unclear', scope);

    showInterruptedRestoreNotice({ show, recordShown, scope })();
    showInterruptedRestoreNotice({ show, recordShown, scope });

    expect(show.mock.calls).toEqual([['unclear']]);
    expect(recordShown).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['unchanged', null],
    ['unclear', 'earlier-entries-aside'],
    ['entries-aside', 'earlier-entries-aside'],
    ['earlier-entries-aside', 'earlier-entries-aside'],
    [null, null],
  ] as const)('once a restore replaced the data, a waiting %s becomes %s', (before, after) => {
    const scope: RestoreNoticeScope = {};
    if (before !== null) raiseInterruptedRestoreNotice(before, scope);

    keepNoticeTrueAfterRestore(scope);

    expect(scope.__nordbriseHeimroRestoreNotice?.pending ?? null).toBe(after);
  });

  it('waits while another dialog is open, then goes once to whoever is subscribed', () => {
    const scope: RestoreNoticeScope = {};
    const recordShown = jest.fn();
    const earlier = jest.fn();
    const show = jest.fn();
    const closed = holdInterruptedRestoreNotice(scope);
    raiseInterruptedRestoreNotice('unchanged', scope);

    showInterruptedRestoreNotice({ show: earlier, recordShown, scope })();
    showInterruptedRestoreNotice({ show, recordShown, scope });
    expect(show).not.toHaveBeenCalled();
    expect(recordShown).not.toHaveBeenCalled();
    closed();
    closed();

    expect(earlier).not.toHaveBeenCalled();
    expect(show.mock.calls).toEqual([['unchanged']]);
    expect(recordShown).toHaveBeenCalledTimes(1);
  });

  it('waits for the later of two dialogs, which closes the earlier one on Android', () => {
    const scope: RestoreNoticeScope = {};
    const show = jest.fn();
    showInterruptedRestoreNotice({ show, recordShown: () => undefined, scope });
    const firstClosed = holdInterruptedRestoreNotice(scope);
    const secondClosed = holdInterruptedRestoreNotice(scope);
    raiseInterruptedRestoreNotice('unchanged', scope);

    firstClosed();
    expect(show).not.toHaveBeenCalled();
    secondClosed();

    expect(show).toHaveBeenCalledTimes(1);
  });

  it('waits no longer once the dialog is forgotten', () => {
    const scope: RestoreNoticeScope = {};
    const show = jest.fn();
    holdInterruptedRestoreNotice(scope);
    raiseInterruptedRestoreNotice('unchanged', scope);

    endInterruptedRestoreNoticeHold(scope);
    showInterruptedRestoreNotice({ show, recordShown: () => undefined, scope });

    expect(show).toHaveBeenCalledTimes(1);
  });

  it('keeps its state in globalThis by default', () => {
    const show = jest.fn();
    showInterruptedRestoreNotice({ show, recordShown: () => undefined });

    raiseInterruptedRestoreNotice('unchanged');

    expect(show).toHaveBeenCalledTimes(1);
    expect(globalThis.__nordbriseHeimroRestoreNotice?.pending).toBeNull();
  });
});
