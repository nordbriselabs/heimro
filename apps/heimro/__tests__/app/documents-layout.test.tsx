// Lives outside `app/` on purpose: Expo Router treats every file in `app/` as a route.
// Expo Router's test navigator does not draw a stack's header, so this test reads the options the
// Documents tab hands its stack (as more-layout.test.tsx).
import { describe, expect, it, jest } from '@jest/globals';
import { render } from '@testing-library/react-native';

import DocumentsStackLayout from '../../app/(tabs)/documents/_layout';

const mockScreens: unknown[] = [];

jest.mock('expo-router', () => {
  const Stack = ({ children }: { children: unknown }) => children;
  Stack.Screen = (props: unknown) => {
    mockScreens.push(props);
    return null;
  };
  return { Stack };
});

describe('DocumentsStackLayout', () => {
  it('shows the stack header with a title per screen, since the tabs draw none', async () => {
    await render(<DocumentsStackLayout />);

    expect(mockScreens).toEqual([
      { name: 'index', options: { title: 'Dokumente' } },
      { name: 'document/[documentId]', options: { title: 'Dokument' } },
      { name: 'document/new', options: { title: 'Dokument hinzufügen' } },
      { name: 'document/edit', options: { title: 'Dokument bearbeiten' } },
      { name: 'contact/[contactId]', options: { title: 'Kontakt' } },
      { name: 'contact/new', options: { title: 'Kontakt anlegen' } },
      { name: 'contact/edit', options: { title: 'Kontakt bearbeiten' } },
      { name: 'device/[deviceId]', options: { title: 'Gerät' } },
      { name: 'device/new', options: { title: 'Gerät anlegen' } },
      { name: 'device/edit', options: { title: 'Gerät bearbeiten' } },
    ]);
  });
});
