import { describe, expect, it, jest } from '@jest/globals';
import {
  createContactRepository,
  createDeviceRepository,
  createDocumentRepository,
  DatabaseError,
  type DeviceId,
  type MigratedDatabase,
} from '@nordbrise/home-core';

import { createDataLock } from '../../../services/backup/data-lock';
import {
  createGuardedRepositories,
  DataReplacedError,
  guardRepositories,
  RestartRequiredError,
  WritesBlockedError,
  type ConnectionState,
  type Repositories,
  type WriteGate,
} from '../../../services/data-access/guarded-repositories';

/** A synthetic ID; the repositories behind the guard are fakes or never reached. */
const ID = '019a0000-0000-7000-8000-000000000001';
const OTHER_ID = '019a0000-0000-7000-8000-000000000002';

type RepositoryName = keyof Repositories;
type AnyMethod = (...args: unknown[]) => unknown;

/** Every method of every repository, sorted into read or write, with arguments to call it with. */
const METHODS: readonly {
  readonly repository: RepositoryName;
  readonly method: string;
  readonly access: 'read' | 'write';
  readonly args: readonly unknown[];
}[] = [
  { repository: 'property', method: 'findById', access: 'read', args: [ID] },
  { repository: 'property', method: 'list', access: 'read', args: [] },
  { repository: 'property', method: 'create', access: 'write', args: [ID, { name: 'Haus' }] },
  {
    repository: 'property',
    method: 'createWithFloors',
    access: 'write',
    args: [ID, { property: { name: 'Haus' }, floors: [{ id: OTHER_ID, name: 'Keller' }] }],
  },
  { repository: 'property', method: 'update', access: 'write', args: [ID, { name: 'Wohnung' }] },
  { repository: 'floor', method: 'findById', access: 'read', args: [ID] },
  { repository: 'floor', method: 'listByProperty', access: 'read', args: [ID] },
  {
    repository: 'floor',
    method: 'create',
    access: 'write',
    args: [ID, { propertyId: OTHER_ID, name: 'EG' }],
  },
  { repository: 'floor', method: 'update', access: 'write', args: [ID, { name: 'OG' }] },
  { repository: 'floor', method: 'reorder', access: 'write', args: [OTHER_ID, [ID]] },
  { repository: 'room', method: 'findById', access: 'read', args: [ID] },
  { repository: 'room', method: 'listByFloor', access: 'read', args: [ID] },
  {
    repository: 'room',
    method: 'create',
    access: 'write',
    args: [ID, { floorId: OTHER_ID, name: 'Bad' }],
  },
  { repository: 'room', method: 'update', access: 'write', args: [ID, { name: 'Küche' }] },
  { repository: 'room', method: 'reorder', access: 'write', args: [OTHER_ID, [ID]] },
  { repository: 'wall', method: 'findById', access: 'read', args: [ID] },
  { repository: 'wall', method: 'listByRoom', access: 'read', args: [ID] },
  { repository: 'wall', method: 'findLastUsed', access: 'read', args: [] },
  {
    repository: 'wall',
    method: 'create',
    access: 'write',
    args: [ID, { roomId: OTHER_ID, name: 'Nord' }],
  },
  { repository: 'wall', method: 'update', access: 'write', args: [ID, { name: 'Süd' }] },
  { repository: 'wall', method: 'countCascade', access: 'read', args: [ID] },
  { repository: 'wall', method: 'moveToTrash', access: 'write', args: [ID] },
  { repository: 'wall', method: 'restore', access: 'write', args: [ID] },
  { repository: 'photo', method: 'findById', access: 'read', args: [ID] },
  { repository: 'photo', method: 'listByProperty', access: 'read', args: [ID] },
  { repository: 'photo', method: 'listByRoom', access: 'read', args: [ID] },
  { repository: 'photo', method: 'listByWall', access: 'read', args: [ID] },
  { repository: 'photo', method: 'listWallSummariesByRoom', access: 'read', args: [ID] },
  { repository: 'photo', method: 'create', access: 'write', args: [ID, { propertyId: OTHER_ID }] },
  { repository: 'photo', method: 'update', access: 'write', args: [ID, { note: 'Riss' }] },
  { repository: 'photo', method: 'setCoverPhoto', access: 'write', args: [OTHER_ID, ID] },
  { repository: 'photo', method: 'countCascade', access: 'read', args: [ID] },
  { repository: 'photo', method: 'moveToTrash', access: 'write', args: [ID] },
  { repository: 'photo', method: 'restore', access: 'write', args: [ID] },
  { repository: 'contact', method: 'findById', access: 'read', args: [ID] },
  { repository: 'contact', method: 'listByProperty', access: 'read', args: [ID] },
  {
    repository: 'contact',
    method: 'create',
    access: 'write',
    args: [ID, { name: 'Muster GmbH', trade: 'heating' }],
  },
  { repository: 'contact', method: 'update', access: 'write', args: [ID, { note: 'Notdienst' }] },
  { repository: 'contact', method: 'countCascade', access: 'read', args: [ID] },
  { repository: 'contact', method: 'moveToTrash', access: 'write', args: [ID] },
  { repository: 'contact', method: 'restore', access: 'write', args: [ID] },
  { repository: 'device', method: 'findById', access: 'read', args: [ID] },
  { repository: 'device', method: 'listByProperty', access: 'read', args: [ID] },
  { repository: 'device', method: 'listByRoom', access: 'read', args: [ID] },
  { repository: 'device', method: 'listByContact', access: 'read', args: [ID] },
  {
    repository: 'device',
    method: 'create',
    access: 'write',
    args: [ID, { propertyId: OTHER_ID, name: 'Heizung' }],
  },
  { repository: 'device', method: 'update', access: 'write', args: [ID, { name: 'Therme' }] },
  { repository: 'device', method: 'change', access: 'write', args: [ID, { roomId: OTHER_ID }] },
  { repository: 'device', method: 'setRoom', access: 'write', args: [ID, OTHER_ID] },
  { repository: 'device', method: 'setContact', access: 'write', args: [ID, OTHER_ID] },
  { repository: 'device', method: 'countCascade', access: 'read', args: [ID] },
  { repository: 'device', method: 'moveToTrash', access: 'write', args: [ID] },
  { repository: 'device', method: 'restore', access: 'write', args: [ID] },
  { repository: 'document', method: 'findById', access: 'read', args: [ID] },
  { repository: 'document', method: 'listByProperty', access: 'read', args: [ID] },
  { repository: 'document', method: 'listByRoom', access: 'read', args: [ID] },
  { repository: 'document', method: 'listByDevice', access: 'read', args: [ID] },
  { repository: 'document', method: 'listByContact', access: 'read', args: [ID] },
  { repository: 'document', method: 'sumInvoicesByContact', access: 'read', args: [ID] },
  {
    repository: 'document',
    method: 'create',
    access: 'write',
    args: [
      ID,
      { propertyId: OTHER_ID, title: 'Rechnung', filePath: 'document/a.pdf', fileType: 'pdf' },
    ],
  },
  { repository: 'document', method: 'update', access: 'write', args: [ID, { title: 'Angebot' }] },
  { repository: 'document', method: 'change', access: 'write', args: [ID, { roomId: OTHER_ID }] },
  {
    repository: 'document',
    method: 'setAssignment',
    access: 'write',
    args: [ID, { roomId: OTHER_ID, deviceId: null }],
  },
  { repository: 'document', method: 'setContact', access: 'write', args: [ID, OTHER_ID] },
  { repository: 'document', method: 'countCascade', access: 'read', args: [ID] },
  { repository: 'document', method: 'moveToTrash', access: 'write', args: [ID] },
  { repository: 'document', method: 'restore', access: 'write', args: [ID] },
  { repository: 'annotation', method: 'listByPhoto', access: 'read', args: [ID] },
  {
    repository: 'annotation',
    method: 'create',
    access: 'write',
    args: [
      ID,
      { photoId: OTHER_ID, kind: 'point', utilityType: 'power', points: [{ x: 0.5, y: 0.5 }] },
    ],
  },
  { repository: 'annotation', method: 'update', access: 'write', args: [ID, { label: 'Dose' }] },
  { repository: 'measurement', method: 'listByAnnotation', access: 'read', args: [ID] },
  {
    repository: 'measurement',
    method: 'create',
    access: 'write',
    args: [ID, { annotationId: OTHER_ID, reference: 'floor', distanceCm: 30 }],
  },
  { repository: 'measurement', method: 'update', access: 'write', args: [ID, { distanceCm: 31 }] },
  { repository: 'calibration', method: 'getByPhoto', access: 'read', args: [ID] },
  {
    repository: 'calibration',
    method: 'set',
    access: 'write',
    args: [
      ID,
      {
        photoId: OTHER_ID,
        pointA: { x: 0.25, y: 0.5 },
        pointB: { x: 0.75, y: 0.5 },
        realLengthCm: 100,
      },
    ],
  },
  { repository: 'photoAlignment', method: 'getByPair', access: 'read', args: [ID, OTHER_ID] },
  {
    repository: 'photoAlignment',
    method: 'set',
    access: 'write',
    args: [
      ID,
      {
        basePhotoId: OTHER_ID,
        overlayPhotoId: ID,
        controlPoints: [
          { base: { x: 0.25, y: 0.5 }, overlay: { x: 0.2, y: 0.5 } },
          { base: { x: 0.75, y: 0.5 }, overlay: { x: 0.7, y: 0.5 } },
        ],
      },
    ],
  },
  {
    repository: 'photoAlignment',
    method: 'update',
    access: 'write',
    args: [ID, { transform: { tx: 0, ty: 0, scale: 1, rotation: 0 } }],
  },
  {
    repository: 'photoAlignment',
    method: 'transferAnnotations',
    access: 'write',
    args: [ID, () => OTHER_ID],
  },
  {
    repository: 'trash',
    method: 'countCascade',
    access: 'read',
    args: [{ entity: 'room', id: ID }],
  },
  {
    repository: 'trash',
    method: 'previewCascade',
    access: 'read',
    args: [{ entity: 'room', id: ID }],
  },
  {
    repository: 'trash',
    method: 'moveToTrash',
    access: 'write',
    args: [{ entity: 'room', id: ID }],
  },
  { repository: 'trash', method: 'restore', access: 'write', args: [{ entity: 'room', id: ID }] },
  {
    repository: 'trash',
    method: 'describeGroup',
    access: 'read',
    args: [{ entity: 'room', id: ID }],
  },
  { repository: 'trash', method: 'listGroups', access: 'read', args: [] },
  { repository: 'hint', method: 'isSeen', access: 'read', args: ['hint_seen.first_drawing'] },
  { repository: 'hint', method: 'markSeen', access: 'write', args: ['hint_seen.first_drawing'] },
];

const WRITES = METHODS.filter(({ access }) => access === 'write');
const READS = METHODS.filter(({ access }) => access === 'read');

/** Fake repositories: every method a mock that returns a marker naming it. */
function fakeRepositories(): Repositories {
  const repositories: Record<string, Record<string, jest.Mock<AnyMethod>>> = {};
  for (const { repository, method } of METHODS) {
    repositories[repository] ??= {};
    repositories[repository][method] = jest.fn<AnyMethod>(() => ({
      from: `${repository}.${method}`,
    }));
  }
  return repositories as unknown as Repositories;
}

function methodOf(
  repositories: Repositories,
  repository: RepositoryName,
  method: string,
): AnyMethod {
  const found = (repositories[repository] as unknown as Record<string, AnyMethod>)[method];
  if (found === undefined) throw new Error(`${repository} has no method ${method}`);
  return found;
}

/** A gate whose answer the test sets. */
function gate(blocked: boolean) {
  return { writesBlocked: jest.fn(() => blocked) };
}

/** The app still holds the database, as in every test but those of a replaced one. */
const connectionState = (): ConnectionState => 'current';

/** `repositories` guarded by `writeGate`, with a handler for `rollback-failed` that does nothing. */
function guardWrites(repositories: Repositories, writeGate: WriteGate): Repositories {
  return guardRepositories(repositories, {
    gate: writeGate,
    connectionState,
    onRollbackFailed: () => undefined,
  });
}

describe('guardRepositories: the data lock', () => {
  it('lists every method of every repository, so none is left unguarded', () => {
    const guarded = guardWrites(fakeRepositories(), gate(false));

    for (const repository of Object.keys(guarded) as RepositoryName[]) {
      const listed = METHODS.filter((entry) => entry.repository === repository).map(
        (entry) => entry.method,
      );
      expect(Object.keys(guarded[repository]).sort()).toEqual([...listed].sort());
    }
  });

  it.each(WRITES)(
    'refuses $repository.$method while a restore blocks writes, before the repository runs',
    ({ repository, method, args }) => {
      const inner = fakeRepositories();
      const guarded = guardWrites(inner, gate(true));

      expect(() => methodOf(guarded, repository, method)(...args)).toThrow(WritesBlockedError);
      expect(methodOf(inner, repository, method)).not.toHaveBeenCalled();
    },
  );

  it.each(WRITES)(
    'passes $repository.$method through with its arguments while writes are free',
    ({ repository, method, args }) => {
      const inner = fakeRepositories();
      const guarded = guardWrites(inner, gate(false));

      const result = methodOf(guarded, repository, method)(...args);

      expect(methodOf(inner, repository, method)).toHaveBeenCalledWith(...args);
      expect(result).toEqual({ from: `${repository}.${method}` });
    },
  );

  it.each(READS)(
    'passes the read $repository.$method through also while a restore blocks writes',
    ({ repository, method, args }) => {
      const inner = fakeRepositories();
      const blocked = gate(true);
      const guarded = guardWrites(inner, blocked);

      const result = methodOf(guarded, repository, method)(...args);

      expect(methodOf(inner, repository, method)).toHaveBeenCalledWith(...args);
      expect(result).toEqual({ from: `${repository}.${method}` });
      expect(blocked.writesBlocked).not.toHaveBeenCalled();
    },
  );

  it('asks the gate on every write, so a restore that starts later blocks the next one', () => {
    const inner = fakeRepositories();
    let blocked = false;
    const guarded = guardWrites(inner, { writesBlocked: () => blocked });

    guarded.property.create(ID, { name: 'Haus' });
    blocked = true;

    expect(() => guarded.property.update(ID, { name: 'Wohnung' })).toThrow(WritesBlockedError);
    expect(inner.property.create).toHaveBeenCalledTimes(1);
    expect(inner.property.update).not.toHaveBeenCalled();
  });
});

describe('guardRepositories: after a rollback-failed', () => {
  const rollbackFailed = () =>
    new DatabaseError({ code: 'rollback-failed' }, { cleanupError: new Error('rollback') });

  /** Guarded fakes whose `room.create` throws `rollback-failed`, and the handler's mock. */
  function failingRoomCreate(writeGate: WriteGate = gate(false)) {
    const inner = fakeRepositories();
    const error = rollbackFailed();
    jest.mocked(inner.room.create).mockImplementation(() => {
      throw error;
    });
    const onRollbackFailed = jest.fn();
    const guarded = guardRepositories(inner, {
      gate: writeGate,
      connectionState,
      onRollbackFailed,
    });
    return { inner, guarded, error, onRollbackFailed };
  }

  const createRoom = (repositories: Repositories) =>
    repositories.room.create(ID, { floorId: OTHER_ID, name: 'Bad' });

  it('passes the error on unchanged and closes the connection once, before the caller sees it', () => {
    const { guarded, error, onRollbackFailed } = failingRoomCreate();

    expect(() => createRoom(guarded)).toThrow(error);
    expect(onRollbackFailed).toHaveBeenCalledTimes(1);

    expect(() => createRoom(guarded)).toThrow(RestartRequiredError);
    expect(onRollbackFailed).toHaveBeenCalledTimes(1);
  });

  it.each(METHODS)(
    'refuses $repository.$method ($access) without reaching the repository',
    ({ repository, method, args }) => {
      const { inner, guarded } = failingRoomCreate();
      expect(() => createRoom(guarded)).toThrow(DatabaseError);
      jest.mocked(inner.room.create).mockClear();

      expect(() => methodOf(guarded, repository, method)(...args)).toThrow(RestartRequiredError);
      expect(methodOf(inner, repository, method)).not.toHaveBeenCalled();
    },
  );

  it('stops the writes of every other repository too, app-wide', () => {
    const { inner, guarded } = failingRoomCreate();

    expect(() => createRoom(guarded)).toThrow(DatabaseError);

    expect(() => guarded.floor.create(ID, { propertyId: OTHER_ID, name: 'EG' })).toThrow(
      RestartRequiredError,
    );
    expect(() => guarded.property.update(ID, { name: 'Wohnung' })).toThrow(RestartRequiredError);
    expect(() => guarded.wall.create(ID, { roomId: OTHER_ID, name: 'Nord' })).toThrow(
      RestartRequiredError,
    );
    expect(inner.floor.create).not.toHaveBeenCalled();
    expect(inner.property.update).not.toHaveBeenCalled();
    expect(inner.wall.create).not.toHaveBeenCalled();
  });

  it('asks for the restart before it asks the data lock', () => {
    const writeGate = gate(false);
    const { guarded } = failingRoomCreate(writeGate);
    expect(() => createRoom(guarded)).toThrow(DatabaseError);
    writeGate.writesBlocked.mockReturnValue(true);
    writeGate.writesBlocked.mockClear();

    expect(() => guarded.property.update(ID, { name: 'Wohnung' })).toThrow(RestartRequiredError);
    expect(writeGate.writesBlocked).not.toHaveBeenCalled();
  });

  it('also stops when a read is the call that throws rollback-failed', () => {
    const inner = fakeRepositories();
    jest.mocked(inner.floor.listByProperty).mockImplementation(() => {
      throw rollbackFailed();
    });
    const onRollbackFailed = jest.fn();
    const guarded = guardRepositories(inner, {
      gate: gate(false),
      connectionState,
      onRollbackFailed,
    });

    expect(() => guarded.floor.listByProperty(ID)).toThrow(DatabaseError);

    expect(onRollbackFailed).toHaveBeenCalledTimes(1);
    expect(() => guarded.property.list()).toThrow(RestartRequiredError);
    expect(inner.property.list).not.toHaveBeenCalled();
  });

  it('still throws rollback-failed and stops every call when the handler throws', () => {
    const inner = fakeRepositories();
    const error = rollbackFailed();
    jest.mocked(inner.room.create).mockImplementation(() => {
      throw error;
    });
    const onRollbackFailed = jest.fn(() => {
      throw new Error('close handler broke');
    });
    const guarded = guardRepositories(inner, {
      gate: gate(false),
      connectionState,
      onRollbackFailed,
    });

    expect(() => createRoom(guarded)).toThrow(error);
    expect(onRollbackFailed).toHaveBeenCalledTimes(1);

    expect(() => guarded.property.list()).toThrow(RestartRequiredError);
    expect(inner.property.list).not.toHaveBeenCalled();
    expect(onRollbackFailed).toHaveBeenCalledTimes(1);
  });

  it('refuses a call that the handler makes while it closes the connection', () => {
    const inner = fakeRepositories();
    jest.mocked(inner.room.create).mockImplementation(() => {
      throw rollbackFailed();
    });
    let refusedInside: unknown = null;
    const guarded: Repositories = guardRepositories(inner, {
      gate: gate(false),
      connectionState,
      onRollbackFailed: () => {
        try {
          guarded.property.list();
        } catch (error: unknown) {
          refusedInside = error;
        }
      },
    });

    expect(() => createRoom(guarded)).toThrow(DatabaseError);
    expect(refusedInside).toBeInstanceOf(RestartRequiredError);
    expect(inner.property.list).not.toHaveBeenCalled();
  });

  it.each([
    [
      'write-failed',
      new DatabaseError({
        code: 'write-failed',
        step: 'statement',
        reason: 'error',
        entity: 'room',
      }),
    ],
    [
      'commit write-failed',
      new DatabaseError({ code: 'write-failed', step: 'commit', reason: 'error', entity: null }),
    ],
    ['read-failed', new DatabaseError({ code: 'read-failed', entity: 'room' })],
    ['an untyped error', new Error('driver')],
    ['WritesBlockedError', new WritesBlockedError()],
  ])('keeps the connection open after %s', (_name, thrown) => {
    const inner = fakeRepositories();
    jest.mocked(inner.room.create).mockImplementationOnce(() => {
      throw thrown;
    });
    const onRollbackFailed = jest.fn();
    const guarded = guardRepositories(inner, {
      gate: gate(false),
      connectionState,
      onRollbackFailed,
    });

    expect(() => createRoom(guarded)).toThrow(thrown);

    expect(onRollbackFailed).not.toHaveBeenCalled();
    expect(createRoom(guarded)).toEqual({ from: 'room.create' });
    expect(guarded.floor.listByProperty(ID)).toEqual({ from: 'floor.listByProperty' });
  });

  it('lets repositories over a new connection, after a restart, read and write again', () => {
    const { guarded } = failingRoomCreate();
    expect(() => createRoom(guarded)).toThrow(DatabaseError);

    const afterRestart = guardRepositories(fakeRepositories(), {
      gate: gate(false),
      connectionState,
      onRollbackFailed: jest.fn(),
    });

    expect(createRoom(afterRestart)).toEqual({ from: 'room.create' });
    expect(afterRestart.property.list()).toEqual({ from: 'property.list' });
    expect(() => guarded.property.list()).toThrow(RestartRequiredError);
  });
});

describe('guardRepositories: once the app holds another database (#304)', () => {
  /** Guarded fakes and the slot's answer, which the test changes while they are in use. */
  function replaceable(writeGate: WriteGate = gate(false)) {
    const inner = fakeRepositories();
    const slot: { state: ConnectionState } = { state: 'current' };
    const guarded = guardRepositories(inner, {
      gate: writeGate,
      connectionState: () => slot.state,
      onRollbackFailed: jest.fn(),
    });
    return { inner, slot, guarded };
  }

  it.each(METHODS)(
    'refuses $repository.$method ($access) without reaching the repository',
    ({ repository, method, args }) => {
      const { inner, slot, guarded } = replaceable();
      expect(methodOf(guarded, repository, method)(...args)).toEqual({
        from: `${repository}.${method}`,
      });
      jest.mocked(methodOf(inner, repository, method)).mockClear();
      slot.state = 'replaced';

      expect(() => methodOf(guarded, repository, method)(...args)).toThrow(DataReplacedError);

      expect(methodOf(inner, repository, method)).not.toHaveBeenCalled();
    },
  );

  it('asks for the restart if the slot does, also after a ROLLBACK that failed elsewhere', () => {
    const { inner, slot, guarded } = replaceable();
    slot.state = 'restart-required';

    expect(() => guarded.property.list()).toThrow(RestartRequiredError);
    expect(inner.property.list).not.toHaveBeenCalled();
  });

  it('says that the data were replaced, not to wait, while writes are blocked as well', () => {
    const { slot, guarded } = replaceable(gate(true));
    slot.state = 'replaced';

    expect(() => guarded.property.update(ID, { name: 'Wohnung' })).toThrow(DataReplacedError);
  });

  it('carries a code and no user-facing text', () => {
    const error = new DataReplacedError();

    expect(error.name).toBe('DataReplacedError');
    expect(error.code).toBe('dataReplaced');
  });
});

describe('RestartRequiredError', () => {
  it('carries a code and no user-facing text', () => {
    const error = new RestartRequiredError();

    expect(error.name).toBe('RestartRequiredError');
    expect(error.code).toBe('restartRequired');
  });
});

describe('WritesBlockedError', () => {
  it('carries a code and no user-facing text', () => {
    const error = new WritesBlockedError();

    expect(error.name).toBe('WritesBlockedError');
    expect(error.code).toBe('writesBlocked');
  });
});

describe('createGuardedRepositories', () => {
  /**
   * A stand-in database that records every access. The home-core repositories run on real SQLite
   * in home-core's own tests; here it only shows whether a call reached the database at all.
   */
  function recordingDatabase() {
    const accessed: PropertyKey[] = [];
    const database = new Proxy(
      {},
      {
        get(_target, property) {
          accessed.push(property);
          throw new Error('the fake database cannot run a query');
        },
      },
    ) as MigratedDatabase;
    return { database, accessed };
  }

  const guards = (writeGate: WriteGate) => ({
    gate: writeGate,
    connectionState,
    onRollbackFailed: () => undefined,
  });

  const context = (database: MigratedDatabase) => ({
    db: database,
    clock: { now: () => new Date(1_795_107_600_000) },
    deviceId: OTHER_ID as DeviceId,
  });

  it('builds every repository over the context without touching the database', () => {
    const { database, accessed } = recordingDatabase();

    const repositories = createGuardedRepositories(context(database), guards(createDataLock()));

    expect(Object.keys(repositories).sort()).toEqual([
      'annotation',
      'calibration',
      'contact',
      'device',
      'document',
      'floor',
      'hint',
      'measurement',
      'photo',
      'photoAlignment',
      'property',
      'room',
      'trash',
      'wall',
    ]);
    expect(accessed).toEqual([]);
  });

  it('guards every method the real Contact, Device and Document repositories have (#471)', () => {
    const { database } = recordingDatabase();
    const inContext = context(database);
    const guarded = createGuardedRepositories(inContext, guards(gate(false)));

    // At run time too, not only by the type check: a method home-core adds fails here until it is
    // sorted into read or write.
    for (const [wrapped, real] of [
      [guarded.contact, createContactRepository(inContext)],
      [guarded.device, createDeviceRepository(inContext)],
      [guarded.document, createDocumentRepository(inContext)],
    ] as const) {
      expect(Object.keys(wrapped).sort()).toEqual(Object.keys(real).sort());
    }
  });

  it('writes nothing while a restore holds the data lock (ADR-0012 R0)', async () => {
    const lock = createDataLock();
    const { database, accessed } = recordingDatabase();
    const repositories = createGuardedRepositories(context(database), guards(lock));
    let release: () => void = () => undefined;
    const restore = lock.runExclusive(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
      { blocksWrites: true },
    );
    await Promise.resolve();

    expect(() => repositories.property.create(ID, { name: 'Haus' })).toThrow(WritesBlockedError);
    expect(() => repositories.room.reorder(OTHER_ID, [ID])).toThrow(WritesBlockedError);
    expect(() => repositories.photo.setCoverPhoto(OTHER_ID, null)).toThrow(WritesBlockedError);
    expect(() => repositories.hint.markSeen('hint_seen.first_drawing')).toThrow(WritesBlockedError);
    expect(() => repositories.contact.update(ID, { note: null })).toThrow(WritesBlockedError);
    expect(() => repositories.device.setRoom(ID, null)).toThrow(WritesBlockedError);
    expect(() => repositories.document.setContact(ID, null)).toThrow(WritesBlockedError);
    // No transaction was opened, no statement prepared: the database was never reached.
    expect(accessed).toEqual([]);

    release();
    await restore;
  });

  it('lets a write reach the database once the restore has ended', async () => {
    const lock = createDataLock();
    const { database, accessed } = recordingDatabase();
    const repositories = createGuardedRepositories(context(database), guards(lock));
    await lock.runExclusive(async () => undefined, { blocksWrites: true });

    // The fake database throws; it matters only that the write got past the guard to it.
    expect(() => repositories.property.create(ID, { name: 'Haus' })).toThrow();
    expect(() => repositories.property.create(ID, { name: 'Haus' })).not.toThrow(
      WritesBlockedError,
    );
    expect(accessed.length).toBeGreaterThan(0);
  });
});
