/** The public part of the repositories, re-exported by `src/index.ts`. */
export {
  createAnnotationRepository,
  type AnnotationListEntry,
  type AnnotationRepository,
  type InvalidAnnotationEntry,
} from './annotation-repository';
export { createCalibrationRepository, type CalibrationRepository } from './calibration-repository';
export { createContactRepository, type ContactRepository } from './contact-repository';
export type { RepositoryContext } from './context';
export { createDeviceRepository, type DeviceRepository } from './device-repository';
export {
  createDocumentRepository,
  type DocumentAssignment,
  type DocumentRepository,
  type InvoiceSum,
} from './document-repository';
export { createFloorRepository, type FloorRepository } from './floor-repository';
export {
  createHintRepository,
  HINT_KEYS,
  type HintKey,
  type HintRepository,
} from './hint-repository';
export { createMeasurementRepository, type MeasurementRepository } from './measurement-repository';
export {
  createPhotoAlignmentRepository,
  type PhotoAlignmentRepository,
} from './photo-alignment-repository';
export {
  createPhotoRepository,
  type PhotoRepository,
  type WallPhotoSummary,
} from './photo-repository';
export { createPropertyRepository, type PropertyRepository } from './property-repository';
export { createRoomRepository, type RoomRepository } from './room-repository';
export {
  createTrashRepository,
  type CascadeCounts,
  type CascadePreview,
  type CascadeRoot,
  type CascadeRootEntity,
  type ClearedAssignment,
  type RestoreOutcome,
  type TrashGroupLabel,
  type TrashGroupListItem,
  type TrashGroupRoot,
  type TrashGroupSummary,
  type TrashRepository,
} from './trash-repository';
export { createWallRepository, type WallRepository } from './wall-repository';
