/**
 * The counter of purged rows' files that stay on the device for now (ADR-0026 §4; #167): files
 * the purge's file step (`purged-files-step.ts`) did not remove – kept on purpose (still named by
 * a row, breaking the path rule, held by D1) or failed to delete – counted per manual purge
 * ("Endgültig löschen", "Papierkorb leeren") and per automatic purge of the housekeeping round.
 *
 * - The session totals go into the support data (`manifest.json` → `purge_files_kept`).
 * - The automatic purge's files also go into a pending count. The trash and the More tab take it
 *   on their next visit (`takePending`), show the calm note once and so reset it. A manual purge
 *   shows its note right away and adds nothing to the pending count – unless the user left the
 *   trash while "Papierkorb leeren" ran: then the screen defers the note to it (`deferNote`).
 *
 * Counts only: never an ID, a path or an error text. Orphans the cleanup keeps (D4, D5; #50) are
 * not the purge's files and never reach this counter. It lives in memory for the session only –
 * not in `device_local`, which a backup copies (ADR-0026 §4 "Counters"), like
 * `wal-checkpoint-misses.ts`. A lost count loses only a note, never data.
 */
import type { PurgedFilesCounts } from './purged-files-step';

/** The counts so far. */
export interface KeptPurgedFilesCounts {
  /** Files left by manual purges this session. */
  readonly manual: number;
  /** Files left by automatic purges this session. */
  readonly automatic: number;
  /** Files not yet shown in a note: of automatic purges, and of manual ones that deferred it. */
  readonly pending: number;
}

/** Where the purges count the files they left; the screens and the support data read it. */
export interface KeptPurgedFilesCounter {
  /** Adds `count` files a manual purge left. Never throws; a count that is no integer ≥ 1 is ignored. */
  recordManual(count: number): void;
  /** Adds `count` files an automatic purge left, also to the pending count. Never throws. */
  recordAutomatic(count: number): void;
  /**
   * Adds `count` files, already recorded by a manual purge, to the pending count only: nobody saw
   * their note. Never throws; ignores what `recordManual` ignores, and more files than manual purges
   * recorded: those were counted before a `reset`, so they are not files of the data in place (#365).
   */
  deferNote(count: number): void;
  /** The pending count, which is reset to 0: the caller shows the note once. */
  takePending(): number;
  /** Sets every count to 0, once other data replaced the app's (`replaced-data-counters.ts`). */
  reset(): void;
  /** The counts so far. */
  read(): KeptPurgedFilesCounts;
}

/**
 * The files a file step left on the device: `kept + failed` of its counts. 0 for a step that
 * returned no counts (a placeholder) or counts that are no integers ≥ 0.
 */
export function keptFileCount(counts: PurgedFilesCounts | void | undefined): number {
  if (counts === undefined) return 0;
  const { kept, failed } = counts;
  if (!isCount(kept) || !isCount(failed)) return 0;
  return Math.min(kept + failed, Number.MAX_SAFE_INTEGER);
}

/**
 * The files left when the file step threw: it deleted nothing (`purged-files-step.ts`), so every
 * distinct candidate path counts. An upper bound – a candidate whose file was already gone counts
 * too.
 */
export function unremovedCandidateCount(purge: { readonly filePaths: readonly string[] }): number {
  return new Set(purge.filePaths).size;
}

const NOTHING_KEPT: KeptPurgedFilesCounts = Object.freeze({ manual: 0, automatic: 0, pending: 0 });

/** A fresh counter in memory, with every count at 0. */
export function createKeptPurgedFilesCounter(): KeptPurgedFilesCounter {
  let counts = NOTHING_KEPT;
  return {
    recordManual(count) {
      if (!isPositive(count)) return;
      counts = Object.freeze({ ...counts, manual: add(counts.manual, count) });
    },
    recordAutomatic(count) {
      if (!isPositive(count)) return;
      counts = Object.freeze({
        ...counts,
        automatic: add(counts.automatic, count),
        pending: add(counts.pending, count),
      });
    },
    deferNote(count) {
      if (!isPositive(count) || count > counts.manual) return;
      counts = Object.freeze({ ...counts, pending: add(counts.pending, count) });
    },
    takePending() {
      const { pending } = counts;
      if (pending > 0) counts = Object.freeze({ ...counts, pending: 0 });
      return pending;
    },
    reset() {
      counts = NOTHING_KEPT;
    },
    read: () => counts,
  };
}

/** A safe integer ≥ 0. */
function isCount(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function isPositive(value: number): boolean {
  return isCount(value) && value > 0;
}

/** `a + b`, at most the largest safe integer. */
function add(a: number, b: number): number {
  return Math.min(a + b, Number.MAX_SAFE_INTEGER);
}

/**
 * The counter of this app session. The housekeeping round, "Endgültig löschen" and "Papierkorb
 * leeren" count into it; the trash, the More tab and the support data read it.
 */
export const sessionKeptPurgedFiles: KeptPurgedFilesCounter = createKeptPurgedFilesCounter();
