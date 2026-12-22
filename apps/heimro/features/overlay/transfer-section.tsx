/**
 * The part of the overlay that transfers the markings of the overlay photo to the base photo (spec
 * F7, #257): the button, active only with a usable stored alignment, and what the last transfer
 * led to. An alignment beyond a threshold blocks nothing (ADR-0043 §5). The rules live in
 * `useMarkingTransfer`; this shows it.
 */
import type { AnnotationTransfer, PhotoAlignment } from '@nordbrise/home-core';
import type { ParseKeys, TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';

import { format } from '../../i18n/format';
import type { ReadyDataAccess } from '../../services/data-access/data-access';
import type { RepositoryErrorKeys } from '../../services/data-access/repository-error-message';
import { ActionButton } from '../ui/action-button';
import { SaveFailure, useAnnouncement, type SaveFailureTexts } from '../ui/save-failure';
import type { ShownOutcome } from '../ui/save-lock';
import { useMarkingTransfer, type ShownTransfer } from './use-marking-transfer';

/** Props of `TransferSection`. */
export interface TransferSectionProps {
  readonly access: ReadyDataAccess;
  /** The usable stored alignment of the shown pair, or null without one. */
  readonly alignment: PhotoAlignment | null;
  /** Reads the wall and its photos again. */
  readonly onReload: () => void;
}

/** The transfer of the shown pair; without a usable alignment the button is shown disabled. */
export function TransferSection({ access, alignment, onReload }: TransferSectionProps) {
  const { t } = useTranslation();
  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={styles.title}>
        {t('overlay.transfer.title')}
      </Text>
      {alignment === null ? (
        <>
          <Text>{t('overlay.transfer.needsAlignment')}</Text>
          <ActionButton label={t('overlay.transfer.start')} onPress={() => undefined} disabled />
        </>
      ) : (
        // Another alignment starts without the result of the one before.
        <AlignedTransfer
          key={alignment.id}
          access={access}
          alignment={alignment}
          onReload={onReload}
        />
      )}
    </View>
  );
}

function AlignedTransfer({
  access,
  alignment,
  onReload,
}: TransferSectionProps & { readonly alignment: PhotoAlignment }) {
  const { t } = useTranslation();
  const { lock, start, retry, reload } = useMarkingTransfer({ access, alignment, onReload });
  const { outcome, failure } = lock;
  const lines = outcomeLines(outcome, t);
  const failureTexts = failure === null ? null : transferFailureTexts(failure, t);
  useAnnouncement(
    outcome,
    failureTexts !== null
      ? `${failureTexts.title}. ${failureTexts.message}`
      : lines.length > 0
        ? lines.join(' ')
        : null,
  );
  return (
    <>
      <Text>{t('overlay.transfer.intro')}</Text>
      <ActionButton
        label={t('overlay.transfer.start')}
        onPress={start}
        disabled={lock.writesHidden}
      />
      {lines.length === 0 ? null : (
        <View accessibilityLiveRegion="polite" style={styles.result}>
          {lines.map((line) => (
            <Text key={line}>{line}</Text>
          ))}
        </View>
      )}
      {failure === null || failureTexts === null ? null : (
        <SaveFailure
          keys={failure}
          texts={failureTexts}
          onRetry={lock.recheckPending ? reload : retry}
          onReload={reload}
        />
      )}
    </>
  );
}

/** What to say about `outcome`, one sentence group per line; empty for none and for a failure. */
function outcomeLines(
  outcome: ShownOutcome<ShownTransfer> | null,
  t: TFunction,
): readonly string[] {
  switch (outcome?.kind) {
    case 'transferred':
      return transferLines(outcome.transfer, t);
    case 'landed':
      return [t('overlay.transfer.landed')];
    case 'not-saved':
      return [t('overlay.transfer.notTransferred')];
    case 'refused':
      return [t(`overlay.transfer.refused.${outcome.reason}`)];
    case 'failed':
    case undefined:
      return [];
  }
}

/** What was copied and, for each reason that left markings out, how many. */
function transferLines(transfer: AnnotationTransfer, t: TFunction): readonly string[] {
  const { transferred, alreadyTransferred, skippedOutside, skippedInvalid } = transfer;
  const left = [
    ['already', alreadyTransferred],
    ['outside', skippedOutside],
    ['invalid', skippedInvalid],
  ] as const;
  const leftLines = left
    .filter(([, count]) => count > 0)
    .map(([reason, count]) =>
      t(`overlay.transfer.left.${reason}`, { count, number: format.number(count) }),
    );
  const count = transferred.length;
  if (count > 0) {
    return [t('overlay.transfer.done', { count, number: format.number(count) }), ...leftLines];
  }
  return leftLines.length > 0
    ? [t('overlay.transfer.noneNew'), ...leftLines]
    : [t('overlay.transfer.empty')];
}

/** The keys that reword a general text for the transfer. */
type TransferWording =
  | 'overlay.transfer.failure.title'
  | 'overlay.transfer.failure.uncertainTitle'
  | 'overlay.transfer.failure.uncertain'
  | 'overlay.transfer.failure.writesBlocked'
  | 'overlay.transfer.failure.changed';

/** The texts of `dataAccess.error` that speak of saving one entry, with the transfer's wording. */
const TRANSFER_WORDING: Readonly<Partial<Record<ParseKeys, TransferWording>>> = Object.freeze({
  'dataAccess.error.notSavedTitle': 'overlay.transfer.failure.title',
  'dataAccess.error.alreadySavedTitle': 'overlay.transfer.failure.title',
  'dataAccess.error.maybeSavedTitle': 'overlay.transfer.failure.uncertainTitle',
  'dataAccess.error.commitUncertain': 'overlay.transfer.failure.uncertain',
  'dataAccess.error.writesBlocked': 'overlay.transfer.failure.writesBlocked',
  'dataAccess.error.entityNotFound': 'overlay.transfer.failure.changed',
  'dataAccess.error.entityDeleted': 'overlay.transfer.failure.changed',
  'dataAccess.error.entityExists': 'overlay.transfer.failure.changed',
  'dataAccess.error.assignmentMismatch': 'overlay.transfer.failure.changed',
});

function transferFailureTexts(
  { title, message }: RepositoryErrorKeys,
  t: TFunction,
): SaveFailureTexts {
  return {
    title: t(TRANSFER_WORDING[title] ?? title),
    message: t(TRANSFER_WORDING[message] ?? message),
  };
}

const styles = StyleSheet.create({
  section: { gap: 8 },
  title: { fontSize: 18, fontWeight: '600' },
  // Neutral, as the photo options: a result, neither a warning nor a failure.
  result: {
    gap: 4,
    padding: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#B0B7C3',
    backgroundColor: '#F4F6FA',
  },
});
