// The restore over all screens (#367): the real root layout, router and slots, with a restore that the
// test runs by hand. The restore of the device behind it is tested in expo-restore.test.ts, a failed
// start repair next to it in repair-start.test.tsx. Synthetic data.
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { router } from 'expo-router';
import { act, fireEvent, renderRouter, screen } from 'expo-router/testing-library';
import { useState } from 'react';
import { AccessibilityInfo, Alert, Keyboard, Platform, Text, TextInput } from 'react-native';

import * as nativeIntent from '../../app/+native-intent';
import RootLayout from '../../app/_layout';
import { ActionButton } from '../../features/ui/action-button';
import { showLiveRepairResult } from '../../services/app-start/live-app-start';
import type { LiveRestoreResult } from '../../services/backup/expo-restore';
import {
  raiseInterruptedRestoreNotice,
  type InterruptedRestoreNotice,
} from '../../services/backup/restore-notice';
import {
  runShownRestore,
  shownRestore,
  type RestoreProgress,
} from '../../services/backup/shown-restore';
import { useDataAccess } from '../../services/data-access/data-access-context';
import { renewDataAccess } from '../../services/data-access/data-access-slot';
import type { DatabaseStatus, StartedDatabase } from '../../services/database/start-database';

/** The listeners of Android's back button; the newest is asked first. */
const mockBackListeners: (() => boolean | null | undefined)[] = [];

// The tests run as iOS, where React Native's own `BackHandler` does nothing.
jest.mock('react-native/Libraries/Utilities/BackHandler', () => ({
  __esModule: true,
  default: {
    exitApp: () => undefined,
    addEventListener: (_event: string, listener: () => boolean | null | undefined) => {
      mockBackListeners.push(listener);
      return { remove: () => mockBackListeners.splice(mockBackListeners.indexOf(listener), 1) };
    },
  },
}));
jest.mock('../../services/app-start/live-app-start', () => ({
  startLiveApp: jest.fn(),
  liveRepairProblem: jest.fn(() => null),
  showLiveRepairResult: jest.fn(),
}));
jest.mock('../../services/data-access/live-data-access', () => ({
  liveDataAccess: jest.fn(() => ({ kind: 'unavailable', reason: 'unexpected' })),
}));
jest.mock('../../services/backup/expo-start-cleanup', () => ({
  markFirstScreenShown: jest.fn(),
  // The real slot; only the file that records it is left out.
  onInterruptedRestoreNotice: (show: (notice: InterruptedRestoreNotice) => void) =>
    jest
      .requireActual<typeof import('../../services/backup/restore-notice')>(
        '../../services/backup/restore-notice',
      )
      .showInterruptedRestoreNotice({ show, recordShown: () => undefined }),
}));
jest.mock('../../modules/stored-file-stat/self-test-menu', () => ({
  registerStoredFileStatSelfTest: jest.fn(),
}));

const RUNNING = 'Backup wird wiederhergestellt';
const ENDED = 'Wiederherstellung abgebrochen';
const HIDDEN = { includeHiddenElements: true } as const;
const RESULT: LiveRestoreResult = { outcome: { status: 'cancelled' }, database: undefined };
/** The message reads only `status` of a start. */
const READY = { status: { kind: 'ready' } } as unknown as StartedDatabase;
const RESTORED: LiveRestoreResult = {
  outcome: {
    status: 'restored',
    missingFiles: 0,
    started: READY,
    protection: { missingFiles: 0, protectedFolders: [], warnings: [] },
  },
  database: READY,
};
const RESTORED_TITLE = 'Backup wiederhergestellt';
const RESTORED_TEXT = 'Heimro zeigt jetzt die Daten aus dem Backup.';

/** A screen with input, which shows which data it is over. */
function Home() {
  const access = useDataAccess();
  const [text, setText] = useState('');
  return (
    <>
      <Text>{`Daten: ${access.kind === 'unavailable' ? access.reason : access.kind}`}</Text>
      <TextInput accessibilityLabel="Name" value={text} onChangeText={setText} />
      <ActionButton label="Papierkorb" onPress={() => router.push('/trash')} />
    </>
  );
}

const ROUTES = {
  _layout: RootLayout,
  index: Home,
  trash: () => <Text>Papierkorb leer</Text>,
  '+native-intent': nativeIntent,
};

let progress: RestoreProgress;
let end: (result: LiveRestoreResult) => void;
let onLink: (event: { url: string }) => void = () => {
  throw new Error('test: the router listens to no links');
};
// Expo Router's test library mocks the module. Set before the first render, since the router keeps it.
jest.requireMock<{ addEventListener: unknown }>('expo-linking').addEventListener = (
  _type: 'url',
  listener: typeof onLink,
) => {
  onLink = listener;
  return { remove: () => undefined };
};

/** The system hands the running app a link. */
const openLink = (url: string) => act(async () => onLink({ url }));

/** Starts a restore that goes on only as the test says. */
const startRestore = () =>
  act(() => {
    void runShownRestore(
      (told) => {
        progress = told;
        return new Promise((resolve) => (end = resolve));
      },
      { onError: () => undefined, withoutData: false, actions: {} },
    );
  });

const endRestore = (result = RESULT) => act(async () => end(result));

/** As a restore does once the slot holds another start. */
const renew = () =>
  act(() => {
    const status: DatabaseStatus = {
      kind: 'failed',
      reason: 'rollback-failed',
      restartRequired: false,
      storageFull: false,
      bytesNeeded: null,
    };
    renewDataAccess(status, () => ({ kind: 'unavailable', reason: 'rollback-failed' }));
  });

const pressBack = () =>
  act(() => void [...mockBackListeners].reverse().some((listener) => listener() === true));

beforeEach(() => {
  jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
  globalThis.__nordbriseHeimroShownRestore = undefined;
  globalThis.__nordbriseHeimroDataAccess = undefined;
  globalThis.__nordbriseHeimroAppStart = undefined;
  globalThis.__nordbriseHeimroRestoreNotice = undefined;
});

describe('the cover', () => {
  it('lies over the screens from the start until the result is confirmed, and keeps their input', async () => {
    await renderRouter(ROUTES);
    await fireEvent.changeText(screen.getByLabelText('Name'), 'Haus Muster');
    const dismiss = jest.spyOn(Keyboard, 'dismiss');

    await startRestore();

    expect(screen.getByRole('header', { name: RUNNING })).toBeOnTheScreen();
    expect(screen.getByText(/Heimro bitte offen lassen/)).toBeOnTheScreen();
    expect(dismiss).toHaveBeenCalledTimes(1);
    expect(screen.getAllByRole('button')).toEqual([
      screen.getByRole('button', { name: 'Abbrechen' }),
    ]);
    expect(screen.queryByLabelText('Name')).toBeNull();

    await endRestore();
    expect(screen.getByRole('header', { name: ENDED })).toBeOnTheScreen();
    expect(screen.queryByText(RUNNING)).toBeNull();
    expect(screen.queryByLabelText('Name')).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: 'Weiter' }));
    expect(screen.queryByText(ENDED)).toBeNull();
    // Nothing was replaced, so nothing was typed in vain.
    expect(screen.getByLabelText('Name').props.value).toBe('Haus Muster');
  });

  // Otherwise Fabric may flatten the view, and move the native screens when the cover comes or goes.
  it('keeps the view around the screens as a native one', async () => {
    await renderRouter(ROUTES);
    const around = () => {
      let view = screen.getByLabelText('Name', HIDDEN).parent;
      while (view && view.props.importantForAccessibility === undefined) view = view.parent;
      return view?.props;
    };

    expect(around()).toMatchObject({ collapsable: false, pointerEvents: 'auto' });
    await startRestore();
    expect(around()).toMatchObject({ collapsable: false, pointerEvents: 'none' });
  });

  it('lets no touch, back button or link through, and gives them back afterwards', async () => {
    const app = await renderRouter(ROUTES);
    await openLink('heimro://trash');
    expect(app.getPathname()).toBe('/trash');
    await startRestore();
    await act(() => jest.advanceTimersByTimeAsync(1));

    await pressBack();
    expect(app.getPathname()).toBe('/trash');
    await openLink('heimro://');
    expect(app.getPathname()).toBe('/trash');
    await endRestore();
    await pressBack();
    expect(screen.getByText(ENDED)).toBeOnTheScreen();
    expect(app.getPathname()).toBe('/trash');

    await fireEvent.press(screen.getByRole('button', { name: 'Weiter' }));
    await openLink('heimro://');
    expect(app.getPathname()).toBe('/');
    await startRestore();
    await fireEvent.press(screen.getByText('Papierkorb', HIDDEN));
    expect(app.getPathname()).toBe('/');
  });

  // Android can build the whole app anew in the same process, with the router's listener last.
  it('keeps the back button if the whole app is built anew during a restore', async () => {
    const app = await renderRouter(ROUTES);
    await startRestore();
    await app.unmount();
    expect(mockBackListeners).toEqual([]);

    const again = await renderRouter(ROUTES, { initialUrl: '/' });
    await act(() => jest.advanceTimersByTimeAsync(1));
    await act(() => router.push('/trash'));
    await pressBack();

    expect(again.getPathname()).toBe('/trash');
    expect(screen.getByText(RUNNING)).toBeOnTheScreen();
  });

  // Android then reads the link the app was started with once more. Expo Router draws its page for an
  // unknown route in place of the root layout, and so in place of the cover (#491).
  it.each([
    ['a known route', '/trash'],
    ['an unknown route', '/gibtsnicht'],
  ])(
    'stays if the whole app is built anew with a start link to %s, and leaves it at Home',
    async (_label, link) => {
      const app = await renderRouter(ROUTES, { initialUrl: link });
      expect(app.getPathname()).toBe(link);
      await startRestore();
      await app.unmount();

      const again = await renderRouter(ROUTES, { initialUrl: link });
      expect(screen.getByText(RUNNING)).toBeOnTheScreen();
      expect(again.getPathname()).toBe('/');

      // The result counts as well, until it was confirmed.
      await endRestore();
      await again.unmount();
      const last = await renderRouter(ROUTES, { initialUrl: link });
      await fireEvent.press(screen.getByRole('button', { name: 'Weiter' }));
      expect(last.getPathname()).toBe('/');
      expect(screen.getByLabelText('Name')).toBeOnTheScreen();
      await openLink('heimro://trash');
      expect(last.getPathname()).toBe('/trash');
    },
  );

  it('says what the restore does, and once a cancel does nothing any more', async () => {
    await renderRouter(ROUTES);
    await startRestore();
    const announce = jest.mocked(AccessibilityInfo.announceForAccessibility);

    expect(screen.getByText(/wird vorbereitet/)).toBeOnTheScreen();
    await act(() => progress.onWaitingForSave());
    expect(screen.getByText(/speichert noch ein Foto/)).toBeOnTheScreen();
    await act(() => progress.onProgress(2, 5));
    expect(screen.getByText('Das Backup wird kopiert: 40 %')).toBeOnTheScreen();
    await act(() => progress.onProgress(5, 5));
    expect(screen.getByText(/wird geprüft/)).toBeOnTheScreen();
    expect(screen.queryByText('Abbrechen geht jetzt nicht mehr.')).toBeNull();

    announce.mockClear();
    await act(() => progress.onCommitting());

    expect(screen.getByText(/werden ausgetauscht/)).toBeOnTheScreen();
    expect(screen.getByText('Abbrechen geht jetzt nicht mehr.')).toBeOnTheScreen();
    expect(announce.mock.calls).toEqual([['Abbrechen geht jetzt nicht mehr.']]);
  });

  it('is read out once per state, and never its percentage', async () => {
    await renderRouter(ROUTES);
    const announce = jest.mocked(AccessibilityInfo.announceForAccessibility);
    announce.mockClear();

    await startRestore();
    await act(() => progress.onProgress(1, 5));
    await act(() => progress.onProgress(2, 5));

    expect(announce.mock.calls).toEqual([[expect.stringMatching(/offen lassen/)]]);
    // Android reads the live region, which the percentage is not in.
    const region = screen.getByRole('header', { name: RUNNING }).parent;
    expect(region?.props.accessibilityLiveRegion).toBe('assertive');
    expect(region).not.toHaveTextContent(/%/);

    await endRestore();
    expect(announce).toHaveBeenLastCalledWith(expect.stringContaining(ENDED));
  });

  it('asks to close the app if the restore hangs, instead of keeping it open', async () => {
    await renderRouter(ROUTES);
    await startRestore();

    await act(() => progress.onStuck());

    expect(screen.getByText(/Heimro ganz schließen/)).toBeOnTheScreen();
    expect(screen.queryByText(/offen lassen/)).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByLabelText('Name')).toBeNull();
  });

  it('is part of the app window on Android, which has no overlay window', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    await renderRouter(ROUTES);

    await startRestore();

    expect(screen.getByRole('header', { name: RUNNING })).toBeOnTheScreen();
    expect(screen.queryByLabelText('Name')).toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('screens that are built anew during a restore', () => {
  it('stay covered, and the result appears once after them', async () => {
    await renderRouter(ROUTES);
    await fireEvent.changeText(screen.getByLabelText('Name'), 'Haus Muster');
    await startRestore();
    await act(() => progress.onCommitting());

    await renew();
    expect(screen.getByText('Daten: rollback-failed', HIDDEN)).toBeOnTheScreen();
    expect(screen.queryByText('Daten: rollback-failed')).toBeNull();
    expect(screen.getByText(RUNNING)).toBeOnTheScreen();
    await endRestore(RESTORED);

    expect(screen.getAllByText(RESTORED_TITLE)).toHaveLength(1);
    expect(screen.getByText(RESTORED_TEXT)).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Weiter' }));
    expect(screen.queryByText(RESTORED_TITLE)).toBeNull();
    expect(screen.getByText('Daten: rollback-failed')).toBeOnTheScreen();
    expect(screen.getByLabelText('Name').props.value).toBe('');
  });

  it('keep the progress and the result over a Fast Refresh, and show it only once', async () => {
    /** The root layout of modules that ran again. */
    const reloaded = (): typeof RootLayout => {
      let Layout = RootLayout;
      jest.isolateModules(() => {
        Layout =
          jest.requireActual<typeof import('../../app/_layout')>('../../app/_layout').default;
      });
      return Layout;
    };
    const app = await renderRouter(ROUTES);
    await startRestore();
    await act(() => void reloaded());
    expect(screen.getByText(RUNNING)).toBeOnTheScreen();
    await renew();
    await endRestore(RESTORED);
    await act(() => void reloaded());
    expect(screen.getAllByText(RESTORED_TITLE)).toHaveLength(1);
    expect(screen.getByText(RESTORED_TEXT)).toBeOnTheScreen();

    // Even if everything is mounted again.
    await app.unmount();
    await renderRouter(ROUTES);
    await fireEvent.press(screen.getByRole('button', { name: 'Weiter' }));
    await renew();
    await act(() => void reloaded());

    expect(screen.queryByText(RESTORED_TITLE)).toBeNull();
    expect(shownRestore()).toBeNull();
  });
});

describe('next to the notice about an interrupted restore', () => {
  it('lets the notice wait until the restore was confirmed, and shows it once', async () => {
    await renderRouter(ROUTES);
    await startRestore();
    await act(() => raiseInterruptedRestoreNotice('unchanged'));
    await endRestore();
    expect(Alert.alert).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByRole('button', { name: 'Weiter' }));

    expect(jest.mocked(Alert.alert).mock.calls).toEqual([
      [
        'Wiederherstellung wurde unterbrochen',
        expect.stringContaining('unverändert'),
        expect.anything(),
      ],
    ]);
  });

  it('says nothing of the data now shown if the entries were set aside earlier', async () => {
    await renderRouter(ROUTES);

    await act(() => raiseInterruptedRestoreNotice('earlier-entries-aside'));

    const [title, message] = jest.mocked(Alert.alert).mock.calls[0] ?? [];
    expect(title).toBe('Frühere Wiederherstellung wurde unterbrochen');
    expect(message).toContain('die älteren Daten nicht löschen');
    expect(message).not.toMatch(/Heimro zeigt jetzt|unverändert/);
  });
});

describe('next to the start repair', () => {
  it('lets the result of a repair wait until the restore was confirmed', async () => {
    const showResult = jest.mocked(showLiveRepairResult);
    await renderRouter(ROUTES);
    showResult.mockClear();

    await startRestore();
    await renew();
    await endRestore();
    expect(showResult).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByRole('button', { name: 'Weiter' }));
    expect(showResult).toHaveBeenCalledTimes(1);
  });

  const UNDONE = 'Wiederherstellung rückgängig gemacht';
  const EARLIER = 'Frühere Wiederherstellung wurde unterbrochen';
  const titles = () => jest.mocked(Alert.alert).mock.calls.map(([title]) => title);

  /** The result and the notice both wait below a restore, which is then confirmed. */
  async function confirmWithBothPending() {
    const app = await renderRouter(ROUTES);
    await startRestore();
    jest.mocked(showLiveRepairResult).mockImplementationOnce((show) => show('undone'));
    await act(() => raiseInterruptedRestoreNotice('earlier-entries-aside'));
    await endRestore();
    await fireEvent.press(screen.getByRole('button', { name: 'Weiter' }));
    return app;
  }

  /** The system closes the result's dialog: with its button, or without one. */
  const closeResult = (how: 'button' | 'dismissed') =>
    act(() => {
      const [, , buttons, options] = jest.mocked(Alert.alert).mock.calls[0] ?? [];
      if (how === 'button') buttons?.[0]?.onPress?.();
      else options?.onDismiss?.();
    });

  // On Android the second alert would close the first before anyone read it.
  it.each(['button', 'dismissed'] as const)(
    'shows the notice only once the result of the repair is closed: %s',
    async (how) => {
      await confirmWithBothPending();
      expect(titles()).toEqual([UNDONE]);

      await closeResult(how);
      await closeResult(how);

      expect(titles()).toEqual([UNDONE, EARLIER]);
    },
  );

  it('keeps that order over a renewal of the screens and a Fast Refresh', async () => {
    await confirmWithBothPending();

    await renew();
    await act(() => jest.isolateModules(() => void jest.requireActual('../../app/_layout')));
    expect(titles()).toEqual([UNDONE]);
    await closeResult('button');

    expect(titles()).toEqual([UNDONE, EARLIER]);
  });

  // Android then closes the dialog with its activity, and may call nothing back.
  it('no longer waits for the result if the whole app is built anew', async () => {
    const app = await confirmWithBothPending();

    await app.unmount();
    expect(titles()).toEqual([UNDONE]);
    await renderRouter(ROUTES);

    expect(titles()).toEqual([UNDONE, EARLIER]);
  });
});
