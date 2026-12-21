/**
 * One fixed colour per utility a marking shows (#219, spec F4), and the utilities of a list of
 * markings in a fixed order for the legend. The colour is never the only difference: the legend
 * and the selection (#220) name each utility with its label from `utilityType.*` in `i18n/de.ts`.
 */
import type { Annotation } from '@nordbrise/home-core';

/** One of home-core's `UTILITY_TYPES`, taken from the entity so no list is copied here. */
export type UtilityType = Annotation['utilityType'];

/**
 * The colour of each utility, also the legend's order. A `Record`, so a utility that home-core
 * adds later fails the type check here until it gets a colour. Chosen to differ in hue and
 * brightness from each other; every line is drawn on a dark outline, so it shows on light and dark
 * walls alike.
 */
export const UTILITY_COLORS: Readonly<Record<UtilityType, string>> = Object.freeze({
  power: '#E53935',
  water_cold: '#1E88E5',
  water_hot: '#EC407A',
  heating: '#FB8C00',
  sewage: '#8D6E63',
  network: '#43A047',
  gas: '#FDD835',
  other: '#AB47BC',
});

/** The utilities in the order of `UTILITY_COLORS`: the legend's and the selection's (#220). */
export const UTILITY_ORDER = Object.keys(UTILITY_COLORS) as readonly UtilityType[];

/** One line of the legend: a utility and how many markings show it. */
export interface UtilityCount {
  readonly utility: UtilityType;
  readonly count: number;
}

/**
 * How many of `markings` show each utility, for the utilities that occur, in the fixed order of
 * `UTILITY_COLORS` (not in drawing order, so the legend does not jump when a marking is added).
 */
export function countByUtility(
  markings: readonly Pick<Annotation, 'utilityType'>[],
): readonly UtilityCount[] {
  const counts = new Map<UtilityType, number>();
  for (const { utilityType } of markings) {
    counts.set(utilityType, (counts.get(utilityType) ?? 0) + 1);
  }
  return UTILITY_ORDER.flatMap((utility) => {
    const count = counts.get(utility);
    return count === undefined ? [] : [{ utility, count }];
  });
}
