/**
 * The start repair when `restore-staging/` is the only data set: `snapshots/` is there, `data/` is not,
 * and neither a marker nor another folder of a restore (ADR-0057 §3). Every other state is in
 * `restore-recovery.test.ts`, unchanged.
 */
import { describe, expect, it } from '@jest/globals';

import type { BackupReport } from '../../../services/backup/backup-service';
import { runLeftoverCleanup } from '../../../services/backup/leftover-cleanup';
import {
  recoverInterruptedRestore,
  type RestoreRecoveryOptions,
  type RestoreRecoveryOutcome,
} from '../../../services/backup/restore-recovery';
import { craftDatabase, withoutWalMode } from '../../../test-support/crafted-backup';
import {
  CHECK_STARTED,
  createFakeSwapFiles,
  CREATED_AT,
  DATA,
  DISCARD,
  doc,
  FAILED,
  InjectedFailure,
  leftoverFilesOf,
  MARKER,
  PENDING,
  PREVIOUS,
  real,
  ROLLBACK,
  SAFETY,
  setNumber,
  STAGING,
  type FakeSwapFiles,
} from '../../../test-support/fake-restore-swap';

const NOW = 1_798_999_999_999;
const SNAPSHOTS = doc('snapshots');
const COPY = `${SNAPSHOTS}/home-0007-1798000000000.db`;
const ASIDE = doc(`data.damaged-${NOW}`);
const UNUSED = `${ASIDE}-unused`;
/** A folder an earlier repair set aside unread, and two that are nobody's business here. */
const UNREAD = doc('data.damaged-1700000000000-unread');
const OLDER = [doc('data.damaged-1600000000000'), doc('data.damaged-1600000000001-unused')];
const LOG = `${STAGING}/home.db-wal`;
const RETRY = { unreadableHeader: 'no-number' } as const;
/** What the user is told after the staging was set aside. */
const UNDONE = { status: 'undone', entriesAside: false, noEarlierData: true } as const;
const UNDONE_WITH_ENTRIES = { ...UNDONE, entriesAside: true } as const;

type Stat = FakeSwapFiles['fileStat'];

interface Device {
  readonly files: FakeSwapFiles;
  readonly stat: Stat;
  readonly reports: BackupReport[];
  /** What was at `data/` at each call of `keepSnapshots`. */
  readonly keptWith: string[];
  /** Runs the repair; `endAfter` renames and deletes the app ends. */
  repair(
    options?: Partial<Pick<RestoreRecoveryOptions, 'unreadableHeader' | 'keepSnapshots'>>,
    endAfter?: number,
  ): Promise<RestoreRecoveryOutcome>;
}

/**
 * A device with `snapshots/`, `backups/` and a `restore-staging/` that holds a whole database, with
 * the number `number` or without one. `change` makes it another state.
 */
function deviceWith(number: number | null, change: (stat: Stat) => void = () => undefined): Device {
  const files = createFakeSwapFiles();
  const stat = files.fileStat;
  stat.addFile(real(`${STAGING}/home.db`), 4096);
  stat.addFile(real(`${STAGING}/files/photo/a.jpg`), 10);
  stat.setTag(real(STAGING), { id: 'restored' });
  if (number !== null) setNumber(stat, STAGING, number);
  stat.addFile(real(COPY), 2048);
  stat.addFile(real(PENDING), 500);
  stat.addFile(real(SAFETY), 400);
  change(stat);
  const reports: BackupReport[] = [];
  const keptWith: string[] = [];
  return {
    files,
    stat,
    reports,
    keptWith,
    repair: (options = {}, endAfter = Number.POSITIVE_INFINITY) => {
      files.log.length = 0;
      files.crashAfter(endAfter);
      return recoverInterruptedRestore({
        files,
        readMarker: async () => ({ status: 'unreadable', reason: 'syntax' }),
        now: () => NOW,
        unreadableHeader: 'refuse',
        keepSnapshots: () => keptWith.push(stat.lstat(DATA) === null ? 'no data/' : 'data/'),
        report: (entry) => reports.push(entry),
        ...options,
      });
    },
  };
}

const addOlderFolders = (stat: Stat): void => {
  for (const folder of OLDER) stat.addFile(real(`${folder}/home.db`), 4096);
};

/** Every entry below `folder`, with its type and size. */
const contentOf = ({ stat }: Device, folder: string): unknown[] =>
  stat.snapshot().filter(([path]) => path === real(folder) || path.startsWith(`${real(folder)}/`));

/** What no repair may change: `backups/`, `snapshots/` and the folders set aside before. */
const keptOf = (device: Device): unknown[] =>
  [doc('backups'), SNAPSHOTS, ...OLDER].flatMap((folder) => contentOf(device, folder));

/** Where the staged data is now; null if it is nowhere. */
function restoredAt({ stat }: Pick<Device, 'stat'>): string | null {
  const found = stat.snapshot().find(([, entry]) => 'tag' in entry && entry.tag?.id === 'restored');
  return found === undefined ? null : found[0];
}

const renamesOf = ({ files }: Device): string[] =>
  files.log.filter((entry) => entry.startsWith('rename '));
const changesOf = ({ files }: Device): string[] =>
  files.log.filter((entry) => !entry.startsWith('read-header'));

/** Expects that the repair refused and renamed, deleted and created nothing. */
async function expectUntouched(
  device: Device,
  failure: string,
  options?: Parameters<Device['repair']>[0],
): Promise<void> {
  const before = device.stat.snapshot();
  expect(await device.repair(options)).toEqual({ status: 'failed', failure, news: null });
  expect(changesOf(device)).toEqual([]);
  expect(device.stat.snapshot()).toEqual(before);
}

describe.each([
  ['no other folder', () => undefined],
  ['data.damaged-* folders', addOlderFolders],
])('restore-staging/ is the only data set, next to %s (ADR-0057 §3)', (_label, change) => {
  it('sets one without a number aside, and the state is the one from before', async () => {
    const device = deviceWith(null, change);
    const kept = keptOf(device);
    const staged = contentOf(device, STAGING).length;

    expect(await device.repair()).toEqual(UNDONE);

    expect(renamesOf(device)).toEqual([`rename restore-staging data.damaged-${NOW}-unused`]);
    expect(restoredAt(device)).toBe(real(UNUSED));
    // Nothing in it was deleted.
    expect(contentOf(device, UNUSED)).toHaveLength(staged);
    expect([device.stat.lstat(DATA), device.stat.lstat(STAGING)]).toEqual([null, null]);
    expect(keptOf(device)).toEqual(kept);
    expect(device.reports).toEqual([]);
    // The start goes on with its own check, which ends as `data-folder-unexpected`.
    expect(await device.repair()).toEqual({ status: 'not-needed' });
  });

  it('makes one with a number data/ and says "restored" without a marker', async () => {
    const device = deviceWith(CREATED_AT, change);
    const kept = keptOf(device);

    expect(await device.repair()).toEqual({ status: 'restored' });

    expect(renamesOf(device)).toEqual(['rename restore-staging data']);
    expect(restoredAt(device)).toBe(real(DATA));
    expect(keptOf(device)).toEqual(kept);
    expect(await device.repair()).toEqual({ status: 'not-needed' });
  });

  it('ends at any step, and every next start leads to the same state', async () => {
    for (const number of [null, CREATED_AT]) {
      const whole = deviceWith(number, (stat) => {
        change(stat);
        stat.addFile(real(CHECK_STARTED), 0);
      });
      const kept = keptOf(whole);
      await whole.repair();
      const steps = changesOf(whole).length;
      expect(steps).toBe(2);

      for (let end = 0; end <= steps; end += 1) {
        const device = deviceWith(number, (stat) => {
          change(stat);
          stat.addFile(real(CHECK_STARTED), 0);
        });
        await device.repair({}, end);
        expect([end, keptOf(device)]).toEqual([end, kept]);

        // A second start that ends at once, then one that runs.
        await device.repair({}, 0);
        await device.repair();
        expect([end, keptOf(device)]).toEqual([end, kept]);
        expect([end, restoredAt(device)]).toEqual([end, restoredAt(whole)]);
        expect([end, device.stat.lstat(DATA) === null]).toEqual([end, number === null]);
        expect(await device.repair()).toEqual({ status: 'not-needed' });
      }
    }
  });
});

describe('the name of a restore-staging/ that is set aside (ADR-0057 §3)', () => {
  const HEADER_CUT_SHORT = craftDatabase(60);
  type NameCase = readonly [
    label: string,
    change: (stat: Stat, files: FakeSwapFiles) => void,
    suffix: '' | '-unused',
  ];

  const NAME_CASES: NameCase[] = [
    ['a whole home.db and files', () => undefined, '-unused'],
    ['only home.db', (stat) => stat.remove(real(`${STAGING}/files`)), '-unused'],
    ['an empty log', (stat) => stat.addFile(real(LOG), 0), '-unused'],
    [
      'a home.db that R5 to R7 were writing, with a journal in memory',
      (_stat, files) => {
        files.databaseHeader = withoutWalMode(craftDatabase(100));
      },
      '-unused',
    ],
    [
      'an empty home.db alone: R2 had just begun',
      (stat) => {
        stat.remove(real(`${STAGING}/files`));
        stat.addFile(real(`${STAGING}/home.db`), 0);
      },
      '-unused',
    ],
    ['an empty home.db next to files/', (stat) => stat.addFile(real(`${STAGING}/home.db`), 0), ''],
    ['a log with content', (stat) => stat.addFile(real(LOG), 32), ''],
    ['a folder at the name of the log', (stat) => stat.addDirectory(real(LOG)), ''],
    ['a log that cannot be looked at', (s) => s.failOn('lstat', LOG, new InjectedFailure()), ''],
    [
      'an empty folder',
      (stat) => {
        stat.remove(real(`${STAGING}/home.db`));
        stat.remove(real(`${STAGING}/files`));
      },
      '',
    ],
    ['no home.db', (stat) => stat.remove(real(`${STAGING}/home.db`)), ''],
    [
      'a home.db cut short',
      (stat, files) => {
        stat.addFile(real(`${STAGING}/home.db`), HEADER_CUT_SHORT.length);
        files.databaseHeader = HEADER_CUT_SHORT;
      },
      '',
    ],
    [
      'a header no restore lets through',
      (_stat, files) => {
        files.databaseHeader = new Uint8Array(100);
      },
      '',
    ],
  ];

  it.each(NAME_CASES)('%s: "%s"', async (_label, change, suffix) => {
    const device = deviceWith(null);
    change(device.stat, device.files);
    const kept = keptOf(device);

    expect(await device.repair()).toEqual(suffix === '' ? UNDONE_WITH_ENTRIES : UNDONE);

    expect(renamesOf(device)).toEqual([`rename restore-staging data.damaged-${NOW}${suffix}`]);
    expect(device.stat.lstat(DATA)).toBeNull();
    expect(keptOf(device)).toEqual(kept);
  });

  // `-unused` keeps a folder from counting as earlier data (`showsEarlierData`), so the two rules
  // (`stagingWasNeverUsed` in both files) must not drift apart. Only an empty folder has no name there.
  it.each(NAME_CASES.filter(([label]) => label !== 'an empty folder'))(
    'the leftover cleanup next to a data/ gives the same name: %s: "%s"',
    (_label, change, suffix) => {
      const { files, stat } = deviceWith(null, (device) => {
        device.addFile(real(`${DATA}/home.db`), 4096);
      });
      change(stat, files);
      const cleanupFiles = leftoverFilesOf(files);
      const { databaseHeader: header } = files;

      const result = runLeftoverCleanup({
        files: {
          ...cleanupFiles,
          readStart: (path, length) => {
            const read = cleanupFiles.readStart(path, length);
            return header instanceof Uint8Array ? { ...read, start: header } : read;
          },
        },
        now: () => NOW,
        reportError: () => undefined,
        snapshotWritesSettled: () => false,
      });

      expect(result).toBe('done');
      expect(restoredAt({ stat })).toBe(real(`${ASIDE}${suffix}`));
    },
  );

  it('counts it as used if the header cannot be read a second time', async () => {
    const device = deviceWith(null);
    const { readHeader } = device.files;
    let reads = 0;
    device.files.readHeader = (path) => {
      reads += 1;
      if (reads > 1) throw new InjectedFailure();
      return readHeader(path);
    };

    expect(await device.repair()).toEqual(UNDONE_WITH_ENTRIES);

    expect(restoredAt(device)).toBe(real(ASIDE));
  });

  it('takes the next free name', async () => {
    const device = deviceWith(null, (stat) => stat.addDirectory(real(UNUSED)));

    expect(await device.repair()).toEqual(UNDONE);

    expect(restoredAt(device)).toBe(real(doc(`data.damaged-${NOW + 1}-unused`)));
  });
});

describe('everything else stays as before ADR-0057', () => {
  it.each<[string, (stat: Stat) => void]>([
    ['no snapshots/', (stat) => stat.remove(real(SNAPSHOTS))],
    [
      'a file at snapshots/',
      (stat) => {
        stat.remove(real(SNAPSHOTS));
        stat.addFile(real(SNAPSHOTS), 1);
      },
    ],
    [
      'a link at snapshots/',
      (stat) => {
        stat.move(real(SNAPSHOTS), real(doc('elsewhere')));
        stat.addSymlink(real(SNAPSHOTS), real(doc('elsewhere')));
      },
    ],
    ['snapshots/ that cannot be confirmed', (s) => s.failOn('realpath', SNAPSHOTS, new Error())],
    ['an old restore.json', (stat) => stat.addFile(real(MARKER), 200)],
    ['an old restore-rollback.json', (stat) => stat.addFile(real(ROLLBACK), 200)],
    ['data.failed/', (stat) => stat.addFile(real(`${FAILED}/home.db`), 4096)],
  ])('touches nothing with %s, in both modes', async (_label, change) => {
    await expectUntouched(deviceWith(null, change), 'no-data');
    await expectUntouched(deviceWith(null, change), 'no-data', RETRY);
  });

  it.each<[string, string]>([
    ['data.previous/', PREVIOUS],
    ['data.discard/', DISCARD],
  ])('opens %s and says nothing of missing earlier data', async (_label, folder) => {
    const device = deviceWith(null, (stat) => stat.addFile(real(`${folder}/home.db`), 4096));

    expect(await device.repair()).toEqual({ status: 'undone', entriesAside: false });

    expect(renamesOf(device)).toEqual([
      `rename ${folder.slice(doc('').length)} data`,
      `rename restore-staging data.damaged-${NOW}`,
    ]);
  });

  it('says only "repaired" if a numbered staging wins without snapshots/', async () => {
    const device = deviceWith(CREATED_AT, (stat) => stat.remove(real(SNAPSHOTS)));

    expect(await device.repair()).toEqual({ status: 'repaired' });
  });

  it('touches nothing while the header cannot be read, and goes on once it can', async () => {
    for (const number of [null, CREATED_AT]) {
      const device = deviceWith(number);
      device.files.databaseHeader = new InjectedFailure();

      await expectUntouched(device, 'read-number');
      await expectUntouched(device, 'no-data', RETRY);

      device.files.databaseHeader = null;
      expect(await device.repair()).toEqual(number === null ? UNDONE : { status: 'restored' });
    }
  });
});

describe('a rename fails', () => {
  it('ends the repair and tries again at the next start: setting aside', async () => {
    const device = deviceWith(null);
    device.files.failOn('rename', STAGING);
    const before = device.stat.snapshot();

    for (let start = 0; start < 2; start += 1) {
      expect(await device.repair()).toEqual({
        status: 'failed',
        failure: 'staging-aside',
        news: null,
      });
      expect(device.stat.snapshot()).toEqual(before);
    }
    expect(device.reports.at(-1)).toEqual({
      name: 'InjectedFailure',
      code: 'restoreSwapStepFailed',
      step: 'staging-aside',
    });
  });

  it('ends the repair and tries again at the next start: to data/', async () => {
    const device = deviceWith(CREATED_AT);
    device.files.failOn('rename', STAGING);
    const before = device.stat.snapshot();

    for (let start = 0; start < 2; start += 1) {
      expect(await device.repair()).toEqual({
        status: 'failed',
        failure: 'staging-to-data',
        news: null,
      });
      expect(device.stat.snapshot()).toEqual(before);
    }
  });

  /** Makes every rename land and report a failure all the same. */
  const landingRenames = (device: Device): void => {
    const { rename } = device.files;
    device.files.rename = (from, to) => {
      rename(from, to);
      throw new InjectedFailure();
    };
  };

  it('keeps the news if the setting aside landed although it reported a failure', async () => {
    const device = deviceWith(null, (stat) => stat.addFile(real(LOG), 32));
    const kept = keptOf(device);
    landingRenames(device);

    expect(await device.repair()).toEqual({
      status: 'failed',
      failure: 'staging-aside',
      news: UNDONE_WITH_ENTRIES,
    });

    expect(restoredAt(device)).toBe(real(ASIDE));
    expect(keptOf(device)).toEqual(kept);
    expect(await device.repair()).toEqual({ status: 'not-needed' });
  });

  it('keeps the news if the rename to data/ landed although it reported a failure', async () => {
    const device = deviceWith(CREATED_AT);
    landingRenames(device);

    expect(await device.repair()).toEqual({
      status: 'failed',
      failure: 'staging-to-data',
      news: { status: 'restored' },
    });

    expect(restoredAt(device)).toBe(real(DATA));
    expect(await device.repair()).toEqual({ status: 'not-needed' });
  });
});

describe('the copies in snapshots/ (ADR-0057 §5)', () => {
  const fails = (device: Device): void => device.files.failOn('rename', STAGING);

  it.each<[string, (device: Device) => void]>([
    ['works', () => undefined],
    ['fails', fails],
    // Copies may be there all the same.
    ['works, but nobody can confirm snapshots/', ({ stat }) => stat.remove(real(SNAPSHOTS))],
    // None of them says that the missing data is still there.
    ['works next to restore.json', ({ stat }) => stat.addFile(real(MARKER), 200)],
    ['works next to restore-rollback.json', ({ stat }) => stat.addFile(real(ROLLBACK), 200)],
    ['works next to data.failed/', ({ stat }) => stat.addFile(real(`${FAILED}/home.db`), 4096)],
    ['works next to data.discard/', ({ stat }) => stat.addFile(real(`${DISCARD}/home.db`), 4096)],
  ])('are kept from right before the rename to data/, if it %s', async (_label, change) => {
    const device = deviceWith(CREATED_AT);
    change(device);

    await device.repair();

    expect(device.keptWith).toEqual(['no data/']);
  });

  it('renames nothing if they cannot be kept', async () => {
    const device = deviceWith(CREATED_AT);
    const before = device.stat.snapshot();

    const outcome = await device.repair({
      keepSnapshots: () => {
        throw new InjectedFailure();
      },
    });

    expect(outcome).toEqual({ status: 'failed', failure: 'staging-to-data', news: null });
    expect(device.stat.snapshot()).toEqual(before);
  });

  it.each<[string, number | null, (stat: Stat) => void]>([
    ['the staging is set aside', null, () => undefined],
    ['there is a data/', CREATED_AT, (stat) => addWithMarker(stat, DATA)],
    ['there is a data.previous/', CREATED_AT, (stat) => addWithMarker(stat, PREVIOUS)],
  ])('follow the normal retention if %s', async (_label, number, change) => {
    const device = deviceWith(number, change);

    expect((await device.repair()).status).not.toBe('failed');

    expect(device.keptWith).toEqual([]);
  });

  function addWithMarker(stat: Stat, folder: string): void {
    stat.addFile(real(`${folder}/home.db`), 4096);
    stat.addFile(real(MARKER), 200);
  }
});

describe('a data.damaged-<ms>-unread/ next to it (ADR-0057 §1)', () => {
  const withUnread = (stat: Stat): void => {
    addOlderFolders(stat);
    stat.addFile(real(`${UNREAD}/home.db`), 4096);
    stat.setTag(real(UNREAD), { id: 'unread' });
  };
  const unreadAt = ({ stat }: Device): string | undefined =>
    stat.snapshot().find(([, entry]) => 'tag' in entry && entry.tag?.id === 'unread')?.[0];

  it('says that newer entries may be there, and gives the folder its plain name last', async () => {
    const device = deviceWith(null, withUnread);
    const kept = keptOf(device);
    const content = contentOf(device, UNREAD).length;

    expect(await device.repair()).toEqual(UNDONE_WITH_ENTRIES);

    expect(renamesOf(device)).toEqual([
      `rename restore-staging data.damaged-${NOW}-unused`,
      `rename data.damaged-1700000000000-unread data.damaged-${NOW}`,
    ]);
    expect(unreadAt(device)).toBe(real(ASIDE));
    expect(contentOf(device, ASIDE)).toHaveLength(content);
    expect(keptOf(device)).toEqual(kept);
  });

  it('only reports it if that rename fails, and tells it again', async () => {
    const device = deviceWith(null, withUnread);
    device.files.failOn('rename', UNREAD);

    expect(await device.repair()).toEqual(UNDONE_WITH_ENTRIES);

    expect(device.reports).toEqual([
      { name: 'InjectedFailure', code: 'restoreSwapStepFailed', step: 'unread-named' },
    ]);
    expect(unreadAt(device)).toBe(real(UNREAD));
  });

  it('leaves the name next to a staging with a number', async () => {
    const device = deviceWith(CREATED_AT, withUnread);
    const kept = keptOf(device);

    expect(await device.repair()).toEqual({ status: 'restored' });

    expect(renamesOf(device)).toEqual(['rename restore-staging data']);
    expect(unreadAt(device)).toBe(real(UNREAD));
    expect(keptOf(device)).toEqual(kept);
  });

  it('says the same on a retry that cannot read the names', async () => {
    const device = deviceWith(null);
    device.files.list = () => {
      throw new InjectedFailure();
    };

    await expectUntouched(device, 'read-state');
    expect(await device.repair(RETRY)).toEqual(UNDONE_WITH_ENTRIES);

    expect(restoredAt(device)).toBe(real(UNUSED));
  });
});
