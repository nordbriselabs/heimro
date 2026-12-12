/**
 * The Drizzle schema of home-core. Every table is exported from this module: drizzle-kit reads it
 * to generate migrations (`drizzle.config.ts`), and the database type is built from it
 * (ADR-0011, point 2). Not exported from `src/index.ts` yet; the repositories come first.
 */
export { changeLog } from './change-log';
export { deviceLocal } from './device-local';
export { annotation, calibration, measurement, photoAlignment } from './drawing';
export { contact, device, document, material, reminder } from './records';
export { setting } from './setting';
export { floor, photo, property, room, wall } from './tables';
export { event, eventDocument, eventMaterial, eventPhoto } from './timeline';
