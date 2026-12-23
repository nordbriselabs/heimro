/** The public part of the database layer, re-exported by `src/index.ts`. */
export { setUpConnection } from './connection';
export {
  DatabaseError,
  type DatabaseErrorCode,
  type DatabaseErrorDetail,
  type RestoreNumberStep,
  type SnapshotCheck,
} from './errors';
export type { MigratedDatabase, SyncDatabase } from './types';
export { checkpointWal, type WalCheckpointOutcome } from './wal-checkpoint';
