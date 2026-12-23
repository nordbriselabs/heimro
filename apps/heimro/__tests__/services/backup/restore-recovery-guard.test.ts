import { describe, expect, it } from '@jest/globals';

import { RESTORE_RECOVERY_GUARD_FILE } from '../../../services/backup/backup-layout';
import {
  enterRecoveryGuard,
  leaveRecoveryGuard,
  MAX_UNFINISHED_RECOVERIES,
  putBackRecoveryGuard,
  RestoreRecoveryGuardError,
  type RecoveryTrigger,
} from '../../../services/backup/restore-recovery-guard';
import type { GuardFile } from '../../../services/backup/start-cleanup-guard';
import { RESTORE_MARKERS } from '../../../services/database/data-folder';

const BUILD = '1.4.0';
const OLD_BUILD = '1.3.0';
const TRIGGERS: readonly RecoveryTrigger[] = ['automatic', 'requested'];

/** An in-memory guard file whose operations a test can make fail. */
interface FakeGuardFile extends GuardFile {
  text: string | null;
  /** The operations that changed something or tried to. */
  readonly changes: string[];
  readonly failing: Set<keyof GuardFile>;
}

function createFakeGuardFile(text: string | null = null): FakeGuardFile {
  const failIfAsked = (operation: keyof GuardFile): void => {
    if (fake.failing.has(operation)) throw new Error('/private/secret/path: EIO');
  };
  const fake: FakeGuardFile = {
    text,
    changes: [],
    failing: new Set(),
    read: () => {
      failIfAsked('read');
      return fake.text;
    },
    create: (content) => {
      fake.changes.push('create');
      failIfAsked('create');
      if (fake.text !== null) throw new Error('exists');
      fake.text = content;
    },
    remove: () => {
      fake.changes.push('remove');
      failIfAsked('remove');
      fake.text = null;
    },
  };
  return fake;
}

const record = (build: string, attempts: number): string => JSON.stringify({ build, attempts });

/** Enters the guard and collects what was reported, there and in what the test does after it. */
function enter(file: GuardFile, trigger: RecoveryTrigger) {
  const errors: RestoreRecoveryGuardError[] = [];
  const options = {
    file,
    build: BUILD,
    reportError: (error: unknown) => {
      if (!(error instanceof RestoreRecoveryGuardError)) throw new Error('unexpected error type');
      errors.push(error);
    },
  };
  const entry = enterRecoveryGuard({ ...options, trigger });
  return { entry, errors, options, steps: () => errors.map((error) => error.step) };
}

describe('the guard of the start repair (ADR-0046 §3)', () => {
  it('has a fixed name that is no restore marker, and allows three unfinished runs', () => {
    expect(RESTORE_RECOVERY_GUARD_FILE).toBe('restore-recovery.started');
    expect(RESTORE_MARKERS).not.toContain(RESTORE_RECOVERY_GUARD_FILE);
    expect(MAX_UNFINISHED_RECOVERIES).toBe(3);
  });

  describe.each(TRIGGERS)('entering an %s run', (trigger) => {
    it.each([
      ['no file', null, 1],
      ['another build', record(OLD_BUILD, 1), 1],
      ['another build at the limit', record(OLD_BUILD, 3), 1],
      ['counter 1', record(BUILD, 1), 2],
      ['counter 2', record(BUILD, 2), 3],
      ['an unreadable file', '{"build":"1.4', 2],
    ])('with %s: counts the run and allows it', (_label, text, attempts) => {
      const file = createFakeGuardFile(text);

      const { entry, errors } = enter(file, trigger);

      expect(entry.mayRun).toBe(true);
      expect(file.text).toBe(record(BUILD, attempts));
      expect(errors).toEqual([]);
    });

    it('counts a file whose read fails once as unreadable, and reports it', () => {
      const file = createFakeGuardFile(record(BUILD, 3));
      file.failing.add('read');
      const { create } = file;
      file.create = (text) => {
        create(text);
        file.failing.delete('read');
      };

      const { entry, steps } = enter(file, trigger);

      expect(entry.mayRun).toBe(true);
      expect(file.text).toBe(record(BUILD, 2));
      expect(steps()).toEqual(['guard-read']);
    });

    it.each([3, 4])('with counter %i: leaves the file as it is', (attempts) => {
      const file = createFakeGuardFile(record(BUILD, attempts));

      const { entry, errors } = enter(file, trigger);

      expect(entry.mayRun).toBe(trigger === 'requested');
      expect(file.text).toBe(record(BUILD, attempts));
      expect(file.changes).toEqual([]);
      expect(errors).toEqual([]);
    });

    it.each([
      ['deleted', 'remove', 'guard-delete'],
      ['written', 'create', 'guard-write'],
    ] as const)('with a file that cannot be %s: reports it', (_label, operation, step) => {
      const file = createFakeGuardFile(record(BUILD, 1));
      file.failing.add(operation);

      const { entry, errors, steps } = enter(file, trigger);

      expect(entry.mayRun).toBe(trigger === 'requested');
      expect(steps()).toEqual([step]);
      expect(errors[0]?.message).not.toContain('/');
    });

    it.each([
      ['nothing', null],
      ['no guard record', '{"build":"1.4'],
      ['another build', record(OLD_BUILD, 1)],
      ['another counter', record(BUILD, 2)],
    ])('with a file that reads back as %s: reports it', (_label, readBack) => {
      const file = createFakeGuardFile();
      file.create = () => {
        file.text = readBack;
      };

      const { entry, steps } = enter(file, trigger);

      expect(entry.mayRun).toBe(trigger === 'requested');
      expect(steps()).toEqual(['guard-read-back']);
    });

    it('with a file that can never be read: reports both reads', () => {
      const file = createFakeGuardFile(record(BUILD, 1));
      file.failing.add('read');

      const { entry, steps } = enter(file, trigger);

      expect(entry.mayRun).toBe(trigger === 'requested');
      expect(steps()).toEqual(['guard-read', 'guard-read-back']);
    });
  });

  it('allows three automatic runs that never end, then none', () => {
    const file = createFakeGuardFile();

    const starts = [1, 2, 3, 4, 5].map(() => enter(file, 'automatic').entry.mayRun);

    expect(starts).toEqual([true, true, true, false, false]);
    expect(file.text).toBe(record(BUILD, 3));
  });

  describe('leaveRecoveryGuard', () => {
    it.each([
      ['a counted run', record(BUILD, 1)],
      ['a requested run at the limit', record(BUILD, 3)],
    ])('deletes the file after %s', (_label, text) => {
      const file = createFakeGuardFile(text);
      const { errors, options } = enter(file, 'requested');

      leaveRecoveryGuard(options);

      expect(file.text).toBeNull();
      expect(errors).toEqual([]);
    });

    it('only reports a failed delete, so the next start counts the run', () => {
      const file = createFakeGuardFile();
      const { options, steps, errors } = enter(file, 'automatic');
      file.failing.add('remove');

      leaveRecoveryGuard(options);

      expect(steps()).toEqual(['guard-delete']);
      expect(errors[0]?.message).not.toContain('/');
      expect(file.text).toBe(record(BUILD, 1));
    });
  });

  describe('putBackRecoveryGuard', () => {
    describe.each(TRIGGERS)('after an %s run', (trigger) => {
      it.each([
        ['no file', null, null],
        ['counter 1', record(BUILD, 1), record(BUILD, 1)],
        ['counter 2', record(BUILD, 2), record(BUILD, 2)],
        ['another build', record(OLD_BUILD, 2), record(OLD_BUILD, 2)],
        ['another build at the limit', record(OLD_BUILD, 5), record(OLD_BUILD, 5)],
        ['an unreadable file, as counter 1 of this build', 'garbage', record(BUILD, 1)],
      ])('puts back %s', (_label, text, expected) => {
        const file = createFakeGuardFile(text);
        const { entry, errors, options } = enter(file, trigger);

        putBackRecoveryGuard(entry, options);

        expect(file.text).toBe(expected);
        expect(errors).toEqual([]);
      });
    });

    it('leaves the file of a requested run at the limit untouched', () => {
      const file = createFakeGuardFile(record(BUILD, 3));
      const { entry, options } = enter(file, 'requested');

      putBackRecoveryGuard(entry, options);

      expect(file.text).toBe(record(BUILD, 3));
      expect(file.changes).toEqual([]);
    });

    it('leaves a file alone that the run could not replace', () => {
      const file = createFakeGuardFile(record(BUILD, 2));
      file.failing.add('remove');
      const { entry, options } = enter(file, 'requested');
      file.failing.clear();

      putBackRecoveryGuard(entry, options);

      expect(file.text).toBe(record(BUILD, 2));
      expect(file.changes).toEqual(['remove']);
    });

    it('puts the earlier counter back when the run deleted the file but could not write it', () => {
      const file = createFakeGuardFile(record(BUILD, 2));
      file.failing.add('create');
      const { entry, options } = enter(file, 'requested');
      expect(file.text).toBeNull();
      file.failing.clear();

      putBackRecoveryGuard(entry, options);

      expect(file.text).toBe(record(BUILD, 2));
    });

    it('removes the cut-short file of a failed write when there was none before', () => {
      const file = createFakeGuardFile();
      file.create = () => {
        file.text = '{"bui';
        throw new Error('ENOSPC');
      };
      const { entry, options } = enter(file, 'requested');

      putBackRecoveryGuard(entry, options);

      expect(file.text).toBeNull();
    });

    it.each([
      ['remove', 'guard-delete', record(BUILD, 2)],
      ['create', 'guard-write', null],
      ['read', 'guard-read-back', record(BUILD, 1)],
    ] as const)('only reports it when the %s fails', (operation, step, left) => {
      const file = createFakeGuardFile(record(BUILD, 1));
      const { entry, errors, options, steps } = enter(file, 'automatic');
      file.failing.add(operation);

      putBackRecoveryGuard(entry, options);

      expect(steps()).toEqual([step]);
      expect(errors[0]?.message).not.toContain('/');
      expect(file.text).toBe(left);
    });
  });

  it('never throws, even if the reporter does', () => {
    const file = createFakeGuardFile(record(BUILD, 1));
    file.failing.add('remove');
    const options = {
      file,
      build: BUILD,
      reportError: () => {
        throw new Error('logger');
      },
    };

    const entry = enterRecoveryGuard({ ...options, trigger: 'requested' });
    leaveRecoveryGuard(options);
    putBackRecoveryGuard(entry, options);

    expect(entry.mayRun).toBe(true);
  });

  it('keeps paths and native text out of its error, which holds them only as the cause', () => {
    const cause = new Error('/private/secret/path: EIO');
    const error = new RestoreRecoveryGuardError('guard-write', cause);

    expect(error).toMatchObject({
      name: 'RestoreRecoveryGuardError',
      code: 'restoreRecoveryGuardFailed',
      message: 'restore recovery guard step failed: guard-write',
      step: 'guard-write',
      cause,
    });
  });
});
