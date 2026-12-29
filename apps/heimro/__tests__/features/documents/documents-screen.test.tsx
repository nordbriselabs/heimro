import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { CONTACT_TRADES, DatabaseError, DOCUMENT_KINDS } from '@nordbrise/home-core';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';

import { RepairProblemProvider } from '../../../features/backup/repair-problem-context';
import { DocumentsScreen } from '../../../features/documents/documents-screen';
import { de } from '../../../i18n/de';
import type { DataAccess } from '../../../services/data-access/data-access';
import { DataAccessProvider } from '../../../services/data-access/data-access-context';
import type { Repositories } from '../../../services/data-access/guarded-repositories';
import { refocus } from '../../../test-support/fake-focus';
import {
  fakeReadAccess,
  syntheticContact,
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
const UPPER_ID = '01900000-0000-7000-8000-0000000000b2';
// Intl separates amount and currency sign with a no-break space.
const NBSP = '\u00A0';

const home = {
  properties: [syntheticProperty(HOUSE_ID, 'Haus Muster')],
  floors: [
    syntheticFloor(GROUND_ID, HOUSE_ID, 'Erdgeschoss', 0),
    syntheticFloor(UPPER_ID, HOUSE_ID, 'Obergeschoss', 1),
  ],
  rooms: [
    syntheticRoom('r1', 'Küche', GROUND_ID),
    syntheticRoom('r2', 'Bad', GROUND_ID),
    syntheticRoom('r3', 'Bad', UPPER_ID),
  ],
};
const boilerInvoice = syntheticDocument('d1', HOUSE_ID, {
  title: 'Rechnung Therme',
  kind: 'invoice',
  date: '2026-05-01',
  amountCents: 123456,
  vendor: 'Muster GmbH',
  roomId: 'r3',
});
const ovenManual = syntheticDocument('d2', HOUSE_ID, {
  title: 'Backofen',
  kind: 'manual',
  date: '2025-12-31',
  roomId: 'r1',
});
const undated = syntheticDocument('d3', HOUSE_ID, { title: 'Alter Zettel', vendor: 'Erika' });
const documents = [boilerInvoice, ovenManual, undated];

const BOILER_ROW = `Rechnung Therme, Rechnung, 01.05.2026, 1.234,56${NBSP}€, Muster GmbH`;
const OVEN_ROW = 'Backofen, Anleitung, 31.12.2025';
const UNDATED_ROW = 'Alter Zettel, Sonstiges, Ohne Datum, Erika';

function renderScreen(access: DataAccess) {
  return render(
    <DataAccessProvider value={access}>
      <DocumentsScreen />
    </DataAccessProvider>,
  );
}

/** The rows shown, by what a screen reader says for them: only they contain a comma. */
function shownRows(): string[] {
  return screen.queryAllByLabelText(/, /).map((row) => row.props.accessibilityLabel);
}

const openSection = (name: string) => fireEvent.press(screen.getByRole('tab', { name }));
const choose = (name: string) => fireEvent.press(screen.getByRole('radio', { name }));

/** `access` with the reads of `repository` answered by `listByProperty`. */
function withList(
  access: DataAccess,
  repository: keyof Repositories,
  listByProperty: () => unknown,
): DataAccess {
  if (access.kind !== 'ready') throw new Error('needs a ready access');
  const repositories = {
    ...access.repositories,
    [repository]: { listByProperty },
  } as unknown as Repositories;
  return { ...access, repositories };
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('DocumentsScreen', () => {
  it('opens on the documents, newest first and those without a date last', async () => {
    await renderScreen(fakeReadAccess({ ...home, documents }));

    expect(screen.getByRole('tab', { name: 'Dokumente', selected: true })).toBeOnTheScreen();
    expect(shownRows()).toEqual([BOILER_ROW, OVEN_ROW, UNDATED_ROW]);
    expect(screen.getByText(`1.234,56${NBSP}€ · Muster GmbH`)).toBeOnTheScreen();
    // Without amount and vendor there is no empty second line.
    expect(screen.getByText('Anleitung · 31.12.2025')).toBeOnTheScreen();
  });

  it('shows the devices with their room after one tap', async () => {
    const devices = [
      syntheticDevice('g1', HOUSE_ID, 'Waschmaschine', 'r3'),
      syntheticDevice('g2', HOUSE_ID, 'Heizung', null),
      syntheticDevice('g3', HOUSE_ID, 'Kühlschrank', 'r1'),
    ];
    await renderScreen(fakeReadAccess({ ...home, devices }));

    await openSection('Geräte');

    expect(screen.getByRole('tab', { name: 'Geräte', selected: true })).toBeOnTheScreen();
    expect(screen.getByRole('tab', { name: 'Dokumente', selected: false })).toBeOnTheScreen();
    expect(shownRows()).toEqual([
      'Heizung, Keinem Raum zugeordnet',
      'Kühlschrank, Küche',
      'Waschmaschine, Bad (Obergeschoss)',
    ]);
  });

  it('shows the contacts with company and trade after one tap', async () => {
    const contacts = [
      syntheticContact('k1', 'Muster GmbH', { company: 'Muster GmbH', trade: 'heating' }),
      syntheticContact('k2', 'Erika Beispiel', { company: 'Beispiel KG', trade: 'chimney_sweep' }),
      syntheticContact('k3', 'Ali Beispiel', { trade: 'electrical' }),
    ];
    await renderScreen(fakeReadAccess({ ...home, contacts }));

    await openSection('Kontakte');

    expect(shownRows()).toEqual([
      'Ali Beispiel, Elektro',
      'Erika Beispiel, Beispiel KG, Schornsteinfeger',
      // The company is the name already, so it is not said twice.
      'Muster GmbH, Heizung',
    ]);
  });

  it('has a German label of its own for every kind and trade', () => {
    expect(Object.keys(de.documentKind).sort()).toEqual([...DOCUMENT_KINDS].sort());
    expect(new Set(Object.values(de.documentKind)).size).toBe(DOCUMENT_KINDS.length);
    expect(Object.keys(de.contactTrade).sort()).toEqual([...CONTACT_TRADES].sort());
    expect(new Set(Object.values(de.contactTrade)).size).toBe(CONTACT_TRADES.length);
  });

  it('explains every empty section, without a button that leads nowhere', async () => {
    await renderScreen(fakeReadAccess(home));

    expect(screen.getByRole('header', { name: 'Noch keine Dokumente' })).toBeOnTheScreen();
    expect(screen.getByText(/Angebote, Verträge, Rechnungen/)).toBeOnTheScreen();
    expect(screen.getByText(/Mit „\+ Dokument“ das erste hinzufügen/)).toBeOnTheScreen();
    // The warranties stay within reach: their list explains itself while it is empty (#480).
    expect(screen.getAllByRole('button')).toHaveLength(2);
    expect(screen.getByText('+ Dokument')).toBeOnTheScreen();
    expect(screen.getByText('Garantien')).toBeOnTheScreen();
    expect(screen.queryByRole('radio')).toBeNull();
    await openSection('Geräte');
    expect(screen.getByRole('header', { name: 'Noch keine Geräte' })).toBeOnTheScreen();
    expect(screen.getByText(/Heizung oder Waschmaschine/)).toBeOnTheScreen();
    expect(screen.getByText(/Mit „\+ Gerät“ das erste anlegen/)).toBeOnTheScreen();
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(screen.getByText('+ Gerät')).toBeOnTheScreen();
    await openSection('Kontakte');
    expect(screen.getByRole('header', { name: 'Noch keine Kontakte' })).toBeOnTheScreen();
    expect(screen.getByText(/Mit „\+ Kontakt“ den ersten anlegen/)).toBeOnTheScreen();
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(screen.getByText('+ Kontakt')).toBeOnTheScreen();
  });

  it('filters by kind and room together, says so, and resets both with one tap', async () => {
    await renderScreen(fakeReadAccess({ ...home, documents }));
    expect(screen.queryByText(/^Gefiltert/)).toBeNull();

    await choose('Rechnung');
    expect(shownRows()).toEqual([BOILER_ROW]);
    expect(screen.getByRole('radio', { name: 'Rechnung', checked: true })).toBeOnTheScreen();
    expect(screen.getByText('Gefiltert: 1 von 3')).toBeOnTheScreen();

    await choose('Bad (Obergeschoss)');
    expect(shownRows()).toEqual([BOILER_ROW]);

    await choose('Küche');
    expect(shownRows()).toEqual([]);
    expect(
      screen.getByRole('header', { name: 'Kein Dokument passt zum Filter' }),
    ).toBeOnTheScreen();
    expect(screen.queryByText('Noch keine Dokumente')).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: 'Filter zurücksetzen' }));

    expect(shownRows()).toHaveLength(3);
    expect(screen.getByRole('radio', { name: 'Alle Arten', checked: true })).toBeOnTheScreen();
    expect(screen.getByRole('radio', { name: 'Alle Räume', checked: true })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Filter zurücksetzen' })).toBeNull();
  });

  it('finds the documents without a room', async () => {
    await renderScreen(fakeReadAccess({ ...home, documents }));

    await choose('Ohne Raum');

    expect(shownRows()).toEqual([UNDATED_ROW]);
  });

  it('keeps the filter while the user looks at another section', async () => {
    await renderScreen(fakeReadAccess({ ...home, documents }));
    await choose('Anleitung');

    await openSection('Kontakte');
    await openSection('Dokumente');

    expect(shownRows()).toEqual([OVEN_ROW]);
  });

  it('shows what changed on another screen when the user comes back', async () => {
    // Mutable on purpose: what another screen saves lands here.
    const stored = { ...home, rooms: [...home.rooms], documents: [...documents] };
    await renderScreen(fakeReadAccess(stored));
    await choose('Küche');
    expect(shownRows()).toEqual([OVEN_ROW]);

    // The kitchen goes to the trash with its document, and a document is added.
    stored.rooms.shift();
    stored.documents.splice(1, 1);
    stored.documents.unshift(
      syntheticDocument('d4', HOUSE_ID, { title: 'Neu', date: '2026-06-01' }),
    );
    await refocus();

    // The room of the filter is gone, and the filter with it.
    expect(shownRows()).toEqual(['Neu, Sonstiges, 01.06.2026', BOILER_ROW, UNDATED_ROW]);
    expect(screen.queryByText(/^Gefiltert/)).toBeNull();
  });

  it('says that there is no home yet and leads to creating one', async () => {
    await renderScreen(fakeReadAccess({}));

    expect(screen.getByRole('header', { name: 'Noch kein Zuhause' })).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Zuhause anlegen' }));

    expect(router.dismissTo).toHaveBeenCalledWith('/');
  });

  it('says that the data did not load in safe mode', async () => {
    await renderScreen({ kind: 'unavailable', reason: 'unexpected' });

    expect(screen.getByRole('header', { name: 'Daten nicht geladen' })).toBeOnTheScreen();
    expect(screen.getByText(/Heimro wieder öffnen/)).toBeOnTheScreen();
  });

  it('leads to the backups when the data folder looks unexpected', async () => {
    await renderScreen({ kind: 'unavailable', reason: 'data-folder-unexpected' });

    await fireEvent.press(screen.getByRole('button', { name: 'Backups und Support' }));

    expect(router.push).toHaveBeenCalledWith('/more/backup', { withAnchor: true });
  });

  it('shows the notice of a failed repair instead of data that did load', async () => {
    const problem = {
      problem: { kind: 'restart-required' as const, failure: null },
      retry: jest.fn(),
      contactSupport: jest.fn(),
    };
    await render(
      <RepairProblemProvider value={problem}>
        <DataAccessProvider value={fakeReadAccess({ ...home, documents })}>
          <DocumentsScreen />
        </DataAccessProvider>
      </RepairProblemProvider>,
    );

    expect(screen.getByRole('header', { name: de.safeMode.title.restartRequired })).toBeVisible();
    expect(shownRows()).toEqual([]);
    expect(screen.queryByRole('tab')).toBeNull();
  });

  it('shows a failed read without its raw text and reads again on "Erneut versuchen"', async () => {
    let reads = 0;
    const access = withList(fakeReadAccess(home), 'document', () => {
      reads += 1;
      if (reads > 1) return documents;
      throw new DatabaseError(
        { code: 'read-failed', entity: 'document' },
        { cause: new Error('SQLITE_IOERR') },
      );
    });
    await renderScreen(access);

    expect(screen.getByRole('header', { name: 'Daten nicht geladen' })).toBeOnTheScreen();
    expect(screen.queryByText(/SQLITE_IOERR/)).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Erneut versuchen' }));

    expect(shownRows()).toHaveLength(3);
  });

  it('keeps the other sections open when a contact is unreadable', async () => {
    const access = withList(fakeReadAccess({ ...home, documents }), 'contact', () => {
      throw new DatabaseError({
        code: 'unknown-enum-value',
        table: 'contact',
        id: 'k1',
        column: 'trade',
      });
    });
    await renderScreen(access);

    await openSection('Kontakte');
    expect(screen.getByRole('header', { name: 'Eintrag nicht lesbar' })).toBeOnTheScreen();
    expect(screen.queryByRole('button')).toBeNull();

    await openSection('Dokumente');
    expect(shownRows()).toHaveLength(3);
  });

  it('offers no retry for a storage error, which a read never reports', async () => {
    const access = withList(fakeReadAccess(home), 'document', () => {
      throw new DatabaseError({
        code: 'write-failed',
        step: 'statement',
        reason: 'storage-full',
        entity: 'document',
      });
    });
    await renderScreen(access);

    expect(screen.getByText(/kein Speicher mehr frei/)).toBeOnTheScreen();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
