/**
 * Picking one photo from the gallery with the system's picker (ADR-0027 §1, ADR-0037 §3): no
 * permission is asked for, and the picker returns the original, which only the photo pipeline reads.
 * Also what is left of a picker that was open when Android ended the app or its activity (#537).
 */
import {
  getPendingResultAsync,
  launchImageLibraryAsync,
  UIImagePickerPreferredAssetRepresentationMode,
  type ImagePickerResult,
} from 'expo-image-picker';
import { Platform } from 'react-native';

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

/** A photo from before Android ended the app, or that it cannot be loaded any more. */
export type PendingPhoto = Exclude<PickedPhoto, { readonly kind: 'canceled' }>;

/** What this run of the app knows about the picker. */
interface PickerState {
  /** The calls of the picker that have not answered. */
  readonly unanswered: Set<symbol>;
  /** Whether the library was asked for a pending photo. */
  isPendingAsked: boolean;
}

declare global {
  /** The state of the photo picker in this JavaScript runtime; see `pick-photo.ts`. */
  var __nordbriseHeimroPhotoPicker: PickerState | undefined;
}

/** In `globalThis`, because Fast Refresh re-runs modules. A new Android activity keeps it too. */
const pickerState = (): PickerState =>
  (globalThis.__nordbriseHeimroPhotoPicker ??= { unanswered: new Set(), isPendingAsked: false });

/**
 * Opens the system's picker for one image, once the start cleanup has ended or was skipped: its step
 * 1a empties `<cache>/ImagePicker/`, where the library copies the photo without the capture lock
 * (ADR-0027, addendum on #536). Never rejects.
 *
 * `isCurrent` is asked after that wait and right before the picker opens: the user may have left the
 * page meanwhile, and a picker above another screen would take a photo only to drop it (#540). Then
 * nothing opens and the outcome is `canceled`. Once the picker is open it is not asked again: a
 * picked photo is always handed over, since only processing removes its copy from the cache
 * (ADR-0027 §8).
 *
 * If Android ended only the activity below an open picker, that call never answers, and the library
 * (58.0.10) refuses the next one as `canceled` at once, which frees the picker again. So after a
 * refusal while an earlier call has no answer, the picker is opened a second time (#537).
 */
export async function pickPhotoFromGallery(isCurrent: () => boolean): Promise<PickedPhoto> {
  await startCleanupEnded();
  if (!isCurrent()) return { kind: 'canceled' };
  const { unanswered } = pickerState();
  const earlier = [...unanswered];
  const picked = await openPicker();
  if (Platform.OS !== 'android' || picked.kind !== 'canceled') return picked;
  if (!earlier.some((call) => unanswered.has(call))) return picked;
  // The refusal happens once, so a picker that the user closes later must stay closed.
  for (const call of earlier) unanswered.delete(call);
  return isCurrent() ? openPicker() : picked;
}

/**
 * The photo the user picked before Android ended the app, or null; at most one per run of the app.
 * Null without asking on iOS, where the picker ends with the app, and if `isCurrent` says so after the
 * wait: the next call then asks. It waits for the start cleanup like `pickPhotoFromGallery`, because
 * the library copies the photo only now. Never rejects.
 *
 * A photo it returns must be processed: only that removes its copy from the cache (ADR-0027 §8).
 */
export async function takePendingPhoto(isCurrent: () => boolean): Promise<PendingPhoto | null> {
  if (Platform.OS !== 'android') return null;
  await startCleanupEnded();
  const state = pickerState();
  if (state.isPendingAsked || !isCurrent()) return null;
  state.isPendingAsked = true;
  try {
    const result = await getPendingResultAsync();
    if (result === null) return null;
    // The library's own error result; its text can name the file.
    if (!('canceled' in result)) return { kind: 'not-loaded' };
    const picked = pickedPhotoOf(result);
    return picked.kind === 'canceled' ? null : picked;
  } catch {
    // Without a pending photo the library answers null, so there was one.
    return { kind: 'not-loaded' };
  }
}

/** One call of the picker. Never rejects. */
async function openPicker(): Promise<PickedPhoto> {
  const { unanswered } = pickerState();
  const call = Symbol('picker');
  unanswered.add(call);
  try {
    return pickedPhotoOf(
      await launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsEditing: false,
        quality: 1,
        exif: true,
        legacy: false,
        preferredAssetRepresentationMode: UIImagePickerPreferredAssetRepresentationMode.Current,
      }),
    );
  } catch {
    return { kind: 'not-loaded' };
  } finally {
    unanswered.delete(call);
  }
}

/** Only what the pipeline reads of the library's result. */
function pickedPhotoOf(result: ImagePickerResult): PickedPhoto {
  if (result.canceled) return { kind: 'canceled' };
  const [asset] = result.assets;
  if (asset === undefined) return { kind: 'not-loaded' };
  const { uri, mimeType, exif } = asset;
  return { kind: 'picked', image: { source: 'gallery', uri, mimeType, exif } };
}
