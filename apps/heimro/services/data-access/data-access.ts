/**
 * What the screens get from the database start (ADR-0011, points 4–7): the guarded repositories
 * and the ID generator when the database is ready, nothing else when it is not. A failed start
 * (safe mode) hands out no repository at all, so no screen can read or write a database that is
 * not fully migrated, or not open.
 */
import type { IdGenerator, MigratedDatabase, SyncDeps } from '@nordbrise/home-core';

import type { DatabaseStatus, StartFailureReason } from '../database/start-database';
import {
  createGuardedRepositories,
  type ConnectionState,
  type Repositories,
  type WriteGate,
} from './guarded-repositories';

/** The data access of the screens, discriminated by `kind`. */
export type DataAccess =
  | {
      readonly kind: 'ready';
      readonly repositories: Repositories;
      /**
       * Creates the ID of a new entity (UUID v7, ADR-0007). A screen creates it before the first
       * try of a `create` and passes the same one on a retry (`packages/home-core/CLAUDE.md`).
       */
      readonly newId: IdGenerator;
    }
  | {
      /** The database did not start: safe mode (separate issue) explains why and what now. */
      readonly kind: 'unavailable';
      readonly reason: StartFailureReason;
    };

/** A data access whose database started: repositories and the ID generator. */
export type ReadyDataAccess = Extract<DataAccess, { readonly kind: 'ready' }>;

/** What `dataAccessFor` needs besides the start's status. */
export interface DataAccessDeps {
  /** The clock of every write transaction and the ID generator for new entities. */
  readonly syncDeps: SyncDeps;
  /** The data lock: a restore or support data writing that holds it blocks every write (ADR-0012). */
  readonly gate: WriteGate;
  /** Whether the app still holds `database`; repositories over any other one refuse every call. */
  readonly connectionState: (database: MigratedDatabase) => ConnectionState;
  /**
   * Closes `database` after one of its repository calls threw `rollback-failed`, so nothing reads
   * or writes on it again until a restart (#403). Must not throw.
   */
  readonly onRollbackFailed: (database: MigratedDatabase) => void;
}

/** The data access for the start's `status`: repositories only for a `ready` database. */
export function dataAccessFor(status: DatabaseStatus, deps: DataAccessDeps): DataAccess {
  if (status.kind === 'failed') return { kind: 'unavailable', reason: status.reason };
  const repositories = createGuardedRepositories(
    { db: status.database, clock: deps.syncDeps.clock, deviceId: status.deviceId },
    {
      gate: deps.gate,
      connectionState: () => deps.connectionState(status.database),
      onRollbackFailed: () => deps.onRollbackFailed(status.database),
    },
  );
  return { kind: 'ready', repositories, newId: deps.syncDeps.newId };
}
