import { useEffect, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';

function onAppStateChanged(listener: () => void): () => void {
  const subscription = AppState.addEventListener('change', listener);
  return () => subscription.remove();
}

const isActive = (): boolean => AppState.currentState === 'active';
const isInBackground = (): boolean => AppState.currentState === 'background';

/**
 * Whether the app is in the foreground and takes input. Show an alert that matters only then: Android
 * never shows one that comes while the app is in the background, and calls nothing back (React Native's
 * `DialogModule.kt` keeps it in a helper that it builds anew on every use; read from its source, #488).
 * Everything but `active` counts as no, also `inactive` on iOS and a state that is not known yet.
 */
export function useAppIsActive(): boolean {
  return useSyncExternalStore(onAppStateChanged, isActive);
}

/**
 * Whether the user has left the app. Unlike with `useAppIsActive`, a short `inactive` on iOS, such as
 * the control centre or a system dialog over the app, does not count.
 */
export function useAppIsInBackground(): boolean {
  return useSyncExternalStore(onAppStateChanged, isInBackground);
}

/** Calls `onReturn`, which must be stable, each time the app becomes active again. */
export function useOnAppReturn(onReturn: () => void): void {
  useEffect(
    () =>
      onAppStateChanged(() => {
        if (isActive()) onReturn();
      }),
    [onReturn],
  );
}
