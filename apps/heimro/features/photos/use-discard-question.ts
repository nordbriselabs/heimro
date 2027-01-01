/**
 * "Foto verwerfen?" before a photo that is not saved is dropped (ADR-0035 "When an open save
 * ends"), or "Dokument verwerfen?" once it has its form (#476): by "Abbrechen", and by everything
 * that would remove the screen, such as the back button, the back gesture or a tap on the tab it is
 * in. Switching to another tab removes nothing.
 */
import { usePreventRemove } from 'expo-router';
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { askWithAlert } from '../../services/dialog';

/** What leaving means now. */
export interface DiscardQuestion {
  /**
   * `unsaved`: the photo is lost. `saving`: its first save runs and can still end either way, also
   * while the question is open. `maybe-saved`: an attempt may have stored it (ADR-0058). `none`:
   * there is nothing to lose, so nothing is asked.
   */
  readonly about: 'unsaved' | 'saving' | 'maybe-saved' | 'none';
  /** Drops the photo and shows the page the photo began on. */
  readonly discard: () => void;
  /**
   * Asked first while `maybe-saved`: whether it turned out to be saved. True leaves without the
   * question; what the user sees then is the caller's.
   */
  readonly settle?: () => boolean;
  /** Whose texts: the part of `de.ts` that asks; all have the same keys. */
  readonly texts?: 'photoDiscard' | 'documentDiscard' | 'documentShotDiscard';
}

const MESSAGES = {
  unsaved: 'unsaved',
  saving: 'saving',
  'maybe-saved': 'maybeSaved',
} as const;

/** Keeps the screen while it is mounted; returns what "Abbrechen" calls. */
export function useDiscardQuestion({
  about,
  discard,
  settle,
  texts = 'photoDiscard',
}: DiscardQuestion): () => void {
  const { t } = useTranslation();
  const isAsking = useRef(false);

  const leave = async (): Promise<void> => {
    if (about === 'none') return discard();
    if (isAsking.current) return;
    if (about === 'maybe-saved' && settle?.() === true) return;
    isAsking.current = true;
    const choice = await askWithAlert({
      title: t(`${texts}.title`),
      message: t(`${texts}.${MESSAGES[about]}`),
      buttons: [
        { choice: 'keep', label: t(`${texts}.keep`), style: 'cancel' },
        { choice: 'discard', label: t(`${texts}.discard`), style: 'destructive' },
      ],
      dismissChoice: 'keep',
    });
    isAsking.current = false;
    if (choice === 'discard') discard();
  };

  // The blocked step is not repeated: the page the photo began on is where the user goes back to.
  usePreventRemove(true, () => void leave());
  return () => void leave();
}
