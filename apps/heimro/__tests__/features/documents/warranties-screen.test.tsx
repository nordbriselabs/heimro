import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { DatabaseError, type Document } from '@nordbrise/home-core';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';
import { AppState, type AppStateStatus } from 'react-native';

import { RepairProblemProvider } from '../../../features/backup/repair-problem-context';
import { DocumentsScreen } from '../../../features/documents/documents-screen';
import { WarrantiesScreen } from '../../../features/documents/warranties-screen';
import { de } from '../../../i18n/de';
import type { DataAccess } from '../../../services/data-access/data-access';
import { DataAccessProvider } from '../../../services/data-access/data-access-context';
import type { Repositories } from '../../../services/data-access/guarded-repositories';
import { refocus } from '../../../test-support/fake-focus';
import {
  fakeReadAccess,
  syntheticDevice,
  syntheticDocument,
  syntheticFloor,
  syntheticProperty,
  syntheticRoom,
} from '../../../test-support/fake-read-access';

// No navigator in this test; the route is tested in __tests__/app/navigation.test.tsx.
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), dismissTo: jest.fn() },
  useFocusEffect: jest.requireActual<typeof import('../../../test-support/fake-focus')>(
    '../../../test-support/fake-focus',
  ).fakeUseFocusEffect,
}));

const HOUSE_ID = '01900000-0000-7000-8000-0000000000a1';
const GROUND_ID = '01900000-0000-7000-8000-0000000000b1';

const SOON = 'Endet in den nächsten 30 Tagen';
const RUNNING = 'Läuft noch';
const EXPIRED = 'Abgelaufen';

const home = {
  properties: [syntheticProperty(HOUSE_ID, 'Haus Muster')],
  floors: [syntheticFloor(GROUND_ID, HOUSE_ID, 'Erdgeschoss', 0)],
  rooms: [syntheticRoom('r1', 'Küche', GROUND_ID)],
  devices: [syntheticDevice('g1', HOUSE_ID, 'Backofen', 'r1')],
};

const until = (id: string, title: string, day: string | null, fields: Partial<Document> = {}) =>
  syntheticDocument(id, HOUSE_ID, { title, warrantyUntil: day, ...fields });

const documents = [
  until('d1', 'Markise', '2028-01-01'),
  until('d2', 'Ofen', '2026-07-01', { kind: 'invoice', deviceId: 'g1', roomId: 'r1' }),
  until('d3', 'Lampe', '2026-06-01', { kind: 'contract', roomId: 'r1' }),
  until('d4', 'Pumpe', '2026-05-31', { deviceId: 'in-trash', roomId: 'in-trash' }),
  until('d5', 'Fenster', '2026-07-02', { kind: 'manual' }),
  until('d7', 'Ohne Garantie', null),
];

const listeners = new Set<(state: AppStateStatus) => void>();

/** The user leaves the app or comes back to it. */
const appGoes = (state: AppStateStatus) =>
  act(() => {
    AppState.currentState = state;
    for (const listener of [...listeners]) listener(state);
  });

const renderWith = (access: DataAccess, content = <WarrantiesScreen />) =>
  render(<DataAccessProvider value={access}>{content}</DataAccessProvider>);

/** The headings from top to bottom. */
function shown(): string[] {
  return screen
    .getAllByText(/./)
    .filter(({ props }) => props.accessibilityRole === 'header')
    .map(({ props }) => String(props.children));
}

const rows = (): string[] =>
  screen.queryAllByRole('button').map((row) => String(row.props.accessibilityLabel));

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers({ now: new Date(2026, 5, 1, 12), advanceTimers: true });
  listeners.clear();
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
    const changed = listener as (state: AppStateStatus) => void;
    listeners.add(changed);
    return { remove: () => listeners.delete(changed) } as never;
  });
});

afterEach(() => {
  AppState.currentState = 'active';
  jest.useRealTimers();
});

describe('WarrantiesScreen', () => {
  it('shows every document with a warranty under its group, with day, device and room', async () => {
    await renderWith(fakeReadAccess({ ...home, documents }));

    expect(shown()).toEqual([SOON, RUNNING, EXPIRED]);
    expect(rows()).toEqual([
      'Lampe, Endet am 01.06.2026, Küche',
      'Ofen, Endet am 01.07.2026, Backofen, Küche',
      'Fenster, Endet am 02.07.2026',
      'Markise, Endet am 01.01.2028',
      // What it was linked to is in the trash.
      'Pumpe, Endete am 31.05.2026',
    ]);
  });

  it('leaves out the heading of a group without entries', async () => {
    const awning = until('d1', 'Markise', '2028-01-01');
    await renderWith(fakeReadAccess({ ...home, documents: [awning] }));

    expect(shown()).toEqual([RUNNING]);
  });

  it('opens the page of the document, once for two quick taps', async () => {
    await renderWith(fakeReadAccess({ ...home, documents }));

    const row = screen.getByRole('button', { name: /^Ofen/ });
    expect(row.props.accessibilityHint).toBe('Öffnet das Dokument.');
    await fireEvent.press(row);
    await fireEvent.press(screen.getByRole('button', { name: /^Lampe/ }));

    expect(router.push).toHaveBeenCalledTimes(1);
    expect(router.push).toHaveBeenCalledWith({
      pathname: '/documents/document/[documentId]',
      params: { documentId: 'd2' },
    });
  });

  it('says how a warranty gets in while there is none', async () => {
    await renderWith(fakeReadAccess({ ...home, documents: [until('d7', 'Ohne', null)] }));

    expect(screen.getByRole('header', { name: 'Noch keine Garantien' })).toBeOnTheScreen();
    expect(screen.getByText(/„Garantie bis“ ausfüllen/)).toBeOnTheScreen();
  });

  it.each([
    ['the user comes back to the screen', () => refocus()],
    [
      'the user comes back to the app',
      async () => {
        await appGoes('background');
        await appGoes('active');
      },
    ],
  ])('is right again after midnight when %s', async (_when, comeBack) => {
    const lamp = until('d3', 'Lampe', '2026-06-01');
    const window = until('d5', 'Fenster', '2026-07-02');
    jest.setSystemTime(new Date(2026, 5, 1, 23, 59));
    await renderWith(fakeReadAccess({ ...home, documents: [lamp, window] }));
    expect(shown()).toEqual([SOON, RUNNING]);
    expect(rows()[0]).toBe('Lampe, Endet am 01.06.2026');

    jest.setSystemTime(new Date(2026, 5, 2, 0, 1));
    await comeBack();

    expect(shown()).toEqual([SOON, EXPIRED]);
    expect(rows()).toEqual(['Fenster, Endet am 02.07.2026', 'Lampe, Endete am 01.06.2026']);
  });

  it('shows what changed on another screen when the user comes back', async () => {
    const stored = { ...home, documents: [until('d3', 'Lampe', '2026-06-01')] };
    await renderWith(fakeReadAccess(stored));

    stored.documents[0] = until('d3', 'Lampe', '2027-06-01');
    await refocus();

    expect(shown()).toEqual([RUNNING]);
  });

  it('shows a failed read without its raw text and reads again on "Erneut versuchen"', async () => {
    const access = fakeReadAccess({ ...home, documents });
    if (access.kind !== 'ready') throw new Error('needs a ready access');
    let reads = 0;
    const repositories = {
      ...access.repositories,
      document: {
        listByProperty: () => {
          reads += 1;
          if (reads > 1) return documents;
          throw new DatabaseError(
            { code: 'read-failed', entity: 'document' },
            { cause: new Error('SQLITE_IOERR') },
          );
        },
      },
    } as unknown as Repositories;
    await renderWith({ ...access, repositories });

    expect(screen.getByRole('header', { name: 'Daten nicht geladen' })).toBeOnTheScreen();
    expect(screen.queryByText(/SQLITE_IOERR/)).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Erneut versuchen' }));

    expect(rows()).toHaveLength(5);
  });

  it('leads to creating a home without one, and says so in safe mode', async () => {
    const { unmount } = await renderWith(fakeReadAccess({}));
    expect(screen.getByRole('header', { name: 'Noch kein Zuhause' })).toBeOnTheScreen();
    await unmount();

    await renderWith({ kind: 'unavailable', reason: 'unexpected' });
    expect(screen.getByRole('header', { name: 'Daten nicht geladen' })).toBeOnTheScreen();
  });

  it('shows the notice of a failed repair instead of data that did load', async () => {
    const problem = {
      problem: { kind: 'restart-required' as const, failure: null },
      retry: jest.fn(),
      contactSupport: jest.fn(),
    };
    await renderWith(
      fakeReadAccess({ ...home, documents }),
      <RepairProblemProvider value={problem}>
        <WarrantiesScreen />
      </RepairProblemProvider>,
    );

    expect(screen.getByRole('header', { name: de.safeMode.title.restartRequired })).toBeVisible();
    expect(screen.queryByText(SOON)).toBeNull();
  });
});

describe('the way to the warranties above the documents', () => {
  const TWO = '2 Garantien enden in den nächsten 30 Tagen';

  it('says how many end soon, also while the filter hides them, and leads to the list', async () => {
    await renderWith(fakeReadAccess({ ...home, documents }), <DocumentsScreen />);
    expect(screen.getByText(TWO)).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('radio', { name: 'Angebot' }));

    await fireEvent.press(screen.getByRole('button', { name: `${TWO}. Garantien anzeigen` }));

    expect(router.push).toHaveBeenCalledWith('/documents/warranties');
  });

  it('counts a single one in the singular', async () => {
    const access = fakeReadAccess({ ...home, documents: [until('d3', 'Lampe', '2026-06-01')] });
    await renderWith(access, <DocumentsScreen />);

    expect(screen.getByText('1 Garantie endet in den nächsten 30 Tagen')).toBeOnTheScreen();
  });

  it('gives no hint when none ends soon, and still leads to the list', async () => {
    const access = fakeReadAccess({ ...home, documents: [until('d1', 'Markise', '2028-01-01')] });
    await renderWith(access, <DocumentsScreen />);

    expect(screen.queryByText(/in den nächsten 30 Tagen/)).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Garantien anzeigen' }));

    expect(router.push).toHaveBeenCalledWith('/documents/warranties');
  });

  it('counts anew after midnight', async () => {
    const access = fakeReadAccess({ ...home, documents: [until('d5', 'Fenster', '2026-07-02')] });
    await renderWith(access, <DocumentsScreen />);
    expect(screen.queryByText(/in den nächsten 30 Tagen/)).toBeNull();

    jest.setSystemTime(new Date(2026, 5, 2, 0, 1));
    await appGoes('background');
    await appGoes('active');

    expect(screen.getByText('1 Garantie endet in den nächsten 30 Tagen')).toBeOnTheScreen();
  });
});
