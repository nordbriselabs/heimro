/**
 * The way of a photo from the picker (#294) or the camera (#295) to the save step (ADR-0027 §5, §8):
 * get the photo, process it at once, then wait for the user in the save step. The processed photo
 * lives only in this hook's state, never in a navigation parameter or a store, and goes with it.
 * Nothing is written here; the save step does that (`use-photo-save.ts`).
 */
import type { Wall } from '@nordbrise/home-core';
import { useCallback, useEffect, useRef, useState } from 'react';

import type { PhotoSource } from '../../domain/photos/orientation';
import type { JpegCheckFailureKind } from '../../domain/photos/verified-jpeg';
import type { ReadyDataAccess } from '../../services/data-access/data-access';
import type { TakenPhoto } from '../../services/photos/device-camera';
import type {
  CapturedImage,
  PhotoProcessingResult,
  ProcessedPhoto,
} from '../../services/photos/photo-pipeline';
import type { PickedPhoto } from '../../services/photos/pick-photo';
import type { PhotoSaveRequest, PhotoSaveStart } from '../../services/photos/save-photo';
import type { SupportDiagnosis } from '../../services/support/contact-support';
import { appErrorKindOf, type PhotoCaptureFailure } from './photo-capture-message';
import type { CameraService } from './use-camera-access';

/** What a capture needs from the device; must be stable. */
export interface PhotoCaptureService {
  /**
   * Opens the system's picker; never rejects. If it has to wait first, it asks `isCurrent` right
   * before it opens, and answers `canceled` without opening once the run does not count any more (#540).
   */
  readonly pick: (isCurrent: () => boolean) => Promise<PickedPhoto>;
  readonly camera: CameraService;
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
  | {
      readonly kind: 'camera';
      readonly target: PhotoCaptureTarget;
      /** `interrupted`: the camera went away during the last shot, and no photo has come yet. */
      readonly shot: 'none' | 'running' | 'interrupted';
    }
  | { readonly kind: 'processing' }
  | {
      readonly kind: 'failed';
      readonly source: PhotoSource;
      readonly failure: PhotoCaptureFailure;
      readonly repeated: boolean;
      readonly target: PhotoCaptureTarget;
    }
  | {
      readonly kind: 'ready';
      readonly photo: ProcessedPhoto;
      readonly target: PhotoCaptureTarget;
    };

/** A capture as the screen uses it. All functions are stable. */
export interface PhotoCapture {
  readonly state: PhotoCaptureState;
  /**
   * Opens the picker, also instead of the camera; does nothing while a picker is open or a photo is
   * being processed.
   */
  readonly start: (target: PhotoCaptureTarget) => void;
  /** Opens the camera; does nothing while a picker is open or a photo is being processed. */
  readonly openCamera: (target: PhotoCaptureTarget) => void;
  /** Runs one shot of the open camera; does nothing while another one runs. */
  readonly shoot: (takePhoto: () => Promise<TakenPhoto>) => void;
  /**
   * The camera goes away. A shot that runs may then never end, so it does not block the next one. Its
   * photo is still used if it comes before the user starts a new shot.
   */
  readonly interruptShot: () => void;
  /** The open camera could not be started, or failed later; a shot without a photo is then lost. */
  readonly cameraFailed: () => void;
  /** Drops the photo and goes back to the page, after a save or a discard. */
  readonly close: () => void;
}

/** One way to a photo. */
interface Run {
  readonly target: PhotoCaptureTarget;
  /** Null from the moment the run has its photo, and always for the picker. */
  camera: {
    /** The shot started last, the only one whose photo counts; an interruption does not clear it. */
    readonly lastShot: symbol | null;
    /** Whether that shot runs and was not interrupted. */
    readonly isShooting: boolean;
  } | null;
}

const IDLE: PhotoCaptureState = { kind: 'idle' };

/** Call it above everything that reads the Wall again: a failed read must not drop the photo. */
export function usePhotoCapture(service: PhotoCaptureService): PhotoCapture {
  const [state, setState] = useState<PhotoCaptureState>(IDLE);
  /** The run whose result counts; null while none runs, so a second tap starts no second picker. */
  const current = useRef<Run | null>(null);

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

  const fail = useCallback(
    (target: PhotoCaptureTarget, source: PhotoSource, failure: PhotoCaptureFailure): void => {
      const appError = appErrorKindOf(failure);
      const repeated = appError !== null && service.seenAppErrors.has(appError);
      if (appError !== null) service.seenAppErrors.add(appError);
      current.current = null;
      setState({ kind: 'failed', source, failure, repeated, target });
    },
    [service],
  );

  /**
   * Processes a photo the picker or the camera handed over. Its file lies in the cache with its EXIF,
   * and only processing moves and deletes it (ADR-0027 §8). So it runs even if the photo is not wanted
   * any more; its result is then dropped.
   */
  const process = useCallback(
    async (run: Run, image: CapturedImage, isWanted: boolean): Promise<void> => {
      const isCurrent = (): boolean => isWanted && current.current === run;
      const { target } = run;
      if (isCurrent()) setState({ kind: 'processing' });
      const failure = await service.process(image).then(
        (result) => {
          if (!result.ok) return result.failure;
          if (isCurrent()) setState({ kind: 'ready', photo: result.photo, target });
          return null;
        },
        // The pipeline reports its failures and does not reject; whatever did can name the file.
        (): PhotoCaptureFailure =>
          image.source === 'camera' ? { kind: 'not-taken' } : { kind: 'not-loaded' },
      );
      if (failure !== null && isCurrent()) fail(target, image.source, failure);
    },
    [fail, service],
  );

  const start = useCallback(
    (target: PhotoCaptureTarget) => {
      // An open camera without a photo gives way: its page offers the gallery.
      if (current.current !== null && current.current.camera === null) return;
      const run: Run = { target, camera: null };
      current.current = run;
      const pick = async (): Promise<void> => {
        const picked = await service.pick(() => current.current === run);
        if (picked.kind === 'picked') return process(run, picked.image, true);
        if (current.current !== run) return;
        return picked.kind === 'canceled' ? close() : fail(target, 'gallery', picked);
      };
      setState({ kind: 'picking' });
      void pick();
    },
    [close, fail, process, service],
  );

  const openCamera = useCallback((target: PhotoCaptureTarget) => {
    if (current.current !== null) return;
    current.current = { target, camera: { lastShot: null, isShooting: false } };
    setState({ kind: 'camera', target, shot: 'none' });
  }, []);

  const shoot = useCallback(
    (takePhoto: () => Promise<TakenPhoto>) => {
      const run = current.current;
      if (run === null || run.camera === null || run.camera.isShooting) return;
      const { target } = run;
      const shot = Symbol('shot');
      run.camera = { lastShot: shot, isShooting: true };
      setState({ kind: 'camera', target, shot: 'running' });
      void takePhoto().then((taken) => {
        // The save step shows no picture, so an older photo must never take the place of a new shot.
        const counts = current.current === run && run.camera?.lastShot === shot;
        if (taken.kind === 'taken') {
          if (counts) run.camera = null;
          return process(run, taken.image, counts);
        }
        // After an interruption the user already knows.
        if (counts && run.camera?.isShooting === true) fail(target, 'camera', taken);
      });
    },
    [fail, process],
  );

  const interruptShot = useCallback(() => {
    const run = current.current;
    if (run === null || run.camera === null || !run.camera.isShooting) return;
    run.camera = { ...run.camera, isShooting: false };
    setState({ kind: 'camera', target: run.target, shot: 'interrupted' });
  }, []);

  const cameraFailed = useCallback(() => {
    const run = current.current;
    if (run === null || run.camera === null) return;
    // The run ends here, so the photo of a shot that has not ended is not used any more.
    const isShotLost = run.camera.lastShot !== null;
    fail(run.target, 'camera', { kind: isShotLost ? 'shot-lost' : 'camera-unavailable' });
  }, [fail]);

  return { state, start, openCamera, shoot, interruptShot, cameraFailed, close };
}
