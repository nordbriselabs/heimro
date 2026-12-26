/**
 * The device's camera for a new photo (#295; ADR-0027 §1, ADR-0037 §3): its permission, the page of
 * the system settings where the user can change it, and one shot. The preview is `CameraView` in
 * `features/photos/camera-step.tsx`. Nothing here rejects, and no error of the library gets through:
 * it can name a file.
 */
import { Camera, type CameraView, type PermissionResponse } from 'expo-camera';
import { Linking } from 'react-native';

import type { CapturedImage } from './photo-pipeline';

/** `askable`: not granted, and the system would still ask the user. `denied`: it would not. */
export type CameraPermission = 'granted' | 'askable' | 'denied';

/** The outcome of one shot. */
export type TakenPhoto =
  { readonly kind: 'taken'; readonly image: CapturedImage } | { readonly kind: 'not-taken' };

/** The permission as it is now; never asks the user. */
export function readCameraPermission(): Promise<CameraPermission> {
  return permissionOf(() => Camera.getCameraPermissionsAsync());
}

/** Asks the user for the camera. Only call it when the user opens the camera, never before. */
export function requestCameraPermission(): Promise<CameraPermission> {
  return permissionOf(() => Camera.requestCameraPermissionsAsync());
}

/** An error counts as denied: the camera cannot be used, and the gallery is the way out. */
async function permissionOf(ask: () => Promise<PermissionResponse>): Promise<CameraPermission> {
  try {
    const { granted, canAskAgain } = await ask();
    if (granted) return 'granted';
    return canAskAgain ? 'askable' : 'denied';
  } catch {
    return 'denied';
  }
}

/**
 * Opens Heimro's own page of the system settings; resolves with whether it opened. It is the only
 * page with the camera permission. On Android it can also delete the app's data, so the text next to
 * the button warns of that, and `storage-settings.ts` never opens it.
 */
export async function openAppSettings(): Promise<boolean> {
  try {
    await Linking.openSettings();
    return true;
  } catch {
    return false;
  }
}

/**
 * Takes one photo with the options of ADR-0027 §1. Call it only after the preview said that it is
 * ready: before that, Android never answers. It may never answer either if the preview goes away
 * during the shot, so no caller may wait for the end.
 */
export async function takePhoto(camera: Pick<CameraView, 'takePictureAsync'>): Promise<TakenPhoto> {
  try {
    // Against its type, undefined if the native view is gone.
    const picture: { readonly uri: string; readonly exif?: unknown } | undefined =
      await camera.takePictureAsync({ quality: 1, exif: true, skipProcessing: false });
    if (picture === undefined) return { kind: 'not-taken' };
    const { uri, exif } = picture;
    return { kind: 'taken', image: { source: 'camera', uri, exif } };
  } catch {
    return { kind: 'not-taken' };
  }
}
