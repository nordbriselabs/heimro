/**
 * Whether the start has to finish an interrupted restore before it opens the database (ADR-0046
 * §1). Decided only by the names in the document directory, without `FileStat`, so a normal start
 * loads no native module of `apps/heimro/modules/`. What the entries are and which step follows is
 * decided by the repair itself (`services/backup/restore-recovery.ts`).
 */
import {
  DATA_DISCARD_FOLDER,
  RESTORE_CHECK_STARTED,
  RESTORE_STAGING_FOLDER,
} from '../backup/backup-layout';
import { reportingThatNeverThrows, type ReportError } from '../report-safely';
import { RESTORE_MARKERS, SWAP_FOLDERS, type DatabaseFiles } from './data-folder';
import { DATA_FOLDER } from './paths';

/** Whether the start needs a repair. */
export type RestoreRecoveryNeed =
  /** The repair runs before `data/home.db` is opened. */
  | 'needed'
  /** The start goes on with its own check (`prepareDataFolder`), which may still refuse. */
  | 'not-needed'
  /** The names could not be read: neither repair nor open anything. */
  | 'unknown';

/** What `restoreRecoveryNeed` needs. */
export interface RestoreRecoveryNeedDeps {
  readonly files: Pick<DatabaseFiles, 'documentDirectory' | 'list'>;
  /** Receives the error behind `unknown`, for logs in development builds only. */
  readonly reportError: ReportError;
}

/**
 * Names that always need a repair. `restore-check.started` without a marker is the one state in
 * which a connection of an earlier runtime can still be open and no other name shows it.
 */
const ALWAYS_NEEDED: ReadonlySet<string> = new Set([
  ...RESTORE_MARKERS,
  ...SWAP_FOLDERS,
  RESTORE_CHECK_STARTED,
]);

/**
 * Folders the leftover cleanup sets aside next to `data/`; without it they may hold the only data, and
 * the repair looks for them under these names.
 */
const NEEDED_WITHOUT_DATA: ReadonlySet<string> = new Set([
  RESTORE_STAGING_FOLDER,
  DATA_DISCARD_FOLDER,
]);

/** Lists the document directory once and decides by the names. Changes nothing, never throws. */
export function restoreRecoveryNeed(deps: RestoreRecoveryNeedDeps): RestoreRecoveryNeed {
  let names: readonly string[];
  try {
    names = deps.files.list(deps.files.documentDirectory);
  } catch (error) {
    reportingThatNeverThrows(deps.reportError)(error);
    return 'unknown';
  }
  return namesNeedRecovery(names) ? 'needed' : 'not-needed';
}

/**
 * The rule of `restoreRecoveryNeed` over names that are already listed: whether `names`, those in the
 * document directory, call for a repair.
 */
export function namesNeedRecovery(names: readonly string[]): boolean {
  if (names.some((name) => ALWAYS_NEEDED.has(name))) return true;
  if (names.includes(DATA_FOLDER)) return false;
  return names.some((name) => NEEDED_WITHOUT_DATA.has(name));
}
