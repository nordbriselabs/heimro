/**
 * Reads what the property overview shows (spec "Screens and navigation": Home, floors as sections,
 * rooms as tiles; F1). Pure over the data access, so the screen only renders the result and the
 * tests need no navigator. The order is the repositories': floors and rooms by `sortOrder`, and
 * neither list has a row from the trash (`whereActive` in `home-core`).
 */
import type { Floor, Property, Room } from '@nordbrise/home-core';

import type { DataAccess, ReadyDataAccess } from '../../services/data-access/data-access';

/** One section of the overview: a floor with its rooms, both in their stored order. */
export interface FloorSection {
  readonly floor: Floor;
  readonly rooms: readonly Room[];
}

/** The outcome of reading the overview, discriminated by `kind`. */
export type PropertyOverviewLoad =
  | {
      readonly kind: 'ready';
      readonly property: Property;
      /** Empty when the property has no active floor yet: the screen offers to create one. */
      readonly sections: readonly FloorSection[];
    }
  /** No active property yet: the screen offers the onboarding's form, which writes with `access`. */
  | { readonly kind: 'no-property'; readonly access: ReadyDataAccess }
  /** The database did not start (safe mode): there are no repositories to ask. */
  | { readonly kind: 'data-unavailable' }
  /** A repository threw; the screen maps the error with `repositoryErrorKeys`. */
  | { readonly kind: 'failed'; readonly error: unknown };

/**
 * Reads the overview of the property the app shows. Until switching between properties exists
 * (More tab), that is the oldest active one: `PropertyRepository.list` returns them by creation.
 */
export function loadPropertyOverview(access: DataAccess): PropertyOverviewLoad {
  if (access.kind === 'unavailable') return { kind: 'data-unavailable' };
  try {
    return readOverview(access);
  } catch (error: unknown) {
    return { kind: 'failed', error };
  }
}

function readOverview(access: ReadyDataAccess): PropertyOverviewLoad {
  const { repositories } = access;
  const [property] = repositories.property.list();
  if (property === undefined) return { kind: 'no-property', access };
  const sections = repositories.floor.listByProperty(property.id).map((floor) => ({
    floor,
    rooms: repositories.room.listByFloor(floor.id),
  }));
  return { kind: 'ready', property, sections };
}
