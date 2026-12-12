/**
 * Makes a screen read its data again when the user comes back to it: from a screen pushed on top
 * (after creating or renaming a room) or from another tab. Without it a screen keeps what it read
 * when it opened, and a saved change looks as if it were lost.
 */
import { useFocusEffect } from 'expo-router';
import { useCallback, useRef } from 'react';

/**
 * Calls `reload` every time the screen gets the focus again, not on the first focus: the screen
 * reads its data while rendering for the first time already. `reload` must be stable (a
 * `useCallback` or a state setter): `useFocusEffect` runs its effect again whenever the effect
 * changes while the screen has the focus (Expo Router docs, `useFocusEffect`).
 */
export function useReloadOnReturn(reload: () => void): void {
  const focusedBefore = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (focusedBefore.current) {
        reload();
        return;
      }
      focusedBefore.current = true;
    }, [reload]),
  );
}
