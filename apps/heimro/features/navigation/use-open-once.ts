/**
 * Makes a button or a row of a list open its screen only once, also on a double tap: `router.push`
 * puts a second screen on top of the first. Below a form that was saved, the second one would show
 * the old values, or be empty and invite the user to create the same thing twice. Below a detail
 * page, the second one would make "back" lead to the same page again.
 */
import { useFocusEffect } from 'expo-router';
import { useCallback, useRef } from 'react';

/**
 * Returns a function that calls `open`, which pushes a screen on top of this one. Until this screen
 * has the focus again, further calls do nothing. Buttons and rows that are on one screen and open
 * different screens share one returned function and pass what to open. Rows of documents have a lock
 * of their own (`useOpenDocument`), so next to other rows, as on a contact's page, quick taps on one
 * of each still open two screens.
 */
export function useOpenOnce<Args extends readonly unknown[]>(
  open: (...args: Args) => void,
): (...args: Args) => void {
  // A ref, not state: the second tap can come before the next render.
  const opened = useRef(false);
  useFocusEffect(
    useCallback(() => {
      opened.current = false;
    }, []),
  );
  return (...args) => {
    if (opened.current) return;
    open(...args);
    opened.current = true;
  };
}
