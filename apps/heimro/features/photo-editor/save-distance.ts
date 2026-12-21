/**
 * Saving a distance of a marking in the photo editor (#224): one repository call, which writes
 * the distance with its `change_log` entry in one transaction, or nothing. A reference that has a
 * distance already gets it changed (`measurement.update`), any other a new one
 * (`measurement.create`). Pure over the repositories, so the editor only shows the outcome.
 *
 * A retry passes the same request: a new distance keeps the ID created before the first try, so
 * a try that landed although it reported an error is answered with `entity-exists` ("Neu laden")
 * instead of storing it twice; a change that landed writes nothing the second time.
 */
import type { EntityId, Measurement, MeasurementReference } from '@nordbrise/home-core';

import type { Repositories } from '../../services/data-access/guarded-repositories';
import type { FailedSave } from '../ui/save-lock';

/** One distance to save. */
export interface DistanceRequest {
  /** The stored distance of `reference` to change, or the ID (UUID v7) of a new one. */
  readonly measurementId: EntityId;
  /** Whether `measurementId` names a stored distance (`update`) or a new one (`create`). */
  readonly stored: boolean;
  readonly annotationId: EntityId;
  readonly reference: MeasurementReference;
  /** Read from the user's input with `parseDistance`. */
  readonly distanceCm: number;
}

/** The outcome of one save. */
export type DistanceSaveOutcome =
  | { readonly kind: 'saved'; readonly measurement: Measurement }
  /** A repository threw, or refused a field; see `repositoryErrorKeys`. */
  | FailedSave;

/**
 * `home-core` refused the distance. The editor checks it with `parseDistance` against the same
 * bounds first, so it is a programming error; the editor shows the general message.
 */
export class DistanceInputRejectedError extends Error {
  override readonly name = 'DistanceInputRejectedError';
  readonly code = 'distanceInputRejected';

  constructor() {
    super('home-core refused a distance that the editor had checked');
  }
}

/** Stores the distance of `request`. Never throws: a thrown error comes back as `failed`. */
export function saveDistance(
  repositories: Pick<Repositories, 'measurement'>,
  request: DistanceRequest,
): DistanceSaveOutcome {
  try {
    const { measurementId, annotationId, reference, distanceCm } = request;
    const result = request.stored
      ? repositories.measurement.update(measurementId, { reference, distanceCm })
      : repositories.measurement.create(measurementId, { annotationId, reference, distanceCm });
    if (result.ok) return { kind: 'saved', measurement: result.value };
    return { kind: 'failed', error: new DistanceInputRejectedError() };
  } catch (error: unknown) {
    return { kind: 'failed', error };
  }
}
