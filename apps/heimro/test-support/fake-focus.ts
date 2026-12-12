/**
 * A stand-in for Expo Router's `useFocusEffect` in tests that render a screen without a navigator:
 * the screen counts as focused once it is mounted, and `refocus()` plays "the user came back to
 * the screen" for every mounted one. The real hook needs a navigator; with one, the tests in
 * `__tests__/app/navigation.test.tsx` cover it. Outside `__tests__/`, because Jest runs every file
 * there as a test file. Import it from tests only, in an `expo-router` mock:
 *
 *     jest.mock('expo-router', () => ({
 *       useFocusEffect: jest.requireActual<typeof import('…/fake-focus')>('…/fake-focus')
 *         .fakeUseFocusEffect,
 *     }));
 */
import { act } from '@testing-library/react-native';
import { useEffect } from 'react';

/** The effects of the mounted screens, run again by `refocus`. */
const focusEffects = new Set<() => unknown>();

/** Runs `effect` once the screen is mounted, and again on every `refocus()` while it is. */
export function fakeUseFocusEffect(effect: () => unknown): void {
  useEffect(() => {
    focusEffects.add(effect);
    effect();
    return () => {
      focusEffects.delete(effect);
    };
  }, [effect]);
}

/** The user comes back to every mounted screen: each one's focus effect runs again. */
export async function refocus(): Promise<void> {
  await act(() => {
    for (const effect of focusEffects) effect();
  });
}
