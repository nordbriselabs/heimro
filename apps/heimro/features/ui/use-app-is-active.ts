import { useSyncExternalStore } from 'react';
import { AppState } from 'react-native';

function onAppStateChanged(listener: () => void): () => void {
  const subscription = AppState.addEventListener('change', listener);
  return () => subscription.remove();
}

const isActive = (): boolean => AppState.currentState === 'active';

/**
 * Whether the app is in the foreground and takes input. Show an alert that matters only then: Android
 * never shows one that comes while the app is in the background, and calls nothing back (React Native's
 * `DialogModule.kt` keeps it in a helper that it builds anew on every use; read from its source, #488).
 * Everything but `active` counts as no, also `inactive` on iOS and a state that is not known yet.
 */
export function useAppIsActive(): boolean {
  return useSyncExternalStore(onAppStateChanged, isActive);
}
