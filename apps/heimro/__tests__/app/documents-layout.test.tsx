// Lives outside `app/` on purpose: Expo Router treats every file in `app/` as a route.
// Expo Router's test navigator does not draw a stack's header, so this test reads the options the
// Documents tab and the Home tab hand their stacks (as more-layout.test.tsx).
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { render } from '@testing-library/react-native';

import DocumentsStackLayout from '../../app/(tabs)/(documents)/_layout';
import HomeStackLayout from '../../app/(tabs)/(home)/_layout';

const mockScreens: unknown[] = [];

jest.mock('expo-router', () => {
  const Stack = ({ children }: { children: unknown }) => children;
  Stack.Screen = (props: unknown) => {
    mockScreens.push(props);
    return null;
  };
  return { Stack };
});

/** The pages and forms both tabs have. */
const RECORD_SCREENS = [
  { name: 'documents/document/[documentId]', options: { title: 'Dokument' } },
  { name: 'documents/document/new', options: { title: 'Dokument hinzufügen' } },
  { name: 'documents/document/edit', options: { title: 'Dokument bearbeiten' } },
  { name: 'documents/contact/[contactId]', options: { title: 'Kontakt' } },
  { name: 'documents/contact/new', options: { title: 'Kontakt anlegen' } },
  { name: 'documents/contact/edit', options: { title: 'Kontakt bearbeiten' } },
  { name: 'documents/device/[deviceId]', options: { title: 'Gerät' } },
  { name: 'documents/device/new', options: { title: 'Gerät anlegen' } },
  { name: 'documents/device/edit', options: { title: 'Gerät bearbeiten' } },
  {
    name: 'documents/document/photo',
    options: {
      title: 'Foto des Dokuments',
      headerShown: false,
      presentation: 'fullScreenModal',
    },
  },
];

beforeEach(() => {
  mockScreens.length = 0;
});

describe('DocumentsStackLayout', () => {
  it('shows the stack header with a title per screen, since the tabs draw none', async () => {
    await render(<DocumentsStackLayout />);

    expect(mockScreens).toEqual([
      { name: 'documents/index', options: { title: 'Dokumente' } },
      { name: 'documents/warranties', options: { title: 'Garantien' } },
      ...RECORD_SCREENS,
    ]);
  });
});

describe('HomeStackLayout', () => {
  it('has a title for every page and form it shares with the Documents tab (#479)', async () => {
    await render(<HomeStackLayout />);

    expect(mockScreens).toEqual(expect.arrayContaining(RECORD_SCREENS));
  });
});
