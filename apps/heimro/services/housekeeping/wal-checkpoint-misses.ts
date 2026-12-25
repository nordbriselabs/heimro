/**
 * The counter of WAL checkpoints that missed (ADR-0028 §2 "Counting"; ADR-0026 §4 "Counters";
 * #114): every outcome of the checkpoint after an automatic purge and of the checkpoint retry in
 * the housekeeping round other than `truncated` or `skipped`. It keeps the count per outcome and
 * the time of the last one – never an ID, a path or an error text – and lives in memory for the
 * session only: not in `device_local`, which a backup copies (ADR-0026 §4). A lost count loses
 * only a line of support data, never data. The support data reports it in `manifest.json` as
 * `wal_checkpoint_misses`.
 *
 * The checkpoint before the support data is packed is not counted here: the manifest carries its
 * outcome in `wal_checkpoint` itself.
 */

/** The outcomes that count as a miss: the checkpoint ran but did not empty the log, or threw. */
export const WAL_CHECKPOINT_MISSES = ['blocked', 'not-wal', 'failed'] as const;

/** One outcome that counts as a miss. */
export type WalCheckpointMiss = (typeof WAL_CHECKPOINT_MISSES)[number];

/** The count of one outcome and the time of its last occurrence. */
export interface WalCheckpointMissCount {
  readonly count: number;
  /** ms UTC of the last occurrence, or null before the first or if the clock gave no valid time. */
  readonly lastAt: number | null;
}

/** The counts so far, one entry per outcome of `WAL_CHECKPOINT_MISSES`. */
export type WalCheckpointMissCounts = Readonly<Record<WalCheckpointMiss, WalCheckpointMissCount>>;

/** Where the checkpoints count their misses; the support data reads it. */
export interface WalCheckpointMissCounter {
  /**
   * Counts `outcome` at `at` (ms UTC) if it is a miss; `truncated` and `skipped` count nothing.
   * Never throws. A time that is no safe integer ≥ 0 counts the miss but keeps the last time.
   */
  record(outcome: string, at: number): void;
  /** Forgets every miss, once other data replaced the app's (`replaced-data-counters.ts`). */
  reset(): void;
  /** The counts so far. */
  read(): WalCheckpointMissCounts;
}

const NO_MISS: WalCheckpointMissCount = Object.freeze({ count: 0, lastAt: null });
const NO_MISSES: WalCheckpointMissCounts = Object.freeze({
  blocked: NO_MISS,
  'not-wal': NO_MISS,
  failed: NO_MISS,
});

/** Whether `outcome` is one of `WAL_CHECKPOINT_MISSES`. */
export function isWalCheckpointMiss(outcome: string): outcome is WalCheckpointMiss {
  return (WAL_CHECKPOINT_MISSES as readonly string[]).includes(outcome);
}

/** A fresh counter in memory, with every count at 0. */
export function createWalCheckpointMissCounter(): WalCheckpointMissCounter {
  let counts = NO_MISSES;
  return {
    record(outcome, at) {
      if (!isWalCheckpointMiss(outcome)) return;
      const previous = counts[outcome];
      const lastAt = Number.isSafeInteger(at) && at >= 0 ? at : previous.lastAt;
      counts = Object.freeze({
        ...counts,
        [outcome]: Object.freeze({ count: previous.count + 1, lastAt }),
      });
    },
    reset() {
      counts = NO_MISSES;
    },
    read: () => counts,
  };
}

/**
 * The counter of this app session. The housekeeping round (#115 starts it) counts into it, and the
 * support data reads it.
 */
export const sessionWalCheckpointMisses: WalCheckpointMissCounter =
  createWalCheckpointMissCounter();
