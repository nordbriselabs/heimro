// Lives outside `app/` on purpose: Expo Router treats every file in `app/` as a route.
// The options of the More tab's stack. Expo Router's test navigator does not draw a stack's
// header, so this test reads the options each screen hands the stack.
import { describe, expect, it, jest } from '@jest/globals';
import { render } from '@testing-library/react-native';

import MoreStackLayout from '../../app/(tabs)/more/_layout';

type ScreenProps = { readonly name: string; readonly options?: Record<string, unknown> };

const mockScreens: ScreenProps[] = [];

// No navigation container in this test: the stack only renders its screens, which record their
// props.
jest.mock('expo-router', () => {
  const Stack = ({ children }: { children: unknown }) => children;
  Stack.Screen = (props: ScreenProps) => {
    mockScreens.push(props);
    return null;
  };
  return { Stack };
});

function optionsOf(name: string): Record<string, unknown> | undefined {
  return mockScreens.find((screen) => screen.name === name)?.options;
}

describe('MoreStackLayout', () => {
  it('shows the stack header with the title on the list, the backup and the trash', async () => {
    mockScreens.length = 0;

    await render(<MoreStackLayout />);

    // The tabs draw no header: without the stack's, the list's title would sit under the status
    // bar and the notch.
    expect(optionsOf('index')).toEqual({ title: 'Mehr' });
    expect(optionsOf('backup')).toEqual({ title: 'Backup und Wiederherstellung' });
    expect(optionsOf('trash')).toEqual({ title: 'Papierkorb' });
  });
});
