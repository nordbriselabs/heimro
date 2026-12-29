// The page of a contact (#473) with the real list, form and routes in Expo Router's test navigator,
// over an in-memory contact repository. Synthetic data only.
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { DatabaseError, type Contact, type Document } from '@nordbrise/home-core';
import { router, Stack } from 'expo-router';
import { act, fireEvent, renderRouter, screen } from 'expo-router/testing-library';
import { Linking, StyleSheet } from 'react-native';

import DocumentsTab from '../../../app/(tabs)/(documents)/documents/index';
import ContactDetailRoute from '../../../app/(tabs)/(home,documents)/documents/contact/[contactId]';
import EditContactRoute from '../../../app/(tabs)/(home,documents)/documents/contact/edit';
import { DataAccessProvider } from '../../../services/data-access/data-access-context';
import { spyOnAlert } from '../../../test-support/alert-spy';
import {
  fakeContactStore,
  type FakeContactStore,
  type FakeContactStoreData,
} from '../../../test-support/fake-contact-store';
import {
  syntheticContact,
  syntheticDevice,
  syntheticDocument,
  syntheticFloor,
  syntheticProperty,
  syntheticRoom,
} from '../../../test-support/fake-read-access';

const HOUSE_ID = '01900000-0000-7000-8000-0000000000a1';
const CONTACT_ID = '01900000-0000-7000-8000-0000000000c1';
const DETAIL_ROUTE = `/documents/contact/${CONTACT_ID}`;
const OPEN_BUTTONS = ['Anrufen', 'E-Mail schreiben', 'Website öffnen'];
// Intl separates amount and currency sign with a no-break space.
const NBSP = '\u00A0';

const PLUMBER = syntheticContact(CONTACT_ID, 'Muster GmbH', {
  company: 'Muster Holding',
  trade: 'plumbing',
  phone: '+49 (0)30 23125000',
  email: 'post@example.org',
  website: 'www.example.org',
  note: 'Notdienst',
});

function newStore(
  contact: Partial<Contact> = {},
  data: Partial<FakeContactStoreData> = {},
): FakeContactStore {
  return fakeContactStore({
    properties: [syntheticProperty(HOUSE_ID, 'Haus')],
    contacts: [{ ...PLUMBER, ...contact }],
    ...data,
  });
}

const linkedDocument = (id: string, fields: Partial<Document>) =>
  syntheticDocument(id, HOUSE_ID, { contactId: CONTACT_ID, title: id, ...fields });

/** Opens the list and then the contact's page on top of it. */
async function open(store: FakeContactStore) {
  const Layout = () => (
    <DataAccessProvider value={store.access}>
      <Stack />
    </DataAccessProvider>
  );
  const rendered = await renderRouter(
    {
      _layout: Layout,
      index: () => null,
      'documents/index': DocumentsTab,
      'documents/contact/[contactId]': ContactDetailRoute,
      'documents/contact/edit': EditContactRoute,
    },
    { initialUrl: '/documents' },
  );
  await act(() => router.push(DETAIL_ROUTE as '/documents'));
  return rendered;
}

const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));

let openUrl: jest.SpiedFunction<typeof Linking.openURL>;

beforeEach(() => {
  // The Jest preset mocks it already, so its calls outlive `restoreAllMocks`.
  openUrl = jest.spyOn(Linking, 'openURL').mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('the page of a contact', () => {
  it('shows every detail, to be selected for copying, and opens nothing by itself', async () => {
    await open(newStore());

    expect(screen.getByRole('header', { name: 'Muster GmbH' })).toBeOnTheScreen();
    for (const value of [
      'Muster Holding',
      'Sanitär',
      '+49 (0)30 23125000',
      'post@example.org',
      'www.example.org',
      'Notdienst',
    ]) {
      expect(screen.getByText(value).props.selectable).toBe(true);
    }
    expect(openUrl).not.toHaveBeenCalled();
  });

  it('leaves out what is not filled in', async () => {
    const none = { company: null, phone: null, email: null, website: null, note: null };
    await open(newStore(none));

    for (const label of ['Firma', 'Telefon', 'E-Mail', 'Website', 'Notiz']) {
      expect(screen.queryByText(label)).toBeNull();
    }
    for (const name of OPEN_BUTTONS) expect(screen.queryByRole('button', { name })).toBeNull();
    expect(screen.getByText('Gewerk')).toBeOnTheScreen();
  });

  it.each([
    ['Anrufen', 'tel:+493023125000'],
    ['E-Mail schreiben', 'mailto:post@example.org'],
    ['Website öffnen', 'https://www.example.org'],
  ])('opens the address it built after a tap on "%s"', async (button, url) => {
    const alert = spyOnAlert();
    await open(newStore());

    await press(button);

    expect(openUrl.mock.calls).toEqual([[url]]);
    expect(alert.shown()).toEqual([]);
  });

  it('keeps what it cannot open safely as a text with a hint and no button', async () => {
    const values = {
      phone: '*21*03023125000#',
      email: 'a@example.org?bcc=b',
      website: 'javascript:alert(1)',
    };
    await open(newStore(values));

    for (const value of Object.values(values)) {
      expect(screen.getByText(value).props.selectable).toBe(true);
    }
    expect(screen.getAllByText(/nicht sicher .* kopieren/)).toHaveLength(3);
    for (const name of OPEN_BUTTONS) expect(screen.queryByRole('button', { name })).toBeNull();
  });

  it.each([
    ['Anrufen', 'Anruf nicht gestartet', '+49 (0)30 23125000'],
    ['E-Mail schreiben', 'E-Mail nicht geöffnet', 'post@example.org'],
    ['Website öffnen', 'Website nicht geöffnet', 'www.example.org'],
  ])('says after "%s" that no app opened, and tries again', async (button, title, value) => {
    const alert = spyOnAlert();
    const logs = (['log', 'warn', 'error'] as const).map((level) =>
      jest.spyOn(console, level).mockImplementation(() => undefined),
    );
    openUrl.mockRejectedValue(new Error(`Unable to open URL: ${value}`));
    await open(newStore());

    await press(button);
    expect(alert.last().title).toBe(title);
    expect(alert.last().message).toContain(value);
    await alert.press('Erneut versuchen');
    expect(alert.shown()).toHaveLength(2);
    await alert.press('Schließen');

    expect(openUrl).toHaveBeenCalledTimes(2);
    expect(alert.shown()).toHaveLength(2);
    expect(JSON.stringify(logs.map((log) => log.mock.calls))).not.toContain(value);
  });

  it('leads to the form with the ID alone and shows what was changed there', async () => {
    const rendered = await open(newStore());

    await press('Bearbeiten');
    expect(rendered.getPathname()).toBe('/documents/contact/edit');
    expect(rendered.getSearchParams()).toEqual({ contactId: CONTACT_ID });
    await fireEvent.changeText(screen.getByLabelText('Firma'), 'Neue Firma');
    await press('Speichern');

    expect(rendered.getPathname()).toBe(DETAIL_ROUTE);
    expect(screen.getByText('Neue Firma')).toBeOnTheScreen();
  });

  it('opens one form for a double tap on "Bearbeiten", and another one later', async () => {
    const rendered = await open(newStore());
    const edit = screen.getByRole('button', { name: 'Bearbeiten' });
    // Both taps before the next render.
    await act(() => {
      edit.props.onClick({ stopPropagation: () => undefined });
      edit.props.onClick({ stopPropagation: () => undefined });
    });
    expect(rendered.getPathname()).toBe('/documents/contact/edit');
    await fireEvent.changeText(screen.getByLabelText('Firma'), 'Neue Firma');
    await press('Speichern');

    // No second form with the old values below the first one.
    expect(rendered.getPathname()).toBe(DETAIL_ROUTE);
    expect(screen.getByText('Neue Firma')).toBeOnTheScreen();

    await press('Bearbeiten');
    expect(rendered.getPathname()).toBe('/documents/contact/edit');
  });

  it('leads back to the list when the contact is gone', async () => {
    const rendered = await open(newStore({}, { contacts: [] }));

    expect(screen.getByRole('header', { name: 'Kontakt nicht gefunden' })).toBeOnTheScreen();
    await press('Zurück zur Liste');

    expect(rendered.getPathname()).toBe('/documents');
  });
});

describe('the contact in the list', () => {
  it('shows the finger on its row', async () => {
    await open(newStore());
    await act(() => router.back());
    await fireEvent.press(screen.getByRole('tab', { name: 'Kontakte' }));
    const row = () => screen.getByRole('button', { name: /^Muster GmbH/ });
    const colour = () => StyleSheet.flatten(row().props.style).backgroundColor;
    const atRest = colour();

    await fireEvent(row(), 'responderGrant', {
      nativeEvent: {
        touches: [],
        changedTouches: [],
        pageX: 0,
        pageY: 0,
        locationX: 0,
        locationY: 0,
        timestamp: 0,
      },
      persist: () => undefined,
      currentTarget: { measure: () => undefined },
    });

    expect(colour()).not.toBe(atRest);
  });
});

describe('what is linked to the contact', () => {
  it('says so when there is nothing, without a total', async () => {
    await open(newStore({}, { documents: [syntheticDocument('fremd', HOUSE_ID)] }));

    expect(screen.getByText('Mit diesem Kontakt ist kein Dokument verknüpft.')).toBeOnTheScreen();
    expect(screen.getByText('Mit diesem Kontakt ist kein Gerät verknüpft.')).toBeOnTheScreen();
    expect(screen.queryByText(/Summe|ohne Betrag/)).toBeNull();
  });

  it('lists documents and devices with their rooms, also of another home', async () => {
    const cottageId = '01900000-0000-7000-8000-0000000000a2';
    const linked = { contactId: CONTACT_ID };
    await open(
      newStore(
        {},
        {
          floors: [
            syntheticFloor('f1', HOUSE_ID, 'Erdgeschoss', 0),
            syntheticFloor('f2', cottageId, 'Erdgeschoss', 0),
          ],
          rooms: [syntheticRoom('r1', 'Keller', 'f1'), syntheticRoom('r2', 'Bad', 'f2')],
          documents: [linkedDocument('Wartung', { kind: 'contract', date: '2026-11-22' })],
          devices: [
            { ...syntheticDevice('v1', HOUSE_ID, 'Therme', 'r1'), ...linked },
            { ...syntheticDevice('v2', cottageId, 'Boiler', 'r2'), ...linked },
            { ...syntheticDevice('v3', HOUSE_ID, 'Pumpe', null), ...linked },
          ],
        },
      ),
    );

    expect(screen.getByLabelText('Wartung, Vertrag, 22.11.2026')).toBeOnTheScreen();
    expect(
      screen
        .getAllByLabelText(/^(Boiler|Pumpe|Therme), /)
        .map(({ props }) => props.accessibilityLabel),
    ).toEqual(['Boiler, Bad', 'Pumpe, Keinem Raum zugeordnet', 'Therme, Keller']);
  });

  it('adds up the invoices alone and counts those without an amount', async () => {
    await open(
      newStore(
        {},
        {
          documents: [
            linkedDocument('d1', { kind: 'invoice', amountCents: 123_456 }),
            linkedDocument('d2', { kind: 'invoice', amountCents: -3_456 }),
            linkedDocument('d3', { kind: 'invoice' }),
            linkedDocument('d4', { kind: 'quote', amountCents: 999_900 }),
            linkedDocument('d5', { kind: 'contract', amountCents: 999_900 }),
          ],
        },
      ),
    );

    expect(screen.getByText(`Summe der Rechnungen: 1.200,00${NBSP}€`)).toBeOnTheScreen();
    expect(screen.getByText('1 Rechnung ohne Betrag')).toBeOnTheScreen();
  });

  it('names only the number of invoices when none has an amount', async () => {
    const documents = ['d1', 'd2'].map((id) => linkedDocument(id, { kind: 'invoice' }));
    await open(newStore({}, { documents }));

    expect(screen.getByText('2 Rechnungen ohne Betrag')).toBeOnTheScreen();
    expect(screen.queryByText(/Summe/)).toBeNull();
  });

  it('shows no total for quotes and contracts', async () => {
    const documents = [linkedDocument('d1', { kind: 'quote', amountCents: 5_000 })];
    await open(newStore({}, { documents }));

    expect(screen.queryByText(/Summe|ohne Betrag/)).toBeNull();
  });

  it('keeps the contact in reach when its documents cannot be read, and reads again', async () => {
    const store = newStore({}, { documents: [linkedDocument('Wartung', {})] });
    const { document } = store.access.repositories;
    jest.spyOn(document, 'listByContact').mockImplementationOnce(() => {
      throw new DatabaseError({ code: 'read-failed', entity: 'document' });
    });
    await open(store);

    expect(screen.getByRole('button', { name: 'Anrufen' })).toBeOnTheScreen();
    expect(screen.getByText('Mit diesem Kontakt ist kein Gerät verknüpft.')).toBeOnTheScreen();
    expect(screen.queryByLabelText(/^Wartung/)).toBeNull();
    await press('Erneut versuchen');

    expect(screen.getByLabelText('Wartung, Sonstiges, Ohne Datum')).toBeOnTheScreen();
  });

  it('offers no retry for a stored value this version does not know', async () => {
    const store = newStore();
    jest.spyOn(store.access.repositories.document, 'listByContact').mockImplementation(() => {
      throw new DatabaseError({
        code: 'unknown-enum-value',
        table: 'document',
        id: 'd1',
        column: 'kind',
      });
    });
    await open(store);

    expect(screen.queryByRole('button', { name: 'Erneut versuchen' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Anrufen' })).toBeOnTheScreen();
  });
});
