/**
 * The search for the stored files that are missing on the device, for the backup screen (#692). Each
 * file takes a few synchronous calls into native code, and there can be thousands of files. So it works
 * in short slices and pauses in between, so the screen can draw and react to taps. A search nobody waits
 * for any more ends at its next pause (#698).
 */
import type { CancelSignal } from './backup-service';

/** How long the search works at a time. */
const SLICE_MS = 16;

/** What `findMissingFiles` needs. */
export interface MissingFilesOptions {
  /** The stored file paths to look for. */
  readonly storedPaths: readonly string[];
  /** Calls the search off. */
  readonly signal: CancelSignal;
  /** Whether the stored file is missing; throws if that cannot be told. */
  readonly isMissing: (storedPath: string) => boolean;
  /** The clock, in milliseconds. */
  readonly now: () => number;
  /** Lets the app do something else; the search goes on once it resolves. */
  readonly pause: () => Promise<void>;
}

/**
 * Which of `storedPaths` are missing, in their order. The data can change during a pause: the caller
 * checks whether the paths still count. Null if `signal` called it off: then nobody knows which files are
 * missing, whatever it found by then.
 *
 * @throws what `isMissing` throws: then nobody knows which files are missing.
 */
export async function findMissingFiles({
  storedPaths,
  signal,
  isMissing,
  now,
  pause,
}: MissingFilesOptions): Promise<readonly string[] | null> {
  if (signal.aborted) return null;
  const missing: string[] = [];
  let sliceStart = now();
  for (const storedPath of storedPaths) {
    if (now() - sliceStart >= SLICE_MS) {
      await pause();
      if (signal.aborted) return null;
      sliceStart = now();
    }
    if (isMissing(storedPath)) missing.push(storedPath);
  }
  return missing;
}
