/**
 * The transfer of markings from the overlay photo of an alignment to its base photo (spec F7,
 * A-F7-2, ADR-0043 §7), as one step of `PhotoAlignmentRepository.transferAnnotations`'s write
 * transaction. The caller has read the alignment and checked both photos (active, same wall,
 * valid sizes), so `source_annotation_id` never leaves the Property: the source marking is an
 * active marking of the overlay photo, which lies on the base photo's wall.
 */
import { eq } from 'drizzle-orm';
import { transferAnnotationPoints } from '../entities/annotation-transfer';
import type { PhotoSize } from '../entities/length-estimate';
import type { Measurement } from '../entities/measurement';
import type {
  AnnotationTransfer,
  PhotoAlignment,
  TransferredAnnotation,
} from '../entities/photo-alignment';
import { annotation, measurement } from '../schema/drawing';
import { insertEntity } from '../store/entity-writes';
import type { Writer } from '../store/transaction';
import type { EntityId, IdGenerator } from '../sync';
import { LIST_ORDER as ANNOTATION_ORDER, requireValid, toEntry } from './annotation-repository';
import { LIST_ORDER as MEASUREMENT_ORDER, toMeasurement } from './measurement-repository';
import { entityColumns, whereActive } from './reads';

/** Both photo sizes of an alignment, checked by the caller (ADR-0043 §1). */
export interface AlignedSizes {
  readonly baseSize: PhotoSize;
  readonly overlaySize: PhotoSize;
}

/**
 * Creates a marking of the base photo for every active marking of the overlay photo, in the
 * overlay's list order, unless one of these holds (each counted, nothing written for it):
 *
 * - the base photo holds it already: an active marking of the base photo names it as its source,
 *   or it names an active marking of the base photo as its own source (no transfer back);
 * - its stored points break their format (ADR-0041 §6);
 * - a mapped point is not finite or lands outside the base photo (ADR-0043 §7; never clamped).
 *
 * A new marking keeps `kind`, `utilityType`, `label` and `note`, with `sourceAnnotationId` and
 * `isTransferred` true. Each active measurement of the source is copied with `isEstimated` true
 * (spec F7: transferred measurements count as "approx."). Every row gets a fresh ID from
 * `newId`, refused by `insertEntity` if it is no lowercase UUID v7 (`invalidId`).
 *
 * @throws {DatabaseError} `unknown-enum-value` for a stored `kind`, `utility_type` or `reference`
 *   this version does not know; `entity-exists` for an ID from `newId` that is stored already;
 *   `write-failed` from a statement. The caller's transaction then rolls back everything.
 */
export function transferAnnotations(
  writer: Writer,
  alignment: PhotoAlignment,
  { baseSize, overlaySize }: AlignedSizes,
  newId: IdGenerator,
): AnnotationTransfer {
  const onBase = writer.run('annotation', (db) =>
    db
      .select({ id: annotation.id, sourceAnnotationId: annotation.sourceAnnotationId })
      .from(annotation)
      .where(whereActive(annotation, eq(annotation.photoId, alignment.basePhotoId)))
      .all(),
  );
  const baseIds = new Set(onBase.map((row) => row.id));
  const sourcesOnBase = new Set(onBase.map((row) => row.sourceAnnotationId));
  const sources = writer
    .run('annotation', (db) =>
      db
        .select(entityColumns(annotation))
        .from(annotation)
        .where(whereActive(annotation, eq(annotation.photoId, alignment.overlayPhotoId)))
        .orderBy(...ANNOTATION_ORDER)
        .all(),
    )
    .map(toEntry);

  const transferred: TransferredAnnotation[] = [];
  let alreadyTransferred = 0;
  let skippedOutside = 0;
  let skippedInvalid = 0;
  for (const entry of sources) {
    if (entry.status === 'invalid') {
      skippedInvalid += 1;
      continue;
    }
    const source = entry.annotation;
    if (
      sourcesOnBase.has(source.id) ||
      (source.sourceAnnotationId !== null && baseIds.has(source.sourceAnnotationId))
    ) {
      alreadyTransferred += 1;
      continue;
    }
    const points = transferAnnotationPoints(
      source.kind,
      source.points,
      alignment.transform,
      overlaySize,
      baseSize,
    );
    if (!points.ok) {
      skippedOutside += 1;
      continue;
    }
    const copy = requireValid(
      toEntry(
        insertEntity(writer, 'annotation', {
          id: newId(),
          photoId: alignment.basePhotoId,
          kind: source.kind,
          utilityType: source.utilityType,
          points: points.value,
          label: source.label,
          note: source.note,
          sourceAnnotationId: source.id,
          isTransferred: true,
        }),
      ),
    );
    transferred.push({
      annotation: copy,
      measurements: copyMeasurements(writer, source.id, copy.id, newId),
    });
  }
  return { transferred, alreadyTransferred, skippedOutside, skippedInvalid };
}

/** Copies every active measurement of `sourceId` to `targetId` as an estimate ("ca."). */
function copyMeasurements(
  writer: Writer,
  sourceId: EntityId,
  targetId: EntityId,
  newId: IdGenerator,
): readonly Measurement[] {
  const rows = writer.run('measurement', (db) =>
    db
      .select(entityColumns(measurement))
      .from(measurement)
      .where(whereActive(measurement, eq(measurement.annotationId, sourceId)))
      .orderBy(...MEASUREMENT_ORDER)
      .all(),
  );
  return rows.map(toMeasurement).map((source) =>
    toMeasurement(
      insertEntity(writer, 'measurement', {
        id: newId(),
        annotationId: targetId,
        reference: source.reference,
        distanceCm: source.distanceCm,
        isEstimated: true,
      }),
    ),
  );
}
