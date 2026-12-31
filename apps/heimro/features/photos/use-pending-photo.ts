/**
 * Offers the photo that was picked before Android ended the app (#537): asks the library once per run
 * of the app, after the start cleanup, and opens the save step with it (`NewPhotoScreen`), or the
 * message that it cannot be loaded. Nothing waits for this; without such a photo nothing happens.
 */
import { useEffect } from 'react';

import { takePendingPhoto } from '../../services/photos/pick-photo';
import { requestNewPhoto } from './new-photo-request';

/** `mayOffer`: the data is there, and nothing lies over the screens. */
export function usePendingPhoto(mayOffer: boolean): void {
  useEffect(() => {
    if (!mayOffer) return undefined;
    let isCurrent = true;
    const offer = async (): Promise<void> => {
      const pending = await takePendingPhoto(() => isCurrent);
      // Also if the screens changed meanwhile: only the screen processes the photo, which removes its
      // copy from the cache.
      if (pending !== null) requestNewPhoto({ roomId: null, pending });
    };
    void offer();
    return () => {
      isCurrent = false;
    };
  }, [mayOffer]);
}
