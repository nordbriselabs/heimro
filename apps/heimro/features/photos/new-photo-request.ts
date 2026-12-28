/**
 * The camera button of the overview asks for a new photo here, and the screen `photo/new` takes the
 * request (#297). So the camera opens only after a tap in Heimro: a link to the route finds no
 * request. Kept in memory only.
 */
import { router } from 'expo-router';

import { useOpenOnce } from '../navigation/use-open-once';

/** The route of the camera without a given Wall. */
const NEW_PHOTO_ROUTE = '/photo/new';

let isRequested = false;

/** Returns what the camera button calls; a double tap opens one camera. */
export function useRequestNewPhoto(): () => void {
  return useOpenOnce(() => {
    isRequested = true;
    router.push(NEW_PHOTO_ROUTE);
  });
}

/** Whether the camera button was tapped for this screen; true at most once per tap. */
export function takeNewPhotoRequest(): boolean {
  const wasRequested = isRequested;
  isRequested = false;
  return wasRequested;
}
