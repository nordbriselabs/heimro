/**
 * The templates of a new Property in the onboarding (spec "Core flows" → Onboarding, step 2):
 * which floors each one creates, bottom first. The floor names are i18n keys: the app stores them
 * in German as the floors' names, and the user renames them like any other name later.
 */
import type { ParseKeys } from 'i18next';

/** The templates in the order the screen offers them. */
export const PROPERTY_TEMPLATES = Object.freeze(['detached-house', 'apartment', 'empty'] as const);

/** One template of `PROPERTY_TEMPLATES`. */
export type PropertyTemplate = (typeof PROPERTY_TEMPLATES)[number];

/** The template a new form starts with: the first the spec lists. */
export const DEFAULT_PROPERTY_TEMPLATE: PropertyTemplate = 'detached-house';

/** A key of `de.ts` under `onboarding.floorName`: the stored name of a template's floor. */
export type TemplateFloorNameKey = Extract<ParseKeys, `onboarding.floorName.${string}`>;

/** A key of `de.ts` under `onboarding.template`: the label of a template. */
export type TemplateLabelKey = Extract<ParseKeys, `onboarding.template.${string}`>;

/**
 * The floors per template, bottom first (A-F1-1: basement → attic). The apartment's one floor has
 * no name in the spec; "Wohnung" is a working title (planning #204, gap 7).
 */
const TEMPLATE_FLOORS: Readonly<Record<PropertyTemplate, readonly TemplateFloorNameKey[]>> =
  Object.freeze({
    'detached-house': Object.freeze([
      'onboarding.floorName.basement',
      'onboarding.floorName.groundFloor',
      'onboarding.floorName.upperFloor',
      'onboarding.floorName.attic',
    ] as const),
    apartment: Object.freeze(['onboarding.floorName.apartment'] as const),
    empty: Object.freeze([] as const),
  });

const TEMPLATE_LABELS: Readonly<Record<PropertyTemplate, TemplateLabelKey>> = Object.freeze({
  'detached-house': 'onboarding.template.detachedHouse',
  apartment: 'onboarding.template.apartment',
  empty: 'onboarding.template.empty',
});

/** The name keys of the floors `template` creates, bottom first; empty for `empty`. */
export function templateFloorNameKeys(template: PropertyTemplate): readonly TemplateFloorNameKey[] {
  return TEMPLATE_FLOORS[template];
}

/** The label key of `template`. */
export function templateLabelKey(template: PropertyTemplate): TemplateLabelKey {
  return TEMPLATE_LABELS[template];
}
