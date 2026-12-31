import { describe, expect, it } from '@jest/globals';

import type { BackupReport } from '../../../services/backup/backup-service';
import { createDataLock } from '../../../services/backup/data-lock';
import {
  deleteSafetyBackup,
  type DeleteSafetyBackupOptions,
  type SafetyBackupDeletion,
  type ShownSafetyBackup,
  type UnreadableZip,
} from '../../../services/backup/safety-backup-deletion';
import {
  readSafetyZipState,
  type DeletableSafetyBackup,
} from '../../../services/backup/safety-backup-list';
import { createNobleSha256 } from '../../../services/backup/sha256';
import { InvalidBackupDeleteRequestError } from '../../../services/backup/shown-backup-deletion';
import { restoreRecoveryFailedStart } from '../../../services/database/hold-restore-recovery-failed';
import { UNEXPECTED_START } from '../../../services/database/retry-database-start';
import type { EntryStat, FileStat } from '../../../services/files/file-stat';
import { failedStart } from '../../../test-support/failed-start';
import {
  createFakeLeftoverFiles,
  FAKE_DOCUMENT_DIRECTORY,
  type FakeLeftoverFiles,
} from '../../../test-support/fake-leftover-files';
import { cutShortZip, storedZip } from '../../../test-support/stored-zip';

// Synthetic data only. What the delete removes can be the only copy, so nearly every test checks what stays.

const SAFETY = `${FAKE_DOCUMENT_DIRECTORY}/backups/safety`;
const SAFETY_ZIP = `${SAFETY}/safety.zip`;
const KEPT_AT = 1_800_000_000_000;
const KEPT_ZIP = `${SAFETY}/kept-${KEPT_AT}.zip`;
const WRITTEN_AT = 1_700_000_000_000;

const backups: readonly (readonly [string, DeletableSafetyBackup, string])[] = [
  ['safety.zip', 'safety', SAFETY_ZIP],
  ['a kept ZIP', { keptAt: KEPT_AT }, KEPT_ZIP],
];

/** The fake device: the files, and the facts `lstat` and `realpath` tell about them. */
interface Device {
  readonly files: FakeLeftoverFiles;
  readonly fileStat: FileStat;
  /** The modification time per path; `WRITTEN_AT` unless set, none if undefined is set. */
  readonly writtenAt: Map<string, number | undefined>;
  /** Paths whose entry is of another type than the fake files say. */
  readonly types: Map<string, 'symlink' | 'directory' | 'other'>;
  /** Where `realpath` leads instead of to the path itself. */
  readonly redirects: Map<string, string>;
  /** Paths whose `lstat` throws. */
  readonly unknown: Set<string>;
  readonly reports: BackupReport[];
}

/** Both ZIPs, next to entries that a delete must never touch and that a cleanup would. */
function device(): Device {
  const files = createFakeLeftoverFiles();
  files.addFile(SAFETY_ZIP, storedZip({ createdAt: 1 }));
  files.addFile(KEPT_ZIP, storedZip({ createdAt: 2 }));
  files.addFile(`${SAFETY}/kept-5.zip`, storedZip({ createdAt: 3 }));
  files.addFile(`${SAFETY}/pending.zip`, storedZip({ createdAt: 4 }));
  files.addFile(`${SAFETY}/pending.zip.partial`, cutShortZip());
  files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/backup-work/database.sqlite`);
  files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/data/home.db`);
  files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/data.discard/home.db`);
  const writtenAt: Device['writtenAt'] = new Map();
  const types: Device['types'] = new Map();
  const redirects: Device['redirects'] = new Map();
  const unknown: Device['unknown'] = new Set();
  const lstat = (path: string): EntryStat | null => {
    if (unknown.has(path)) throw new Error(`fake: no lstat of ${path}`);
    const type = types.get(path);
    if (type !== undefined) return { type };
    const bytes = files.bytesOf(path);
    if (bytes === undefined) return null;
    const mtimeMs = writtenAt.has(path) ? writtenAt.get(path) : WRITTEN_AT;
    return { type: 'file', size: bytes.length, ...(mtimeMs === undefined ? {} : { mtimeMs }) };
  };
  const fileStat = { lstat, realpath: (path: string) => redirects.get(path) ?? path };
  return { files, fileStat, writtenAt, types, redirects, unknown, reports: [] };
}

function shownOn({ files }: Device, backup: DeletableSafetyBackup): ShownSafetyBackup {
  const { sizeInBytes, fingerprint } = readSafetyZipState(backup, {
    files,
    createSha256: createNobleSha256,
    reportError: () => undefined,
  });
  return { backup, sizeInBytes, fingerprint };
}

function optionsOn(
  { files, fileStat, reports }: Device,
  shown: ShownSafetyBackup,
): DeleteSafetyBackupOptions {
  return {
    lock: createDataLock(),
    heldStart: () => failedStart('unexpected'),
    files,
    fileStat,
    createSha256: createNobleSha256,
    shown,
    confirmation: { stillHolds: () => Promise.resolve(true), isCancelled: () => false },
    report: (report) => reports.push(report),
  };
}

function remove(
  on: Device,
  shown: ShownSafetyBackup,
  confirmedUnreadable?: UnreadableZip,
): Promise<SafetyBackupDeletion> {
  return deleteSafetyBackup({ ...optionsOn(on, shown), confirmedUnreadable });
}

function contentOf({ files }: Device): (readonly [string, Uint8Array | undefined])[] {
  return files
    .entries()
    .map((entry) => [entry, files.bytesOf(`${FAKE_DOCUMENT_DIRECTORY}/${entry}`)] as const);
}

/** Runs `run`, which must end as `result` and change nothing on the device. */
async function expectUntouched(
  on: Device,
  result: SafetyBackupDeletion,
  run: () => Promise<SafetyBackupDeletion>,
): Promise<void> {
  const before = contentOf(on);
  await expect(run()).resolves.toEqual(result);
  expect(contentOf(on)).toEqual(before);
}

describe.each(backups)('the delete of %s', (_name, backup, path) => {
  const relative = path.slice(FAKE_DOCUMENT_DIRECTORY.length + 1);

  it('deletes exactly the shown ZIP and cleans nothing up', async () => {
    const on = device();
    const before = contentOf(on);

    await expect(remove(on, shownOn(on, backup))).resolves.toEqual({
      status: 'done',
      remains: 'nothing',
    });

    expect(contentOf(on)).toEqual(before.filter(([entry]) => entry !== relative));
    expect(on.reports).toEqual([]);
  });

  it.each([
    ['cut short', cutShortZip()],
    ['empty', new Uint8Array()],
  ])('deletes one that is %s', async (_case, bytes) => {
    const on = device();
    on.files.addFile(path, bytes);

    await expect(remove(on, shownOn(on, backup))).resolves.toEqual({
      status: 'done',
      remains: 'nothing',
    });
    expect(on.files.entries()).not.toContain(relative);
  });

  it('deletes nothing if another backup of the same size has its name now', async () => {
    const on = device();
    on.files.addFile(path, storedZip({ createdAt: 7 }));
    const shown = shownOn(on, backup);
    on.files.addFile(path, storedZip({ createdAt: 8 }));
    expect(on.files.bytesOf(path)).toHaveLength(shown.sizeInBytes ?? -1);

    await expectUntouched(on, { status: 'reload' }, () => remove(on, shown));
  });

  it('deletes nothing if the shown size is another one', async () => {
    const on = device();
    const shown = { ...shownOn(on, backup), sizeInBytes: 1 };
    await expectUntouched(on, { status: 'reload' }, () => remove(on, shown));
  });

  it('deletes nothing if the entry is gone', async () => {
    const on = device();
    const shown = shownOn(on, backup);
    on.files.removeFile(path);
    await expectUntouched(on, { status: 'reload' }, () => remove(on, shown));
  });

  it.each(['symlink', 'directory', 'other'] as const)(
    'leaves a %s under its name and reads nothing through it',
    async (type) => {
      const on = device();
      const shown = shownOn(on, backup);
      on.types.set(path, type);
      const refuse = (): never => {
        throw new Error('test: nothing may be read');
      };
      const files = { ...on.files, readStart: refuse, readEnd: refuse, size: refuse };

      await expectUntouched(on, { status: 'reload' }, () =>
        deleteSafetyBackup({ ...optionsOn(on, shown), files }),
      );
      expect(on.reports.filter(({ name }) => name === 'Error')).toEqual([]);
    },
  );

  it('deletes nothing if a link sits on the way to it', async () => {
    const on = device();
    const shown = shownOn(on, backup);
    on.redirects.set(path, '/elsewhere/safety.zip');
    await expectUntouched(on, { status: 'reload' }, () => remove(on, shown));
    expect(on.reports).toEqual([
      { name: 'PathRedirectedError', code: 'pathRedirected', step: 'delete-safety-backup' },
    ]);
  });

  it('says that the ZIP may be there if lstat fails, and names no path', async () => {
    const on = device();
    const shown = shownOn(on, backup);
    on.unknown.add(path);
    await expectUntouched(on, { status: 'done', remains: 'zip' }, () => remove(on, shown));
    expect(on.reports).toEqual([{ name: 'Error', code: 'error', step: 'delete-safety-backup' }]);
  });

  it('says that the ZIP is still there if the delete throws', async () => {
    const on = device();
    const shown = shownOn(on, backup);
    on.files.failOn('removeFile', path);
    await expectUntouched(on, { status: 'done', remains: 'zip' }, () => remove(on, shown));
    expect(on.reports).toEqual([{ name: 'Error', code: 'error', step: 'delete-safety-backup' }]);
  });

  it('says that the ZIP is gone if the delete throws after it landed', async () => {
    const on = device();
    const shown = shownOn(on, backup);
    const files = {
      ...on.files,
      removeFile: (target: string) => {
        on.files.removeFile(target);
        throw new Error('fake: late error');
      },
    };
    await expect(deleteSafetyBackup({ ...optionsOn(on, shown), files })).resolves.toEqual({
      status: 'done',
      remains: 'nothing',
    });
    expect(on.reports).toHaveLength(1);
  });

  it('never says that the ZIP is gone if that cannot be looked up', async () => {
    const on = device();
    const shown = shownOn(on, backup);
    const files = {
      ...on.files,
      removeFile: (target: string) => {
        on.files.removeFile(target);
        on.unknown.add(target);
      },
    };
    await expect(deleteSafetyBackup({ ...optionsOn(on, shown), files })).resolves.toEqual({
      status: 'done',
      remains: 'zip',
    });
    expect(on.reports).toHaveLength(1);
  });
});

describe.each(backups)('%s, if it cannot be read', (_name, backup, path) => {
  function unreadable(): { readonly on: Device; readonly shown: ShownSafetyBackup } {
    const on = device();
    on.files.failOn('readStart', path);
    return { on, shown: shownOn(on, backup) };
  }

  const zipOn = (on: Device): UnreadableZip => ({
    sizeInBytes: on.files.bytesOf(path)?.length ?? -1,
    modifiedAt: WRITTEN_AT,
  });

  it('is never recognised by null and its size: the user has to confirm it separately', async () => {
    const { on, shown } = unreadable();
    expect(shown).toMatchObject({ sizeInBytes: zipOn(on).sizeInBytes, fingerprint: null });
    await expectUntouched(on, { status: 'confirm-unreadable', zip: zipOn(on) }, () =>
      remove(on, shown),
    );
    expect(JSON.stringify(on.reports)).not.toContain('/');
  });

  it('is deleted after that confirmation, and nothing else is', async () => {
    const { on, shown } = unreadable();
    const before = contentOf(on);
    const first = await remove(on, shown);
    if (first.status !== 'confirm-unreadable') throw new Error('test: expected the question');

    await expect(remove(on, shown, first.zip)).resolves.toEqual({
      status: 'done',
      remains: 'nothing',
    });
    expect(contentOf(on)).toEqual(
      before.filter(([entry]) => `${FAKE_DOCUMENT_DIRECTORY}/${entry}` !== path),
    );
  });

  it('stays if another ZIP of the same size, also unreadable, has its name since', async () => {
    const { on, shown } = unreadable();
    on.writtenAt.set(path, WRITTEN_AT + 1);
    await expectUntouched(on, { status: 'reload' }, () => remove(on, shown, zipOn(on)));
  });

  it('stays if the confirmed size is another one', async () => {
    const { on, shown } = unreadable();
    const confirmed = { ...zipOn(on), sizeInBytes: 1 };
    await expectUntouched(on, { status: 'reload' }, () => remove(on, shown, confirmed));
  });

  it.each([1, null])('stays if the shown size is %s', async (sizeInBytes) => {
    const { on, shown } = unreadable();
    await expectUntouched(on, { status: 'reload' }, () =>
      remove(on, { ...shown, sizeInBytes }, zipOn(on)),
    );
  });

  it('stays if it cannot be looked at either, whatever was confirmed', async () => {
    const { on, shown } = unreadable();
    on.unknown.add(path);
    await expectUntouched(on, { status: 'done', remains: 'zip' }, () =>
      remove(on, { ...shown, sizeInBytes: null }, zipOn(on)),
    );
  });

  it('stays if its modification time is unknown: nothing could recognise it', async () => {
    const { on, shown } = unreadable();
    on.writtenAt.set(path, undefined);
    await expectUntouched(on, { status: 'done', remains: 'zip' }, () =>
      remove(on, shown, zipOn(on)),
    );
  });

  it('stays if it could be read when it was shown', async () => {
    const on = device();
    const shown = shownOn(on, backup);
    on.files.failOn('readEnd', path);
    await expectUntouched(on, { status: 'reload' }, () => remove(on, shown, zipOn(on)));
  });

  it('stays if it can be read now, whatever was confirmed', async () => {
    const on = device();
    const shown = { ...shownOn(on, backup), fingerprint: null };
    await expectUntouched(on, { status: 'reload' }, () => remove(on, shown, zipOn(on)));
  });
});

describe('what the user agreed to', () => {
  const both = [...backups.map(([name, backup]) => [name, backup] as const)];

  it.each(both)('deletes no %s if it is no longer true', async (_name, backup) => {
    const on = device();
    const options = {
      ...optionsOn(on, shownOn(on, backup)),
      confirmation: { stillHolds: () => Promise.resolve(false), isCancelled: () => false },
    };
    await expectUntouched(on, { status: 'reload' }, () => deleteSafetyBackup(options));
  });

  it('rejects and deletes nothing if that cannot be told', async () => {
    const on = device();
    const before = contentOf(on);
    const confirmation = {
      stillHolds: () => Promise.reject(new Error('test: a bug')),
      isCancelled: () => false,
    };
    const options = { ...optionsOn(on, shownOn(on, 'safety')), confirmation };
    await expect(deleteSafetyBackup(options)).rejects.toThrow('test: a bug');
    expect(contentOf(on)).toEqual(before);
  });

  it.each([1, 2])('deletes nothing if it is called off by check %d', async (calledOffAt) => {
    const on = device();
    let checks = 0;
    const confirmation = {
      stillHolds: () => Promise.resolve(true),
      isCancelled: () => {
        checks += 1;
        return checks >= calledOffAt;
      },
    };
    const options = { ...optionsOn(on, shownOn(on, 'safety')), confirmation };
    await expectUntouched(on, { status: 'cancelled' }, () => deleteSafetyBackup(options));
  });
});

describe('the data lock and the database slot', () => {
  const shownSafety = (on: Device): ShownSafetyBackup => shownOn(on, 'safety');

  it.each([
    ['holds restore-recovery-failed, without a marker', restoreRecoveryFailedStart(false, null)],
    ['is empty', undefined],
  ])('deletes nothing if the slot %s', async (_case, held) => {
    const on = device();
    const options = { ...optionsOn(on, shownSafety(on)), heldStart: () => held };
    await expectUntouched(on, { status: 'restart-required' }, () => deleteSafetyBackup(options));
  });

  it('deletes nothing if the start could not check the data and a repair may be due', async () => {
    const on = device();
    on.files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/data.failed/home.db`);
    const options = { ...optionsOn(on, shownSafety(on)), heldStart: () => UNEXPECTED_START };
    await expectUntouched(on, { status: 'restart-required' }, () => deleteSafetyBackup(options));
  });

  it.each(['restore.json', 'restore-rollback.json', 'data.previous'])(
    'deletes next to %s only if the start tolerates it',
    async (rest) => {
      const on = device();
      on.files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/${rest}`);
      const options = optionsOn(on, shownSafety(on));

      await expectUntouched(on, { status: 'restart-required' }, () => deleteSafetyBackup(options));

      const heldStart = () => failedStart('unexpected', [rest]);
      await expect(deleteSafetyBackup({ ...options, heldStart })).resolves.toEqual({
        status: 'done',
        remains: 'nothing',
      });
      expect(on.files.entries()).toContain(rest);
    },
  );

  it('rejects and deletes nothing if the document directory cannot be listed', async () => {
    const on = device();
    const before = contentOf(on);
    on.files.failOn('list', FAKE_DOCUMENT_DIRECTORY);
    await expect(remove(on, shownSafety(on))).rejects.toThrow('fake: list failed');
    expect(contentOf(on)).toEqual(before);
  });

  it('keeps the new safety.zip of a restore that ended while the delete waited', async () => {
    const on = device();
    const options = optionsOn(on, shownSafety(on));
    const lock = createDataLock();
    let release: () => void = () => undefined;
    const restore = lock.runExclusive(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
      { blocksWrites: true },
    );

    const deletion = deleteSafetyBackup({ ...options, lock });
    await Promise.resolve();
    expect(on.files.entries()).toContain('backups/safety/safety.zip');
    // P2 of the restore: the old one goes, pending.zip takes its name.
    on.files.removeFile(SAFETY_ZIP);
    on.files.rename(`${SAFETY}/pending.zip`, SAFETY_ZIP);
    release();
    await restore;

    await expect(deletion).resolves.toEqual({ status: 'reload' });
    expect(on.files.bytesOf(SAFETY_ZIP)).toEqual(storedZip({ createdAt: 4 }));
  });

  it.each([
    ['pending', 'pending'],
    ['a negative <ms>', { keptAt: -1 }],
    ['a fraction', { keptAt: 1.5 }],
    ['NaN', { keptAt: Number.NaN }],
    ['null', { keptAt: null }],
    ['another name', { keptAt: '5.zip.partial' }],
  ])('refuses %s before it takes the lock', async (_case, backup) => {
    const on = device();
    const before = contentOf(on);
    let lockTaken = false;
    const lock = {
      runExclusive: <T>(operation: () => Promise<T>) => {
        lockTaken = true;
        return operation();
      },
    };
    const shown = { backup: backup as DeletableSafetyBackup, sizeInBytes: 1, fingerprint: 'a' };

    await expect(deleteSafetyBackup({ ...optionsOn(on, shown), lock })).rejects.toBeInstanceOf(
      InvalidBackupDeleteRequestError,
    );
    expect(lockTaken).toBe(false);
    expect(contentOf(on)).toEqual(before);
  });
});
