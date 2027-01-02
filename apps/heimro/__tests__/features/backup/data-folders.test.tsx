// The list of the data folders set aside on the backup screen (#515): what each entry says and offers, and
// deleting one with its questions. The last part runs the real list and the real delete over a fake file
// tree. What goes here can be the only copy, so most tests check what stays. Synthetic data only.
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Alert } from 'react-native';

import { BackupScreen } from '../../../features/backup/backup-screen';
import type { BackupService } from '../../../features/backup/use-backup';
import { de } from '../../../i18n/de';
import { loadStoredFileStat } from '../../../modules/stored-file-stat';
import type { DataFoldersAside } from '../../../services/backup/data-folders-aside';
import { appDataLock } from '../../../services/backup/data-lock';
import {
  deleteLiveDataFolderAside,
  type LiveDataFolderDeletion,
} from '../../../services/backup/expo-data-folder-aside-deletion';
import { liveDataFoldersAside } from '../../../services/backup/expo-data-folders-aside';
import {
  isLiveDataOpen,
  keptLiveManualBackups,
} from '../../../services/backup/expo-kept-manual-backups';
import { liveSafetyBackups } from '../../../services/backup/expo-safety-backup-list';
import { runLeftoverCleanup } from '../../../services/backup/leftover-cleanup';
import type { NoBackupReason } from '../../../services/backup/manual-backup';
import { holdDatabase } from '../../../services/database/live-database-slot';
import { spyOnAlert, type AlertSpy } from '../../../test-support/alert-spy';
import { dataFoldersOf, type DataFolderInput } from '../../../test-support/data-folders';
import { failedStart } from '../../../test-support/failed-start';
import { createFakeFileTree, type FakeFileTree } from '../../../test-support/fake-file-tree';
import { blur, refocus } from '../../../test-support/fake-focus';
import { keptBackupsOf } from '../../../test-support/kept-backups';
import { NO_RESTORE } from '../../../test-support/no-restore-service';
import { safetyBackupsOf } from '../../../test-support/safety-backups';

jest.mock('expo-router', () => ({
  router: { push: jest.fn() },
  useFocusEffect: jest.requireActual<typeof import('../../../test-support/fake-focus')>(
    '../../../test-support/fake-focus',
  ).fakeUseFocusEffect,
}));
jest.mock('expo-file-system', () => ({
  ...jest.requireActual<typeof import('expo-file-system')>('expo-file-system'),
  Paths: { document: { uri: 'file:///fake/Documents/' } },
}));
jest.mock('../../../services/backup/expo-kept-manual-backups', () => ({
  keptLiveManualBackups: jest.fn(),
  isLiveDataOpen: jest.fn(),
}));
jest.mock('../../../services/backup/expo-safety-backup-list', () => ({
  liveSafetyBackups: jest.fn(),
}));
jest.mock('../../../services/backup/leftover-cleanup', () => ({
  ...jest.requireActual<typeof import('../../../services/backup/leftover-cleanup')>(
    '../../../services/backup/leftover-cleanup',
  ),
  runLeftoverCleanup: jest.fn(),
}));
jest.mock('../../../modules/stored-file-stat', () => ({ loadStoredFileStat: jest.fn() }));

/** 2026-12-01 and 2026-12-02, 09:05 on the device. */
const FIRST_MS = new Date(2026, 11, 1, 9, 5).getTime();
const SECOND_MS = new Date(2026, 11, 2, 9, 5).getTime();
const FIRST_MOMENT = 'Dienstag, 1. Dezember 2026, 09:05 Uhr';
const SECOND_MOMENT = 'Mittwoch, 2. Dezember 2026, 09:05 Uhr';

const FOLDER: DataFolderInput = { deletableName: `data.damaged-${SECOND_MS}` };
const UNREAD: DataFolderInput = { deletableName: `data.damaged-${FIRST_MS}-unread` };
const UNUSED: DataFolderInput = { deletableName: `data.damaged-${FIRST_MS}-unused` };
const STUCK: DataFolderInput = { deletableName: null };
const SAFETY = { backup: 'safety', date: { kind: 'data-from', at: FIRST_MS } } as const;
const MANUAL = { takenAt: SECOND_MS, shareablePath: '/manual.zip' };

const FOLDER_NAME = `Ältere oder andere Daten, beiseitegelegt am ${SECOND_MOMENT}`;
const UNREAD_NAME = `Ältere oder andere Daten, beiseitegelegt am ${FIRST_MOMENT}`;
const UNUSED_NAME = `Unbenutztes Backup aus einer unterbrochenen Wiederherstellung, beiseitegelegt am ${FIRST_MOMENT}`;
const STUCK_NAME = 'Ältere oder andere Daten, noch nicht beiseitegelegt';
const TITLE = 'Ältere und andere beiseitegelegte Daten';
const DELETE_FOLDER = `${FOLDER_NAME} löschen`;
const DELETE_UNREAD = `${UNREAD_NAME} löschen`;
const DELETE_UNUSED = `${UNUSED_NAME} löschen`;
const DELETE_SAFETY = `Sicherheits-Backup vom ${FIRST_MOMENT} löschen`;
const DELETE_MANUAL = `Backup vom ${SECOND_MOMENT} löschen`;
const CREATE = 'Backup erstellen';
const RETRY = 'Erneut versuchen';
const DELETE = 'Löschen';
const ANYWAY = 'Trotzdem löschen';

const NEWER_NOTE = /^Darin können neuere Einträge stehen, die in Heimro fehlen/;
const NEWER = 'Darin können neuere Einträge stehen';
const ONLY_COPY = 'Vielleicht ist das die einzige Kopie dieser Daten';
const NOT_AGE = 'nicht der Zeitpunkt, von dem die Daten darin sind';
const WAITING = /^Heimro löscht, sobald kein anderer Vorgang mehr läuft/;
const NOTHING = 'Nichts gelöscht';
const CHANGED = /^Was in der Nachfrage stand, stimmt nicht mehr/;
const FAILED = /^Heimro konnte das nicht vollständig löschen: /;
const UNREADABLE_TITLE = 'Beiseitegelegte Daten nicht gelesen';
const LATER = /Bleibt es dabei, den Support kontaktieren[.]$/;

const GONE = { status: 'done', remains: 'nothing' } as const;
const FOLDER_LEFT = { status: 'done', remains: 'folder' } as const;
const CONFIRM = { status: 'confirm-without-data' } as const;

const button = (name: string) => screen.getByRole('button', { name });
const noButton = (name: string) => screen.queryByRole('button', { name });
const isDisabled = (name: string): unknown => button(name).props.accessibilityState.disabled;

/** Runs timers of 0 ms and promises until the flow waits for something else. */
async function settle(): Promise<void> {
  await act(async () => {
    for (let round = 0; round < 6; round += 1) {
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

async function answer(label: string): Promise<void> {
  await alert.press(label);
  await settle();
}

/** Presses `name` and answers the first question with "Löschen". */
async function confirmDelete(name: string): Promise<void> {
  await press(name);
  await answer(DELETE);
}

const question = (): string => alert.last().message ?? '';

/** Opens the screen; the reads of the list give `results` in turn, then the last one again. */
async function open(
  results: readonly DataFoldersAside[],
  overrides: Partial<BackupService> = {},
  outcomes: readonly LiveDataFolderDeletion[] = [],
) {
  alert = spyOnAlert();
  const dataFoldersAside = jest.fn<BackupService['dataFoldersAside']>();
  for (const result of results.slice(0, -1)) dataFoldersAside.mockResolvedValueOnce(result);
  dataFoldersAside.mockResolvedValue(results.at(-1) ?? dataFoldersOf([]));
  const deleteDataFolderAside = jest.fn<BackupService['deleteDataFolderAside']>();
  for (const outcome of outcomes) deleteDataFolderAside.mockResolvedValueOnce(outcome);
  const keptBackups = jest.fn<BackupService['keptBackups']>().mockResolvedValue(keptBackupsOf([]));
  const safetyBackups = jest
    .fn<BackupService['safetyBackups']>()
    .mockResolvedValue(safetyBackupsOf([]));
  const service: BackupService = {
    noBackupReason: () => null,
    create: () => Promise.resolve({ status: 'cancelled' }),
    share: () => Promise.resolve(),
    keptBackups,
    isDataOpen: () => true,
    deleteBackup: () => Promise.reject(new Error('test: no delete of a manual backup expected')),
    safetyBackups,
    deleteSafetyBackup: () => Promise.reject(new Error('test: no safety backup expected')),
    dataFoldersAside,
    deleteDataFolderAside,
    finishedSafetyBackups: () => [],
    copySafetyBackup: () => Promise.reject(new Error('test: no copy expected')),
    shareSafetyBackupCopy: () => Promise.resolve(),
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
  return { dataFoldersAside, deleteDataFolderAside, keptBackups, safetyBackups, unmount };
}

/** Both other lists with one entry each. */
const WITH_BACKUPS: Partial<BackupService> = {
  keptBackups: () => Promise.resolve(keptBackupsOf([MANUAL])),
  safetyBackups: () => Promise.resolve(safetyBackupsOf([SAFETY])),
};

afterEach(() => {
  jest.restoreAllMocks();
  delete globalThis.__nordbriseWalloryDataLock;
  delete globalThis.__nordbriseWalloryLiveDatabase;
  delete globalThis.__nordbriseHeimroStuckCheck;
});

describe('the list', () => {
  it('shows each with date, size and delete, but no name of a folder nor "beschädigt"', async () => {
    await open([
      dataFoldersOf([
        FOLDER,
        { ...UNREAD, sizeIsMinimum: true },
        { ...UNUSED, sizeInBytes: null },
        STUCK,
      ]),
    ]);

    expect(screen.getByRole('header', { name: TITLE })).toBeOnTheScreen();
    for (const name of [FOLDER_NAME, UNREAD_NAME, UNUSED_NAME, STUCK_NAME]) {
      expect(screen.getByText(name)).toBeOnTheScreen();
    }
    for (const name of [DELETE_FOLDER, DELETE_UNREAD, DELETE_UNUSED]) {
      expect(isDisabled(name)).toBe(false);
    }
    expect(screen.getAllByText('Größe: 13 MB')).toHaveLength(2);
    expect(screen.getByText('Größe: mindestens 13 MB')).toBeOnTheScreen();
    expect(screen.getByText('Größe unbekannt')).toBeOnTheScreen();
    // The date is not the age of the data.
    expect(screen.getByText(new RegExp(NOT_AGE))).toBeOnTheScreen();
    expect(screen.queryByText(/data[.]|damaged|unread|beschädigt/)).toBeNull();
  });

  it('shows nothing if there is none', async () => {
    await open([dataFoldersOf([])]);
    expect(screen.queryByText(TITLE)).toBeNull();
  });

  // The words by which other messages send the user here.
  it('has the words of the messages that lead to it', () => {
    const messages = [
      de.repairResult.undoneEntriesAside,
      de.repairResult.undoneNoEarlierDataEntriesAside,
      de.restoreInterrupted['entries-aside'],
      de.restoreInterrupted['earlier-entries-aside'],
    ];
    for (const { message } of messages) {
      expect(message).toContain('in den älteren Daten auf dem Backup-Bildschirm');
    }
    expect(TITLE).toMatch(/^Ältere .*Daten$/);
    for (const name of [FOLDER_NAME, STUCK_NAME]) expect(name).toMatch(/^Ältere .*Daten,/);
    expect(UNUSED_NAME).not.toMatch(/ältere/i);
  });

  it.each<NoBackupReason | null>([
    null,
    'not-opened',
    'storage-full',
    'restart-required',
    'check-stuck',
    'data-folder-unexpected',
    'restore-recovery-failed',
  ])('says in every state that newer entries may be there, also: %s', async (reason) => {
    await open([dataFoldersOf([FOLDER, UNREAD, UNUSED, STUCK])], {
      noBackupReason: () => reason,
      isDataOpen: () => reason === null,
    });

    // Next to every one but the unused backup.
    expect(screen.getAllByText(NEWER_NOTE)).toHaveLength(3);
    expect(screen.getByText(/Heimro hat sie nie benutzt/)).toBeOnTheScreen();
    expect(screen.getByText(/kann die einzige Kopie der Daten sein/)).toBeOnTheScreen();
    expect(isDisabled(DELETE_FOLDER)).toBe(false);
  });

  it('has no delete for a rest under its first name, and says when it is tried again', async () => {
    await open([dataFoldersOf([STUCK, STUCK])]);

    expect(screen.getByText(`${STUCK_NAME} (Nr. 1)`)).toBeOnTheScreen();
    expect(screen.getByText(`${STUCK_NAME} (Nr. 2)`)).toBeOnTheScreen();
    expect(screen.getAllByText(/versucht es beim nächsten Start noch einmal/)).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /löschen$/ })).toBeNull();
    expect(screen.queryByText(new RegExp(NOT_AGE))).toBeNull();
  });

  it('names no date if there is none', async () => {
    const noDate = { setAsideAt: null };
    await open([
      dataFoldersOf([
        { ...FOLDER, ...noDate },
        { ...UNUSED, ...noDate },
      ]),
    ]);
    expect(screen.getAllByText(/Zeitpunkt unbekannt$/)).toHaveLength(2);
    await press('Ältere oder andere Daten, beiseitegelegt, Zeitpunkt unbekannt löschen');
    expect(question()).not.toContain(NOT_AGE);
  });

  it.each([
    ['says so', () => Promise.resolve<DataFoldersAside>({ status: 'unreadable' })],
    ['throws', () => Promise.reject(new Error('test: /secret'))],
  ])('is an error with a retry, never empty, if reading %s', async (_case, first) => {
    const dataFoldersAside = jest
      .fn<BackupService['dataFoldersAside']>()
      .mockImplementationOnce(first)
      .mockImplementationOnce(first)
      .mockResolvedValue(dataFoldersOf([FOLDER]));
    await open([], { dataFoldersAside });

    expect(screen.getByText(UNREADABLE_TITLE)).toBeOnTheScreen();
    expect(screen.queryByText(LATER)).toBeNull();
    await press(RETRY);
    expect(screen.getByText(LATER)).toBeOnTheScreen();
    await press(RETRY);

    expect(screen.queryByText(UNREADABLE_TITLE)).toBeNull();
    expect(button(DELETE_FOLDER)).toBeOnTheScreen();
  });

  it('is read again after a backup and when the user comes back', async () => {
    const { dataFoldersAside } = await open([dataFoldersOf([]), dataFoldersOf([FOLDER])]);
    await press(CREATE);
    expect(button(DELETE_FOLDER)).toBeOnTheScreen();
    await blur();
    await refocus();
    await settle();
    expect(dataFoldersAside).toHaveBeenCalledTimes(3);
  });
});

it('counts what all three lists show in the privacy text, also after a new read (#292)', async () => {
  await open([dataFoldersOf([FOLDER, UNREAD]), dataFoldersOf([FOLDER])], WITH_BACKUPS);
  expect(screen.getByText('1 selbst erstelltes Backup')).toBeOnTheScreen();
  expect(screen.getByText('1 Sicherheits-Backup')).toBeOnTheScreen();
  expect(screen.getByText('2 Einträge mit beiseitegelegten Daten')).toBeOnTheScreen();

  await blur();
  await refocus();
  await settle();

  expect(screen.getByText('1 Eintrag mit beiseitegelegten Daten')).toBeOnTheScreen();
});

describe('the question before a delete', () => {
  it('names the entry, both warnings and what stays; "Abbrechen" deletes nothing', async () => {
    const { deleteDataFolderAside } = await open([dataFoldersOf([FOLDER, UNREAD, UNUSED, STUCK])], {
      ...WITH_BACKUPS,
      keptBackups: () =>
        Promise.resolve(
          keptBackupsOf([MANUAL], { furtherCopies: [{ takenAt: 1, sizeInBytes: 1 }] }),
        ),
    });

    await press(DELETE_FOLDER);

    expect(alert.last().title).toBe('Beiseitegelegte Daten löschen?');
    expect(alert.last().buttons.map(({ text, style }) => [text, style])).toEqual([
      ['Abbrechen', 'cancel'],
      [DELETE, 'destructive'],
    ]);
    for (const text of [
      `${FOLDER_NAME}. Größe: 13 MB.`,
      NOT_AGE,
      NEWER,
      ONLY_COPY,
      'das Sicherheits-Backup vielleicht noch nicht dauerhaft gespeichert',
      'Das Löschen lässt sich nicht rückgängig machen',
      '2 weitere Einträge mit beiseitegelegten Daten bleiben auf diesem Gerät.',
      '1 unbenutztes Backup aus einer unterbrochenen Wiederherstellung bleibt auf diesem Gerät.',
      '1 weiteres Sicherheits-Backup bleibt auf diesem Gerät.',
      '1 selbst erstelltes Backup bleibt auf diesem Gerät.',
      '1 weitere Kopie, die Heimro nicht prüfen kann, bleibt auf diesem Gerät.',
      'Ob darin dieselben Daten stehen, kann Heimro nicht sagen.',
      'Kopien aus der Zeit vor einer Wiederherstellung und das Sicherheits-Backup einer unterbrochenen Wiederherstellung sind nicht mitgezählt.',
    ]) {
      expect(question()).toContain(text);
    }
    expect(question()).not.toMatch(/data[.]|damaged|beschädigt|nicht geöffnet|fehlerfrei lesen/);
    await answer('Abbrechen');
    await press(DELETE_FOLDER);
    await alert.dismiss();
    await settle();
    expect(deleteDataFolderAside).not.toHaveBeenCalled();
    expect(isDisabled(DELETE_FOLDER)).toBe(false);
  });

  it.each([
    [DELETE_FOLDER, true],
    [DELETE_UNREAD, true],
    [DELETE_UNUSED, false],
  ])('says in every state that it may be the only copy: %s', async (name, mayBeNewer) => {
    for (const isDataOpen of [true, false]) {
      const { unmount } = await open([dataFoldersOf([FOLDER, UNREAD, UNUSED])], {
        noBackupReason: () => (isDataOpen ? null : 'data-folder-unexpected'),
        isDataOpen: () => isDataOpen,
      });
      await press(name);
      expect(question()).toContain(ONLY_COPY);
      expect(question().includes(NEWER)).toBe(mayBeNewer);
      expect(question().includes('Heimro hat die Daten gerade nicht geöffnet')).toBe(!isDataOpen);
      // Only folders stay.
      expect(question()).toContain('ist kein Backup, das Heimro gerade fehlerfrei lesen kann');
      expect(alert.last().title).toBe(
        mayBeNewer ? 'Beiseitegelegte Daten löschen?' : 'Unbenutztes Backup löschen?',
      );
      await unmount();
      jest.restoreAllMocks();
    }
  });

  it('says that the data is not open once only a restart helps, also with a connection (#702)', async () => {
    await open([dataFoldersOf([FOLDER])], {
      isDataOpen: () => true,
      create: () => Promise.resolve({ status: 'restart-required' }),
    });
    await press(CREATE);

    await press(DELETE_FOLDER);

    expect(question()).toContain('Heimro hat die Daten gerade nicht geöffnet');
  });

  it('says so if nothing stays, and gives no wrong number if something may be hidden', async () => {
    // The screen can still show copies from before a restore, some only now (#735).
    const none = 'Danach stehen in den Listen der Backups und der beiseitegelegten Daten';
    const { unmount } = await open([dataFoldersOf([FOLDER])]);
    await press(DELETE_FOLDER);
    expect(question()).toContain(none);
    await unmount();

    await open([dataFoldersOf([FOLDER])], {
      safetyBackups: () => Promise.resolve({ status: 'unreadable' }),
    });
    await press(DELETE_FOLDER);
    expect(question()).toContain('noch mehr, die Heimro gerade nicht zeigen kann');
    expect(question()).not.toContain(none);
  });

  it.each<Partial<BackupService>>([
    { keptBackups: () => new Promise(() => undefined) },
    { safetyBackups: () => new Promise(() => undefined) },
  ])('cannot be asked before the other lists were read', async (overrides) => {
    await open([dataFoldersOf([FOLDER])], overrides);
    expect(isDisabled(DELETE_FOLDER)).toBe(true);
  });
});

// #719: the question would count from the old list.
it.each([
  ['dataFoldersAside', dataFoldersOf([FOLDER])],
  ['safetyBackups', safetyBackupsOf([])],
  ['keptBackups', keptBackupsOf([])],
] as const)('locks the delete while one of the lists is read again: %s', async (name, list) => {
  const device = await open([dataFoldersOf([FOLDER])]);
  const again = deferred<typeof list>();
  (device[name] as jest.Mock<() => Promise<unknown>>).mockReturnValueOnce(again.promise);
  expect(isDisabled(DELETE_FOLDER)).toBe(false);

  await blur();
  await refocus();
  await settle();
  expect(isDisabled(DELETE_FOLDER)).toBe(true);
  await press(DELETE_FOLDER);
  expect(alert.shown()).toEqual([]);

  again.resolve(list);
  await settle();
  expect(isDisabled(DELETE_FOLDER)).toBe(false);
});

describe('the delete', () => {
  it('passes what was shown, reads all lists again and says that it is gone', async () => {
    const { deleteDataFolderAside, dataFoldersAside, keptBackups, safetyBackups } = await open(
      [dataFoldersOf([FOLDER, UNUSED]), dataFoldersOf([])],
      {},
      [GONE],
    );

    await confirmDelete(DELETE_FOLDER);

    expect(deleteDataFolderAside.mock.calls).toEqual([
      [
        {
          facts: expect.objectContaining({
            folder: expect.objectContaining({ ...FOLDER, sizeInBytes: 12_300_000 }),
            others: expect.objectContaining({ dataFolders: 0, unusedBackups: 1 }),
          }),
          signal: { aborted: false },
        },
      ],
    ]);
    for (const read of [dataFoldersAside, keptBackups, safetyBackups]) {
      expect(read).toHaveBeenCalledTimes(2);
    }
    // Also if the list is empty now.
    expect(screen.getByText(`${FOLDER_NAME} ist gelöscht.`)).toBeOnTheScreen();
    await press(CREATE);
    expect(screen.queryByText(/ist gelöscht[.]$/)).toBeNull();
  });

  it('says that it waits and lets nothing else begin, no second tap either', async () => {
    const outcome = deferred<LiveDataFolderDeletion>();
    const deleteDataFolderAside = jest.fn(() => outcome.promise);
    await open([dataFoldersOf([FOLDER, UNREAD])], { ...WITH_BACKUPS, deleteDataFolderAside });

    await confirmDelete(DELETE_FOLDER);

    expect(screen.getByText(WAITING)).toBeOnTheScreen();
    for (const { props } of screen.getAllByRole('button')) {
      expect(props.accessibilityState).toEqual({ disabled: true });
    }
    for (const name of [DELETE_FOLDER, DELETE_UNREAD, DELETE_SAFETY, DELETE_MANUAL]) {
      await press(name);
    }
    expect(alert.shown()).toHaveLength(1);
    outcome.resolve(GONE);
    await settle();
    expect(screen.queryByText(WAITING)).toBeNull();
    expect(deleteDataFolderAside).toHaveBeenCalledTimes(1);
  });

  it.each([
    [DELETE_FOLDER, DELETE_SAFETY],
    [DELETE_SAFETY, DELETE_FOLDER],
    [DELETE_FOLDER, DELETE_MANUAL],
    [DELETE_MANUAL, DELETE_FOLDER],
  ])('is never asked about next to one of another list: %s, then %s', async (one, other) => {
    await open([dataFoldersOf([FOLDER])], WITH_BACKUPS);
    const first = button(one);
    const second = button(other);

    // The second tap comes before the first question is answered.
    await fireEvent.press(first);
    await fireEvent.press(second);
    expect(alert.shown()).toHaveLength(1);
    await answer('Abbrechen');

    // Free again after the answer.
    await press(other);
    expect(alert.shown()).toHaveLength(2);
  });

  it.each<[string, Partial<BackupService>]>([
    [DELETE_SAFETY, { deleteSafetyBackup: () => new Promise(() => undefined) }],
    [DELETE_MANUAL, { deleteBackup: () => new Promise(() => undefined) }],
  ])('is locked while one of another list is deleted: %s', async (name, overrides) => {
    await open([dataFoldersOf([FOLDER])], { ...WITH_BACKUPS, ...overrides });
    await confirmDelete(name);
    expect(isDisabled(DELETE_FOLDER)).toBe(true);
    // Leaving calls that one off, so the folder can be chosen again.
    await blur();
    await refocus();
    await settle();
    await press(DELETE_FOLDER);
    expect(alert.shown()).toHaveLength(2);
  });

  it('is called off when the user leaves the screen', async () => {
    const deleteDataFolderAside = jest.fn<BackupService['deleteDataFolderAside']>(
      () => new Promise(() => undefined),
    );
    await open([dataFoldersOf([FOLDER])], { deleteDataFolderAside });
    await confirmDelete(DELETE_FOLDER);
    await blur();
    await refocus();
    await settle();

    expect(deleteDataFolderAside.mock.calls[0]?.[0].signal).toEqual({ aborted: true });
    expect(screen.getByText(NOTHING)).toBeOnTheScreen();
    expect(screen.getByText(/^Diese Seite wurde verlassen, bevor/)).toBeOnTheScreen();
  });

  it.each<[Exclude<LiveDataFolderDeletion['status'], 'done' | 'confirm-without-data'>, RegExp]>([
    ['reload', CHANGED],
    [
      'restart-required',
      /^Vielleicht ist eine Wiederherstellung noch nicht.*Heimro ganz schließen/,
    ],
    ['check-stuck', /reagiert nicht mehr.*Heimro ganz schließen/],
    ['not-recognisable', /nicht sicher erkennen, ob es die ausgewählten sind.*ganz schließen/],
  ])('says why nothing was deleted and reads again: %s', async (status, text) => {
    const { dataFoldersAside } = await open([dataFoldersOf([FOLDER])], {}, [{ status }]);

    await confirmDelete(DELETE_FOLDER);

    expect(screen.getByText(NOTHING)).toBeOnTheScreen();
    expect(screen.getByText(text)).toBeOnTheScreen();
    expect(noButton(RETRY)).toBeNull();
    expect(dataFoldersAside).toHaveBeenCalledTimes(2);
  });

  it('says that nothing was deleted if the delete was refused with an error', async () => {
    await open([dataFoldersOf([FOLDER])], {
      deleteDataFolderAside: () => Promise.reject(new Error('test: /secret')),
    });
    await confirmDelete(DELETE_FOLDER);
    expect(screen.getByText(NOTHING)).toBeOnTheScreen();
    expect(screen.getByText(/nicht nachsehen, was auf diesem Gerät liegt/)).toBeOnTheScreen();
    expect(screen.queryByText(/secret/)).toBeNull();
  });

  it('says that the entry stays if something is left that the app never deletes', async () => {
    await open([dataFoldersOf([FOLDER])], {}, [{ status: 'done', remains: 'refused-entries' }]);
    await confirmDelete(DELETE_FOLDER);
    expect(
      screen.getByText(/das nicht von Heimro stammt.*bleibt deshalb in der/),
    ).toBeOnTheScreen();
    expect(screen.queryByText(/ist gelöscht[.]$/)).toBeNull();
    expect(noButton(RETRY)).toBeNull();
  });
});

describe('a delete that failed', () => {
  // #719: the question counts from those lists too.
  it.each([
    ['safetyBackups', safetyBackupsOf([])],
    ['keptBackups', keptBackupsOf([])],
  ] as const)('cannot be repeated while another list is read again: %s', async (name, list) => {
    const device = await open([dataFoldersOf([FOLDER])], {}, [FOLDER_LEFT]);
    const again = deferred<typeof list>();
    (device[name] as jest.Mock<() => Promise<unknown>>).mockReturnValueOnce(again.promise);

    await confirmDelete(DELETE_FOLDER);
    expect(screen.getByText(FAILED)).toBeOnTheScreen();
    expect(isDisabled(RETRY)).toBe(true);
    await press(RETRY);
    expect(alert.shown()).toHaveLength(1);

    again.resolve(list);
    await settle();
    expect(isDisabled(RETRY)).toBe(false);
  });

  it('asks again with what the new list has, and never advises to delete the app', async () => {
    const part = { ...FOLDER, sizeInBytes: 1 };
    const { deleteDataFolderAside } = await open(
      [dataFoldersOf([FOLDER]), dataFoldersOf([part])],
      {},
      [FOLDER_LEFT, FOLDER_LEFT, GONE],
    );

    await confirmDelete(DELETE_FOLDER);
    expect(screen.getByText(FAILED)).toBeOnTheScreen();
    expect(screen.queryByText(LATER)).toBeNull();
    await press(RETRY);
    expect(question()).toContain(`${FOLDER_NAME}. Größe: 1 MB.`);
    expect(deleteDataFolderAside).toHaveBeenCalledTimes(1);
    await answer(DELETE);
    expect(deleteDataFolderAside.mock.calls[1]?.[0].facts.folder.sizeInBytes).toBe(1);
    expect(screen.getByText(LATER)).toBeOnTheScreen();
    expect(screen.queryByText(/deinstallier/i)).toBeNull();
    await press(RETRY);
    await answer(DELETE);

    expect(screen.getByText(/ist gelöscht[.]$/)).toBeOnTheScreen();
  });

  it('offers no retry before the list was read again', async () => {
    const second = deferred<DataFoldersAside>();
    const dataFoldersAside = jest
      .fn<BackupService['dataFoldersAside']>()
      .mockResolvedValueOnce(dataFoldersOf([FOLDER]))
      .mockReturnValueOnce(second.promise);
    await open([], { dataFoldersAside, deleteDataFolderAside: async () => FOLDER_LEFT });
    await confirmDelete(DELETE_FOLDER);
    expect(isDisabled(RETRY)).toBe(true);
    second.resolve(dataFoldersOf([FOLDER]));
    await settle();
    expect(isDisabled(RETRY)).toBe(false);
  });

  it.each<[string, DataFoldersAside, boolean]>([
    ['it is gone', dataFoldersOf([UNREAD]), true],
    ['the list cannot be read', { status: 'unreadable' }, false],
  ])('is not offered again if %s', async (_case, after, saysGone) => {
    await open([dataFoldersOf([FOLDER]), after], {}, [FOLDER_LEFT]);

    await confirmDelete(DELETE_FOLDER);

    expect(screen.getByText(FAILED)).toBeOnTheScreen();
    expect(screen.queryAllByText('In der Liste steht es jetzt nicht mehr.')).toHaveLength(
      saysGone ? 1 : 0,
    );
    // Only that of the list, which reads it again.
    expect(screen.queryAllByRole('button', { name: RETRY })).toHaveLength(saysGone ? 0 : 1);
  });
});

describe('without data of the app', () => {
  it('goes only after a question of its own, for this very entry', async () => {
    const { deleteDataFolderAside } = await open([dataFoldersOf([FOLDER, UNREAD])], {}, [
      CONFIRM,
      GONE,
      CONFIRM,
    ]);

    await confirmDelete(DELETE_FOLDER);

    expect(deleteDataFolderAside).toHaveBeenCalledTimes(1);
    expect(deleteDataFolderAside.mock.calls[0]?.[0]).not.toHaveProperty('confirmedWithoutData');
    expect(alert.shown()).toHaveLength(2);
    expect(alert.last().title).toBe('Vielleicht die letzte Kopie löschen?');
    expect(question()).toContain(FOLDER_NAME);
    expect(question()).toContain('findet auf diesem Gerät gerade keine eigenen Daten');
    await answer(ANYWAY);
    const [[first], [second]] = deleteDataFolderAside.mock.calls as [
      [Parameters<BackupService['deleteDataFolderAside']>[0]],
      [Parameters<BackupService['deleteDataFolderAside']>[0]],
    ];
    expect(second.confirmedWithoutData).toBe(true);
    expect(second.facts).toBe(first.facts);
    expect(screen.getByText(/ist gelöscht[.]$/)).toBeOnTheScreen();

    // The yes to one entry says nothing about the next.
    await confirmDelete(DELETE_UNREAD);
    expect(deleteDataFolderAside).toHaveBeenCalledTimes(3);
    expect(deleteDataFolderAside.mock.calls[2]?.[0]).not.toHaveProperty('confirmedWithoutData');
    expect(alert.shown()).toHaveLength(4);
  });

  it.each(['button', 'dismiss'])('stays if the second question is declined: %s', async (how) => {
    const { deleteDataFolderAside } = await open([dataFoldersOf([FOLDER])], {}, [CONFIRM]);
    await confirmDelete(DELETE_FOLDER);
    if (how === 'button') await alert.press('Abbrechen');
    else await alert.dismiss();
    await settle();

    expect(deleteDataFolderAside).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(NOTHING)).toBeNull();
    expect(isDisabled(DELETE_FOLDER)).toBe(false);
  });

  it('stays if the second question could not be asked (#702)', async () => {
    const { deleteDataFolderAside } = await open([dataFoldersOf([FOLDER])], {}, [CONFIRM]);
    await press(DELETE_FOLDER);
    jest.spyOn(Alert, 'alert').mockImplementationOnce(() => {
      throw new Error('test: no dialog');
    });
    await answer(DELETE);

    expect(deleteDataFolderAside).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(FAILED)).toBeNull();
    expect(isDisabled(DELETE_FOLDER)).toBe(false);
  });

  it('stays if the user left before or during the second question', async () => {
    const first = deferred<LiveDataFolderDeletion>();
    const deleteDataFolderAside = jest
      .fn<BackupService['deleteDataFolderAside']>()
      .mockReturnValueOnce(first.promise)
      .mockResolvedValue(CONFIRM);
    await open([dataFoldersOf([FOLDER])], { deleteDataFolderAside });
    await confirmDelete(DELETE_FOLDER);
    await blur();
    first.resolve(CONFIRM);
    await settle();
    expect(alert.shown()).toHaveLength(1);

    await refocus();
    await settle();
    await confirmDelete(DELETE_FOLDER);
    expect(alert.shown()).toHaveLength(3);
    await blur();
    await answer(ANYWAY);

    expect(deleteDataFolderAside).toHaveBeenCalledTimes(2);
  });

  it('is never asked a third time in one go', async () => {
    await open([dataFoldersOf([FOLDER])], {}, [CONFIRM, CONFIRM]);
    await confirmDelete(DELETE_FOLDER);
    await answer(ANYWAY);
    expect(alert.shown()).toHaveLength(2);
    expect(screen.getByText(CHANGED)).toBeOnTheScreen();
  });
});

describe('over the files on the device', () => {
  const at = (path: string): string => `/fake/Documents/${path}`;
  const FOLDERS = [`${FOLDER.deletableName}`, `${UNREAD.deletableName}`, `${UNUSED.deletableName}`];
  const names = [DELETE_FOLDER, DELETE_UNREAD, DELETE_UNUSED];

  /** `data-folder-unexpected`: copies in `snapshots/`, but no `data/`; and what a cleanup would touch. */
  function device(): FakeFileTree {
    const tree = createFakeFileTree();
    tree.stat.addFile(at('snapshots/copy.db'), 5, 5);
    tree.stat.addFile(at('backups/safety/pending.zip'), 5, 5);
    tree.stat.addFile(at('backups/manual/1/cut.zip.partial'), 5, 5);
    for (const name of FOLDERS) tree.stat.addFile(at(`${name}/home.db`), 5, 5);
    return tree;
  }

  /** Opens the screen with the real list and the real delete over `tree`. */
  async function openOver(tree: FakeFileTree): Promise<void> {
    jest.mocked(loadStoredFileStat).mockReturnValue(tree);
    jest.mocked(isLiveDataOpen).mockReturnValue(false);
    jest.mocked(keptLiveManualBackups).mockResolvedValue(keptBackupsOf([]));
    jest.mocked(liveSafetyBackups).mockResolvedValue(safetyBackupsOf([]));
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    holdDatabase(failedStart('data-folder-unexpected'));
    await open([], {
      noBackupReason: () => 'data-folder-unexpected',
      dataFoldersAside: liveDataFoldersAside,
      deleteDataFolderAside: deleteLiveDataFolderAside,
      safetyBackups: liveSafetyBackups,
      keptBackups: keptLiveManualBackups,
      isDataOpen: isLiveDataOpen,
    });
  }

  it('deletes one after the other without data/, and starts no cleanup', async () => {
    const tree = device();
    const others = () =>
      tree.stat.snapshot().filter(([path]) => !path.startsWith(at('data.damaged-')));
    const before = others();
    await openOver(tree);

    for (const [index, name] of names.entries()) {
      await confirmDelete(name);
      // The first yes was not enough.
      expect(tree.stat.lstat(at(FOLDERS[index] ?? ''))).not.toBeNull();
      await answer(ANYWAY);
      expect(FOLDERS.map((folder) => tree.stat.lstat(at(folder)) === null)).toEqual(
        FOLDERS.map((_folder, position) => position <= index),
      );
      expect(noButton(name)).toBeNull();
    }

    expect(others()).toEqual(before);
    expect(runLeftoverCleanup).not.toHaveBeenCalled();
  });

  it('shows a rest that a repair could not set aside, and lets it be', async () => {
    const tree = device();
    for (const name of ['data.previous', 'data.failed']) tree.stat.addFile(at(`${name}/a`), 5, 5);
    await openOver(tree);

    expect(screen.getAllByText(new RegExp(`^${STUCK_NAME} `))).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: /löschen$/ })).toHaveLength(3);
  });

  it('deletes nothing if the folder changed while the delete waited', async () => {
    const tree = device();
    await openOver(tree);
    const earlier = deferred<void>();
    void appDataLock().runExclusive(() => earlier.promise, { blocksWrites: false });
    await confirmDelete(DELETE_FOLDER);
    expect(screen.getByText(WAITING)).toBeOnTheScreen();

    tree.stat.addFile(at(`${FOLDERS[0]}/home.db`), 5, 6);
    earlier.resolve();
    await settle();

    expect(screen.getByText(CHANGED)).toBeOnTheScreen();
    expect(tree.stat.lstat(at(`${FOLDERS[0]}/home.db`))).not.toBeNull();
  });

  it('says that nothing was deleted if the device cannot be read under the lock', async () => {
    const tree = device();
    await openOver(tree);
    await press(DELETE_FOLDER);
    let fails = true;
    tree.onCall((operation, path) => {
      if (fails && operation === 'list' && path === '/fake/Documents') throw new Error('test');
    });
    await answer(DELETE);

    expect(screen.getByText(NOTHING)).toBeOnTheScreen();
    expect(screen.getByText(/nicht nachsehen, was auf diesem Gerät liegt/)).toBeOnTheScreen();
    // The list could not be read either: an error, not an empty list.
    expect(screen.getByText(UNREADABLE_TITLE)).toBeOnTheScreen();
    fails = false;
    await press(RETRY);
    expect(button(DELETE_FOLDER)).toBeOnTheScreen();
  });
});
