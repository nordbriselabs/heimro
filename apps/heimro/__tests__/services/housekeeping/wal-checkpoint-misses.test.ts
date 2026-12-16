import { describe, expect, it } from '@jest/globals';

import {
  createWalCheckpointMissCounter,
  isWalCheckpointMiss,
  sessionWalCheckpointMisses,
  WAL_CHECKPOINT_MISSES,
} from '../../../services/housekeeping/wal-checkpoint-misses';

const AT = 1_795_107_600_000;

describe('createWalCheckpointMissCounter', () => {
  it('starts with every count at 0 and no time', () => {
    expect(createWalCheckpointMissCounter().read()).toEqual({
      blocked: { count: 0, lastAt: null },
      'not-wal': { count: 0, lastAt: null },
      failed: { count: 0, lastAt: null },
    });
  });

  it('counts each miss per outcome with the time of the last one', () => {
    const counter = createWalCheckpointMissCounter();

    counter.record('blocked', AT);
    counter.record('blocked', AT + 5);
    counter.record('failed', AT + 1);

    expect(counter.read()).toEqual({
      blocked: { count: 2, lastAt: AT + 5 },
      'not-wal': { count: 0, lastAt: null },
      failed: { count: 1, lastAt: AT + 1 },
    });
  });

  it.each(['truncated', 'skipped', 'no-connection', 'busy', ''])('counts nothing for %j', (o) => {
    const counter = createWalCheckpointMissCounter();
    const before = counter.read();

    counter.record(o, AT);

    expect(counter.read()).toBe(before);
  });

  it.each([Number.NaN, -1, 1.5, Number.MAX_SAFE_INTEGER + 2])(
    'counts a miss at the invalid time %p but keeps the last valid time',
    (at) => {
      const counter = createWalCheckpointMissCounter();
      counter.record('not-wal', AT);

      counter.record('not-wal', at);

      expect(counter.read()['not-wal']).toEqual({ count: 2, lastAt: AT });
    },
  );

  it('hands out frozen counts that a caller cannot change', () => {
    const counter = createWalCheckpointMissCounter();
    counter.record('failed', AT);
    const counts = counter.read();

    expect(Object.isFrozen(counts)).toBe(true);
    expect(Object.isFrozen(counts.failed)).toBe(true);
  });

  it('keeps counters apart', () => {
    const first = createWalCheckpointMissCounter();
    const second = createWalCheckpointMissCounter();

    first.record('blocked', AT);

    expect(second.read().blocked.count).toBe(0);
  });
});

describe('isWalCheckpointMiss', () => {
  it('accepts exactly the miss outcomes', () => {
    expect(WAL_CHECKPOINT_MISSES.every(isWalCheckpointMiss)).toBe(true);
    expect(isWalCheckpointMiss('truncated')).toBe(false);
    expect(isWalCheckpointMiss('skipped')).toBe(false);
  });
});

describe('sessionWalCheckpointMisses', () => {
  it('is one counter for the session', () => {
    expect(sessionWalCheckpointMisses.read()).toEqual(createWalCheckpointMissCounter().read());
  });
});
