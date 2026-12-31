/**
 * Wiring of the photo pipeline on the device (ADR-0027): `expo-image-manipulator` as the
 * converter, expo-file-system for the cache files, expo-crypto for the file names, the device's
 * clock and time zone, and the app's capture lock. The capture UI (#322) calls
 * `processCapturedPhotoOnDevice` right when the camera or picker returned.
 */
import * as Crypto from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';
import {
  ImageManipulator,
  SaveFormat,
  type ImageManipulatorContext,
  type ImageRef,
} from 'expo-image-manipulator';
import { Platform } from 'react-native';

import type { DevicePlatform, OrientationFix } from '../../domain/photos/orientation';
import type { LocalDateTime, PhotoClock } from '../../domain/photos/taken-at';
import type { PixelSize } from '../../domain/photos/target-size';
import { reportingThatNeverThrows } from '../report-safely';
import { appCaptureLock } from './capture-lock';
import {
  discardCameraPhoto,
  processCapturedPhoto,
  type CapturedImage,
  type ImageConverter,
  type PhotoProcessingResult,
  type PipelineEvent,
  type PipelineFiles,
} from './photo-pipeline';

/** JPEG quality of a stored photo (ADR-0027 §2 point 4). Part of the stored-photo rule. */
export const JPEG_QUALITY = 0.85;

/**
 * Processes a photo the camera or picker returned, on the device, as the processing phase of
 * ADR-0027 §8: under the app's capture lock, which it waits for if step 1a or another capture
 * phase holds it. The pipeline's `finally` deletes the capture's files in `photo-pipeline/` before
 * the lock is released, on success and on failure. The lock is released when this settles, so the
 * capture holds no lock while the user assigns stage and wall.
 */
export function processCapturedPhotoOnDevice(image: CapturedImage): Promise<PhotoProcessingResult> {
  return appCaptureLock().runExclusive(() =>
    processCapturedPhoto(image, {
      files: createExpoPipelineFiles(),
      converter: createExpoImageConverter(),
      platform: devicePlatform(Platform.OS),
      clock: deviceClock,
      newUuid: () => Crypto.randomUUID(),
      report: reportInDevelopment,
    }),
  );
}

/**
 * Deletes a camera shot that processing kept after `camera-photo-kept` and that the capture does
 * not want any more (#542), under the app's capture lock, so behind a processing phase or step 1a
 * that runs. Never rejects: whatever fails leaves the file to step 1a of the next start cleanup.
 */
export async function discardCameraPhotoOnDevice(image: CapturedImage): Promise<void> {
  try {
    await appCaptureLock().runExclusive(async () =>
      discardCameraPhoto(image, { files: createExpoPipelineFiles(), report: reportInDevelopment }),
    );
  } catch {
    reportInDevelopment({ kind: 'cleanup-failed', step: 'cleanup' });
  }
}

/** The pipeline's cache files over expo-file-system's `File` and `Directory`. */
export function createExpoPipelineFiles(): PipelineFiles {
  return {
    cacheDirectoryUri: Paths.cache.uri,
    createDirectory: (uri) => new Directory(uri).create({ idempotent: true }),
    // Without `overwrite`, a move refuses an existing target; the target name is fresh anyway.
    move: (fromUri, toUri) => new File(fromUri).move(new File(toUri)),
    exists: (uri) => new File(uri).exists,
    readBytes: (uri) => new File(uri).bytes(),
    // Not the native `unlink` (#577): the file can hold EXIF and GPS data and must go even if that module
    // cannot be loaded, because step 1a of the start cleanup needs it too. `delete` would also delete a
    // folder, but the pipeline asks `exists` first, which is false for one, and only names files below
    // the cache directory, so no user data could be lost.
    deleteFile: (uri) => new File(uri).delete(),
  };
}

/**
 * Adapter: `expo-image-manipulator` as the `ImageConverter`. `decode` renders once to learn the
 * size; `saveJpeg` starts from that `ImageRef`, so the source is decoded only once.
 *
 * Contexts and `ImageRef`s are native shared objects that hold full-size bitmaps; each is released
 * as soon as it is used up instead of waiting for the garbage collector. `saveJpeg` releases the
 * decoded image too, so it can be called once – the pipeline does exactly that.
 */
export function createExpoImageConverter(): ImageConverter {
  return {
    decode: async (uri) => {
      const decoded = await renderReleasingContext(uri);
      return {
        width: decoded.width,
        height: decoded.height,
        saveJpeg: async (fix: OrientationFix, target: PixelSize) => {
          try {
            const rendered = await renderReleasingContext(decoded, (context) => {
              if (fix.flipHorizontal) context.flip('horizontal');
              if (fix.rotateClockwise !== 0) context.rotate(fix.rotateClockwise);
              context.resize({ width: target.widthPx, height: target.heightPx });
            });
            try {
              const saved = await rendered.saveAsync({
                format: SaveFormat.JPEG,
                compress: JPEG_QUALITY,
              });
              return saved.uri;
            } finally {
              rendered.release();
            }
          } finally {
            decoded.release();
          }
        },
      };
    },
  };
}

/**
 * Renders `source` with the actions `transform` adds; the manipulation context is released
 * whether rendering worked or not.
 */
async function renderReleasingContext(
  source: string | ImageRef,
  transform: (context: ImageManipulatorContext) => void = () => undefined,
): Promise<ImageRef> {
  const context = ImageManipulator.manipulate(source);
  try {
    transform(context);
    return await context.renderAsync();
  } finally {
    context.release();
  }
}

/** `Platform.OS` as a `DevicePlatform`; the app is built for iOS and Android only. */
export function devicePlatform(os: string): DevicePlatform {
  return os === 'ios' ? 'ios' : 'android';
}

/** The device's clock and time zone (ADR-0027 §4). */
export const deviceClock: PhotoClock = {
  now: () => Date.now(),
  localToUtcMs: (local: LocalDateTime) =>
    new Date(
      local.year,
      local.month - 1,
      local.day,
      local.hour,
      local.minute,
      local.second,
    ).getTime(),
};

/**
 * Logs a pipeline event – kind and step, nothing else (ADR-0027 §5) – in development builds only.
 * Never throws, as `PhotoPipelineDeps.report` requires.
 */
const reportInDevelopment: (event: PipelineEvent) => void = reportingThatNeverThrows((event) => {
  if (__DEV__) console.error('Photo processing', event);
});
