// No import from `../schema/tables`: that module imports `PHOTO_STAGES` from here.
import type { EntityId, SyncFields, Timestamp } from '../sync';
import {
  checkIfGiven,
  checkMoment,
  checkNotes,
  checkOptionalParentId,
  checkParentId,
  checkPixelDimension,
  validationFailure,
  type FieldCheck,
  type Result,
  type ValidationError,
} from './validation';

/**
 * The stages of `photo.stage` that are building stages, in the order of building (ADR-0062 §1):
 * what a photo of a wall, a room or the home can have. Everything that offers or groups stages
 * uses this list, never `PHOTO_STAGES`. Frozen.
 */
export const BUILDING_STAGES = Object.freeze(['shell', 'before_plaster', 'finished'] as const);

/** One of `BUILDING_STAGES`. */
export type BuildingStage = (typeof BUILDING_STAGES)[number];

/**
 * The stage of a photo of a material's label (ADR-0062 §1, migration 0008): it documents the
 * material that names it as `label_photo_id`, not a wall. No list, count or cover of wall photos
 * contains one (§4).
 */
export const LABEL_STAGE = 'label';

/**
 * The stored values of `photo.stage` (spec → "Data model"): the building stage a photo shows, or
 * `label` (`LABEL_STAGE`). Permanent: values are only ever added, never renamed or removed, and a
 * new one comes with a migration (ADR-0011, point 10). Labels come via i18n. Frozen, so no caller
 * can change the list the enum checks rely on.
 */
export const PHOTO_STAGES = Object.freeze([...BUILDING_STAGES, LABEL_STAGE] as const);

/** One of `PHOTO_STAGES`. */
export type PhotoStage = (typeof PHOTO_STAGES)[number];

/**
 * A photo of a Property, one of its Rooms or one of their Walls (spec F2, "Data model"). It
 * belongs where its most specific set ID points: `wallId`, else `roomId`, else its Property.
 */
export interface Photo extends SyncFields {
  /** Column `property_id`; always set. */
  propertyId: EntityId;
  /** Column `room_id`; set for a room or wall photo. */
  roomId: EntityId | null;
  /** Column `wall_id`; set for a wall photo, always together with that wall's `roomId`. */
  wallId: EntityId | null;
  /** Column `file_path`: relative to `files/` (ADR-0011), by the path rule of ADR-0012 §1. */
  filePath: string;
  /** Column `width_px`. */
  widthPx: number;
  /** Column `height_px`. */
  heightPx: number;
  stage: PhotoStage;
  /** The moment the photo was taken, ms UTC (ADR-0007); column `taken_at`. */
  takenAt: Timestamp;
  /** Free text, may span several lines; `null` when empty. */
  note: string | null;
}

/** What a new Photo needs; `roomId`, `wallId` and `note` may be left out. */
export interface PhotoInput {
  propertyId: EntityId;
  roomId?: EntityId | null;
  wallId?: EntityId | null;
  /**
   * From the app's photo file service (M2), never typed by the user. Copied unchanged: the write
   * helpers refuse a path that breaks the path rule (`invalidFilePath`, a programmer error).
   */
  filePath: string;
  widthPx: number;
  heightPx: number;
  /** A building stage: only setting the label of a material creates a label photo (ADR-0062 §3). */
  stage: BuildingStage;
  takenAt: Timestamp;
  note?: string | null;
}

/** The fields of a new Photo, checked and cleaned: everything but the sync fields. */
export type PhotoFields = Omit<Photo, keyof SyncFields>;

/**
 * The rules of a new Photo (D4, #40; spec → "Field types and conventions"): left-out `roomId`,
 * `wallId` and `note` as `null`, the note cleaned, every invalid field reported in field order.
 * Whether the parents exist and agree is the repository's chain check, inside its transaction.
 */
export function checkPhotoInput(
  input: PhotoInput,
): Result<PhotoFields, ValidationError<keyof PhotoInput>> {
  const propertyId = checkParentId('propertyId', input.propertyId);
  const roomId = checkOptionalParentId('roomId', input.roomId);
  const wallId = checkOptionalParentId('wallId', input.wallId);
  const widthPx = checkPixelDimension('widthPx', input.widthPx);
  const heightPx = checkPixelDimension('heightPx', input.heightPx);
  const stage = checkBuildingStage('stage', input.stage);
  const takenAt = checkMoment('takenAt', input.takenAt);
  const note = checkNotes('note', input.note);
  if (
    !propertyId.ok ||
    !roomId.ok ||
    !wallId.ok ||
    !widthPx.ok ||
    !heightPx.ok ||
    !stage.ok ||
    !takenAt.ok ||
    !note.ok
  ) {
    return validationFailure([propertyId, roomId, wallId, widthPx, heightPx, stage, takenAt, note]);
  }

  // Field by field, so extra properties on `input` never reach a stored row.
  const fields = {
    propertyId: propertyId.value,
    roomId: roomId.value,
    wallId: wallId.value,
    filePath: input.filePath,
    widthPx: widthPx.value,
    heightPx: heightPx.value,
    stage: stage.value,
    takenAt: takenAt.value,
    note: note.value,
  };
  return { ok: true, value: fields };
}

/**
 * What an update of a Photo may change: the stage, the moment and the note (spec F2). A field left
 * out or `undefined` keeps its stored value; `null` clears the note. A photo never changes its
 * parents (no move) or its file, and never turns into a label photo or from one into another stage
 * (`checkStageChange`).
 */
export interface PhotoPatch {
  stage?: PhotoStage;
  takenAt?: Timestamp;
  note?: string | null;
}

/**
 * Checks the given fields of `patch` with the rules of `checkPhotoInput` and returns them cleaned,
 * the left-out ones as `undefined`. `stage: null` and `takenAt: null` are `required`. On failure it
 * reports every invalid field.
 */
export function checkPhotoPatch(
  patch: PhotoPatch,
): Result<PhotoPatch, ValidationError<keyof PhotoPatch>> {
  const stage = checkIfGiven(patch.stage, (given) => checkStage('stage', given));
  const takenAt = checkIfGiven(patch.takenAt, (given) => checkMoment('takenAt', given));
  const note = checkIfGiven(patch.note, (given) => checkNotes('note', given));
  if (!stage.ok || !takenAt.ok || !note.ok) return validationFailure([stage, takenAt, note]);

  // Field by field, so extra properties on `patch` never reach a stored row.
  return { ok: true, value: { stage: stage.value, takenAt: takenAt.value, note: note.value } };
}

/**
 * Whether a Photo stored with the stage `stored` may get the stage `patched` (undefined: left out).
 * A label photo belongs to its material and a wall photo to its place, so neither becomes the other
 * (ADR-0062 §3): `unknownValue` with the stages this Photo can have. Which stage is stored is only
 * known inside the update's transaction, so `checkPhotoPatch` cannot tell.
 */
export function checkStageChange(
  stored: PhotoStage,
  patched: PhotoStage | undefined,
): Result<undefined, ValidationError<'stage'>> {
  const isLabel = stored === LABEL_STAGE;
  if (patched === undefined || isLabel === (patched === LABEL_STAGE)) {
    return { ok: true, value: undefined };
  }
  const allowed = isLabel ? [LABEL_STAGE] : [...BUILDING_STAGES];
  return validationFailure([
    { ok: false, error: { field: 'stage', code: 'unknownValue', allowed } },
  ]);
}

/** Rule for the `stage` of a new Photo: `checkStage`, and never `label` (ADR-0062 §3). */
function checkBuildingStage<F extends string>(
  field: F,
  value: PhotoStage | null | undefined,
): FieldCheck<BuildingStage, F> {
  if (value === LABEL_STAGE) {
    return { ok: false, error: { field, code: 'unknownValue', allowed: [...BUILDING_STAGES] } };
  }
  if (value === undefined || value === null) {
    return { ok: false, error: { field, code: 'required' } };
  }
  return { ok: true, value };
}

/**
 * Rule for `stage`: missing or `null` is `required`. Any other value passes on: the type allows
 * `PHOTO_STAGES` only, and the write helpers refuse an unknown one from an untyped caller
 * (`unknownEnumValue`, a programmer error).
 */
function checkStage<F extends string>(
  field: F,
  value: PhotoStage | null | undefined,
): FieldCheck<PhotoStage, F> {
  if (value === undefined || value === null) {
    return { ok: false, error: { field, code: 'required' } };
  }
  return { ok: true, value };
}
