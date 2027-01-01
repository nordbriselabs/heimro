/**
 * Asks before one backup is deleted and then deletes it, for its entry in a list and for the proposal after
 * too little storage (#513, #514, #291). One way for both, so both ask the same with the same facts.
 */
import type { TFunction } from 'i18next';

import { deletionFactsOf } from '../../services/backup/deletion-facts';
import type { KeptManualBackups } from '../../services/backup/kept-manual-backups';
import type { SafetyBackupEntry, SafetyBackupList } from '../../services/backup/safety-backup-list';
import { safetyDeletionFactsOf } from '../../services/backup/safety-deletion-facts';
import { deletionQuestion } from './deletion-texts';
import type { Deletion } from './use-deletion';
import type { SafetyDeletion } from './use-safety-deletion';

/** The manual backups as the screen shows them. */
export interface ShownKeptBackups {
  readonly kept: KeptManualBackups | null;
  /** Whether the data of the app is open. */
  readonly isDataOpen: boolean;
}

/** Asks for the manual backup or further copy `takenAt`. Does nothing if the list does not have it. */
export function askToDeleteManual(
  { kept, isDataOpen }: ShownKeptBackups,
  takenAt: number,
  { deletion, t }: { readonly deletion: Deletion; readonly t: TFunction },
): void {
  if (kept?.status !== 'read') return;
  const earlier = deletion.failedFacts(takenAt);
  const facts = deletionFactsOf(kept, takenAt, { isDataOpen, earlier });
  if (facts === null) return;
  const canShare = kept.backups.some(
    (backup) => backup.takenAt === takenAt && backup.shareablePath !== null,
  );
  deletion.start({ facts, shown: kept.shown, question: deletionQuestion(facts, canShare, t) });
}

/** What the question about a safety backup counts. */
export interface ShownBackups extends ShownKeptBackups {
  readonly safety: SafetyBackupList | null;
}

/** Asks for a safety backup that the screen calls `name`. Does nothing before both lists were read. */
export function askToDeleteSafety(
  { safety, kept, isDataOpen }: ShownBackups,
  { backup }: Pick<SafetyBackupEntry, 'backup'>,
  { name, deletion }: { readonly name: string; readonly deletion: SafetyDeletion },
): void {
  if (safety === null || kept === null) return;
  const facts = safetyDeletionFactsOf({ safety, kept, isDataOpen }, backup);
  if (facts !== null) deletion.ask({ facts, name });
}
