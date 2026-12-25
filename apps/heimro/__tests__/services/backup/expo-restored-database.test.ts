import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import {
  EntryMissingError,
  EntryTypeRefusedError,
  PathRedirectedError,
} from '../../../services/backup/entry-errors';
import { UnexpectedEntryKindError } from '../../../services/backup/expo-leftover-files';
import {
  asOpenedDatabase,
  createExpoRestoredDatabase,
  RestoredConnectionNotClosedError,
  RestoredDatabaseEmptyError,
  type ExpoRestoredDatabaseOptions,
  type RestoredConnection,
} from '../../../services/backup/expo-restored-database';
import { CONNECTION_CALL_TIMEOUT_MS } from '../../../services/backup/stuck-call';
import { InvalidFileUriError } from '../../../services/database/paths';
import { UnsupportedDocumentPathError } from '../../../services/database/start-database';
import { createFakeFileStat, type FakeFileStat } from '../../../test-support/fake-file-stat';

/** What the fakes of expo-file-system, expo-sqlite and Drizzle record and return. */
interface FakePlatform {
  readonly calls: string[];
  documentUri: string;
  /** If set, opening rejects with it. */
  openError: Error | null;
  /** If set, runs while opening, before the connection is returned: a change racing the open. */
  duringOpen: (() => void) | null;
  /** If set, the connection is returned only once it resolves. */
  openGate: Promise<void> | null;
  /** If set, Drizzle throws it instead of wrapping the connection. */
  drizzleError: Error | null;
  /** The rows `PRAGMA quick_check` returns, or the error it rejects with. */
  quickCheck: readonly Record<string, unknown>[] | Error;
  /** If set, `closeSync` throws it. */
  closeError: Error | null;
  /** If true, `isInTransactionSync` still answers after `closeSync`, as with a second handle. */
  staysOpen: boolean;
}

// No native module in Jest: the platform modules are replaced by fakes that record what the
// adapter asks for.
jest.mock('expo-file-system', () => {
  const fake: FakePlatform = {
    calls: [],
    documentUri: '',
    openError: null,
    duringOpen: null,
    openGate: null,
    drizzleError: null,
    quickCheck: [],
    closeError: null,
    staysOpen: false,
  };
  const Paths = {
    get document() {
      return { uri: fake.documentUri };
    },
  };
  return { __fake: fake, Paths };
});

jest.mock('expo-sqlite', () => {
  const { __fake: fake } = jest.requireMock<{ __fake: FakePlatform }>('expo-file-system');
  const client = (name: string) => {
    let closed = false;
    return {
      name,
      getAllAsync: (source: string) => {
        fake.calls.push(`getAllAsync ${source}`);
        return fake.quickCheck instanceof Error
          ? Promise.reject(fake.quickCheck)
          : Promise.resolve(fake.quickCheck);
      },
      closeSync: () => {
        fake.calls.push('closeSync');
        if (fake.closeError !== null) throw fake.closeError;
        closed = !fake.staysOpen;
      },
      isInTransactionSync: () => {
        fake.calls.push('isInTransactionSync');
        if (closed) throw new Error('Access to closed resource');
        return false;
      },
    };
  };
  return {
    openDatabaseAsync: (name: string, options: unknown, directory?: string) => {
      fake.calls.push(`openDatabaseAsync ${name} ${JSON.stringify(options)} ${directory}`);
      fake.duringOpen?.();
      if (fake.openGate !== null) return fake.openGate.then(() => client(name));
      return fake.openError === null
        ? Promise.resolve(client(name))
        : Promise.reject(fake.openError);
    },
  };
});

jest.mock('drizzle-orm/expo-sqlite', () => {
  const { __fake: fake } = jest.requireMock<{ __fake: FakePlatform }>('expo-file-system');
  return {
    drizzle: (client: { name: string }) => {
      if (fake.drizzleError !== null) throw fake.drizzleError;
      return { drizzleOn: client.name };
    },
  };
});

const fake = jest.requireMock<{ __fake: FakePlatform }>('expo-file-system').__fake;

const DOCUMENTS = '/doc';
const DATA = `${DOCUMENTS}/data`;
const DATABASE = `${DATA}/home.db`;
const OPEN_CALL = `openDatabaseAsync home.db {"useNewConnection":true} ${DATA}`;

let stat: FakeFileStat;
let setUpCalls: unknown[];
let setUpError: Error | null;

function createDatabase(options: Partial<ExpoRestoredDatabaseOptions> = {}) {
  return createExpoRestoredDatabase({
    onStuck: () => undefined,
    ...options,
    fileStat: stat,
    setUp: (database) => {
      fake.calls.push('setUp');
      setUpCalls.push(database);
      if (setUpError !== null) throw setUpError;
    },
  });
}

beforeEach(() => {
  fake.calls.length = 0;
  fake.documentUri = `file://${DOCUMENTS}/`;
  fake.openError = null;
  fake.duringOpen = null;
  fake.openGate = null;
  fake.drizzleError = null;
  fake.quickCheck = [{ quick_check: 'ok' }];
  fake.closeError = null;
  fake.staysOpen = false;
  setUpCalls = [];
  setUpError = null;
  stat = createFakeFileStat();
  stat.addDirectory(DOCUMENTS);
  stat.addFile(DATABASE, 4096);
});

describe('createExpoRestoredDatabase', () => {
  it('refuses a document directory that is no file URI', () => {
    fake.documentUri = 'content://doc';

    expect(() => createDatabase()).toThrow(InvalidFileUriError);
  });

  describe('open', () => {
    it('confirms home.db, opens a new connection on it and sets it up through Drizzle', async () => {
      const connection = await createDatabase().open();

      const check = [`lstat ${DATABASE}`, `realpath ${DOCUMENTS}`, `realpath ${DATABASE}`];
      // Once before the open, once after it.
      expect(stat.calls).toEqual([...check, ...check]);
      expect(fake.calls).toEqual([OPEN_CALL, 'setUp']);
      expect(connection.database).toEqual({ drizzleOn: 'home.db' });
      expect(setUpCalls).toEqual([connection.database]);
    });

    it.each([
      ['nothing', () => undefined, EntryMissingError],
      ['a folder', () => stat.addDirectory(DATABASE), UnexpectedEntryKindError],
      ['a link', () => stat.addSymlink(DATABASE, `${DOCUMENTS}/other.db`), EntryTypeRefusedError],
      ['another entry type', () => stat.addOther(DATABASE), EntryTypeRefusedError],
      ['empty', () => stat.addFile(DATABASE, 0), RestoredDatabaseEmptyError],
    ])(
      'opens nothing, so creates no empty database, when home.db is %s',
      async (_l, add, error) => {
        stat.remove(DATA);
        stat.addDirectory(DATA);
        add();

        await expect(createDatabase().open()).rejects.toThrow(error);
        expect(fake.calls).toEqual([]);
      },
    );

    it('opens nothing when data/ is a link', async () => {
      stat.remove(DATA);
      stat.addFile(`${DOCUMENTS}/elsewhere/home.db`, 4096);
      stat.addSymlink(DATA, `${DOCUMENTS}/elsewhere`);

      await expect(createDatabase().open()).rejects.toThrow(PathRedirectedError);
      expect(fake.calls).toEqual([]);
    });

    it.each([
      ['#', 'file:///doc%23x/'],
      ['?', 'file:///doc%3Fx/'],
      ['%', 'file:///doc%25x/'],
    ])(
      'opens nothing for a document path with %s, which expo-sqlite could misread',
      async (_c, uri) => {
        fake.documentUri = uri;

        await expect(createDatabase().open()).rejects.toThrow(UnsupportedDocumentPathError);
        expect(stat.calls).toEqual([]);
        expect(fake.calls).toEqual([]);
      },
    );

    it.each([
      ['removed', () => stat.remove(DATABASE), EntryMissingError],
      ['emptied', () => stat.addFile(DATABASE, 0), RestoredDatabaseEmptyError],
      [
        'swapped for a link',
        () => {
          stat.addFile(`${DOCUMENTS}/other.db`, 4096);
          stat.remove(DATABASE);
          stat.addSymlink(DATABASE, `${DOCUMENTS}/other.db`);
        },
        EntryTypeRefusedError,
      ],
      [
        'reached through a linked data/',
        () => {
          stat.addFile(`${DOCUMENTS}/elsewhere/home.db`, 4096);
          stat.remove(DATA);
          stat.addSymlink(DATA, `${DOCUMENTS}/elsewhere`);
        },
        PathRedirectedError,
      ],
      [
        'swapped for a folder',
        () => {
          stat.remove(DATABASE);
          stat.addDirectory(DATABASE);
        },
        UnexpectedEntryKindError,
      ],
    ])(
      'sets nothing up and closes the connection confirmed when home.db is %s during the open',
      async (_l, change, error) => {
        fake.duringOpen = change;

        await expect(createDatabase().open()).rejects.toThrow(error);
        expect(fake.calls).toEqual([OPEN_CALL, 'closeSync', 'isInTransactionSync']);
        expect(setUpCalls).toEqual([]);
      },
    );

    it('passes on a failed open', async () => {
      fake.openError = new Error('SQLITE_CANTOPEN');

      await expect(createDatabase().open()).rejects.toThrow('SQLITE_CANTOPEN');
      expect(fake.calls).toEqual([OPEN_CALL]);
    });

    it('tells once if opening never ends, and closes a connection that comes later (#366)', async () => {
      jest.useFakeTimers();
      try {
        let openLate = (): void => undefined;
        fake.openGate = new Promise((resolve) => {
          openLate = resolve;
        });
        const onStuck = jest.fn();
        const settled = jest.fn();
        void createDatabase({ onStuck }).open().then(settled, settled);

        await jest.advanceTimersByTimeAsync(CONNECTION_CALL_TIMEOUT_MS - 1);
        expect(onStuck).not.toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(1);
        expect(onStuck).toHaveBeenCalledTimes(1);

        openLate();
        await jest.advanceTimersByTimeAsync(CONNECTION_CALL_TIMEOUT_MS);

        expect(fake.calls).toEqual([OPEN_CALL, 'closeSync', 'isInTransactionSync']);
        expect(settled).not.toHaveBeenCalled();
        expect(onStuck).toHaveBeenCalledTimes(1);
      } finally {
        jest.useRealTimers();
      }
    });

    it.each([
      ['the setup', () => (setUpError = new Error('connection-setup-failed'))],
      ['the Drizzle wrap', () => (fake.drizzleError = new Error('wrap failed'))],
    ])('closes and confirms the connection closed when %s fails, then rethrows', async (_l, f) => {
      f();
      const failure = setUpError ?? fake.drizzleError;

      await expect(createDatabase().open()).rejects.toBe(failure);
      expect(fake.calls.slice(-2)).toEqual(['closeSync', 'isInTransactionSync']);
    });

    describe('with onOpenFailure', () => {
      const error = new Error('EIO');
      const failLookUp = (): void => {
        stat = {
          ...stat,
          lstat: () => {
            throw error;
          },
        };
      };

      it.each([
        ['look-up', failLookUp, []],
        ['open', () => (fake.openError = error), [OPEN_CALL]],
        ['set-up', () => (setUpError = error), [OPEN_CALL, 'setUp']],
      ] as const)(
        'tells that %s failed, before it closes, and rejects as ever',
        async (step, fail, callsBefore) => {
          fail();
          const told: unknown[] = [];
          const onOpenFailure = (...failure: unknown[]): void => {
            told.push([...failure, [...fake.calls]]);
          };

          await expect(createDatabase({ onOpenFailure }).open()).rejects.toBe(error);
          expect(told).toEqual([[step, error, callsBefore]]);
        },
      );

      it('tells that the look-up right after the open failed', async () => {
        fake.duringOpen = () => stat.remove(DATABASE);
        const onOpenFailure = jest.fn();

        await expect(createDatabase({ onOpenFailure }).open()).rejects.toThrow(EntryMissingError);
        expect(onOpenFailure.mock.calls).toEqual([['look-up', expect.any(EntryMissingError)]]);
      });

      it('tells nothing if the Drizzle wrap failed, which says nothing about the file', async () => {
        fake.drizzleError = error;
        const onOpenFailure = jest.fn();

        await expect(createDatabase({ onOpenFailure }).open()).rejects.toBe(error);
        expect(onOpenFailure).not.toHaveBeenCalled();
      });
    });

    it('says so when it cannot close after a failed setup, and keeps both errors', async () => {
      setUpError = new Error('migration-failed');
      fake.closeError = new Error('close failed');

      const failure = await createDatabase()
        .open()
        .then(
          () => null,
          (error: unknown) => error,
        );

      expect(failure).toBeInstanceOf(RestoredConnectionNotClosedError);
      const cause = (failure as RestoredConnectionNotClosedError).cause;
      expect(cause).toBeInstanceOf(AggregateError);
      expect((cause as AggregateError).errors[0]).toBe(setUpError);
      expect((cause as AggregateError).errors[1]).toBeInstanceOf(RestoredConnectionNotClosedError);
    });
  });

  describe('quickCheck', () => {
    async function check(): Promise<boolean> {
      const database = createDatabase();
      return database.quickCheck(await database.open());
    }

    it('is true for the single row ok, read with getAllAsync', async () => {
      await expect(check()).resolves.toBe(true);
      expect(fake.calls).toContain('getAllAsync PRAGMA quick_check');
    });

    it.each([
      ['no row', []],
      ['a finding', [{ quick_check: 'row 3 missing from index' }]],
      ['ok and a finding', [{ quick_check: 'ok' }, { quick_check: 'page 4 never used' }]],
      ['a row with two values', [{ quick_check: 'ok', extra: 'ok' }]],
      ['ok in another type', [{ quick_check: 1 }]],
    ])('is false for %s', async (_label, rows) => {
      fake.quickCheck = rows;

      await expect(check()).resolves.toBe(false);
    });

    it('passes on a failed check', async () => {
      fake.quickCheck = new Error('SQLITE_CORRUPT');

      await expect(check()).rejects.toThrow('SQLITE_CORRUPT');
    });
  });

  describe('close', () => {
    async function openConnection(): Promise<{
      close: (connection: RestoredConnection) => void;
      connection: RestoredConnection;
    }> {
      const database = createDatabase();
      const connection = await database.open();
      fake.calls.length = 0;
      return { close: (c) => database.close(c), connection };
    }

    it('closes and confirms the connection closed', async () => {
      const { close, connection } = await openConnection();

      close(connection);

      expect(fake.calls).toEqual(['closeSync', 'isInTransactionSync']);
    });

    it('throws when the connection still answers after closing', async () => {
      const { close, connection } = await openConnection();
      fake.staysOpen = true;

      expect(() => close(connection)).toThrow(RestoredConnectionNotClosedError);
    });

    it('throws when closing fails, with the close error as cause', async () => {
      const { close, connection } = await openConnection();
      const closeError = new Error('close failed');
      fake.closeError = closeError;

      expect(() => close(connection)).toThrow(
        expect.objectContaining({ name: 'RestoredConnectionNotClosedError', cause: closeError }),
      );
    });
  });

  describe('asOpenedDatabase', () => {
    it('hands on the same database and closes the connection confirmed', async () => {
      const connection = await createDatabase().open();
      fake.calls.length = 0;

      const opened = asOpenedDatabase(connection);
      expect(opened.database).toBe(connection.database);
      expect(fake.calls).toEqual([]);

      opened.close();
      expect(fake.calls).toEqual(['closeSync', 'isInTransactionSync']);
    });

    it('throws when the connection still answers after closing', async () => {
      fake.staysOpen = true;
      const opened = asOpenedDatabase(await createDatabase().open());

      expect(() => opened.close()).toThrow(RestoredConnectionNotClosedError);
    });
  });

  it('holds no path in its error', () => {
    const error = new RestoredConnectionNotClosedError();
    expect(error.code).toBe('restoredConnectionNotClosed');
    expect(error.message).not.toContain('/');
  });
});
