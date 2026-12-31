import { describe, expect, it } from '@jest/globals';
import { readDataFoldersAside } from '../../../services/backup/data-folders-aside';
import { EntryTypeRefusedError } from '../../../services/backup/entry-errors';
import {
  EntryNotAFileError,
  LeftoverCleanupFailedError,
  PartialKeptError,
  runLeftoverCleanup,
  type LeftoverCleanupStep,
} from '../../../services/backup/leftover-cleanup';
import { readSafetyBackups } from '../../../services/backup/safety-backup-list';
import { createNobleSha256 } from '../../../services/backup/sha256';
import { fakeMarkerFiles } from '../../../test-support/fake-backup-step-files';
import { createFakeFileTree } from '../../../test-support/fake-file-tree';
import {
  createFakeLeftoverFiles,
  FAKE_DOCUMENT_DIRECTORY,
  type FakeLeftoverFiles,
} from '../../../test-support/fake-leftover-files';
import { headerWith } from '../../../test-support/fake-restore-swap';
import { storedZip } from '../../../test-support/stored-zip';

const NOW = 1_764_201_600_000;
const SAFETY_ZIP = `${FAKE_DOCUMENT_DIRECTORY}/backups/safety/safety.zip`;
const PENDING_ZIP = `${FAKE_DOCUMENT_DIRECTORY}/backups/safety/pending.zip`;
const MANUAL = `${FAKE_DOCUMENT_DIRECTORY}/backups/manual`;
const SNAPSHOTS = `${FAKE_DOCUMENT_DIRECTORY}/snapshots`;
const STAGING = `${FAKE_DOCUMENT_DIRECTORY}/restore-staging`;
const NOTICED = `${FAKE_DOCUMENT_DIRECTORY}/restore-interrupted.noticed`;
const RECOVERY_GUARD = `${FAKE_DOCUMENT_DIRECTORY}/restore-recovery.started`;

/** `kept-<ms>.zip` of a cleanup at `NOW`, relative to the document directory. */
const KEPT = `backups/safety/kept-${NOW}.zip`;

/** A `restore-staging/` with a `home.db`, as a cleanup at `NOW` leaves it. */
const STAGING_ASIDE = [`data.damaged-${NOW}`, `data.damaged-${NOW}/home.db`];

/** The same if `home.db` is empty: a restore that had just begun, never used as the app's data. */
const UNUSED_STAGING_ASIDE = [`data.damaged-${NOW}-unused`, `data.damaged-${NOW}-unused/home.db`];

/** The live data, which every test checks is left as it was. */
function withLiveData(files: FakeLeftoverFiles): void {
  files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/data/home.db`, new Uint8Array([1, 2, 3]));
  files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/data/files/photo/a.jpg`);
  files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/data/home.db.partial`);
}

const LIVE_DATA = [
  'data',
  'data/files',
  'data/files/photo',
  'data/files/photo/a.jpg',
  'data/home.db',
  'data/home.db.partial',
];

function run(
  files: FakeLeftoverFiles,
  snapshotWritesSettled = true,
  toleratedMarkers?: readonly string[],
): {
  result: ReturnType<typeof runLeftoverCleanup>;
  errors: unknown[];
} {
  const errors: unknown[] = [];
  const result = runLeftoverCleanup({
    files,
    now: () => NOW,
    reportError: (error) => errors.push(error),
    snapshotWritesSettled: () => snapshotWritesSettled,
    toleratedMarkers,
  });
  return { result, errors };
}

function stepsOf(errors: readonly unknown[]): LeftoverCleanupStep[] {
  return errors.map((error) => {
    if (!(error instanceof LeftoverCleanupFailedError)) throw new Error('unexpected error type');
    return error.step;
  });
}

describe('runLeftoverCleanup', () => {
  it('clears every leftover of an interrupted backup or restore away and keeps data/', () => {
    const files = createFakeLeftoverFiles();
    withLiveData(files);
    files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/restore-staging/home.db`);
    files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/backup-work/database.sqlite`);
    files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/restore-check.started`);
    files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/restore.json.partial`);
    files.addFile(PENDING_ZIP);
    files.addFile(`${PENDING_ZIP}.partial`);
    files.addFile(SAFETY_ZIP, storedZip());

    const { result, errors } = run(files);

    expect(result).toBe('done');
    expect(errors).toEqual([]);
    expect(files.entries()).toEqual(
      [
        'backups',
        'backups/safety',
        KEPT,
        'backups/safety/safety.zip',
        ...LIVE_DATA,
        ...UNUSED_STAGING_ASIDE,
      ].sort(),
    );
  });

  it('is done with nothing to clean up', () => {
    const files = createFakeLeftoverFiles();
    withLiveData(files);

    expect(run(files)).toEqual({ result: 'done', errors: [] });
    expect(files.entries()).toEqual(LIVE_DATA);
  });

  describe('while a connection to home.db may be open (#459)', () => {
    const runNextToConnection = (files: FakeLeftoverFiles) => {
      const errors: unknown[] = [];
      const result = runLeftoverCleanup({
        files,
        now: () => NOW,
        reportError: (error) => errors.push(error),
        snapshotWritesSettled: () => true,
        connectionMayBeOpen: true,
      });
      return { result, errors };
    };

    it('keeps restore-check.started, blocks a restore and removes the rest', () => {
      const files = createFakeLeftoverFiles();
      withLiveData(files);
      files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/restore-check.started`);
      files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/backup-work/database.sqlite`);

      const { result, errors } = runNextToConnection(files);

      expect(result).toBe('restore-blocked');
      expect(stepsOf(errors)).toEqual(['restore-check-started']);
      expect((errors[0] as Error).cause).toMatchObject({ code: 'nameForReloadKept' });
      expect(files.entries()).toEqual([...LIVE_DATA, 'restore-check.started'].sort());
    });

    it('keeps restore-check.started also if the list of the documents lacks it', () => {
      const files = createFakeLeftoverFiles();
      withLiveData(files);
      files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/restore-check.started`);
      const unlisted: FakeLeftoverFiles = {
        ...files,
        list: (path) => files.list(path).filter((name) => name !== 'restore-check.started'),
      };

      const { result, errors } = runNextToConnection(unlisted);

      expect(result).toBe('restore-blocked');
      expect(stepsOf(errors)).toEqual(['restore-check-started']);
      expect((errors[0] as Error).cause).toMatchObject({ code: 'nameForReloadKept' });
      expect(files.entries()).toContain('restore-check.started');
    });

    it('is done if the file is not there', () => {
      const files = createFakeLeftoverFiles();
      withLiveData(files);

      expect(runNextToConnection(files)).toEqual({ result: 'done', errors: [] });
    });
  });

  it.each([
    ['restore.json', 'restore.json'],
    ['restore-rollback.json', 'restore-rollback.json'],
    ['data.previous/', 'data.previous/home.db'],
  ])('touches nothing while %s exists and asks for a restart', (_label, name) => {
    const files = createFakeLeftoverFiles();
    withLiveData(files);
    files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/${name}`);
    files.addFile(PENDING_ZIP, new Uint8Array([7]));
    files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/restore-staging/home.db`);
    files.addDirectory(`${FAKE_DOCUMENT_DIRECTORY}/data.discard`);
    const before = files.entries();

    expect(run(files)).toEqual({ result: 'restart-required', errors: [] });
    expect(files.entries()).toEqual(before);
    expect(files.bytesOf(PENDING_ZIP)).toEqual(new Uint8Array([7]));
  });

  describe('next to a restore marker that this start tolerates (#430)', () => {
    const MARKER = `${FAKE_DOCUMENT_DIRECTORY}/restore.json`;
    const runNextTo = (files: FakeLeftoverFiles) => {
      const errors: unknown[] = [];
      const result = runLeftoverCleanup({
        files,
        now: () => NOW,
        reportError: (error) => errors.push(error),
        snapshotWritesSettled: () => true,
        toleratedMarkers: ['restore.json'],
      });
      return { result, errors };
    };

    it('cleans up, keeps the marker and every ZIP, and blocks a restore', () => {
      const files = createFakeLeftoverFiles();
      withLiveData(files);
      files.addFile(MARKER);
      files.addFile(PENDING_ZIP, new Uint8Array([7]));
      files.addFile(SAFETY_ZIP, storedZip());
      files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/backup-work/database.sqlite`);

      for (let start = 0; start < 3; start += 1) {
        const { result, errors } = runNextTo(files);
        expect(result).toBe('restore-blocked');
        expect(stepsOf(errors)).toEqual(['restore-marker']);
        expect((errors[0] as Error).cause).toMatchObject({ code: 'restoreMarkerLeft' });
      }

      expect(files.entries()).toEqual(
        [
          'backups',
          'backups/safety',
          KEPT,
          'backups/safety/safety.zip',
          ...LIVE_DATA,
          'restore.json',
        ].sort(),
      );
    });

    it('cleans up next to data.previous/ and both markers, and touches none of them (#430)', () => {
      const files = createFakeLeftoverFiles();
      withLiveData(files);
      const tolerated = ['data.previous', 'restore-rollback.json', 'restore.json'];
      for (const name of ['data.previous/home.db', 'restore-rollback.json', 'restore.json']) {
        files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/${name}`, new Uint8Array([4]));
      }
      files.addFile(PENDING_ZIP, new Uint8Array([7]));
      files.addFile(SAFETY_ZIP, storedZip());
      files.addFile(`${STAGING}/home.db`);
      files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/backup-work/database.sqlite`);

      for (let start = 0; start < 3; start += 1) {
        const { result, errors } = run(files, true, tolerated);
        expect(result).toBe('restore-blocked');
        expect(stepsOf(errors)).toEqual(['data-previous', 'restore-marker']);
      }

      expect(files.entries()).toEqual(
        [
          'backups',
          'backups/safety',
          KEPT,
          'backups/safety/safety.zip',
          ...LIVE_DATA,
          ...UNUSED_STAGING_ASIDE,
          'data.previous/home.db',
          ...tolerated,
        ].sort(),
      );
      expect(files.bytesOf(`${FAKE_DOCUMENT_DIRECTORY}/data.previous/home.db`)).toEqual(
        new Uint8Array([4]),
      );
    });

    it('is done once the marker is gone', () => {
      const files = createFakeLeftoverFiles();
      withLiveData(files);

      expect(runNextTo(files)).toEqual({ result: 'done', errors: [] });
    });

    it.each([
      ['another marker', 'restore-rollback.json'],
      ['data.previous/', 'data.previous/home.db'],
    ])('touches nothing if %s is there as well', (_label, name) => {
      const files = createFakeLeftoverFiles();
      withLiveData(files);
      files.addFile(MARKER);
      files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/${name}`);
      files.addFile(PENDING_ZIP);
      const before = files.entries();

      expect(runNextTo(files)).toEqual({ result: 'restart-required', errors: [] });
      expect(files.entries()).toEqual(before);
    });
  });

  it('fails and touches nothing if the document directory cannot be listed', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(PENDING_ZIP);
    files.failOn('list', FAKE_DOCUMENT_DIRECTORY);

    const { result, errors } = run(files);

    expect(result).toBe('failed');
    expect(stepsOf(errors)).toEqual(['list-documents']);
    expect(files.entries()).toContain('backups/safety/pending.zip');
  });

  describe('restore-staging/ while data/ is not in place (#390)', () => {
    function withStagingAndBackups(files: FakeLeftoverFiles): void {
      files.addFile(`${STAGING}/home.db`, new Uint8Array([4]));
      files.addFile(NOTICED);
      files.addFile(PENDING_ZIP);
      files.addFile(`${MANUAL}/1000/old.zip`, storedZip());
      files.addFile(`${MANUAL}/2000/new.zip`, storedZip());
    }

    it.each<[string, (files: FakeLeftoverFiles) => void]>([
      ['data/ is missing', () => undefined],
      ['data/ is a file', (files) => files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/data`)],
      ['data/ is a link', (files) => files.addLink(`${FAKE_DOCUMENT_DIRECTORY}/data`)],
      [
        'the kind of data/ cannot be read',
        (files) => {
          withLiveData(files);
          files.failOn('kind', `${FAKE_DOCUMENT_DIRECTORY}/data`);
        },
      ],
    ])('fails and touches nothing, since it may hold the only data: %s', (_case, addData) => {
      const files = createFakeLeftoverFiles();
      withStagingAndBackups(files);
      addData(files);
      const before = files.entries();

      const { result, errors } = run(files);

      expect(result).toBe('failed');
      expect(stepsOf(errors)).toEqual(['restore-staging']);
      expect(files.entries()).toEqual(before);
    });

    it('names the reason without a path', () => {
      const files = createFakeLeftoverFiles();
      withStagingAndBackups(files);

      const cause = (run(files).errors[0] as Error).cause;

      expect(cause).toMatchObject({ code: 'stagingWithoutData' });
      expect((cause as Error).message).not.toContain('/');
    });
  });

  // The rule of the start (`mayOpenDataFolder`): what it would not open is not in place here either.
  describe('remains of a restore next to a data/ without its data (#393)', () => {
    const inDocuments = (name: string): string => `${FAKE_DOCUMENT_DIRECTORY}/${name}`;
    const DATABASE = inDocuments('data/home.db');
    const REMAINS: readonly [string, LeftoverCleanupStep, string][] = [
      ['restore-staging', 'restore-staging', 'stagingWithoutData'],
      ['data.discard', 'data-discard', 'discardWithoutData'],
      ['data.failed', 'data-failed', 'failedDataLeft'],
    ];

    /** `folder` with a database, and everything a cleanup would delete, rename or judge. */
    function withRemains(folder: string): FakeLeftoverFiles {
      const files = createFakeLeftoverFiles();
      files.addFile(inDocuments(`${folder}/home.db`), new Uint8Array([4]));
      files.addFile(inDocuments('backup-work/database.sqlite'));
      files.addFile(inDocuments('restore-check.started'));
      files.addFile(NOTICED);
      files.addFile(PENDING_ZIP, storedZip());
      files.addFile(`${PENDING_ZIP}.partial`);
      files.addFile(`${MANUAL}/1000/old.zip`, storedZip().slice(0, -1));
      files.addFile(`${MANUAL}/2000/new.zip`, storedZip());
      return files;
    }

    /** `files` whose listing of the document directory lacks `folder`. */
    function withoutListing(files: FakeLeftoverFiles, folder: string): FakeLeftoverFiles {
      return { ...files, list: (path) => files.list(path).filter((name) => name !== folder) };
    }

    const LOST: readonly [string, (files: FakeLeftoverFiles) => void][] = [
      ['data/ is missing', () => undefined],
      ['data/ is a file', (files) => files.addFile(inDocuments('data'))],
      ['data/ has files but no home.db', (files) => files.addFile(inDocuments('data/files/a.jpg'))],
      ['data/ has only a log', (files) => files.addFile(`${DATABASE}-wal`, new Uint8Array([1]))],
      ['home.db is a folder', (files) => files.addDirectory(DATABASE)],
      ['home.db is a link', (files) => files.addLink(DATABASE)],
      [
        'home.db is empty next to stored files',
        (files) => {
          files.addFile(DATABASE);
          files.addFile(inDocuments('data/files/a.jpg'));
        },
      ],
      [
        'data/ is empty next to a copy before a migration',
        (files) => {
          files.addDirectory(inDocuments('data'));
          files.addFile(`${SNAPSHOTS}/pre-migration-1-2-1.db`);
        },
      ],
      [
        'the size of home.db cannot be read',
        (files) => {
          files.addFile(DATABASE, new Uint8Array([1]));
          files.failOn('size', DATABASE);
        },
      ],
    ];

    describe.each(REMAINS)('%s/', (folder, step, code) => {
      it.each(LOST)('fails and touches nothing if %s', (_case, addData) => {
        const files = withRemains(folder);
        addData(files);
        const before = files.entries();

        const { result, errors } = run(files);

        expect(result).toBe('failed');
        expect(stepsOf(errors)).toEqual([step]);
        expect(files.entries()).toEqual(before);
      });

      it('names the reason without a path', () => {
        const cause = (run(withRemains(folder)).errors[0] as Error).cause as Error;

        expect(cause).toMatchObject({ code });
        expect(cause.message).not.toContain('/');
      });

      it('is found by its path if the list of the documents lacks it', () => {
        const files = withRemains(folder);
        const before = files.entries();

        expect(run(withoutListing(files, folder)).result).toBe('failed');
        expect(files.entries()).toEqual(before);
      });

      it('fails and touches nothing if nobody knows whether it is there', () => {
        const files = withRemains(folder);
        files.failOn('kind', inDocuments(folder));
        const before = files.entries();

        const { result, errors } = run(files);

        expect(result).toBe('failed');
        expect(stepsOf(errors)).toEqual([step]);
        expect(files.entries()).toEqual(before);
      });

      it('only blocks a restore if it cannot be looked up next to the data', () => {
        const files = withRemains(folder);
        withLiveData(files);
        files.failOn('kind', inDocuments(folder));

        const { result, errors } = run(files);

        expect(result).toBe('restore-blocked');
        expect(stepsOf(errors)).toEqual([step]);
        expect(files.entries()).toContain(`${folder}/home.db`);
        expect(files.entries()).not.toContain('backup-work');
      });
    });

    it.each(['restore-staging', 'data.discard'])(
      'sets %s/ aside next to the data, also if the list lacks it',
      (folder) => {
        const files = withRemains(folder);
        withLiveData(files);

        expect(run(withoutListing(files, folder))).toEqual({ result: 'done', errors: [] });
        expect(files.bytesOf(inDocuments(`data.damaged-${NOW}/home.db`))).toEqual(
          new Uint8Array([4]),
        );
        expect(files.entries()).not.toContain(folder);
      },
    );

    const EMPTY: readonly [string, (files: FakeLeftoverFiles) => void][] = [
      ['an empty data/', (files) => files.addDirectory(inDocuments('data'))],
      ['an empty home.db', (files) => files.addFile(DATABASE)],
    ];

    describe.each(REMAINS.filter(([folder]) => folder !== 'restore-staging'))(
      '%s/ next to a data/ without content',
      (folder, step, code) => {
        it.each(EMPTY)(
          'touches nothing next to %s, also if the list lacks it',
          (_case, addData) => {
            const files = withRemains(folder);
            addData(files);
            const before = files.entries();

            for (const seen of [files, withoutListing(files, folder)]) {
              const { result, errors } = run(seen);

              expect(result).toBe('failed');
              expect(stepsOf(errors)).toEqual([step]);
              expect((errors[0] as Error).cause).toMatchObject({ code });
              expect(files.entries()).toEqual(before);
            }
          },
        );
      },
    );

    // A first start that ended early, and then a restore that did: the start opens this `data/`.
    it.each(EMPTY)('sets restore-staging/ aside next to %s and nothing else', (_case, addData) => {
      const files = withRemains('restore-staging');
      addData(files);

      expect(run(files)).toEqual({ result: 'done', errors: [] });
      expect(files.bytesOf(inDocuments(`data.damaged-${NOW}/home.db`))).toEqual(
        new Uint8Array([4]),
      );
      expect(files.entries()).toContain(KEPT);
    });

    it('fails and touches nothing next to a tolerated data.previous/ and an empty data/', () => {
      const files = withRemains('restore-staging');
      files.addDirectory(inDocuments('data'));
      files.addFile(inDocuments('data.previous/home.db'));
      const before = files.entries();

      expect(run(files, true, ['data.previous']).result).toBe('failed');
      expect(files.entries()).toEqual(before);
    });

    it('reports each of them', () => {
      const files = withRemains('restore-staging');
      files.addFile(inDocuments('data.discard/home.db'));
      files.addFile(inDocuments('data.failed/home.db'));

      const { result, errors } = run(files);

      expect(result).toBe('failed');
      expect(stepsOf(errors)).toEqual(['restore-staging', 'data-discard', 'data-failed']);
    });
  });

  // The number and the log decide what opens and the new name, never what is deleted (ADR-0055 §4).
  describe('restore-staging/ next to data/', () => {
    const DATABASE = `${STAGING}/home.db`;
    const ASIDE = `${FAKE_DOCUMENT_DIRECTORY}/data.damaged-${NOW}`;

    /** What `add` puts into `restore-staging/`, by its path in the folder. */
    function staging(add: (files: FakeLeftoverFiles) => void): FakeLeftoverFiles {
      const files = createFakeLeftoverFiles();
      withLiveData(files);
      add(files);
      return files;
    }

    it.each<[string, Uint8Array, string]>([
      ['with the number of a passed restore', headerWith(1_798_761_600_000), ''],
      ['without a number and a log', headerWith(undefined), '-unused'],
      ['with a home.db that is cut short', headerWith(undefined).slice(0, 99), ''],
      ['with a home.db that is no database', new Uint8Array(200), ''],
      // R2 writes the database whole before the first stored file, so this is no R2 that just began.
      ['with an empty home.db next to files/', new Uint8Array(), ''],
    ])('is set aside whole: %s', (_case, database, suffix) => {
      const target = `data.damaged-${NOW}${suffix}`;
      const files = staging((device) => {
        device.addFile(DATABASE, database);
        device.addFile(`${STAGING}/files/photo/new.jpg`, new Uint8Array([6]));
      });
      const kept = files.entries().filter((name) => name.startsWith('restore-staging/'));

      expect(run(files)).toEqual({ result: 'done', errors: [] });

      const moved = kept.map((name) => name.replace('restore-staging', target));
      expect(files.entries()).toEqual([...LIVE_DATA, target, ...moved].sort());
      const aside = `${FAKE_DOCUMENT_DIRECTORY}/${target}`;
      expect(files.bytesOf(`${aside}/home.db`)).toEqual(database);
      expect(files.bytesOf(`${aside}/files/photo/new.jpg`)).toEqual(new Uint8Array([6]));
    });

    // Next to a database that never started, only `-unused` does not count as earlier data (#419).
    describe('the name of one without a number', () => {
      const LOG = `${DATABASE}-wal`;

      it.each<[string, (files: FakeLeftoverFiles) => void, string]>([
        ['an empty log', (files) => files.addFile(LOG), '-unused'],
        ['a log with content', (files) => files.addFile(LOG, new Uint8Array([1])), ''],
      ])('with %s', (_case, addLog, suffix) => {
        const files = staging((device) => device.addFile(DATABASE, headerWith(undefined)));
        addLog(files);

        expect(run(files)).toEqual({ result: 'done', errors: [] });
        expect(files.entries()).toContain(`data.damaged-${NOW}${suffix}/home.db`);
      });

      it.each<[string, (files: FakeLeftoverFiles) => void]>([
        ['the header cannot be read', (files) => files.failOn('readStart', DATABASE)],
        ['home.db cannot be looked up', (files) => files.failOn('kind', DATABASE)],
        ['the log cannot be looked up', (files) => files.failOn('kind', LOG)],
        [
          'the size of the log cannot be read',
          (files) => {
            files.addFile(LOG);
            files.failOn('size', LOG);
          },
        ],
        ['the log is a link', (files) => files.addLink(LOG)],
        ['the log is a folder', (files) => files.addDirectory(LOG)],
      ])('counts as used, and the cleanup goes on, if %s', (_case, breakIt) => {
        const files = staging((device) => device.addFile(DATABASE, headerWith(undefined)));
        breakIt(files);

        const { result, errors } = run(files);

        expect(result).toBe('done');
        expect(stepsOf(errors)).toEqual(['restore-staging-check']);
        expect(files.entries()).toContain(`data.damaged-${NOW}/home.db`);
        expect(files.entries()).not.toContain('restore-staging');
      });

      describe('with an empty home.db', () => {
        const FILES = `${STAGING}/files`;

        it.each<[string, (files: FakeLeftoverFiles) => void, string, LeftoverCleanupStep[]]>([
          ['no files/', () => undefined, '-unused', []],
          ['an empty files/', (files) => files.addDirectory(FILES), '', []],
          ['a file named files', (files) => files.addFile(FILES), '', []],
          ['a link named files', (files) => files.addLink(FILES), '', ['restore-staging-check']],
          [
            'files/ that cannot be looked up',
            (files) => files.failOn('kind', FILES),
            '',
            ['restore-staging-check'],
          ],
        ])('and %s', (_case, addFiles, suffix, steps) => {
          const files = staging((device) => device.addFile(DATABASE));
          addFiles(files);

          const { result, errors } = run(files);

          expect(result).toBe('done');
          expect(stepsOf(errors)).toEqual(steps);
          expect(files.entries()).toContain(`data.damaged-${NOW}${suffix}/home.db`);
        });
      });

      it('takes the next free number, and never replaces a folder set aside before', () => {
        const files = staging((device) => {
          device.addFile(DATABASE, headerWith(undefined));
          device.addFile(`${ASIDE}-unused/home.db`, new Uint8Array([3]));
        });

        expect(run(files)).toEqual({ result: 'done', errors: [] });
        expect(files.bytesOf(`${ASIDE}-unused/home.db`)).toEqual(new Uint8Array([3]));
        expect(files.entries()).toContain(`data.damaged-${NOW + 1}-unused/home.db`);
      });

      it('is decided anew if the rename failed', () => {
        const files = staging((device) => device.addFile(DATABASE, headerWith(undefined)));
        files.failOn('rename', STAGING);

        expect(run(files).result).toBe('restore-blocked');
        expect(files.entries()).toEqual(
          [...LIVE_DATA, 'restore-staging', 'restore-staging/home.db'].sort(),
        );
      });
    });

    it('is set aside without a home.db too', () => {
      const files = staging((device) => device.addFile(`${STAGING}/files/photo/new.jpg`));

      expect(run(files)).toEqual({ result: 'done', errors: [] });
      expect(files.entries()).toContain(`data.damaged-${NOW}/files/photo/new.jpg`);
    });

    it('is deleted if it is empty: a restore that had just begun', () => {
      const files = staging((device) => device.addDirectory(STAGING));

      expect(run(files)).toEqual({ result: 'done', errors: [] });
      expect(files.entries()).toEqual(LIVE_DATA);
    });

    it('is set aside if it cannot be listed, since it may not be empty', () => {
      const files = staging((device) => device.addFile(DATABASE, new Uint8Array([4])));
      files.failOn('list', STAGING);

      expect(run(files)).toEqual({ result: 'done', errors: [] });
      expect(files.entries()).toEqual([...LIVE_DATA, ...STAGING_ASIDE].sort());
    });

    it('gets a name of its own next to data.discard/ and earlier folders', () => {
      const files = staging((device) => {
        device.addFile(DATABASE, new Uint8Array([4]));
        device.addFile(`${FAKE_DOCUMENT_DIRECTORY}/data.discard/home.db`, new Uint8Array([5]));
        device.addFile(`${ASIDE}/home.db`, new Uint8Array([3]));
      });

      expect(run(files)).toEqual({ result: 'done', errors: [] });

      const databases = [0, 1, 2].map((step) =>
        files.bytesOf(`${FAKE_DOCUMENT_DIRECTORY}/data.damaged-${NOW + step}/home.db`),
      );
      expect(databases).toEqual([[3], [4], [5]].map((bytes) => Uint8Array.from(bytes)));
      expect(files.entries()).not.toContain('restore-staging');
      expect(files.entries()).not.toContain('data.discard');
    });

    it('is neither followed nor renamed if it is a link', () => {
      const files = staging((device) => device.addLink(STAGING));
      const before = files.entries();

      const { result, errors } = run(files);

      expect(result).toBe('restore-blocked');
      expect(stepsOf(errors)).toEqual(['restore-staging']);
      expect((errors[0] as Error).cause).toBeInstanceOf(EntryTypeRefusedError);
      expect(files.entries()).toEqual(before);
    });
  });

  it('removes a leftover that is a file where a folder belongs', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/backup-work`);

    expect(run(files).result).toBe('done');
    expect(files.entries()).toEqual([]);
  });

  it('keeps a folder whose name only ends in .partial: partial outputs are files', () => {
    const files = createFakeLeftoverFiles();
    files.addDirectory(`${FAKE_DOCUMENT_DIRECTORY}/notes.partial`);
    files.addDirectory(`${FAKE_DOCUMENT_DIRECTORY}/backups/safety/x.partial`);

    expect(run(files).result).toBe('done');
    expect(files.entries()).toEqual([
      'backups',
      'backups/safety',
      'backups/safety/x.partial',
      'notes.partial',
    ]);
  });

  describe('the notice file of an interrupted restore (ADR-0025 §4)', () => {
    it('deletes it after restore-staging/ is gone, so a later restore gets its own notice', () => {
      const files = createFakeLeftoverFiles();
      withLiveData(files);
      files.addFile(`${STAGING}/home.db`);
      files.addFile(NOTICED);

      const { result, errors } = run(files);

      expect(result).toBe('done');
      expect(errors).toEqual([]);
      expect(files.entries()).toEqual([...LIVE_DATA, ...UNUSED_STAGING_ASIDE].sort());
    });

    it('deletes it when restore-staging/ is absent', () => {
      const files = createFakeLeftoverFiles();
      withLiveData(files);
      files.addFile(NOTICED);

      expect(run(files).result).toBe('done');

      expect(files.entries()).toEqual(LIVE_DATA);
    });

    it('keeps it while restore-staging/ cannot be renamed, so the notice does not repeat', () => {
      const files = createFakeLeftoverFiles();
      withLiveData(files);
      files.addFile(`${STAGING}/home.db`);
      files.addFile(NOTICED);
      files.failOn('rename', STAGING);

      const { result, errors } = run(files);

      expect(result).toBe('restore-blocked');
      expect(stepsOf(errors)).toEqual(['restore-staging']);
      expect(files.entries()).toContain('restore-interrupted.noticed');
    });

    it('refuses a folder at its name: deletes nothing there and fails the step', () => {
      const files = createFakeLeftoverFiles();
      withLiveData(files);
      files.addFile(`${NOTICED}/kept.txt`);

      const { result, errors } = run(files);

      expect(result).toBe('restore-blocked');
      expect(stepsOf(errors)).toEqual(['restore-staging']);
      expect((errors[0] as Error).cause).toBeInstanceOf(EntryNotAFileError);
      expect((errors[0] as Error).cause).toMatchObject({ code: 'entryNotAFile' });
      expect(files.entries()).toEqual([
        ...LIVE_DATA,
        'restore-interrupted.noticed',
        'restore-interrupted.noticed/kept.txt',
      ]);
    });

    it('reports a failed delete of the file under the restore-staging step', () => {
      const files = createFakeLeftoverFiles();
      withLiveData(files);
      files.addFile(NOTICED);
      files.failOn('removeFile', NOTICED);

      const { result, errors } = run(files);

      expect(result).toBe('restore-blocked');
      expect(stepsOf(errors)).toEqual(['restore-staging']);
      expect(files.entries()).toContain('restore-interrupted.noticed');
    });
  });

  describe('the guard file of the start repair (ADR-0046 §3)', () => {
    it('deletes one that stayed', () => {
      const files = createFakeLeftoverFiles();
      withLiveData(files);
      files.addFile(RECOVERY_GUARD);

      expect(run(files)).toEqual({ result: 'done', errors: [] });
      expect(files.entries()).toEqual(LIVE_DATA);
    });

    it.each([
      ['restore.json', 'restore.json'],
      ['restore-rollback.json', 'restore-rollback.json'],
      ['data.previous/', 'data.previous/home.db'],
    ])('keeps it while %s exists', (_label, name) => {
      const files = createFakeLeftoverFiles();
      files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/${name}`);
      files.addFile(RECOVERY_GUARD, new Uint8Array([7]));

      expect(run(files)).toEqual({ result: 'restart-required', errors: [] });
      expect(files.bytesOf(RECOVERY_GUARD)).toEqual(new Uint8Array([7]));
    });

    it('never deletes a folder at its name, only reports it and still ends as done', () => {
      const files = createFakeLeftoverFiles();
      files.addFile(`${RECOVERY_GUARD}/kept.txt`);

      const { result, errors } = run(files);

      expect(result).toBe('done');
      expect(stepsOf(errors)).toEqual(['restore-recovery-guard']);
      expect((errors[0] as Error).cause).toBeInstanceOf(EntryNotAFileError);
      expect(files.entries()).toEqual([
        'restore-recovery.started',
        'restore-recovery.started/kept.txt',
      ]);
    });

    it.each(['kind', 'removeFile'] as const)(
      'only reports a failed %s, runs the other steps and still ends as done',
      (operation) => {
        const files = createFakeLeftoverFiles();
        files.addFile(RECOVERY_GUARD);
        files.addFile(PENDING_ZIP);
        files.failOn(operation, RECOVERY_GUARD);

        const { result, errors } = run(files);

        expect(result).toBe('done');
        expect(stepsOf(errors)).toEqual(['restore-recovery-guard']);
        expect((errors[0] as Error).message).not.toContain('/');
        expect(files.entries()).toEqual([
          'backups',
          'backups/safety',
          KEPT,
          'restore-recovery.started',
        ]);
      },
    );
  });

  it('runs every other step when one fails, and reports it', () => {
    const files = createFakeLeftoverFiles();
    withLiveData(files);
    files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/restore-staging/home.db`);
    files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/backup-work/database.sqlite`);
    files.addFile(PENDING_ZIP);
    files.failOn('rename', STAGING);

    const { result, errors } = run(files);

    expect(result).toBe('restore-blocked');
    expect(stepsOf(errors)).toEqual(['restore-staging']);
    expect(errors[0]).toMatchObject({ code: 'leftoverCleanupFailed' });
    expect((errors[0] as Error).cause).toBeInstanceOf(Error);
    expect((errors[0] as Error).message).not.toContain('/');
    expect(files.entries()).toEqual([
      'backups',
      'backups/safety',
      KEPT,
      ...LIVE_DATA,
      'restore-staging',
      'restore-staging/home.db',
    ]);
  });

  it.each<[LeftoverCleanupStep, string, string]>([
    ['partial', 'failed', `${FAKE_DOCUMENT_DIRECTORY}/restore.json.partial`],
    [
      'restore-check-started',
      'restore-blocked',
      `${FAKE_DOCUMENT_DIRECTORY}/restore-check.started`,
    ],
  ])('reports a failed %s step', (step, expected, path) => {
    const files = createFakeLeftoverFiles();
    files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/restore.json.partial`);
    files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/restore-check.started`);
    files.addFile(PENDING_ZIP);
    files.failOn('removeFile', path);

    const { result, errors } = run(files);

    expect(result).toBe(expected);
    expect(stepsOf(errors)).toEqual([step]);
  });

  it('is failed, not restore-blocked, if a step a backup needs fails as well', () => {
    const files = createFakeLeftoverFiles();
    withLiveData(files);
    files.addFile(`${STAGING}/home.db`);
    files.addDirectory(`${FAKE_DOCUMENT_DIRECTORY}/backup-work`);
    files.failOn('rename', STAGING);
    files.failOn('removeDirectory', `${FAKE_DOCUMENT_DIRECTORY}/backup-work`);

    const { result, errors } = run(files);

    expect(result).toBe('failed');
    expect(stepsOf(errors)).toEqual(['restore-staging', 'backup-work']);
  });

  describe('manual backups', () => {
    it('keeps every folder with an intact ZIP, without its partial files', () => {
      const files = createFakeLeftoverFiles();
      files.addFile(`${MANUAL}/1000/Wallory-Backup.zip`, storedZip());
      files.addFile(`${MANUAL}/3000/Wallory-Backup.zip`, storedZip());
      files.addFile(`${MANUAL}/3000/Wallory-Backup-2.zip.partial`);
      files.addFile(`${MANUAL}/20000/Wallory-Backup.zip.partial`);
      files.addDirectory(`${MANUAL}/4000`);
      // A folder named `*.zip` is no finished backup.
      files.addDirectory(`${MANUAL}/5000/Wallory-Backup.zip`);
      // Ordered as numbers, not as text: 3000 is newer than 900.
      files.addFile(`${MANUAL}/900/Wallory-Backup.zip`, storedZip().slice(0, -1));

      expect(run(files)).toEqual({ result: 'done', errors: [] });
      expect(files.entries()).toEqual([
        'backups',
        'backups/manual',
        'backups/manual/1000',
        'backups/manual/1000/Wallory-Backup.zip',
        'backups/manual/3000',
        'backups/manual/3000/Wallory-Backup.zip',
      ]);
    });

    it('keeps a ZIP that cannot be read although an intact one is newer, and reports it', () => {
      const files = createFakeLeftoverFiles();
      files.addFile(`${MANUAL}/1000/Wallory-Backup.zip`, storedZip());
      files.addFile(`${MANUAL}/2000/Wallory-Backup.zip`, storedZip());
      files.failOn('readEnd', `${MANUAL}/1000/Wallory-Backup.zip`);
      const before = files.entries();

      const { result, errors } = run(files);

      expect(result).toBe('done');
      expect(stepsOf(errors)).toEqual(['manual-backup-check']);
      expect(files.entries()).toEqual(before);
    });

    it('keeps a newer cut-short ZIP and the older intact one, without partial files', () => {
      const files = createFakeLeftoverFiles();
      files.addFile(`${MANUAL}/1000/Wallory-Backup.zip`, storedZip());
      files.addFile(`${MANUAL}/2000/Wallory-Backup.zip`, storedZip().slice(0, -1));
      files.addFile(`${MANUAL}/2000/Wallory-Backup.zip.partial`);

      expect(run(files)).toEqual({ result: 'done', errors: [] });
      expect(files.entries()).toEqual([
        'backups',
        'backups/manual',
        'backups/manual/1000',
        'backups/manual/1000/Wallory-Backup.zip',
        'backups/manual/2000',
        'backups/manual/2000/Wallory-Backup.zip',
      ]);
    });

    it('counts a ZIP that cannot be read as not intact, keeps both and reports it', () => {
      const files = createFakeLeftoverFiles();
      files.addFile(`${MANUAL}/1000/Wallory-Backup.zip`, storedZip());
      files.addFile(`${MANUAL}/2000/Wallory-Backup.zip`, storedZip());
      files.failOn('readEnd', `${MANUAL}/2000/Wallory-Backup.zip`);
      const before = files.entries();

      const { result, errors } = run(files);

      expect(result).toBe('done');
      expect(stepsOf(errors)).toEqual(['manual-backup-check']);
      expect(files.entries()).toEqual(before);
    });

    it('deletes a cut-short ZIP that is older than the intact one', () => {
      const files = createFakeLeftoverFiles();
      files.addFile(`${MANUAL}/1000/Wallory-Backup.zip`, storedZip().slice(0, -1));
      files.addFile(`${MANUAL}/2000/Wallory-Backup.zip`, storedZip());

      expect(run(files)).toEqual({ result: 'done', errors: [] });
      expect(files.entries()).toEqual([
        'backups',
        'backups/manual',
        'backups/manual/2000',
        'backups/manual/2000/Wallory-Backup.zip',
      ]);
    });

    it('counts a folder as intact if any of its ZIPs is', () => {
      const files = createFakeLeftoverFiles();
      files.addFile(`${MANUAL}/1000/Wallory-Backup.zip`, storedZip().slice(0, -1));
      files.addFile(`${MANUAL}/2000/Wallory-Backup.zip`, storedZip().slice(0, -1));
      files.addFile(`${MANUAL}/2000/Wallory-Backup-2.zip`, storedZip());

      expect(run(files)).toEqual({ result: 'done', errors: [] });
      expect(files.entries()).toEqual([
        'backups',
        'backups/manual',
        'backups/manual/2000',
        'backups/manual/2000/Wallory-Backup-2.zip',
        'backups/manual/2000/Wallory-Backup.zip',
      ]);
    });

    it('keeps only the not-intact folder, without partial files, when no ZIP is intact', () => {
      const files = createFakeLeftoverFiles();
      files.addFile(`${MANUAL}/1000/Wallory-Backup.zip.partial`);
      files.addFile(`${MANUAL}/2000/Wallory-Backup.zip`, storedZip().slice(0, -1));
      files.addFile(`${MANUAL}/2000/Wallory-Backup-2.zip.partial`);

      expect(run(files)).toEqual({ result: 'done', errors: [] });
      expect(files.entries()).toEqual([
        'backups',
        'backups/manual',
        'backups/manual/2000',
        'backups/manual/2000/Wallory-Backup.zip',
      ]);
    });

    it('keeps every final-named ZIP and deletes unfinished folders when no ZIP is intact', () => {
      const files = createFakeLeftoverFiles();
      files.addFile(`${MANUAL}/1000/Wallory-Backup.zip`, storedZip().slice(0, -1));
      files.addFile(`${MANUAL}/2000/Wallory-Backup.zip`, storedZip());
      files.failOn('readEnd', `${MANUAL}/2000/Wallory-Backup.zip`);
      files.addDirectory(`${MANUAL}/3000/Wallory-Backup.zip`);
      files.addDirectory(`${MANUAL}/4000`);

      const { result, errors } = run(files);

      expect(result).toBe('done');
      expect(stepsOf(errors)).toEqual(['manual-backup-check']);
      expect(files.entries()).toEqual([
        'backups',
        'backups/manual',
        'backups/manual/1000',
        'backups/manual/1000/Wallory-Backup.zip',
        'backups/manual/2000',
        'backups/manual/2000/Wallory-Backup.zip',
      ]);
    });

    it('leaves entries alone whose name is no <ms>', () => {
      const files = createFakeLeftoverFiles();
      files.addFile(`${MANUAL}/0100/Wallory-Backup.zip.partial`);
      files.addFile(`${MANUAL}/notes/a.txt`);
      files.addFile(`${MANUAL}/99999999999999999/Wallory-Backup.zip.partial`);
      files.addFile(`${MANUAL}/5`);

      expect(run(files).result).toBe('done');
      expect(files.entries()).toEqual([
        'backups',
        'backups/manual',
        'backups/manual/0100',
        'backups/manual/0100/Wallory-Backup.zip.partial',
        'backups/manual/5',
        'backups/manual/99999999999999999',
        'backups/manual/99999999999999999/Wallory-Backup.zip.partial',
        'backups/manual/notes',
        'backups/manual/notes/a.txt',
      ]);
    });

    describe('unjudged folders (ADR-0034 §1, §3)', () => {
      it('never deletes an unjudged folder, even next to a newer intact one, and only removes its partial files', () => {
        const files = createFakeLeftoverFiles();
        files.addFile(`${MANUAL}/1000/Wallory-Backup.zip`, storedZip());
        files.addFile(`${MANUAL}/1000/normal-mode.mark`);
        files.addFile(`${MANUAL}/1000/Wallory-Backup-2.zip.partial`);
        files.failOn('kind', `${MANUAL}/1000/normal-mode.mark`);
        files.addFile(`${MANUAL}/2000/Wallory-Backup.zip`, storedZip());

        const { result, errors } = run(files);

        expect(result).toBe('done');
        expect(stepsOf(errors)).toEqual(['manual-backup-check']);
        expect(files.entries()).toEqual([
          'backups',
          'backups/manual',
          'backups/manual/1000',
          'backups/manual/1000/Wallory-Backup.zip',
          'backups/manual/1000/normal-mode.mark',
          'backups/manual/2000',
          'backups/manual/2000/Wallory-Backup.zip',
        ]);
      });

      it('keeps an unjudged folder without a final-named ZIP', () => {
        const files = createFakeLeftoverFiles();
        files.addFile(`${MANUAL}/1000/normal-mode.mark`);
        files.failOn('kind', `${MANUAL}/1000/normal-mode.mark`);
        const before = files.entries();

        const { result, errors } = run(files);

        expect(result).toBe('done');
        expect(stepsOf(errors)).toEqual(['manual-backup-check']);
        expect(files.entries()).toEqual(before);
      });

      // Before ADR-0034 a ZIP whose `kind` throws made the whole judgement throw, and the cleanup
      // deleted nothing. Now only its folder is unjudged: that folder stays, and the others are
      // handled as if it were not there, so one foreign entry no longer blocks every cleanup.
      // It does not count as an intact one, so the cut-short folder between it and the newest intact
      // one stays (4000), which is never less than the rule would keep with it judged.
      it('keeps the folder of a ZIP whose kind throws and handles the others as without it', () => {
        const files = createFakeLeftoverFiles();
        files.addFile(`${MANUAL}/1000/Wallory-Backup.zip`, storedZip().slice(0, -1));
        files.addFile(`${MANUAL}/3000/Wallory-Backup.zip`, storedZip());
        files.addFile(`${MANUAL}/4000/Wallory-Backup.zip`, storedZip().slice(0, -1));
        files.addFile(`${MANUAL}/5000/Wallory-Backup.zip`, storedZip());
        files.addFile(`${MANUAL}/5000/x.zip`);
        files.failOn('kind', `${MANUAL}/5000/x.zip`);
        files.addDirectory(`${MANUAL}/6000`);

        const { result, errors } = run(files);

        expect(result).toBe('done');
        expect(stepsOf(errors)).toEqual(['manual-backup-check']);
        expect(files.entries()).toEqual([
          'backups',
          'backups/manual',
          'backups/manual/3000',
          'backups/manual/3000/Wallory-Backup.zip',
          'backups/manual/4000',
          'backups/manual/4000/Wallory-Backup.zip',
          'backups/manual/5000',
          'backups/manual/5000/Wallory-Backup.zip',
          'backups/manual/5000/x.zip',
        ]);
      });

      it('skips a <ms> entry whose own kind throws, reports it and handles the others as without it', () => {
        const files = createFakeLeftoverFiles();
        files.addFile(`${MANUAL}/1000/Wallory-Backup.zip`, storedZip().slice(0, -1));
        files.addFile(`${MANUAL}/2000/Wallory-Backup.zip`, storedZip());
        files.addFile(`${MANUAL}/3000/Wallory-Backup.zip`, storedZip());
        files.failOn('kind', `${MANUAL}/3000`);

        const { result, errors } = run(files);

        expect(result).toBe('done');
        expect(stepsOf(errors)).toEqual(['manual-backup-check']);
        expect(files.entries()).toEqual([
          'backups',
          'backups/manual',
          'backups/manual/2000',
          'backups/manual/2000/Wallory-Backup.zip',
          'backups/manual/3000',
          'backups/manual/3000/Wallory-Backup.zip',
        ]);
      });
    });

    describe('each folder on its own (ADR-0034 §3)', () => {
      const ZIP = 'Wallory-Backup.zip';

      function causesOf(errors: readonly unknown[]): unknown[] {
        return errors.map((error) => (error as Error).cause);
      }

      it('a folder whose delete throws does not stop the others; it is reported and stays', () => {
        const files = createFakeLeftoverFiles();
        files.addFile(`${MANUAL}/1000/${ZIP}`, storedZip().slice(0, -1));
        files.addFile(`${MANUAL}/2000/${ZIP}`, storedZip().slice(0, -1));
        files.addFile(`${MANUAL}/3000/${ZIP}`, storedZip());
        files.failOn('removeDirectory', `${MANUAL}/1000`);

        const { result, errors } = run(files);

        expect(result).toBe('done');
        expect(stepsOf(errors)).toEqual(['manual-backups']);
        // Not a refusal, so nothing is cleared: the folder is tried again at the next cleanup.
        expect(files.entries()).toEqual([
          'backups',
          'backups/manual',
          'backups/manual/1000',
          `backups/manual/1000/${ZIP}`,
          'backups/manual/3000',
          `backups/manual/3000/${ZIP}`,
        ]);
      });

      it('clears a refused folder outside the kept sets: its ZIP and partial files go, the link and the folder stay', () => {
        const files = createFakeLeftoverFiles();
        files.addFile(`${MANUAL}/1000/${ZIP}`, storedZip().slice(0, -1));
        files.addFile(`${MANUAL}/1000/${ZIP}.partial`);
        files.addFile(`${MANUAL}/1000/notes.txt`);
        files.addLink(`${MANUAL}/1000/foreign`);
        files.addFile(`${MANUAL}/500/${ZIP}`, storedZip().slice(0, -1));
        files.addFile(`${MANUAL}/2000/${ZIP}`, storedZip());

        const { result, errors } = run(files);

        expect(result).toBe('done');
        // The refused delete, then the link that clearing refused as well.
        expect(stepsOf(errors)).toEqual(['manual-backups', 'manual-backups']);
        expect(causesOf(errors)).toEqual([
          expect.any(EntryTypeRefusedError),
          expect.any(EntryTypeRefusedError),
        ]);
        expect(files.entries()).toEqual([
          'backups',
          'backups/manual',
          'backups/manual/1000',
          'backups/manual/1000/foreign',
          'backups/manual/1000/notes.txt',
          'backups/manual/2000',
          `backups/manual/2000/${ZIP}`,
        ]);
      });

      it('reports a refused folder whose clearing throws, keeps it and handles the others', () => {
        const files = createFakeLeftoverFiles();
        files.addFile(`${MANUAL}/1000/${ZIP}`, storedZip().slice(0, -1));
        files.addLink(`${MANUAL}/1000/foreign`);
        files.addFile(`${MANUAL}/1500/${ZIP}`, storedZip().slice(0, -1));
        files.addFile(`${MANUAL}/2000/${ZIP}`, storedZip());
        files.failOn('clearDirectory', `${MANUAL}/1000`);

        const { result, errors } = run(files);

        expect(result).toBe('done');
        expect(stepsOf(errors)).toEqual(['manual-backups', 'manual-backups']);
        expect(causesOf(errors)[0]).toBeInstanceOf(EntryTypeRefusedError);
        expect(files.entries()).toEqual([
          'backups',
          'backups/manual',
          'backups/manual/1000',
          `backups/manual/1000/${ZIP}`,
          'backups/manual/1000/foreign',
          'backups/manual/2000',
          `backups/manual/2000/${ZIP}`,
        ]);
      });

      it.each(['normal-mode.mark', 'x.zip'])(
        'neither deletes nor clears an unjudged folder with a regular ZIP and a linked %s',
        (linkName) => {
          const files = createFakeLeftoverFiles();
          files.addFile(`${MANUAL}/1000/${ZIP}`, storedZip());
          files.addFile(`${MANUAL}/1000/${ZIP}.partial`);
          files.addLink(`${MANUAL}/1000/${linkName}`);
          files.addFile(`${MANUAL}/2000/${ZIP}`, storedZip());

          const { result, errors } = run(files);

          expect(result).toBe('done');
          expect(stepsOf(errors)).toEqual(['manual-backup-check']);
          // Kept like every unjudged folder: only its regular `*.partial` goes.
          expect(files.entries()).toEqual([
            'backups',
            'backups/manual',
            'backups/manual/1000',
            `backups/manual/1000/${ZIP}`,
            `backups/manual/1000/${linkName}`,
            'backups/manual/2000',
            `backups/manual/2000/${ZIP}`,
          ]);
        },
      );

      it('reports a linked partial file in a kept folder, leaves it and its target, and removes the others', () => {
        const files = createFakeLeftoverFiles();
        withLiveData(files);
        files.addFile(`${MANUAL}/2000/${ZIP}`, storedZip());
        files.addLink(`${MANUAL}/2000/a.zip.partial`);
        files.addFile(`${MANUAL}/2000/b.zip.partial`);
        files.addFile(`${MANUAL}/3000/${ZIP}`, storedZip().slice(0, -1));
        files.addFile(`${MANUAL}/3000/${ZIP}.partial`);

        const { result, errors } = run(files);

        expect(result).toBe('done');
        expect(stepsOf(errors)).toEqual(['manual-backups']);
        expect(causesOf(errors)[0]).toBeInstanceOf(EntryTypeRefusedError);
        expect(files.bytesOf(`${FAKE_DOCUMENT_DIRECTORY}/data/home.db`)).toEqual(
          new Uint8Array([1, 2, 3]),
        );
        expect(files.entries()).toEqual([
          'backups',
          'backups/manual',
          'backups/manual/2000',
          `backups/manual/2000/${ZIP}`,
          'backups/manual/2000/a.zip.partial',
          'backups/manual/3000',
          `backups/manual/3000/${ZIP}`,
          ...LIVE_DATA,
        ]);
      });

      it('reports a partial file in a kept folder whose delete throws and removes the others', () => {
        const files = createFakeLeftoverFiles();
        files.addFile(`${MANUAL}/2000/${ZIP}`, storedZip());
        files.addFile(`${MANUAL}/2000/a.zip.partial`);
        files.addFile(`${MANUAL}/2000/b.zip.partial`);
        files.failOn('removeFile', `${MANUAL}/2000/a.zip.partial`);

        const { result, errors } = run(files);

        expect(result).toBe('done');
        expect(stepsOf(errors)).toEqual(['manual-backups']);
        expect(files.entries()).toEqual([
          'backups',
          'backups/manual',
          'backups/manual/2000',
          `backups/manual/2000/${ZIP}`,
          'backups/manual/2000/a.zip.partial',
        ]);
      });

      it('deletes no older folder next to a newer one that cannot be listed again', () => {
        const fake = createFakeLeftoverFiles();
        fake.addFile(`${MANUAL}/1000/${ZIP}`, storedZip().slice(0, -1));
        fake.addFile(`${MANUAL}/2000/${ZIP}`, storedZip());
        fake.addFile(`${MANUAL}/2000/${ZIP}.partial`);
        // Listed once for the partial files, before the judgement; the second listing of 2000 fails.
        let listingsOf2000 = 0;
        const files: FakeLeftoverFiles = {
          ...fake,
          list: (path) => {
            if (path === `${MANUAL}/2000`) {
              listingsOf2000 += 1;
              if (listingsOf2000 > 1) throw new Error('fake: list failed');
            }
            return fake.list(path);
          },
        };

        const { result, errors } = run(files);

        expect(result).toBe('done');
        expect(stepsOf(errors)).toEqual(['manual-backup-check']);
        // The partial file that was cut short is gone; nothing else is.
        expect(files.entries()).toEqual([
          'backups',
          'backups/manual',
          'backups/manual/1000',
          `backups/manual/1000/${ZIP}`,
          'backups/manual/2000',
          `backups/manual/2000/${ZIP}`,
        ]);
      });
    });

    describe('a *.partial that may be a finished backup (ADR-0054, addendum point 5)', () => {
      const FINAL = `${MANUAL}/1000/Wallory-Backup.zip`;
      const PARTIAL = `${FINAL}.partial`;

      /** The files in `backups/manual/`, relative to it. */
      function manualFiles(files: FakeLeftoverFiles): string[] {
        return files
          .entries()
          .filter((entry) => /^backups[/]manual[/][0-9]+[/]/.test(entry))
          .map((entry) => entry.slice('backups/manual/'.length));
      }

      // B8 renamed the new ZIP and deleted the older backup, then a power loss undid only the rename.
      it('gets its final name when it is the only backup left, and keeps it over more starts', () => {
        const files = createFakeLeftoverFiles();
        files.addFile(PARTIAL, storedZip());
        files.addFile(`${MANUAL}/1000/normal-mode.mark`);

        for (let start = 0; start < 2; start += 1) {
          expect(run(files)).toEqual({ result: 'done', errors: [] });
          expect(manualFiles(files)).toEqual(['1000/Wallory-Backup.zip', '1000/normal-mode.mark']);
          expect(files.bytesOf(FINAL)).toEqual(storedZip());
        }
      });

      it('pushes no other backup out and is not pushed out by a newer one', () => {
        const files = createFakeLeftoverFiles();
        files.addFile(`${MANUAL}/500/Wallory-Backup.zip`, storedZip());
        files.addFile(PARTIAL, storedZip());
        files.addFile(`${MANUAL}/2000/Wallory-Backup.zip`, storedZip());

        expect(run(files)).toEqual({ result: 'done', errors: [] });
        expect(manualFiles(files)).toEqual([
          '1000/Wallory-Backup.zip',
          '2000/Wallory-Backup.zip',
          '500/Wallory-Backup.zip',
        ]);
      });

      it('gets its final name if its end cannot be read, and reports that', () => {
        const files = createFakeLeftoverFiles();
        files.addFile(PARTIAL, storedZip());
        files.failOn('readEnd', PARTIAL);

        const { result, errors } = run(files);

        expect(result).toBe('done');
        expect(stepsOf(errors)).toEqual(['manual-backups']);
        expect(manualFiles(files)).toEqual(['1000/Wallory-Backup.zip']);
      });

      it.each([
        ['cut short', storedZip().slice(0, -1)],
        ['empty', new Uint8Array()],
      ])('is deleted with its folder if it is %s', (_case, bytes) => {
        const files = createFakeLeftoverFiles();
        files.addFile(PARTIAL, bytes);
        files.addFile(`${MANUAL}/1000/normal-mode.mark`);

        expect(run(files)).toEqual({ result: 'done', errors: [] });
        expect(files.entries()).toEqual(['backups', 'backups/manual']);
      });

      it.each([
        [
          'the rename fails',
          PARTIAL,
          (files: FakeLeftoverFiles) => files.failOn('rename', PARTIAL),
        ],
        [
          'its type cannot be read',
          PARTIAL,
          (files: FakeLeftoverFiles) => files.failOn('kind', PARTIAL),
        ],
        [
          'a cut-short ZIP has the final name',
          PARTIAL,
          (files: FakeLeftoverFiles) => files.addFile(FINAL, storedZip().slice(0, -1)),
        ],
        [
          'a folder has the final name',
          PARTIAL,
          (files: FakeLeftoverFiles) => files.addDirectory(FINAL),
        ],
        ['its name ends in no .zip.partial', `${MANUAL}/1000/other.partial`, () => undefined],
      ])('stays with its folder and is reported if %s', (_case, path, arrange) => {
        const files = createFakeLeftoverFiles();
        files.addFile(path, storedZip());
        arrange(files);
        // A newer intact backup, so a cut-short ZIP alone would not keep the folder.
        files.addFile(`${MANUAL}/2000/Wallory-Backup.zip`, storedZip());
        const before = files.entries();

        const { result, errors } = run(files);

        expect(result).toBe('done');
        expect(stepsOf(errors)).toContain('manual-backups');
        for (const error of errors) expect(String(error)).not.toContain('/');
        expect(files.entries()).toEqual(before);
        expect(files.bytesOf(path)).toEqual(storedZip());
      });

      it('names the reason without a path when there is no final name to give', () => {
        const error = new PartialKeptError();

        expect(error.code).toBe('partialKept');
        expect(error.message).not.toContain('/');
      });

      it('is no link and no folder: neither keeps an unfinished folder', () => {
        const files = createFakeLeftoverFiles();
        files.addLink(PARTIAL);
        files.addDirectory(`${MANUAL}/2000/Wallory-Backup.zip.partial`);

        const { result, errors } = run(files);

        expect(result).toBe('done');
        // The link itself, the refused delete of its folder, and the link clearing refused.
        expect(stepsOf(errors)).toEqual(['manual-backups', 'manual-backups', 'manual-backups']);
        expect(files.entries()).toEqual([
          'backups',
          'backups/manual',
          'backups/manual/1000',
          'backups/manual/1000/Wallory-Backup.zip.partial',
        ]);
      });

      it('is settled in the other folders if one cannot be listed', () => {
        const files = createFakeLeftoverFiles();
        files.addFile(PARTIAL, storedZip());
        files.addFile(`${MANUAL}/2000/Wallory-Backup.zip.partial`);
        files.addFile(`${MANUAL}/3000/Wallory-Backup.zip.partial`);
        files.failOn('list', `${MANUAL}/3000`);

        const { result, errors } = run(files);

        expect(result).toBe('done');
        expect(stepsOf(errors)).toEqual(['manual-backup-check']);
        expect(files.entries()).toEqual([
          'backups',
          'backups/manual',
          'backups/manual/1000',
          'backups/manual/1000/Wallory-Backup.zip',
          'backups/manual/3000',
          'backups/manual/3000/Wallory-Backup.zip.partial',
        ]);
      });
    });

    // ADR-0054, addendum point 4.
    it('keeps a folder that cannot be listed and handles the others', () => {
      const files = createFakeLeftoverFiles();
      files.addFile(`${MANUAL}/1000/Wallory-Backup.zip`, storedZip().slice(0, -1));
      files.addFile(`${MANUAL}/2000/Wallory-Backup.zip`, storedZip());
      files.addDirectory(`${MANUAL}/3000`);
      files.addFile(`${MANUAL}/4000/Wallory-Backup.zip`, storedZip());
      files.failOn('list', `${MANUAL}/4000`);

      const { result, errors } = run(files);

      expect(result).toBe('done');
      expect(stepsOf(errors)).toEqual(['manual-backup-check']);
      expect(files.entries()).toEqual([
        'backups',
        'backups/manual',
        'backups/manual/2000',
        'backups/manual/2000/Wallory-Backup.zip',
        'backups/manual/4000',
        'backups/manual/4000/Wallory-Backup.zip',
      ]);
    });

    it('deletes no manual backup and is done if backups/manual/ cannot be listed', () => {
      const files = createFakeLeftoverFiles();
      files.addFile(`${MANUAL}/1000/Wallory-Backup.zip`);
      files.addDirectory(`${MANUAL}/2000`);
      files.failOn('list', MANUAL);
      const before = files.entries();

      const { result, errors } = run(files);

      expect(result).toBe('done');
      expect(stepsOf(errors)).toEqual(['manual-backups']);
      expect(files.entries()).toEqual(before);
    });
  });

  describe('snapshots/', () => {
    const PARTIAL = `${SNAPSHOTS}/pre-migration-1-2-${NOW}.db.partial`;

    it('removes an orphaned partial copy and keeps finished copies and unknown files', () => {
      const files = createFakeLeftoverFiles();
      withLiveData(files);
      files.addFile(PARTIAL);
      files.addFile(`${SNAPSHOTS}/pre-migration-0-1-1000.db.partial`);
      files.addFile(`${SNAPSHOTS}/pre-migration-0-1-1000.db`, new Uint8Array([4]));
      files.addFile(`${SNAPSHOTS}/pre-migration-1-2-2000.db`, new Uint8Array([5]));
      files.addFile(`${SNAPSHOTS}/pre-migration-1-2-2000.db-wal`);
      files.addFile(`${SNAPSHOTS}/notes.partial`);
      files.addFile(`${SNAPSHOTS}/pre-migration-2-1-3000.db.partial`);
      files.addFile(`${SNAPSHOTS}/pre-migration-1-2-0100.db.partial`);
      files.addDirectory(`${SNAPSHOTS}/pre-migration-2-3-4000.db.partial`);

      expect(run(files)).toEqual({ result: 'done', errors: [] });
      expect(files.entries()).toEqual([
        ...LIVE_DATA,
        'snapshots',
        'snapshots/notes.partial',
        'snapshots/pre-migration-0-1-1000.db',
        'snapshots/pre-migration-1-2-0100.db.partial',
        'snapshots/pre-migration-1-2-2000.db',
        'snapshots/pre-migration-1-2-2000.db-wal',
        'snapshots/pre-migration-2-1-3000.db.partial',
        'snapshots/pre-migration-2-3-4000.db.partial',
      ]);
      expect(files.bytesOf(`${SNAPSHOTS}/pre-migration-0-1-1000.db`)).toEqual(new Uint8Array([4]));
      expect(files.bytesOf(`${SNAPSHOTS}/pre-migration-1-2-2000.db`)).toEqual(new Uint8Array([5]));
    });

    it('never removes a partial copy while a copy before migrating may still be written', () => {
      const files = createFakeLeftoverFiles();
      files.addFile(PARTIAL, new Uint8Array([6]));
      files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/backup-work/database.sqlite`);

      expect(run(files, false)).toEqual({ result: 'done', errors: [] });
      expect(files.bytesOf(PARTIAL)).toEqual(new Uint8Array([6]));
      expect(files.entries()).not.toContain('backup-work');
    });

    it('is done without a snapshots/ folder, or with a file in its place', () => {
      const files = createFakeLeftoverFiles();
      expect(run(files)).toEqual({ result: 'done', errors: [] });

      files.addFile(SNAPSHOTS);
      expect(run(files)).toEqual({ result: 'done', errors: [] });
      expect(files.entries()).toEqual(['snapshots']);
    });

    it.each<['kind' | 'list', string]>([
      ['kind', SNAPSHOTS],
      ['list', SNAPSHOTS],
    ])(
      'reports a failed %s of snapshots/ without failing or deleting anything',
      (operation, path) => {
        const files = createFakeLeftoverFiles();
        files.addFile(PARTIAL);
        files.failOn(operation, path);

        const { result, errors } = run(files);

        expect(result).toBe('done');
        expect(stepsOf(errors)).toEqual(['snapshot-partial']);
        expect(files.entries()).toContain('snapshots/pre-migration-1-2-1764201600000.db.partial');
      },
    );

    it('reports a failed removal without a path, without failing, and removes the others', () => {
      const files = createFakeLeftoverFiles();
      const other = `${SNAPSHOTS}/pre-migration-2-3-${NOW}.db.partial`;
      files.addFile(PARTIAL);
      files.addFile(other);
      files.failOn('removeFile', PARTIAL);

      const { result, errors } = run(files);

      expect(result).toBe('done');
      expect(stepsOf(errors)).toEqual(['snapshot-partial']);
      expect((errors[0] as Error).message).not.toContain('/');
      expect((errors[0] as Error).cause).toBeInstanceOf(Error);
      expect(files.bytesOf(other)).toBeUndefined();
      expect(files.entries()).toContain('snapshots/pre-migration-1-2-1764201600000.db.partial');
    });

    it('touches nothing in snapshots/ while a restore marker exists', () => {
      const files = createFakeLeftoverFiles();
      files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/restore.json`);
      files.addFile(PARTIAL);

      expect(run(files)).toEqual({ result: 'restart-required', errors: [] });
      expect(files.entries()).toContain('snapshots/pre-migration-1-2-1764201600000.db.partial');
    });
  });

  describe('data.discard/', () => {
    const DISCARD = `${FAKE_DOCUMENT_DIRECTORY}/data.discard`;

    function withDiscard(files: FakeLeftoverFiles): void {
      withLiveData(files);
      files.addFile(`${DISCARD}/home.db`);
      files.addFile(`${DISCARD}/files/photo/old.jpg`);
    }

    const DAMAGED = [
      `data.damaged-${NOW}`,
      `data.damaged-${NOW}/files`,
      `data.damaged-${NOW}/files/photo`,
      `data.damaged-${NOW}/files/photo/old.jpg`,
      `data.damaged-${NOW}/home.db`,
    ];

    // Nothing about `safety.zip` proves that it holds this data (ADR-0055 §4).
    it.each<[string, (files: FakeLeftoverFiles) => void]>([
      ['is intact', (files) => files.addFile(SAFETY_ZIP, storedZip())],
      ['was cut short', (files) => files.addFile(SAFETY_ZIP, storedZip().slice(0, -1))],
      ['is a folder', (files) => files.addDirectory(SAFETY_ZIP)],
      [
        'cannot be read',
        (files) => {
          files.addFile(SAFETY_ZIP, storedZip());
          files.failOn('readEnd', SAFETY_ZIP);
        },
      ],
    ])('is kept as data.damaged-<ms>/ when safety.zip %s', (_case, addSafetyZip) => {
      const files = createFakeLeftoverFiles();
      withDiscard(files);
      addSafetyZip(files);

      expect(run(files)).toEqual({ result: 'done', errors: [] });
      expect(files.entries()).toEqual(
        ['backups', 'backups/safety', 'backups/safety/safety.zip', ...LIVE_DATA, ...DAMAGED].sort(),
      );
    });

    it.each<[string, (files: FakeLeftoverFiles) => void]>([
      ['data/ is missing', () => undefined],
      ['data/ is a file', (files) => files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/data`)],
    ])('stays where it is when %s, since the start needs it there', (_case, addData) => {
      const files = createFakeLeftoverFiles();
      addData(files);
      files.addFile(`${DISCARD}/home.db`);
      files.addFile(SAFETY_ZIP, storedZip());
      const before = files.entries();

      const { result, errors } = run(files);

      expect(result).toBe('failed');
      expect(stepsOf(errors)).toEqual(['data-discard']);
      expect((errors[0] as Error).cause).toMatchObject({ code: 'discardWithoutData' });
      expect(((errors[0] as Error).cause as Error).message).not.toContain('/');
      expect(files.entries()).toEqual(before);
    });

    it.each(['data.previous', 'data.failed'])(
      'is kept as data.damaged-<ms>/ while %s/ exists',
      (swapFolder) => {
        const files = createFakeLeftoverFiles();
        withDiscard(files);
        files.addFile(`${FAKE_DOCUMENT_DIRECTORY}/${swapFolder}/home.db`);
        files.addFile(SAFETY_ZIP, storedZip());

        const { result, errors } = run(files, true, ['data.previous']);

        // A rest the start repair could not rename is in the way of a restore only (#407, #430).
        const isFailed = swapFolder === 'data.failed';
        expect(result).toBe('restore-blocked');
        expect(stepsOf(errors)).toEqual([isFailed ? 'data-failed' : 'data-previous']);
        const { cause } = errors[0] as Error;
        expect(cause).toMatchObject({ code: isFailed ? 'failedDataLeft' : 'previousDataLeft' });
        expect((cause as Error).message).not.toContain('/');
        expect(files.entries()).toEqual(
          [
            'backups',
            'backups/safety',
            'backups/safety/safety.zip',
            ...LIVE_DATA,
            ...DAMAGED,
            swapFolder,
            `${swapFolder}/home.db`,
          ].sort(),
        );
      },
    );

    it('takes the next free number, and never replaces a folder set aside before', () => {
      const files = createFakeLeftoverFiles();
      withLiveData(files);
      const old = Uint8Array.from([8]);
      files.addFile(`${DISCARD}/home.db`, old);
      files.addDirectory(`${FAKE_DOCUMENT_DIRECTORY}/data.damaged-${NOW}`);
      files.addDirectory(`${FAKE_DOCUMENT_DIRECTORY}/data.damaged-${NOW + 1}`);

      expect(run(files)).toEqual({ result: 'done', errors: [] });

      const target = `${FAKE_DOCUMENT_DIRECTORY}/data.damaged-${NOW + 2}/home.db`;
      expect(files.bytesOf(target)).toEqual(old);
      expect(files.entries()).toContain(`data.damaged-${NOW}`);
      expect(files.entries()).not.toContain('data.discard');
    });

    it('stays where it is when the rename fails, and only a restore is blocked', () => {
      const files = createFakeLeftoverFiles();
      withDiscard(files);
      files.failOn('rename', DISCARD);
      const before = files.entries();

      const { result, errors } = run(files);

      expect(result).toBe('restore-blocked');
      expect(stepsOf(errors)).toEqual(['data-discard']);
      expect(files.entries()).toEqual(before);
    });
  });

  describe('the safety backup of an interrupted restore (ADR-0055 §4)', () => {
    const PARTIAL = `${PENDING_ZIP}.partial`;
    const SAFETY = `${FAKE_DOCUMENT_DIRECTORY}/backups/safety`;
    const EARLIER = Uint8Array.from([5, 5]);
    const inDocuments = (name: string): string => `${FAKE_DOCUMENT_DIRECTORY}/${name}`;

    /** Live data and the `safety.zip` of an earlier restore, which no cleanup may change. */
    function device(): FakeLeftoverFiles {
      const files = createFakeLeftoverFiles();
      withLiveData(files);
      files.addFile(SAFETY_ZIP, EARLIER);
      return files;
    }

    /** What is in `backups/safety/` besides the unchanged `safety.zip`. */
    function othersInSafety(files: FakeLeftoverFiles): string[] {
      expect(files.bytesOf(SAFETY_ZIP)).toEqual(EARLIER);
      return files
        .entries()
        .filter(
          (name) => name.startsWith('backups/safety/') && name !== 'backups/safety/safety.zip',
        );
    }

    it.each<[string, Uint8Array]>([
      ['intact', storedZip()],
      ['cut short', storedZip().slice(0, -1)],
      ['empty', new Uint8Array()],
    ])('keeps a pending.zip that is %s, without reading it', (_case, bytes) => {
      const files = device();
      files.addFile(PENDING_ZIP, bytes);
      files.failOn('readEnd', PENDING_ZIP);

      expect(run(files)).toEqual({ result: 'done', errors: [] });

      expect(othersInSafety(files)).toEqual([KEPT]);
      expect(files.bytesOf(inDocuments(KEPT))).toEqual(bytes);
    });

    it('keeps every one under a number of its own, also with the clock set back', () => {
      const files = device();
      for (const [index, now] of [NOW, NOW, NOW - 5].entries()) {
        files.addFile(PENDING_ZIP, Uint8Array.from([index]));
        const result = runLeftoverCleanup({
          files,
          now: () => now,
          reportError: (error) => {
            throw error;
          },
          snapshotWritesSettled: () => true,
        });
        expect(result).toBe('done');
      }

      const kept = [NOW - 5, NOW, NOW + 1].map((ms) => `backups/safety/kept-${ms}.zip`);
      expect(othersInSafety(files)).toEqual(kept);
      expect(kept.map((name) => files.bytesOf(inDocuments(name))?.[0])).toEqual([2, 0, 1]);
    });

    it('keeps a pending.zip.partial that ends intact, next to a pending.zip', () => {
      const files = device();
      files.addFile(PARTIAL, storedZip());
      files.addFile(PENDING_ZIP, Uint8Array.from([1]));

      expect(run(files)).toEqual({ result: 'done', errors: [] });

      const second = `backups/safety/kept-${NOW + 1}.zip`;
      expect(othersInSafety(files)).toEqual([KEPT, second]);
      expect(files.bytesOf(inDocuments(KEPT))).toEqual(storedZip());
      expect(files.bytesOf(inDocuments(second))).toEqual(Uint8Array.from([1]));
    });

    it('keeps a pending.zip.partial whose end cannot be read, and reports that', () => {
      const files = device();
      files.addFile(PARTIAL, storedZip().slice(0, -1));
      files.failOn('readEnd', PARTIAL);

      const { result, errors } = run(files);

      expect(result).toBe('done');
      expect(stepsOf(errors)).toEqual(['pending-zip-partial']);
      expect(othersInSafety(files)).toEqual([KEPT]);
    });

    it.each<[string, Uint8Array]>([
      ['cut short', storedZip().slice(0, -1)],
      ['empty', new Uint8Array()],
    ])('deletes a pending.zip.partial that is %s', (_case, bytes) => {
      const files = device();
      files.addFile(PARTIAL, bytes);

      expect(run(files)).toEqual({ result: 'done', errors: [] });
      expect(othersInSafety(files)).toEqual([]);
    });

    it('sets a folder at either name aside, and never deletes it', () => {
      const files = device();
      files.addFile(`${PARTIAL}/a`);
      files.addFile(`${PENDING_ZIP}/b`);

      expect(run(files)).toEqual({ result: 'done', errors: [] });
      const second = `backups/safety/kept-${NOW + 1}.zip`;
      expect(othersInSafety(files)).toEqual([KEPT, `${KEPT}/a`, second, `${second}/b`]);
    });

    it.each<[LeftoverCleanupStep, 'rename' | 'removeFile' | 'list' | 'kind', string]>([
      ['pending-zip', 'rename', PENDING_ZIP],
      ['pending-zip-partial', 'removeFile', PARTIAL],
      ['pending-zip-partial', 'kind', PARTIAL],
      ['pending-zip', 'list', SAFETY],
      ['pending-zip', 'kind', SAFETY],
    ])('only reports a failed %s step (%s) and still ends as done', (step, operation, path) => {
      const files = device();
      files.addFile(PARTIAL, storedZip().slice(0, -1));
      files.addFile(PENDING_ZIP, storedZip());
      files.failOn(operation, path);

      const { result, errors } = run(files);

      expect(result).toBe('done');
      expect(stepsOf(errors)).toEqual([step]);
      expect((errors[0] as Error).message).not.toContain('/');
      const left = files.bytesOf(PENDING_ZIP) ?? files.bytesOf(inDocuments(KEPT));
      expect(left).toEqual(storedZip());
    });

    it('never follows or removes a link at either name', () => {
      const files = device();
      files.addLink(PARTIAL);
      const { result, errors } = run(files);

      expect(result).toBe('done');
      expect(stepsOf(errors)).toEqual(['pending-zip-partial']);
      expect((errors[0] as Error).cause).toBeInstanceOf(EntryTypeRefusedError);
      expect(othersInSafety(files)).toEqual(['backups/safety/pending.zip.partial']);
    });
  });

  describe('with a clock before 1970 (#656)', () => {
    const inDocuments = (name: string): string => `${FAKE_DOCUMENT_DIRECTORY}/${name}`;
    const failTest = (error: unknown): never => {
      throw error;
    };

    function runBefore1970(files: FakeLeftoverFiles): void {
      const result = runLeftoverCleanup({
        files,
        now: () => -5,
        reportError: failTest,
        snapshotWritesSettled: () => true,
      });
      expect(result).toBe('done');
    }

    it('sets folders aside under names the list holds, and replaces nothing', () => {
      const files = createFakeLeftoverFiles();
      withLiveData(files);
      files.addFile(inDocuments('data.damaged-0/home.db'), Uint8Array.from([1]));
      files.addFile(`${STAGING}/home.db`, headerWith(7));
      files.addFile(inDocuments('data.discard/home.db'), Uint8Array.from([3]));

      runBefore1970(files);

      const tree = createFakeFileTree();
      for (const entry of files.entries()) {
        const bytes = files.bytesOf(inDocuments(entry));
        if (bytes === undefined) tree.stat.addDirectory(inDocuments(entry));
        else tree.stat.addFile(inDocuments(entry), bytes.length);
      }
      const list = readDataFoldersAside({
        tree,
        documentDirectory: FAKE_DOCUMENT_DIRECTORY,
        report: failTest,
      });
      if (list.status !== 'read') throw new Error('test: expected a list');
      const found = list.folders.map(({ deletableName: name }) => [
        name,
        files.bytesOf(inDocuments(`${name}/home.db`)),
      ]);
      expect(found).toEqual([
        ['data.damaged-2', Uint8Array.from([3])],
        ['data.damaged-1', headerWith(7)],
        ['data.damaged-0', Uint8Array.from([1])],
      ]);
    });

    it('keeps a pending.zip under a name the list holds, and replaces nothing', async () => {
      const files = createFakeLeftoverFiles();
      withLiveData(files);
      const earlier = Uint8Array.from([1]);
      files.addFile(inDocuments('backups/safety/kept-0.zip'), earlier);
      files.addFile(PENDING_ZIP, storedZip());

      runBefore1970(files);

      const list = await readSafetyBackups({
        files: { ...files, openForReading: fakeMarkerFiles(files).openForReading },
        createSha256: createNobleSha256,
        now: () => -5,
        report: () => undefined,
      });
      if (list.status !== 'read') throw new Error('test: expected a list');
      expect(list.entries.map(({ backup }) => backup)).toEqual([{ keptAt: 1 }, { keptAt: 0 }]);
      expect(files.bytesOf(inDocuments('backups/safety/kept-1.zip'))).toEqual(storedZip());
      expect(files.bytesOf(inDocuments('backups/safety/kept-0.zip'))).toEqual(earlier);
    });
  });
});
