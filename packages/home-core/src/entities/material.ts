/**
 * The stored values of `material.category` (spec → "Data model", F3; #40): what kind of material
 * a room or wall has. Permanent: values are only ever added, never renamed or removed, and a new
 * one comes with a migration (ADR-0011, point 10). Labels come via i18n. Frozen, so no caller can
 * change the list the enum checks rely on.
 */
export const MATERIAL_CATEGORIES = Object.freeze([
  'paint',
  'tile',
  'flooring',
  'wallpaper',
  'other',
] as const);

/** One of `MATERIAL_CATEGORIES`. */
export type MaterialCategory = (typeof MATERIAL_CATEGORIES)[number];
