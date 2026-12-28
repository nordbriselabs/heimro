/**
 * The message of a photo that could not be taken, loaded or processed (ADR-0027 §5, ADR-0037): what
 * happened, what was wrong and what now. Decided by the failure's kind and by where the photo came
 * from, so no message can hold a path, a MIME type or an error text.
 */
import type { ParseKeys, TFunction } from 'i18next';

import type { PhotoSource } from '../../domain/photos/orientation';
import type { JpegCheckFailureKind } from '../../domain/photos/verified-jpeg';
import type { PhotoProcessingFailure } from '../../services/photos/photo-pipeline';

/**
 * Why there is no processed photo: the pipeline's failures, the picked photo was never loaded, the
 * shot gave no photo, the camera did not start, or it failed before the photo of a shot came.
 */
export type PhotoCaptureFailure =
  | PhotoProcessingFailure
  | { readonly kind: 'not-loaded' | 'not-taken' | 'camera-unavailable' | 'shot-lost' };

/**
 * A button besides "Abbrechen". `pick` opens the picker and `camera` the camera, each also again;
 * `process-again` processes the camera shot that is kept in the cache once more (#542);
 * `manage-storage` opens the device's storage settings, and `report` the support draft for `kind`.
 */
export type PhotoCaptureAction = 'pick' | 'camera' | 'process-again' | 'manage-storage' | 'report';

/** One button, ready to show. */
interface PhotoCaptureButton {
  readonly action: PhotoCaptureAction;
  readonly label: string;
}

/** The message of one failure, ready to show. */
export interface PhotoCaptureMessage {
  readonly title: string;
  readonly message: string;
  readonly actions: readonly PhotoCaptureButton[];
}

/** What the user takes the photo of; the texts that name it differ. */
export type PhotoSubject = 'wall' | 'document';

/** What the message depends on besides the failure. */
export interface PhotoCaptureMessageDeps {
  readonly t: TFunction;
  readonly subject: PhotoSubject;
  /** Where the photo came from: a retry goes there again. */
  readonly source: PhotoSource;
  /** Whether this kind has occurred before in this run of the app. */
  readonly repeated: boolean;
  /** Whether the app can open the device's storage settings (Android only). */
  readonly canManageStorage: boolean;
}

type PhotoCaptureKey = Extract<ParseKeys, `photoCapture.${string}`>;

/**
 * The text of `cache-io`. After it the camera's shot is deleted, so its text says to take the photo
 * again, while a picked photo is still in the gallery and is tried again.
 */
const CACHE_IO_TEXT = {
  gallery: { settings: 'photoCapture.cacheIo', noSettings: 'photoCapture.cacheIoNoSettings' },
  camera: {
    settings: 'photoCapture.cacheIoCamera',
    noSettings: 'photoCapture.cacheIoCameraNoSettings',
  },
} as const satisfies Record<PhotoSource, Record<'settings' | 'noSettings', PhotoCaptureKey>>;

/** The texts that say what to take with the camera instead. */
const SUBJECT_TEXTS = {
  wall: {
    unsupportedFormat: 'photoCapture.unsupportedFormat',
    decodeFailed: 'photoCapture.decodeFailed',
  },
  document: {
    unsupportedFormat: 'photoCapture.unsupportedFormatDocument',
    decodeFailed: 'photoCapture.decodeFailedDocument',
  },
} as const satisfies Record<
  PhotoSubject,
  Record<'unsupportedFormat' | 'decodeFailed', PhotoCaptureKey>
>;

/** Whether `failure` is a fault of the app or the platform, not of the photo; then its kind. */
export function appErrorKindOf(failure: PhotoCaptureFailure): JpegCheckFailureKind | null {
  switch (failure.kind) {
    case 'refused-structure':
    case 'orientation-not-applied':
    case 'verification-failed':
      return failure.kind;
    default:
      return null;
  }
}

/** Maps a failure to its message and buttons. */
export function photoCaptureFailureMessage(
  failure: PhotoCaptureFailure,
  { t, subject, source, repeated, canManageStorage }: PhotoCaptureMessageDeps,
): PhotoCaptureMessage {
  const button = (action: PhotoCaptureAction, label: PhotoCaptureKey): PhotoCaptureButton => ({
    action,
    label: t(label),
  });
  const takeAgain = button('camera', 'photoCapture.action.takeAgain');
  const useCamera = button('camera', 'photoCapture.action.useCamera');
  const chooseAnother = button('pick', 'photoCapture.action.chooseAnother');
  // The shot itself is gone, so a retry of a camera photo is a new shot.
  const retry = source === 'camera' ? takeAgain : button('pick', 'photoCapture.action.retry');
  const manageStorage = canManageStorage
    ? [button('manage-storage', 'photoCapture.action.manageStorage')]
    : [];
  switch (failure.kind) {
    case 'not-loaded':
      return {
        title: t('photoCapture.notLoadedTitle'),
        message: t('photoCapture.notLoaded'),
        actions: [retry],
      };
    case 'not-taken':
      return {
        title: t('photoCapture.notTakenTitle'),
        message: t('photoCapture.notTaken'),
        actions: [takeAgain],
      };
    case 'camera-unavailable':
      return {
        title: t('photoCapture.cameraUnavailableTitle'),
        message: t('photoCapture.cameraUnavailable'),
        actions: [
          button('camera', 'photoCapture.action.retry'),
          button('pick', 'photoCapture.action.useGallery'),
        ],
      };
    case 'shot-lost':
      return {
        title: t('photoCapture.notTakenTitle'),
        message: t('photoCapture.shotLost'),
        actions: [takeAgain, button('pick', 'photoCapture.action.useGallery')],
      };
    case 'unsupported-format':
      return {
        title: t('photoCapture.notOpenedTitle'),
        message: t(SUBJECT_TEXTS[subject].unsupportedFormat),
        actions: [useCamera, chooseAnother],
      };
    case 'decode-failed':
      return source === 'camera'
        ? {
            title: t('photoCapture.notOpenedTitle'),
            message: t('photoCapture.decodeFailedCamera'),
            actions: [takeAgain],
          }
        : {
            title: t('photoCapture.notOpenedTitle'),
            message: t(SUBJECT_TEXTS[subject].decodeFailed),
            actions: [chooseAnother, useCamera],
          };
    case 'cache-io':
      return {
        title: t('photoCapture.notProcessedTitle'),
        // Without a button, the text names where the storage settings are (iOS).
        message: t(CACHE_IO_TEXT[source][canManageStorage ? 'settings' : 'noSettings']),
        actions: [...manageStorage, retry],
      };
    case 'camera-photo-kept':
      return {
        title: t('photoCapture.photoKeptTitle'),
        message: t(
          canManageStorage ? 'photoCapture.photoKept' : 'photoCapture.photoKeptNoSettings',
        ),
        // The shot is still in the cache: the retry processes that file, a new shot discards it.
        actions: [
          ...manageStorage,
          button('process-again', 'photoCapture.action.retry'),
          takeAgain,
        ],
      };
    case 'refused-structure':
    case 'orientation-not-applied':
    case 'verification-failed': {
      const report = button('report', 'photoCapture.action.report');
      const first = source === 'camera' ? 'photoCapture.appErrorCamera' : 'photoCapture.appError';
      return {
        title: t('photoCapture.notProcessedTitle'),
        message: t(repeated ? 'photoCapture.appErrorRepeated' : first),
        // It can repeat for every photo, so trying again is offered once (ADR-0027 §5).
        actions: repeated ? [report] : [retry, report],
      };
    }
  }
}
