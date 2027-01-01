/**
 * The way of a photo from the picker (#294) or the camera (#295) to the save step (ADR-0027 §5, §8):
 * get the photo, process it at once, then wait for the user in the save step. The processed photo
 * lives only in this hook's state, never in a navigation parameter or a store, and goes with it.
 * Nothing is written here; the save step does that (`use-photo-save.ts`). A camera shot that could
 * not be moved into the pipeline stays in the cache for "Erneut versuchen" while the user stays in
 * the capture, and is deleted when the capture goes on without it or ends (#542).
 *
 * A photo of a wall and one of a document (#476) take the same way; `Target` is what the page needs
 * to know in its save step. It lives in this hook's state as well.
 */
import type { Wall } from '@nordbrise/home-core';
import { useCallback, useEffect, useRef, useState } from 'react';

import type { PhotoSource } from '../../domain/photos/orientation';
import type { JpegCheckFailureKind } from '../../domain/photos/verified-jpeg';
import type { ReadyDataAccess } from '../../services/data-access/data-access';
import { appFileSaveGuard } from '../../services/files/file-save-guard';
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

/** What a capture needs from the device, whatever the photo is for; must be stable. */
export interface PhotoCaptureDevice {
  /**
   * Opens the system's picker; never rejects. If it has to wait first, it asks `isCurrent` right
   * before it opens, and answers `canceled` without opening once the run does not count any more (#540).
   */
  readonly pick: (isCurrent: () => boolean) => Promise<PickedPhoto>;
  readonly camera: CameraService;
  /** The processing phase, under the capture lock (`processCapturedPhotoOnDevice`). */
  readonly process: (image: CapturedImage) => Promise<PhotoProcessingResult>;
  /**
   * Deletes a camera shot that `process` kept in the cache (`camera-photo-kept`) or may have left
   * there, and that the capture does not want any more (`discardCameraPhotoOnDevice`). Never rejects.
   */
  readonly discard: (image: CapturedImage) => Promise<void>;
  readonly contactSupport: (diagnosis: SupportDiagnosis) => Promise<unknown>;
  /** Null where the app cannot open the storage settings (iOS). */
  readonly openStorageSettings: (() => Promise<boolean>) | null;
  /** The app errors seen in this run of the app: each offers one retry only (ADR-0027 §5). */
  readonly seenAppErrors: Set<JpegCheckFailureKind>;
}

/** What a new wall photo needs from the device; must be stable. */
export interface PhotoCaptureService extends PhotoCaptureDevice {
  readonly openSave: (request: PhotoSaveRequest, access: ReadyDataAccess) => PhotoSaveStart;
}

/** Where a wall photo goes: the Wall, and the data access it was read from. */
export interface WallPhotoTarget {
  readonly wall: Wall;
  readonly access: ReadyDataAccess;
}

/** Where the capture stands. While `idle` or `picking` the user sees the page it began on. */
export type PhotoCaptureState<Target> =
  | { readonly kind: 'idle' }
  | { readonly kind: 'picking' }
  | {
      readonly kind: 'camera';
      readonly target: Target;
      /** `interrupted`: the camera went away during the last shot, and no photo has come yet. */
      readonly shot: 'none' | 'running' | 'interrupted';
    }
  | { readonly kind: 'processing' }
  | {
      readonly kind: 'failed';
      readonly source: PhotoSource;
      readonly failure: PhotoCaptureFailure;
      readonly repeated: boolean;
      readonly target: Target;
    }
  | {
      readonly kind: 'ready';
      readonly source: PhotoSource;
      readonly photo: ProcessedPhoto;
      readonly target: Target;
    };

/** A capture as the screen uses it. All functions are stable. */
export interface PhotoCapture<Target> {
  readonly state: PhotoCaptureState<Target>;
  /**
   * Opens the picker, also instead of the camera; does nothing while a picker is open or a photo is
   * being processed.
   */
  readonly start: (target: Target) => void;
  /**
   * Goes on with a photo that the picker handed over before this capture began (#537), as `start` does
   * with its own. Call it before anything else.
   */
  readonly startWith: (target: Target, picked: PickedPhoto) => void;
  /** Opens the camera; does nothing while a picker is open or a photo is being processed. */
  readonly openCamera: (target: Target) => void;
  /** Runs one shot of the open camera; does nothing while another one runs. */
  readonly shoot: (takePhoto: () => Promise<TakenPhoto>) => void;
  /**
   * The camera goes away. A shot that runs may then never end, so it does not block the next one. Its
   * photo is still used if it comes before the user starts a new shot.
   */
  readonly interruptShot: () => void;
  /** The open camera could not be started, or failed later; a shot without a photo is then lost. */
  readonly cameraFailed: () => void;
  /**
   * Processes the camera shot again that a `camera-photo-kept` failure left in the cache, from the
   * same file; does nothing without one. The shot is deleted when this works, and by `close`, `start`
   * and `openCamera`, which go on without it, so at most one is ever kept (#542).
   */
  readonly retry: () => void;
  /** Drops the photo, a kept camera shot included, and goes back to the page. */
  readonly close: () => void;
}

/** A camera shot that is kept for another try, and where its photo goes. */
interface KeptShot<Target> {
  /** As the camera returned it, with the `takenAt` of the failed try. */
  readonly image: CapturedImage;
  readonly target: Target;
}

/** One way to a photo. */
interface Run<Target> {
  readonly target: Target;
  /** Null from the moment the run has its photo, and always for the picker. */
  camera: {
    /** The shot started last, the only one whose photo counts; an interruption does not clear it. */
    readonly lastShot: symbol | null;
    /** Whether that shot runs and was not interrupted. */
    readonly isShooting: boolean;
  } | null;
}

const IDLE = { kind: 'idle' } as const;

/**
 * Whether a photo is there that is not saved yet, or can still come: a restore would build this screen
 * anew and drop it without a word, so none may start (#516).
 */
function holdsPhoto(state: PhotoCaptureState<unknown>): boolean {
  switch (state.kind) {
    case 'idle':
      return false;
    case 'camera':
      return state.shot !== 'none';
    case 'failed':
      return state.failure.kind === 'camera-photo-kept';
    case 'picking':
    case 'processing':
    case 'ready':
      return true;
  }
}

/** Call it above everything that reads its page again: a failed read must not drop the photo. */
export function usePhotoCapture<Target>(service: PhotoCaptureDevice): PhotoCapture<Target> {
  const [state, setState] = useState<PhotoCaptureState<Target>>(IDLE);
  const isPhotoHeld = holdsPhoto(state);
  useEffect(() => (isPhotoHeld ? appFileSaveGuard().holdUnsavedPhoto() : undefined), [isPhotoHeld]);
  /** The run whose result counts; null while none runs, so a second tap starts no second picker. */
  const current = useRef<Run<Target> | null>(null);

  /** The camera shot a failed move left in the cache, for "Erneut versuchen" (#542); at most one. */
  const kept = useRef<KeptShot<Target> | null>(null);

  /** Deletes the kept shot: nothing offers it again once the capture goes on without it. */
  const dropKept = useCallback(() => {
    const shot = kept.current;
    kept.current = null;
    if (shot !== null) void service.discard(shot.image);
  }, [service]);

  const close = useCallback(() => {
    dropKept();
    current.current = null;
    setState(IDLE);
  }, [dropKept]);

  useEffect(
    () => () => {
      current.current = null;
      dropKept();
    },
    [dropKept],
  );

  const fail = useCallback(
    (target: Target, source: PhotoSource, failure: PhotoCaptureFailure): void => {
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
   * any more; its result is then dropped. A camera shot that processing left in the cache is kept for
   * another try only while it is wanted, and deleted at once otherwise (#542).
   */
  const process = useCallback(
    async (run: Run<Target>, image: CapturedImage, isWanted: boolean): Promise<void> => {
      const isCurrent = (): boolean => isWanted && current.current === run;
      const { target } = run;
      if (isCurrent()) setState({ kind: 'processing' });
      const failure = await service.process(image).then(
        (result) => {
          if (!result.ok) return result.failure;
          if (isCurrent()) {
            setState({ kind: 'ready', source: image.source, photo: result.photo, target });
          }
          return null;
        },
        // The pipeline reports its failures and does not reject; whatever did can name the file.
        (): PhotoCaptureFailure => {
          if (image.source !== 'camera') return { kind: 'not-loaded' };
          // Nothing tells where the shot is now, so it is not promised and must not stay.
          void service.discard(image);
          return { kind: 'not-taken' };
        },
      );
      if (failure === null) return;
      if (failure.kind === 'camera-photo-kept') {
        if (!isCurrent()) {
          void service.discard(image);
          return;
        }
        kept.current = { image: { ...image, takenAt: failure.takenAt }, target };
      }
      if (isCurrent()) fail(target, image.source, failure);
    },
    [fail, service],
  );

  const retry = useCallback(() => {
    const shot = kept.current;
    if (shot === null || current.current !== null) return;
    // From here on the run owns the file: it ends processed, kept again or deleted.
    kept.current = null;
    const run: Run<Target> = { target: shot.target, camera: null };
    current.current = run;
    void process(run, shot.image, true);
  }, [process]);

  /** Goes on with what the picker answered. */
  const goOn = useCallback(
    async (run: Run<Target>, picked: PickedPhoto): Promise<void> => {
      if (picked.kind === 'picked') return process(run, picked.image, true);
      if (current.current !== run) return;
      return picked.kind === 'canceled' ? close() : fail(run.target, 'gallery', picked);
    },
    [close, fail, process],
  );

  const start = useCallback(
    (target: Target) => {
      // An open camera without a photo gives way: its page offers the gallery.
      if (current.current !== null && current.current.camera === null) return;
      dropKept();
      const run: Run<Target> = { target, camera: null };
      current.current = run;
      setState({ kind: 'picking' });
      void service.pick(() => current.current === run).then((picked) => goOn(run, picked));
    },
    [dropKept, goOn, service],
  );

  const startWith = useCallback(
    (target: Target, picked: PickedPhoto) => {
      const run: Run<Target> = { target, camera: null };
      current.current = run;
      void goOn(run, picked);
    },
    [goOn],
  );

  const openCamera = useCallback(
    (target: Target) => {
      if (current.current !== null) return;
      dropKept();
      current.current = { target, camera: { lastShot: null, isShooting: false } };
      setState({ kind: 'camera', target, shot: 'none' });
    },
    [dropKept],
  );

  const shoot = useCallback(
    (takePhoto: () => Promise<TakenPhoto>) => {
      const run = current.current;
      if (run === null || run.camera === null || run.camera.isShooting) return;
      const { target } = run;
      const shot = Symbol('shot');
      run.camera = { lastShot: shot, isShooting: true };
      setState({ kind: 'camera', target, shot: 'running' });
      void takePhoto().then((taken) => {
        // An older photo must never take the place of a new shot. The save step of a wall photo shows a
        // picture only on a screen that a pending photo opened (#706), so mostly nobody would notice.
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

  return { state, start, startWith, openCamera, shoot, interruptShot, cameraFailed, retry, close };
}
