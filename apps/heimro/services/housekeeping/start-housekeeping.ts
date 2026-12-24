/**
 * The housekeeping round at app start (#192; ADR-0026 §3–§4, ADR-0028 §2): requested once per
 * runtime, right after the database start and the start cleanup request (ADR-0025), in the
 * background. Pure over injected dependencies; `expo-start-housekeeping.ts` wires the real ones.
 *
 * Order and the clock guard: the app start (`services/app-start/`) calls it after
 * `requestStartCleanup`, at module scope or, if a restore was interrupted, right after its repair,
 * so the round takes its place in the data lock's queue behind the start cleanup and before every
 * later operation, with `blocksWrites: false` (`runHousekeeping`). The round runs only once the
 * start cleanup is done, after the first screen or 5 s at the latest, and neither of them blocks
 * writes: a user edit in that window can stamp a synced row with a clock jumped forward before the
 * purge reads the newest stored time, which would lift the clock guard (ADR-0026 §3). So the
 * request itself reads that time first (`readNewestStoredTime`), in the same synchronous step at
 * module scope, before the first screen and so before any user edit, and hands it to the round;
 * the purge checks against the earlier of it and the value it reads under the lock. The start
 * before that read writes no synced row and no `change_log` entry, which home-core's
 * `start-writes-no-synced-row.test.ts` checks.
 *
 * Only a normal start requests the round: the database is `ready` after a data-folder check that
 * found a normal start, and no restore marker or interrupted restore (a `restore-staging/` whose
 * notice is still owed) is in the document directory. Safe mode, start-up recovery and a start
 * after an interrupted restore start no round; the round checks normal mode and the markers again
 * under the lock.
 *
 * Never throws, and the returned promise never rejects: nothing at start waits for the round, and
 * an error of it never fails the start. Every error goes to `reportError` as a
 * `HousekeepingStepFailedError`, which the wiring logs only through `describeHousekeepingError`.
 */
import type { MigratedDatabase, NewestStoredTime } from '@nordbrise/home-core';

import type { DatabaseStatus, StartedDatabase } from '../database/start-database';
import { isStoppedByRestoreMarker } from '../database/data-folder';
import { needsInterruptedRestoreNotice } from '../backup/restore-notice';
import { reportingThatNeverThrows, type ReportError } from '../report-safely';
import { HousekeepingStepFailedError, type HousekeepingOutcome } from './housekeeping-run';

/** How the round at start ended. */
export type StartHousekeepingOutcome =
  | HousekeepingOutcome
  | {
      readonly kind: 'not-requested';
      /**
       * `not-normal-start`: safe mode, start-up recovery or an interrupted restore. `failed`: the
       * check or the request threw, or the round rejected (reported).
       */
      readonly reason: 'not-normal-start' | 'failed';
    };

/** The status of a database the round may run on. */
type ReadyStatus = Extract<DatabaseStatus, { readonly kind: 'ready' }>;

/** What `runHousekeepingAtStart` needs. */
export interface StartHousekeepingOptions {
  /** The database start held for this runtime (`heldDatabase`), or undefined before it. */
  readonly heldStart: () => StartedDatabase | undefined;
  /** The names in the document directory. May throw. */
  readonly documentNames: () => readonly string[];
  /**
   * Reads the newest stored time of the ready database (home-core's `readNewestStoredTime`, which
   * reports a failed read as unreadable instead of throwing). Called only on a normal start.
   */
  readonly readNewestStoredTime: (database: MigratedDatabase) => NewestStoredTime;
  /**
   * Requests the round (`runHousekeeping` with the live dependencies), with the newest stored time
   * read just before as its `newestStoredTimeAtStart`.
   */
  readonly run: (newestStoredTimeAtStart: NewestStoredTime) => Promise<HousekeepingOutcome>;
  /** Receives every error, for development logs (`describeHousekeepingError`). */
  readonly reportError: ReportError;
}

/**
 * Whether `held` and the document directory's `names` show a normal start the round may follow:
 * the data-folder check found a normal start, the database is `ready`, no restore marker exists that
 * `held` does not tolerate, and no notice about an interrupted restore is owed.
 */
export function isNormalStartForHousekeeping(
  held: StartedDatabase | undefined,
  names: readonly string[],
): held is StartedDatabase & { readonly status: ReadyStatus } {
  if (held?.dataFolder !== 'ready' || held.status.kind !== 'ready') return false;
  if (isStoppedByRestoreMarker(names, held.toleratedMarkers)) return false;
  return !needsInterruptedRestoreNotice(names);
}

/**
 * Checks for a normal start and, on one, reads the newest stored time and requests the round with
 * it, all in the same synchronous step: the read comes before any user edit, and the round queues
 * for the lock right behind what was requested before it. A read that throws starts no round.
 * Never rejects.
 */
export async function runHousekeepingAtStart(
  options: StartHousekeepingOptions,
): Promise<StartHousekeepingOutcome> {
  const reportError = reportingThatNeverThrows(options.reportError);
  try {
    const held = options.heldStart();
    if (!isNormalStartForHousekeeping(held, options.documentNames())) {
      return { kind: 'not-requested', reason: 'not-normal-start' };
    }
    const newestStoredTimeAtStart = options.readNewestStoredTime(held.status.database);
    return await options.run(newestStoredTimeAtStart);
  } catch (error) {
    reportError(new HousekeepingStepFailedError('start', error));
    return { kind: 'not-requested', reason: 'failed' };
  }
}

/** The `globalThis` property of the slot. Named for the app, so no library can collide with it. */
const SLOT_PROPERTY = '__nordbriseHeimroStartHousekeeping';

declare global {
  /** The housekeeping round at start of this JavaScript runtime; see `start-housekeeping.ts`. */
  var __nordbriseHeimroStartHousekeeping: Promise<StartHousekeepingOutcome> | undefined;
}

/** Where the slot lives: `globalThis` in the app, a plain object in tests. */
export type StartHousekeepingScope = Partial<Pick<typeof globalThis, typeof SLOT_PROPERTY>>;

/**
 * Calls `start` once per runtime and returns its run; every later call, also from a module that
 * Fast Refresh re-ran, returns the same run without calling `start`. In `globalThis`, like the
 * start cleanup's slot: a module variable would be reset by Fast Refresh.
 */
export function startHousekeepingOnce(
  start: () => Promise<StartHousekeepingOutcome>,
  scope: StartHousekeepingScope = globalThis,
): Promise<StartHousekeepingOutcome> {
  const held = scope[SLOT_PROPERTY];
  if (held !== undefined) return held;
  const run = start();
  scope[SLOT_PROPERTY] = run;
  return run;
}
