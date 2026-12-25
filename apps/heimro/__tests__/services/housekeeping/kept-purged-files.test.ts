// The counter of purged rows' files that stay on the device for now (ADR-0026 §4; #167).
import { describe, expect, it } from '@jest/globals';

import {
  createKeptPurgedFilesCounter,
  keptFileCount,
  sessionKeptPurgedFiles,
  unremovedCandidateCount,
} from '../../../services/housekeeping/kept-purged-files';

const COUNTS = { deleted: 2, missing: 1, kept: 3, failed: 1, heldBy: null };

describe('keptFileCount', () => {
  it('counts the kept and the failed files, not the deleted or missing ones', () => {
    expect(keptFileCount(COUNTS)).toBe(4);
  });

  it('is 0 for a step that returned no counts', () => {
    expect(keptFileCount(undefined)).toBe(0);
  });

  it('is 0 when nothing stayed', () => {
    expect(keptFileCount({ ...COUNTS, kept: 0, failed: 0 })).toBe(0);
  });

  it.each([
    ['a negative count', { ...COUNTS, kept: -1 }],
    ['a fraction', { ...COUNTS, failed: 0.5 }],
    ['NaN', { ...COUNTS, kept: Number.NaN }],
  ])('ignores %s', (_name, counts) => {
    expect(keptFileCount(counts)).toBe(0);
  });
});

describe('unremovedCandidateCount', () => {
  it('counts the distinct candidate paths', () => {
    expect(unremovedCandidateCount({ filePaths: ['a.jpg', 'b.jpg', 'a.jpg'] })).toBe(2);
    expect(unremovedCandidateCount({ filePaths: [] })).toBe(0);
  });
});

describe('createKeptPurgedFilesCounter', () => {
  it('starts with every count at 0', () => {
    const counter = createKeptPurgedFilesCounter();

    expect(counter.read()).toEqual({ manual: 0, automatic: 0, pending: 0 });
    expect(counter.takePending()).toBe(0);
  });

  it('adds manual purges to the session total only, never to the pending note', () => {
    const counter = createKeptPurgedFilesCounter();

    counter.recordManual(2);
    counter.recordManual(3);

    expect(counter.read()).toEqual({ manual: 5, automatic: 0, pending: 0 });
    expect(counter.takePending()).toBe(0);
  });

  it('adds a deferred note to the pending count only, never again to a total', () => {
    const counter = createKeptPurgedFilesCounter();

    counter.recordManual(2);
    counter.deferNote(2);
    counter.recordAutomatic(1);

    expect(counter.read()).toEqual({ manual: 2, automatic: 1, pending: 3 });
    expect(counter.takePending()).toBe(3);
  });

  it('is empty after a reset, and drops a note deferred from before it (#365)', () => {
    const counter = createKeptPurgedFilesCounter();
    counter.recordManual(2);
    counter.recordAutomatic(1);

    counter.reset();
    // "Papierkorb leeren" defers its note only once the user closed its last dialog.
    counter.deferNote(2);

    expect(counter.read()).toEqual({ manual: 0, automatic: 0, pending: 0 });
    counter.recordManual(1);
    counter.deferNote(1);
    expect(counter.read()).toEqual({ manual: 1, automatic: 0, pending: 1 });
  });

  it('adds automatic purges to the session total and to the pending note', () => {
    const counter = createKeptPurgedFilesCounter();

    counter.recordAutomatic(2);
    counter.recordAutomatic(1);

    expect(counter.read()).toEqual({ manual: 0, automatic: 3, pending: 3 });
  });

  it('hands the pending count out once and resets it, keeping the totals', () => {
    const counter = createKeptPurgedFilesCounter();
    counter.recordAutomatic(4);

    expect(counter.takePending()).toBe(4);
    expect(counter.takePending()).toBe(0);
    expect(counter.read()).toEqual({ manual: 0, automatic: 4, pending: 0 });
  });

  it.each([[-1], [1.5], [Number.NaN], [Number.POSITIVE_INFINITY], [0]])(
    'counts nothing for %p',
    (count) => {
      const counter = createKeptPurgedFilesCounter();

      counter.recordManual(count);
      counter.recordAutomatic(count);
      counter.deferNote(count);

      expect(counter.read()).toEqual({ manual: 0, automatic: 0, pending: 0 });
    },
  );

  it('stops at the largest safe integer instead of losing precision', () => {
    const counter = createKeptPurgedFilesCounter();

    counter.recordAutomatic(Number.MAX_SAFE_INTEGER);
    counter.recordAutomatic(5);
    counter.recordManual(Number.MAX_SAFE_INTEGER);
    counter.recordManual(1);

    expect(counter.read()).toEqual({
      manual: Number.MAX_SAFE_INTEGER,
      automatic: Number.MAX_SAFE_INTEGER,
      pending: Number.MAX_SAFE_INTEGER,
    });
  });

  it('returns frozen snapshots', () => {
    const counter = createKeptPurgedFilesCounter();

    expect(Object.isFrozen(counter.read())).toBe(true);
  });
});

describe('sessionKeptPurgedFiles', () => {
  it('is a counter of its own for the session', () => {
    expect(sessionKeptPurgedFiles.read()).toEqual({ manual: 0, automatic: 0, pending: 0 });
  });
});
