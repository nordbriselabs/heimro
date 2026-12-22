import { describe, expect, it } from '@jest/globals';

import {
  enterGuard,
  leaveGuard,
  MAX_UNFINISHED_RUNS,
  nextGuardRecord,
  parseGuardRecord,
  START_CLEANUP_GUARD_FILE,
  StartCleanupGuardError,
  type GuardFile,
} from '../../../services/backup/start-cleanup-guard';

const BUILD = '1.4.0';

/** An in-memory guard file whose operations a test can make fail. */
interface FakeGuardFile extends GuardFile {
  text: string | null;
  readonly calls: string[];
  failing: Set<keyof GuardFile>;
}

function createFakeGuardFile(text: string | null = null): FakeGuardFile {
  const fake: FakeGuardFile = {
    text,
    calls: [],
    failing: new Set(),
    read: () => {
      fake.calls.push('read');
      if (fake.failing.has('read')) throw new Error('/private/secret/path: EIO');
      return fake.text;
    },
    create: (content) => {
      fake.calls.push('create');
      if (fake.failing.has('create')) throw new Error('/private/secret/path: ENOSPC');
      if (fake.text !== null) throw new Error('exists');
      fake.text = content;
    },
    remove: () => {
      fake.calls.push('remove');
      if (fake.failing.has('remove')) throw new Error('/private/secret/path: EACCES');
      fake.text = null;
    },
  };
  return fake;
}

const record = (build: string, attempts: number): string => JSON.stringify({ build, attempts });

describe('the start cleanup guard', () => {
  it('lives in a fixed file name that is no restore marker', () => {
    expect(START_CLEANUP_GUARD_FILE).toBe('start-cleanup.started');
    expect(MAX_UNFINISHED_RUNS).toBe(2);
  });

  describe('nextGuardRecord', () => {
    it.each([
      ['absent', { kind: 'absent' } as const, { build: BUILD, attempts: 1 }],
      [
        'same build, first attempt unfinished',
        { kind: 'record', record: { build: BUILD, attempts: 1 } } as const,
        { build: BUILD, attempts: 2 },
      ],
      [
        'another build at the limit',
        { kind: 'record', record: { build: '1.3.0', attempts: 5 } } as const,
        { build: BUILD, attempts: 1 },
      ],
      ['unreadable', { kind: 'unreadable' } as const, { build: BUILD, attempts: 2 }],
    ])('%s: goes on with the next record', (_label, reading, expected) => {
      expect(nextGuardRecord(reading, BUILD)).toEqual(expected);
    });

    it.each([2, 3])('same build with %i unfinished runs: skips', (attempts) => {
      expect(nextGuardRecord({ kind: 'record', record: { build: BUILD, attempts } }, BUILD)).toBe(
        null,
      );
    });
  });

  describe('parseGuardRecord', () => {
    it('reads a record it wrote', () => {
      expect(parseGuardRecord(record(BUILD, 2))).toEqual({
        kind: 'record',
        record: { build: BUILD, attempts: 2 },
      });
    });

    it('drops unknown keys', () => {
      expect(parseGuardRecord('{"build":"x","attempts":1,"extra":true}')).toEqual({
        kind: 'record',
        record: { build: 'x', attempts: 1 },
      });
    });

    it.each([
      ['empty', ''],
      ['cut short', '{"build":"1.4'],
      ['null', 'null'],
      ['an array', '[]'],
      ['a number', '7'],
      ['no build', '{"attempts":1}'],
      ['a numeric build', '{"build":1,"attempts":1}'],
      ['a string counter', '{"build":"x","attempts":"1"}'],
      ['a zero counter', '{"build":"x","attempts":0}'],
      ['a fractional counter', '{"build":"x","attempts":1.5}'],
      ['an unsafe counter', '{"build":"x","attempts":1e300}'],
    ])('counts %s as unreadable', (_label, text) => {
      expect(parseGuardRecord(text)).toEqual({ kind: 'unreadable' });
    });
  });

  describe('enterGuard', () => {
    it('writes the first attempt when no file is there', () => {
      const file = createFakeGuardFile();
      const errors: StartCleanupGuardError[] = [];

      expect(enterGuard({ file, build: BUILD, reportError: (e) => errors.push(e) })).toBe(true);

      expect(file.text).toBe(record(BUILD, 1));
      expect(file.calls).toEqual(['read', 'create', 'read']);
      expect(errors).toEqual([]);
    });

    it('deletes and creates the file anew to count one more attempt of the same build', () => {
      const file = createFakeGuardFile(record(BUILD, 1));

      expect(enterGuard({ file, build: BUILD, reportError: () => undefined })).toBe(true);

      expect(file.text).toBe(record(BUILD, 2));
      expect(file.calls).toEqual(['read', 'remove', 'create', 'read']);
    });

    it('skips and keeps the file after two unfinished runs of the same build', () => {
      const file = createFakeGuardFile(record(BUILD, 2));

      expect(enterGuard({ file, build: BUILD, reportError: () => undefined })).toBe(false);

      expect(file.text).toBe(record(BUILD, 2));
      expect(file.calls).toEqual(['read']);
    });

    it('starts counting anew for another build', () => {
      const file = createFakeGuardFile(record('1.3.0', 2));

      expect(enterGuard({ file, build: BUILD, reportError: () => undefined })).toBe(true);

      expect(file.text).toBe(record(BUILD, 1));
    });

    it('counts unreadable content as one unfinished run of this build', () => {
      const file = createFakeGuardFile('garbage');

      expect(enterGuard({ file, build: BUILD, reportError: () => undefined })).toBe(true);

      expect(file.text).toBe(record(BUILD, 2));
    });

    it('counts a failed read of the old file as unreadable, reports it and goes on', () => {
      const file = createFakeGuardFile(record(BUILD, 1));
      file.failing.add('read');
      const create = file.create;
      file.create = (text) => {
        create(text);
        // Only the old file was unreadable; the new one can be read.
        file.failing.delete('read');
      };
      const errors: StartCleanupGuardError[] = [];

      expect(enterGuard({ file, build: BUILD, reportError: (e) => errors.push(e) })).toBe(true);

      expect(file.text).toBe(record(BUILD, 2));
      expect(errors.map((error) => error.step)).toEqual(['guard-read']);
    });

    it.each([
      ['create', 'guard-write', ['read', 'remove', 'create']],
      ['remove', 'guard-delete', ['read', 'remove']],
    ] as const)(
      'skips this start and reports it when the %s of the update fails, as step %s',
      (operation, step, calls) => {
        const file = createFakeGuardFile(record(BUILD, 1));
        file.failing.add(operation);
        const errors: StartCleanupGuardError[] = [];

        expect(enterGuard({ file, build: BUILD, reportError: (e) => errors.push(e) })).toBe(false);

        expect(errors.map((error) => error.step)).toEqual([step]);
        expect(file.calls).toEqual(calls);
      },
    );

    it.each([
      ['no file', null],
      ['no guard record', '{"build":"1.4'],
      ['another build', record('1.3.0', 1)],
      ['another counter', record(BUILD, 2)],
    ])('skips this start and reports it when it reads back %s', (_label, readBack) => {
      const file = createFakeGuardFile();
      file.create = () => {
        file.text = readBack;
      };
      const errors: StartCleanupGuardError[] = [];

      expect(enterGuard({ file, build: BUILD, reportError: (e) => errors.push(e) })).toBe(false);

      expect(errors.map((error) => error.step)).toEqual(['guard-read-back']);
      // The file stays, so an earlier unfinished run is never forgotten.
      expect(file.text).toBe(readBack);
    });

    it('never goes on, on any start, while the file can be written but not read (#312)', () => {
      const file = createFakeGuardFile(record(BUILD, 1));
      file.failing.add('read');

      for (let start = 1; start <= 4; start += 1) {
        const errors: StartCleanupGuardError[] = [];

        // A run that went on would crash before `leaveGuard`, so the file stays between starts.
        expect(enterGuard({ file, build: BUILD, reportError: (e) => errors.push(e) })).toBe(false);

        expect(errors.map((error) => error.step)).toEqual(['guard-read', 'guard-read-back']);
        for (const error of errors) expect(error.message).not.toContain('/');
      }
    });

    it('skips when an entry it could not see blocks the create', () => {
      // A dangling link reads as absent, and `create` then fails on it.
      const file = createFakeGuardFile();
      file.create = () => {
        throw new Error('exists');
      };
      const errors: StartCleanupGuardError[] = [];

      expect(enterGuard({ file, build: BUILD, reportError: (e) => errors.push(e) })).toBe(false);

      expect(errors).toHaveLength(1);
    });
  });

  describe('leaveGuard', () => {
    it('deletes the file', () => {
      const file = createFakeGuardFile(record(BUILD, 1));

      leaveGuard(file, () => undefined);

      expect(file.text).toBeNull();
    });

    it('reports a failed delete without throwing, so the next start counts the run', () => {
      const file = createFakeGuardFile(record(BUILD, 1));
      file.failing.add('remove');
      const errors: StartCleanupGuardError[] = [];

      leaveGuard(file, (error) => errors.push(error));

      expect(errors.map((error) => error.step)).toEqual(['guard-delete']);
      file.failing.clear();
      expect(enterGuard({ file, build: BUILD, reportError: () => undefined })).toBe(true);
      expect(file.text).toBe(record(BUILD, 2));
    });
  });

  it('keeps paths and native text out of its error, which holds them only as the cause', () => {
    const cause = new Error('/private/secret/path: EIO');
    const error = new StartCleanupGuardError('guard-write', cause);

    expect(error).toMatchObject({
      name: 'StartCleanupGuardError',
      code: 'startCleanupGuardFailed',
      step: 'guard-write',
      cause,
    });
    expect(error.message).not.toContain('/');
  });
});
