/**
 * Which utilities the photo editor shows (#225): one layer per utility, switched on and off below
 * the photo. The choice lives only in the editor's state, never in the database, and starts with
 * every layer shown each time the editor opens. A hidden marking is neither drawn nor hit by a tap,
 * because the editor hands only the shown markings to the canvas.
 */
import type { Annotation } from '@nordbrise/home-core';

import type { UtilityType } from './utility-colors';

/** The hidden utilities; empty shows every layer. */
export type HiddenLayers = ReadonlySet<UtilityType>;

/** Every layer shown: what the editor starts with. */
export const ALL_LAYERS_SHOWN: HiddenLayers = new Set<UtilityType>();

/** `hidden` with the layer `utility` shown (`visible`) or hidden; the same set if nothing changes. */
export function withLayer(
  hidden: HiddenLayers,
  utility: UtilityType,
  visible: boolean,
): HiddenLayers {
  if (hidden.has(utility) !== visible) return hidden;
  const next = new Set(hidden);
  if (visible) next.delete(utility);
  else next.add(utility);
  return next;
}

/** The markings of `markings` whose layer is shown, in their order; the same list if none is hidden. */
export function visibleMarkings<T extends Pick<Annotation, 'utilityType'>>(
  markings: readonly T[],
  hidden: HiddenLayers,
): readonly T[] {
  if (hidden.size === 0) return markings;
  return markings.filter((marking) => !hidden.has(marking.utilityType));
}
