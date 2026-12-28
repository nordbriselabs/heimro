/**
 * The name suggestions of "Geschoss anlegen" (spec F1 point 2): the floors most homes have, in
 * their order from bottom to top. A tap on one creates the Floor at once. The keys are the
 * onboarding's floor names, so a suggestion and a Floor a template created read the same.
 */
import type { ParseKeys } from 'i18next';

/** A key of `de.ts` under `onboarding.floorName`: the stored name of a suggested Floor. */
export type FloorNameSuggestionKey = Extract<ParseKeys, `onboarding.floorName.${string}`>;

/** The suggestions in the order the screen offers them, from the basement up. */
export const FLOOR_NAME_SUGGESTIONS: readonly FloorNameSuggestionKey[] = Object.freeze([
  'onboarding.floorName.basement',
  'onboarding.floorName.groundFloor',
  'onboarding.floorName.upperFloor',
  'onboarding.floorName.attic',
] as const);

/**
 * The `suggestions` that none of `existing` has as its name yet, in their order: Floors of a
 * Property or Walls of a Room. Stored names are already cleaned by `home-core` (NFC, trimmed); both
 * sides are compared in that form and without case, so a Floor "erdgeschoss" hides the suggestion
 * "Erdgeschoss".
 */
export function unusedNameSuggestions(
  suggestions: readonly string[],
  existing: readonly { readonly name: string }[],
): readonly string[] {
  const taken = new Set(existing.map(({ name }) => comparable(name)));
  return suggestions.filter((suggestion) => !taken.has(comparable(suggestion)));
}

/** A name in the form two names are compared in: NFC, trimmed, lower case. */
function comparable(name: string): string {
  return name.normalize('NFC').trim().toLowerCase();
}
