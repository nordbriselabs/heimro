/**
 * What a check of a database copy reports when the copy breaks its rule: the shared result of
 * ADR-0012 R4 (b)–(e) and R6, which B3 of a backup and R4–R6 of a restore both run (#56, #57).
 *
 * A check function returns a `CheckFailure`, or null when the copy passes. A driver error is no
 * `CheckFailure`: it propagates as it is, so the caller knows which check threw and maps it
 * (ADR-0013, section 2). Internal: not exported from `src/index.ts`; B3 and the restore turn a
 * failure into their own public error.
 */

/** Which check of a database copy failed. */
export type DatabaseCheck =
  | 'header'
  | 'schema'
  | 'integrity'
  | 'history'
  | 'storage-type'
  | 'foreign-key'
  | 'enum'
  | 'json'
  | 'path';

/**
 * A rule a database copy breaks. Never a value from the copy (ADR-0012 R6 and §11): only the
 * check, names that pass `reportableName`, and a count.
 */
export interface CheckFailure {
  readonly check: DatabaseCheck;
  /** The table the check failed in; null when there is none or its name is not reportable. */
  readonly table: string | null;
  /** The column the check failed in; null when there is none or its name is not reportable. */
  readonly column: string | null;
  /** How many rows or objects break the rule; null when the check does not count. */
  readonly count: number | null;
}

/** Where a check failed and how often, as far as it knows; each part defaults to null. */
export interface CheckFailureDetail {
  readonly table?: string | null;
  readonly column?: string | null;
  readonly count?: number | null;
}

/**
 * The names a failure may carry: lower-case snake_case of at most 63 characters, as every table
 * and column of home-core's schema is named (`src/schema/schema.test.ts`). Any other name can only
 * come from a crafted or damaged file, and could hold a control character, a bidi character or
 * text meant for the user.
 */
const REPORTABLE_NAME = /^[a-z][a-z0-9_]{0,62}$/;

/** `name` if a failure may carry it (`REPORTABLE_NAME`), otherwise null. */
export function reportableName(name: string | null): string | null {
  return name !== null && REPORTABLE_NAME.test(name) ? name : null;
}

/**
 * The factory function of `CheckFailure`: the one place that builds one, so every failure is
 * frozen and carries only reportable names.
 */
export function checkFailure(check: DatabaseCheck, detail: CheckFailureDetail = {}): CheckFailure {
  return Object.freeze({
    check,
    table: reportableName(detail.table ?? null),
    column: reportableName(detail.column ?? null),
    count: detail.count ?? null,
  });
}

/**
 * Runs one check of a sequence and returns what it returns. A caller passes its own to wrap each
 * check, so it knows which check a driver error came from and maps it there (ADR-0013 §2): B3 of a
 * backup does, while a restore may run them plainly. It must return `run()`'s result unchanged.
 */
export type CheckRunner = <T>(check: DatabaseCheck, run: () => T) => T;

/** The `CheckRunner` that only runs each check. */
export const runPlainly: CheckRunner = (_check, run) => run();
