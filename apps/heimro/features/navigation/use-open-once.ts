/**
 * Makes a button that opens a form open it only once, also on a double tap: `router.push` puts a
 * second form on top of the first, and after saving, the one below would show the old values, or be
 * empty and invite the user to create the same thing twice.
 */
import { useFocusEffect } from 'expo-router';
import { useCallback, useRef } from 'react';

/**
 * Returns a function that calls `open`, which pushes a screen on top of this one. Until this screen
 * has the focus again, further calls do nothing. Buttons that open different forms for the same data
 * share one returned function and pass what to open.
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
