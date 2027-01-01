/**
 * The list of the backup screen (#509, ADR-0034 §4, ADR-0048 §5): every manual backup on the device with
 * date, size, why it stays, "Teilen", "Wiederherstellen" (#517) and "Löschen", and every further copy the
 * app cannot check with "Löschen" (#513). If something could not be read it says so, and never that there are no backups.
 */
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';

import { isKnownMoment } from '../../i18n/format';
import type { DeletionFacts } from '../../services/backup/deletion-facts';
import type {
  KeepReason,
  KeptBackup,
  KeptCopy,
  KeptManualBackups,
} from '../../services/backup/kept-manual-backups';
import type { ListedBackup } from '../../services/backup/listed-backup';
import { ActionButton } from '../ui/action-button';
import { useAnnouncement } from '../ui/save-failure';
import { colors, fontSize, spacing } from '../ui/theme';
import { askToDeleteManual } from './ask-to-delete';
import { deletionMessage, nameOfEntry } from './deletion-texts';
import { announcementOf, MessageBox, type Message } from './message-box';
import { momentOf } from './moment';
import { sizeText } from './size-text';
import type { ShareProgress } from './use-backup';
import type { Deletion } from './use-deletion';
import type { KeptBackupsState } from './use-kept-backups';

/** Props of `KeptBackupsSection`. */
export interface KeptBackupsSectionProps {
  /** Without its `isDataOpen`: only the prop below also knows what the screen's view rules out. */
  readonly state: Omit<KeptBackupsState, 'isDataOpen'>;
  readonly progress: ShareProgress;
  /** The ZIPs whose share the message above the list reports, so the list does not. */
  readonly zipsInMessage: readonly string[];
  readonly deletion: Deletion;
  /** Whether nothing can be shared or deleted right now. */
  readonly disabled: boolean;
  /** Whether the user can start a new backup, now or once what runs has ended. It may delete one of these. */
  readonly canCreate: boolean;
  /**
   * Whether the data of the app is open. If not, nothing here names the deinstallation: the last copy may
   * lie on the device (ADR-0051 §5).
   */
  readonly isDataOpen: boolean;
  readonly onShare: (zipPath: string) => void;
  /** Asks and restores one of them, or null where "Backup wiederherstellen" is not there either. */
  readonly onRestore: ((listed: ListedBackup) => void) | null;
}

export function KeptBackupsSection(props: KeptBackupsSectionProps) {
  const { state, progress, zipsInMessage, deletion, disabled, canCreate, isDataOpen } = props;
  const { onShare, onRestore } = props;
  const { t } = useTranslation();
  const { kept } = state;
  const backups = kept?.status === 'read' ? kept.backups : [];
  const furtherCopies = kept?.status === 'read' ? kept.furtherCopies : [];
  const ownShares = backups.flatMap(({ takenAt, keepReasons, shareablePath }) =>
    shareablePath === null || zipsInMessage.includes(shareablePath)
      ? []
      : [{ takenAt, isProtected: keepReasons.length > 0, zipPath: shareablePath }],
  );
  const incomplete = incompleteMessage(state, isDataOpen, t);
  const failedShare =
    progress.state === 'failed'
      ? ownShares.find(({ zipPath }) => zipPath === progress.zipPath)
      : undefined;
  const notShared = failedShare === undefined ? null : notSharedMessage(failedShare.takenAt, t);
  useAnnouncement(kept, announcementOf(incomplete));
  useAnnouncement(progress, announcementOf(notShared));
  const isEmpty =
    kept?.status === 'read' &&
    !kept.mayHideCopies &&
    backups.length === 0 &&
    furtherCopies.length === 0;
  // A new backup never deletes a protected one, so nobody has to wait for that.
  const sharedMayBeDeleted = ownShares.some(
    ({ isProtected, zipPath }) => !isProtected && progress.shared.includes(zipPath),
  );
  // The message above the list already says to wait for these.
  const namedInMessage = zipsInMessage.filter((zipPath) => progress.shared.includes(zipPath));
  const waitIfShared = newBackupMayDeleteOneOf(kept, namedInMessage)
    ? t('backup.kept.waitForArrivalIfShared')
    : null;
  const waitText = sharedMayBeDeleted ? t('backup.kept.waitForArrival') : waitIfShared;
  const labelsNormalMode = backups.some(({ fromNormalMode }) => !fromNormalMode);

  const askToDelete = (takenAt: number): void =>
    askToDeleteManual({ kept, isDataOpen }, takenAt, { deletion, t });
  const deleteAgain = (facts: DeletionFacts): void => {
    if (kept?.status === 'read') deletion.start({ facts, shown: kept.shown, question: null });
  };
  // While the list is read again, the old one can name an entry that is gone (#698).
  const isLocked = disabled || !state.canRetry;
  const deletionResult = deletionMessage(
    deletion.view,
    { kept, canRetry: !isLocked, isDataOpen, retry: deleteAgain },
    t,
  );
  useAnnouncement(deletion.view, announcementOf(deletionResult));

  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={styles.heading}>
        {t('backup.kept.title')}
      </Text>
      {deletion.view.kind === 'deleting' ? (
        <Text accessibilityLiveRegion="polite">{t('backup.delete.waiting')}</Text>
      ) : null}
      {deletionResult === null ? null : <MessageBox message={deletionResult} />}
      {kept === null ? <Text>{t('backup.kept.reading')}</Text> : null}
      {incomplete === null ? null : <MessageBox message={incomplete} />}
      {isEmpty ? <Text>{t('backup.kept.none')}</Text> : null}
      {backups.some(({ shareablePath }) => shareablePath !== null) ? (
        <Text>{t('backup.kept.intro')}</Text>
      ) : null}
      {notShared === null ? null : <MessageBox message={notShared} />}
      {canCreate && waitText !== null ? (
        <Text accessibilityLiveRegion="polite">{waitText}</Text>
      ) : null}
      {backups.map((backup) => (
        <BackupEntry
          key={backup.takenAt}
          backup={backup}
          labelsNormalMode={labelsNormalMode}
          canCreate={canCreate}
          disabled={isLocked}
          onShare={onShare}
          onRestore={onRestore}
          onDelete={askToDelete}
        />
      ))}
      {furtherCopies.length === 0 ? null : (
        <FurtherCopies copies={furtherCopies} disabled={isLocked} onDelete={askToDelete} />
      )}
    </View>
  );
}

interface BackupEntryProps {
  readonly backup: KeptBackup;
  /** Whether a backup without the normal-mode mark is shown too, so the label tells them apart. */
  readonly labelsNormalMode: boolean;
  readonly canCreate: KeptBackupsSectionProps['canCreate'];
  readonly disabled: boolean;
  readonly onShare: (zipPath: string) => void;
  readonly onRestore: KeptBackupsSectionProps['onRestore'];
  readonly onDelete: (takenAt: number) => void;
}

function BackupEntry(props: BackupEntryProps) {
  const { backup, labelsNormalMode, canCreate, disabled, onShare, onRestore, onDelete } = props;
  const { t } = useTranslation();
  const { takenAt, shareablePath, fromNormalMode, keepReasons } = backup;
  const moment = momentOf(takenAt, t);
  const reason = reasonText(keepReasons, t);
  return (
    <View style={styles.entry}>
      <Text style={styles.name}>
        {isKnownMoment(takenAt)
          ? t('backup.kept.takenAt', { moment })
          : t('backup.kept.takenAtUnknown')}
      </Text>
      <Text style={styles.detail}>{sizeText(backup.sizeInBytes, t)}</Text>
      {labelsNormalMode && fromNormalMode ? (
        <Text style={styles.detail}>{t('backup.kept.fromNormalMode')}</Text>
      ) : null}
      {reason === null ? null : <Text style={styles.detail}>{reason}</Text>}
      {shareablePath === null ? (
        <Text style={styles.detail}>
          {backup.isNotIntact ? t('backup.kept.notIntact') : t('backup.kept.notReadable')}
        </Text>
      ) : (
        <ActionButton
          kind="secondary"
          label={t('backup.kept.share')}
          accessibilityLabel={t('backup.sharePrevious', { moment })}
          onPress={() => onShare(shareablePath)}
          disabled={disabled}
        />
      )}
      {backup.isNotIntact && backup.mayHoldFinishedPartial ? (
        <Text style={styles.detail}>{t('backup.kept.notIntactNextToPartial')}</Text>
      ) : null}
      {canCreate && backup.damagedMayBeReplaced ? (
        <Text style={styles.detail}>{t('backup.kept.notIntactMayBeReplaced')}</Text>
      ) : null}
      {shareablePath === null || onRestore === null ? null : (
        <ActionButton
          kind="secondary"
          label={t('backup.restore.listed')}
          accessibilityLabel={t('backup.restore.listedLabel', {
            name: nameOfEntry({ kind: 'backup', takenAt }, t),
          })}
          onPress={() => onRestore({ kind: 'manual', takenAt, zipPath: shareablePath })}
          disabled={disabled}
        />
      )}
      <DeleteButton entry={{ kind: 'backup', takenAt }} disabled={disabled} onDelete={onDelete} />
    </View>
  );
}

interface DeleteButtonProps {
  readonly entry: Pick<DeletionFacts, 'kind' | 'takenAt'>;
  readonly disabled: boolean;
  readonly onDelete: (takenAt: number) => void;
}

function DeleteButton({ entry, disabled, onDelete }: DeleteButtonProps) {
  const { t } = useTranslation();
  return (
    <ActionButton
      kind="destructive"
      label={t('backup.delete.action')}
      accessibilityLabel={t('backup.delete.label', { name: nameOfEntry(entry, t) })}
      onPress={() => onDelete(entry.takenAt)}
      disabled={disabled}
    />
  );
}

interface FurtherCopiesProps {
  readonly copies: readonly KeptCopy[];
  readonly disabled: boolean;
  readonly onDelete: (takenAt: number) => void;
}

/** Without share or restore: the app cannot check them. No text here urges to delete one. */
function FurtherCopies({ copies, disabled, onDelete }: FurtherCopiesProps) {
  const { t } = useTranslation();
  return (
    <>
      <Text accessibilityRole="header" style={styles.name}>
        {t('backup.kept.furtherCopies.title')}
      </Text>
      <Text>{t('backup.kept.furtherCopies.intro')}</Text>
      {copies.map((copy) => (
        <View key={copy.takenAt} style={styles.entry}>
          <Text style={styles.name}>
            {isKnownMoment(copy.takenAt)
              ? t('backup.kept.furtherCopies.takenAt', { moment: momentOf(copy.takenAt, t) })
              : t('backup.kept.furtherCopies.takenAtUnknown')}
          </Text>
          <Text style={styles.detail}>{sizeText(copy.sizeInBytes, t)}</Text>
          <DeleteButton
            entry={{ kind: 'further-copy', takenAt: copy.takenAt }}
            disabled={disabled}
            onDelete={onDelete}
          />
        </View>
      ))}
    </>
  );
}

/**
 * Whether a new backup may delete one that was shared before this screen was opened, which the app does not
 * remember (#693). `except`: ZIPs that do not count. One that cannot be read now counts, since it may be
 * readable again when the new backup is made. False until the list was first read, though a new backup can
 * already start: without any backup the advice would flash up for nothing (#700).
 */
function newBackupMayDeleteOneOf(
  kept: KeptManualBackups | null,
  except: readonly string[],
): boolean {
  if (kept === null) return false;
  if (kept.status === 'unreadable' || kept.mayHideCopies) return true;
  const isUnprotected = ({ keepReasons }: KeptCopy): boolean => keepReasons.length === 0;
  return (
    kept.furtherCopies.some(isUnprotected) ||
    kept.backups.some(
      (backup) =>
        isUnprotected(backup) &&
        (backup.shareablePath === null || !except.includes(backup.shareablePath)),
    )
  );
}

/** Why a protected backup stays, or null for one that is not protected. */
function reasonText(reasons: readonly KeepReason[], t: TFunction): string | null {
  if (reasons.length === 0) return null;
  if (reasons.length > 1) return t('backup.kept.reason.both');
  return reasons.includes('may-hold-missing-files')
    ? t('backup.kept.reason.missingFiles')
    : t('backup.kept.reason.otherData');
}

/** That some or all backups could not be read, or null if the list is complete or not read yet. */
function incompleteMessage(
  { kept, canRetry, retryFailed, retry }: KeptBackupsSectionProps['state'],
  isDataOpen: boolean,
  t: TFunction,
): Message | null {
  const texts = kept === null ? null : incompleteTexts(kept, t);
  if (texts === null) return null;
  const next = isDataOpen ? t('backup.kept.lastResort') : t('backup.kept.laterOrSupport');
  return {
    tone: 'error',
    title: texts.title,
    lines: [texts.message, ...(retryFailed ? [next] : [])],
    buttons: [{ key: 'retry', label: t('backup.kept.retry'), onPress: retry, disabled: !canRetry }],
  };
}

function incompleteTexts(
  kept: KeptManualBackups,
  t: TFunction,
): { readonly title: string; readonly message: string } | null {
  if (kept.status === 'unreadable') {
    return {
      title: t('backup.kept.unreadable.title'),
      message: t('backup.kept.unreadable.message'),
    };
  }
  if (!kept.mayHideCopies) return null;
  return {
    title: t('backup.kept.mayHideCopies.title'),
    message: t('backup.kept.mayHideCopies.message'),
  };
}

function notSharedMessage(takenAt: number, t: TFunction): Message {
  const moment = momentOf(takenAt, t);
  return {
    tone: 'error',
    title: t('backup.shareFailed.title'),
    lines: [t('backup.shareFailed.previousAfterFailure', { moment })],
    buttons: [],
  };
}

const styles = StyleSheet.create({
  section: { gap: spacing.inset },
  heading: { fontSize: fontSize.section, fontWeight: 'bold', color: colors.text },
  entry: { gap: spacing.related },
  name: { fontSize: fontSize.entry, fontWeight: '600', color: colors.text },
  detail: { fontSize: fontSize.detail, color: colors.textSecondary },
});
