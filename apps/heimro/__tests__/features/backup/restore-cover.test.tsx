// The view of a restore (#512): the cancel, and the message and buttons of every outcome. How it lies over
// the real screens is in __tests__/app/restore-cover.test.tsx. Synthetic data.
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import { AccessibilityInfo, Alert, Text } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import {
  RESTORE_COVER_SCROLL_TEST_ID,
  RestoreCovered,
  type RestoreCoverService,
} from '../../../features/backup/restore-cover';
import { i18n } from '../../../i18n';
import type { LiveRestoreResult } from '../../../services/backup/expo-restore';
import { MARKER_NOT_WRITTEN } from '../../../services/backup/restore-commit';
import { offersRetry } from '../../../services/backup/restore-result-message';
import type { RestoreNotBegun } from '../../../services/backup/restore-start-message';
import type { RestoreFailure, RestoreProtection } from '../../../services/backup/restore-to-marker';
import type { RestoreStopCause } from '../../../services/backup/run-restore';
import {
  runShownRestore,
  type RestoreCallerActions,
  type RestoreProgress,
} from '../../../services/backup/shown-restore';
import type { StartedDatabase } from '../../../services/database/start-database';
import { failedStart } from '../../../test-support/failed-start';

type Outcome = LiveRestoreResult['outcome'];

const FOLDER = '/documents/backups/manual/1700000000000';
/** Holds a path, and a warning with a time, so a message that leaks one is found. */
const PROTECTION: RestoreProtection = {
  missingFiles: null,
  protectedFolders: [FOLDER],
  warnings: [{ step: 'protect-backups', code: 'error', takenAt: 1_700_000_000_000 }],
};
/** The messages read only `status` of a start. */
const READY = { status: { kind: 'ready' } } as unknown as StartedDatabase;
const CLOSED = failedStart('unexpected');

const NOT_RESTORED = 'Nicht wiederhergestellt';
const NOT_STARTED = 'Wiederherstellung nicht gestartet';

const contactSupport = jest.fn<RestoreCoverService['contactSupport']>();
const openStorageSettings = jest.fn<() => Promise<boolean>>();
const calls: string[] = [];
const ACTIONS: Required<RestoreCallerActions> = {
  continue: () => void calls.push('continue'),
  retry: () => void calls.push('retry'),
  'pick-again': () => void calls.push('pick-again'),
  'pick-other-copy': () => void calls.push('pick-other-copy'),
  'pick-other-file': () => void calls.push('pick-other-file'),
  'update-app': () => void calls.push('update-app'),
  'delete-previous-backup': () => void calls.push('delete-previous-backup'),
  'empty-trash': () => void calls.push('empty-trash'),
  'share-backups': () => void calls.push('share-backups'),
  'share-support-data': () => void calls.push('share-support-data'),
  'pick-from-list': () => void calls.push('pick-from-list'),
};
/** Those of a picked file; only a backup of the lists has the other one. */
const { 'pick-from-list': pickFromList, ...FILE_ACTIONS } = ACTIONS;

let progress: RestoreProgress;
let end: (result: LiveRestoreResult) => void;
let fail: () => void;

interface StartOptions {
  readonly actions?: RestoreCallerActions;
  readonly withoutData?: boolean;
}

const startRestore = ({ actions = FILE_ACTIONS, withoutData = false }: StartOptions = {}) =>
  act(() => {
    void runShownRestore(
      (told) => {
        progress = told;
        return new Promise((resolve, reject) => {
          end = resolve;
          fail = () => reject(new Error(`EIO at ${FOLDER}`));
        });
      },
      { onError: () => undefined, withoutData, actions },
    );
  });

const renderCover = (openSettings: RestoreCoverService['openStorageSettings'] = null) =>
  render(
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 320, height: 640 },
        insets: { top: 50, bottom: 30, left: 0, right: 0 },
      }}
    >
      <RestoreCovered service={{ contactSupport, openStorageSettings: openSettings }}>
        <Text>Home</Text>
      </RestoreCovered>
    </SafeAreaProvider>,
  );

/** Ends the restore with `outcome`; null for an error instead of one. */
const endWith = (outcome: Outcome | null, database: StartedDatabase | undefined = undefined) =>
  act(async () => (outcome === null ? fail() : end({ outcome, database })));

async function showEnd(outcome: Outcome | null, options?: StartOptions): Promise<void> {
  await startRestore(options);
  await endWith(outcome);
}

const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));
const scroll = () => within(screen.getByTestId(RESTORE_COVER_SCROLL_TEST_ID));

/** The title and lines the cover shows. */
function shownTexts(): string[] {
  const region = screen.getByRole('header').parent;
  if (region === null) throw new Error('test: the title has no region');
  // Android reads it out by itself.
  expect(region.props.accessibilityLiveRegion).toBe('assertive');
  return within(region)
    .getAllByText(/./)
    .map((text) => String(text.props.children));
}

const buttonNames = (): string[] =>
  scroll()
    .queryAllByRole('button')
    .map((button) =>
      within(button)
        .getAllByText(/./)
        .map((text) => String(text.props.children))
        .join(' '),
    );

beforeEach(() => {
  calls.length = 0;
  contactSupport.mockClear();
  openStorageSettings.mockReset();
  jest.mocked(AccessibilityInfo.announceForAccessibility).mockClear();
});

afterEach(() => {
  jest.restoreAllMocks();
  globalThis.__nordbriseHeimroShownRestore = undefined;
});

describe('the cancel', () => {
  it('is there from the first moment and until the marker, in the scrolling part', async () => {
    await renderCover();
    await startRestore();

    expect(buttonNames()).toEqual(['Abbrechen']);
    await act(() => progress.onWaitingForSave());
    expect(buttonNames()).toEqual(['Abbrechen']);
    await act(() => progress.onProgress(1, 2));
    expect(buttonNames()).toEqual(['Abbrechen']);
    await act(() => progress.onCommitting());

    expect(buttonNames()).toEqual([]);
    expect(screen.getByText('Abbrechen geht jetzt nicht mehr.')).toBeOnTheScreen();
  });

  it('cancels while the restore waits, says so once, and takes no second tap', async () => {
    await renderCover();
    await startRestore();
    await act(() => progress.onWaitingForSave());
    const announce = jest.mocked(AccessibilityInfo.announceForAccessibility);
    announce.mockClear();
    const onAbort = jest.fn();
    progress.signal.addEventListener('abort', onAbort);

    await press('Abbrechen');
    await press('Abbrechen');

    expect(onAbort).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/wird abgebrochen/)).toBeOnTheScreen();
    expect(screen.queryByText(/speichert noch ein Foto/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Abbrechen' })).toBeDisabled();
    expect(announce.mock.calls).toEqual([['Die Wiederherstellung wird abgebrochen …']]);

    await endWith({ status: 'cancelled' });
    expect(shownTexts()[0]).toBe('Wiederherstellung abgebrochen');
    await press('Weiter');
    expect(screen.getByText('Home')).toBeOnTheScreen();
  });
});

/** One outcome of each kind with its title and a part of its text; a missing status fails the type check. */
const BY_STATUS: Readonly<
  Record<
    Exclude<Outcome['status'], 'refused' | 'failed'>,
    readonly (readonly [Outcome, string, RegExp])[]
  >
> = {
  restored: [
    [
      { status: 'restored', missingFiles: 1, started: READY, protection: PROTECTION },
      'Backup wiederhergestellt',
      /zeigt jetzt die Daten aus dem Backup.*1 Foto oder Dokument fehlt.*14[.] November 2023/s,
    ],
    [
      { status: 'restored', missingFiles: 0, started: CLOSED, protection: PROTECTION },
      'Backup wiederhergestellt, aber nicht geöffnet',
      /konnte sie nicht öffnen/,
    ],
  ],
  undone: [
    [
      { status: 'undone', check: 'open', started: READY, protection: PROTECTION },
      'Wiederherstellung rückgängig gemacht',
      /Stand von vor der Wiederherstellung/,
    ],
  ],
  cancelled: [
    [{ status: 'cancelled' }, 'Wiederherstellung abgebrochen', /Die Daten sind unverändert/],
  ],
  'folder-fallback-declined': [
    [
      {
        status: 'folder-fallback-declined',
        offer: { status: 'folder-fallback-offered', reason: 'no-handle' },
      },
      NOT_RESTORED,
      /Ohne Zustimmung/,
    ],
  ],
  // Its causes are below.
  'restart-required': [],
};

const CAUSES: Readonly<Record<RestoreStopCause, true>> = {
  'check-connection': true,
  'safety-backup-connection': true,
  'earlier-restore': true,
  'marker-may-exist': true,
  unexpected: true,
  'live-connection': true,
  'R11-previous': true,
  'R11-staging': true,
  'R12-number': true,
  P1: true,
  P2: true,
  P3: true,
  'rollback-marker': true,
  'rollback-close': true,
  'rollback-failed': true,
  'rollback-previous': true,
  'rollback-cleanup': true,
  'undo-previous': true,
  'undo-marker': true,
  'undo-pending-zip': true,
  'undo-delete-staging': true,
  'start-refused': true,
};

const REFUSALS: Readonly<Record<RestoreNotBegun['reason'], RegExp>> = {
  'photo-save-open': /noch nicht fertig gespeichert/,
  'restore-running': /so lange offen lassen/,
  'restore-recovery-failed': /Unter „Home“ steht/,
  'data-not-missing': /ganz schließen/,
  'restart-required': /ganz schließen/,
  'data-folder-unexpected': /ganz schließen/,
  'restore-recovery-needed': /ganz schließen/,
  'restore-marker': /ganz schließen/,
  'earlier-runtime': /ganz schließen/,
  'second-connection': /ganz schließen/,
  'check-stuck': /ganz schließen/,
  'database-not-started': /Erneut versuchen/,
  'data-folder-unknown': /Erneut versuchen/,
  'process-state-unknown': /Erneut versuchen/,
  'cleanup-failed': /Erneut versuchen/,
};
const refusal = (reason: RestoreNotBegun['reason']): Outcome =>
  reason === 'cleanup-failed'
    ? {
        status: 'refused',
        reason,
        code: 'leftoverCleanupFailed',
        failedSteps: ['backup-work'],
      }
    : { status: 'refused', reason };

const FAILURES: Readonly<Record<RestoreFailure['failure']['code'], RestoreFailure>> = {
  'backup-not-recognized': { step: 'R1-R7', failure: { code: 'backup-not-recognized' } },
  'backup-corrupted': { step: 'R1-R7', failure: { code: 'backup-corrupted', reason: 'hash' } },
  'backup-newer': {
    step: 'R1-R7',
    failure: { code: 'backup-newer', formatVersion: 2, schemaVersion: null, appVersion: '1.4.0' },
  },
  'backup-migration-failed': {
    step: 'R1-R7',
    failure: { code: 'backup-migration-failed', schemaVersion: 3, failedVersion: null },
  },
  'insufficient-storage': {
    step: 'R1-R7',
    failure: { code: 'insufficient-storage', bytesNeeded: 1_234_000_001, bytesAvailable: 1 },
  },
  'restore-check-failed': {
    step: 'R1-R7',
    failure: { code: 'restore-check-failed', step: 'R4', reason: 'error', resultCode: null },
  },
  'restore-staging-failed': {
    step: 'R1-R7',
    failure: { code: 'restore-staging-failed', step: 'R2', source: 'picked-file' },
  },
  'backup-too-large': {
    step: 'R8',
    failure: { code: 'backup-too-large', cap: 'entries', actual: 100_002, limit: 100_000 },
    unreadable: null,
    restartFirst: false,
  },
  'snapshot-damaged': {
    step: 'R8',
    failure: {
      code: 'snapshot-damaged',
      check: 'integrity',
      table: 'photo',
      column: 'room_id',
      count: 1,
    },
    unreadable: null,
    restartFirst: false,
  },
  'snapshot-failed': {
    step: 'R8',
    failure: { code: 'snapshot-failed', step: 'B3', reason: 'timeout' },
    unreadable: null,
    restartFirst: false,
  },
  'archive-failed': {
    step: 'R8',
    failure: { code: 'archive-failed', step: 'B7', reason: 'error' },
    unreadable: null,
    restartFirst: false,
  },
  restoreMarkerWriteFailed: { step: 'R9', failure: MARKER_NOT_WRITTEN, protection: PROTECTION },
};
const failed = (code: RestoreFailure['failure']['code']): Outcome => ({
  status: 'failed',
  ...FAILURES[code],
});

const EVERY_END: readonly (readonly [string, Outcome | null, string, RegExp])[] = [
  ...Object.entries(BY_STATUS).flatMap(([status, ends]) =>
    ends.map(([outcome, title, text]) => [status, outcome, title, text] as const),
  ),
  ...(Object.keys(CAUSES) as RestoreStopCause[]).flatMap((cause) =>
    [true, false].map((restored) => {
      const title = restored
        ? 'Backup wiederhergestellt: bitte Heimro neu starten'
        : 'Bitte Heimro neu starten';
      const outcome: Outcome = {
        status: 'restart-required',
        cause,
        restored,
        repairCanGoOn: false,
        protection: PROTECTION,
      };
      return [`${cause}, final: ${restored}`, outcome, title, /ganz schließen/] as const;
    }),
  ),
  ...(Object.keys(REFUSALS) as RestoreNotBegun['reason'][]).map(
    (reason) => [reason, refusal(reason), NOT_STARTED, REFUSALS[reason]] as const,
  ),
  ...(Object.keys(FAILURES) as RestoreFailure['failure']['code'][]).map(
    (code) => [code, failed(code), NOT_RESTORED, /hat dieser Versuch nichts geändert/] as const,
  ),
  ['an error', null, NOT_RESTORED, /ein unerwarteter Fehler/],
];

describe('the result', () => {
  it.each(EVERY_END)(
    'has its own message, read out in full and without internals: %s',
    async (_, outcome, title, text) => {
      await renderCover();
      await showEnd(outcome);

      const [shownTitle, ...lines] = shownTexts();
      const all = [shownTitle, ...lines].join(' ');
      expect(shownTitle).toBe(title);
      expect(lines.join(' ')).toMatch(text);
      expect(all).not.toMatch(/[/{}]|1700000000000|documents|data[.]|[.]json|EIO|room_id/);
      expect(AccessibilityInfo.announceForAccessibility).toHaveBeenLastCalledWith(
        `${title}. ${lines.join(' ')}`,
      );
      // All of it scrolls, so a large font size never cuts anything off.
      for (const line of lines) expect(scroll().getByText(line)).toBeOnTheScreen();
      expect(buttonNames().at(-1)).toBe('Weiter');

      await press('Weiter');
      expect(screen.queryByText(title)).toBeNull();
      // Only that: the caller is told, and nothing else begins.
      expect(calls.splice(0)).toEqual(['continue']);
    },
  );

  it('keeps clear of the status bar and the home indicator', async () => {
    await renderCover();
    await showEnd({ status: 'cancelled' });

    const { contentContainerStyle } = screen.getByTestId(RESTORE_COVER_SCROLL_TEST_ID).props;
    expect(contentContainerStyle).toContainEqual({ paddingTop: 74, paddingBottom: 54 });
  });
});

describe('a restore where there was no data', () => {
  it.each(EVERY_END)('says nothing of the data before: %s', async (_, outcome) => {
    await renderCover();
    await showEnd(outcome, { withoutData: true });

    expect(shownTexts().join(' ')).not.toMatch(
      /bisherige|Sicherheits-Backup|Daten sind unverändert|vor der Wiederherstellung/,
    );
    await press('Weiter');
    expect(screen.getByText('Home')).toBeOnTheScreen();
  });

  // #726: each of them may be the last copy, whatever the caller passed.
  it('advises against deleting backups and older data if storage is too low', async () => {
    await renderCover();
    await showEnd(failed('insufficient-storage'), { withoutData: true });

    const text = shownTexts().join(' ');
    expect(text).toMatch(/Die beiseitegelegten Daten und die Backups .* nicht löschen/);
    expect(text).not.toContain('Daten und Backups löschen');
    expect(buttonNames()).toEqual(['Erneut versuchen', 'Weiter']);
  });

  it('saves and exchanges no data while it runs', async () => {
    await renderCover();
    await startRestore({ withoutData: true });
    expect(screen.getByText('Die Wiederherstellung wird vorbereitet …')).toBeOnTheScreen();
    await act(() => progress.onProgress(1, 2));
    expect(screen.getByText('Das Backup wird kopiert: 50 %')).toBeOnTheScreen();
    await act(() => progress.onProgress(2, 2));
    expect(screen.getByText('Das Backup wird geprüft …')).toBeOnTheScreen();

    await act(() => progress.onCommitting());

    expect(screen.getByText('Die Daten aus dem Backup werden übernommen …')).toBeOnTheScreen();
  });
});

describe('the buttons of a result', () => {
  it('come in the order of the message, each with what the caller passed', async () => {
    await renderCover();
    const labels = [
      ['Erneut versuchen', 'retry'],
      ['Backups teilen', 'share-backups'],
      ['Daten für den Support teilen', 'share-support-data'],
    ] as const;
    for (const [label, action] of labels) {
      await showEnd(failed('snapshot-damaged'));
      expect(buttonNames()).toEqual([
        'Erneut versuchen',
        'Backups teilen',
        'Daten für den Support teilen',
        'Support kontaktieren',
        'Weiter',
      ]);
      await press(label);
      expect(calls.splice(0)).toEqual([action]);
      expect(screen.getByText('Home')).toBeOnTheScreen();
    }
  });

  it('lead to the lists only for a backup of them that could not be read (#723)', async () => {
    await renderCover();
    await showEnd(failed('restore-staging-failed'), {
      actions: { ...FILE_ACTIONS, 'pick-from-list': pickFromList },
    });
    expect(buttonNames()).toEqual(['Zur Liste der Backups', 'Erneut versuchen', 'Weiter']);

    await press('Zur Liste der Backups');

    expect(calls.splice(0)).toEqual(['pick-from-list']);
  });

  it('are missing if the caller passed nothing for them', async () => {
    await renderCover();
    await showEnd(failed('snapshot-damaged'), { actions: { 'share-backups': () => undefined } });

    expect(buttonNames()).toEqual(['Backups teilen', 'Support kontaktieren', 'Weiter']);
  });

  it('leave the result shown for the support, whose draft names only codes', async () => {
    await renderCover();
    await showEnd(failed('restore-check-failed'));
    await press('Erneut versuchen');
    await showEnd(failed('restore-check-failed'));
    await press('Support kontaktieren');

    expect(contactSupport.mock.calls).toEqual([
      [{ code: 'restore-check-failed', details: ['R4', 'error'] }],
    ]);
    expect(shownTexts()[0]).toBe(NOT_RESTORED);
    await press('Weiter');

    await showEnd(refusal('cleanup-failed'));
    await press('Support kontaktieren');
    expect(contactSupport).toHaveBeenLastCalledWith({
      code: 'leftoverCleanupFailed',
      details: ['backup-work'],
    });
    await press('Weiter');

    await showEnd(refusal('check-stuck'));
    await press('Support kontaktieren');
    expect(contactSupport).toHaveBeenLastCalledWith(undefined);
  });

  it.each([
    ['open', ['open']],
    [null, []],
  ] as const)('tell the support which check undid a restore: %s', async (check, details) => {
    await renderCover();
    await showEnd({ status: 'undone', check, started: READY, protection: PROTECTION });

    await press('Support kontaktieren');

    expect(contactSupport.mock.calls).toEqual([[{ code: 'restore-undone', details }]]);
  });

  // The copy of the picked file lives as long as this button can use it (#516).
  it.each(EVERY_END)('offer the retry that the file is kept for: %s', async (_, outcome) => {
    await renderCover();

    for (const withoutData of [false, true]) {
      const result = outcome === null ? null : { outcome, database: undefined };
      const texts = { t: i18n.t, formatNumber: String, formatMoment: String };
      const kept = offersRetry({ result, withoutData }, texts);
      for (let time = 1; time <= 2; time += 1) {
        await showEnd(outcome, { withoutData });
        expect(buttonNames().includes('Erneut versuchen')).toBe(kept);
        if (kept) await press('Erneut versuchen');
        else await press('Weiter');
      }
    }
  });

  it('open the storage settings where there are any, and leave the result shown', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    openStorageSettings.mockResolvedValue(false);
    const { unmount } = await renderCover(openStorageSettings);
    await showEnd(failed('insufficient-storage'));
    const others = ['Altes Backup zum Löschen auswählen', 'Erneut versuchen', 'Weiter'];
    expect(buttonNames()).toEqual(['Speicher verwalten', ...others]);
    await press('Speicher verwalten');

    expect(openStorageSettings).toHaveBeenCalledTimes(1);
    expect(alert).toHaveBeenCalledTimes(1);
    expect(shownTexts()[0]).toBe(NOT_RESTORED);

    await unmount();
    await renderCover(null);
    expect(buttonNames()).toEqual(others);
  });
});

describe('what the message gets to know', () => {
  it('is whether the data is open: only then it leads to the trash', async () => {
    await renderCover();
    await startRestore();
    await endWith(failed('backup-too-large'), READY);
    expect(buttonNames()).toContain('Papierkorb leeren');
    await press('Weiter');

    await startRestore();
    await endWith(failed('backup-too-large'), CLOSED);
    expect(buttonNames()).not.toContain('Papierkorb leeren');
  });

  it('is how often it failed in a row, also over screens that are built anew', async () => {
    const FIRST = ['Datei erneut wählen', 'Erneut versuchen', 'Weiter'];
    const { unmount } = await renderCover();
    await showEnd(failed('restore-staging-failed'));
    expect(buttonNames()).toEqual(FIRST);
    await press('Erneut versuchen');
    await unmount();
    await renderCover();
    await showEnd(failed('restore-staging-failed'));
    expect(buttonNames()[0]).toBe('Andere Kopie wählen');

    // Leaving the restore starts the count anew.
    await press('Weiter');
    await showEnd(failed('restore-staging-failed'));
    expect(buttonNames()).toEqual(FIRST);
  });
});
