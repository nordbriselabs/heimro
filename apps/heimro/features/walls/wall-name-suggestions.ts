/**
 * The name suggestions of "Wand anlegen" (spec F1 point 4, e.g. "north wall"): the four walls by
 * compass direction. A tap on one creates the Wall at once; any other name is typed. The names
 * are i18n keys: the app stores the German text as the Wall's name.
 */
import type { ParseKeys } from 'i18next';

/** A key of `de.ts` under `wallCreate.suggestion`: the stored name of a suggested Wall. */
export type WallNameSuggestionKey = Extract<ParseKeys, `wallCreate.suggestion.${string}`>;

/** The suggestions in the order the screen offers them, clockwise from north. */
export const WALL_NAME_SUGGESTIONS: readonly WallNameSuggestionKey[] = Object.freeze([
  'wallCreate.suggestion.north',
  'wallCreate.suggestion.east',
  'wallCreate.suggestion.south',
  'wallCreate.suggestion.west',
] as const);
