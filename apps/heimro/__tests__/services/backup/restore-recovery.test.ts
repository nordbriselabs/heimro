/**
 * The start repair by itself (ADR-0055 §3), on every state its names can form. What a restore, the end
 * of the app and a power loss really leave is in `restore-recovery-crashes.test.ts`.
 */
import { describe, expect, it } from '@jest/globals';

import type { BackupReport } from '../../../services/backup/backup-service';
import { readDataFoldersAside } from '../../../services/backup/data-folders-aside';
import type { RestoreMarkerReading } from '../../../services/backup/restore-marker';
import {
  recoverInterruptedRestore,
  type RestoreRecoveryOptions,
  type RestoreRecoveryOutcome,
} from '../../../services/backup/restore-recovery';
import { createFakeFileTree } from '../../../test-support/fake-file-tree';
import {
  CHECK_STARTED,
  createFakeSwapFiles,
  CREATED_AT,
  DATA,
  DISCARD,
  doc,
  DOCUMENT,
  FAILED,
  InjectedFailure,
  MARKER,
  markerFor,
  PENDING,
  PREVIOUS,
  real,
  ROLLBACK,
  SAFETY,
  setNumber,
  STAGING,
  type FakeSwapFiles,
  type Mutation,
} from '../../../test-support/fake-restore-swap';

const NOW = 1_798_999_999_999;
const aside = (later = 0): string => doc(`data.damaged-${NOW + later}`);

/** The folders of a restore, by the letters the tests below name them with. */
const FOLDERS = { d: DATA, p: PREVIOUS, s: STAGING, f: FAILED, x: DISCARD };
type Letter = keyof typeof FOLDERS;
const LETTERS = Object.keys(FOLDERS) as Letter[];

const MARKERS = {
  marker: [MARKER],
  rollback: [ROLLBACK],
  both: [MARKER, ROLLBACK],
  none: [],
} as const;
type Markers = keyof typeof MARKERS;

const VALID: RestoreMarkerReading = { status: 'valid', marker: markerFor('zip') };
const UNREADABLE: RestoreMarkerReading = { status: 'unreadable', reason: 'syntax' };

interface Device {
  readonly files: FakeSwapFiles;
  readonly reports: BackupReport[];
  /** Runs the repair; `endAfter` renames and deletes the app ends. */
  repair(
    options?: Partial<Pick<RestoreRecoveryOptions, 'readMarker' | 'unreadableHeader' | 'now'>>,
    endAfter?: number,
  ): Promise<RestoreRecoveryOutcome>;
}

/**
 * A device with the folders in `letters`, each tagged with its letter. Those in `numbered` have a
 * number, `CREATED_AT` unless they say another one.
 */
function deviceWith(
  markers: Markers,
  letters: string,
  numbered: Partial<Record<Letter, number>> = {},
): Device {
  const files = createFakeSwapFiles();
  const stat = files.fileStat;
  for (const letter of letters.split('') as Letter[]) {
    const folder = FOLDERS[letter];
    stat.addFile(real(`${folder}/home.db`), 4096);
    stat.setTag(real(folder), { id: letter });
    const number = numbered[letter];
    if (number !== undefined) setNumber(stat, folder, number);
  }
  for (const path of [...MARKERS[markers], CHECK_STARTED]) stat.addFile(real(path), 0);
  stat.addFile(real(PENDING), 500);
  stat.addFile(real(SAFETY), 400);
  const reports: BackupReport[] = [];
  return {
    files,
    reports,
    repair: (options = {}, endAfter = Number.POSITIVE_INFINITY) => {
      files.log.length = 0;
      files.crashAfter(endAfter);
      return recoverInterruptedRestore({
        files,
        readMarker: async () => VALID,
        now: () => NOW,
        unreadableHeader: 'refuse',
        keepSnapshots: () => undefined,
        report: (entry) => reports.push(entry),
        ...options,
      });
    },
  };
}

/** Makes the delete of each marker fail after `change`, which can also delete it. */
function failDelete({ files }: Device, change: (path: string) => void = () => undefined): void {
  const { removeFile } = files;
  files.removeFile = (path) => {
    if (path !== MARKER && path !== ROLLBACK) return removeFile(path);
    change(path);
    throw new InjectedFailure();
  };
}

/** Which folder, by its letter, is `data/` now; null for none. */
const openedIn = ({ files }: Device): string | null => files.fileStat.tagAt(real(DATA)).id ?? null;

/** The letters of every folder that is still there, under whatever name. */
function keptIn({ files }: Device): string {
  const letters = files.fileStat
    .snapshot()
    .flatMap(([, entry]) => ('tag' in entry && entry.tag?.id !== undefined ? [entry.tag.id] : []));
  return letters.sort().join('');
}

const changesOf = ({ files }: Device): string[] =>
  files.log.filter((entry) => !entry.startsWith('read-header'));

/** Expects a refusal: nothing was renamed, deleted or created. */
async function expectUntouched(
  device: Device,
  failure: string,
  options?: Parameters<Device['repair']>[0],
): Promise<void> {
  const before = device.files.fileStat.snapshot();
  expect(await device.repair(options)).toEqual({ status: 'failed', failure, news: null });
  expect(changesOf(device)).toEqual([]);
  expect(device.files.fileStat.snapshot()).toEqual(before);
  expect(device.reports).toEqual([
    { name: expect.any(String), code: 'restoreRecoveryRefused', step: failure },
  ]);
}

describe('recoverInterruptedRestore – which data wins (ADR-0055 §3)', () => {
  const combinations = LETTERS.reduce<string[]>(
    (sets, letter) => [...sets, ...sets.map((set) => set + letter)],
    [''],
  );
  const numbers: Partial<Record<Letter, number>>[] = [
    {},
    { d: CREATED_AT },
    { s: CREATED_AT },
    // Another restore's: only that there is a number counts.
    { d: 7, s: 9 },
  ];

  /** The folder that has to be opened: the rule of ADR-0055 as an order, not as steps. */
  function winnerOf(letters: string, numbered: Partial<Record<Letter, number>>): Letter | null {
    const has = (letter: Letter): boolean => letters.includes(letter);
    if (has('s') && numbered.s !== undefined) return 's';
    if (has('d') && numbered.d !== undefined) return 'd';
    return (['p', 'd', 'x'] as const).find(has) ?? null;
  }

  it.each(Object.keys(MARKERS) as Markers[])(
    'with markers "%s", every combination of folders and numbers, readable marker or not',
    async (markers) => {
      const results = new Set<string>();
      for (const letters of combinations) {
        for (const numbered of numbers) {
          for (const reading of [VALID, UNREADABLE]) {
            const label = `${letters} ${JSON.stringify(numbered)} ${reading.status}`;
            const create = (): Device => deviceWith(markers, letters, numbered);
            const readMarker = async (): Promise<RestoreMarkerReading> => reading;
            const device = create();
            const zips = [PENDING, SAFETY].map((path) => device.files.fileStat.lstat(path));

            // Without a marker, `data/` alone or next to leftovers of the cleanup is a normal start.
            const isNormal =
              markers === 'none' &&
              !/[pf]/.test(letters) &&
              (letters.includes('d') || letters === '');
            if (isNormal) {
              expect([label, await device.repair({ readMarker })]).toEqual([
                label,
                { status: 'not-needed' },
              ]);
              expect(device.files.log).toEqual([]);
              results.add('not-needed');
              continue;
            }
            const winner = winnerOf(letters, numbered);
            if (winner === null) {
              await expectUntouched(device, 'no-data', { readMarker });
              results.add('no-data');
              continue;
            }

            const outcome = await device.repair({ readMarker });
            results.add(outcome.status);

            expect([label, outcome.status]).not.toEqual([label, 'failed']);
            expect([label, openedIn(device)]).toEqual([label, winner]);
            // Every folder is still there, and no ZIP was looked at.
            expect([label, keptIn(device)]).toEqual([label, letters.split('').sort().join('')]);
            const stat = device.files.fileStat;
            expect(stat.calls.filter((call) => call.includes('/backups'))).toHaveLength(2);
            expect([PENDING, SAFETY].map((path) => stat.lstat(path))).toEqual(zips);
            const changes = changesOf(device);
            expect(changes.filter((change) => !change.startsWith('rename '))).toEqual([
              'removeFile restore-check.started',
              ...(markers === 'rollback' || markers === 'both'
                ? ['removeFile restore-rollback.json']
                : []),
              ...(markers === 'marker' || markers === 'both' ? ['removeFile restore.json'] : []),
            ]);
            // Nothing is left to repair.
            for (const path of [PREVIOUS, STAGING, FAILED, DISCARD, CHECK_STARTED]) {
              expect([label, path, stat.lstat(path)]).toEqual([label, path, null]);
            }
            expect(await device.repair({ readMarker })).toEqual({ status: 'not-needed' });

            // Wherever the app ends, the next run opens the same data.
            for (let end = 0; end < changes.length; end += 1) {
              const ended = create();
              const outcome = await ended.repair({ readMarker }, end);
              // The last steps may all fail: what they leave is in no one's way. A marker or
              // `data.previous/` that stays is named then.
              if (outcome.status !== 'failed') {
                const left = [PREVIOUS, ...MARKERS[markers]].filter(
                  (path) => ended.files.fileStat.lstat(path) !== null,
                );
                expect((outcome.markersLeft ?? []).map(doc).sort()).toEqual([...left].sort());
                expect([label, end, openedIn(ended)]).toEqual([label, end, winner]);
              }
              await ended.repair({ readMarker });
              expect([label, end, openedIn(ended)]).toEqual([label, end, winner]);
              expect([label, end, keptIn(ended)]).toEqual([label, end, keptIn(device)]);
            }
          }
        }
      }
      const expected = ['restored', 'undone', 'repaired', 'no-data'];
      if (markers === 'none') expected.push('not-needed');
      for (const result of expected) {
        // Only a marker says which restore passed.
        const isPossible = result !== 'restored' || markers === 'marker' || markers === 'both';
        expect([result, results.has(result)]).toEqual([result, isPossible]);
      }
    },
  );

  it('renames in the order of the ADR, the marker deleted last', async () => {
    const device = deviceWith('both', 'dpsfx', { s: CREATED_AT });

    expect(await device.repair()).toEqual({ status: 'restored' });

    expect(changesOf(device)).toEqual([
      `rename data data.damaged-${NOW}`,
      'rename restore-staging data',
      `rename data.previous data.damaged-${NOW + 1}`,
      `rename data.failed data.damaged-${NOW + 2}`,
      `rename data.discard data.damaged-${NOW + 3}`,
      'removeFile restore-check.started',
      'removeFile restore-rollback.json',
      'removeFile restore.json',
    ]);
  });

  it('puts the old data back before it sets the rest aside', async () => {
    const device = deviceWith('marker', 'dps');

    expect(await device.repair()).toEqual({ status: 'undone', entriesAside: false });

    expect(changesOf(device).slice(0, 3)).toEqual([
      `rename data data.damaged-${NOW}`,
      'rename data.previous data',
      `rename restore-staging data.damaged-${NOW + 1}`,
    ]);
  });

  it('takes the next free number, whatever sits at the name', async () => {
    const device = deviceWith('marker', 'ds');
    device.files.fileStat.addFile(real(aside()), 1);
    device.files.fileStat.addSymlink(real(aside(1)), real(SAFETY));

    expect((await device.repair()).status).toBe('undone');

    expect(device.files.fileStat.tagAt(real(aside(2)))).toEqual({ id: 's' });
  });

  it('gives names the app finds again with a clock before 1970, and replaces nothing (#656)', async () => {
    const device = deviceWith('marker', 'dsfx');
    const { fileStat } = device.files;
    const EARLIER = doc('data.damaged-0');
    fileStat.addFile(real(`${EARLIER}/home.db`), 7);
    fileStat.setTag(real(EARLIER), { id: 'earlier' });

    expect((await device.repair({ now: () => -5 })).status).toBe('undone');

    const tree = createFakeFileTree();
    tree.stat.restore(fileStat.snapshot());
    const list = readDataFoldersAside({
      tree,
      documentDirectory: real(DOCUMENT),
      report: (entry) => device.reports.push(entry),
    });
    if (list.status !== 'read') throw new Error('test: expected a list');
    const found = list.folders.map(({ deletableName: name }) => [
      name,
      fileStat.tagAt(real(doc(name ?? 'none'))).id,
    ]);
    expect(found).toEqual([
      ['data.damaged-3', 'x'],
      ['data.damaged-2', 'f'],
      ['data.damaged-1', 's'],
      ['data.damaged-0', 'earlier'],
    ]);
    expect(fileStat.lstat(real(`${EARLIER}/home.db`))).toMatchObject({ size: 7 });
    expect(device.reports).toEqual([]);
  });

  it('is not needed with only restore-check.started, and leaves it to the cleanup', async () => {
    const device = deviceWith('none', 'd');

    expect(await device.repair()).toEqual({ status: 'not-needed' });

    expect(device.files.fileStat.lstat(CHECK_STARTED)).not.toBeNull();
  });

  it('counts a folder without home.db as one without a number', async () => {
    const device = deviceWith('marker', 'ds');
    device.files.fileStat.remove(real(`${STAGING}/home.db`));

    expect((await device.repair()).status).toBe('undone');

    expect(openedIn(device)).toBe('d');
  });
});

describe('recoverInterruptedRestore – what it tells the user', () => {
  const LOG = 'home.db-wal';

  type NewsCase = readonly [
    label: string,
    markers: Markers,
    letters: string,
    numbered: Partial<Record<Letter, number>>,
    reading: RestoreMarkerReading,
    status: string,
  ];

  it.each<NewsCase>([
    ['the number of the marker', 'marker', 'd', { d: CREATED_AT }, VALID, 'restored'],
    ['the number of another restore', 'marker', 'd', { d: 7 }, VALID, 'repaired'],
    ['the marker unreadable', 'marker', 'd', { d: CREATED_AT }, UNREADABLE, 'repaired'],
    ['no marker', 'none', 'dp', { d: CREATED_AT }, VALID, 'repaired'],
    ['only restore-rollback.json', 'rollback', 'd', { d: CREATED_AT }, VALID, 'repaired'],
    ['no number: taken back before', 'marker', 'd', {}, VALID, 'repaired'],
    ['only old data to put back: a run ended early', 'rollback', 'p', {}, VALID, 'undone'],
    ['a staging without a number', 'marker', 'ds', {}, UNREADABLE, 'undone'],
    ['restored data without a number', 'marker', 'dp', {}, VALID, 'undone'],
    ['restored data the rollback had moved', 'rollback', 'pf', {}, VALID, 'undone'],
    ['old data put back that has the number', 'marker', 'p', { p: CREATED_AT }, VALID, 'restored'],
  ])('%s', async (_label, markers, letters, numbered, reading, status) => {
    const device = deviceWith(markers, letters, numbered);

    expect((await device.repair({ readMarker: async () => reading })).status).toBe(status);
  });

  it.each<[string, Letter, number | 'folder' | 'unreadable' | null, boolean]>([
    ['the staging has no log', 's', null, false],
    ['the staging has an empty log', 's', 0, false],
    ['the staging has a log', 's', 4152, true],
    ['the data of a crashed check has a log', 'd', 4152, true],
    ['something else sits at the log', 's', 'folder', true],
    ['nobody knows the size of the log', 's', 'unreadable', true],
  ])('entries may be aside: %s', async (_label, letter, log, entriesAside) => {
    const device = deviceWith('marker', letter === 's' ? 'ds' : 'dp');
    const path = `${FOLDERS[letter]}/${LOG}`;
    const stat = device.files.fileStat;
    if (log === 'folder') stat.addDirectory(real(path));
    else if (log === 'unreadable') stat.failOn('lstat', path, new InjectedFailure());
    else if (log !== null) stat.addFile(real(path), log);

    expect(await device.repair()).toEqual({ status: 'undone', entriesAside });
  });

  it.each<[string, Letter, Mutation, string, object | null]>([
    ['restored', 's', 'removeFile', MARKER, { status: 'restored' }],
    ['undone', 'd', 'removeFile', MARKER, { status: 'undone', entriesAside: false }],
    ['nothing yet', 's', 'rename', DATA, null],
  ])('says what it did before a step failed: %s', async (_label, letter, mutation, path, news) => {
    const isStaging = letter === 's';
    const numbered = isStaging ? { s: CREATED_AT } : {};
    const device = deviceWith('marker', isStaging ? 'ds' : 'dp', numbered);
    device.files.failOn(mutation, path);
    // After a failed delete, the repair only fails if the state is unclear.
    failDelete(device, () => device.files.fileStat.addDirectory(real(PREVIOUS)));

    expect(await device.repair()).toMatchObject({ status: 'failed', news });
  });

  it.each<[string, Letter, string, string | null]>([
    ['the staging', 's', 'ds', null],
    ['data/', 'd', 'dp', 'data-aside'],
    ['data.failed/', 'f', 'df', null],
  ])(
    'says undone after a failed rename that landed, or that leaves the old data open: %s',
    async (_label, letter, letters, failure) => {
      for (const landed of [false, true]) {
        const device = deviceWith('marker', letters);
        device.files.fileStat.addFile(real(`${FOLDERS[letter]}/${LOG}`), 4152);
        const { rename } = device.files;
        device.files.rename = (from, to) => {
          if (landed) rename(from, to);
          throw new InjectedFailure();
        };

        const undone = { status: 'undone', entriesAside: true };
        expect(await device.repair()).toEqual(
          failure === null ? undone : { status: 'failed', failure, news: landed ? undone : null },
        );
      }
    },
  );

  it('does not say undone if nobody knows whether the failed rename moved the folder', async () => {
    const device = deviceWith('marker', 'ds');
    device.files.rename = () => {
      device.files.fileStat.failOn('lstat', STAGING, new InjectedFailure());
      throw new InjectedFailure();
    };

    expect(await device.repair()).toEqual({
      status: 'failed',
      failure: 'staging-aside',
      news: null,
    });
  });
});

describe('recoverInterruptedRestore – "undone" only over data from before the restore (#500)', () => {
  /** Newer than the number in `data/`, so of a later restore; and older. */
  const NEWER = CREATED_AT + 1;
  const OLDER = CREATED_AT - 1;
  const RETRY = { unreadableHeader: 'no-number' } as const;
  const LATER_VERSION: RestoreMarkerReading = { status: 'unknown-version', markerVersion: 2 };
  const markerAt = (createdAt: number): RestoreMarkerReading => ({
    status: 'valid',
    marker: markerFor('zip', createdAt),
  });

  /** A repair reads both markers: `restore.json` and `restore-rollback.json`. */
  const reading =
    (marker: RestoreMarkerReading, rollback = marker): RestoreRecoveryOptions['readMarker'] =>
    async (name) =>
      name === 'restore.json' ? marker : rollback;

  type Case = readonly [
    label: string,
    markers: Markers,
    letters: string,
    numbered: Partial<Record<Letter, number>>,
    readMarker: RestoreRecoveryOptions['readMarker'],
    /** With an empty log in the folder that goes aside, and with one that may hold entries. */
    expected: readonly [string, string],
  ];
  const N = CREATED_AT;
  const ASIDE = 'entries-aside';
  it.each<Case>([
    ['only data.failed/ came back', 'none', 'df', { d: N }, reading(VALID), ['repaired', ASIDE]],
    ['next to a staging', 'none', 'sf', { s: N }, reading(VALID), ['repaired', ASIDE]],
    [
      'the marker of its rollback came back too',
      'rollback',
      'df',
      { d: N },
      reading(VALID, markerAt(OLDER)),
      ['repaired', ASIDE],
    ],
    // From here on `data/` has the number of a restore before the one that was undone.
    [
      'old data, the rollback ended early',
      'rollback',
      'df',
      { d: N },
      reading(VALID, markerAt(NEWER)),
      ['undone', 'undone'],
    ],
    [
      'old data, the swap never began',
      'marker',
      'dsf',
      { d: N },
      reading(markerAt(NEWER)),
      ['undone', 'undone'],
    ],
    ['old data put back', 'none', 'pf', { p: N }, reading(UNREADABLE), ['undone', 'undone']],
    [
      'old data put back from data.discard/',
      'none',
      'xf',
      { x: N },
      reading(VALID),
      ['undone', 'undone'],
    ],
    // Nobody can tell the two apart, so the message claims nothing, but there is one.
    ['the marker is unreadable', 'marker', 'df', { d: N }, reading(UNREADABLE), [ASIDE, ASIDE]],
    [
      'the marker of the rollback is unreadable',
      'rollback',
      'df',
      { d: N },
      reading(VALID, UNREADABLE),
      [ASIDE, ASIDE],
    ],
    [
      'the marker of the rollback is of a later version',
      'rollback',
      'df',
      { d: N },
      reading(VALID, LATER_VERSION),
      [ASIDE, ASIDE],
    ],
  ])('%s', async (_label, markers, letters, numbered, readMarker, expected) => {
    for (const [index, size] of [0, 4152].entries()) {
      const device = deviceWith(markers, letters, numbered);
      device.files.fileStat.addFile(real(`${FAILED}/home.db-wal`), size);

      expect((await device.repair({ readMarker })).status).toBe(expected[index]);
      expect(keptIn(device)).toBe([...letters].sort().join(''));
    }
  });

  it.each(['data.previous/', 'data.failed/'])(
    'a left-over data.damaged-<ms>-unread/, with %s back: names the entries and takes the suffix away',
    async (back) => {
      const device = deviceWith('none', back === 'data.previous/' ? 'dp' : 'df', { d: N });
      const stat = device.files.fileStat;
      stat.addFile(real(`${doc('data.damaged-7-unread')}/home.db`), 4096);

      expect(await device.repair()).toEqual({ status: ASIDE });

      expect(stat.lstat(doc('data.damaged-7-unread'))).toBeNull();
      expect(stat.lstat(`${aside(1)}/home.db`)).not.toBeNull();
      expect(await device.repair()).toEqual({ status: 'not-needed' });
    },
  );

  it('the names cannot be read: "Erneut versuchen" names entries that may be aside', async () => {
    const device = deviceWith('none', 'dp', { d: N });
    const stat = device.files.fileStat;
    stat.addFile(real(`${doc('data.damaged-7-unread')}/home.db`), 4096);
    device.files.list = () => {
      throw new InjectedFailure();
    };

    expect(await device.repair(RETRY)).toEqual({ status: ASIDE });

    expect([openedIn(device), keptIn(device)]).toEqual(['d', 'dp']);
    expect(device.reports.map(({ step }) => step)).toEqual(['read-state']);
    // Nobody could find it, so a later repair that can tells of it once more.
    expect(stat.lstat(doc('data.damaged-7-unread'))).not.toBeNull();
  });

  it('the header of data/ cannot be read: it may be restored data, so nothing is claimed', async () => {
    const device = deviceWith('none', 'df', { d: N });
    device.files.fileStat.failOn('realpath', `${DATA}/home.db`, new InjectedFailure());

    expect(await device.repair(RETRY)).toEqual({ status: ASIDE });
  });

  it('claims nothing either if a later step fails, for the run that finishes the repair', async () => {
    const device = deviceWith('rollback', 'df', { d: N });
    device.files.fileStat.addFile(real(`${FAILED}/home.db-wal`), 4152);
    failDelete(device, () => device.files.fileStat.addDirectory(real(PREVIOUS)));

    expect(await device.repair({ readMarker: reading(VALID, markerAt(OLDER)) })).toMatchObject({
      status: 'failed',
      news: { status: ASIDE },
    });
  });

  it('reads restore-rollback.json only if its time decides the message', async () => {
    const read: string[] = [];
    const readMarker: RestoreRecoveryOptions['readMarker'] = async (name) => {
      read.push(name);
      return VALID;
    };

    await deviceWith('both', 'dpf').repair({ readMarker });
    expect(read).toEqual(['restore.json']);

    read.length = 0;
    await deviceWith('both', 'df', { d: 7 }).repair({ readMarker });
    expect(read).toEqual(['restore.json', 'restore-rollback.json']);
  });
});

describe('recoverInterruptedRestore – the app ended before the message (#500)', () => {
  it('says undone if only data.previous/ is left, since only a repair leaves that', async () => {
    for (const markers of Object.keys(MARKERS) as Markers[]) {
      const device = deviceWith(markers, 'dp');
      // The app ends after `data/` was set aside.
      await device.repair({}, 1);
      expect([openedIn(device), keptIn(device)]).toEqual([null, 'dp']);

      // Nobody looks at the log of the folder that is aside already.
      expect(await device.repair()).toEqual({ status: 'undone', entriesAside: true });
      expect(openedIn(device)).toBe('p');
      expect(await device.repair()).toEqual({ status: 'not-needed' });
    }
  });

  it('says nothing once the old data is back: the folder that is aside is the note', async () => {
    const device = deviceWith('none', 'dp');
    await device.repair({}, 2);

    expect(await device.repair()).toEqual({ status: 'not-needed' });
    expect([openedIn(device), keptIn(device)]).toEqual(['p', 'dp']);
  });
});

describe('recoverInterruptedRestore – refused with nothing touched', () => {
  it.each([PREVIOUS, STAGING, DATA, FAILED, DISCARD])('a file at %s', async (path) => {
    const device = deviceWith('marker', LETTERS.filter((l) => FOLDERS[l] !== path).join(''));
    device.files.fileStat.addFile(real(path), 1);

    await expectUntouched(device, 'unknown-state');
  });

  it.each([MARKER, ROLLBACK, CHECK_STARTED])('a folder or a link at %s', async (path) => {
    for (const type of ['folder', 'link'] as const) {
      const device = deviceWith('both', 'dp');
      const stat = device.files.fileStat;
      stat.remove(real(path));
      if (type === 'folder') stat.addDirectory(real(path));
      else stat.addSymlink(real(path), real(SAFETY));

      await expectUntouched(device, 'unknown-state');
    }
  });

  it('a link at data.previous/', async () => {
    const device = deviceWith('marker', 'd');
    device.files.fileStat.addSymlink(real(PREVIOUS), real(DATA));

    await expectUntouched(device, 'unknown-state');
  });

  it('a state that cannot be read', async () => {
    const device = deviceWith('marker', 'dp');
    device.files.fileStat.failOn('lstat', PREVIOUS, new InjectedFailure());
    const before = device.files.fileStat.snapshot();

    expect(await device.repair({ unreadableHeader: 'no-number' })).toMatchObject({
      status: 'failed',
      failure: 'read-state',
    });
    expect(device.files.fileStat.snapshot()).toEqual(before);
    expect(device.reports[0]?.name).toBe('Error');
  });

  it('a marker of a later app version, also in a retry', async () => {
    const readMarker = async () => ({ status: 'unknown-version', markerVersion: 2 }) as const;

    for (const unreadableHeader of ['refuse', 'no-number'] as const) {
      await expectUntouched(deviceWith('both', 'dps'), 'marker-version', {
        readMarker,
        unreadableHeader,
      });
    }
  });
});

describe('recoverInterruptedRestore – something cannot be read', () => {
  const withUnreadableHeader = (
    letter: 'd' | 's',
    letters: string,
    numbered: Partial<Record<Letter, number>> = { [letter]: CREATED_AT },
  ): Device => {
    const device = deviceWith('marker', letters, numbered);
    const path = `${FOLDERS[letter]}/home.db`;
    device.files.fileStat.failOn('realpath', path, new InjectedFailure());
    return device;
  };

  it('the header of the staging: the automatic run touches nothing, the retry counts it as no number', async () => {
    await expectUntouched(withUnreadableHeader('s', 'dps'), 'read-number');

    const device = withUnreadableHeader('s', 'dps');
    // No log is there, but the data may have passed and been used.
    expect(await device.repair({ unreadableHeader: 'no-number' })).toEqual({
      status: 'undone',
      entriesAside: true,
    });
    expect(openedIn(device)).toBe('p');
    expect(keptIn(device)).toBe('dps');
    expect(device.reports[0]).toEqual({
      name: 'Error',
      code: 'restoreRecoveryNotRead',
      step: 'read-number',
    });
  });

  it.each(['dp', 'dps', 'dpsfx'])(
    'the header of data/ next to data.previous/ (%s): the retry touches nothing either (#430)',
    async (letters) => {
      // An earlier start may have opened `data/` next to a `data.previous/` that was stuck then.
      for (const unreadableHeader of ['refuse', 'no-number'] as const) {
        for (const isStuck of [false, true]) {
          const device = withUnreadableHeader('d', letters);
          if (isStuck) device.files.failOn('rename', PREVIOUS);

          await expectUntouched(device, 'read-number', { unreadableHeader });
        }
      }
    },
  );

  it.each<[string, string, Partial<Record<Letter, number>>, Letter]>([
    ['the staging has a number', 'dps', { s: CREATED_AT }, 's'],
    ['there is no data.previous/', 'dsf', {}, 'd'],
  ])(
    'the header of data/, which decides nothing: the retry goes on, since %s',
    async (_label, letters, numbered, opened) => {
      const device = withUnreadableHeader('d', letters, numbered);

      expect((await device.repair({ unreadableHeader: 'no-number' })).status).not.toBe('failed');

      expect(openedIn(device)).toBe(opened);
      expect(keptIn(device)).toBe([...letters].sort().join(''));
    },
  );

  it.each<[string, () => Promise<RestoreMarkerReading>, number]>([
    ['cannot be read at all', () => Promise.reject(new InjectedFailure()), 1],
    ['is gone when it is read', async () => ({ status: 'missing' }), 0],
  ])('a marker that %s stops nothing', async (_label, readMarker, reported) => {
    const device = deviceWith('marker', 'dp', { d: CREATED_AT });

    expect(await device.repair({ readMarker })).toEqual({ status: 'repaired' });

    expect(openedIn(device)).toBe('d');
    expect(device.reports).toHaveLength(reported);
  });
});

describe('recoverInterruptedRestore – a step fails', () => {
  it.each<[string, string, Partial<Record<Letter, number>>, Mutation, string]>([
    ['data-aside', 'ds', { s: 1 }, 'rename', DATA],
    ['staging-to-data', 's', { s: 1 }, 'rename', STAGING],
    ['data-aside', 'dp', {}, 'rename', DATA],
    // Without a number in `data/` the old data wins, also if it cannot be moved (#430).
    ['previous-to-data', 'dp', {}, 'rename', PREVIOUS],
    ['previous-to-data', 'p', {}, 'rename', PREVIOUS],
    ['discard-to-data', 'x', {}, 'rename', DISCARD],
  ])('%s (%s): stops there and names the step', async (step, letters, numbered, mutation, path) => {
    const device = deviceWith('both', letters, numbered);
    device.files.failOn(mutation, path);

    expect(await device.repair()).toMatchObject({ status: 'failed', failure: step });

    expect(device.reports).toEqual([{ name: 'Error', code: 'restoreSwapStepFailed', step }]);
    expect(keptIn(device)).toBe(letters);
    expect(device.files.fileStat.lstat(MARKER)).not.toBeNull();
  });
});

describe('recoverInterruptedRestore – a rest that cannot be moved (#407)', () => {
  it.each<[string, string, Mutation, string, string]>([
    ['staging-aside', 'ps', 'rename', STAGING, 'undone'],
    ['failed-aside', 'pf', 'rename', FAILED, 'undone'],
    ['discard-aside', 'px', 'rename', DISCARD, 'undone'],
    ['delete-check-started', 'p', 'removeFile', CHECK_STARTED, 'undone'],
  ])(
    '%s: the old data opens at every start, the rest stays whole, and the news comes once',
    async (step, letters, mutation, path, status) => {
      const device = deviceWith('both', letters);
      device.files.failOn(mutation, path);

      expect(await device.repair()).toMatchObject({ status });

      const stat = device.files.fileStat;
      for (let start = 1; start <= 3; start += 1) {
        expect(openedIn(device)).toBe('p');
        expect(keptIn(device)).toBe([...letters].sort().join(''));
        expect([MARKER, ROLLBACK, PREVIOUS].map((name) => stat.lstat(name))).toEqual([
          null,
          null,
          null,
        ]);
        expect(stat.lstat(path)).not.toBeNull();
        // Only `data.failed/` makes the next start repair again.
        const again = path === FAILED ? 'repaired' : 'not-needed';
        expect(await device.repair()).toEqual({ status: again });
      }
      expect(device.reports[0]).toEqual({
        name: 'Error',
        code: 'restoreSwapStepFailed',
        step,
      });
    },
  );

  it('goes on with the other steps, also if all of them fail', async () => {
    const device = deviceWith('marker', 'dsfx');
    for (const path of [STAGING, FAILED, DISCARD]) device.files.failOn('rename', path);
    device.files.failOn('removeFile', CHECK_STARTED);

    expect(await device.repair()).toEqual({ status: 'undone', entriesAside: false });

    expect(device.reports.map(({ step }) => step)).toEqual([
      'staging-aside',
      'failed-aside',
      'discard-aside',
      'delete-check-started',
    ]);
    expect([openedIn(device), keptIn(device)]).toEqual(['d', 'dfsx']);
  });

  it('never opens the old data while a staging with a number cannot be renamed', async () => {
    for (const letters of ['dps', 'ps', 'ds']) {
      const device = deviceWith('marker', letters, { s: CREATED_AT });
      device.files.failOn('rename', STAGING);

      for (let start = 0; start < 3; start += 1) {
        expect(await device.repair()).toMatchObject({
          status: 'failed',
          failure: 'staging-to-data',
        });
        expect([openedIn(device), keptIn(device)]).toEqual([null, letters]);
      }
    }
  });

  it('opens nothing if the staging may have a number, since its header cannot be read', async () => {
    const device = deviceWith('marker', 'ds', { s: CREATED_AT });
    device.files.fileStat.failOn('realpath', `${STAGING}/home.db`, new InjectedFailure());
    device.files.failOn('rename', STAGING);

    expect(await device.repair({ unreadableHeader: 'no-number' })).toMatchObject({
      status: 'failed',
      failure: 'staging-aside',
    });
    expect(device.files.fileStat.lstat(MARKER)).not.toBeNull();
  });

  type Stat = FakeSwapFiles['fileStat'];
  it.each<[string, (stat: Stat) => void]>([
    ['data/ is gone', (stat) => stat.remove(real(DATA))],
    ['data/ cannot be confirmed', (s) => s.failOn('realpath', DATA, new InjectedFailure())],
    ['data.previous/ is there', (stat) => stat.addDirectory(real(PREVIOUS))],
    ['the staging is unclear', (s) => s.failOn('realpath', STAGING, new InjectedFailure())],
  ])('keeps the marker and opens nothing if the state is unclear: %s', async (_label, change) => {
    const device = deviceWith('marker', 'ds');
    device.files.rename = () => {
      change(device.files.fileStat);
      throw new InjectedFailure();
    };

    expect(await device.repair()).toMatchObject({ status: 'failed', failure: 'staging-aside' });

    expect(device.files.fileStat.lstat(MARKER)).not.toBeNull();
    expect(changesOf(device)).toEqual([]);
  });
});

describe('recoverInterruptedRestore – a staging with an unreadable header (#441)', () => {
  const RETRY = { unreadableHeader: 'no-number' } as const;
  const TOLD = { status: 'undone', entriesAside: true } as const;
  const UNREAD = `${aside()}-unread`;

  const withUnreadStaging = (
    markers: Markers,
    letters: string,
    numbered: Partial<Record<Letter, number>> = {},
  ): Device => {
    const device = deviceWith(markers, letters, numbered);
    const { fileStat } = device.files;
    fileStat.failOn('realpath', `${STAGING}/home.db`, new InjectedFailure());
    return device;
  };
  /** A device on which an earlier run ended after it had set the staging aside. */
  const withUnreadFolder = (
    markers: Markers,
    letters: string,
    numbered: Partial<Record<Letter, number>> = {},
  ): Device => {
    const device = deviceWith(markers, letters, numbered);
    device.files.fileStat.addFile(real(`${UNREAD}/home.db`), 4096);
    return device;
  };
  const has = ({ files }: Device, path: string): boolean => files.fileStat.lstat(path) !== null;

  it('sets it aside before every other step', async () => {
    const device = withUnreadStaging('none', 'dpsfx');

    expect(await device.repair(RETRY)).toEqual(TOLD);

    expect(changesOf(device).filter((entry) => entry.startsWith('rename'))).toEqual([
      `rename restore-staging data.damaged-${NOW}-unread`,
      `rename data data.damaged-${NOW}`,
      'rename data.previous data',
      `rename data.failed data.damaged-${NOW + 1}`,
      `rename data.discard data.damaged-${NOW + 2}`,
      `rename data.damaged-${NOW}-unread data.damaged-${NOW + 3}`,
    ]);
    expect([openedIn(device), keptIn(device)]).toEqual(['p', 'dfpsx']);
  });

  it('touches nothing if no other data set is there', async () => {
    for (const markers of ['none', 'marker'] as const) {
      const device = withUnreadStaging(markers, 'sf');
      const before = device.files.fileStat.snapshot();

      expect(await device.repair(RETRY)).toMatchObject({ status: 'failed', failure: 'no-data' });

      expect(changesOf(device)).toEqual([]);
      expect(device.files.fileStat.snapshot()).toEqual(before);
    }
  });

  it('tells it at the next start if the run that set it aside ended closed', async () => {
    const device = withUnreadStaging('marker', 'ps');
    device.files.failOn('removeFile', MARKER);
    // A power loss could undo the rename, so this run opens nothing next to a marker that stays.
    expect(await device.repair(RETRY)).toMatchObject({ failure: 'delete-marker', news: TOLD });
    expect(has(device, UNREAD)).toBe(true);

    expect(await device.repair()).toEqual({ ...TOLD, markersLeft: ['restore.json'] });
    expect([openedIn(device), keptIn(device), has(device, UNREAD)]).toEqual(['p', 'ps', false]);

    expect(await device.repair()).toEqual({ status: 'repaired', markersLeft: ['restore.json'] });
  });

  it('tells it again rather than never if the folder cannot get its plain name', async () => {
    const device = withUnreadFolder('marker', 'd');
    device.files.failOn('rename', UNREAD);
    device.files.failOn('removeFile', MARKER);

    for (let start = 0; start < 2; start += 1) {
      expect(await device.repair()).toMatchObject(TOLD);
      expect(device.reports.at(-1)).toEqual({
        name: 'Error',
        code: 'restoreSwapStepFailed',
        step: 'unread-named',
      });
      expect(has(device, UNREAD)).toBe(true);
    }
  });

  it.each<[string, Markers, string, Partial<Record<Letter, number>>, string]>([
    ['the restored data of the marker', 'marker', 'dp', { d: CREATED_AT }, 'restored'],
    ['a staging with a number', 'none', 'ps', { s: CREATED_AT }, 'repaired'],
  ])('keeps the name while it is not told, since %s opens', async (...args) => {
    const [, markers, letters, numbered, status] = args;
    const device = withUnreadFolder(markers, letters, numbered);

    expect(await device.repair()).toEqual({ status });

    expect(has(device, UNREAD)).toBe(true);
  });

  describe('the names in the document directory cannot be read', () => {
    const NOT_LISTED = {
      name: 'Error',
      code: 'restoreRecoveryNotRead',
      step: 'read-state',
    };
    const withoutNames = (device: Device): Device => {
      device.files.list = () => {
        throw new InjectedFailure();
      };
      return device;
    };

    it('the automatic run touches nothing, with and without such a folder', async () => {
      await expectUntouched(withoutNames(withUnreadFolder('marker', 'p')), 'read-state');
      await expectUntouched(withoutNames(deviceWith('marker', 'p')), 'read-state');
    });

    it.each<[string, Markers, string, Partial<Record<Letter, number>>, Letter]>([
      ['data.previous/ alone', 'marker', 'p', {}, 'p'],
      ['data.discard/ alone', 'none', 'x', {}, 'x'],
    ])('the retry opens the data and says that entries may be aside: %s', async (...args) => {
      const [, markers, letters, numbered, data] = args;
      const readMarker = async () => UNREADABLE;
      const device = withoutNames(withUnreadFolder(markers, letters, numbered));

      expect(await device.repair({ ...RETRY, readMarker })).toEqual(TOLD);

      expect([openedIn(device), keptIn(device)]).toEqual([data, letters]);
      expect(device.reports).toEqual([NOT_LISTED]);
      // Nobody could find it, so a later repair that can tells it once more.
      expect(has(device, UNREAD)).toBe(true);
    });

    it.each<[string, Markers, string, Partial<Record<Letter, number>>, string]>([
      ['the restored data of the marker', 'marker', 'dp', { d: CREATED_AT }, 'restored'],
      ['a staging with a number', 'none', 'ps', { s: CREATED_AT }, 'repaired'],
    ])('the retry does not say so if %s opens', async (...args) => {
      const [, markers, letters, numbered, status] = args;
      const device = withoutNames(deviceWith(markers, letters, numbered));

      expect(await device.repair(RETRY)).toEqual({ status });
    });

    it('the retry sets an unread staging aside first and gives it its plain name', async () => {
      const device = withoutNames(withUnreadStaging('none', 'ps'));

      expect(await device.repair(RETRY)).toEqual(TOLD);

      expect(changesOf(device).filter((entry) => entry.startsWith('rename'))).toEqual([
        `rename restore-staging data.damaged-${NOW}-unread`,
        'rename data.previous data',
        `rename data.damaged-${NOW}-unread data.damaged-${NOW}`,
      ]);
    });

    it('the retry moves nothing else while an unread staging is stuck', async () => {
      for (const letters of ['ps', 'xs', 'dps']) {
        const device = withoutNames(withUnreadStaging('none', letters));
        device.files.failOn('rename', STAGING);
        const before = device.files.fileStat.snapshot();

        for (let count = 0; count < 2; count += 1) {
          expect(await device.repair(RETRY)).toMatchObject({ failure: 'staging-aside' });
          expect(device.files.fileStat.snapshot()).toEqual(before);
        }
      }
    });

    it('the retry says it again next to a marker that stays', async () => {
      const device = withoutNames(deviceWith('marker', 'd'));
      device.files.failOn('removeFile', MARKER);

      for (let count = 0; count < 2; count += 1) {
        expect(await device.repair(RETRY)).toEqual({ ...TOLD, markersLeft: ['restore.json'] });
      }
    });
  });
});

describe('recoverInterruptedRestore – a marker that cannot be deleted (#430)', () => {
  const RESTORE_JSON = 'restore.json';
  const ROLLBACK_JSON = 'restore-rollback.json';

  type StuckCase = readonly [
    label: string,
    letters: string,
    numbered: Partial<Record<Letter, number>>,
    data: Letter,
    news: string,
  ];
  it.each<StuckCase>([
    ['a restore that has passed', 'dp', { d: CREATED_AT }, 'd', 'restored'],
    ['a restore whose swap was lost', 'ds', { s: CREATED_AT }, 's', 'restored'],
    ['a restore that is undone', 'dp', {}, 'p', 'undone'],
    ['old data that was put back', 'df', {}, 'd', 'undone'],
  ])(
    '%s: every start opens the same data, names the markers and tells the news once',
    async (_label, letters, numbered, data, news) => {
      for (const stuck of [[ROLLBACK], [MARKER], [ROLLBACK, MARKER]]) {
        const device = deviceWith('both', letters, numbered);
        for (const path of stuck) device.files.failOn('removeFile', path);
        const markersLeft = stuck.map((path) => (path === MARKER ? RESTORE_JSON : ROLLBACK_JSON));

        expect(await device.repair()).toMatchObject({ status: news, markersLeft });
        for (let start = 0; start < 3; start += 1) {
          expect([openedIn(device), keptIn(device)]).toEqual([data, [...letters].sort().join('')]);
          expect(await device.repair()).toEqual({ status: 'repaired', markersLeft });
        }

        const steps = stuck.map((path) =>
          path === MARKER ? 'delete-marker' : 'delete-rollback-marker',
        );
        expect(device.reports.slice(0, steps.length).map(({ step }) => step)).toEqual(steps);
      }
    },
  );

  it('says nothing if nothing at all can be moved or deleted, so it cannot repeat itself', async () => {
    const device = deviceWith('marker', 'dsf');
    for (const path of [STAGING, FAILED]) device.files.failOn('rename', path);
    for (const path of [MARKER, CHECK_STARTED]) device.files.failOn('removeFile', path);

    for (let start = 0; start < 3; start += 1) {
      expect(await device.repair()).toEqual({ status: 'repaired', markersLeft: [RESTORE_JSON] });
      expect([openedIn(device), keptIn(device)]).toEqual(['d', 'dfs']);
    }
  });

  it.each([
    [ROLLBACK_JSON, ROLLBACK],
    [RESTORE_JSON, MARKER],
  ])('tells the news once if only %s stays and nothing else changed', async (name, path) => {
    const device = deviceWith('both', 'd', { d: CREATED_AT });
    device.files.fileStat.remove(real(CHECK_STARTED));
    device.files.failOn('removeFile', path);

    expect(await device.repair()).toEqual({ status: 'restored', markersLeft: [name] });
    for (let start = 0; start < 3; start += 1) {
      expect(await device.repair()).toEqual({ status: 'repaired', markersLeft: [name] });
    }
  });

  it('stays closed in the run that set a staging with an unreadable header aside', async () => {
    const device = deviceWith('marker', 'ds');
    device.files.fileStat.failOn('realpath', `${STAGING}/home.db`, new InjectedFailure());
    device.files.failOn('removeFile', MARKER);

    expect(await device.repair({ unreadableHeader: 'no-number' })).toMatchObject({
      status: 'failed',
      failure: 'delete-marker',
      news: { status: 'undone', entriesAside: true },
    });
    expect([openedIn(device), keptIn(device)]).toEqual(['d', 'ds']);

    // The next run finds no such staging any more, so the app does not stay closed. It tells the news
    // once, since the app may have ended in between (#441).
    expect(await device.repair()).toEqual({
      status: 'undone',
      entriesAside: true,
      markersLeft: [RESTORE_JSON],
    });
    expect(await device.repair()).toEqual({ status: 'repaired', markersLeft: [RESTORE_JSON] });
  });

  it('opens in that run if the delete landed although it reported a failure', async () => {
    const device = deviceWith('marker', 'ds');
    device.files.fileStat.failOn('realpath', `${STAGING}/home.db`, new InjectedFailure());
    failDelete(device, (path) => device.files.fileStat.remove(real(path)));

    expect(await device.repair({ unreadableHeader: 'no-number' })).toEqual({
      status: 'undone',
      entriesAside: true,
    });
  });

  it('counts a delete that reported a failure but landed as done', async () => {
    const device = deviceWith('both', 'dp', { d: CREATED_AT });
    failDelete(device, (path) => device.files.fileStat.remove(real(path)));

    expect(await device.repair()).toEqual({ status: 'restored' });
    expect(await device.repair()).toEqual({ status: 'not-needed' });
  });

  it('still refuses a marker of a later app version', async () => {
    const device = deviceWith('marker', 'd', { d: CREATED_AT });
    failDelete(device);

    await expectUntouched(device, 'marker-version', {
      readMarker: async () => ({ status: 'unknown-version', markerVersion: 2 }),
    });
  });

  type Stat = FakeSwapFiles['fileStat'];
  const failing = new InjectedFailure();
  const HEADER = `${STAGING}/home.db`;
  it.each<[string, (stat: Stat) => void]>([
    ['data/ is gone', (stat) => stat.remove(real(DATA))],
    ['data/ cannot be confirmed', (stat) => stat.failOn('realpath', DATA, failing)],
    ['data.previous/ is there', (stat) => stat.addDirectory(real(PREVIOUS))],
    ['nobody knows whether data.previous/ is', (stat) => stat.failOn('lstat', PREVIOUS, failing)],
    ['the staging has a number', (stat) => setNumber(stat, STAGING, 7)],
    ['the header of the staging is unreadable', (stat) => stat.failOn('realpath', HEADER, failing)],
    ['the staging cannot be confirmed', (stat) => stat.failOn('lstat', STAGING, failing)],
    [
      'the marker cannot be confirmed',
      (stat) => {
        stat.failOn('realpath', ROLLBACK, failing);
        stat.failOn('realpath', MARKER, failing);
      },
    ],
  ])('opens and deletes nothing more if the state is unclear: %s', async (_label, change) => {
    const device = deviceWith('both', 'ds');
    // It stays next to `data/`, which alone would be no reason to stay closed.
    device.files.failOn('rename', STAGING);
    failDelete(device, () => change(device.files.fileStat));

    expect(await device.repair()).toMatchObject({
      status: 'failed',
      failure: 'delete-rollback-marker',
    });

    expect(device.files.fileStat.lstat(MARKER)).not.toBeNull();
    expect(changesOf(device).filter((entry) => entry.includes(RESTORE_JSON))).toEqual([]);
  });

  it('opens next to a staging that surely has no number', async () => {
    const device = deviceWith('marker', 'ds');
    device.files.failOn('rename', STAGING);
    failDelete(device);

    expect(await device.repair()).toMatchObject({ markersLeft: [RESTORE_JSON] });
    expect([openedIn(device), keptIn(device)]).toEqual(['d', 'ds']);
  });
});

describe('recoverInterruptedRestore – data.previous/ that cannot be set aside (#430)', () => {
  const OLD_NAME = 'data.previous';
  const nameIn = (path: string): string => path.slice(doc('').length);

  type StuckCase = readonly [
    label: string,
    letters: string,
    numbered: Partial<Record<Letter, number>>,
    data: Letter,
  ];
  it.each<StuckCase>([
    ['a restore that has passed', 'dp', { d: CREATED_AT }, 'd'],
    ['its second rename lost', 'ps', { s: CREATED_AT }, 's'],
    ['next to other data', 'dps', { s: CREATED_AT }, 's'],
    ['next to every other rest', 'dpsfx', { d: CREATED_AT }, 'd'],
  ])(
    '%s: every start opens the data with the number, and tells the news once',
    async (_label, letters, numbered, data) => {
      for (const stuck of [[], [ROLLBACK], [MARKER], [ROLLBACK, MARKER]]) {
        const device = deviceWith('both', letters, numbered);
        device.files.failOn('rename', PREVIOUS);
        for (const path of stuck) device.files.failOn('removeFile', path);
        const markersLeft = [OLD_NAME, ...stuck.map(nameIn)];

        expect(await device.repair()).toEqual({ status: 'restored', markersLeft });
        for (let start = 0; start < 3; start += 1) {
          expect([openedIn(device), keptIn(device)]).toEqual([data, [...letters].sort().join('')]);
          expect(device.files.fileStat.tagAt(real(PREVIOUS)).id).toBe('p');
          expect(await device.repair()).toEqual({ status: 'repaired', markersLeft });
          expect(device.reports.at(-1 - stuck.length)?.step).toBe('previous-aside');
        }
      }
    },
  );

  it('sets it aside at the first start that can, and is done then', async () => {
    const device = deviceWith('marker', 'dp', { d: CREATED_AT });
    const { rename } = device.files;
    device.files.rename = () => {
      throw new InjectedFailure();
    };
    expect(await device.repair()).toEqual({ status: 'restored', markersLeft: [OLD_NAME] });

    device.files.rename = rename;
    expect(await device.repair()).toEqual({ status: 'repaired' });

    expect(device.files.fileStat.tagAt(real(aside())).id).toBe('p');
    expect(await device.repair()).toEqual({ status: 'not-needed' });
  });

  it('counts a rename that reported a failure but landed as done', async () => {
    const device = deviceWith('both', 'dp', { d: CREATED_AT });
    const { rename } = device.files;
    device.files.rename = (from, to) => {
      rename(from, to);
      throw new InjectedFailure();
    };

    expect(await device.repair()).toEqual({ status: 'restored' });
    expect([openedIn(device), keptIn(device)]).toEqual(['d', 'dp']);
    expect(await device.repair()).toEqual({ status: 'not-needed' });
  });

  it('says nothing if nothing at all can be moved or deleted, so it cannot repeat itself', async () => {
    const device = deviceWith('marker', 'dpf', { d: CREATED_AT });
    for (const path of [PREVIOUS, FAILED]) device.files.failOn('rename', path);
    for (const path of [MARKER, CHECK_STARTED]) device.files.failOn('removeFile', path);

    for (let start = 0; start < 3; start += 1) {
      expect(await device.repair()).toEqual({
        status: 'repaired',
        markersLeft: [OLD_NAME, 'restore.json'],
      });
    }
  });

  it('changes nothing without a number in data/: the old data wins, so the app stays closed', async () => {
    const device = deviceWith('both', 'dp');
    device.files.failOn('rename', PREVIOUS);

    for (let start = 0; start < 3; start += 1) {
      expect(await device.repair()).toMatchObject({
        status: 'failed',
        failure: 'previous-to-data',
      });
      expect([openedIn(device), keptIn(device)]).toEqual([null, 'dp']);
      expect(device.files.fileStat.lstat(MARKER)).not.toBeNull();
    }
  });

  type Stat = FakeSwapFiles['fileStat'];
  const failing = new InjectedFailure();
  it.each<[string, (stat: Stat) => void]>([
    ['data/ is gone', (stat) => stat.remove(real(DATA))],
    ['data/ cannot be confirmed', (stat) => stat.failOn('realpath', DATA, failing)],
    ['data/ has no number any more', (stat) => setNumber(stat, DATA, null)],
    [
      'the header of data/ is unreadable now',
      (stat) => stat.failOn('realpath', `${DATA}/home.db`, failing),
    ],
    ['data.previous/ cannot be confirmed', (stat) => stat.failOn('realpath', PREVIOUS, failing)],
    ['nobody knows whether data.previous/ is', (stat) => stat.failOn('lstat', PREVIOUS, failing)],
    [
      'a link is at data.previous/',
      (stat) => {
        stat.remove(real(PREVIOUS));
        stat.addSymlink(real(PREVIOUS), real(DATA));
      },
    ],
  ])('opens and deletes nothing if the state is unclear: %s', async (_label, change) => {
    const device = deviceWith('both', 'dp', { d: CREATED_AT });
    device.files.rename = () => {
      change(device.files.fileStat);
      throw new InjectedFailure();
    };

    expect(await device.repair()).toMatchObject({ status: 'failed', failure: 'previous-aside' });

    expect(changesOf(device)).toEqual([]);
    for (const path of [MARKER, ROLLBACK, CHECK_STARTED]) {
      expect(device.files.fileStat.lstat(path)).not.toBeNull();
    }
  });

  it.each<[string, (stat: Stat) => void]>([
    ['has a number after all', (stat) => setNumber(stat, STAGING, 7)],
    ['is unreadable', (stat) => stat.failOn('realpath', `${STAGING}/home.db`, failing)],
    ['cannot be confirmed', (stat) => stat.failOn('lstat', STAGING, failing)],
  ])('stays closed if the staging next to it stays and %s', async (_label, change) => {
    const device = deviceWith('both', 'dps', { d: CREATED_AT });
    device.files.rename = (from) => {
      if (from === STAGING) change(device.files.fileStat);
      throw new InjectedFailure();
    };

    expect(await device.repair()).toMatchObject({ status: 'failed' });

    expect(changesOf(device)).toEqual([]);
    expect(device.files.fileStat.lstat(MARKER)).not.toBeNull();
  });

  it('opens next to a staging that stays and surely has no number', async () => {
    const device = deviceWith('marker', 'dps', { d: CREATED_AT });
    for (const path of [PREVIOUS, STAGING]) device.files.failOn('rename', path);

    expect(await device.repair()).toEqual({ status: 'restored', markersLeft: [OLD_NAME] });
  });

  it('stays closed in the run that set a staging with an unreadable header aside', async () => {
    const device = deviceWith('marker', 'dps', { d: CREATED_AT });
    device.files.failOn('rename', PREVIOUS);
    device.files.fileStat.failOn('realpath', `${STAGING}/home.db`, failing);

    // A power loss can undo that rename, and the staging may then have a number.
    expect(await device.repair({ unreadableHeader: 'no-number' })).toMatchObject({
      status: 'failed',
      failure: 'previous-aside',
    });
    expect(device.files.fileStat.lstat(MARKER)).not.toBeNull();

    expect(await device.repair()).toEqual({ status: 'restored', markersLeft: [OLD_NAME] });
    expect([openedIn(device), keptIn(device)]).toEqual(['d', 'dps']);
  });
});
