// The copies from before a restore on the backup screen (#735, ADR-0061 §2): what the section says, its one
// delete with the question, and how each end of it is told. What goes here can be the last copy, so most
// tests check what is said and that nothing goes unasked. Synthetic data only.
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { AccessibilityInfo } from 'react-native';

import { BackupScreen } from '../../../features/backup/backup-screen';
import type { BackupService } from '../../../features/backup/use-backup';
import type { CopiesBeforeRestore } from '../../../services/backup/copies-before-restore';
import type { LiveCopiesBeforeRestoreDeletion } from '../../../services/backup/expo-copies-before-restore-deletion';
import type { NoBackupReason } from '../../../services/backup/manual-backup';
import { spyOnAlert, type AlertSpy } from '../../../test-support/alert-spy';
import { copiesBeforeRestoreOf } from '../../../test-support/copies-before-restore';
import { dataFoldersOf } from '../../../test-support/data-folders';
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

/** 2026-12-01 and 2026-12-02, 09:05 on the device. */
const FIRST_MS = new Date(2026, 11, 1, 9, 5).getTime();
const SECOND_MS = new Date(2026, 11, 2, 9, 5).getTime();
const FIRST_MOMENT = 'Dienstag, 1. Dezember 2026, 09:05 Uhr';
const SECOND_MOMENT = 'Mittwoch, 2. Dezember 2026, 09:05 Uhr';

const TITLE = 'Kopien aus der Zeit vor einer Wiederherstellung';
const UNREADABLE_TITLE = 'Kopien nicht gelesen';
const DELETE_ONE = 'Kopie löschen, aus der Zeit vor einer Wiederherstellung';
const DELETE_BOTH = 'Alle 2 Kopien löschen, aus der Zeit vor einer Wiederherstellung';
const DELETE_MANUAL = `Backup vom ${SECOND_MOMENT} löschen`;
const DELETE_SAFETY = `Sicherheits-Backup vom ${FIRST_MOMENT} löschen`;
const DELETE_FOLDER = `Ältere oder andere Daten, beiseitegelegt am ${SECOND_MOMENT} löschen`;
const DELETE = 'Löschen';
const CREATE = 'Backup erstellen';
const RETRY = 'Erneut versuchen';
const WAITING = /^Heimro löscht, sobald kein anderer Vorgang mehr läuft/;
const NOTHING = 'Nichts gelöscht';
const FAILED =
  /^Heimro konnte nicht alles löschen.*Ein Teil der Kopien kann schon endgültig gelöscht sein/;
const STILL_LISTED = 'Was in der Liste steht, ist noch nicht gelöscht.';
const NOT_LISTED = 'In der Liste steht jetzt keine Kopie mehr.';
const LATER = /Bleibt es dabei, den Support kontaktieren[.]$/;
const CALLED_OFF = /^Diese Seite wurde verlassen, bevor.*den Knopf dafür unter der Liste/;
const DELETED = /(ist|sind) gelöscht[.]$/;

const NONE = copiesBeforeRestoreOf([]);
const ONE = copiesBeforeRestoreOf([FIRST_MS]);
const BOTH = copiesBeforeRestoreOf([SECOND_MS, FIRST_MS]);
const UNREADABLE: CopiesBeforeRestore = { status: 'unreadable' };
const GONE = { status: 'done', remains: 'nothing' } as const;
const SOME_LEFT = { status: 'done', remains: 'copies' } as const;

/** Each other list with one entry. */
const WITH_OTHERS: Partial<BackupService> = {
  keptBackups: () =>
    Promise.resolve(keptBackupsOf([{ takenAt: SECOND_MS, shareablePath: '/manual.zip' }])),
  safetyBackups: () =>
    Promise.resolve(
      safetyBackupsOf([{ backup: 'safety', date: { kind: 'data-from', at: FIRST_MS } }]),
    ),
  dataFoldersAside: () =>
    Promise.resolve(dataFoldersOf([{ deletableName: `data.damaged-${SECOND_MS}` }])),
};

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

/** Presses `name` and answers the question with "Löschen". */
async function confirmDelete(name: string): Promise<void> {
  await press(name);
  await answer(DELETE);
}

const question = (): string => alert.last().message ?? '';

/** Opens the screen; the reads of the list give `results` in turn, then the last one again. */
async function open(
  results: readonly CopiesBeforeRestore[],
  overrides: Partial<BackupService> = {},
  outcomes: readonly LiveCopiesBeforeRestoreDeletion[] = [],
) {
  alert = spyOnAlert();
  const copiesBeforeRestore = jest.fn<BackupService['copiesBeforeRestore']>();
  for (const result of results.slice(0, -1)) copiesBeforeRestore.mockResolvedValueOnce(result);
  copiesBeforeRestore.mockResolvedValue(results.at(-1) ?? NONE);
  const deleteCopiesBeforeRestore = jest.fn<BackupService['deleteCopiesBeforeRestore']>();
  for (const outcome of outcomes) deleteCopiesBeforeRestore.mockResolvedValueOnce(outcome);
  const service: BackupService = {
    noBackupReason: () => null,
    create: () => Promise.resolve({ status: 'cancelled' }),
    share: () => Promise.resolve(),
    keptBackups: () => Promise.resolve(keptBackupsOf([])),
    isDataOpen: () => true,
    deleteBackup: () => Promise.reject(new Error('test: no delete of a manual backup expected')),
    safetyBackups: () => Promise.resolve(safetyBackupsOf([])),
    deleteSafetyBackup: () => Promise.reject(new Error('test: no safety backup expected')),
    dataFoldersAside: () => Promise.resolve(dataFoldersOf([])),
    deleteDataFolderAside: () => Promise.reject(new Error('test: no data folder expected')),
    finishedSafetyBackups: () => [],
    copySafetyBackup: () => Promise.reject(new Error('test: no copy expected')),
    shareSafetyBackupCopy: () => Promise.resolve(),
    discardSafetyBackupCopy: () => Promise.resolve(),
    writeSupportData: () => Promise.reject(new Error('test: no support data expected')),
    shareSupportData: () => Promise.reject(new Error('test: no support data expected')),
    discardSupportData: () => Promise.resolve(true),
    ...NO_RESTORE,
    copiesBeforeRestore,
    deleteCopiesBeforeRestore,
    repairProblem: () => null,
    contactSupport: () => Promise.resolve(),
    openStorageSettings: null,
    ...overrides,
  };
  await render(<BackupScreen service={service} />);
  await settle();
  return { copiesBeforeRestore, deleteCopiesBeforeRestore };
}

afterEach(() => {
  jest.restoreAllMocks();
});

describe('the section', () => {
  it('is not there without such a copy', async () => {
    await open([NONE]);
    expect(screen.queryByText(TITLE)).toBeNull();
    expect(screen.queryByText(UNREADABLE_TITLE)).toBeNull();
  });

  it('shows each with date and size, and no name of a file', async () => {
    await open([BOTH]);

    expect(screen.getByRole('header', { name: TITLE })).toBeOnTheScreen();
    expect(screen.getByText(`Kopie vom ${FIRST_MOMENT}`)).toBeOnTheScreen();
    expect(screen.getByText(`Kopie vom ${SECOND_MOMENT}`)).toBeOnTheScreen();
    expect(screen.getAllByText('Größe: 5 MB')).toHaveLength(2);
    expect(screen.queryByText(/pre-migration|snapshots|[.]db/)).toBeNull();
    expect(screen.getByText('Alle 2 Kopien löschen')).toBeOnTheScreen();
    expect(isDisabled(DELETE_BOTH)).toBe(false);
  });

  it('says where they come from, who can read them, what they lack and may hold, and that they may be the last', async () => {
    await open([ONE]);

    for (const text of [
      /stammen aus der Zeit vor einer Wiederherstellung/,
      /nicht verschlüsselt/,
      /keine Fotos und keine Dokumente/,
      /Einträge enthalten, die inzwischen endgültig gelöscht sind/,
      /^Vielleicht sind sie der letzte Rest dieser Daten[.]/,
      /Bei einem späteren Update kann Heimro sie von selbst löschen[.]$/,
    ]) {
      expect(screen.getAllByText(text).length).toBeGreaterThan(0);
    }
    expect(screen.getByText('Kopie löschen')).toBeOnTheScreen();
  });

  it('numbers copies of the same minute, and names a time that is no date', async () => {
    await open([copiesBeforeRestoreOf([9e15, FIRST_MS + 1, FIRST_MS])]);
    expect(screen.getByText(`Kopie vom ${FIRST_MOMENT} (Nr. 1)`)).toBeOnTheScreen();
    expect(screen.getByText(`Kopie vom ${FIRST_MOMENT} (Nr. 2)`)).toBeOnTheScreen();
    expect(screen.getByText('Kopie vom unbekannten Datum')).toBeOnTheScreen();
  });

  it.each([
    ['says so', () => Promise.resolve(UNREADABLE)],
    ['throws', () => Promise.reject(new Error('test: /secret'))],
  ])('is an error with a retry, never empty, if reading %s', async (_case, first) => {
    const copiesBeforeRestore = jest
      .fn<BackupService['copiesBeforeRestore']>()
      .mockImplementationOnce(first)
      .mockImplementationOnce(first)
      .mockResolvedValue(ONE);
    await open([], { copiesBeforeRestore });

    expect(screen.getByText(UNREADABLE_TITLE)).toBeOnTheScreen();
    expect(screen.getByText(/Vielleicht liegen dort welche/)).toBeOnTheScreen();
    expect(noButton(DELETE_ONE)).toBeNull();
    expect(screen.queryByText(LATER)).toBeNull();
    await press(RETRY);
    expect(screen.getByText(LATER)).toBeOnTheScreen();
    await press(RETRY);

    expect(screen.queryByText(UNREADABLE_TITLE)).toBeNull();
    expect(button(DELETE_ONE)).toBeOnTheScreen();
  });

  it('is read again after a backup and when the user comes back', async () => {
    const { copiesBeforeRestore } = await open([NONE, ONE]);
    await press(CREATE);
    expect(button(DELETE_ONE)).toBeOnTheScreen();
    await blur();
    await refocus();
    await settle();
    expect(copiesBeforeRestore).toHaveBeenCalledTimes(3);
  });

  it('shows a copy that a data folder held back once that is deleted', async () => {
    const { copiesBeforeRestore } = await open([NONE, ONE], {
      ...WITH_OTHERS,
      deleteDataFolderAside: () => Promise.resolve(GONE),
    });
    expect(screen.queryByText(TITLE)).toBeNull();

    await confirmDelete(DELETE_FOLDER);

    expect(copiesBeforeRestore).toHaveBeenCalledTimes(2);
    expect(button(DELETE_ONE)).toBeOnTheScreen();
  });
});

describe('the question before the delete', () => {
  it('names every copy, that it may be the last one and what stays; "Abbrechen" deletes nothing', async () => {
    const { deleteCopiesBeforeRestore } = await open([BOTH]);

    await press(DELETE_BOTH);

    expect(alert.last().title).toBe(
      'Alle 2 Kopien aus der Zeit vor einer Wiederherstellung löschen?',
    );
    expect(alert.last().buttons.map(({ text, style }) => [text, style])).toEqual([
      ['Abbrechen', 'cancel'],
      [DELETE, 'destructive'],
    ]);
    for (const text of [
      `Kopie vom ${SECOND_MOMENT}. Größe: 5 MB.\nKopie vom ${FIRST_MOMENT}. Größe: 5 MB.`,
      'Vielleicht ist das die letzte Kopie dieser Daten',
      'Das Löschen lässt sich nicht rückgängig machen',
      'geht endgültig verloren',
      'die nicht in dieser Liste stehen, löscht Heimro dabei nicht',
    ]) {
      expect(question()).toContain(text);
    }
    await answer('Abbrechen');
    await press(DELETE_BOTH);
    await alert.dismiss();
    await settle();
    expect(deleteCopiesBeforeRestore).not.toHaveBeenCalled();
    expect(isDisabled(DELETE_BOTH)).toBe(false);
  });

  it('speaks of one copy if there is only one', async () => {
    await open([ONE]);
    await press(DELETE_ONE);
    expect(alert.last().title).toBe('Kopie aus der Zeit vor einer Wiederherstellung löschen?');
  });

  it('cannot be asked while the list is read again', async () => {
    const again = deferred<CopiesBeforeRestore>();
    const { copiesBeforeRestore } = await open([ONE]);
    copiesBeforeRestore.mockReturnValueOnce(again.promise);
    await blur();
    await refocus();
    await settle();
    expect(isDisabled(DELETE_ONE)).toBe(true);
    await press(DELETE_ONE);
    expect(alert.shown()).toEqual([]);

    again.resolve(ONE);
    await settle();
    expect(isDisabled(DELETE_ONE)).toBe(false);
  });
});

describe('the delete', () => {
  it('passes all the copies shown, reads again and says that they are gone', async () => {
    const { deleteCopiesBeforeRestore, copiesBeforeRestore } = await open([BOTH, NONE], {}, [GONE]);

    await confirmDelete(DELETE_BOTH);

    expect(deleteCopiesBeforeRestore.mock.calls).toEqual([
      [{ shown: BOTH.status === 'read' ? BOTH.copies : [], signal: { aborted: false } }],
    ]);
    expect(copiesBeforeRestore).toHaveBeenCalledTimes(2);
    // Also if the list is empty now.
    expect(screen.getByText('Alle 2 Kopien aus der Nachfrage sind gelöscht.')).toBeOnTheScreen();
    expect(noButton(DELETE_BOTH)).toBeNull();
    await press(CREATE);
    expect(screen.queryByText(TITLE)).toBeNull();
  });

  it('lets VoiceOver read how it ended', async () => {
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
    await open([ONE, NONE], {}, [GONE]);
    await confirmDelete(DELETE_ONE);
    expect(announce).toHaveBeenCalledWith('Die Kopie aus der Nachfrage ist gelöscht.');
  });

  it('says that it waits and lets nothing else begin, no second tap either', async () => {
    const outcome = deferred<LiveCopiesBeforeRestoreDeletion>();
    const deleteCopiesBeforeRestore = jest.fn(() => outcome.promise);
    await open([ONE], { ...WITH_OTHERS, deleteCopiesBeforeRestore });

    await confirmDelete(DELETE_ONE);

    expect(screen.getByText(WAITING)).toBeOnTheScreen();
    for (const { props } of screen.getAllByRole('button')) {
      expect(props.accessibilityState).toEqual({ disabled: true });
    }
    for (const name of [DELETE_ONE, DELETE_FOLDER, DELETE_SAFETY, DELETE_MANUAL]) {
      await press(name);
    }
    expect(alert.shown()).toHaveLength(1);
    outcome.resolve(GONE);
    await settle();
    expect(screen.queryByText(WAITING)).toBeNull();
    expect(deleteCopiesBeforeRestore).toHaveBeenCalledTimes(1);
  });

  it.each([
    [DELETE_ONE, DELETE_MANUAL],
    [DELETE_ONE, DELETE_SAFETY],
    [DELETE_ONE, DELETE_FOLDER],
    [DELETE_MANUAL, DELETE_ONE],
    [DELETE_SAFETY, DELETE_ONE],
    [DELETE_FOLDER, DELETE_ONE],
  ])('is never asked about next to one of another list: %s, then %s', async (one, other) => {
    await open([ONE], WITH_OTHERS);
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

  it('is called off when the user leaves the screen', async () => {
    const deleteCopiesBeforeRestore = jest.fn<BackupService['deleteCopiesBeforeRestore']>(
      () => new Promise(() => undefined),
    );
    await open([ONE], { deleteCopiesBeforeRestore });
    await confirmDelete(DELETE_ONE);
    await blur();
    await refocus();
    await settle();

    expect(deleteCopiesBeforeRestore.mock.calls[0]?.[0].signal).toEqual({ aborted: true });
    expect(screen.getByText(NOTHING)).toBeOnTheScreen();
    expect(screen.getByText(CALLED_OFF)).toBeOnTheScreen();
  });

  it.each<[Exclude<LiveCopiesBeforeRestoreDeletion['status'], 'done'>, RegExp]>([
    ['reload', /^Was in der Nachfrage stand, stimmt nicht mehr.*Stehen dort noch Kopien/],
    ['cancelled', CALLED_OFF],
    [
      'restart-required',
      /^Vielleicht ist eine Wiederherstellung noch nicht.*Heimro ganz schließen/,
    ],
    ['check-stuck', /reagiert nicht mehr.*Heimro ganz schließen/],
    ['not-recognisable', /^Heimro konnte nicht bei jeder Kopie feststellen, wann sie zuletzt/],
  ])('says why nothing was deleted and reads again: %s', async (status, text) => {
    const { copiesBeforeRestore } = await open([ONE], {}, [{ status }]);

    await confirmDelete(DELETE_ONE);

    expect(screen.getByText(NOTHING)).toBeOnTheScreen();
    expect(screen.getByText(text)).toBeOnTheScreen();
    expect(screen.queryByText(DELETED)).toBeNull();
    expect(copiesBeforeRestore).toHaveBeenCalledTimes(2);
  });

  it('says that nothing was deleted if the delete was refused with an error', async () => {
    await open([ONE], {
      deleteCopiesBeforeRestore: () => Promise.reject(new Error('test: /secret')),
    });
    await confirmDelete(DELETE_ONE);
    expect(screen.getByText(NOTHING)).toBeOnTheScreen();
    expect(screen.getByText(/nicht nachsehen, was auf diesem Gerät liegt/)).toBeOnTheScreen();
    expect(screen.queryByText(/secret/)).toBeNull();
  });
});

describe('a delete that left copies', () => {
  it('says that a part may be gone, and asks again about what is left', async () => {
    const { deleteCopiesBeforeRestore } = await open([BOTH, ONE, ONE, NONE], {}, [
      SOME_LEFT,
      SOME_LEFT,
      GONE,
    ]);

    await confirmDelete(DELETE_BOTH);

    expect(screen.getByText('Löschen nicht gelungen')).toBeOnTheScreen();
    expect(screen.getByText(FAILED)).toBeOnTheScreen();
    expect(screen.getByText(STILL_LISTED)).toBeOnTheScreen();
    expect(screen.queryByText(LATER)).toBeNull();
    await press(RETRY);
    expect(question()).toContain(FIRST_MOMENT);
    expect(question()).not.toContain(SECOND_MOMENT);
    expect(deleteCopiesBeforeRestore).toHaveBeenCalledTimes(1);
    await answer(DELETE);
    expect(deleteCopiesBeforeRestore.mock.calls[1]?.[0].shown).toHaveLength(1);
    expect(screen.getByText(LATER)).toBeOnTheScreen();
    expect(screen.queryByText(/deinstallier/i)).toBeNull();
    await press(RETRY);
    await answer(DELETE);

    expect(screen.getByText('Die Kopie aus der Nachfrage ist gelöscht.')).toBeOnTheScreen();
  });

  it('says what the list shows only once it was read again', async () => {
    const again = deferred<CopiesBeforeRestore>();
    const copiesBeforeRestore = jest
      .fn<BackupService['copiesBeforeRestore']>()
      .mockResolvedValueOnce(BOTH)
      .mockReturnValueOnce(again.promise);
    await open([], { copiesBeforeRestore, deleteCopiesBeforeRestore: async () => SOME_LEFT });
    await confirmDelete(DELETE_BOTH);

    expect(screen.getByText(FAILED)).toBeOnTheScreen();
    expect(screen.queryByText(STILL_LISTED)).toBeNull();
    expect(isDisabled(RETRY)).toBe(true);
    again.resolve(ONE);
    await settle();
    expect(screen.getByText(STILL_LISTED)).toBeOnTheScreen();
    expect(isDisabled(RETRY)).toBe(false);
  });

  it.each<[string, CopiesBeforeRestore, boolean]>([
    ['the list is empty', NONE, true],
    ['the list cannot be read', UNREADABLE, false],
  ])('is not offered again, and never called deleted, if %s', async (_case, after, saysGone) => {
    await open([BOTH, after], {}, [SOME_LEFT]);

    await confirmDelete(DELETE_BOTH);

    expect(screen.getByText(FAILED)).toBeOnTheScreen();
    expect(screen.queryByText(DELETED)).toBeNull();
    expect(screen.queryAllByText(NOT_LISTED)).toHaveLength(saysGone ? 1 : 0);
    // Only that of the list, which reads it again.
    expect(screen.queryAllByRole('button', { name: RETRY })).toHaveLength(saysGone ? 0 : 1);
  });
});

it.each<NoBackupReason>(['check-stuck', 'restart-required'])(
  'still says what the list found where no backup can be made: %s',
  async (reason) => {
    await open([ONE], { noBackupReason: () => reason });
    expect(screen.getByText(TITLE)).toBeOnTheScreen();
  },
);
