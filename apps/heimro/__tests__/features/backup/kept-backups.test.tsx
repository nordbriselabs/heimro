// The list of backups and further copies on the backup screen (#509), with a fake service: what each
// entry says and offers, what is said if something cannot be read, and when the list is read again.
// Synthetic data only.
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react-native';
import { AccessibilityInfo, Alert } from 'react-native';

import { BackupScreen } from '../../../features/backup/backup-screen';
import type { BackupService } from '../../../features/backup/use-backup';
import { useKeptBackups } from '../../../features/backup/use-kept-backups';
import type { CancelSignal } from '../../../services/backup/backup-service';
import type { KeepReason, KeptManualBackups } from '../../../services/backup/kept-manual-backups';
import type { CreateBackupOutcome } from '../../../services/backup/manual-backup';
import { blur, refocus } from '../../../test-support/fake-focus';
import { keptBackupsOf, type KeptBackupInput } from '../../../test-support/kept-backups';
import { NO_RESTORE } from '../../../test-support/no-restore-service';

jest.mock('expo-router', () => ({
  router: { push: jest.fn() },
  useFocusEffect: jest.requireActual<typeof import('../../../test-support/fake-focus')>(
    '../../../test-support/fake-focus',
  ).fakeUseFocusEffect,
}));

/** 2026-12-01 and 2026-12-02, 09:05 on the device. */
const FIRST_MS = new Date(2026, 11, 1, 9, 5).getTime();
const SECOND_MS = new Date(2026, 11, 2, 9, 5).getTime();
const zipOf = (takenAt: number): string => `/documents/backups/manual/${takenAt}/Heimro-Backup.zip`;
const FIRST: KeptBackupInput = { takenAt: FIRST_MS, shareablePath: zipOf(FIRST_MS) };
const SECOND: KeptBackupInput = { takenAt: SECOND_MS, shareablePath: zipOf(SECOND_MS) };
const FIRST_MOMENT = 'Dienstag, 1. Dezember 2026, 09:05 Uhr';
const SECOND_MOMENT = 'Mittwoch, 2. Dezember 2026, 09:05 Uhr';
const SHARE_FIRST = `Backup vom ${FIRST_MOMENT} teilen`;
const SHARE_SECOND = `Backup vom ${SECOND_MOMENT} teilen`;
const DELETE_FIRST = `Backup vom ${FIRST_MOMENT} löschen`;
const COPY = { takenAt: new Date(2026, 11, 3, 9, 5).getTime(), sizeInBytes: 1 };
const DELETE_COPY = 'Kopie vom Donnerstag, 3. Dezember 2026, 09:05 Uhr löschen';
/** The largest folder name; no `Date` can hold it. */
const NO_DATE_MS = Number.MAX_SAFE_INTEGER;

const CREATE = 'Backup erstellen';
const RETRY = 'Erneut versuchen';
const NONE = 'Auf diesem Gerät liegt kein selbst erstelltes Backup.';
const NORMAL_MODE = 'Im normalen Betrieb von Heimro erstellt.';
const UNREADABLE_TITLE = 'Backups nicht gelesen';
const MAY_HIDE = /^Vielleicht liegen auf diesem Gerät weitere Kopien, die Heimro gerade nicht/;
const LAST_RESORT =
  /letzte Ausweg: Dabei werden auch alle Daten in Heimro endgültig gelöscht[.] Vorher unbedingt ein Backup teilen/;
const MAY_BE_REPLACED = 'Ein neues Backup kann diese Datei löschen.';
const WAIT = /^Erst ein neues Backup erstellen, wenn die geteilte Datei am Ziel/;
const WAIT_IF_SHARED =
  /^Falls ein Backup gerade erst geteilt wurde: Erst ein neues erstellen, wenn die Datei am Ziel/;
const UNREADABLE: KeptManualBackups = { status: 'unreadable' };

const CREATED: CreateBackupOutcome = {
  status: 'created',
  backup: {
    zipPath: zipOf(SECOND_MS),
    takenAt: SECOND_MS,
    size: null,
    endIntact: true,
    missingFiles: 0,
    protectedBackups: null,
    otherDataBackups: null,
    unprotectedBackups: null,
  },
};

const button = (name: string) => screen.getByRole('button', { name });
const noButton = (name: string) => screen.queryByRole('button', { name });

/** Runs timers of 0 ms and promises until the flow waits for something else. */
async function settle(): Promise<void> {
  await act(async () => {
    for (let round = 0; round < 3; round += 1) {
      await new Promise<void>((resolve) => setTimeout(() => resolve(), 0));
    }
  });
}

async function press(name: string): Promise<void> {
  await fireEvent.press(button(name));
  await settle();
}

/** A promise the test settles. */
function deferred<T>(): { readonly promise: Promise<T>; resolve(value: T): void } {
  let settleWith: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolve) => {
    settleWith = resolve;
  });
  return { promise, resolve: (value) => settleWith(value) };
}

/** Opens the screen; its reads give `results` one after the other, then the last one again. */
async function open(results: readonly KeptManualBackups[], overrides: Partial<BackupService> = {}) {
  const keptBackups = jest.fn<BackupService['keptBackups']>();
  for (const result of results.slice(0, -1)) keptBackups.mockResolvedValueOnce(result);
  keptBackups.mockResolvedValue(results.at(-1) ?? keptBackupsOf([]));
  const service: BackupService = {
    noBackupReason: () => null,
    create: () => Promise.resolve(CREATED),
    share: () => Promise.resolve(),
    keptBackups,
    isDataOpen: () => true,
    deleteBackup: () => Promise.reject(new Error('test: no delete expected')),
    finishedSafetyBackups: () => [],
    safetyBackups: () => Promise.resolve({ status: 'read', entries: [] }),
    deleteSafetyBackup: () => Promise.reject(new Error('test: no safety backup expected')),
    dataFoldersAside: () => Promise.resolve({ status: 'read', folders: [] }),
    deleteDataFolderAside: () => Promise.reject(new Error('test: no data folder expected')),
    copySafetyBackup: () => Promise.reject(new Error('test: no safety backup expected')),
    shareSafetyBackupCopy: () => Promise.reject(new Error('test: no safety backup expected')),
    discardSafetyBackupCopy: () => Promise.resolve(),
    writeSupportData: () => Promise.reject(new Error('test: no support data expected')),
    shareSupportData: () => Promise.reject(new Error('test: no support data expected')),
    discardSupportData: () => Promise.resolve(true),
    ...NO_RESTORE,
    repairProblem: () => null,
    contactSupport: () => Promise.resolve(),
    openStorageSettings: () => Promise.resolve(true),
    ...overrides,
  };
  const { unmount } = await render(<BackupScreen service={service} />);
  await settle();
  return { keptBackups, unmount };
}

afterEach(() => {
  jest.restoreAllMocks();
});

describe('the backups', () => {
  it('are all listed with date, size and share, and each share opens its own ZIP', async () => {
    const share = jest.fn<BackupService['share']>().mockResolvedValue();
    await open([keptBackupsOf([{ ...SECOND, sizeInBytes: 1 }, FIRST])], { share });

    expect(screen.getByText(`Backup vom ${SECOND_MOMENT}`)).toBeOnTheScreen();
    expect(screen.getByText('Größe: 1 MB')).toBeOnTheScreen();
    expect(screen.getByText(`Backup vom ${FIRST_MOMENT}`)).toBeOnTheScreen();
    expect(screen.getByText('Größe: 13 MB')).toBeOnTheScreen();
    expect(screen.queryByText(NONE)).toBeNull();
    expect(screen.queryByText(/bleibt auf diesem Gerät/i)).toBeNull();
    await press(SHARE_FIRST);
    await press(SHARE_SECOND);

    expect(share.mock.calls).toEqual([[zipOf(FIRST_MS)], [zipOf(SECOND_MS)]]);
  });

  it.each<[string, readonly KeepReason[], string]>([
    [
      'missing files',
      ['may-hold-missing-files'],
      'Bleibt auf diesem Gerät, weil es vielleicht fehlende Fotos oder Dokumente enthält. Heimro löscht es nicht von selbst.',
    ],
    [
      'other data',
      ['from-other-data'],
      'Bleibt auf diesem Gerät, weil es vielleicht aus anderen Daten stammt oder Einträge enthält, die jetzt fehlen. Heimro löscht es nicht von selbst.',
    ],
    [
      'an unconfirmed origin',
      ['origin-unconfirmed'],
      'Bleibt auf diesem Gerät, weil es vielleicht aus anderen Daten stammt oder Einträge enthält, die jetzt fehlen. Heimro löscht es nicht von selbst.',
    ],
    [
      'both',
      ['may-hold-missing-files', 'origin-unconfirmed'],
      'Bleibt auf diesem Gerät, weil es vielleicht fehlende Fotos oder Dokumente enthält. Außerdem stammt es vielleicht aus anderen Daten oder enthält Einträge, die jetzt fehlen. Heimro löscht es nicht von selbst.',
    ],
  ])('say why a protected one stays: %s', async (_case, keepReasons, text) => {
    await open([keptBackupsOf([{ ...FIRST, keepReasons }])]);

    expect(screen.getByText(text)).toBeOnTheScreen();
    expect(screen.queryByText(/Herkunft|unbekannt/)).toBeNull();
  });

  it('are labelled as from normal mode only next to one that is not, without a promise', async () => {
    const { unmount } = await open([keptBackupsOf([SECOND, FIRST])]);
    expect(screen.queryByText(NORMAL_MODE)).toBeNull();
    await unmount();

    await open([keptBackupsOf([{ ...SECOND, fromNormalMode: false }, FIRST])]);
    expect(screen.getAllByText(NORMAL_MODE)).toHaveLength(1);
    expect(screen.queryByText(/abgesichert|sicher wiederherstellen/i)).toBeNull();
  });

  it('stay in the list with an unknown date and size, and can still be shared', async () => {
    const share = jest.fn<BackupService['share']>().mockResolvedValue();
    const noDate = { takenAt: NO_DATE_MS, shareablePath: zipOf(NO_DATE_MS), sizeInBytes: null };
    await open([keptBackupsOf([noDate, FIRST])], { share });

    expect(screen.getByText('Backup, Datum unbekannt')).toBeOnTheScreen();
    expect(screen.getByText('Größe unbekannt')).toBeOnTheScreen();
    expect(screen.getByText(`Backup vom ${FIRST_MOMENT}`)).toBeOnTheScreen();
    await press('Backup vom unbekannten Datum teilen');
    expect(share.mock.calls).toEqual([[zipOf(NO_DATE_MS)]]);
  });

  it('offer no share for one that cannot be read, and say so', async () => {
    await open([keptBackupsOf([{ ...FIRST, shareablePath: null }])]);

    expect(screen.getByText(`Backup vom ${FIRST_MOMENT}`)).toBeOnTheScreen();
    expect(
      screen.getByText(/^Heimro kann dieses Backup gerade nicht fehlerfrei/),
    ).toBeOnTheScreen();
    expect(noButton(SHARE_FIRST)).toBeNull();
  });

  // #684: opening the page later never helps then.
  it('say of one that is surely not intact that it stays so, without an advice to delete', async () => {
    await open([keptBackupsOf([{ ...FIRST, shareablePath: null, isNotIntact: true }])]);

    expect(
      screen.getByText(
        'Die Datei dieses Backups ist unvollständig oder beschädigt. Heimro kann sie nicht wiederherstellen und bietet das Teilen deshalb nicht an. Daran ändert sich auch später nichts. Vielleicht enthält sie trotzdem noch Daten. Werden sie gebraucht, den Support kontaktieren.',
      ),
    ).toBeOnTheScreen();
    expect(screen.queryByText(/gerade nicht fehlerfrei|später erneut öffnen/)).toBeNull();
    expect(noButton(SHARE_FIRST)).toBeNull();
  });

  // #719
  it.each<[string, KeptBackupInput]>([
    ['intact', FIRST],
    ['not readable right now', { ...FIRST, shareablePath: null }],
    ['damaged', { ...FIRST, shareablePath: null, isNotIntact: true }],
  ])('name a second file that may be a whole backup, and only then: %s', async (_, backup) => {
    const partialText =
      'Daneben liegt noch eine Datei, die vielleicht ein vollständiges Backup ist. Heimro kann diese zweite Datei weder teilen noch wiederherstellen. Das Löschen entfernt beide Dateien.';
    const { unmount } = await open([keptBackupsOf([backup])]);
    expect(screen.queryByText(partialText)).toBeNull();
    await unmount();

    await open([keptBackupsOf([{ ...backup, mayHoldFinishedPartial: true }])]);
    expect(screen.getByText(partialText)).toBeOnTheScreen();
  });

  // #716
  describe('that are damaged', () => {
    const DAMAGED = { ...FIRST, shareablePath: null, isNotIntact: true };
    const REPLACEABLE: KeptBackupInput = { ...DAMAGED, damagedMayBeReplaced: true };
    const PROTECTED: KeptBackupInput = { ...DAMAGED, keepReasons: ['origin-unconfirmed'] };
    const DAMAGED_TEXT = /^Die Datei dieses Backups ist unvollständig oder beschädigt/;

    it('say of an unprotected one that a new backup may delete it, and nothing against one', async () => {
      await open([keptBackupsOf([REPLACEABLE])]);

      expect(screen.getByText(DAMAGED_TEXT)).toBeOnTheScreen();
      expect(screen.getByText(MAY_BE_REPLACED)).toBeOnTheScreen();
      expect(screen.queryByText(/kein neues Backup/i)).toBeNull();
      expect(button(CREATE)).toBeEnabled();
    });

    it('do not say so of a protected one', async () => {
      await open([keptBackupsOf([PROTECTED])]);

      expect(screen.getByText(DAMAGED_TEXT)).toBeOnTheScreen();
      expect(screen.getByText(/Heimro löscht es nicht von selbst[.]$/)).toBeOnTheScreen();
      expect(screen.queryByText(MAY_BE_REPLACED)).toBeNull();
    });

    it('do not say so where no new backup can be made', async () => {
      await open([keptBackupsOf([REPLACEABLE])], { noBackupReason: () => 'not-opened' });

      expect(screen.getByText(DAMAGED_TEXT)).toBeOnTheScreen();
      expect(screen.queryByText(MAY_BE_REPLACED)).toBeNull();
    });
  });

  it('are none only if everything could be read', async () => {
    await open([keptBackupsOf([])]);

    expect(screen.getByText(NONE)).toBeOnTheScreen();
    expect(noButton(RETRY)).toBeNull();
  });
});

describe('further copies', () => {
  it('have a date and a size, but no share and no restore, and no advice to delete', async () => {
    const furtherCopies = [
      { takenAt: NO_DATE_MS, sizeInBytes: null },
      { takenAt: FIRST_MS, sizeInBytes: 1_000_001 },
    ];
    await open([keptBackupsOf([], { furtherCopies })]);

    expect(screen.getByRole('header', { name: 'Weitere Kopien' })).toBeOnTheScreen();
    expect(screen.getByText(`Kopie vom ${FIRST_MOMENT}`)).toBeOnTheScreen();
    expect(screen.getByText('Größe: 2 MB')).toBeOnTheScreen();
    expect(screen.getByText('Kopie, Datum unbekannt')).toBeOnTheScreen();
    expect(screen.getByText(/Vielleicht ist ein echtes Backup darunter/)).toBeOnTheScreen();
    expect(screen.queryByText(NONE)).toBeNull();
    // "Backup erstellen", "Backup wiederherstellen" for a file, and one "Löschen" each
    // (`deleting-backups.test.tsx`).
    expect(screen.getAllByRole('button')).toHaveLength(4);
    expect(screen.getAllByText('Löschen')).toHaveLength(2);
    expect(screen.queryByText(/[Kk]opien?.*löschen/)).toBeNull();
  });
});

describe('if something cannot be read', () => {
  it('says that copies may be hidden, never that there are none, and tries again', async () => {
    const { keptBackups } = await open([
      keptBackupsOf([], { mayHideCopies: true }),
      keptBackupsOf([FIRST]),
    ]);

    expect(screen.getByText(MAY_HIDE)).toBeOnTheScreen();
    expect(screen.queryByText(NONE)).toBeNull();
    expect(screen.queryByText(/deinstallier/)).toBeNull();
    await press(RETRY);

    expect(keptBackups).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(MAY_HIDE)).toBeNull();
    expect(button(SHARE_FIRST)).toBeOnTheScreen();
  });

  it('still shows and shares what it could read', async () => {
    await open([keptBackupsOf([FIRST], { mayHideCopies: true })]);

    expect(screen.getByText(MAY_HIDE)).toBeOnTheScreen();
    expect(button(SHARE_FIRST)).toBeOnTheScreen();
  });

  it('shows an error without a list or an action if nothing could be read', async () => {
    await open([UNREADABLE]);

    expect(screen.getByRole('header', { name: UNREADABLE_TITLE })).toBeOnTheScreen();
    expect(screen.queryByText(NONE)).toBeNull();
    expect(screen.queryByRole('button', { name: /[Tt]eilen/ })).toBeNull();
    expect(button(RETRY)).toBeOnTheScreen();
  });

  it('takes a read that threw as unreadable', async () => {
    await open([], { keptBackups: () => Promise.reject(new Error('test: a bug')) });

    expect(screen.getByText(UNREADABLE_TITLE)).toBeOnTheScreen();
    expect(screen.queryByText(/a bug/)).toBeNull();
  });

  it.each([
    ['one folder', keptBackupsOf([], { mayHideCopies: true })],
    ['all of them', UNREADABLE],
  ])('names the last way out only once a retry failed too, for %s', async (_case, broken) => {
    await open([broken, broken, broken, broken, keptBackupsOf([]), broken]);
    // Coming back is no retry.
    await blur();
    await refocus();
    await settle();
    expect(screen.queryByText(LAST_RESORT)).toBeNull();

    await press(RETRY);
    expect(screen.getByText(LAST_RESORT)).toBeOnTheScreen();
    await blur();
    await refocus();
    await settle();
    expect(screen.getByText(LAST_RESORT)).toBeOnTheScreen();

    // Once it was readable, everything starts anew.
    await press(RETRY);
    expect(screen.getByText(NONE)).toBeOnTheScreen();
    await blur();
    await refocus();
    await settle();
    expect(button(RETRY)).toBeOnTheScreen();
    expect(screen.queryByText(LAST_RESORT)).toBeNull();
  });

  it('reads the error to VoiceOver', async () => {
    const announce = jest
      .spyOn(AccessibilityInfo, 'announceForAccessibility')
      .mockImplementation(() => undefined);
    await open([UNREADABLE]);

    expect(announce).toHaveBeenCalledWith(expect.stringContaining(UNREADABLE_TITLE));
  });
});

describe('reading again', () => {
  it('says that it reads, then follows each return to the screen', async () => {
    const first = deferred<KeptManualBackups>();
    const keptBackups = jest
      .fn<BackupService['keptBackups']>()
      .mockReturnValueOnce(first.promise)
      .mockResolvedValue(keptBackupsOf([SECOND]));
    await open([], { keptBackups });
    expect(screen.getByText(/^Heimro sucht nach Backups/)).toBeOnTheScreen();
    expect(screen.queryByText(NONE)).toBeNull();

    await blur();
    await refocus();
    await settle();
    expect(button(SHARE_SECOND)).toBeOnTheScreen();
    // The read from before is late and changes nothing.
    first.resolve(keptBackupsOf([FIRST]));
    await settle();
    expect(button(SHARE_SECOND)).toBeOnTheScreen();
    expect(noButton(SHARE_FIRST)).toBeNull();
  });

  it('happens after a backup, never while it runs, and nothing is shared meanwhile', async () => {
    const outcome = deferred<CreateBackupOutcome>();
    const { keptBackups } = await open([keptBackupsOf([FIRST]), keptBackupsOf([SECOND])], {
      create: () => outcome.promise,
    });

    await press(CREATE);
    expect(button(SHARE_FIRST).props.accessibilityState).toEqual({ disabled: true });
    await blur();
    await refocus();
    await settle();
    expect(keptBackups).toHaveBeenCalledTimes(1);
    outcome.resolve(CREATED);
    await settle();

    expect(keptBackups).toHaveBeenCalledTimes(2);
    expect(noButton(SHARE_FIRST)).toBeNull();
    expect(button(SHARE_SECOND)).toBeOnTheScreen();
  });

  // #698: the old list can name a backup that is gone.
  it('keeps the buttons of the old list from doing anything until it ended', async () => {
    const after = deferred<KeptManualBackups>();
    const keptBackups = jest
      .fn<BackupService['keptBackups']>()
      .mockResolvedValueOnce(keptBackupsOf([FIRST], { furtherCopies: [COPY] }))
      .mockReturnValueOnce(after.promise);
    const share = jest.fn<BackupService['share']>().mockResolvedValue();
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    await open([], { keptBackups, share });
    await press(CREATE);

    for (const name of [SHARE_FIRST, DELETE_FIRST, DELETE_COPY]) {
      expect(button(name).props.accessibilityState).toEqual({ disabled: true });
      await press(name);
    }
    expect(share).not.toHaveBeenCalled();
    expect(alert).not.toHaveBeenCalled();

    after.resolve(keptBackupsOf([FIRST]));
    await settle();
    await press(SHARE_FIRST);
    expect(share).toHaveBeenCalledTimes(1);
  });

  it('calls off the read before it, also if the user only leaves or a backup begins', async () => {
    const signals: CancelSignal[] = [];
    const service = {
      keptBackups: (signal: CancelSignal) => {
        signals.push(signal);
        return new Promise<KeptManualBackups>(() => undefined);
      },
      isDataOpen: () => true,
    };
    const aborted = (): boolean[] => signals.map((signal) => signal.aborted);
    const { result, rerender } = await renderHook(
      ({ isBusy }: { isBusy: boolean }) => useKeptBackups(service, isBusy),
      { initialProps: { isBusy: false } },
    );
    expect(aborted()).toEqual([false]);

    await blur();
    expect(aborted()).toEqual([true]);
    await refocus();
    expect(aborted()).toEqual([true, false]);
    await act(() => result.current.refresh());
    expect(aborted()).toEqual([true, true, false]);
    await rerender({ isBusy: true });
    expect(aborted()).toEqual([true, true, true]);
  });

  it('never calls the list from before a backup up to date once that ended', async () => {
    const seen: boolean[] = [];
    const service = {
      keptBackups: jest
        .fn<() => Promise<KeptManualBackups>>()
        .mockResolvedValueOnce(keptBackupsOf([FIRST]))
        .mockReturnValue(new Promise(() => undefined)),
      isDataOpen: () => true,
    };
    const { rerender } = await renderHook(
      ({ isBusy }: { isBusy: boolean }) => {
        const { canRetry } = useKeptBackups(service, isBusy);
        seen.push(canRetry);
      },
      { initialProps: { isBusy: false } },
    );
    await settle();
    expect(seen.at(-1)).toBe(true);
    await rerender({ isBusy: true });
    seen.length = 0;

    await rerender({ isBusy: false });

    expect(seen).not.toContain(true);
  });

  it('does not happen by "Erneut versuchen" while a backup runs', async () => {
    const outcome = deferred<CreateBackupOutcome>();
    const { keptBackups } = await open([UNREADABLE], { create: () => outcome.promise });
    await press(CREATE);
    expect(button(RETRY).props.accessibilityState).toEqual({ disabled: true });
    await press(RETRY);

    expect(keptBackups).toHaveBeenCalledTimes(1);
    outcome.resolve(CREATED);
    await settle();
    expect(keptBackups).toHaveBeenCalledTimes(2);
    expect(button(RETRY).props.accessibilityState).toEqual({ disabled: false });
  });

  it('does nothing while a backup runs, even without the disabled button', async () => {
    const keptBackups = jest.fn(() => Promise.resolve(UNREADABLE));
    const service = { keptBackups, isDataOpen: () => true };
    const { result } = await renderHook(() => useKeptBackups(service, true));

    await act(() => result.current.retry());

    expect(keptBackups).not.toHaveBeenCalled();
  });

  it('changes nothing once the screen is closed', async () => {
    const late = deferred<KeptManualBackups>();
    const { unmount } = await open([], { keptBackups: () => late.promise });

    await unmount();
    late.resolve(keptBackupsOf([]));
    await settle();
  });
});

describe('sharing from the list', () => {
  it('offers no new backup while the dialog is open, then says to wait before one', async () => {
    const dialog = deferred<void>();
    await open([keptBackupsOf([FIRST])], { share: () => dialog.promise });

    await press(SHARE_FIRST);
    expect(noButton(CREATE)).toBeNull();
    expect(button(SHARE_FIRST).props.accessibilityState).toEqual({ disabled: true });
    expect(screen.queryByText(WAIT)).toBeNull();
    dialog.resolve();
    await settle();

    expect(button(CREATE)).toBeOnTheScreen();
    expect(screen.getByText(WAIT)).toBeOnTheScreen();
  });

  it('asks for no wait after a protected one: a new backup never deletes it', async () => {
    await open([keptBackupsOf([{ ...FIRST, keepReasons: ['may-hold-missing-files'] }])]);

    await press(SHARE_FIRST);

    expect(screen.queryByText(WAIT)).toBeNull();
  });

  it('says which one failed and keeps the list', async () => {
    await open([keptBackupsOf([SECOND, FIRST])], {
      share: () => Promise.reject(new Error('test: no dialog')),
    });

    await press(SHARE_FIRST);

    expect(screen.getByText('Backup nicht geteilt')).toBeOnTheScreen();
    expect(
      screen.getByText(new RegExp(`oder das Backup vom ${FIRST_MOMENT} nicht lesen`)),
    ).toBeOnTheScreen();
    expect(button(SHARE_SECOND)).toBeOnTheScreen();
  });

  it('tells a failure once: the message for the new backup, the list for another one', async () => {
    await open([keptBackupsOf([SECOND, FIRST])], {
      share: () => Promise.reject(new Error('test: no dialog')),
    });
    await press(CREATE);

    await press(SHARE_SECOND);
    expect(screen.getAllByText('Backup nicht geteilt')).toHaveLength(1);
    expect(screen.queryByText('Backup erstellt und geprüft')).toBeNull();
    await press(SHARE_FIRST);
    expect(screen.getAllByText('Backup nicht geteilt')).toHaveLength(1);
    expect(screen.getByText('Backup erstellt und geprüft')).toBeOnTheScreen();
  });
});

describe('sharing from the list around a backup', () => {
  const FAILED: CreateBackupOutcome = {
    status: 'failed',
    failure: { code: 'archive-failed', step: 'B6', reason: 'error' },
  };

  it.each<[string, CreateBackupOutcome]>([
    ['failed', FAILED],
    ['was cancelled', { status: 'cancelled' }],
    [
      'did not start',
      { status: 'cleanup-failed', code: 'leftoverCleanupFailed', failedSteps: ['pending-zip'] },
    ],
  ])('still says to wait for the transfer after a backup that %s', async (_case, outcome) => {
    await open([keptBackupsOf([FIRST])], { create: () => Promise.resolve(outcome) });

    await press(SHARE_FIRST);
    await press(CREATE);

    expect(screen.getByText(WAIT)).toBeOnTheScreen();
  });

  it.each([
    ['still says so', 'is there and unprotected', [SECOND, FIRST], 1],
    ['no longer says so', 'is gone', [SECOND], 0],
    [
      'no longer says so',
      'is protected now',
      [SECOND, { ...FIRST, keepReasons: ['may-hold-missing-files'] as const }],
      0,
    ],
  ])('%s after a new backup if the shared one %s', async (_says, _case, after, advice) => {
    const share = jest
      .fn<BackupService['share']>()
      .mockResolvedValueOnce()
      .mockRejectedValue(new Error('test: no dialog'));
    await open([keptBackupsOf([FIRST]), keptBackupsOf(after)], { share });
    await press(SHARE_FIRST);
    await press(SHARE_FIRST);
    expect(screen.getByText('Backup nicht geteilt')).toBeOnTheScreen();
    await press(CREATE);

    expect(screen.queryAllByText(WAIT)).toHaveLength(advice);
    expect(screen.queryByText('Backup nicht geteilt')).toBeNull();
  });

  // It replaced nothing, so an app can still read the shared one (#684).
  it('still says to wait after a new backup that may be damaged', async () => {
    const damaged: CreateBackupOutcome = {
      ...CREATED,
      backup: { ...CREATED.backup, endIntact: false },
    };
    const after = [{ ...SECOND, shareablePath: null }, FIRST];
    await open([keptBackupsOf([FIRST]), keptBackupsOf(after)], {
      create: () => Promise.resolve(damaged),
    });

    await press(SHARE_FIRST);
    await press(CREATE);

    expect(screen.getByText('Neues Backup vielleicht beschädigt')).toBeOnTheScreen();
    expect(screen.getByText(WAIT)).toBeOnTheScreen();
  });

  it('leaves a new backup that may be damaged to the list, which reads it as intact', async () => {
    const share = jest
      .fn<BackupService['share']>()
      .mockRejectedValueOnce(new Error('test: no dialog'))
      .mockResolvedValue();
    const damaged: CreateBackupOutcome = {
      ...CREATED,
      backup: { ...CREATED.backup, endIntact: false },
    };
    await open([keptBackupsOf([SECOND])], { create: () => Promise.resolve(damaged), share });
    await press(CREATE);
    // Nothing denies a share the list offers.
    expect(screen.queryByText(/Teilen.*nicht an/)).toBeNull();

    await press(SHARE_SECOND);
    expect(screen.getByText('Neues Backup vielleicht beschädigt')).toBeOnTheScreen();
    expect(screen.getAllByText('Backup nicht geteilt')).toHaveLength(1);
    expect(
      screen.getByText(new RegExp(`oder das Backup vom ${SECOND_MOMENT} nicht lesen`)),
    ).toBeOnTheScreen();

    await press(SHARE_SECOND);
    expect(screen.getByText('Neues Backup vielleicht beschädigt')).toBeOnTheScreen();
    expect(screen.getAllByText(/^Erst ein neues Backup erstellen/)).toHaveLength(1);
  });

  it('does not make VoiceOver read the message of the new backup again', async () => {
    const announce = jest
      .spyOn(AccessibilityInfo, 'announceForAccessibility')
      .mockImplementation(() => undefined);
    await open([keptBackupsOf([SECOND, FIRST])]);
    await press(CREATE);
    // The button of the message: it reads the message, now with the advice to wait.
    await press('Teilen');
    const messagesRead = (): number =>
      announce.mock.calls.filter(([text]) => text.startsWith('Backup erstellt und geprüft')).length;
    const before = messagesRead();
    expect(before).toBeGreaterThan(1);

    await press(SHARE_FIRST);

    expect(messagesRead()).toBe(before);
  });
});

// #693: an app may still read a backup that was shared before this screen was opened.
describe('a transfer from before the screen was opened', () => {
  const PROTECTED: KeptBackupInput = { ...FIRST, keepReasons: ['may-hold-missing-files'] };
  const NOT_READABLE: KeptBackupInput = { ...FIRST, shareablePath: null };

  it('is named as possible after closing and opening the screen, never as known', async () => {
    const { unmount } = await open([keptBackupsOf([FIRST])]);
    await press(SHARE_FIRST);
    expect(screen.getByText(WAIT)).toBeOnTheScreen();
    expect(screen.queryByText(WAIT_IF_SHARED)).toBeNull();
    await unmount();

    await open([keptBackupsOf([FIRST])]);

    expect(button(CREATE)).toBeOnTheScreen();
    expect(screen.getByText(WAIT_IF_SHARED)).toBeOnTheScreen();
    expect(screen.queryByText(WAIT)).toBeNull();
  });

  // A short read error does not stop a new backup from deleting it later.
  it.each<[string, KeptManualBackups]>([
    ['an unprotected one next to a protected one', keptBackupsOf([SECOND, PROTECTED])],
    ['one that cannot be read now', keptBackupsOf([NOT_READABLE])],
    [
      'a further copy',
      keptBackupsOf([], { furtherCopies: [{ takenAt: FIRST_MS, sizeInBytes: 1 }] }),
    ],
    ['a hidden copy', keptBackupsOf([], { mayHideCopies: true })],
    ['an unreadable list', UNREADABLE],
  ])('is named with %s', async (_case, kept) => {
    await open([kept]);

    expect(screen.getByText(WAIT_IF_SHARED)).toBeOnTheScreen();
  });

  it.each<[string, KeptManualBackups]>([
    ['there is none', keptBackupsOf([])],
    ['all are protected', keptBackupsOf([PROTECTED])],
  ])('is not named if a new backup deletes nothing: %s', async (_case, kept) => {
    await open([kept]);

    expect(screen.queryByText(WAIT_IF_SHARED)).toBeNull();
  });

  it('is not named where no new backup can be made', async () => {
    await open([keptBackupsOf([FIRST])], { noBackupReason: () => 'not-opened' });

    expect(screen.queryByText(WAIT_IF_SHARED)).toBeNull();
  });

  // #700: only closing the app helps then, and there is no button for a new backup.
  it('is no longer named once a new backup needs a restart', async () => {
    await open([keptBackupsOf([FIRST])], {
      create: () => Promise.resolve({ status: 'restart-required' }),
    });
    expect(screen.getByText(WAIT_IF_SHARED)).toBeOnTheScreen();

    await press(CREATE);

    expect(noButton(CREATE)).toBeNull();
    expect(noButton(RETRY)).toBeNull();
    expect(button(SHARE_FIRST)).toBeOnTheScreen();
    expect(screen.queryByText(WAIT_IF_SHARED)).toBeNull();
    // Nor for one shared from the list now.
    await press(SHARE_FIRST);
    expect(screen.queryByText(WAIT)).toBeNull();
  });

  it('is still named where a blocked backup can be tried again', async () => {
    const blocked: CreateBackupOutcome = {
      status: 'cleanup-failed',
      code: 'leftoverCleanupFailed',
      failedSteps: ['pending-zip'],
    };
    await open([keptBackupsOf([FIRST])], { create: () => Promise.resolve(blocked) });

    await press(CREATE);

    expect(button(RETRY)).toBeOnTheScreen();
    expect(screen.getByText(WAIT_IF_SHARED)).toBeOnTheScreen();
  });

  // #700: until then nobody knows whether there is a backup, and without one the advice would be wrong.
  it.each<[string, KeptManualBackups, number]>([
    ['named then if there is a backup', keptBackupsOf([FIRST]), 1],
    ['never named if there is none', keptBackupsOf([]), 0],
  ])('is not named before the list was read, and %s', async (_case, kept, advice) => {
    const first = deferred<KeptManualBackups>();
    await open([], { keptBackups: () => first.promise });

    expect(screen.getByText(/^Heimro sucht nach Backups/)).toBeOnTheScreen();
    expect(button(CREATE)).toBeEnabled();
    expect(screen.queryByText(WAIT_IF_SHARED)).toBeNull();

    first.resolve(kept);
    await settle();
    expect(screen.queryAllByText(WAIT_IF_SHARED)).toHaveLength(advice);
  });

  it('is still named after a new backup that left the old one, also if its message offers it', async () => {
    const unprotectedBackups = { count: 1, takenAt: FIRST_MS, shareablePath: zipOf(FIRST_MS) };
    const outcome: CreateBackupOutcome = {
      ...CREATED,
      backup: { ...CREATED.backup, unprotectedBackups },
    };
    await open([keptBackupsOf([FIRST]), keptBackupsOf([SECOND, FIRST])], {
      create: () => Promise.resolve(outcome),
    });

    await press(CREATE);

    expect(screen.getByText(WAIT_IF_SHARED)).toBeOnTheScreen();
  });

  it('is not named next to the message that already says to wait for that backup', async () => {
    await open([keptBackupsOf([SECOND])]);
    await press(CREATE);

    await press('Teilen');

    expect(screen.getAllByText(/^Erst ein neues Backup erstellen/)).toHaveLength(1);
    expect(screen.queryByText(WAIT_IF_SHARED)).toBeNull();
  });
});

describe('without an open database', () => {
  it.each<[string, Partial<BackupService>, CreateBackupOutcome | null]>([
    ['data-folder-unexpected', { noBackupReason: () => 'data-folder-unexpected' }, null],
    ['restore-recovery-failed', { noBackupReason: () => 'restore-recovery-failed' }, null],
    ['not-opened', { noBackupReason: () => 'not-opened' }, null],
    ['restart-required after the tap', {}, { status: 'restart-required' }],
    // Safe mode with a connection: a backup is possible, so the view alone does not tell.
    ['safe mode', { isDataOpen: () => false }, null],
    ['safe mode, after a new backup', { isDataOpen: () => false }, CREATED],
  ])(
    'never advises to delete the app, also after a failed retry: %s',
    async (_case, overrides, outcome) => {
      for (const broken of [UNREADABLE, keptBackupsOf([], { mayHideCopies: true })]) {
        const create = () => Promise.resolve(outcome ?? CREATED);
        const { unmount } = await open([broken], { create, ...overrides });
        if (outcome !== null) await press(CREATE);

        await press(RETRY);

        expect(screen.queryByText(/deinstallier/i)).toBeNull();
        expect(
          screen.getByText(
            'Diese Seite später noch einmal öffnen. Bleibt es dabei, den Support kontaktieren.',
          ),
        ).toBeOnTheScreen();
        await unmount();
      }
    },
  );

  it.each(['not-opened', 'data-folder-unexpected', 'restore-recovery-failed'] as const)(
    'shows each backup once and no advice about a new one: %s',
    async (reason) => {
      await open([keptBackupsOf([FIRST])], { noBackupReason: () => reason });

      expect(screen.getAllByRole('button', { name: SHARE_FIRST })).toHaveLength(1);
      await press(SHARE_FIRST);
      expect(screen.queryByText(WAIT)).toBeNull();
    },
  );

  it('asks anew at each read whether the data is open', async () => {
    let isOpen = true;
    await open([UNREADABLE], { isDataOpen: () => isOpen });
    await press(RETRY);
    expect(screen.getByText(LAST_RESORT)).toBeOnTheScreen();

    isOpen = false;
    await press(RETRY);

    expect(screen.queryByText(/deinstallier/i)).toBeNull();
  });

  it.each([
    ['one folder', keptBackupsOf([], { mayHideCopies: true })],
    ['all of them', UNREADABLE],
  ])('never says that no backup was found if it could not read %s', async (_case, broken) => {
    await open([broken], { noBackupReason: () => 'data-folder-unexpected' });

    expect(screen.queryByText(/kein Backup gefunden/)).toBeNull();
    expect(button(RETRY)).toBeOnTheScreen();
  });
});
