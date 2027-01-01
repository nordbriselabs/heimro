/**
 * The backup file the user chose on one screen, from the file dialog to the end of its restore
 * (ADR-0044 "Picking", ADR-0014 §7.10). It decides how long the unencrypted copy in the cache lives:
 *
 * - It goes when a restore from it succeeds, is cancelled or fails without offering "Erneut
 *   versuchen", when another file was chosen, and when the user leaves the screen.
 * - It stays after a failure that offers "Erneut versuchen", for the next run on the same file, until the
 *   screen gives it up because no button leads to it any more (`giveUp`, #719).
 * - It is never deleted while a restore runs. The restore builds the screens anew after the exchange,
 *   so the screen calls `leave` in the middle of it; the copy then goes when the restore has ended.
 *
 * Pure over injected dependencies; `expo-backup-file-choice.ts` wires the device.
 */
import type { FilePick, FilePickFailure } from '../files/expo-document-picker';
import type { PickedCopy } from '../files/picked-copies';
import type { ReadableFile } from './backup-archive';
import type { PickedBackupFile } from './restore-staging';

/** A chosen backup file. */
export interface ChosenBackupFile {
  /**
   * Starts a restore from the file with `run`, for example `startLiveRestore`, and keeps the copy
   * until it has ended. The only way to get at the file, so nothing reads it unprotected.
   *
   * @param offersRetry whether the message about this result has the button "Erneut versuchen". Only
   *   then the copy stays; after a rejection of `run` it goes.
   * @returns the outcome of `run`; null if `run` started nothing, and then the copy stays. Null, too,
   *   without calling `run`, once the copy was given up: the user left the screen or chose another
   *   file, no button led to it any more, or a restore from it ended without a retry.
   * @throws what `run` throws before it returns; the copy stays then.
   */
  restore<T>(
    run: (picked: PickedBackupFile) => Promise<T> | null,
    offersRetry: (result: T) => boolean,
  ): Promise<T> | null;
}

/** How a choice ended. */
export type BackupFileChoiceResult =
  | { readonly kind: 'chosen'; readonly file: ChosenBackupFile }
  /** Nothing to tell the user. A file chosen before is still there unless it was given up (`giveUp`). */
  | { readonly kind: 'cancelled' }
  /** As above for a file chosen before. `backupFilePickMessage` has the text. */
  | { readonly kind: 'failed'; readonly failure: FilePickFailure };

/** The choice of one screen, created when the screen appears. */
export interface BackupFileChoice {
  /** Lets the user choose a file, which replaces the one chosen before. Never rejects. */
  choose(): Promise<BackupFileChoiceResult>;
  /**
   * Nothing on the screen leads to the chosen file any more: the copy goes, at once or when the restore
   * that reads it has ended. Another file can still be chosen. Does nothing without a chosen file.
   */
  giveUp(): void;
  /** The screen is gone for good: nothing is chosen any more, and the copy goes. */
  leave(): void;
}

/** What the choice needs. */
export interface BackupFileChoiceDeps {
  /** The file dialog, `pickFile`. */
  readonly pickFile: (isWanted: () => boolean) => Promise<FilePick>;
  /** Opens the file at `path`, a plain absolute path, read-only. Its error may hold the path. */
  readonly openForReading: (path: string) => ReadableFile;
}

/** The copy could not be opened, for example because the system emptied the cache. Holds no path. */
export class PickedBackupUnreadableError extends Error {
  override readonly name = 'PickedBackupUnreadableError';
  readonly code = 'pickedBackupUnreadable';

  constructor() {
    super('the picked backup file could not be opened');
  }
}

/** A choice without a file. Opens nothing. */
export function createBackupFileChoice(deps: BackupFileChoiceDeps): BackupFileChoice {
  let hasLeft = false;
  let current: HeldFile | null = null;
  let choices = 0;
  /** The number of the choice that `current` came from. */
  let currentChoice = 0;
  const giveUp = (): void => {
    current?.release();
    current = null;
  };

  return {
    choose: async () => {
      choices += 1;
      const choice = choices;
      // A slow copy may arrive after a file that the user chose later: the later choice counts.
      const pick = await deps.pickFile(() => !hasLeft && choice > currentChoice);
      if (pick.kind !== 'picked') return pick;
      const { copy } = pick;
      // Asked once more: `pickFile` answered a moment ago, and the screen may be gone since.
      if (hasLeft || choice < currentChoice) {
        copy.release();
        return { kind: 'cancelled' };
      }
      current?.release();
      current = holdFile(copy, deps);
      currentChoice = choice;
      return { kind: 'chosen', file: current.file };
    },
    giveUp,
    leave: () => {
      hasLeft = true;
      giveUp();
    },
  };
}

/** A chosen file and the end of its use. */
interface HeldFile {
  readonly file: ChosenBackupFile;
  /** Gives the copy up: no restore starts from it any more, and it goes once none reads it. */
  release(): void;
}

function holdFile(
  copy: PickedCopy,
  { openForReading }: Pick<BackupFileChoiceDeps, 'openForReading'>,
): HeldFile {
  let isReleased = false;
  const release = (): void => {
    isReleased = true;
    copy.release();
  };
  const picked: PickedBackupFile = {
    open: () => {
      try {
        return openForReading(copy.path);
      } catch {
        throw new PickedBackupUnreadableError();
      }
    },
  };
  const restore = <T>(
    run: (picked: PickedBackupFile) => Promise<T> | null,
    offersRetry: (result: T) => boolean,
  ): Promise<T> | null => {
    if (isReleased) return null;
    let endReading: () => void = () => undefined;
    // Before `run`: it tells listeners that a restore starts, and one of them may call `leave`.
    const reading = copy.whileReading(
      () =>
        new Promise<void>((resolve) => {
          endReading = resolve;
        }),
    );
    let running: Promise<T> | null = null;
    try {
      running = run(picked);
    } finally {
      if (running === null) endReading();
    }
    if (running === null) return null;
    const started = running;
    return (async () => {
      let isKept = false;
      try {
        const result = await started;
        isKept = offersRetry(result);
        return result;
      } finally {
        if (!isKept) release();
        endReading();
        // So the copy is gone before the caller goes on.
        await reading;
      }
    })();
  };
  return { file: { restore }, release };
}
