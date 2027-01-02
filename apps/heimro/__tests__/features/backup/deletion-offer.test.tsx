// The proposal to delete an old backup after a backup or a restore failed for too little storage (#291): what
// it says before the question, that it deletes only through the question and the delete of the lists, and the
// next try. What must never happen: a delete without a yes. Synthetic data only.
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { ScrollView } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { BackupScreen } from '../../../features/backup/backup-screen';
import { RestoreCovered } from '../../../features/backup/restore-cover';
import { takeRestoreFollowUp } from '../../../features/backup/restore-follow-up';
import type { BackupService } from '../../../features/backup/use-backup';
import type { LiveRestoreResult } from '../../../services/backup/expo-restore';
import type { KeptManualBackups } from '../../../services/backup/kept-manual-backups';
import type { CreateBackupOutcome } from '../../../services/backup/manual-backup';
import { SafetyBackupCopyError } from '../../../services/backup/safety-backup-copy';
import type { SafetyBackupList } from '../../../services/backup/safety-backup-list';
import { runShownRestore } from '../../../services/backup/shown-restore';
import { SupportDataError } from '../../../services/backup/support-data';
import { spyOnAlert, type AlertSpy } from '../../../test-support/alert-spy';
import { failedStart } from '../../../test-support/failed-start';
import { blur, refocus } from '../../../test-support/fake-focus';
import { keptBackupsOf, type KeptBackupInput } from '../../../test-support/kept-backups';
import { NO_RESTORE_WITHOUT_DATA } from '../../../test-support/no-restore-service';
import { safetyBackupsOf } from '../../../test-support/safety-backups';

jest.mock('expo-router', () => ({
  router: { push: jest.fn(), navigate: jest.fn() },
  useFocusEffect: jest.requireActual<typeof import('../../../test-support/fake-focus')>(
    '../../../test-support/fake-focus',
  ).fakeUseFocusEffect,
}));

/** 2026-12-01 and 2026-12-02, 09:05 on the device. */
const FIRST_MS = new Date(2026, 11, 1, 9, 5).getTime();
const SECOND_MS = new Date(2026, 11, 2, 9, 5).getTime();
const FIRST = 'Dienstag, 1. Dezember 2026, 09:05 Uhr';
const SECOND = 'Mittwoch, 2. Dezember 2026, 09:05 Uhr';
const MARKED: KeptBackupInput = { takenAt: FIRST_MS, shareablePath: '/manual/1.zip' };
const UNMARKED: KeptBackupInput = {
  takenAt: SECOND_MS,
  shareablePath: '/manual/2.zip',
  fromNormalMode: false,
};
const BOTH = keptBackupsOf([UNMARKED, MARKED]);
const SAFETY = safetyBackupsOf([{ backup: 'safety', date: { kind: 'data-from', at: FIRST_MS } }]);

const CREATE = 'Backup erstellen';
const RESTORE = 'Backup wiederherstellen';
const DELETE_OFFER = 'Vorgeschlagenes Backup löschen';
const NEXT = 'Anderes Backup vorschlagen';
const RETRY = 'Erneut versuchen';
const PICK_AGAIN = 'Datei erneut wählen';
const LEAD_TO_OFFER = 'Altes Backup zum Löschen auswählen';
const PROPOSAL = 'Vorschlag zum Löschen, falls es nicht mehr gebraucht wird: ';
const FOR_GOOD = /^Das Löschen lässt sich nicht rückgängig machen/;
const TRY_AGAIN = 'Jetzt erneut versuchen.';
const GONE = { status: 'done', remains: 'nothing' } as const;

const NO_SPACE: CreateBackupOutcome = {
  status: 'failed',
  failure: { code: 'insufficient-storage', bytesNeeded: 512_000_001, bytesAvailable: 1 },
};
const RESTORE_NO_SPACE: LiveRestoreResult = {
  outcome: {
    status: 'failed',
    step: 'R1-R7',
    failure: { code: 'insufficient-storage', bytesNeeded: 512_000_001, bytesAvailable: 1 },
  },
  database: failedStart('unexpected'),
};

const button = (name: string) => screen.getByRole('button', { name });
const noButton = (name: string) => screen.queryByRole('button', { name });

async function settle(): Promise<void> {
  await act(async () => {
    for (let round = 0; round < 5; round += 1) {
      await new Promise<void>((resolve) => setTimeout(() => resolve(), 0));
    }
  });
}

async function press(name: string): Promise<void> {
  await fireEvent.press(button(name));
  await settle();
}

let alert: AlertSpy;
/** What is on the device; a delete of a test changes it. */
let kept: KeptManualBackups;
let safety: SafetyBackupList;
/** The files the user chose, by number, that nobody gave up yet. */
let files: number;
let create: jest.Mock<BackupService['create']>;
let deleteBackup: jest.Mock<BackupService['deleteBackup']>;
let deleteSafetyBackup: jest.Mock<BackupService['deleteSafetyBackup']>;
let choose: jest.Mock<ReturnType<BackupService['createFileChoice']>['choose']>;
let startRestore: jest.Mock<BackupService['startRestore']>;

function serviceWith(overrides: Partial<BackupService>): BackupService {
  return {
    ...NO_RESTORE_WITHOUT_DATA,
    noBackupReason: () => null,
    create,
    share: () => Promise.resolve(),
    keptBackups: () => Promise.resolve(kept),
    isDataOpen: () => true,
    deleteBackup,
    finishedSafetyBackups: () => [],
    safetyBackups: () => Promise.resolve(safety),
    deleteSafetyBackup,
    dataFoldersAside: () => Promise.resolve({ status: 'read', folders: [] }),
    deleteDataFolderAside: () => Promise.reject(new Error('test: no data folder expected')),
    copySafetyBackup: () => Promise.reject(new Error('test: no copy expected')),
    shareSafetyBackupCopy: () => Promise.resolve(),
    discardSafetyBackupCopy: () => Promise.resolve(),
    writeSupportData: () => Promise.reject(new Error('test: no support data expected')),
    shareSupportData: () => Promise.resolve(),
    discardSupportData: () => Promise.resolve(true),
    isRestoreOffered: () => true,
    createFileChoice: () => ({
      choose,
      giveUp: () => {
        files = 0;
      },
      leave: () => {
        files = 0;
      },
    }),
    takeListedBackup: () => ({
      restore: (run) => run({ open: () => Promise.reject(new Error('test')) as never }),
    }),
    startRestore,
    forgetRestoreFailures: () => undefined,
    repairProblem: () => null,
    contactSupport: () => Promise.resolve(),
    openStorageSettings: () => Promise.resolve(true),
    ...overrides,
  };
}

function App({ service, build }: { readonly service: BackupService; readonly build: number }) {
  return (
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 320, height: 640 },
        insets: { top: 0, bottom: 0, left: 0, right: 0 },
      }}
    >
      <RestoreCovered service={{ contactSupport: () => undefined, openStorageSettings: null }}>
        <BackupScreen key={build} service={service} />
      </RestoreCovered>
    </SafeAreaProvider>
  );
}

async function open(overrides: Partial<BackupService> = {}) {
  const service = serviceWith(overrides);
  const view = await render(<App service={service} build={1} />);
  await settle();
  return {
    /** What a restore that closed the data does with every screen. */
    buildAnew: async () => {
      await view.rerender(<App service={service} build={2} />);
      await settle();
    },
  };
}

async function failBackup(overrides: Partial<BackupService> = {}): Promise<void> {
  await open(overrides);
  await press(CREATE);
}

/** Chooses a file, confirms, and lets the restore fail for too little storage. */
async function failRestore(): Promise<void> {
  await press(RESTORE);
  await alert.press('Ersetzen');
  await settle();
}

beforeEach(() => {
  alert = spyOnAlert();
  kept = BOTH;
  safety = safetyBackupsOf([]);
  files = 0;
  create = jest.fn<BackupService['create']>().mockResolvedValue(NO_SPACE);
  deleteBackup = jest.fn<BackupService['deleteBackup']>().mockImplementation(({ facts }) => {
    if (kept.status === 'read') {
      kept = keptBackupsOf(kept.backups.filter(({ takenAt }) => takenAt !== facts.takenAt));
    }
    return Promise.resolve(GONE);
  });
  deleteSafetyBackup = jest.fn<BackupService['deleteSafetyBackup']>().mockImplementation(() => {
    safety = safetyBackupsOf([]);
    return Promise.resolve(GONE);
  });
  choose = jest
    .fn<ReturnType<BackupService['createFileChoice']>['choose']>()
    .mockImplementation(() => {
      files = 1;
      return Promise.resolve({
        kind: 'chosen',
        file: {
          restore: (run) =>
            files === 0 ? null : run({ open: () => Promise.reject(new Error('test')) as never }),
        },
      });
    });
  startRestore = jest.fn<BackupService['startRestore']>().mockImplementation((_request, actions) =>
    runShownRestore(() => Promise.resolve(RESTORE_NO_SPACE), {
      onError: () => undefined,
      withoutData: false,
      actions,
    }),
  );
});

afterEach(() => {
  jest.restoreAllMocks();
  globalThis.__nordbriseHeimroShownRestore = undefined;
  takeRestoreFollowUp();
});

describe('after a backup with too little storage', () => {
  it('proposes the one without the mark first, names both dates and claims nothing', async () => {
    await failBackup();

    expect(screen.getByText(`${PROPOSAL}Backup vom ${SECOND}. Größe: 13 MB.`)).toBeOnTheScreen();
    expect(
      screen.getByText(new RegExp(`^Das Backup vom ${FIRST} bleibt.*${SECOND} nicht`)),
    ).toBeOnTheScreen();
    expect(screen.getByText(FOR_GOOD)).toBeOnTheScreen();
    expect(screen.queryByText(/sicher wiederherstellen|geprüft und/)).toBeNull();
    expect(deleteBackup).not.toHaveBeenCalled();
  });

  it('proposes the marked one only as the second choice, with both dates and a warning', async () => {
    await failBackup();

    await press(NEXT);

    expect(screen.getByText(new RegExp(`^${PROPOSAL}Backup vom ${FIRST}`))).toBeOnTheScreen();
    expect(
      screen.getByText(/^Achtung: .*mit dieser Version von Heimro vielleicht nicht jedes/),
    ).toBeOnTheScreen();
    expect(
      screen.getByText(new RegExp(`^Das Backup vom ${SECOND} bleibt.*${FIRST} dagegen schon`)),
    ).toBeOnTheScreen();
    await press(NEXT);
    expect(screen.getByText(new RegExp(`^${PROPOSAL}Backup vom ${SECOND}`))).toBeOnTheScreen();
  });

  const IN_NORMAL_MODE = /im normalen Betrieb/;
  const NONE_READABLE = /^Achtung: .*ist kein Backup, das Heimro gerade fehlerfrei lesen kann/;

  it.each([
    ['cannot be read right now', { shareablePath: null }, 0],
    ['is not intact', { shareablePath: null, isNotIntact: true }, 1],
  ])('warns before the last readable one if the marked one %s', async (_, broken, pages) => {
    kept = keptBackupsOf([UNMARKED, { ...MARKED, ...broken }]);
    await failBackup();
    for (let page = 0; page < pages; page += 1) {
      // The broken one, whose mark speaks for nothing.
      expect(screen.getByText(new RegExp(`^${PROPOSAL}Backup vom ${FIRST}`))).toBeOnTheScreen();
      expect(screen.queryByText(/wurde.*im normalen Betrieb/)).toBeNull();
      await press(NEXT);
    }

    expect(screen.getByText(new RegExp(`^${PROPOSAL}Backup vom ${SECOND}`))).toBeOnTheScreen();
    expect(screen.getByText(NONE_READABLE)).toBeOnTheScreen();
    expect(screen.queryByText(/^Das Backup vom .* bleibt/)).toBeNull();
  });

  it('names an older intact marked one that stays, not the newest one that is broken', async () => {
    kept = keptBackupsOf([{ takenAt: SECOND_MS + 1, shareablePath: null }, UNMARKED, MARKED]);

    await failBackup();

    expect(screen.getByText(new RegExp(`^Das Backup vom ${FIRST} bleibt`))).toBeOnTheScreen();
    expect(screen.queryByText(NONE_READABLE)).toBeNull();
  });

  it('shows every warning of the question already in the proposal', async () => {
    kept = keptBackupsOf([
      { ...UNMARKED, shareablePath: null },
      { ...MARKED, keepReasons: ['may-hold-missing-files', 'from-other-data'] },
    ]);
    await failBackup();
    await press(DELETE_OFFER);

    const warnings = (alert.last().message ?? '')
      .split('\n\n')
      .filter((paragraph) => paragraph.startsWith('Achtung'));

    expect(warnings).toHaveLength(4);
    for (const warning of warnings) expect(screen.getByText(warning)).toBeOnTheScreen();
  });

  it('warns if no readable backup stays after a safety backup', async () => {
    kept = keptBackupsOf([{ ...MARKED, shareablePath: null }]);
    safety = SAFETY;

    await failBackup();

    expect(screen.getByText(NONE_READABLE)).toBeOnTheScreen();
    expect(screen.queryByText(IN_NORMAL_MODE)).toBeNull();
  });

  it('keeps the warning and the place of a protected one whose delete failed', async () => {
    const other = /^Achtung: Diese Kopie stammt vielleicht aus/;
    kept = keptBackupsOf([{ ...UNMARKED, keepReasons: ['from-other-data'] }, MARKED]);
    deleteBackup.mockImplementation(() => {
      // The markers are gone, the ZIP is not.
      kept = BOTH;
      return Promise.resolve({ status: 'done', remains: 'zip' });
    });
    await failBackup();
    await press(NEXT);
    await press(DELETE_OFFER);
    await alert.press('Löschen');
    await settle();

    expect(screen.getByText(new RegExp(`^${PROPOSAL}Backup vom ${SECOND}`))).toBeOnTheScreen();
    expect(screen.getByText(other)).toBeOnTheScreen();
    // The first one is that of the message; the list repeats the delete.
    await fireEvent.press(screen.getAllByRole('button', { name: RETRY })[0]!);
    await settle();
    expect(create).toHaveBeenCalledTimes(2);
    expect(screen.getByText(new RegExp(`^${PROPOSAL}Backup vom ${FIRST}`))).toBeOnTheScreen();
  });

  it('starts with the first choice again at the next try', async () => {
    await failBackup();
    await press(NEXT);

    await press(RETRY);

    expect(create).toHaveBeenCalledTimes(2);
    expect(screen.getByText(new RegExp(`^${PROPOSAL}Backup vom ${SECOND}`))).toBeOnTheScreen();
  });

  it('asks the same and deletes with the same facts as the list', async () => {
    deleteBackup.mockResolvedValue({ status: 'reload' });
    await failBackup();
    await press(`Backup vom ${SECOND} löschen`);
    const ofList = alert.last();
    await alert.press('Löschen');
    await settle();

    await press(DELETE_OFFER);

    expect(alert.last().message).toBe(ofList.message);
    expect(alert.last().title).toBe('Backup löschen?');
    await alert.press('Löschen');
    await settle();
    const [list, offer] = deleteBackup.mock.calls.map(([{ facts, shown }]) => ({ facts, shown }));
    expect(offer).toEqual(list);
  });

  it.each(['Abbrechen', 'the back button'])('deletes nothing after %s', async (way) => {
    await failBackup();
    await press(DELETE_OFFER);

    if (way === 'Abbrechen') await alert.press(way);
    else await alert.dismiss();
    await settle();

    expect(deleteBackup).not.toHaveBeenCalled();
    expect(screen.getByText(new RegExp(`^${PROPOSAL}Backup vom ${SECOND}`))).toBeOnTheScreen();
  });

  it('asks before the only backup goes, then offers the next try and no further delete', async () => {
    kept = keptBackupsOf([MARKED]);
    await failBackup();
    expect(noButton(NEXT)).toBeNull();
    expect(screen.queryByText(/bleibt[.] Es/)).toBeNull();

    await press(DELETE_OFFER);
    expect(alert.last().message).toContain('Danach zeigt diese Liste kein Backup');
    await alert.press('Löschen');
    await settle();

    expect(screen.getAllByText(`Backup vom ${FIRST} ist gelöscht.`)).not.toHaveLength(0);
    expect(screen.getByText(TRY_AGAIN)).toBeOnTheScreen();
    expect(noButton(DELETE_OFFER)).toBeNull();
    await press(RETRY);
    expect(create).toHaveBeenCalledTimes(2);
    // The message of the delete before is not about this try.
    expect(screen.queryByText(TRY_AGAIN)).toBeNull();
  });

  it('says so if the file stays, and offers it again', async () => {
    deleteBackup.mockResolvedValue({ status: 'done', remains: 'zip' });
    await failBackup();
    await press(DELETE_OFFER);

    await alert.press('Löschen');
    await settle();

    // In the message and in the list.
    expect(screen.getAllByText('Löschen nicht gelungen')).toHaveLength(2);
    expect(screen.queryByText(TRY_AGAIN)).toBeNull();
    expect(button(DELETE_OFFER)).toBeEnabled();
  });

  it('says so if the list has changed, and proposes from the new one', async () => {
    deleteBackup.mockImplementation(() => {
      kept = keptBackupsOf([MARKED]);
      return Promise.resolve({ status: 'reload' });
    });
    await failBackup();
    await press(DELETE_OFFER);

    await alert.press('Löschen');
    await settle();

    expect(screen.getAllByText(/^Was in der Nachfrage stand, stimmt nicht mehr/)).toHaveLength(2);
    expect(screen.getByText(new RegExp(`^${PROPOSAL}Backup vom ${FIRST}`))).toBeOnTheScreen();
  });

  it('locks the proposal and the next try while it deletes', async () => {
    deleteBackup.mockReturnValue(new Promise(() => undefined));
    await failBackup();
    await press(DELETE_OFFER);

    await alert.press('Löschen');
    await settle();

    for (const name of [DELETE_OFFER, NEXT, RETRY]) expect(button(name)).toBeDisabled();
    expect(screen.getAllByText(/^Heimro löscht, sobald kein anderer Vorgang/)).toHaveLength(2);
  });

  it('locks the proposal while the list is read again: the old one may be wrong', async () => {
    const reads = [() => Promise.resolve(BOTH), () => new Promise<never>(() => undefined)];
    await failBackup({ keptBackups: () => (reads.shift() ?? reads[0])?.() ?? Promise.reject() });

    expect(button(DELETE_OFFER)).toBeDisabled();
  });

  it('warns for a protected one, and says if one cannot be restored', async () => {
    const protectedOne: KeptBackupInput = {
      ...MARKED,
      keepReasons: ['may-hold-missing-files', 'from-other-data'],
    };
    kept = keptBackupsOf([
      { takenAt: SECOND_MS, shareablePath: null, isNotIntact: true },
      protectedOne,
    ]);
    await failBackup();
    expect(screen.getByText(new RegExp(`^${PROPOSAL}Backup vom ${SECOND}`))).toBeOnTheScreen();
    expect(
      screen.getByText(/beschädigt[.] Heimro kann sie nicht wiederherstellen[.]$/),
    ).toBeOnTheScreen();

    await press(NEXT);

    expect(screen.getByText(/die letzte Kopie eines Fotos oder Dokuments/)).toBeOnTheScreen();
    expect(screen.getByText(/^Achtung: Diese Kopie stammt vielleicht aus/)).toBeOnTheScreen();
  });

  it('says what a safety backup holds, and deletes it through its own question', async () => {
    kept = keptBackupsOf([]);
    safety = SAFETY;
    await failBackup();
    expect(
      screen.getByText(new RegExp(`^${PROPOSAL}Sicherheits-Backup vom ${FIRST}`)),
    ).toBeOnTheScreen();
    expect(
      screen.getByText(/vor einer Wiederherstellung in Heimro waren.*sonst nirgends/),
    ).toBeOnTheScreen();
    expect(screen.getByText(FOR_GOOD)).toBeOnTheScreen();

    await press(DELETE_OFFER);

    expect(alert.last().title).toBe('Sicherheits-Backup löschen?');
    expect(deleteSafetyBackup).not.toHaveBeenCalled();
    await alert.press('Löschen');
    await settle();
    expect(deleteSafetyBackup).toHaveBeenCalledTimes(1);
    expect(screen.getByText(TRY_AGAIN)).toBeOnTheScreen();
  });

  it('says of one that was set aside what its date means, and if it cannot be used', async () => {
    kept = keptBackupsOf([]);
    safety = safetyBackupsOf([
      { backup: { keptAt: SECOND_MS }, canShareAndRestore: false },
      { backup: { keptAt: FIRST_MS } },
    ]);
    await failBackup();

    // In the message for the proposed one, and in the list for each.
    expect(
      screen.getAllByText(/^Das ist der Zeitpunkt, zu dem Heimro es beiseitegelegt/),
    ).toHaveLength(3);
    expect(screen.getAllByText(/Es lässt sich nicht mehr verwenden[.]$/)).toHaveLength(2);
    await press(NEXT);
    expect(
      screen.getByText(new RegExp(`^${PROPOSAL}Sicherheits-Backup, beiseitegelegt am ${FIRST}`)),
    ).toBeOnTheScreen();
  });

  it('warns of the last copy of everything while the data is not open, instead of a photo', async () => {
    kept = keptBackupsOf([{ ...MARKED, mayHoldMissingFiles: true }]);
    safety = SAFETY;
    const notOpen = /^Achtung: Heimro hat die Daten gerade nicht geöffnet[.]/;
    await failBackup({ isDataOpen: () => false });

    expect(screen.getByText(notOpen)).toBeOnTheScreen();
    expect(screen.queryByText(/die letzte Kopie eines Fotos oder Dokuments/)).toBeNull();
    await press(NEXT);
    expect(screen.getByText(new RegExp(`^${PROPOSAL}Sicherheits-Backup`))).toBeOnTheScreen();
    expect(screen.getByText(notOpen)).toBeOnTheScreen();
  });

  it('has no button and no word of it without a backup to delete', async () => {
    kept = keptBackupsOf([]);

    await failBackup();

    expect(screen.getByText('Backup nicht erstellt')).toBeOnTheScreen();
    expect(noButton(DELETE_OFFER)).toBeNull();
    expect(screen.queryByText(/altes Backup löschen/)).toBeNull();
    expect(button(RETRY)).toBeEnabled();
  });

  it('is not there after any other failure', async () => {
    create.mockResolvedValue({
      status: 'failed',
      failure: { code: 'archive-failed', step: 'B7', reason: 'error' },
    });

    await failBackup();

    expect(noButton(DELETE_OFFER)).toBeNull();
  });
});

describe('for anything else with too little storage', () => {
  it.each(['support data', 'the copy of a safety backup'])('is never there: %s', async (what) => {
    safety = SAFETY;
    create.mockResolvedValue({
      status: 'failed',
      failure: { code: 'archive-failed', step: 'B7', reason: 'error' },
    });
    const full = {
      code: 'insufficient-storage',
      bytesNeeded: 512_000_001,
      bytesAvailable: 1,
    } as const;
    await failBackup({
      writeSupportData: () => Promise.reject(new SupportDataError(full)),
      copySafetyBackup: () => Promise.reject(new SafetyBackupCopyError(full)),
    });

    if (what === 'support data') {
      await press('Daten für den Support teilen');
      await alert.press('Teilen');
      await settle();
    } else {
      await press(`Sicherheits-Backup vom ${FIRST} teilen`);
    }

    expect(screen.getByText(/mindestens 513 MB/)).toBeOnTheScreen();
    expect(button('Speicher verwalten')).toBeOnTheScreen();
    expect(noButton(DELETE_OFFER)).toBeNull();
  });
});

describe('after a restore with too little storage', () => {
  it('leads to the proposal and tries again with the same file, after the question', async () => {
    await open();
    await failRestore();

    await press(LEAD_TO_OFFER);

    expect(deleteBackup).not.toHaveBeenCalled();
    expect(screen.getByText('Nicht wiederhergestellt')).toBeOnTheScreen();
    expect(screen.getByText(/noch gewählt[.]$/)).toBeOnTheScreen();
    await press(DELETE_OFFER);
    await alert.press('Löschen');
    await settle();
    expect(screen.getByText(TRY_AGAIN)).toBeOnTheScreen();

    await press(RETRY);
    expect(alert.last().title).toBe('Daten in Heimro ersetzen?');
    await alert.press('Ersetzen');
    await settle();
    expect(startRestore).toHaveBeenCalledTimes(2);
    expect(choose).toHaveBeenCalledTimes(1);
    // The next failure says nothing of the delete before.
    await press(LEAD_TO_OFFER);
    expect(screen.queryByText(TRY_AGAIN)).toBeNull();
    expect(screen.getByText(new RegExp(`^${PROPOSAL}Backup vom ${FIRST}`))).toBeOnTheScreen();
  });

  it('starts with the first choice again after the next restore', async () => {
    await open();
    await failRestore();
    await press(LEAD_TO_OFFER);
    await press(NEXT);

    await press(RETRY);
    await alert.press('Ersetzen');
    await settle();
    await press(LEAD_TO_OFFER);

    expect(screen.getByText(new RegExp(`^${PROPOSAL}Backup vom ${SECOND}`))).toBeOnTheScreen();
  });

  it('asks for the file again if the restore built the screens anew', async () => {
    const app = await open();
    await failRestore();
    await app.buildAnew();

    await press(LEAD_TO_OFFER);

    expect(screen.queryByText(/noch gewählt[.]$/)).toBeNull();
    expect(button(DELETE_OFFER)).toBeEnabled();
    await press(PICK_AGAIN);
    expect(choose).toHaveBeenCalledTimes(2);
  });

  it('keeps the file as long as its "Erneut versuchen" is there, and not for a new backup', async () => {
    const filesAtStart: number[] = [];
    create.mockImplementation(() => {
      filesAtStart.push(files);
      return Promise.resolve(NO_SPACE);
    });
    await open();
    await failRestore();
    await press(LEAD_TO_OFFER);
    expect(files).toBe(1);

    await press(CREATE);

    expect(filesAtStart).toEqual([0]);
    expect(screen.queryByText(/noch gewählt[.]$/)).toBeNull();
  });

  it('has no such button without a backup to delete', async () => {
    kept = keptBackupsOf([]);
    await open();

    await failRestore();

    expect(button(RETRY)).toBeOnTheScreen();
    expect(noButton(LEAD_TO_OFFER)).toBeNull();
  });

  // ADR-0014 §7.8 (#517): who deletes it on the proposal of the app loses what the restore needs.
  describe('of a backup of the lists', () => {
    /** Restores the one that would be proposed first. */
    async function failListed(): Promise<void> {
      await press(`Backup vom ${SECOND} wiederherstellen`);
      await alert.press('Ersetzen');
      await settle();
    }

    it.each([false, true])(
      'never proposes that one, and tries again with it, screens built anew: %s',
      async (isBuiltAnew) => {
        safety = SAFETY;
        const app = await open();
        await failListed();
        if (isBuiltAnew) await app.buildAnew();

        await press(LEAD_TO_OFFER);

        expect(screen.getByText(/Backup, das wiederhergestellt werden soll, nicht/)).toBeVisible();
        for (const proposed of [`Backup vom ${FIRST}`, `Sicherheits-Backup vom ${FIRST}`]) {
          expect(screen.getByText(new RegExp(`^${PROPOSAL}${proposed}`))).toBeOnTheScreen();
          await press(NEXT);
        }
        expect(screen.getByText(new RegExp(`^${PROPOSAL}Backup vom ${FIRST}`))).toBeOnTheScreen();

        await press(RETRY);
        await alert.press('Ersetzen');
        await settle();
        expect(startRestore).toHaveBeenCalledTimes(2);
        expect(choose).not.toHaveBeenCalled();
      },
    );

    it('leads to the lists if that one is gone, not to the file dialog (#723)', async () => {
      safety = SAFETY;
      let isThere = true;
      const file = serviceWith({}).takeListedBackup;
      const app = await open({ takeListedBackup: (listed) => (isThere ? file(listed) : null) });
      await failListed();
      await app.buildAnew();
      isThere = false;
      await press(LEAD_TO_OFFER);
      const scrollTo = jest.spyOn(ScrollView.prototype, 'scrollTo').mockImplementation(() => {});
      scrollTo.mockClear();

      expect(noButton(PICK_AGAIN)).toBeNull();
      // #719: it may be gone, or only unreadable right now.
      expect(screen.queryByText(/braucht es für den nächsten Versuch/)).toBeNull();
      expect(
        screen.getByText(/liegt nicht mehr so auf dem Gerät.*gerade nicht lesen.*Steht es dort/),
      ).toBeOnTheScreen();
      // #741: the text sends the user to the other ones, so none of them is proposed for deletion.
      expect(screen.queryByText(new RegExp(`^${PROPOSAL}`))).toBeNull();
      expect(noButton(DELETE_OFFER)).toBeNull();
      expect(noButton(NEXT)).toBeNull();
      expect(button('Speicher verwalten')).toBeEnabled();
      await press('Zur Liste der Backups');

      expect(scrollTo).toHaveBeenCalledTimes(1);
      expect(choose).not.toHaveBeenCalled();
    });

    it('has no button for it if there is no other one', async () => {
      kept = keptBackupsOf([UNMARKED]);
      await open();

      await failListed();

      expect(button(RETRY)).toBeOnTheScreen();
      expect(noButton(LEAD_TO_OFFER)).toBeNull();
    });
  });

  it('leaves out the storage settings where there are none, and ends when the user leaves', async () => {
    await open({ openStorageSettings: null });
    await failRestore();
    await press(LEAD_TO_OFFER);
    expect(noButton('Speicher verwalten')).toBeNull();

    await blur();
    await refocus();

    expect(noButton(DELETE_OFFER)).toBeNull();
    expect(files).toBe(0);
  });
});
