// Deleting a manual backup or a further copy on the backup screen (#513): the question, the wait, and what
// the screen says afterwards. The second half runs the real list and delete over fake files (ADR-0034 §7).
// Synthetic data only.
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

import { BackupScreen } from '../../../features/backup/backup-screen';
import type { BackupService } from '../../../features/backup/use-backup';
import { appDataLock } from '../../../services/backup/data-lock';
import {
  isLiveDataOpen,
  keptLiveManualBackups,
} from '../../../services/backup/expo-kept-manual-backups';
import { createExpoLeftoverFiles } from '../../../services/backup/expo-leftover-files';
import {
  deleteLiveManualBackup,
  type LiveBackupDeletion,
} from '../../../services/backup/expo-shown-backup-deletion';
import {
  readKeptManualBackups,
  type KeptManualBackups,
} from '../../../services/backup/kept-manual-backups';
import type { CreateBackupOutcome } from '../../../services/backup/manual-backup';
import { markCheckStuck } from '../../../services/backup/stuck-check';
import { holdDatabase } from '../../../services/database/live-database-slot';
import { spyOnAlert, type AlertSpy } from '../../../test-support/alert-spy';
import { failedStart } from '../../../test-support/failed-start';
import { fakeMarkerFiles } from '../../../test-support/fake-backup-step-files';
import { blur, refocus } from '../../../test-support/fake-focus';
import {
  createFakeLeftoverFiles,
  FAKE_DOCUMENT_DIRECTORY,
  type FakeLeftoverFiles,
} from '../../../test-support/fake-leftover-files';
import { keptBackupsOf, type KeptBackupInput } from '../../../test-support/kept-backups';
import { NO_RESTORE } from '../../../test-support/no-restore-service';
import { cutShortZip, storedZip } from '../../../test-support/stored-zip';

jest.mock('expo-router', () => ({
  router: { push: jest.fn() },
  useFocusEffect: jest.requireActual<typeof import('../../../test-support/fake-focus')>(
    '../../../test-support/fake-focus',
  ).fakeUseFocusEffect,
}));
jest.mock('../../../services/backup/expo-leftover-files', () => ({
  createExpoLeftoverFiles: jest.fn(),
}));
jest.mock('../../../services/backup/expo-kept-manual-backups', () => ({
  keptLiveManualBackups: jest.fn(),
  isLiveDataOpen: jest.fn(),
}));
jest.mock('../../../modules/stored-file-stat', () => ({ loadStoredFileStat: jest.fn() }));

/** 2026-12-01 to 2026-12-03, 09:05 on the device. */
const [FIRST_MS, SECOND_MS, THIRD_MS] = [1, 2, 3].map((day) =>
  new Date(2026, 11, day, 9, 5).getTime(),
) as [number, number, number];
const MANUAL = `${FAKE_DOCUMENT_DIRECTORY}/backups/manual`;
const zipOf = (takenAt: number): string => `${MANUAL}/${takenAt}/Heimro-Backup.zip`;
const FIRST: KeptBackupInput = { takenAt: FIRST_MS, shareablePath: zipOf(FIRST_MS) };
const SECOND: KeptBackupInput = { takenAt: SECOND_MS, shareablePath: zipOf(SECOND_MS) };
const COPY = { takenAt: THIRD_MS, sizeInBytes: 1_000_001 };

const FIRST_MOMENT = 'Dienstag, 1. Dezember 2026, 09:05 Uhr';
const SECOND_MOMENT = 'Mittwoch, 2. Dezember 2026, 09:05 Uhr';
const COPY_MOMENT = 'Donnerstag, 3. Dezember 2026, 09:05 Uhr';
const DELETE_FIRST = `Backup vom ${FIRST_MOMENT} löschen`;
const DELETE_SECOND = `Backup vom ${SECOND_MOMENT} löschen`;
const DELETE_COPY = `Kopie vom ${COPY_MOMENT} löschen`;
const SHARE_FIRST = `Backup vom ${FIRST_MOMENT} teilen`;
const CREATE = 'Backup erstellen';
const RETRY = 'Erneut versuchen';
const DELETE = 'Löschen';

const LAST_COPY = 'die letzte Kopie eines Fotos oder Dokuments';
const OTHER_DATA = 'stammt vielleicht aus anderen Daten';
const NOWHERE_ELSE = 'Vielleicht liegen diese Einträge, Fotos und Dokumente sonst nirgends';
const NOT_ALL_RESTORABLE = 'mit dieser Version von Heimro vielleicht nicht jedes wiederherstellen';
const NONE_READABLE = 'ist kein Backup, das Heimro gerade fehlerfrei lesen kann';
const WAIT_FOR_ARRIVAL = 'Erst löschen, wenn die Datei am Ziel angekommen ist';
const DATA_NOT_OPEN = 'Heimro hat die Daten gerade nicht geöffnet';
const FOR_GOOD = 'Das Löschen lässt sich nicht rückgängig machen';
const HOLDS_DELETED = 'kann Einträge enthalten, die inzwischen endgültig gelöscht sind';
const SHARE_FIRST_ADVICE = 'das Backup teilen und an einem anderen Ort ablegen';
const SECOND_FILE =
  'Achtung: Zu diesem Eintrag gehört eine zweite Datei, die vielleicht ein vollständiges Backup ist. Das Löschen entfernt beide Dateien. Die zweite kann Heimro weder teilen noch wiederherstellen. Wird sie noch gebraucht, abbrechen und den Support kontaktieren.';
const WAITING = /^Heimro löscht, sobald kein anderer Vorgang mehr läuft/;
const FAILED = /^Heimro konnte das nicht vollständig löschen: /;
const NOTHING = 'Nichts gelöscht';
/** Also true if the entry is no longer in the list. */
const CHANGED =
  /^Was in der Nachfrage stand, stimmt nicht mehr.*Steht der Eintrag dort noch, ihn noch einmal ansehen und erst dann löschen[.]$/;
const GONE = { status: 'done', remains: 'nothing' } as const;
const ZIP_LEFT = { status: 'done', remains: 'zip' } as const;

const CREATED: CreateBackupOutcome = {
  status: 'created',
  backup: {
    zipPath: zipOf(SECOND_MS),
    takenAt: SECOND_MS,
    size: null,
    endIntact: true,
    missingFiles: 1,
    protectedBackups: { count: 1, takenAt: FIRST_MS, shareablePath: zipOf(FIRST_MS) },
    otherDataBackups: null,
    unprotectedBackups: null,
  },
};

const button = (name: string) => screen.getByRole('button', { name });
const noButton = (name: string) => screen.queryByRole('button', { name });
const isDisabled = (name: string): unknown =>
  button(name).props.accessibilityState as { disabled: boolean };

/** Runs timers of 0 ms and promises until the flow waits for something else. */
async function settle(): Promise<void> {
  await act(async () => {
    for (let round = 0; round < 4; round += 1) {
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

let alert: AlertSpy;

/** Presses `name` and answers the question with "Löschen". */
async function confirmDelete(name: string): Promise<void> {
  await press(name);
  await alert.press(DELETE);
  await settle();
}

async function open(overrides: Partial<BackupService>) {
  alert = spyOnAlert();
  const deleteBackup = jest.fn<BackupService['deleteBackup']>().mockResolvedValue(GONE);
  const service: BackupService = {
    noBackupReason: () => null,
    create: () => Promise.resolve(CREATED),
    share: () => Promise.resolve(),
    keptBackups: () => Promise.resolve(keptBackupsOf([])),
    isDataOpen: () => true,
    deleteBackup,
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
    openStorageSettings: null,
    ...overrides,
  };
  const { unmount } = await render(<BackupScreen service={service} />);
  await settle();
  return { deleteBackup, unmount };
}

/** Opens the screen; its reads give `results` one after the other, then the last one again. */
async function openWith(results: readonly KeptManualBackups[], overrides = {}) {
  const keptBackups = jest.fn<BackupService['keptBackups']>();
  for (const result of results.slice(0, -1)) keptBackups.mockResolvedValueOnce(result);
  keptBackups.mockResolvedValue(results.at(-1) ?? keptBackupsOf([]));
  return { keptBackups, ...(await open({ keptBackups, ...overrides })) };
}

/** A `deleteBackup` that ends as `outcomes` say, then as the last one again. */
function deleting(...outcomes: readonly LiveBackupDeletion[]) {
  const deleteBackup = jest.fn<BackupService['deleteBackup']>();
  for (const outcome of outcomes) deleteBackup.mockResolvedValueOnce(outcome);
  return deleteBackup;
}

const question = (): string => alert.last().message ?? '';

afterEach(() => {
  jest.restoreAllMocks();
  delete globalThis.__nordbriseWalloryDataLock;
  delete globalThis.__nordbriseWalloryLiveDatabase;
  delete globalThis.__nordbriseHeimroStuckCheck;
});

describe('the question before a delete', () => {
  it('names date, size, that it is for good and what stays; "Abbrechen" deletes nothing', async () => {
    const kept = keptBackupsOf([SECOND, FIRST], { furtherCopies: [COPY] });
    const { deleteBackup, keptBackups } = await openWith([kept]);

    await press(DELETE_FIRST);

    expect(alert.last().title).toBe('Backup löschen?');
    expect(alert.last().buttons.map(({ text, style }) => [text, style])).toEqual([
      ['Abbrechen', 'cancel'],
      [DELETE, 'destructive'],
    ]);
    expect(question()).toContain(`Backup vom ${FIRST_MOMENT}. Größe: 13 MB.`);
    expect(question()).toContain(FOR_GOOD);
    expect(question()).toContain('1 weiteres Backup bleibt auf diesem Gerät.');
    expect(question()).toContain(
      '1 weitere Kopie, die Heimro nicht prüfen kann, bleibt auf diesem Gerät.',
    );
    expect(question()).toContain(HOLDS_DELETED);
    expect(question()).not.toContain('Achtung');
    await alert.press('Abbrechen');
    await press(DELETE_FIRST);
    await alert.dismiss();
    await settle();
    expect(deleteBackup).not.toHaveBeenCalled();
    expect(keptBackups).toHaveBeenCalledTimes(1);
    expect(isDisabled(DELETE_FIRST)).toEqual({ disabled: false });
  });

  it('says so if nothing of the list stays, and what is not counted', async () => {
    await openWith([keptBackupsOf([{ ...FIRST, sizeInBytes: null }])]);

    await press(DELETE_FIRST);

    expect(question()).toContain('Größe unbekannt.');
    expect(question()).toContain('Danach zeigt diese Liste kein Backup und keine Kopie mehr.');
    expect(question()).toContain(
      'Sicherheits-Backups, beiseitegelegte Daten und Kopien aus der Zeit vor einer Wiederherstellung sind nicht mitgezählt.',
    );
    expect(question()).not.toMatch(/weiteres? /);
  });

  it('says that hidden copies may stay, and gives no wrong number', async () => {
    await openWith([keptBackupsOf([FIRST], { mayHideCopies: true })]);

    await press(DELETE_FIRST);

    expect(question()).toContain('Vielleicht liegen dort noch mehr');
    expect(question()).not.toContain('Danach zeigt diese Liste kein');
  });

  it.each([
    [['may-hold-missing-files'], [LAST_COPY], [OTHER_DATA]],
    [['from-other-data'], [OTHER_DATA, NOWHERE_ELSE], [LAST_COPY]],
    [['origin-unconfirmed'], [OTHER_DATA, NOWHERE_ELSE], [LAST_COPY]],
    [['may-hold-missing-files', 'from-other-data'], [LAST_COPY, OTHER_DATA, NOWHERE_ELSE], []],
  ] as const)('warns for a protected one with %s', async (keepReasons, said, notSaid) => {
    await openWith([keptBackupsOf([{ ...FIRST, keepReasons }])]);

    await press(DELETE_FIRST);

    for (const text of said) expect(question()).toContain(text);
    for (const text of notSaid) expect(question()).not.toContain(text);
    expect(question()).toContain(SHARE_FIRST_ADVICE);
  });

  // #692
  it('warns the same for one without protection, which the list does not call protected', async () => {
    await openWith([keptBackupsOf([{ ...FIRST, mayHoldMissingFiles: true }, SECOND])]);
    expect(screen.queryByText(/^Bleibt auf diesem Gerät/)).toBeNull();

    await press(DELETE_FIRST);
    expect(question()).toContain(LAST_COPY);
    expect(question()).toContain(SHARE_FIRST_ADVICE);
    expect(question()).not.toContain(OTHER_DATA);
    await alert.press('Abbrechen');

    await press(DELETE_SECOND);
    expect(question()).not.toContain(LAST_COPY);
  });

  // #741: the delete takes both files, and "Teilen" gives only the ZIP.
  it('names a second file that may be a whole backup, and that sharing leaves it out', async () => {
    const second = { mayHoldFinishedPartial: true };
    const backups = [
      { ...SECOND, ...second, shareablePath: null },
      { ...FIRST, ...second },
    ];
    await openWith([keptBackupsOf(backups, { furtherCopies: [{ ...COPY, ...second }] })]);

    await press(DELETE_FIRST);
    expect(question()).toContain(SECOND_FILE);
    expect(question()).toContain(
      `${SHARE_FIRST_ADVICE}. Die zweite Datei ist dabei nicht enthalten.`,
    );
    await alert.press('Abbrechen');

    for (const name of [DELETE_SECOND, DELETE_COPY]) {
      await press(name);
      expect(question()).toContain(SECOND_FILE);
      expect(question()).not.toContain(SHARE_FIRST_ADVICE);
      await alert.press('Abbrechen');
    }
  });

  it('says nothing of a second file where there is none', async () => {
    await openWith([keptBackupsOf([{ ...FIRST, mayHoldMissingFiles: true }])]);

    await press(DELETE_FIRST);

    expect(question()).toContain(SHARE_FIRST_ADVICE);
    expect(question()).not.toMatch(/zweite/i);
  });

  it('shows every warning that says more if a protected one from normal mode leaves one from safe mode', async () => {
    const all = ['may-hold-missing-files', 'from-other-data'] as const;
    const kept = keptBackupsOf([
      { ...SECOND, fromNormalMode: false },
      { ...FIRST, keepReasons: all, shareablePath: null },
    ]);
    await openWith([kept], { isDataOpen: () => false });

    await press(DELETE_FIRST);
    for (const text of [DATA_NOT_OPEN, OTHER_DATA, NOT_ALL_RESTORABLE]) {
      expect(question()).toContain(text);
    }
    // The last copy of everything is that of each photo too, so it is said once (#698).
    expect(question()).not.toContain(LAST_COPY);
    expect(question()).not.toContain(SHARE_FIRST_ADVICE);
    expect(question()).not.toMatch(/abgesichert|sicher wiederherstellen/i);
    await alert.press('Abbrechen');

    await press(DELETE_SECOND);
    expect(question()).not.toContain(NOT_ALL_RESTORABLE);
  });

  it('says that the data is not open once only a restart helps, also with a connection (#702)', async () => {
    const { deleteBackup } = await openWith([keptBackupsOf([FIRST])], {
      isDataOpen: () => true,
      create: () => Promise.resolve({ status: 'restart-required' }),
    });
    await press(CREATE);

    await press(DELETE_FIRST);

    expect(question()).toContain(DATA_NOT_OPEN);
    await alert.press(DELETE);
    await settle();
    expect(deleteBackup.mock.calls[0]?.[0].facts).toMatchObject({ isDataOpen: false });
  });

  it('is another one for a further copy, which the app cannot restore', async () => {
    const { deleteBackup } = await openWith([keptBackupsOf([FIRST], { furtherCopies: [COPY] })]);

    await press(DELETE_COPY);

    expect(alert.last().title).toBe('Kopie löschen?');
    expect(question()).toContain(`Kopie vom ${COPY_MOMENT}. Größe: 2 MB.`);
    expect(question()).toContain('eine Kopie persönlicher Daten');
    expect(question()).toContain(
      'nicht wiederherstellen kann. Vielleicht ist es ein echtes Backup',
    );
    expect(question()).toContain(FOR_GOOD);
    expect(question()).toContain('1 weiteres Backup bleibt');
    await alert.press(DELETE);
    await settle();
    expect(deleteBackup.mock.calls[0]?.[0].facts).toMatchObject({
      takenAt: THIRD_MS,
      kind: 'further-copy',
    });
    expect(screen.getByText(`Kopie vom ${COPY_MOMENT} ist gelöscht.`)).toBeOnTheScreen();
  });

  // An app may still read it after this screen was closed and opened again.
  it('names a running transfer for each one that can be shared, also on a new screen', async () => {
    const kept = keptBackupsOf([{ ...SECOND, shareablePath: null }, FIRST]);
    const { unmount } = await openWith([kept]);
    await press(SHARE_FIRST);
    await unmount();
    await openWith([kept]);

    await press(DELETE_FIRST);
    expect(question()).toContain(WAIT_FOR_ARRIVAL);
    await alert.press('Abbrechen');
    await press(DELETE_SECOND);
    expect(question()).not.toContain(WAIT_FOR_ARRIVAL);
  });
});

describe('the delete', () => {
  it('passes the shown lists, reads again, and drops the message about the new backup', async () => {
    const before = keptBackupsOf([SECOND, FIRST], { furtherCopies: [COPY] });
    const { deleteBackup, keptBackups } = await openWith([before, before, keptBackupsOf([SECOND])]);
    await press(CREATE);
    expect(screen.getByText('Backup erstellt und geprüft')).toBeOnTheScreen();

    await confirmDelete(DELETE_FIRST);

    expect(deleteBackup).toHaveBeenCalledTimes(1);
    expect(deleteBackup.mock.calls[0]?.[0]).toMatchObject({
      facts: { takenAt: FIRST_MS, kind: 'backup' },
      shown: { backups: [SECOND_MS, FIRST_MS], furtherCopies: [THIRD_MS] },
    });
    expect(keptBackups).toHaveBeenCalledTimes(3);
    expect(screen.getByText(`Backup vom ${FIRST_MOMENT} ist gelöscht.`)).toBeOnTheScreen();
    expect(noButton(DELETE_FIRST)).toBeNull();
    // It named the deleted one as still there.
    expect(screen.queryByText('Backup erstellt und geprüft')).toBeNull();
    await press(CREATE);
    expect(screen.queryByText(/ist gelöscht[.]$/)).toBeNull();
  });

  it('says it waits and lets nothing else begin, no second tap either', async () => {
    const outcome = deferred<LiveBackupDeletion>();
    const deleteBackup = jest.fn(() => outcome.promise);
    const kept = keptBackupsOf([SECOND, FIRST], { furtherCopies: [COPY] });
    await openWith([kept], { deleteBackup });
    await press(CREATE);

    await confirmDelete(DELETE_FIRST);

    expect(screen.getByText(WAITING)).toBeOnTheScreen();
    for (const { props } of screen.getAllByRole('button')) {
      expect(props.accessibilityState).toEqual({ disabled: true });
    }
    await press(DELETE_SECOND);
    expect(alert.shown()).toHaveLength(1);
    outcome.resolve(GONE);
    await settle();
    expect(screen.queryByText(WAITING)).toBeNull();
    expect(isDisabled(CREATE)).toEqual({ disabled: false });
  });

  it('asks only once for two taps in a row', async () => {
    const { deleteBackup } = await openWith([keptBackupsOf([SECOND, FIRST])]);
    const [first, second] = [button(DELETE_FIRST), button(DELETE_SECOND)];

    await act(() => {
      void fireEvent.press(first);
      void fireEvent.press(second);
    });

    expect(alert.shown()).toHaveLength(1);
    await alert.press(DELETE);
    await settle();
    expect(deleteBackup).toHaveBeenCalledTimes(1);
  });

  it('is not possible while a backup is created or shared', async () => {
    const outcome = deferred<CreateBackupOutcome>();
    const dialog = deferred<void>();
    await openWith([keptBackupsOf([FIRST])], {
      create: () => outcome.promise,
      share: () => dialog.promise,
    });

    await press(CREATE);
    expect(isDisabled(DELETE_FIRST)).toEqual({ disabled: true });
    outcome.resolve({ status: 'cancelled' });
    await settle();
    await press(SHARE_FIRST);
    expect(isDisabled(DELETE_FIRST)).toEqual({ disabled: true });
    await press(DELETE_FIRST);
    expect(alert.shown()).toHaveLength(0);
    dialog.resolve();
    await settle();
    expect(isDisabled(DELETE_FIRST)).toEqual({ disabled: false });
  });

  it('deletes nothing if a share began behind the question', async () => {
    const dialog = deferred<void>();
    const { deleteBackup } = await openWith([keptBackupsOf([FIRST])], {
      share: () => dialog.promise,
    });
    await press(DELETE_FIRST);
    await press(SHARE_FIRST);

    await alert.press(DELETE);
    await settle();

    expect(deleteBackup).not.toHaveBeenCalled();
    expect(screen.getByText(CHANGED)).toBeOnTheScreen();
  });

  it('is called off when the user leaves the screen, and can be tried again', async () => {
    const deleteBackup = jest
      .fn<BackupService['deleteBackup']>()
      .mockReturnValueOnce(new Promise(() => undefined))
      .mockResolvedValue(GONE);
    await openWith([keptBackupsOf([FIRST])], { deleteBackup });
    await confirmDelete(DELETE_FIRST);
    const signal = deleteBackup.mock.calls[0]?.[0].signal;
    expect(signal).toEqual({ aborted: false });

    await blur();
    await refocus();
    await settle();

    expect(signal).toEqual({ aborted: true });
    expect(screen.getByText(NOTHING)).toBeOnTheScreen();
    expect(screen.getByText(/^Diese Seite wurde verlassen, bevor/)).toBeOnTheScreen();
    await confirmDelete(DELETE_FIRST);
    expect(screen.getByText(/ist gelöscht[.]$/)).toBeOnTheScreen();
  });

  it('does not begin if the user left while the question was open', async () => {
    const { deleteBackup } = await openWith([keptBackupsOf([FIRST])]);
    await press(DELETE_FIRST);
    await blur();
    await alert.press(DELETE);
    await settle();

    expect(deleteBackup).not.toHaveBeenCalled();
  });

  it('changes nothing once the screen is closed', async () => {
    const outcome = deferred<LiveBackupDeletion>();
    const { keptBackups, unmount } = await openWith([keptBackupsOf([FIRST])], {
      deleteBackup: () => outcome.promise,
    });
    await confirmDelete(DELETE_FIRST);
    await unmount();
    outcome.resolve(GONE);
    await settle();

    expect(keptBackups).toHaveBeenCalledTimes(1);
  });

  it.each<[LiveBackupDeletion['status'], RegExp]>([
    ['reload', CHANGED],
    [
      'restart-required',
      /^Vielleicht ist eine Wiederherstellung noch nicht.*Heimro ganz schließen/,
    ],
    ['check-stuck', /^Ein Backup oder eine Wiederherstellung reagiert.*Heimro ganz schließen/],
  ])('says why nothing was deleted and reads again: %s', async (status, text) => {
    const { keptBackups } = await openWith([keptBackupsOf([FIRST]), keptBackupsOf([SECOND])], {
      deleteBackup: deleting({ status } as LiveBackupDeletion),
    });

    await confirmDelete(DELETE_FIRST);

    expect(screen.getByText(NOTHING)).toBeOnTheScreen();
    expect(screen.getByText(text)).toBeOnTheScreen();
    expect(screen.queryByText(/deinstallier/i)).toBeNull();
    expect(noButton(RETRY)).toBeNull();
    expect(keptBackups).toHaveBeenCalledTimes(2);
    expect(button(DELETE_SECOND)).toBeOnTheScreen();
  });

  it('says that foreign entries stay in the folder', async () => {
    await openWith([keptBackupsOf([FIRST]), keptBackupsOf([])], {
      deleteBackup: deleting({ status: 'done', remains: 'refused-entries' }),
    });

    await confirmDelete(DELETE_FIRST);

    expect(screen.getByText(/ist gelöscht[.]$/)).toBeOnTheScreen();
    expect(screen.getByText(/das nicht von Heimro stammt/)).toBeOnTheScreen();
  });
});

describe('a delete that failed', () => {
  const LAST_RESORT =
    /letzte Ausweg: Dabei werden auch alle Daten in Heimro und alle Backups auf diesem Gerät endgültig gelöscht[.] Vorher unbedingt ein neues Backup teilen/;
  const NOT_LISTED = /^In der Liste steht es jetzt nicht mehr/;

  it('can be repeated while the entry is there; only a second failure names the last way', async () => {
    const deleteBackup = deleting(ZIP_LEFT, ZIP_LEFT, GONE);
    await openWith([keptBackupsOf([FIRST])], { deleteBackup });

    await confirmDelete(DELETE_FIRST);
    expect(screen.getByText(FAILED)).toBeOnTheScreen();
    expect(screen.queryByText(/deinstallier/i)).toBeNull();
    await press(RETRY);
    expect(screen.getByText(LAST_RESORT)).toBeOnTheScreen();
    await press(RETRY);

    // The question is not asked again: it is the same delete.
    expect(alert.shown()).toHaveLength(1);
    const requests = deleteBackup.mock.calls.map(([{ facts, shown }]) => ({ facts, shown }));
    expect(requests).toHaveLength(3);
    expect(requests[1]).toEqual(requests[0]);
    expect(screen.getByText(/ist gelöscht[.]$/)).toBeOnTheScreen();
    expect(screen.queryByText(LAST_RESORT)).toBeNull();
  });

  it('never advises to delete the app while the data is not open', async () => {
    await openWith([keptBackupsOf([FIRST])], {
      deleteBackup: deleting(ZIP_LEFT, ZIP_LEFT),
      isDataOpen: () => false,
    });
    await confirmDelete(DELETE_FIRST);
    await press(RETRY);

    expect(screen.queryByText(/deinstallier/i)).toBeNull();
    expect(screen.getByText(/Bleibt es dabei, den Support kontaktieren[.]$/)).toBeOnTheScreen();
  });

  it('is not offered again once the entry is gone', async () => {
    await openWith([keptBackupsOf([FIRST]), keptBackupsOf([])], {
      deleteBackup: deleting(ZIP_LEFT),
    });

    await confirmDelete(DELETE_FIRST);

    expect(screen.getByText(NOT_LISTED)).toBeOnTheScreen();
    expect(noButton(RETRY)).toBeNull();
  });

  it.each<[string, KeptManualBackups]>([
    ['nothing could be read', { status: 'unreadable' }],
    ['some may be hidden', keptBackupsOf([], { mayHideCopies: true })],
  ])('does not claim that it is gone if %s', async (_case, after) => {
    await openWith([keptBackupsOf([FIRST]), after], { deleteBackup: deleting(ZIP_LEFT) });

    await confirmDelete(DELETE_FIRST);

    expect(screen.getByText(FAILED)).toBeOnTheScreen();
    expect(screen.queryByText(NOT_LISTED)).toBeNull();
    // Only that of the list, which reads it again.
    expect(screen.getAllByRole('button', { name: RETRY })).toHaveLength(1);
  });

  it('is not repeated for an entry that is a further copy by now', async () => {
    const furtherCopies = [{ takenAt: FIRST_MS, sizeInBytes: 1 }];
    await openWith([keptBackupsOf([FIRST]), keptBackupsOf([], { furtherCopies })], {
      deleteBackup: deleting(ZIP_LEFT),
    });

    await confirmDelete(DELETE_FIRST);

    expect(noButton(RETRY)).toBeNull();
    expect(screen.queryByText(NOT_LISTED)).toBeNull();
  });

  it('counts as failed if the delete threw, and keeps the warnings of markers it took', async () => {
    const marked = { ...FIRST, keepReasons: ['may-hold-missing-files'] as const };
    await openWith([keptBackupsOf([marked]), keptBackupsOf([FIRST])], {
      deleteBackup: () => Promise.reject(new Error('test: a bug')),
    });
    await confirmDelete(DELETE_FIRST);
    expect(screen.getByText(FAILED)).toBeOnTheScreen();
    expect(screen.queryByText(/a bug/)).toBeNull();

    await press(DELETE_FIRST);

    expect(question()).toContain(LAST_COPY);
  });
});

describe('over the files on the device (ADR-0034 §7)', () => {
  const inFolder = (takenAt: number, name: string): string => `${MANUAL}/${takenAt}/${name}`;
  const entriesOf = (files: FakeLeftoverFiles): readonly string[] =>
    files.entries().filter((entry) => entry.startsWith('backups/manual/') && entry !== MANUAL);

  /** The first backup from normal mode, the second from safe mode. */
  function twoBackups(): FakeLeftoverFiles {
    const files = createFakeLeftoverFiles();
    files.addFile(zipOf(FIRST_MS), storedZip());
    files.addFile(inFolder(FIRST_MS, 'normal-mode.mark'));
    files.addFile(zipOf(SECOND_MS), storedZip());
    return files;
  }

  function addCopy(files: FakeLeftoverFiles): void {
    files.addFile(zipOf(THIRD_MS), storedZip());
    files.addLink(inFolder(THIRD_MS, 'normal-mode.mark'));
  }

  /** Opens the screen with the real list and the real delete over `files`. */
  async function openOver(files: FakeLeftoverFiles) {
    const { openForReading } = fakeMarkerFiles(files);
    const { documentDirectory, kind, list, readEnd, size } = files;
    jest.mocked(createExpoLeftoverFiles).mockReturnValue(files);
    jest.mocked(isLiveDataOpen).mockReturnValue(true);
    jest.mocked(keptLiveManualBackups).mockImplementation(() =>
      readKeptManualBackups({
        files: { documentDirectory, kind, list, readEnd, size, openForReading },
        currentOrigin: null,
        missingFiles: 'unknown',
        nextBackupMode: 'safe',
        report: () => undefined,
      }),
    );
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    holdDatabase(failedStart('unexpected'));
    await open({
      keptBackups: keptLiveManualBackups,
      isDataOpen: isLiveDataOpen,
      deleteBackup: deleteLiveManualBackup,
    });
  }

  it('deletes the chosen backup and never the other one or a further copy', async () => {
    const files = twoBackups();
    addCopy(files);
    await openOver(files);

    await press(DELETE_FIRST);
    expect(question()).toContain(NOT_ALL_RESTORABLE);
    await alert.press(DELETE);
    await settle();

    expect(noButton(DELETE_FIRST)).toBeNull();
    expect(button(DELETE_SECOND)).toBeOnTheScreen();
    expect(button(DELETE_COPY)).toBeOnTheScreen();
    expect(files.bytesOf(zipOf(FIRST_MS))).toBeUndefined();
    expect(files.bytesOf(zipOf(SECOND_MS))).toEqual(storedZip());
    expect(files.bytesOf(zipOf(THIRD_MS))).toEqual(storedZip());
  });

  it('warns before the only intact backup next to one that was cut short', async () => {
    const files = twoBackups();
    files.addFile(zipOf(SECOND_MS), cutShortZip());
    await openOver(files);

    await press(DELETE_FIRST);

    expect(question()).toContain('1 weiteres Backup bleibt auf diesem Gerät.');
    expect(question()).toContain(NONE_READABLE);
    expect(question()).toContain(SHARE_FIRST_ADVICE);
  });

  it("the user's choice holds: a marker that cannot be judged costs the kept one nothing", async () => {
    const files = twoBackups();
    await openOver(files);
    await press(DELETE_SECOND);
    files.failOn('kind', inFolder(FIRST_MS, 'normal-mode.mark'));
    await alert.press(DELETE);
    await settle();

    expect(files.bytesOf(zipOf(FIRST_MS))).toEqual(storedZip());
    expect(files.bytesOf(zipOf(SECOND_MS))).toBeUndefined();
  });

  it('deletes only the chosen one if the folders cannot be judged by then', async () => {
    const files = twoBackups();
    addCopy(files);
    await openOver(files);
    await press(DELETE_SECOND);
    files.failOn('list', MANUAL);
    await alert.press(DELETE);
    await settle();

    expect(screen.getByText('Backups nicht gelesen')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: /löschen$/ })).toBeNull();
    expect(files.bytesOf(zipOf(SECOND_MS))).toBeUndefined();
    expect(files.bytesOf(zipOf(FIRST_MS))).toEqual(storedZip());
    expect(files.bytesOf(zipOf(THIRD_MS))).toEqual(storedZip());
  });

  it('reads again and deletes no further copy that is a real backup by then', async () => {
    const files = twoBackups();
    files.addFile(zipOf(THIRD_MS), storedZip());
    const marker = inFolder(THIRD_MS, 'normal-mode.mark');
    files.failOn('kind', marker);
    await openOver(files);
    await press(DELETE_COPY);
    files.recover('kind', marker);
    await alert.press(DELETE);
    await settle();

    expect(screen.getByText(CHANGED)).toBeOnTheScreen();
    expect(button(`Backup vom ${COPY_MOMENT} löschen`)).toBeOnTheScreen();
    expect(files.bytesOf(zipOf(THIRD_MS))).toEqual(storedZip());
  });

  it('clears a further copy and leaves the link in it and a linked folder', async () => {
    const files = twoBackups();
    addCopy(files);
    files.addLink(`${MANUAL}/4000`);
    await openOver(files);

    await confirmDelete(DELETE_COPY);

    expect(screen.getByText(/das nicht von Heimro stammt/)).toBeOnTheScreen();
    expect(noButton(DELETE_COPY)).toBeNull();
    expect(files.bytesOf(zipOf(THIRD_MS))).toBeUndefined();
    expect(entriesOf(files)).toContain(`backups/manual/${THIRD_MS}/normal-mode.mark`);
    expect(entriesOf(files)).toContain('backups/manual/4000');
    expect(files.bytesOf(zipOf(FIRST_MS))).toEqual(storedZip());
  });

  // ADR-0054, addendum point 4: a new backup could not check or protect these.
  it('deletes one whose keep.mark cannot be checked, and one whose ZIP cannot be read', async () => {
    const files = twoBackups();
    files.failOn('kind', inFolder(FIRST_MS, 'keep.mark'));
    files.failOn('readEnd', zipOf(SECOND_MS));
    await openOver(files);

    await press(DELETE_FIRST);
    expect(question()).toContain(LAST_COPY);
    await alert.press(DELETE);
    await settle();
    await confirmDelete(DELETE_SECOND);

    expect(files.bytesOf(zipOf(FIRST_MS))).toBeUndefined();
    expect(files.bytesOf(zipOf(SECOND_MS))).toBeUndefined();
    expect(
      screen.getByText('Auf diesem Gerät liegt kein selbst erstelltes Backup.'),
    ).toBeOnTheScreen();
  });

  /** Holds the app's data lock, as a backup of an earlier screen does until its cancel arrives. */
  function holdLock(): () => void {
    const earlier = deferred<void>();
    void appDataLock().runExclusive(() => earlier.promise, { blocksWrites: false });
    return () => earlier.resolve();
  }

  it.each<[string, (files: FakeLeftoverFiles) => void]>([
    ['protected the chosen one', (files) => files.addFile(inFolder(FIRST_MS, 'keep.mark'))],
    ['took the copy that was to stay', (files) => files.removeDirectory(`${MANUAL}/${SECOND_MS}`)],
    ['left the other one cut short', (files) => files.addFile(zipOf(SECOND_MS), cutShortZip())],
    // So nobody can tell whether the backup protected it.
    ['ended as it became unreadable', (files) => files.failOn('list', `${MANUAL}/${FIRST_MS}`)],
  ])('deletes nothing if the backup it waited for %s', async (_case, change) => {
    const files = twoBackups();
    await openOver(files);
    const release = holdLock();
    await confirmDelete(DELETE_FIRST);
    expect(screen.getByText(WAITING)).toBeOnTheScreen();

    change(files);
    release();
    await settle();

    expect(screen.getByText(CHANGED)).toBeOnTheScreen();
    expect(files.bytesOf(zipOf(FIRST_MS))).toEqual(storedZip());
  });

  it('tells of a backup or restore that hangs instead of waiting without end', async () => {
    const files = twoBackups();
    await openOver(files);
    holdLock();
    await confirmDelete(DELETE_FIRST);
    await act(() => markCheckStuck());
    await settle();

    expect(screen.getByText(/reagiert nicht mehr[.] Bis zum Neustart/)).toBeOnTheScreen();
    expect(files.bytesOf(zipOf(FIRST_MS))).toEqual(storedZip());
  });

  it('retries after a failure and keeps the ZIP in the list meanwhile', async () => {
    const files = twoBackups();
    files.failOn('removeDirectory', `${MANUAL}/${FIRST_MS}`);
    files.addFile(inFolder(FIRST_MS, 'other.zip.partial'), cutShortZip());
    await openOver(files);
    await confirmDelete(DELETE_FIRST);
    expect(screen.getByText(FAILED)).toBeOnTheScreen();
    expect(button(DELETE_FIRST)).toBeOnTheScreen();

    files.recover('removeDirectory', `${MANUAL}/${FIRST_MS}`);
    await press(RETRY);

    expect(files.bytesOf(zipOf(FIRST_MS))).toBeUndefined();
    expect(files.bytesOf(zipOf(SECOND_MS))).toEqual(storedZip());
  });
});
