/**
 * A stand-in for Expo Router's `useFocusEffect` in tests that render a screen without a navigator:
 * the screen counts as focused once it is mounted, `blur()` plays "the user went to another tab"
 * and `refocus()` "the user came back to the screen", both for every mounted one. As with the real
 * hook, the cleanup an effect returns runs on blur, before the effect runs again and on unmount.
 * The real hook needs a navigator; with one, the tests in `__tests__/app/navigation.test.tsx` cover
 * it. Outside `__tests__/`, because Jest runs every file there as a test file. Import it from tests
 * only, in an `expo-router` mock:
 *
 *     jest.mock('expo-router', () => ({
 *       useFocusEffect: jest.requireActual<typeof import('…/fake-focus')>('…/fake-focus')
 *         .fakeUseFocusEffect,
 *     }));
 */
import { act } from '@testing-library/react-native';
import { useEffect } from 'react';

/** The effects of the mounted screens, run again by `refocus`, each with its pending cleanup. */
const focusEffects = new Map<() => unknown, unknown>();

function cleanUp(effect: () => unknown): void {
  const cleanup = focusEffects.get(effect);
  focusEffects.set(effect, undefined);
  if (typeof cleanup === 'function') cleanup();
}

function run(effect: () => unknown): void {
  cleanUp(effect);
  focusEffects.set(effect, effect());
}

/** Runs `effect` once the screen is mounted, and again on every `refocus()` while it is. */
export function fakeUseFocusEffect(effect: () => unknown): void {
  useEffect(() => {
    run(effect);
    return () => {
      cleanUp(effect);
      focusEffects.delete(effect);
    };
  }, [effect]);
}

/** The user comes back to every mounted screen: each one's focus effect runs again. */
export async function refocus(): Promise<void> {
  await act(() => {
    for (const effect of [...focusEffects.keys()]) run(effect);
  });
}

/** The user leaves every mounted screen, which stays mounted: each one's cleanup runs. */
export async function blur(): Promise<void> {
  await act(() => {
    for (const effect of [...focusEffects.keys()]) cleanUp(effect);
  });
}
