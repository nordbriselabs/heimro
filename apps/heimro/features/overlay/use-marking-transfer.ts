/**
 * "Markierungen übertragen" of the overlay (#257): asks first, then runs one transfer
 * (`transfer-markings.ts`) and keeps what it led to.
 *
 * - One confirmation leads to at most one stored transfer: a second tap while the dialog is open
 *   starts nothing, and a confirmation that comes after the section is gone transfers nothing.
 * - What may follow a failure is the forms' rule (`save-lock.ts`): after an uncertain commit
 *   nothing transfers until "Neu laden" has read whether the copies are stored. The lock ends with
 *   the section (another pair, leaving the screen); transferring again is still safe then, since
 *   home-core skips every marking whose copy is on the base photo. The exception is a copy in the
 *   trash: it does not count as on the photo, so a new confirmation creates that copy again.
 * - "Erneut versuchen" follows only a try that wrote nothing, so it does not ask again. It works
 *   only while that failed try is the last one: a second tap before the next render does nothing.
 */
import type { EntityId, PhotoAlignment } from '@nordbrise/home-core';
import type { TFunction } from 'i18next';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import type { ReadyDataAccess } from '../../services/data-access/data-access';
import { askWithAlert, type Dialog } from '../../services/dialog';
import { saveFailureKeys, useSaveLock, type SaveLock } from '../ui/save-lock';
import { recheckTransfer, transferMarkings, type TransferOutcome } from './transfer-markings';

/** What the section shows: the last transfer, or that "Neu laden" found it stored after all. */
export type ShownTransfer = TransferOutcome | { readonly kind: 'landed' };

/** Options of `useMarkingTransfer`. */
export interface MarkingTransferOptions {
  readonly access: ReadyDataAccess;
  readonly alignment: PhotoAlignment;
  /** What is stored was open and has been read: the screen reads its photos again. */
  readonly onReload: () => void;
}

/** What the section reads and calls; see the file comment. */
export interface MarkingTransfer {
  readonly lock: SaveLock<ShownTransfer>;
  /** Asks, and transfers on a yes. */
  readonly start: () => void;
  /** "Erneut versuchen" after a try that wrote nothing. */
  readonly retry: () => void;
  /** "Neu laden": reads whether the last try landed. */
  readonly reload: () => void;
}

/** Nothing to leave: the overlay stays open after a transfer. */
const STAY = (): void => undefined;

/** Transferring the markings along `alignment`; see the file comment. */
export function useMarkingTransfer({
  access,
  alignment,
  onReload,
}: MarkingTransferOptions): MarkingTransfer {
  const { t } = useTranslation();
  const lock = useSaveLock<ShownTransfer>({ leave: STAY });
  const asking = useRef(false);
  const mounted = useRef(false);
  const givenIds = useRef<readonly EntityId[]>([]);
  // A ref, not the shown outcome: it closes at once, before the next render.
  const retryOpen = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const transfer = (): void => {
    if (!mounted.current || !lock.mayWrite()) return;
    const attempt = transferMarkings(access, alignment.id);
    givenIds.current = attempt.givenIds;
    retryOpen.current = saveFailureKeys(attempt.outcome)?.action?.kind === 'retry';
    lock.show(attempt.outcome);
  };

  return {
    lock,
    start: () => {
      if (asking.current || !lock.mayWrite()) return;
      asking.current = true;
      void askWithAlert(confirmDialog(t))
        .then((choice) => {
          if (choice === 'transfer') transfer();
        })
        .finally(() => {
          asking.current = false;
        });
    },
    retry: () => {
      if (retryOpen.current) transfer();
    },
    reload: () => {
      const found = recheckTransfer(access.repositories, alignment, givenIds.current);
      if (found.kind === 'landed') lock.show(found);
      else lock.recheck(() => found);
      if (found.kind !== 'failed') onReload();
    },
  };
}

function confirmDialog(t: TFunction): Dialog<'transfer' | 'cancel'> {
  return {
    title: t('overlay.transfer.confirmTitle'),
    message: t('overlay.transfer.confirm'),
    buttons: [
      { choice: 'cancel', label: t('overlay.transfer.cancel'), style: 'cancel' },
      { choice: 'transfer', label: t('overlay.transfer.confirmAction'), style: 'default' },
    ],
    dismissChoice: 'cancel',
  };
}
