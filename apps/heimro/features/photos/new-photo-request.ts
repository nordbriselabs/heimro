/**
 * The camera button of the overview, and the onboarding after its first room (#298), ask for a new
 * photo here, and the screen `photo/new` takes the request (#297). So the camera opens only after a
 * tap in Heimro: a link to the route finds no request. A photo that was picked before Android ended
 * the app takes the same way without a tap (#537). Kept in memory only, never in the route.
 */
import type { EntityId } from '@nordbrise/home-core';
import { router } from 'expo-router';

import { processCapturedPhotoOnDevice } from '../../services/photos/expo-photo-pipeline';
import type { PendingPhoto } from '../../services/photos/pick-photo';

/** The route of a new photo without a given Wall. */
const NEW_PHOTO_ROUTE = '/photo/new';

/** What a new photo is asked for with. */
export interface NewPhotoRequest {
  /** The Room whose Walls the save step offers; null to start with the last used Wall. */
  readonly roomId: EntityId | null;
  /** The photo that is there already, or that it cannot be loaded; the camera then stays closed. */
  readonly pending?: PendingPhoto;
  /**
   * Lets a restore start again: until then only the request has the photo, and a restore builds the screens
   * anew (#719). Whoever takes the photo over calls it once it keeps a restore away itself, and
   * `dropNewPhotoRequest` does. Calling it again does nothing more.
   */
  readonly endHold?: (() => void) | undefined;
}

let requested: NewPhotoRequest | null = null;

/**
 * Opens the camera, or goes on with the `pending` photo. A button calls it through the lock of the
 * screen (`useOpenOnce`), which its other buttons share: a double tap, or a tap on another button right
 * after, must not open a second screen.
 *
 * A request that no screen has taken yet is dropped, and the screen it is opening takes this one: a
 * second screen would find none, and its way back would close both. If the screen cannot be opened,
 * this request is dropped too, and the error goes on to the caller.
 *
 * That also holds the other way round: a `pending` photo that arrives after a tap, but before the screen
 * has taken that request, replaces it together with its `roomId`. The camera then stays closed, and the
 * save step starts with the last used Wall. No data is lost, since nothing was photographed yet.
 */
export function requestNewPhoto(request: NewPhotoRequest): void {
  const replaced = takeNewPhotoRequest();
  if (replaced !== null) void dropNewPhotoRequest(replaced);
  requested = request;
  try {
    // `navigate` opens the screen only if it is not in front, for example if its first way got lost.
    if (replaced === null) router.push(NEW_PHOTO_ROUTE);
    else router.navigate(NEW_PHOTO_ROUTE);
  } catch (error) {
    requested = null;
    void dropNewPhotoRequest(request);
    throw error;
  }
}

/** The request this screen was opened with, at most once per request; null for a link. */
export function takeNewPhotoRequest(): NewPhotoRequest | null {
  const taken = requested;
  requested = null;
  return taken;
}

/**
 * For a request nobody goes on with: removes the copy of its photo from the cache at once, which
 * holds the original's EXIF and GPS data (#706). Only processing moves and deletes that file
 * (ADR-0027 §8), so it runs and its result is dropped, as `usePhotoCapture` does with a photo that is
 * not wanted any more. A restore may start at once. Never rejects, and nobody needs to wait for it.
 */
export async function dropNewPhotoRequest({ pending, endHold }: NewPhotoRequest): Promise<void> {
  endHold?.();
  if (pending?.kind !== 'picked') return;
  try {
    await processCapturedPhotoOnDevice(pending.image);
  } catch {
    // The error can name the file, so it goes nowhere; the next start cleanup removes what is left.
  }
}
