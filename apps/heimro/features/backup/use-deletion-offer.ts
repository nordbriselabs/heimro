/**
 * The proposal to delete an old backup in the message about a backup or a restore that failed for too little
 * storage (#291, ADR-0034 §4): one at a time, with what it is and which one stays, and another one on request.
 * It deletes nothing itself: the button asks the same question as the list, and how that ended stands here too,
 * since the list lies further down.
 */
import type { TFunction } from 'i18next';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { deletionOffersOf, type DeletionOffer } from '../../services/backup/deletion-offers';
import type { ListedBackup } from '../../services/backup/listed-backup';
import { askToDeleteManual, askToDeleteSafety, type ShownBackups } from './ask-to-delete';
import { deletionMessage, deletionWarnings, nameOfEntry } from './deletion-texts';
import type { MessageButton } from './message-box';
import { momentOf } from './moment';
import {
  namesOfSafetyBackups,
  safetyDeletionMessage,
  safetyDeletionWarnings,
} from './safety-deletion-texts';
import { sizeText } from './size-text';
import type { Deletion } from './use-deletion';
import type { SafetyDeletion } from './use-safety-deletion';

/** What `useDeletionOffer` needs. */
export interface DeletionOfferOptions {
  /** Both lists as the screen shows them. */
  readonly shown: ShownBackups;
  readonly deletion: Deletion;
  readonly safetyDeletion: SafetyDeletion;
  /** The backup of the lists whose restore failed for too little storage, never proposed (#517); or null. */
  readonly restored: ListedBackup | null;
  /** Whether nothing can be deleted right now, also while a list is read again. */
  readonly disabled: boolean;
}

/** The part of the message about the storage. */
export interface DeletionOfferView {
  /** Whether there is a backup to propose. */
  readonly hasBackup: boolean;
  /** The same if a restore of `listed`, or for null of a picked file, fails next. */
  readonly hasBackupBesides: (listed: ListedBackup | null) => boolean;
  /** How the last delete went, then the proposal; empty if there is neither. */
  readonly lines: readonly string[];
  /** Empty without a proposal. */
  readonly buttons: readonly MessageButton[];
  /** Goes back to the first choice, for a new backup or restore. */
  readonly restart: () => void;
}

export function useDeletionOffer(options: DeletionOfferOptions): DeletionOfferView {
  const { shown, deletion, safetyDeletion, restored, disabled } = options;
  const { t } = useTranslation();
  /** The one the user went on to; the first one as long as that is null or gone. */
  const [chosen, setChosen] = useState<string | null>(null);
  const restart = (): void => setChosen(null);
  const offers = deletionOffersOf(shown, deletion.failedFacts, restored);
  const hasBackupBesides = (listed: ListedBackup | null): boolean =>
    deletionOffersOf(shown, deletion.failedFacts, listed).length > 0;
  const index = Math.max(
    offers.findIndex((offer) => keyOf(offer) === chosen),
    0,
  );
  const offer = offers[index];
  const ended = endLines(options, t);
  if (offer === undefined) {
    return { hasBackup: false, hasBackupBesides, lines: ended, buttons: [], restart };
  }

  const name = nameOf(offer, shown, t);
  const ask = (): void => {
    if (offer.kind === 'manual') {
      askToDeleteManual(shown, offer.backup.takenAt, { deletion, t });
    } else {
      askToDeleteSafety(shown, offer.facts.entry, { name, deletion: safetyDeletion });
    }
  };
  const next = offers[(index + 1) % offers.length];
  const showNext = (): void => setChosen(next === undefined ? null : keyOf(next));
  return {
    restart,
    hasBackup: true,
    hasBackupBesides,
    lines: [...ended, ...offerLines(offer, name, t)],
    buttons: [
      {
        key: 'delete-offer',
        label: t('backupFailure.action.deletePreviousBackup'),
        onPress: ask,
        disabled,
      },
      ...(offers.length === 1
        ? []
        : [{ key: 'next-offer', label: t('backup.offer.next'), onPress: showNext, disabled }]),
    ],
  };
}

function keyOf(offer: DeletionOffer): string {
  if (offer.kind === 'manual') return `manual-${offer.backup.takenAt}`;
  const { backup } = offer.facts.entry;
  return backup === 'safety' ? backup : `kept-${backup.keptAt}`;
}

/** What the list of the screen calls it. */
function nameOf(offer: DeletionOffer, { safety }: ShownBackups, t: TFunction): string {
  if (offer.kind === 'manual') {
    return nameOfEntry({ kind: 'backup', takenAt: offer.backup.takenAt }, t);
  }
  const entries = safety?.status === 'read' ? safety.entries : [];
  return namesOfSafetyBackups(entries, t)[entries.indexOf(offer.facts.entry)] ?? '';
}

/** What the user has to know before the question: which one it is, its warnings, and the one that stays. */
function offerLines(offer: DeletionOffer, name: string, t: TFunction): readonly string[] {
  const proposal = (sizeInBytes: number | null): string =>
    t('backup.offer.proposal', { name, size: sizeText(sizeInBytes, t) });
  if (offer.kind === 'safety') {
    return [
      proposal(offer.facts.entry.sizeInBytes),
      ...safetyDeletionWarnings(offer.facts, t),
      t('backup.delete.confirm.forGood'),
    ];
  }
  const { backup, facts, counterpart } = offer;
  return [
    proposal(backup.sizeInBytes),
    ...(backup.isNotIntact ? [t('backup.offer.notIntact')] : []),
    ...deletionWarnings(facts, t),
    ...(counterpart === null
      ? []
      : [
          t(
            facts.fromNormalMode
              ? 'backup.offer.leavesOneWithoutMark'
              : 'backup.offer.leavesOneFromNormalMode',
            { moment: momentOf(backup.takenAt, t), other: momentOf(counterpart.takenAt, t) },
          ),
        ]),
    t('backup.delete.confirm.forGood'),
  ];
}

/** How the last delete of each list went, as the list says it. A failed one is repeated by its button there. */
function endLines(
  { shown, deletion, safetyDeletion }: DeletionOfferOptions,
  t: TFunction,
): readonly string[] {
  const { kept, safety, isDataOpen } = shown;
  const views = [deletion.view.kind, safetyDeletion.view.kind];
  if (views.includes('deleting')) return [t('backup.delete.waiting')];
  const noRetry = { canRetry: true, retry: () => undefined, repeat: () => undefined };
  const messages = [
    deletionMessage(deletion.view, { ...noRetry, kept, isDataOpen }, t),
    safetyDeletionMessage(safetyDeletion.view, { ...noRetry, list: safety }, t),
  ];
  const lines = messages.flatMap((message) =>
    message === null ? [] : [message.title, ...message.lines].filter((line) => line !== null),
  );
  return [
    // Both can say the same.
    ...new Set(lines),
    ...(views.includes('deleted') ? [t('backup.offer.tryAgain')] : []),
  ];
}
