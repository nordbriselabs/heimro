/**
 * The drawing tables of migration 0001: annotation → measurement, calibration and photo_alignment,
 * all hanging off `photo` (spec → "Data model", "Field types and conventions", "Indexes"; F4, F7).
 *
 * Like `tables.ts`: every foreign key keeps Drizzle's default `ON UPDATE no action ON DELETE no
 * action` (the repositories cascade soft deletes, a purge deletes leaves first), and there are no
 * CHECK constraints (ADR-0011, point 10; #31): the `enum` options only type the column.
 *
 * Booleans are `INTEGER NOT NULL DEFAULT 0` (#40). The default is the SQL literal 0, so the DDL
 * holds exactly `DEFAULT 0` whatever Drizzle does with a JavaScript `false`.
 *
 * JSON columns are `TEXT NOT NULL`. Their structure is fixed by the first code that writes them,
 * together with its Zod schema; until then no value exists (`packages/home-core/CLAUDE.md` →
 * "Database"). `annotation.points` and `calibration.point_a`/`point_b` are fixed by ADR-0041
 * (`src/entities/drawing-format.ts`), the columns of `photo_alignment` by ADR-0043
 * (`src/entities/alignment-format.ts`, schema version 6).
 */
import { isNull, sql } from 'drizzle-orm';
import {
  index,
  integer,
  real,
  sqliteTable,
  text,
  uniqueIndex,
  type AnySQLiteColumn,
} from 'drizzle-orm/sqlite-core';
import { ANNOTATION_KINDS, UTILITY_TYPES } from '../entities/annotation';
import { MEASUREMENT_REFERENCES } from '../entities/measurement';
import { idColumn, syncTimestamps, trashGroupColumn } from './columns';
import { photo } from './tables';

/** Spec entity Annotation: a line, polyline or point drawn on a photo (F4). */
export const annotation = sqliteTable(
  'annotation',
  {
    id: idColumn(),
    photoId: text('photo_id')
      .notNull()
      .references(() => photo.id),
    kind: text('kind', { enum: ANNOTATION_KINDS }).notNull(),
    utilityType: text('utility_type', { enum: UTILITY_TYPES }).notNull(),
    /**
     * JSON `{"v":1,"points":[{"x":…,"y":…}, …]}`: 1–200 points normalised to 0–1 relative to the
     * stored photo file (ADR-0041 §1, §2; `annotationPointsSchema`).
     */
    points: text('points').notNull(),
    label: text('label'),
    note: text('note'),
    /**
     * The annotation this one was transferred from (F7). Lazy and typed, because the table
     * references itself.
     */
    sourceAnnotationId: text('source_annotation_id').references(
      (): AnySQLiteColumn => annotation.id,
    ),
    isTransferred: integer('is_transferred', { mode: 'boolean' })
      .notNull()
      .default(sql`0`),
    ...syncTimestamps(),
    ...trashGroupColumn(),
  },
  (table) => [
    index('annotation_photo_id_idx').on(table.photoId),
    index('annotation_source_annotation_id_idx').on(table.sourceAnnotationId),
    index('annotation_updated_at_idx').on(table.updatedAt),
    index('annotation_photo_id_active_idx').on(table.photoId).where(isNull(table.deletedAt)),
  ],
);

/** Spec entity Measurement: a distance of an annotation to a floor, ceiling or wall edge (F4). */
export const measurement = sqliteTable(
  'measurement',
  {
    id: idColumn(),
    annotationId: text('annotation_id')
      .notNull()
      .references(() => annotation.id),
    reference: text('reference', { enum: MEASUREMENT_REFERENCES }).notNull(),
    distanceCm: real('distance_cm').notNull(),
    /** True when estimated from the photo's calibration ("approx."), false when typed in. */
    isEstimated: integer('is_estimated', { mode: 'boolean' })
      .notNull()
      .default(sql`0`),
    ...syncTimestamps(),
    ...trashGroupColumn(),
  },
  (table) => [
    index('measurement_annotation_id_idx').on(table.annotationId),
    index('measurement_updated_at_idx').on(table.updatedAt),
    index('measurement_annotation_id_active_idx')
      .on(table.annotationId)
      .where(isNull(table.deletedAt)),
  ],
);

/**
 * Spec entity Calibration: a known distance marked on a photo, for estimated measurements (F4).
 * At most one active calibration per photo (spec → "Data model"), held by a partial unique index.
 */
export const calibration = sqliteTable(
  'calibration',
  {
    id: idColumn(),
    photoId: text('photo_id')
      .notNull()
      .references(() => photo.id),
    /**
     * JSON `{"v":1,"x":…,"y":…}` with `x` and `y` in 0–1 (spec → "Field types and conventions";
     * ADR-0041 §3, `calibrationPointSchema`).
     */
    pointA: text('point_a').notNull(),
    /** JSON `{"v":1,"x":…,"y":…}`, like `point_a`. */
    pointB: text('point_b').notNull(),
    realLengthCm: real('real_length_cm').notNull(),
    ...syncTimestamps(),
    ...trashGroupColumn(),
  },
  (table) => [
    index('calibration_photo_id_idx').on(table.photoId),
    index('calibration_updated_at_idx').on(table.updatedAt),
    uniqueIndex('calibration_photo_id_active_unique_idx')
      .on(table.photoId)
      .where(isNull(table.deletedAt)),
  ],
);

/**
 * Spec entity PhotoAlignment: how an overlay photo lies on a base photo of the same wall (F7). At
 * most one active alignment per ordered pair, held by a partial unique index. Only
 * `PhotoAlignmentRepository` (`src/repositories/photo-alignment-repository.ts`) inserts or
 * updates rows: it checks that both photos differ and belong to the same wall, and computes
 * `error_px`.
 */
export const photoAlignment = sqliteTable(
  'photo_alignment',
  {
    id: idColumn(),
    basePhotoId: text('base_photo_id')
      .notNull()
      .references(() => photo.id),
    overlayPhotoId: text('overlay_photo_id')
      .notNull()
      .references(() => photo.id),
    /**
     * JSON with `v`, `tx`, `ty`, `scale` and `rotation` (spec → "Data model"); format in ADR-0043
     * §2 and `alignmentTransformSchema` (`src/entities/alignment-format.ts`), registered in
     * `JSON_COLUMN_SCHEMAS` since schema version 6.
     */
    transform: text('transform').notNull(),
    /**
     * JSON: the two control point pairs of the alignment; format in ADR-0043 §3 and
     * `alignmentControlPointsSchema`, registered like `transform`.
     */
    controlPoints: text('control_points').notNull(),
    /** The error at the control points in base pixels (ADR-0043 §4); computed, never given. */
    errorPx: real('error_px').notNull(),
    ...syncTimestamps(),
    ...trashGroupColumn(),
  },
  (table) => [
    index('photo_alignment_base_photo_id_idx').on(table.basePhotoId),
    index('photo_alignment_overlay_photo_id_idx').on(table.overlayPhotoId),
    index('photo_alignment_updated_at_idx').on(table.updatedAt),
    uniqueIndex('photo_alignment_base_photo_id_overlay_photo_id_active_unique_idx')
      .on(table.basePhotoId, table.overlayPhotoId)
      .where(isNull(table.deletedAt)),
  ],
);
