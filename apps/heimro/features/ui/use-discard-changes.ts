/**
 * "Eingaben verwerfen?" before a form with unsaved input is left (#472): by the back button, the
 * back gesture or a tap on the tab's own button. Switching to another tab removes nothing, so
 * nothing is asked there.
 */
import { usePreventRemove } from 'expo-router';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { askWithAlert } from '../../services/dialog';

/** What the form would lose now. */
export interface UnsavedInput {
  /** Whether leaving loses input: it differs from what is stored, as far as the form knows. */
  readonly changed: boolean;
  /** Whether a save may have landed although it reported an error; the question then says so. */
  readonly maybeSaved: boolean;
}

/**
 * Keeps the screen while there is unsaved input and the user has not chosen to drop it.
 *
 * @returns Lets the screen go without a question; call it right before leaving after a save.
 */
export function useDiscardChanges({ changed, maybeSaved }: UnsavedInput): () => void {
  const { t } = useTranslation();
  const isAsking = useRef(false);
  const [mayLeave, setMayLeave] = useState(false);

  const ask = async (leave: () => void): Promise<void> => {
    if (isAsking.current) return;
    isAsking.current = true;
    const choice = await askWithAlert({
      title: t('discardChanges.title'),
      message: t(maybeSaved ? 'discardChanges.maybeSaved' : 'discardChanges.unsaved'),
      buttons: [
        { choice: 'keep', label: t('discardChanges.keep'), style: 'cancel' },
        { choice: 'discard', label: t('discardChanges.discard'), style: 'destructive' },
      ],
      dismissChoice: 'keep',
    });
    isAsking.current = false;
    if (choice === 'keep') return;
    setMayLeave(true);
    leave();
  };

  const allowRemoval = usePreventRemove(changed && !mayLeave, ({ repeat }) => void ask(repeat));
  return () => {
    // Both, as Expo Router asks for it: the state for the next render, the call for this one.
    setMayLeave(true);
    allowRemoval();
  };
}
