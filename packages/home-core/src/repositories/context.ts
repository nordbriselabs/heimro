import type { MigratedDatabase } from '../database/types';
import type { DeviceId } from '../store/device-id';
import type { Clock } from '../sync';

/**
 * What every repository needs. The app builds it once per connection, after the start path ran
 * `ensureDeviceId`. A repository hands it on to the write transaction, which stays internal; a
 * type test keeps it assignable to the transaction's context.
 */
export interface RepositoryContext {
  /** The migrated database: no repository runs on another schema (ADR-0011, point 7). */
  readonly db: MigratedDatabase;
  /** Read once per write transaction, for every timestamp it writes (ADR-0007). */
  readonly clock: Clock;
  /** This device's ID from `ensureDeviceId`, for the `change_log` entries. */
  readonly deviceId: DeviceId;
}
