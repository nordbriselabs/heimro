/**
 * "Daten für den Support teilen" below a failed backup or start (ADR-0012 §9, ADR-0051): what the
 * file is, the button, and how writing and sharing it went.
 */
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';

import { format } from '../../i18n/format';
import type { SupportDataFailure } from '../../services/backup/support-data';
import {
  isIncomplete,
  lacksDatabaseFile,
  type MissingSupportData,
} from '../../services/backup/support-data-gaps';
import { megabytesRoundedUp } from '../../services/storage-megabytes';
import { ActionButton } from '../ui/action-button';
import { useAnnouncement } from '../ui/save-failure';
import { announcementOf, MessageBox, type Message } from './message-box';
import type { SupportDataOnDevice, SupportDataProgress } from './use-support-data';

/** Props of `SupportDataSection`. */
export interface SupportDataSectionProps {
  /** What the file is for, already translated. */
  readonly intro: string;
  readonly progress: SupportDataProgress;
  readonly disabled: boolean;
  readonly onShare: () => void;
  /** Opens the storage settings, or null where nothing can. */
  readonly manageStorage: (() => void) | null;
}

export function SupportDataSection(props: SupportDataSectionProps) {
  const { intro, progress, disabled, onShare, manageStorage } = props;
  const { t } = useTranslation();
  const message = messageOf(progress, manageStorage, t);
  useAnnouncement(progress, announcementOf(message));

  return (
    <View style={styles.section}>
      <Text>{intro}</Text>
      {progress.kind === 'writing' ? (
        <>
          <ActivityIndicator accessible={false} />
          <Text accessibilityLiveRegion="polite">{t('supportData.writing')}</Text>
        </>
      ) : null}
      {message === null ? null : <MessageBox message={message} />}
      <ActionButton label={t('supportData.share')} onPress={onShare} disabled={disabled} />
    </View>
  );
}

/**
 * After sharing: stay until the file arrived, since leaving deletes it. The screen shows it as long
 * as the file is there, also while a new backup runs and after it.
 */
export function SupportDataWaitNote({ file }: { readonly file: SupportDataOnDevice | null }) {
  const { t } = useTranslation();
  const text = file?.shared === true ? t('supportData.shared') : null;
  useAnnouncement(file, text);
  if (text === null) return null;
  return <MessageBox message={{ tone: 'plain', title: null, lines: [text], buttons: [] }} />;
}

/**
 * Says that the file lacks something (ADR-0050): on its own line that a database file is missing,
 * since that can cost many entries, and how many stored files, as far as that is known.
 * Shown as long as the file is there, also before and after it is shared.
 */
export function SupportDataMissingNote({ file }: { readonly file: SupportDataOnDevice | null }) {
  const { t } = useTranslation();
  const missing = file?.missing ?? null;
  const message = missing === null || !isIncomplete(missing) ? null : missingMessage(missing, t);
  useAnnouncement(missing, announcementOf(message));
  return message === null ? null : <MessageBox message={message} />;
}

function missingMessage(missing: MissingSupportData, t: TFunction): Message {
  const { storedFiles } = missing;
  return {
    tone: 'plain',
    title: t('supportData.missing.title'),
    lines: [
      ...(lacksDatabaseFile(missing) ? [t('supportData.missing.database')] : []),
      ...(storedFiles > 0
        ? [
            t('supportData.missing.storedFiles', {
              count: storedFiles,
              number: format.number(storedFiles),
            }),
          ]
        : []),
      ...(missing.folders > 0 ? [t('supportData.missing.folders')] : []),
      t('supportData.missing.shareAnyway'),
    ],
    buttons: [],
  };
}

function messageOf(
  progress: SupportDataProgress,
  manageStorage: (() => void) | null,
  t: TFunction,
): Message | null {
  switch (progress.kind) {
    case 'none':
    case 'writing':
    case 'sharing':
      return null;
    case 'not-shared':
      return {
        tone: 'error',
        title: t('supportData.failed.title'),
        lines: [t('supportData.failed.notShared')],
        buttons: [],
      };
    case 'not-written': {
      const { failure } = progress;
      // Only this button, never one to delete a backup: it may be the only copy (ADR-0012 §7).
      const buttons =
        failure.code === 'insufficient-storage' && manageStorage !== null
          ? [
              {
                key: 'manage-storage',
                label: t('backup.manageStorage'),
                onPress: manageStorage,
              },
            ]
          : [];
      return {
        tone: 'error',
        title: t('supportData.failed.title'),
        lines: [failureText(failure, t)],
        buttons,
      };
    }
  }
}

function failureText(failure: SupportDataFailure, t: TFunction): string {
  if (failure.code === 'insufficient-storage') {
    const megabytes = format.number(megabytesRoundedUp(failure.bytesNeeded));
    return t('supportData.failed.storageFull', { megabytes });
  }
  switch (failure.reason) {
    case 'file-changed':
      return t('supportData.failed.fileChanged');
    case 'nothing-found':
      return t('supportData.failed.nothingFound');
    case 'error':
      return t('supportData.failed.error');
  }
}

const styles = StyleSheet.create({ section: { gap: 12 } });
