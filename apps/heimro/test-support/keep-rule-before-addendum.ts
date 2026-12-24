import type { JudgedManualBackupFolder } from '../services/backup/manual-backup-folders';

/**
 * The keep rule of the leftover cleanup before the addendum of ADR-0054 (ADR-0012 §6, ADR-0034 §3):
 * the newest intact folder, and every folder whose ZIP is cut short or could not be read and that is
 * newer than it, or every such folder if none is intact.
 *
 * It is a fixed baseline for tests: a later rule may only keep more (ADR-0034 §5), so this copy never
 * changes with the rule in `manual-backup-folders.ts`.
 */
export function keepNewestBeforeAddendum(
  folders: readonly JudgedManualBackupFolder[],
): JudgedManualBackupFolder[] {
  const newestIntact = Math.max(
    -1,
    ...folders.filter(({ state }) => state.kind === 'intact').map(({ takenAt }) => takenAt),
  );
  return folders.filter(({ state, takenAt }) => {
    if (state.kind === 'unfinished') return false;
    return state.kind === 'intact' ? takenAt === newestIntact : takenAt > newestIntact;
  });
}
