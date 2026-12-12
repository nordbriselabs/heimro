/**
 * The name suggestions of "Raum anlegen" (spec F1 point 3, "Core flows" → Onboarding, step 3:
 * kitchen, bathroom, living room …). A tap on one creates the Room at once. The names are i18n
 * keys: the app stores the German text as the Room's name, and the user renames it like any other
 * name later.
 */
import type { ParseKeys } from 'i18next';

/** A key of `de.ts` under `roomCreate.suggestion`: the stored name of a suggested Room. */
export type RoomNameSuggestionKey = Extract<ParseKeys, `roomCreate.suggestion.${string}`>;

/** The suggestions in the order the screen offers them: the rooms most homes have first. */
export const ROOM_NAME_SUGGESTIONS: readonly RoomNameSuggestionKey[] = Object.freeze([
  'roomCreate.suggestion.kitchen',
  'roomCreate.suggestion.bathroom',
  'roomCreate.suggestion.livingRoom',
  'roomCreate.suggestion.bedroom',
  'roomCreate.suggestion.childrensRoom',
  'roomCreate.suggestion.hallway',
  'roomCreate.suggestion.guestToilet',
  'roomCreate.suggestion.study',
  'roomCreate.suggestion.diningRoom',
  'roomCreate.suggestion.utilityRoom',
  'roomCreate.suggestion.storageRoom',
] as const);
