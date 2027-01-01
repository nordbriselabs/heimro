/** Results of `readCopiesBeforeRestore` for tests of the backup screen. Synthetic data only. */
import type {
  CopiesBeforeRestore,
  CopyBeforeRestore,
} from '../services/backup/copies-before-restore';

/** A readable `snapshots/` with a copy taken at each of `times`, in the order given. */
export function copiesBeforeRestoreOf(
  times: readonly number[],
  rest: Partial<CopyBeforeRestore> = {},
): CopiesBeforeRestore {
  return {
    status: 'read',
    copies: times.map((takenAt, index) => ({
      name: `pre-migration-${index + 1}-${index + 2}-${takenAt}.db`,
      takenAt,
      sizeInBytes: 4_100_000,
      modifiedAt: takenAt,
      ...rest,
    })),
  };
}
