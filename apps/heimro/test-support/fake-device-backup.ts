/**
 * Manual backups on the fake device of `fake-restore-device.ts`, for tests that mix restores, starts,
 * backups and power losses (ADR-0054, addendum of #402). `runDeviceBackup` runs the real B1 to B9
 * (`runManualBackup`) on a `DeviceState` and returns the state it leaves.
 *
 * Every call to the platform is a step the app can end at. Everything the backup creates, writes,
 * renames or deletes is noted as a `FileChange`, a folder entry by entry, so `losePower` can take each
 * one back on its own. `backup-work/` is left out: it holds nothing but a copy.
 *
 * The steps that read the database are fakes. The ZIP is a real one with the names of the files that
 * are in `data/files/`, and its origin is the number in the header of `data/home.db`, so a backup says
 * which data it was made from.
 *
 * Outside `__tests__/`, because Jest runs every file there as a test file. Import it from tests only.
 */
import {
  END_RECORDS_MAX_LENGTH,
  hasIntactEndRecord,
  type DeviceId,
  type StoredRestoreNumber,
} from '@nordbrise/home-core';

import { BACKUP_WORK_FOLDER } from '../services/backup/backup-layout';
import {
  runManualBackup,
  type BackupReport,
  type BackupStepFiles,
  type BackupSteps,
  type BackupStepsOutcome,
  type LiveDataMode,
} from '../services/backup/backup-service';
import { createDataLock } from '../services/backup/data-lock';
import type { DataOperationOutcome } from '../services/backup/data-operation';
import { parentOf } from '../services/database/paths';
import { createFakeBackupExclusion, fileStatOverKind } from './fake-backup-exclusion';
import { fakeMarkerFiles } from './fake-backup-step-files';
import {
  createStepper,
  filesOf,
  textOf,
  type AppStart,
  type DeviceState,
  type DeviceStep,
  type FileChange,
} from './fake-restore-device';
import { bytesAt, DATA, doc, leftoverFilesOf, real } from './fake-restore-swap';
import { storedZip } from './stored-zip';

/** The name of every ZIP here. */
export const BACKUP_ZIP = 'Heimro-Backup.zip';

/** The `device_id` of the fake device: a restore keeps it (ADR-0012 R7). */
export const BACKUP_DEVICE_ID = '01900000-0000-7000-8000-0000000000d1' as DeviceId;

const MANUAL = doc('backups/manual');
const BACKUP_WORK = doc(BACKUP_WORK_FOLDER);

/** How one backup goes. */
export interface DeviceBackupStart extends Pick<AppStart, 'endsAt' | 'fails'> {
  /** Its `<ms>`. */
  readonly takenAt: number;
  /** Default `normal`. */
  readonly mode?: LiveDataMode['kind'];
  /** The stored file paths the database refers to and `data/files/` lacks. */
  readonly missingFiles?: readonly string[];
}

/** What one backup did. */
export interface DeviceBackupRun {
  /** True if the app ended at a step; `outcome` is then null. */
  readonly ended: boolean;
  readonly outcome: DataOperationOutcome<BackupStepsOutcome> | null;
  readonly steps: readonly DeviceStep[];
  /** What was created, written, renamed and deleted, in order. */
  readonly changes: readonly FileChange[];
  /** What the backup and its cleanup reported. */
  readonly reports: readonly BackupReport[];
  /** The ZIP it wrote, whether or not it is still there. */
  readonly backup: DeviceBackup;
  readonly after: DeviceState;
}

/** A backup as it was made. */
export interface DeviceBackup {
  /** The tag of its ZIP, whatever its name is now. */
  readonly id: string;
  readonly takenAt: number;
  /** The number of the data it was made from (ADR-0055 §1), null for data that was never restored. */
  readonly number: number | null;
  /** The stored file paths in it. */
  readonly files: readonly string[];
}

export const folderOf = (takenAt: number): string => `${MANUAL}/${takenAt}`;
export const zipOf = (takenAt: number): string => `${folderOf(takenAt)}/${BACKUP_ZIP}`;

/** The stored file paths in `data/files/`. */
export function dataFilesIn(state: DeviceState): string[] {
  const prefix = `${real(DATA)}/files/`;
  return state.files.flatMap(([path, entry]) =>
    entry.type === 'file' && path.startsWith(prefix) ? [path.slice(prefix.length)] : [],
  );
}

/** The number of the restore that put `data/` in place, null if none did. */
export function dataNumberIn(state: DeviceState): number | null {
  return filesOf(state).fileStat.tagAt(real(`${DATA}/home.db`)).restoreNumber ?? null;
}

/** The tag of every manual backup whose ZIP ends intact, under its final name or as a `*.partial`. */
export function intactBackupsIn(state: DeviceState): string[] {
  const prefix = `${real(MANUAL)}/`;
  return state.files.flatMap(([path, entry]) => {
    if (entry.type !== 'file' || entry.text === undefined || !path.startsWith(prefix)) return [];
    const end = entry.text.slice(-END_RECORDS_MAX_LENGTH);
    const tail = Uint8Array.from(end, (character) => character.charCodeAt(0));
    if (!hasIntactEndRecord(tail, entry.size)) return [];
    if (entry.tag?.id === undefined) throw new Error('fake device: a backup without a tag');
    return [entry.tag.id];
  });
}

/** B1 to B9 of a manual backup of the data in `state`, with the real `runManualBackup`. */
export async function runDeviceBackup(
  state: DeviceState,
  { takenAt, mode = 'normal', missingFiles = [], ...start }: DeviceBackupStart,
): Promise<DeviceBackupRun> {
  const files = filesOf(state);
  const { fileStat } = files;
  const base = leftoverFilesOf(files);
  const { steps, step, hasEnded } = createStepper(start);
  const changes: FileChange[] = [];
  const reports: BackupReport[] = [];
  const contentFiles = dataFilesIn(state);
  const number = dataNumberIn(state);

  const isWork = (path: string): boolean =>
    path === BACKUP_WORK || path.startsWith(`${BACKUP_WORK}/`);
  const idOf = (path: string): string => path.slice(doc('').length);
  const note = (path: string, change: FileChange): void => {
    if (!isWork(path)) changes.push(change);
  };
  const look = <T>(call: string, path: string, action: () => T): T =>
    step(`${call} ${idOf(path)}`, {}, action);
  const change = <T>(call: string, path: string, action: () => T): T =>
    step(`${call} ${idOf(path)}`, { changes: true }, action);

  /** Adds a new entry with a tag of its own. */
  const create = (path: string, add: () => void): void =>
    change('create', path, () => {
      if (base.kind(parentOf(path)) !== 'directory') throw new Error('fake device: no parent');
      if (base.kind(path) !== 'missing') throw new Error('fake device: entry exists');
      add();
      fileStat.setTag(real(path), { id: idOf(path) });
      note(path, { kind: 'create', id: idOf(path) });
    });
  /** Deletes one entry that has nothing in it. */
  const removeEntry = (path: string): void =>
    change('delete', path, () => {
      const entries = fileStat.snapshot().filter(([stored]) => stored === real(path));
      if (base.kind(path) === 'directory') files.removeDirectory(path);
      else files.removeFile(path);
      note(path, { kind: 'delete', path, entries });
    });

  const stepFiles: BackupStepFiles = {
    documentDirectory: base.documentDirectory,
    kind: (path) => look('kind', path, () => base.kind(path)),
    list: (path) => look('list', path, () => base.list(path)),
    size: (path) => look('size', path, () => base.size(path)),
    readEnd: (path, maxLength) => look('read end', path, () => base.readEnd(path, maxLength)),
    readStart: (path, maxLength) => look('read start', path, () => base.readStart(path, maxLength)),
    openForReading: (path) =>
      look('open', path, () =>
        fakeMarkerFiles({
          kind: base.kind,
          addFile: () => undefined,
          bytesOf: (stored) => bytesAt(fileStat, stored) ?? undefined,
        }).openForReading(path),
      ),
    createDirectory: (path) => create(path, () => fileStat.addDirectory(real(path))),
    createEmptyFile: (path) => create(path, () => fileStat.addFile(real(path), 0)),
    rename: (from, to) =>
      change('rename', from, () => {
        const { id } = fileStat.tagAt(real(from));
        base.rename(from, to);
        note(from, { kind: 'rename', from, to, id });
      }),
    removeFile: removeEntry,
    // As on the device, entry by entry: what is in a folder first, then the folder.
    removeDirectory: (path) => {
      const below = fileStat
        .snapshot()
        .map(([stored]) => stored)
        .filter((stored) => stored.startsWith(`${real(path)}/`))
        .map((stored) => path + stored.slice(real(path).length));
      for (const entry of below.reverse()) removeEntry(entry);
      removeEntry(path);
    },
    clearDirectory: () => {
      throw new Error('fake device: no folder here has to be cleared');
    },
  };

  const text = textOf(storedZip({ files: contentFiles, missingFiles }));
  const backupSteps: BackupSteps = {
    createSnapshot: async (databasePath) => {
      create(databasePath, () => fileStat.addFile(real(databasePath), 1));
      return {
        databasePath,
        createdAt: takenAt,
        schemaVersion: 1,
        checks: 'full',
        files: [],
        missingFiles: [...missingFiles],
        // `home.db` never loses a committed entry here, so nothing on this device tests the sync
        // (ADR-0054, addendum of #425).
        liveDataSynced: true,
      };
    },
    writeArchive: async (_snapshot, partialPath) => {
      create(partialPath, () => fileStat.addTextFile(real(partialPath), ''));
      const half = Math.floor(text.length / 2);
      change('write 1/2', partialPath, () =>
        fileStat.addTextFile(real(partialPath), text.slice(0, half)),
      );
      change('write 2/2', partialPath, () => {
        fileStat.addTextFile(real(partialPath), text);
        note(partialPath, { kind: 'content', id: idOf(partialPath) });
      });
      return { partialPath, entries: [], archiveSize: text.length };
    },
    readBack: async (_snapshot, { partialPath }) =>
      look('read back', partialPath, () => {
        if (fileStat.textAt(real(partialPath)) !== text) throw new Error('fake device: not whole');
      }),
  };

  const running = runManualBackup({
    lock: createDataLock(),
    heldStart: () => undefined,
    cleanup: {
      now: () => takenAt,
      reportError: ({ name, code, step: failedStep }) =>
        reports.push({ name, code, step: failedStep }),
      snapshotWritesSettled: () => false,
    },
    files: stepFiles,
    steps: backupSteps,
    now: () => takenAt,
    fileName: BACKUP_ZIP,
    mode:
      mode === 'safe'
        ? { kind: 'safe' }
        : {
            kind: 'normal',
            recordLastBackupAt: () =>
              step('store last_backup_at', { changes: true }, () => undefined),
          },
    readOrigin: () => {
      const restoreNumber: StoredRestoreNumber =
        number === null ? { status: 'none' } : { status: 'number', number };
      return { deviceId: BACKUP_DEVICE_ID, restoreNumber };
    },
    deviceBackup: {
      fileStat: fileStatOverKind(base.kind),
      exclusion: createFakeBackupExclusion(),
    },
    signal: { aborted: false },
    report: (report) => reports.push(report),
  });
  let outcome: DeviceBackupRun['outcome'] = null;
  try {
    outcome = await running;
  } catch (error) {
    // Whatever the code makes of it, an app that ended does nothing more.
    if (!hasEnded()) throw error;
  }
  const ended = hasEnded();
  return {
    ended,
    outcome: ended ? null : outcome,
    steps,
    changes,
    reports,
    backup: { id: idOf(`${zipOf(takenAt)}.partial`), takenAt, number, files: contentFiles },
    after: { ...state, files: fileStat.snapshot() },
  };
}
