// The save phase of a capture on fakes: the save cases of ADR-0035 §4 (#293). Synthetic data only.
import { describe, expect, it } from '@jest/globals';
import {
  DatabaseError,
  STORAGE_RESERVE_BYTES,
  type DatabaseErrorDetail,
  type EntityId,
  type Photo,
  type PhotoInput,
} from '@nordbrise/home-core';

import { stripAndVerifyJpeg, type VerifiedJpeg } from '../../../domain/photos/verified-jpeg';
import {
  DataReplacedError,
  RestartRequiredError,
  WritesBlockedError,
} from '../../../services/data-access/guarded-repositories';
import { createFileSaveGuard } from '../../../services/files/file-save-guard';
import { createCaptureLock } from '../../../services/photos/capture-lock';
import {
  openPhotoSave,
  type PhotoSave,
  type PhotoSaveDeps,
  type PhotoSaveRequest,
} from '../../../services/photos/save-photo';
import { createFakeFileStat } from '../../../test-support/fake-file-stat';
import { createFakeFileSync } from '../../../test-support/fake-file-sync';
import { createFakeStoredFileWrites } from '../../../test-support/fake-stored-file-writes';
import { syntheticJpeg } from '../../../test-support/synthetic-jpeg';

const DATA = '/doc/data';
const PROPERTY = '019a0000-0000-7000-8000-0000000000a1';
const ROOM = '019a0000-0000-7000-8000-0000000000b1';
const WALL = '019a0000-0000-7000-8000-0000000000c1';
const FIRST_ID = '019a0000-0000-7000-8000-000000000001';
const SECOND_ID = '019a0000-0000-7000-8000-000000000002';
const THIRD_ID = '019a0000-0000-7000-8000-000000000003';
const TAKEN_AT = 1_795_107_600_000;

const pathOf = (id: EntityId): string => `${DATA}/files/photo/${id}.jpg`;

function verifiedJpeg(): VerifiedJpeg {
  const size = { widthPx: 12, heightPx: 9 };
  const result = stripAndVerifyJpeg(syntheticJpeg({ width: 12, height: 9 }), size);
  if (!result.ok) throw new Error('synthetic JPEG did not verify');
  return result.jpeg;
}

const JPEG = verifiedJpeg();
const REQUEST: PhotoSaveRequest = {
  photo: { jpeg: JPEG, takenAt: TAKEN_AT },
  propertyId: PROPERTY,
  roomId: ROOM,
  wallId: WALL,
  stage: 'before_plaster',
  note: 'Leitung links',
};

/** An error of the platform, with a path no outcome may show. */
const platformError = (): Error => new Error(`EIO: i/o error, open '${pathOf(FIRST_ID)}'`);

const databaseError = (detail: DatabaseErrorDetail): DatabaseError => new DatabaseError(detail);
const COMMIT_FAILED = databaseError({
  code: 'write-failed',
  step: 'commit',
  reason: 'error',
  entity: null,
});

/** Lets every queued promise callback run. */
async function flush(): Promise<void> {
  for (let i = 0; i < 30; i += 1) await Promise.resolve();
}

function setUp(over: Partial<PhotoSaveDeps> = {}) {
  const tree = createFakeFileStat();
  tree.addDirectory(`${DATA}/files`);
  const writes = createFakeStoredFileWrites(tree);
  const sync = createFakeFileSync();
  const guard = createFileSaveGuard();
  const captureLock = createCaptureLock();
  const log: string[] = [];
  writes.onWrite(() => log.push('write'));
  sync.onCall(() => log.push('sync'));

  /** The stored rows; like the table, never two with one ID. */
  const rows = new Map<EntityId, PhotoInput>();
  /** What the next creates do besides storing: throw, before or after the row is stored. */
  const plans: { readonly error: unknown; readonly applied: boolean }[] = [];
  let duringCreate: () => void = () => undefined;
  let readError: Error | null = null;
  const photos: PhotoSaveDeps['photos'] = {
    create: (id, input) => {
      log.push(`create ${id}`);
      duringCreate();
      const plan = plans.shift();
      if (plan !== undefined && !plan.applied) throw plan.error;
      if (rows.has(id)) throw databaseError({ code: 'entity-exists', entity: 'photo', id });
      if (tree.lstat(pathOf(id)) === null) throw new Error('test: a row without its file');
      rows.set(id, input);
      if (plan !== undefined) throw plan.error;
      return { ok: true, value: { id, ...input } as unknown as Photo };
    },
    findById: (id) => {
      if (readError !== null) throw readError;
      const input = rows.get(id);
      return input === undefined ? null : ({ id, ...input } as unknown as Photo);
    },
  };
  const ids = [FIRST_ID, SECOND_ID, THIRD_ID];
  const fileStat = {
    lstat: (path: string) => {
      const entry = tree.lstat(path);
      if (path === pathOf(FIRST_ID) && entry !== null) log.push('lstat');
      return entry;
    },
    realpath: (path: string) => tree.realpath(path),
  };
  const deps: PhotoSaveDeps = {
    guard,
    lock: {
      runExclusive: (operation) =>
        captureLock.runExclusive(async () => {
          log.push('lock');
          try {
            return await operation();
          } finally {
            log.push('unlock');
          }
        }),
    },
    files: {
      dataDirectory: DATA,
      loadFileStat: () => fileStat,
      loadFileSync: () => sync,
      writes,
    },
    availableDiskSpace: () => STORAGE_RESERVE_BYTES,
    photos,
    newId: () => {
      const id = ids.shift();
      if (id === undefined) throw new Error('test: no ID left');
      return id;
    },
    ...over,
  };
  return {
    tree,
    writes,
    sync,
    guard,
    captureLock,
    log,
    rows,
    deps,
    open: (request: PhotoSaveRequest = REQUEST): PhotoSave => {
      const start = openPhotoSave(request, deps);
      if (start.kind !== 'open') throw new Error(`expected an open save, got ${start.kind}`);
      return start.save;
    },
    failCreate: (error: unknown, applied = false) => plans.push({ error, applied }),
    failReads: (error: Error | null) => {
      readError = error;
    },
    onCreate: (hook: () => void) => {
      duringCreate = hook;
    },
  };
}

const failedWith = (failure: string, maybeSaved = failure === 'maybe-saved') => ({
  kind: 'failed',
  failure,
  maybeSaved,
});

describe('openPhotoSave', () => {
  it('writes, checks and syncs the file before it creates the row, under the capture lock', async () => {
    const test = setUp();
    const save = test.open();
    expect(test.log).toEqual([]);

    const outcome = await save.save();

    expect(outcome).toEqual({ kind: 'saved', photoId: FIRST_ID });
    expect(test.log).toEqual(['lock', 'write', 'lstat', 'sync', `create ${FIRST_ID}`, 'unlock']);
    expect([...test.rows]).toEqual([
      [
        FIRST_ID,
        {
          propertyId: PROPERTY,
          roomId: ROOM,
          wallId: WALL,
          filePath: `photo/${FIRST_ID}.jpg`,
          widthPx: 12,
          heightPx: 9,
          stage: 'before_plaster',
          takenAt: TAKEN_AT,
          note: 'Leitung links',
        },
      ],
    ]);
    expect(Array.from(test.writes.written.get(pathOf(FIRST_ID)) ?? [])).toEqual(
      Array.from(JPEG.bytes),
    );
    expect(test.sync.calls).toEqual([
      { filePath: pathOf(FIRST_ID), topDirectory: DATA, expectedSize: JPEG.bytes.length },
    ]);
  });

  it('lets a restore start once the photo is saved, and saves it only once', async () => {
    const test = setUp();
    const save = test.open();

    const [first, doubleTap] = await Promise.all([save.save(), save.save()]);
    const again = await save.save();
    save.end();

    expect(doubleTap).toBe(first);
    expect(again).toBe(first);
    expect(test.rows.size).toBe(1);
    expect(test.guard.startRestore()).toEqual({ started: true });
  });

  it('opens no save for a note home-core refuses, and writes nothing', () => {
    const test = setUp();

    const start = openPhotoSave({ ...REQUEST, note: 'x'.repeat(100_000) }, test.deps);

    expect(start).toMatchObject({ kind: 'invalid', issues: [{ field: 'note', code: 'tooLong' }] });
    expect(test.log).toEqual([]);
    expect(test.guard.startRestore()).toEqual({ started: true });
  });
});

describe('a restore and a save', () => {
  it('refuses a save while a restore runs, and lets it through after the restore', async () => {
    const test = setUp();
    test.guard.startRestore();

    expect(openPhotoSave(REQUEST, test.deps)).toEqual({
      kind: 'refused',
      failure: 'restore-running',
    });
    expect(test.log).toEqual([]);

    test.guard.finishRestore();
    await expect(test.open().save()).resolves.toMatchObject({ kind: 'saved' });
  });

  it('refuses a restore from the opening on, while the sync runs and while the error waits', async () => {
    const test = setUp();
    const saveOpen = { started: false, reason: 'save-open' };
    const save = test.open();
    expect(test.guard.startRestore()).toEqual(saveOpen);

    const held = test.sync.holdNext();
    const attempt = save.save();
    await held.called;
    expect(test.guard.startRestore()).toEqual(saveOpen);
    held.reject(platformError());

    await expect(attempt).resolves.toEqual(failedWith('file-not-written'));
    expect(test.guard.startRestore()).toEqual(saveOpen);
    save.end();
    expect(test.guard.startRestore()).toEqual({ started: true });
  });

  it('retries a failed create with the same ID after a restore was refused', async () => {
    const test = setUp();
    test.failCreate(COMMIT_FAILED);
    const save = test.open();
    await save.save();

    expect(test.guard.startRestore()).toEqual({ started: false, reason: 'save-open' });

    await expect(save.save()).resolves.toEqual({ kind: 'saved', photoId: FIRST_ID });
    expect(test.tree.lstat(pathOf(FIRST_ID))).not.toBeNull();
  });
});

describe('a failure before the row', () => {
  type Test = ReturnType<typeof setUp>;
  it.each<[string, string, (test: Test) => void]>([
    ['the write', 'file-not-written', ({ writes }) => writes.failNextWrite(platformError(), 5)],
    ['the size check', 'file-not-written', ({ writes }) => writes.shortenNextWrite(5)],
    ['the sync', 'file-not-written', ({ sync }) => sync.rejectNext(platformError())],
  ])(
    'after a failure of %s, creates no row, keeps the file and retries with the same bytes in a new one',
    async (_step, failure, arrange) => {
      const test = setUp();
      arrange(test);
      const save = test.open();

      const outcome = await save.save();

      expect(outcome).toEqual(failedWith(failure));
      expect(test.rows.size).toBe(0);
      expect(test.captureLock.isBusy()).toBe(false);
      const left = test.tree.lstat(pathOf(FIRST_ID));
      expect(left).not.toBeNull();

      await expect(save.save()).resolves.toEqual({ kind: 'saved', photoId: SECOND_ID });
      expect([...test.rows.keys()]).toEqual([SECOND_ID]);
      expect(Array.from(test.writes.written.get(pathOf(SECOND_ID)) ?? [])).toEqual(
        Array.from(JPEG.bytes),
      );
      expect(test.sync.calls.at(-1)).toEqual({
        filePath: pathOf(SECOND_ID),
        topDirectory: DATA,
        expectedSize: JPEG.bytes.length,
      });
      expect(test.tree.lstat(pathOf(FIRST_ID))).toEqual(left);
    },
  );

  it('fails without a row when the native module cannot be loaded', async () => {
    const test = setUp();
    const save = openPhotoSave(REQUEST, {
      ...test.deps,
      files: {
        ...test.deps.files,
        loadFileSync: () => {
          throw platformError();
        },
      },
    });
    if (save.kind !== 'open') throw new Error('expected an open save');

    await expect(save.save.save()).resolves.toEqual(failedWith('storage-unavailable'));
    expect(test.log).toEqual(['lock', 'unlock']);
  });

  it('fails without a row when data/files is a link', async () => {
    const test = setUp();
    test.tree.remove(`${DATA}/files`);
    test.tree.addSymlink(`${DATA}/files`, '/elsewhere');

    await expect(test.open().save()).resolves.toEqual(failedWith('storage-unavailable'));
    expect(test.rows.size).toBe(0);
  });

  it('fails without a row when no ID can be made, and releases the lock', async () => {
    const test = setUp({
      newId: () => {
        throw platformError();
      },
    });

    await expect(test.open().save()).resolves.toEqual(failedWith('file-not-written'));
    expect(test.log).toEqual(['lock', 'unlock']);
  });
});

describe('the free storage', () => {
  it('writes nothing below 200 MB, and saves once there is enough', async () => {
    let free = STORAGE_RESERVE_BYTES - 1;
    const test = setUp({ availableDiskSpace: () => free });
    const save = test.open();

    await expect(save.save()).resolves.toEqual(failedWith('low-storage'));
    expect(test.writes.calls).toEqual([]);

    free = STORAGE_RESERVE_BYTES;
    await expect(save.save()).resolves.toMatchObject({ kind: 'saved' });
  });

  it.each<[string, () => number | null]>([
    ['null', () => null],
    ['NaN', () => Number.NaN],
    [
      'a throw',
      () => {
        throw platformError();
      },
    ],
  ])('saves when the free storage is not known (%s)', async (_name, availableDiskSpace) => {
    const test = setUp({ availableDiskSpace });

    await expect(test.open().save()).resolves.toMatchObject({ kind: 'saved' });
  });
});

describe('a failed create', () => {
  it.each([
    ['did not store the row', false],
    ['stored the row (entity-exists)', true],
  ])('that %s is retried with its ID and its file', async (_name, applied) => {
    const test = setUp();
    test.failCreate(COMMIT_FAILED, applied);
    const save = test.open();

    await expect(save.save()).resolves.toEqual(failedWith('maybe-saved'));
    expect(test.captureLock.isBusy()).toBe(false);
    test.log.length = 0;

    await expect(save.save()).resolves.toEqual({ kind: 'saved', photoId: FIRST_ID });
    expect([...test.rows.keys()]).toEqual([FIRST_ID]);
    // The file is looked at under the lock, and nothing is written again.
    expect(test.log).toEqual(['lock', 'lstat', `create ${FIRST_ID}`, 'unlock']);
    expect(test.guard.startRestore()).toEqual({ started: true });
  });

  it('needs no free storage for a retry that only creates the row', async () => {
    let free = STORAGE_RESERVE_BYTES;
    const test = setUp({ availableDiskSpace: () => free });
    test.failCreate(COMMIT_FAILED);
    const save = test.open();
    await save.save();
    free = 0;

    await expect(save.save()).resolves.toMatchObject({ kind: 'saved' });
  });

  it.each<[string, (test: ReturnType<typeof setUp>) => void]>([
    ['is gone (orphan cleanup)', ({ tree }) => tree.remove(pathOf(FIRST_ID))],
    ['has another size', ({ tree }) => tree.addFile(pathOf(FIRST_ID), 3)],
    [
      'is a folder now',
      ({ tree }) => {
        tree.remove(pathOf(FIRST_ID));
        tree.addDirectory(pathOf(FIRST_ID));
      },
    ],
  ])('is retried with a new ID and file when its file %s', async (_name, change) => {
    const test = setUp();
    test.failCreate(new WritesBlockedError());
    const save = test.open();
    await save.save();
    change(test);

    await expect(save.save()).resolves.toEqual({ kind: 'saved', photoId: SECOND_ID });
    expect([...test.rows.keys()]).toEqual([SECOND_ID]);
    expect(test.tree.lstat(pathOf(SECOND_ID))).toEqual({ type: 'file', size: JPEG.bytes.length });
  });

  it('never makes a second photo when the device cannot say whether the file is there', async () => {
    const test = setUp();
    test.failCreate(COMMIT_FAILED, true);
    let unreadable = false;
    const { files } = test.deps;
    const start = openPhotoSave(REQUEST, {
      ...test.deps,
      files: {
        ...files,
        loadFileStat: () => {
          if (unreadable) throw platformError();
          return files.loadFileStat();
        },
      },
    });
    if (start.kind !== 'open') throw new Error('expected an open save');
    await start.save.save();

    unreadable = true;
    await expect(start.save.save()).resolves.toEqual(failedWith('storage-unavailable', true));
    unreadable = false;

    await expect(start.save.save()).resolves.toEqual({ kind: 'saved', photoId: FIRST_ID });
    expect(test.rows.size).toBe(1);
  });

  const writeFailed = (step: 'begin' | 'statement' | 'commit', reason: 'storage-full' | 'error') =>
    databaseError({ code: 'write-failed', step, reason, entity: 'photo' });
  it.each<[string, unknown, string]>([
    ['blocked writes', new WritesBlockedError(), 'writes-blocked'],
    ['a needed restart', new RestartRequiredError(), 'restart-required'],
    ['replaced data', new DataReplacedError(), 'data-replaced'],
    [
      'a wall that is gone',
      databaseError({ code: 'entity-not-found', entity: 'wall', id: WALL }),
      'target-missing',
    ],
    [
      'a wall in the trash',
      databaseError({ code: 'entity-deleted', entity: 'wall', id: WALL }),
      'target-missing',
    ],
    [
      'a wall of another room',
      databaseError({ code: 'assignment-mismatch', entity: 'photo', column: 'room_id' }),
      'target-missing',
    ],
    ['no storage', writeFailed('statement', 'storage-full'), 'storage-full'],
    ['no storage at the commit', writeFailed('commit', 'storage-full'), 'maybe-saved'],
    ['a failed statement', writeFailed('statement', 'error'), 'row-not-created'],
    [
      'an unexpected database error',
      databaseError({ code: 'read-failed', entity: 'photo' }),
      'maybe-saved',
    ],
    ['an unknown error', platformError(), 'maybe-saved'],
  ])('names %s without a path, an ID or an error text', async (_name, error, failure) => {
    const test = setUp();
    test.failCreate(error);

    const outcome = await test.open().save();

    expect(outcome).toEqual(failedWith(failure));
    expect(test.tree.lstat(pathOf(FIRST_ID))).not.toBeNull();
  });

  it('says that the photo may be saved after a failed rollback, which can follow a COMMIT', async () => {
    const test = setUp();
    test.failCreate(databaseError({ code: 'rollback-failed' }));

    await expect(test.open().save()).resolves.toEqual(failedWith('restart-required', true));
  });

  it.each<[string, unknown, string]>([
    ['blocked writes', new WritesBlockedError(), 'writes-blocked'],
    ['a needed restart', new RestartRequiredError(), 'restart-required'],
    ['replaced data', new DataReplacedError(), 'data-replaced'],
    [
      'a wall in the trash',
      databaseError({ code: 'entity-deleted', entity: 'wall', id: WALL }),
      'target-missing',
    ],
    ['a failed statement', writeFailed('statement', 'error'), 'row-not-created'],
    ['no storage', writeFailed('statement', 'storage-full'), 'storage-full'],
  ])('keeps saying that the photo may be saved on %s after it', async (_name, error, failure) => {
    const test = setUp();
    test.failCreate(COMMIT_FAILED, true);
    test.failCreate(error);
    const save = test.open();
    await save.save();

    await expect(save.save()).resolves.toEqual(failedWith(failure, true));
    await expect(save.save()).resolves.toEqual({ kind: 'saved', photoId: FIRST_ID });
    expect(test.rows.size).toBe(1);
  });

  it.each<[string, boolean, (test: ReturnType<typeof setUp>) => void]>([
    ['is missing: not saved', false, ({ tree }) => tree.remove(pathOf(FIRST_ID))],
    ['has another size: may be saved', true, ({ tree }) => tree.addFile(pathOf(FIRST_ID), 3)],
  ])('knows after an unclear create whose file %s', async (_name, maybeSaved, change) => {
    let free = STORAGE_RESERVE_BYTES;
    const test = setUp({ availableDiskSpace: () => free });
    test.failCreate(COMMIT_FAILED);
    const save = test.open();
    await save.save();
    change(test);
    free = 0;

    await expect(save.save()).resolves.toEqual(failedWith('low-storage', maybeSaved));
  });

  describe('over several IDs', () => {
    type Test = ReturnType<typeof setUp>;
    /** How the create of one ID failed, and how its file is at the next attempt. */
    interface Attempt {
      readonly create: 'unclear, row stored' | 'unclear, no row' | 'refused';
      readonly file: 'missing' | 'changed' | 'unreadable';
    }
    const planCreate = ({ failCreate }: Test, create: Attempt['create']): void => {
      if (create === 'refused') failCreate(new WritesBlockedError());
      else failCreate(COMMIT_FAILED, create === 'unclear, row stored');
    };
    const changeFile = ({ tree }: Test, id: EntityId, file: Attempt['file']): void => {
      if (file === 'missing') tree.remove(pathOf(id));
      else if (file === 'changed') tree.addFile(pathOf(id), 3);
      else tree.failOn('lstat', pathOf(id), platformError());
    };

    it('still says that the first may be saved when only the file of the second is missing', async () => {
      let free = STORAGE_RESERVE_BYTES;
      const test = setUp({ availableDiskSpace: () => free });
      const save = test.open();
      planCreate(test, 'unclear, row stored');
      await save.save();
      changeFile(test, FIRST_ID, 'changed');
      planCreate(test, 'refused');
      await expect(save.save()).resolves.toEqual(failedWith('writes-blocked', true));
      changeFile(test, SECOND_ID, 'missing');
      free = 0;

      await expect(save.save()).resolves.toEqual(failedWith('low-storage', true));
      expect([...test.rows.keys()]).toEqual([FIRST_ID]);
    });

    const creates = ['unclear, row stored', 'unclear, no row', 'refused'] as const;
    const files = ['missing', 'changed', 'unreadable'] as const;
    // The app deletes only files that no row names, so a stored row never misses its file.
    const attempts: Attempt[] = creates
      .flatMap((create) => files.map((file) => ({ create, file })))
      .filter(({ create, file }) => create !== 'unclear, row stored' || file !== 'missing');
    const mayExist = ({ create, file }: Attempt): boolean =>
      create !== 'refused' && file !== 'missing';
    const keepsItsId = (attempt: Attempt): boolean =>
      mayExist(attempt) && attempt.file === 'unreadable';
    const cases = attempts
      .filter((first) => !keepsItsId(first))
      .flatMap((first) =>
        attempts.map((second): [string, Attempt, Attempt] => [
          `${first.create} and ${first.file}, then ${second.create} and ${second.file}`,
          first,
          second,
        ]),
      );

    it.each(cases)('knows whether a row may exist: %s', async (_name, first, second) => {
      let free = STORAGE_RESERVE_BYTES;
      const test = setUp({ availableDiskSpace: () => free });
      const save = test.open();
      planCreate(test, first.create);
      await save.save();
      changeFile(test, FIRST_ID, first.file);
      planCreate(test, second.create);
      await save.save();
      changeFile(test, SECOND_ID, second.file);
      free = 0;

      const maybeSaved = mayExist(first) || mayExist(second);
      await expect(save.save()).resolves.toEqual(
        failedWith(keepsItsId(second) ? 'storage-unavailable' : 'low-storage', maybeSaved),
      );
      expect(maybeSaved || test.rows.size === 0).toBe(true);
    });

    it('takes a new file when the unreadable one certainly has no row, whatever the first has', async () => {
      const test = setUp();
      const save = test.open();
      planCreate(test, 'unclear, no row');
      await save.save();
      changeFile(test, FIRST_ID, 'changed');
      planCreate(test, 'refused');
      await save.save();
      changeFile(test, SECOND_ID, 'unreadable');

      await expect(save.save()).resolves.toEqual({ kind: 'saved', photoId: THIRD_ID });
      expect([...test.rows.keys()]).toEqual([THIRD_ID]);
    });
  });

  it.each<[string, unknown]>([
    ['blocked writes', new WritesBlockedError()],
    ['a failed BEGIN', writeFailed('begin', 'error')],
    ['a failed statement', writeFailed('statement', 'error')],
    ['a missing wall', databaseError({ code: 'entity-not-found', entity: 'wall', id: WALL })],
  ])('takes a new file after %s when the first one stays unreadable', async (_name, error) => {
    const test = setUp();
    test.failCreate(error);
    const save = test.open();
    await save.save();
    test.tree.failOn('lstat', pathOf(FIRST_ID), platformError());

    await expect(save.save()).resolves.toEqual({ kind: 'saved', photoId: SECOND_ID });
    expect([...test.rows.keys()]).toEqual([SECOND_ID]);
  });

  it('counts a refusal by home-core as not created', async () => {
    const test = setUp({
      photos: {
        create: () => ({ ok: false, error: { code: 'validation', issues: [] } as never }),
        findById: () => null,
      },
    });

    await expect(test.open().save()).resolves.toEqual(failedWith('row-not-created'));
  });
});

describe('asking whether an unclear save worked after all', () => {
  /** A save whose create ended at its COMMIT; `applied`: the row is stored all the same. */
  async function unclear(applied: boolean) {
    const test = setUp();
    test.failCreate(COMMIT_FAILED, applied);
    const save = test.open();
    await expect(save.save()).resolves.toEqual(failedWith('maybe-saved'));
    return { test, save };
  }

  it('finds the stored photo and ends the save as saved', async () => {
    const { test, save } = await unclear(true);

    expect(save.confirmStored()).toBe(true);

    expect(test.guard.startRestore()).toEqual({ started: true });
    save.end();
    expect(save.confirmStored()).toBe(true);
    await expect(save.save()).resolves.toEqual({ kind: 'saved', photoId: FIRST_ID });
    expect(test.rows.size).toBe(1);
  });

  it.each<[string, boolean, (test: ReturnType<typeof setUp>) => void]>([
    ['has no row', false, () => undefined],
    ['cannot be read', true, (test) => test.failReads(platformError())],
    ['has a damaged file', true, (test) => test.tree.addFile(pathOf(FIRST_ID), 3)],
  ])('stays open when the photo %s', async (_case, applied, prepare) => {
    const { test, save } = await unclear(applied);
    prepare(test);

    expect(save.confirmStored()).toBe(false);

    expect(test.guard.startRestore()).toEqual({ started: false, reason: 'save-open' });
    await expect(save.save()).resolves.toMatchObject({ kind: 'saved' });
  });

  it('answers no before the first attempt, while a retry runs and after the end', async () => {
    const fresh = setUp().open();
    expect(fresh.confirmStored()).toBe(false);

    const { save } = await unclear(true);
    const retry = save.save();
    expect(save.confirmStored()).toBe(false);
    await retry;

    const { save: ended } = await unclear(true);
    ended.end();
    expect(ended.confirmStored()).toBe(false);
  });

  it('answers no after an attempt that certainly stored nothing', async () => {
    const test = setUp();
    test.sync.rejectNext(platformError());
    const save = test.open();
    await save.save();

    expect(save.confirmStored()).toBe(false);
  });
});

describe('the end of a save', () => {
  it('creates no row when it ends while the sync runs; a restore waits for the sync', async () => {
    const test = setUp();
    const held = test.sync.holdNext();
    const save = test.open();
    const attempt = save.save();
    await held.called;

    save.end();
    expect(test.guard.startRestore()).toEqual({ started: false, reason: 'save-step-running' });
    expect(test.captureLock.isBusy()).toBe(true);
    held.resolve();
    await test.guard.whenEndedStepsSettled();
    expect(test.guard.startRestore()).toEqual({ started: true });

    await expect(attempt).resolves.toEqual({ kind: 'ended' });
    await expect(save.save()).resolves.toEqual({ kind: 'ended' });
    expect(test.rows.size).toBe(0);
    expect(test.captureLock.isBusy()).toBe(false);
    // Left for the orphan cleanup.
    expect(test.tree.lstat(pathOf(FIRST_ID))).not.toBeNull();
  });

  it('does nothing when it ends while it waits for the capture lock', async () => {
    const test = setUp();
    let release: () => void = () => undefined;
    const holder = test.captureLock.runExclusive(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const save = test.open();
    const attempt = save.save();
    await flush();
    expect(test.writes.calls).toEqual([]);

    save.end();
    expect(test.guard.startRestore()).toEqual({ started: true });
    release();
    await holder;

    await expect(attempt).resolves.toEqual({ kind: 'ended' });
    expect(test.writes.calls).toEqual([]);
  });

  it('ends a save whose error waits: no retry, and a restore may start', async () => {
    const test = setUp();
    test.failCreate(COMMIT_FAILED);
    const save = test.open();
    await save.save();

    save.end();
    save.end();

    expect(test.guard.startRestore()).toEqual({ started: true });
    await expect(save.save()).resolves.toEqual({ kind: 'ended' });
    expect(test.rows.size).toBe(0);
  });

  it('lets a create that runs finish, and keeps the guard until it has', async () => {
    const test = setUp();
    const save = test.open();
    let during: unknown;
    test.onCreate(() => {
      save.end();
      during = test.guard.startRestore();
    });

    await expect(save.save()).resolves.toEqual({ kind: 'saved', photoId: FIRST_ID });

    expect(during).toEqual({ started: false, reason: 'save-step-running' });
    expect([...test.rows.keys()]).toEqual([FIRST_ID]);
    expect(test.guard.startRestore()).toEqual({ started: true });
    expect(test.captureLock.isBusy()).toBe(false);
  });

  it.each<[string, () => never]>([
    [
      'throws',
      () => {
        throw COMMIT_FAILED;
      },
    ],
    ['is refused', () => ({ ok: false, error: { issues: [] } }) as never],
  ])('retries nothing when a create that runs at the end %s', async (_name, result) => {
    let end: () => void = () => undefined;
    const test = setUp({
      photos: {
        create: () => {
          end();
          return result();
        },
        findById: () => null,
      },
    });
    const save = test.open();
    end = () => save.end();

    await expect(save.save()).resolves.toEqual({ kind: 'ended' });
    expect(test.guard.startRestore()).toEqual({ started: true });
  });

  it('holds no lock while its error waits for the user', async () => {
    const test = setUp();
    test.sync.rejectNext(platformError());
    await test.open().save();

    await expect(test.captureLock.runExclusive(async () => 'cleanup')).resolves.toBe('cleanup');
  });
});
