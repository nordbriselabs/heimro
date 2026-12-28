/**
 * The camera button of the overview, and the onboarding after its first room (#298), ask for a new
 * photo here, and the screen `photo/new` takes the request (#297). So the camera opens only after a
 * tap in Heimro: a link to the route finds no request. Kept in memory only.
 */
import type { EntityId } from '@nordbrise/home-core';
import { router } from 'expo-router';

/** The route of the camera without a given Wall. */
const NEW_PHOTO_ROUTE = '/photo/new';

/** What a new photo is asked for with. */
export interface NewPhotoRequest {
  /** The Room whose Walls the save step offers; null to start with the last used Wall. */
  readonly roomId: EntityId | null;
}

let requested: NewPhotoRequest | null = null;

/**
 * Opens the camera. Call it through the lock of the screen (`useOpenOnce`), which its other buttons
 * share: a double tap, or a tap on another button right after, must not open a second screen.
 */
export function requestNewPhoto(request: NewPhotoRequest): void {
  requested = request;
  router.push(NEW_PHOTO_ROUTE);
}

/** The request this screen was opened with, at most once per request; null for a link. */
export function takeNewPhotoRequest(): NewPhotoRequest | null {
  const taken = requested;
  requested = null;
  return taken;
}
