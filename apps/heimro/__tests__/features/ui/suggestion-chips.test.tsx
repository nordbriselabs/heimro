import { expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';

import { SuggestionChips } from '../../../features/ui/suggestion-chips';

/** The responder event of a finger touching down, as React Native's Pressability reads it. */
const TOUCH_DOWN = {
  nativeEvent: { touches: [], changedTouches: [], pageX: 0, pageY: 0, timestamp: 0 },
  persist: () => undefined,
  currentTarget: { measure: () => undefined },
};

it('offers a button per name that is large enough, shows a touch and hands the name over', async () => {
  const onPick = jest.fn();
  await render(<SuggestionChips names={['Nordwand', 'Ostwand']} hint="Legt an." onPick={onPick} />);
  const chip = () => screen.getByRole('button', { name: 'Ostwand' });
  const atRest = StyleSheet.flatten(chip().props.style);
  expect(screen.getAllByHintText('Legt an.')).toHaveLength(2);
  expect(atRest.minHeight).toBeGreaterThanOrEqual(48);

  await fireEvent(chip(), 'responderGrant', TOUCH_DOWN);
  expect(StyleSheet.flatten(chip().props.style).backgroundColor).not.toBe(atRest.backgroundColor);
  await fireEvent.press(chip());

  expect(onPick.mock.calls).toEqual([['Ostwand']]);
});
