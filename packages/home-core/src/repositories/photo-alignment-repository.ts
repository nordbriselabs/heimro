import { eq } from 'drizzle-orm';
import { DatabaseError } from '../database/errors';
import {
  checkAlignmentErrorPx,
  encodeAlignmentControlPoints,
  encodeAlignmentTransform,
  parseAlignmentControlPoints,
  parseAlignmentTransform,
  readAlignmentErrorPx,
} from '../entities/alignment-format';
import {
  alignmentErrorPx,
  computeAlignmentTransform,
  type AlignmentTransform,
  type ControlPointPair,
} from '../entities/alignment-geometry';
import type { NormalizedPoint } from '../entities/drawing-format';
import type { PhotoSize } from '../entities/length-estimate';
import type {
  AnnotationTransfer,
  AnnotationTransferError,
  PhotoAlignment,
  PhotoAlignmentError,
  PhotoAlignmentInput,
  PhotoAlignmentPatch,
} from '../entities/photo-alignment';
import { checkParentId, validationFailure, type Result } from '../entities/validation';
import { photoAlignment } from '../schema/drawing';
import {
  EntityWriteRejectedError,
  insertEntity,
  readActiveRow,
  refuseNonStringId,
  softDeleteEntity,
  updateEntity,
} from '../store/entity-writes';
import type { SyncedRow } from '../store/synced-tables';
import { writeTransaction, type Writer } from '../store/transaction';
import type { EntityId, IdGenerator } from '../sync';
import { transferAnnotations, type AlignedSizes } from './annotation-transfer';
import { requireActiveAssignment } from './chain';
import type { RepositoryContext } from './context';
import { entityColumns, readRows, whereActive } from './reads';

/**
 * The shortest distance between the two control points of one photo, as a share of that photo's
 * long edge in pixels (ADR-0043 §3): below it the transform becomes unstable.
 */
const MIN_POINT_DISTANCE_SHARE = 0.01;

/** The two control point pairs, as the format and the geometry take them. */
type ControlPoints = readonly [ControlPointPair, ControlPointPair];

/** What a write returns: the stored alignment, or why nothing was written. */
type AlignmentResult = Result<PhotoAlignment, PhotoAlignmentError>;

/**
 * Stores and reads the alignment of an overlay photo on a base photo of the same wall (spec F7,
 * ADR-0043). It is the only code that writes `photo_alignment` values: it derives `transform`
 * from the control points and computes `error_px` in the write transaction from the values it
 * writes, so no caller ever passes `error_px` (ADR-0043 §4). A source scan
 * (`photo-alignment-writers.test.ts`) keeps every other insert or update of the table out.
 * Moving an alignment to the trash, restoring and the cascade from a photo are the trash's
 * (`TrashRepository`); they never parse the stored values (ADR-0043 §6).
 *
 * Every read sees active rows only and checks the stored values: `transform` and
 * `control_points` with their column schemas, `error_px` as a finite number of at least 0. A
 * broken row fails the read with `invalid-stored-value`; it is never corrected or recomputed.
 */
export interface PhotoAlignmentRepository {
  /**
   * Sets the alignment of the ordered pair `input.basePhotoId`, `input.overlayPhotoId` from two
   * control point pairs, replacing the active one of that pair if there is one, in one
   * transaction with every `change_log` entry:
   *
   * 1. Before any SQL: both IDs given (`validation`), two different photos (`same-photo`), and the
   *    control points encoded with their column schema, each coordinate rounded to 6 decimal
   *    places (ADR-0041 §1).
   * 2. Both photos and the base photo's chain are active, both stored chains consistent, and both
   *    photos on the same wall (`different-walls`).
   * 3. Both photo sizes are finite numbers above 0 (`invalid-photo-size`), then the two points of
   *    each photo at least 1 % of its long edge apart in pixels (`points-too-close`, base first).
   * 4. The transform is derived from the rounded points and rounded as ADR-0043 §2 says
   *    (`transform-out-of-range` outside the bounds), then `error_px` computed from the rounded
   *    values and rounded to 2 decimal places (`invalid-computed-error-px` if not finite or
   *    negative).
   * 5. The active alignment of the pair goes to the trash as its own group, without parsing it,
   *    so a broken one can be replaced (ADR-0043 §6); then the new row is stored under `id`.
   *
   * `id` is a lowercase UUID v7 (ADR-0007) from the caller's `IdGenerator`, created before the
   * first try; a retry after a failed write passes the same one. Any other `id` is refused by
   * `insertEntity` inside the transaction (`invalidId`); it rolls back, the old alignment stays.
   *
   * @returns The stored alignment; or, with nothing written, a `PhotoAlignmentError`.
   * @throws {EntityWriteRejectedError} before any SQL, a programmer error: `invalidJsonValue`
   *   (`control_points`) for pairs that are not exactly two or hold a coordinate that is no finite
   *   number in 0–1.
   * @throws {DatabaseError} `entity-not-found` or `entity-deleted` naming the first row that is
   *   missing or in the trash: the base `photo`, its `wall`, `room`, `floor` and `property`, then
   *   the overlay `photo` and its chain. `assignment-mismatch` if a photo's stored chain is
   *   inconsistent. `entity-exists` if `id` is stored already: after a retry, the first try
   *   landed. `write-failed` or `rollback-failed` from the write transaction. Nothing is written
   *   after any of them.
   */
  set(id: EntityId, input: PhotoAlignmentInput): AlignmentResult;

  /**
   * Changes the transform of the active alignment `id` after fine-tuning by hand and computes
   * `error_px` again from the new transform and the stored control points (ADR-0043 §4), with an
   * `update` entry naming the changed columns, in one transaction. A transform equal to the
   * stored one after rounding writes nothing. The photos and the control points stay as stored.
   *
   * Inside the transaction, in this order: the stored row is read and checked like a single read
   * (a broken one is never overwritten, ADR-0043 §6); both photos are read, active; their sizes
   * and the stored points are checked as in `set` (`invalid-photo-size`, `points-too-close`);
   * the transform is rounded and checked (`transform-out-of-range`); `error_px` is computed
   * (`invalid-computed-error-px`).
   *
   * @returns The stored alignment; or, with nothing written, a `PhotoAlignmentError`.
   * @throws {EntityWriteRejectedError} `invalidId` before any SQL for an `id` that is no string.
   * @throws {DatabaseError} `entity-not-found` or `entity-deleted` if the alignment or one of its
   *   photos is missing or in the trash. `invalid-stored-value` (`photo_alignment`, `id`, the
   *   column, its reason) if a stored value breaks its format. `write-failed` or
   *   `rollback-failed` from the write transaction. Nothing is written after any of them.
   */
  update(id: EntityId, patch: PhotoAlignmentPatch): AlignmentResult;

  /**
   * The active alignment of the ordered pair: the overlay `overlayPhotoId` on the base
   * `basePhotoId`, or `null` if there is none (also if a photo is missing or in the trash; the
   * photos are not checked). The pair the other way round is another alignment.
   *
   * @throws {DatabaseError} `invalid-stored-value` (`photo_alignment`, its ID, the first broken
   *   column of `transform`, `control_points`, `error_px`, with the `reason`) if a stored value
   *   breaks its format (ADR-0043 §6): the app then shows the alignment as faulty and offers to
   *   set it again. `read-failed` if the driver throws.
   * @throws {EntityWriteRejectedError} `invalidId` before any SQL for an ID that is no string,
   *   naming `base_photo_id` or `overlay_photo_id`.
   */
  getByPair(basePhotoId: EntityId, overlayPhotoId: EntityId): PhotoAlignment | null;

  /**
   * Transfers the markings of the overlay photo of the active alignment `id` to its base photo
   * (spec F7, A-F7-2, ADR-0043 §7), all of them or none, in one transaction with every
   * `change_log` entry. Inside it, in this order: the alignment is read and checked like a single
   * read (a broken one transfers nothing, ADR-0043 §6); both photos and the base photo's chain
   * are active and consistent, on the same wall (`different-walls`), with valid sizes
   * (`invalid-photo-size`, ADR-0043 §1); then every active marking of the overlay photo is
   * mapped and stored as a new marking of the base photo, with copies of its active
   * measurements as estimates ("ca."), unless the base photo holds it already, its stored points
   * are broken, or a point would land outside the base photo (each counted in the result). So a
   * second transfer creates no duplicates; a copy the user moved to the trash is transferred
   * again. Undoing is moving the new markings to the trash, one by one.
   *
   * `newId` gives a lowercase UUID v7 (ADR-0007) for each new row; any other is refused by
   * `insertEntity` (`invalidId`) and the transaction rolls back. A retry after a failed transfer
   * may pass the same generator: what landed before counts as already transferred.
   *
   * @returns What was transferred and skipped; or, with nothing written, an
   *   `AnnotationTransferError`.
   * @throws {EntityWriteRejectedError} `invalidId` before any SQL for an `id` that is no string;
   *   `invalidId` (`annotation` or `measurement`) for an ID from `newId` that is no UUID v7.
   * @throws {DatabaseError} `entity-not-found` or `entity-deleted` for the alignment, a photo or
   *   the base photo's chain; `assignment-mismatch` for an inconsistent chain;
   *   `invalid-stored-value` (`photo_alignment`) for a broken alignment; `unknown-enum-value` for
   *   a stored enum value this version does not know; `entity-exists` for an ID from `newId` that
   *   is stored already; `write-failed` or `rollback-failed` from the write transaction. Nothing
   *   is written after any of them.
   */
  transferAnnotations(
    id: EntityId,
    newId: IdGenerator,
  ): Result<AnnotationTransfer, AnnotationTransferError>;
}

/** Facade: the alignment repository over the write path of #47, the chain checks and reads. */
export function createPhotoAlignmentRepository(
  context: RepositoryContext,
): PhotoAlignmentRepository {
  return {
    set(id, input) {
      const basePhotoId = checkParentId('basePhotoId', input.basePhotoId);
      const overlayPhotoId = checkParentId('overlayPhotoId', input.overlayPhotoId);
      if (!basePhotoId.ok || !overlayPhotoId.ok) {
        return validationFailure([basePhotoId, overlayPhotoId]);
      }
      if (basePhotoId.value === overlayPhotoId.value) return failure({ kind: 'same-photo' });
      const controlPoints = encodeControlPoints(input.controlPoints);
      const pairs = parsedControlPoints(controlPoints);

      return writeTransaction<AlignmentResult>(context, (writer) => {
        const photos = requireAlignablePhotos(writer, basePhotoId.value, overlayPhotoId.value);
        if (!photos.ok) return photos;
        const { baseSize, overlaySize } = photos.value;
        const checked = checkPoints(pairs, baseSize, overlaySize);
        if (!checked.ok) return checked;
        const computed = computeAlignmentTransform(pairs, baseSize, overlaySize);
        if (!computed.ok) return failure({ kind: 'transform-out-of-range' });
        const values = alignedValues(computed.value, pairs, baseSize, overlaySize);
        if (!values.ok) return values;

        const active = writer.run('photo_alignment', (db) =>
          db
            .select({ id: photoAlignment.id })
            .from(photoAlignment)
            .where(
              whereActive(
                photoAlignment,
                eq(photoAlignment.basePhotoId, basePhotoId.value),
                eq(photoAlignment.overlayPhotoId, overlayPhotoId.value),
              ),
            )
            .all(),
        );
        for (const { id: activeId } of active) {
          softDeleteEntity(writer, 'photo_alignment', activeId);
        }
        const row = insertEntity(writer, 'photo_alignment', {
          id,
          basePhotoId: basePhotoId.value,
          overlayPhotoId: overlayPhotoId.value,
          transform: values.value.transform,
          controlPoints,
          errorPx: values.value.errorPx,
        });
        return success(toAlignment(row));
      });
    },

    update(id, patch) {
      refuseNonStringId('photo_alignment', photoAlignment.id.name, id);
      return writeTransaction<AlignmentResult>(context, (writer) => {
        const stored = toAlignment(readActiveRow(writer, 'photo_alignment', id));
        const baseSize = photoSize(readActiveRow(writer, 'photo', stored.basePhotoId));
        const overlaySize = photoSize(readActiveRow(writer, 'photo', stored.overlayPhotoId));
        if (!isPhotoSize(baseSize) || !isPhotoSize(overlaySize)) {
          return failure({ kind: 'invalid-photo-size' });
        }
        const checked = checkPoints(stored.controlPoints, baseSize, overlaySize);
        if (!checked.ok) return checked;
        const values = alignedValues(patch.transform, stored.controlPoints, baseSize, overlaySize);
        if (!values.ok) return values;
        const { row } = updateEntity(writer, 'photo_alignment', id, values.value);
        return success(toAlignment(row));
      });
    },

    getByPair(basePhotoId, overlayPhotoId) {
      refuseNonStringId('photo_alignment', photoAlignment.basePhotoId.name, basePhotoId);
      refuseNonStringId('photo_alignment', photoAlignment.overlayPhotoId.name, overlayPhotoId);
      const rows = readRows('photo_alignment', () =>
        context.db
          .select(entityColumns(photoAlignment))
          .from(photoAlignment)
          .where(
            whereActive(
              photoAlignment,
              eq(photoAlignment.basePhotoId, basePhotoId),
              eq(photoAlignment.overlayPhotoId, overlayPhotoId),
            ),
          )
          .all(),
      );
      const [row] = rows;
      return row === undefined ? null : toAlignment(row);
    },

    transferAnnotations(id, newId) {
      refuseNonStringId('photo_alignment', photoAlignment.id.name, id);
      return writeTransaction<Result<AnnotationTransfer, AnnotationTransferError>>(
        context,
        (writer) => {
          const stored = toAlignment(readActiveRow(writer, 'photo_alignment', id));
          const photos = requireAlignablePhotos(writer, stored.basePhotoId, stored.overlayPhotoId);
          if (!photos.ok) return photos;
          return success(transferAnnotations(writer, stored, photos.value, newId));
        },
      );
    },
  };
}

/**
 * Both photos are active with an active, consistent chain, and lie on the same wall; then both
 * stored sizes are positive finite numbers (ADR-0043 §1). The base photo is checked first.
 *
 * @throws {DatabaseError} as `requireActiveAssignment` and `readActiveRow`.
 */
function requireAlignablePhotos(
  writer: Writer,
  basePhotoId: EntityId,
  overlayPhotoId: EntityId,
): Result<AlignedSizes, AnnotationTransferError> {
  const base = readActiveRow(writer, 'photo', basePhotoId);
  requireActiveAssignment(writer, 'photo', base);
  const overlay = readActiveRow(writer, 'photo', overlayPhotoId);
  requireActiveAssignment(writer, 'photo', overlay);
  if (base.wallId === null || base.wallId !== overlay.wallId) {
    return failure({ kind: 'different-walls' });
  }
  const baseSize = photoSize(base);
  const overlaySize = photoSize(overlay);
  if (!isPhotoSize(baseSize) || !isPhotoSize(overlaySize)) {
    return failure({ kind: 'invalid-photo-size' });
  }
  return success({ baseSize, overlaySize });
}

/**
 * The two points of each photo lie at least 1 % of its long edge apart in pixels (ADR-0043 §3).
 * Written as an accept check, so a `NaN` distance is refused too. Base photo first.
 */
function checkPoints(
  pairs: ControlPoints,
  baseSize: PhotoSize,
  overlaySize: PhotoSize,
): Result<void, PhotoAlignmentError> {
  const [first, second] = pairs;
  if (!farEnoughApart(first.base, second.base, baseSize)) {
    return failure({ kind: 'points-too-close', photo: 'base' });
  }
  if (!farEnoughApart(first.overlay, second.overlay, overlaySize)) {
    return failure({ kind: 'points-too-close', photo: 'overlay' });
  }
  return success(undefined);
}

function farEnoughApart(a: NormalizedPoint, b: NormalizedPoint, size: PhotoSize): boolean {
  const distance = Math.hypot((b.x - a.x) * size.widthPx, (b.y - a.y) * size.heightPx);
  return distance >= MIN_POINT_DISTANCE_SHARE * Math.max(size.widthPx, size.heightPx);
}

/**
 * The stored text of `transform`, rounded as ADR-0043 §2 says, and `error_px` computed from that
 * rounded transform and `pairs` (already rounded), rounded to 2 decimal places (ADR-0043 §4).
 */
function alignedValues(
  transform: AlignmentTransform,
  pairs: ControlPoints,
  baseSize: PhotoSize,
  overlaySize: PhotoSize,
): Result<{ readonly transform: string; readonly errorPx: number }, PhotoAlignmentError> {
  const encoded = encodeAlignmentTransform(transform);
  if (!encoded.ok) return failure({ kind: 'transform-out-of-range' });
  const rounded = parseAlignmentTransform(encoded.value);
  if (!rounded.ok) return failure({ kind: 'transform-out-of-range' });
  const computed = alignmentErrorPx(rounded.value, pairs, baseSize, overlaySize);
  const errorPx = checkAlignmentErrorPx(computed.ok ? computed.value : Number.NaN);
  if (!errorPx.ok) return failure({ kind: 'invalid-computed-error-px' });
  return success({ transform: encoded.value, errorPx: errorPx.value });
}

/**
 * The stored text of `control_points` (ADR-0043 §3).
 *
 * @throws {EntityWriteRejectedError} `invalidJsonValue` naming `control_points`; never the value.
 */
function encodeControlPoints(pairs: ControlPoints): string {
  const encoded = encodeAlignmentControlPoints(pairs);
  if (!encoded.ok) throw invalidControlPoints();
  return encoded.value;
}

/** The pairs of a text `encodeControlPoints` wrote: rounded as they are stored. */
function parsedControlPoints(text: string): ControlPoints {
  const parsed = parseAlignmentControlPoints(text);
  if (!parsed.ok) throw invalidControlPoints();
  return parsed.value;
}

function invalidControlPoints(): EntityWriteRejectedError {
  return new EntityWriteRejectedError(
    'invalidJsonValue',
    'photo_alignment',
    photoAlignment.controlPoints.name,
  );
}

function photoSize(photo: SyncedRow<'photo'>): PhotoSize {
  return { widthPx: photo.widthPx, heightPx: photo.heightPx };
}

/** Both sides a finite number above 0 (ADR-0043 §1); `NaN` fails `> 0`. */
function isPhotoSize({ widthPx, heightPx }: PhotoSize): boolean {
  return isPositiveFinite(widthPx) && isPositiveFinite(heightPx);
}

function isPositiveFinite(value: unknown): boolean {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/**
 * The stored row as a PhotoAlignment: `transform`, then `control_points` parsed, then `error_px`
 * checked. Called outside `readRows`, which would turn `invalid-stored-value` into `read-failed`.
 *
 * @throws {DatabaseError} `invalid-stored-value` for the first broken column, in that order.
 */
function toAlignment(row: SyncedRow<'photo_alignment'>): PhotoAlignment {
  const transform = parseAlignmentTransform(row.transform);
  if (!transform.ok) throw brokenRow(row, photoAlignment.transform.name, transform.error);
  const controlPoints = parseAlignmentControlPoints(row.controlPoints);
  if (!controlPoints.ok) {
    throw brokenRow(row, photoAlignment.controlPoints.name, controlPoints.error);
  }
  const errorPx = readAlignmentErrorPx(row.errorPx);
  if (!errorPx.ok) throw brokenRow(row, photoAlignment.errorPx.name, errorPx.error);
  return {
    ...row,
    transform: transform.value,
    controlPoints: controlPoints.value,
    errorPx: errorPx.value,
  };
}

function brokenRow(
  row: SyncedRow<'photo_alignment'>,
  column: string,
  reason: NonNullable<Extract<DatabaseError['detail'], { code: 'invalid-stored-value' }>['reason']>,
): DatabaseError {
  return new DatabaseError({
    code: 'invalid-stored-value',
    table: 'photo_alignment',
    id: row.id,
    column,
    reason,
  });
}

function success<T>(value: T): Result<T, never> {
  return { ok: true, value };
}

function failure<E>(error: E): Result<never, E> {
  return { ok: false, error };
}
