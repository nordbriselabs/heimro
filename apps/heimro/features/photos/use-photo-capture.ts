/**
 * The way of a photo from the picker to the save step (#294; ADR-0027 §5, §8): pick, process at
 * once, then wait for the user in the save step. The processed photo lives only in this hook's
 * state, never in a navigation parameter or a store, and goes with it. Nothing is written here; the
 * save step does that (`use-photo-save.ts`).
 */
import type { Wall } from '@nordbrise/home-core';
import { useCallback, useEffect, useRef, useState } from 'react';

import type { JpegCheckFailureKind } from '../../domain/photos/verified-jpeg';
import type { ReadyDataAccess } from '../../services/data-access/data-access';
import type {
  CapturedImage,
  PhotoProcessingResult,
  ProcessedPhoto,
} from '../../services/photos/photo-pipeline';
import type { PickedPhoto } from '../../services/photos/pick-photo';
import type { PhotoSaveRequest, PhotoSaveStart } from '../../services/photos/save-photo';
import type { SupportDiagnosis } from '../../services/support/contact-support';
import { appErrorKindOf, type PhotoCaptureFailure } from './photo-capture-message';

/** What a capture needs from the device; must be stable. */
export interface PhotoCaptureService {
  /** Opens the system's picker; never rejects. */
  readonly pick: () => Promise<PickedPhoto>;
  /** The processing phase, under the capture lock (`processCapturedPhotoOnDevice`). */
  readonly process: (image: CapturedImage) => Promise<PhotoProcessingResult>;
  readonly openSave: (request: PhotoSaveRequest, access: ReadyDataAccess) => PhotoSaveStart;
  readonly contactSupport: (diagnosis: SupportDiagnosis) => Promise<unknown>;
  /** Null where the app cannot open the storage settings (iOS). */
  readonly openStorageSettings: (() => Promise<boolean>) | null;
  /** The app errors seen in this run of the app: each offers one retry only (ADR-0027 §5). */
  readonly seenAppErrors: Set<JpegCheckFailureKind>;
}

/** Where the photo goes: the Wall, and the data access it was read from. */
export interface PhotoCaptureTarget {
  readonly wall: Wall;
  readonly access: ReadyDataAccess;
}

/** Where the capture stands. While `idle` or `picking` the user sees the page it began on. */
export type PhotoCaptureState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'picking' }
  | { readonly kind: 'processing' }
  | {
      readonly kind: 'failed';
      readonly failure: PhotoCaptureFailure;
      readonly repeated: boolean;
      readonly target: PhotoCaptureTarget;
    }
  | {
      readonly kind: 'ready';
      readonly photo: ProcessedPhoto;
      readonly target: PhotoCaptureTarget;
    };

/** A capture as the screen uses it. */
export interface PhotoCapture {
  readonly state: PhotoCaptureState;
  /** Opens the picker; does nothing while a picker is open or a photo is being processed. */
  readonly start: (target: PhotoCaptureTarget) => void;
  /** Drops the photo and goes back to the page, after a save or a discard. */
  readonly close: () => void;
}

const IDLE: PhotoCaptureState = { kind: 'idle' };

/** Call it above everything that reads the Wall again: a failed read must not drop the photo. */
export function usePhotoCapture(service: PhotoCaptureService): PhotoCapture {
  const [state, setState] = useState<PhotoCaptureState>(IDLE);
  /** The run whose result counts; null while none runs, so a second tap starts no second picker. */
  const current = useRef<symbol | null>(null);

  const close = useCallback(() => {
    current.current = null;
    setState(IDLE);
  }, []);

  useEffect(
    () => () => {
      current.current = null;
    },
    [],
  );

  const start = useCallback(
    (target: PhotoCaptureTarget) => {
      if (current.current !== null) return;
      const run = Symbol('photo capture');
      current.current = run;
      const isCurrent = (): boolean => current.current === run;
      const fail = (failure: PhotoCaptureFailure): void => {
        const appError = appErrorKindOf(failure);
        const repeated = appError !== null && service.seenAppErrors.has(appError);
        if (appError !== null) service.seenAppErrors.add(appError);
        current.current = null;
        setState({ kind: 'failed', failure, repeated, target });
      };
      const capture = async (): Promise<void> => {
        const picked = await service.pick();
        if (picked.kind !== 'picked') {
          if (!isCurrent()) return;
          return picked.kind === 'canceled' ? close() : fail(picked);
        }
        // The picker's copy lies in the cache with its EXIF and GPS, and only processing moves and
        // deletes it (ADR-0027 §8). So it runs even if the screen is gone; its result is then dropped.
        if (isCurrent()) setState({ kind: 'processing' });
        const failure = await service.process(picked.image).then(
          (result) => {
            if (!result.ok) return result.failure;
            if (isCurrent()) setState({ kind: 'ready', photo: result.photo, target });
            return null;
          },
          // The pipeline reports its failures and does not reject; whatever did can name the file.
          (): PhotoCaptureFailure => ({ kind: 'not-loaded' }),
        );
        if (failure !== null && isCurrent()) fail(failure);
      };
      setState({ kind: 'picking' });
      void capture();
    },
    [close, service],
  );

  return { state, start, close };
}
