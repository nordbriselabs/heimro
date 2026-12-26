/**
 * Picking one photo from the gallery with the system's picker (ADR-0027 §1, ADR-0037 §3): no
 * permission is asked for, and the picker returns the original, which only the photo pipeline reads.
 */
import {
  launchImageLibraryAsync,
  UIImagePickerPreferredAssetRepresentationMode,
} from 'expo-image-picker';

import { startCleanupEnded } from '../backup/start-cleanup';
import type { CapturedImage } from './photo-pipeline';

/** The outcome of the picker. */
export type PickedPhoto =
  | { readonly kind: 'picked'; readonly image: CapturedImage }
  /** The user closed the picker without a photo. */
  | { readonly kind: 'canceled' }
  /**
   * The picker could not hand the photo over, for example one that lies only in the cloud while the
   * device is offline (ADR-0037, consequences). Its error is dropped: it can name the file.
   */
  | { readonly kind: 'not-loaded' };

/**
 * Opens the system's picker for one image, once the start cleanup has ended or was skipped: its step
 * 1a empties `<cache>/ImagePicker/`, where the library copies the photo without the capture lock
 * (ADR-0027, addendum on #536). Never rejects.
 *
 * `isCurrent` is asked once, after that wait and right before the picker opens: the user may have
 * left the page meanwhile, and a picker above another screen would take a photo only to drop it
 * (#540). Then nothing opens and the outcome is `canceled`. Once the picker is open it is not asked
 * again: a picked photo is always handed over, since only processing removes its copy from the cache
 * (ADR-0027 §8).
 */
export async function pickPhotoFromGallery(isCurrent: () => boolean): Promise<PickedPhoto> {
  await startCleanupEnded();
  if (!isCurrent()) return { kind: 'canceled' };
  try {
    const result = await launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsEditing: false,
      quality: 1,
      exif: true,
      legacy: false,
      preferredAssetRepresentationMode: UIImagePickerPreferredAssetRepresentationMode.Current,
    });
    if (result.canceled) return { kind: 'canceled' };
    const [asset] = result.assets;
    if (asset === undefined) return { kind: 'not-loaded' };
    const { uri, mimeType, exif } = asset;
    return { kind: 'picked', image: { source: 'gallery', uri, mimeType, exif } };
  } catch {
    return { kind: 'not-loaded' };
  }
}
