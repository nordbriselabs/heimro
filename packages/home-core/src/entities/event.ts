/**
 * The stored values of `event.kind` (spec → "Data model", F10; D4 on #40): what kind of work a
 * timeline entry records. `maintenance` is also the kind that "done" on a maintenance task writes
 * (F11). Permanent once written: values are only ever added, never renamed or removed, and a new
 * one comes with a migration (ADR-0011, point 10). Labels come via i18n. Frozen, so no caller can
 * change the list the enum checks rely on.
 */
export const EVENT_KINDS = Object.freeze([
  'renovation',
  'repair',
  'maintenance',
  'installation',
  'construction_phase',
  'other',
] as const);

/** One of `EVENT_KINDS`. */
export type EventKind = (typeof EVENT_KINDS)[number];
