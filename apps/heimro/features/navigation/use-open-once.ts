/**
 * Makes a button that opens a form open it only once, also on a double tap: `router.push` puts a
 * second form on top of the first, and after saving, the one below would show the old values.
 */
import { useFocusEffect } from 'expo-router';
import { useCallback, useRef } from 'react';

/**
 * Returns a function that calls `open`, which pushes a screen on top of this one. Until this screen
 * has the focus again, further calls do nothing.
 */
export function useOpenOnce(open: () => void): () => void {
  // A ref, not state: the second tap can come before the next render.
  const opened = useRef(false);
  useFocusEffect(
    useCallback(() => {
      opened.current = false;
    }, []),
  );
  return () => {
    if (opened.current) return;
    open();
    opened.current = true;
  };
}
