/**
 * "Daten für den Support teilen" below a failed backup or start (ADR-0012 §9, ADR-0051): what the
 * file is, the button, and how writing and sharing it went. The section of the copies from before a restore
 * has a button of its own and takes only the last part from here (#736).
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
import type {
  SupportDataOnDevice,
  SupportDataProgress,
  SupportDataShare,
} from './use-support-data';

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
  return (
    <View style={styles.section}>
      <Text>{intro}</Text>
      <SupportDataStatus content="data" progress={progress} manageStorage={manageStorage} />
      <ActionButton label={t('supportData.share')} onPress={onShare} disabled={disabled} />
    </View>
  );
}

/** What the file is about: the data of the app, or only the copies from before a restore. */
type SupportDataContent = 'data' | 'copies';

/** Props of `SupportDataStatus`. */
interface SupportDataStatusProps extends Pick<
  SupportDataSectionProps,
  'progress' | 'manageStorage'
> {
  readonly content: SupportDataContent;
}

/** That the file is being written, or why it was not written or shared. */
function SupportDataStatus({ content, progress, manageStorage }: SupportDataStatusProps) {
  const { t } = useTranslation();
  const message = messageOf(progress, content, manageStorage, t);
  useAnnouncement(progress, announcementOf(message));
  if (progress.kind === 'writing') {
    return (
      <>
        <ActivityIndicator accessible={false} />
        <Text accessibilityLiveRegion="polite">
          {content === 'copies' ? t('supportData.writingCopies') : t('supportData.writing')}
        </Text>
      </>
    );
  }
  return message === null ? null : <MessageBox message={message} />;
}

/** Props of `CopiesShareStatus`. */
export interface CopiesShareStatusProps {
  readonly share: SupportDataShare;
  /** Opens the storage settings, or null where nothing can. */
  readonly manageStorage: (() => void) | null;
}

/** How sharing the copies from before a restore went, and what holds as long as their file is there. */
export function CopiesShareStatus({ share, manageStorage }: CopiesShareStatusProps) {
  const { progress, file } = share;
  return (
    <>
      <SupportDataStatus content="copies" progress={progress} manageStorage={manageStorage} />
      <SupportDataMissingNote content="copies" file={file} />
      <SupportDataWaitNote file={file} />
    </>
  );
}

/**
 * After sharing: stay until the file arrived, since leaving deletes it. Or that a file which could not be
 * deleted may still be there (#748). The screen shows it as long as the file is there, also while a new
 * backup runs and after it.
 */
export function SupportDataWaitNote({ file }: { readonly file: SupportDataOnDevice | null }) {
  const { t } = useTranslation();
  const text = waitText(file, t);
  useAnnouncement(file, text);
  if (text === null) return null;
  return <MessageBox message={{ tone: 'plain', title: null, lines: [text], buttons: [] }} />;
}

function waitText(file: SupportDataOnDevice | null, t: TFunction): string | null {
  switch (file?.status) {
    case 'shared':
      return t('supportData.shared');
    case 'not-deleted':
      return t('supportData.notDeleted');
    default:
      return null;
  }
}

/**
 * Says that the file lacks something (ADR-0050): on its own line that a database file is missing,
 * since that can cost many entries, and how many stored files, as far as that is known.
 * Shown as long as the file is there, also before and after it is shared.
 */
export function SupportDataMissingNote({
  file,
  content,
}: {
  readonly file: SupportDataOnDevice | null;
  readonly content: SupportDataContent;
}) {
  const { t } = useTranslation();
  const missing = file?.missing ?? null;
  const message =
    missing === null || !isIncomplete(missing) ? null : missingMessage(missing, content, t);
  useAnnouncement(missing, announcementOf(message));
  return message === null ? null : <MessageBox message={message} />;
}

function missingMessage(
  missing: MissingSupportData,
  content: SupportDataContent,
  t: TFunction,
): Message {
  const { storedFiles } = missing;
  const database =
    content === 'copies' ? t('supportData.missing.copies') : t('supportData.missing.database');
  return {
    tone: 'plain',
    title: t('supportData.missing.title'),
    lines: [
      ...(lacksDatabaseFile(missing) ? [database] : []),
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
  content: SupportDataContent,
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
        lines: [failureText(failure, content, t)],
        buttons,
      };
    }
  }
}

function failureText(
  failure: SupportDataFailure,
  content: SupportDataContent,
  t: TFunction,
): string {
  if (failure.code === 'insufficient-storage') {
    const megabytes = format.number(megabytesRoundedUp(failure.bytesNeeded));
    return t('supportData.failed.storageFull', { megabytes });
  }
  switch (failure.reason) {
    case 'file-changed':
      return t('supportData.failed.fileChanged');
    case 'nothing-found':
      // Never that there is no data: here the app works.
      return content === 'copies'
        ? t('supportData.failed.noCopiesFound')
        : t('supportData.failed.nothingFound');
    case 'error':
      return t('supportData.failed.error');
  }
}

const styles = StyleSheet.create({ section: { gap: 12 } });
