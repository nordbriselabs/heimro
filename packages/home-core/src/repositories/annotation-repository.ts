import { asc, eq } from 'drizzle-orm';
import { DatabaseError } from '../database/errors';
import {
  ANNOTATION_KINDS,
  checkAnnotationInput,
  isAnnotationKind,
  UTILITY_TYPES,
  type Annotation,
  type AnnotationInput,
  type AnnotationKind,
} from '../entities/annotation';
import {
  encodeAnnotationPoints,
  parseAnnotationPoints,
  type DrawingValueFormatError,
} from '../entities/drawing-format';
import type { Result, ValidationError } from '../entities/validation';
import { annotation } from '../schema/drawing';
import {
  EntityWriteRejectedError,
  insertEntity,
  readActiveRow,
  refuseNonStringId,
} from '../store/entity-writes';
import { readEnumValue } from '../store/enum-value';
import type { SyncedRow } from '../store/synced-tables';
import { writeTransaction } from '../store/transaction';
import type { EntityId } from '../sync';
import { requireActiveAssignment } from './chain';
import type { RepositoryContext } from './context';
import { entityColumns, readRows, whereActive } from './reads';

/**
 * The order of the markings of a photo: oldest first, equal ones by ID. So a marking drawn later
 * lies above an earlier one, and the order never depends on the database's choice.
 */
const LIST_ORDER = [asc(annotation.createdAt), asc(annotation.id)];

/**
 * A marking whose stored points break their format (ADR-0041 §6): it does not parse, fails the
 * column schema (an unknown `v` included) or has a number of points that does not fit its `kind`.
 * Carries no coordinates and no part of the stored text. The app shows it as a faulty marking,
 * draws no geometry and lets the user delete it.
 */
export interface InvalidAnnotationEntry {
  readonly status: 'invalid';
  /** The row's ID. */
  readonly id: EntityId;
  /** The stored `kind`, checked against `ANNOTATION_KINDS`. */
  readonly kind: AnnotationKind;
  /** Which rule of the format the stored points break, for developers: a code, never the value. */
  readonly reason: DrawingValueFormatError;
}

/** One marking of a list: a valid Annotation, or a typed broken entry (ADR-0041 §6). */
export type AnnotationListEntry =
  { readonly status: 'valid'; readonly annotation: Annotation } | InvalidAnnotationEntry;

/**
 * Stores and reads the markings of a Photo (spec F4): lines, polylines and points with their
 * utility. Every read sees active rows only. A create checks first, in its transaction, that the
 * Photo and its chain are active. Changing, deleting, measurements and the calibration are not
 * part of it yet.
 *
 * Every Annotation returned has its stored `kind` and `utility_type` checked (ADR-0011, point 10)
 * and its `points` parsed with the column schema and the count rule of its kind (ADR-0041).
 * Every read refuses an ID that is no string before any SQL (`invalidId`, a programmer error).
 */
export interface AnnotationRepository {
  /**
   * Checks `input` (`checkAnnotationInput`), encodes its points with the column schema of
   * ADR-0041 (every coordinate rounded to 6 decimal places) and stores the Annotation under `id`,
   * with its `change_log` entry, in one transaction. Left-out `label` and `note` are stored as
   * `null`; `sourceAnnotationId` is `null` and `isTransferred` false.
   *
   * `id` is a lowercase UUID v7 (ADR-0007) from the caller's `IdGenerator`, created before the
   * first try; a retry after a failed write passes the same one. Any other `id` is refused by
   * `insertEntity` inside the transaction, after the Photo check (`invalidId`); the transaction
   * rolls back and nothing is written.
   *
   * @returns The stored Annotation, or every invalid field; then nothing is read or written.
   * @throws {EntityWriteRejectedError} before any SQL, a programmer error: `invalidJsonValue`
   *   (`points`) for points that are no array or hold a coordinate that is no finite number in
   *   0–1; `unknownEnumValue` (`kind`) for a `kind` outside `ANNOTATION_KINDS`. `insertEntity`
   *   refuses a `utilityType` outside `UTILITY_TYPES` (`unknownEnumValue`) inside the
   *   transaction. Nothing is written.
   * @throws {DatabaseError} `entity-not-found` or `entity-deleted` naming the first row that is
   *   missing or in the trash: the `photo`, then its `wall`, `room`, `floor` and `property`.
   *   `assignment-mismatch` (`photo`, `room_id` or `property_id`) if the Photo's stored chain is
   *   inconsistent. Nothing is written after either. `entity-exists` if `id` is stored already:
   *   after a retry, the first try landed. `write-failed` or `rollback-failed` from the write
   *   transaction.
   */
  create(
    id: EntityId,
    input: AnnotationInput,
  ): Result<Annotation, ValidationError<keyof AnnotationInput>>;

  /**
   * Every active marking of the Photo `photoId`, ordered by `createdAt`, then `id`, each
   * ascending. A marking whose stored points break their format comes back as a typed broken
   * entry in its place, so one broken row never hides the others (ADR-0041 §6). Empty if there is
   * none or the Photo is missing or in the trash; the Photo itself is not checked.
   *
   * @throws {DatabaseError} `read-failed` if the driver throws; `unknown-enum-value` for a stored
   *   `kind` or `utility_type` this version does not know (the whole read fails).
   * @throws {EntityWriteRejectedError} `invalidId` before any SQL for a `photoId` that is no
   *   string.
   */
  listByPhoto(photoId: EntityId): readonly AnnotationListEntry[];
}

/** Facade: the Annotation repository over the write path of #47, the chain checks and the reads. */
export function createAnnotationRepository(context: RepositoryContext): AnnotationRepository {
  return {
    create(id, input) {
      const checked = checkAnnotationInput(input);
      if (!checked.ok) return checked;
      const { points, ...fields } = checked.value;
      const encoded = encodePoints(fields.kind, points);
      const stored = writeTransaction(context, (writer) => {
        const photo = readActiveRow(writer, 'photo', fields.photoId);
        requireActiveAssignment(writer, 'photo', photo);
        const row = insertEntity(writer, 'annotation', {
          id,
          ...fields,
          points: encoded,
          sourceAnnotationId: null,
          isTransferred: false,
        });
        return requireValid(toEntry(row));
      });
      return { ok: true, value: stored };
    },

    listByPhoto(photoId) {
      refuseNonStringId('annotation', annotation.photoId.name, photoId);
      const rows = readRows('annotation', () =>
        context.db
          .select(entityColumns(annotation))
          .from(annotation)
          .where(whereActive(annotation, eq(annotation.photoId, photoId)))
          .orderBy(...LIST_ORDER)
          .all(),
      );
      return rows.map(toEntry);
    },
  };
}

/**
 * The stored text of `points` for an Annotation of `kind` (ADR-0041 §4).
 *
 * @throws {EntityWriteRejectedError} `unknownEnumValue` (`kind`) for a kind outside the list,
 *   `invalidJsonValue` (`points`) for points the column schema refuses. No value in either.
 */
function encodePoints(kind: AnnotationKind, points: AnnotationInput['points']): string {
  if (!isAnnotationKind(kind)) {
    throw new EntityWriteRejectedError('unknownEnumValue', 'annotation', annotation.kind.name);
  }
  const encoded = encodeAnnotationPoints(kind, points);
  if (!encoded.ok) {
    throw new EntityWriteRejectedError('invalidJsonValue', 'annotation', annotation.points.name);
  }
  return encoded.value;
}

/**
 * The stored row as a list entry: its `kind` and `utility_type` checked against their lists
 * (ADR-0011, point 10), then its `points` parsed. Broken points make a typed broken entry, never
 * an error. Called outside `readRows`, which would turn `unknown-enum-value` into `read-failed`.
 *
 * @throws {DatabaseError} `unknown-enum-value` naming the table, the row's ID and the column.
 */
function toEntry(row: SyncedRow<'annotation'>): AnnotationListEntry {
  const kind = readEnumValue({
    table: 'annotation',
    id: row.id,
    column: annotation.kind.name,
    value: row.kind,
    values: ANNOTATION_KINDS,
  });
  const utilityType = readEnumValue({
    table: 'annotation',
    id: row.id,
    column: annotation.utilityType.name,
    value: row.utilityType,
    values: UTILITY_TYPES,
  });
  const points = parseAnnotationPoints(kind, row.points);
  if (!points.ok) return { status: 'invalid', id: row.id, kind, reason: points.error };
  return {
    status: 'valid',
    annotation: { ...row, kind, utilityType, points: points.value },
  };
}

/**
 * The Annotation of a valid entry.
 *
 * @throws {DatabaseError} `invalid-stored-value` (`annotation`, the row's ID, `points`) with the
 *   entry's reason for a broken one (ADR-0041 §6, single-row reads).
 */
function requireValid(entry: AnnotationListEntry): Annotation {
  if (entry.status === 'valid') return entry.annotation;
  throw new DatabaseError({
    code: 'invalid-stored-value',
    table: 'annotation',
    id: entry.id,
    column: annotation.points.name,
    reason: entry.reason,
  });
}
