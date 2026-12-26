/**
 * The message of a photo that could not be loaded or processed (ADR-0027 §5, ADR-0037): what
 * happened, what was wrong and what now. Decided by the failure's kind only, so no message can hold
 * a path, a MIME type or an error text. The buttons to the camera come with the camera (#295).
 */
import type { ParseKeys, TFunction } from 'i18next';

import type { JpegCheckFailureKind } from '../../domain/photos/verified-jpeg';
import type { PhotoProcessingFailure } from '../../services/photos/photo-pipeline';

/** Why there is no processed photo: the pipeline's failures, or the photo was never loaded. */
export type PhotoCaptureFailure = PhotoProcessingFailure | { readonly kind: 'not-loaded' };

/**
 * A button besides "Abbrechen". `pick-again` opens the picker again; `manage-storage` opens the
 * device's storage settings, and `report` the support draft for `kind`.
 */
export type PhotoCaptureAction = 'pick-again' | 'manage-storage' | 'report';

/** The message of one failure, ready to show. */
export interface PhotoCaptureMessage {
  readonly title: string;
  readonly message: string;
  readonly actions: readonly { readonly action: PhotoCaptureAction; readonly label: string }[];
}

/** What the message depends on besides the failure. */
export interface PhotoCaptureMessageDeps {
  readonly t: TFunction;
  /** Whether this kind has occurred before in this run of the app. */
  readonly repeated: boolean;
  /** Whether the app can open the device's storage settings (Android only). */
  readonly canManageStorage: boolean;
}

type PhotoCaptureKey = Extract<ParseKeys, `photoCapture.${string}`>;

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
  { t, repeated, canManageStorage }: PhotoCaptureMessageDeps,
): PhotoCaptureMessage {
  const pickAgain = (label: PhotoCaptureKey) =>
    ({ action: 'pick-again', label: t(label) }) as const;
  switch (failure.kind) {
    case 'not-loaded':
      return {
        title: t('photoCapture.notLoadedTitle'),
        message: t('photoCapture.notLoaded'),
        actions: [pickAgain('photoCapture.action.retry')],
      };
    case 'unsupported-format':
      return {
        title: t('photoCapture.notOpenedTitle'),
        message: t('photoCapture.unsupportedFormat'),
        actions: [pickAgain('photoCapture.action.chooseAnother')],
      };
    case 'decode-failed':
      return {
        title: t('photoCapture.notOpenedTitle'),
        message: t('photoCapture.decodeFailed'),
        actions: [pickAgain('photoCapture.action.chooseAnother')],
      };
    case 'cache-io':
      return {
        title: t('photoCapture.notProcessedTitle'),
        // Without a button, the text names where the storage settings are (iOS).
        message: t(canManageStorage ? 'photoCapture.cacheIo' : 'photoCapture.cacheIoNoSettings'),
        actions: [
          ...(canManageStorage
            ? [
                {
                  action: 'manage-storage',
                  label: t('photoCapture.action.manageStorage'),
                } as const,
              ]
            : []),
          pickAgain('photoCapture.action.retry'),
        ],
      };
    case 'refused-structure':
    case 'orientation-not-applied':
    case 'verification-failed': {
      const report = { action: 'report', label: t('photoCapture.action.report') } as const;
      return {
        title: t('photoCapture.notProcessedTitle'),
        message: t(repeated ? 'photoCapture.appErrorRepeated' : 'photoCapture.appError'),
        // It can repeat for every photo, so trying again is offered once (ADR-0027 §5).
        actions: repeated ? [report] : [pickAgain('photoCapture.action.retry'), report],
      };
    }
  }
}
