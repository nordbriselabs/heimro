/**
 * Offers the photo that was picked before Android ended the app (#537): asks the library once per run
 * of the app, after the start cleanup, and opens the save step with it (`NewPhotoScreen`), or the
 * message that it cannot be loaded. Nothing waits for this; without such a photo nothing happens.
 */
import { useEffect } from 'react';

import { appFileSaveGuard } from '../../services/files/file-save-guard';
import { takePendingPhoto } from '../../services/photos/pick-photo';
import { requestNewPhoto } from './new-photo-request';

/** `mayOffer`: the data is there, and nothing lies over the screens. */
export function usePendingPhoto(mayOffer: boolean): void {
  useEffect(() => {
    if (!mayOffer) return undefined;
    let isCurrent = true;
    const offer = async (): Promise<void> => {
      // While the library hands it over, no screen holds it yet, and a restore would drop it (#516).
      const endHold = appFileSaveGuard().holdUnsavedPhoto();
      const pending = await takePendingPhoto(() => isCurrent).finally(endHold);
      if (pending === null) return;
      try {
        // Also if the screens changed meanwhile: whoever gets the request, or drops it, removes the
        // photo's copy from the cache.
        requestNewPhoto({ roomId: null, pending });
      } catch {
        // No screen could be opened. The copy is dropped with the request, the photo is still in the
        // gallery, and the app goes on as if none was picked.
      }
    };
    void offer();
    return () => {
      isCurrent = false;
    };
  }, [mayOffer]);
}
