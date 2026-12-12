import { afterEach, describe, expect, it, jest } from '@jest/globals';

import {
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
      show: () => order.push('show'),
      recordShown: () => order.push('record'),
      scope,
    });
    expect(order).toEqual([]);

    raiseInterruptedRestoreNotice(scope);

    expect(order).toEqual(['show', 'record']);
  });

  it('shows a notice raised before the layout subscribed', () => {
    const scope: RestoreNoticeScope = {};
    const show = jest.fn();
    raiseInterruptedRestoreNotice(scope);

    showInterruptedRestoreNotice({ show, recordShown: () => undefined, scope });

    expect(show).toHaveBeenCalledTimes(1);
  });

  it('shows it once, also when the layout subscribes again (Fast Refresh, Strict Mode)', () => {
    const scope: RestoreNoticeScope = {};
    const show = jest.fn();
    const recordShown = jest.fn();
    raiseInterruptedRestoreNotice(scope);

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

    expect(() => raiseInterruptedRestoreNotice(scope)).toThrow('no window');
    expect(recordShown).not.toHaveBeenCalled();
  });

  it('no longer tells a layout that unsubscribed', () => {
    const scope: RestoreNoticeScope = {};
    const show = jest.fn();
    const unsubscribe = showInterruptedRestoreNotice({ show, recordShown: () => undefined, scope });

    unsubscribe();
    raiseInterruptedRestoreNotice(scope);

    expect(show).not.toHaveBeenCalled();
  });

  it('keeps its state in globalThis by default', () => {
    const show = jest.fn();
    showInterruptedRestoreNotice({ show, recordShown: () => undefined });

    raiseInterruptedRestoreNotice();

    expect(show).toHaveBeenCalledTimes(1);
    expect(globalThis.__nordbriseHeimroRestoreNotice?.pending).toBe(false);
  });
});
