/**
 * The processing phase of a capture (ADR-0027 §2, §5, §8): from the file the camera or picker
 * returned to a `VerifiedJpeg` in memory, with `taken_at`. Writes nothing to `data/` or the
 * database – saving is its own phase (#311). Platform access is injected (`PhotoPipelineDeps`);
 * the live wiring is `expo-photo-pipeline.ts`.
 *
 * The capture lock (`capture-lock.ts`, ADR-0026 D3) is taken around a whole `processCapturedPhoto`
 * call by `processCapturedPhotoOnDevice`. Files a failed delete leaves in `<cache>/photo-pipeline/`,
 * `<cache>/ImagePicker/`, `<cache>/Camera/` or `<cache>/ImageManipulator/` are removed by step 1a of
 * the start cleanup run (`photo-pipeline-cleanup.ts`, ADR-0027 §8).
 */
import { readAllowedExifTags, type AllowedExifTags } from '../../domain/photos/exif-tags';
import {
  pipelineOrientationFix,
  uprightSize,
  type DevicePlatform,
  type OrientationFix,
  type PhotoSource,
} from '../../domain/photos/orientation';
import {
  isFileUriBelow,
  isPipelineSourceUri,
  PHOTO_PIPELINE_FOLDER,
  pipelineFileName,
  withoutTrailingSeparator,
} from '../../domain/photos/pipeline-files';
import { photoTakenAt, type PhotoClock } from '../../domain/photos/taken-at';
import { isPixelCount, photoTargetSize, type PixelSize } from '../../domain/photos/target-size';
import {
  stripAndVerifyJpeg,
  type JpegCheckFailureKind,
  type VerifiedJpeg,
} from '../../domain/photos/verified-jpeg';

/** What the camera or the picker returned. Only the pipeline reads it; nothing of it is kept. */
export interface CapturedImage {
  readonly source: PhotoSource;
  /** The file URI exactly as the library returned it. */
  readonly uri: string;
  /** The picker's `mimeType` (gallery only); the only signal for HEIC (ADR-0027 §5). */
  readonly mimeType?: string | null;
  /** The library's EXIF object; only the allow-listed tags are read from it. */
  readonly exif?: unknown;
  /**
   * Only for a camera shot that is processed again after `camera-photo-kept`: the `takenAt` of that
   * failure, so the photo keeps the moment of the shot and not that of the later try.
   */
  readonly takenAt?: number;
}

/** The cache step that failed in a `cache-io` failure. */
export type CacheIoStep = 'save' | 'read' | 'move';

/**
 * Why processing failed (ADR-0027 §5): a closed set of kinds with only this data – never a URI,
 * a file name, a raw MIME type, EXIF or a library message. The capture UI (#322) maps each kind
 * to its German message and ways out.
 */
export type PhotoProcessingFailure =
  | { readonly kind: 'unsupported-format'; readonly source: 'gallery'; readonly format: 'heic' }
  | { readonly kind: 'decode-failed'; readonly source: PhotoSource }
  | { readonly kind: 'cache-io'; readonly step: CacheIoStep }
  /**
   * The camera's shot could not be moved into the pipeline folder and is still where the camera
   * wrote it, the only copy. Processing the same `CapturedImage` again may work; a capture that
   * does not want it any more calls `discardCameraPhoto` (#542). After every other failure the
   * shot is gone.
   */
  | {
      readonly kind: 'camera-photo-kept';
      /** `taken_at` of the shot, ms UTC: goes into `CapturedImage.takenAt` of the next try. */
      readonly takenAt: number;
    }
  | { readonly kind: JpegCheckFailureKind; readonly source: PhotoSource };

/** A processed photo, ready for the save phase. Held in memory only (ADR-0027 §8). */
export interface ProcessedPhoto {
  readonly jpeg: VerifiedJpeg;
  /** `photo.taken_at`, ms UTC (ADR-0027 §4). */
  readonly takenAt: number;
}

/** The outcome of `processCapturedPhoto`. It never throws for a failed step. */
export type PhotoProcessingResult =
  | { readonly ok: true; readonly photo: ProcessedPhoto }
  | { readonly ok: false; readonly failure: PhotoProcessingFailure };

/** The cache file operations of the pipeline, over `file://` URIs. */
export interface PipelineFiles {
  /** `Paths.cache.uri` live. */
  readonly cacheDirectoryUri: string;
  /** Creates the folder at `uri` if it is missing. */
  createDirectory(uri: string): void;
  /**
   * Moves the file at `fromUri` to `toUri`, where nothing is. When it rejects, a whole or partial
   * file may still be at `toUri` (a move may copy, then delete the source).
   */
  move(fromUri: string, toUri: string): Promise<void>;
  /** Whether a file is at `uri`. */
  exists(uri: string): boolean;
  readBytes(uri: string): Promise<Uint8Array>;
  /** Deletes the single file at `uri`, never recursively. */
  deleteFile(uri: string): void;
}

/** An image the converter decoded once. */
export interface DecodedImage {
  /** Size as decoded: upright where the decoder applies the EXIF orientation. */
  readonly width: number;
  readonly height: number;
  /**
   * Applies `fix`, resizes to exactly `target`, saves a JPEG with quality 0.85 in the cache and
   * returns its URI. Called at most once: it may free the decoded image when it is done.
   */
  saveJpeg(fix: OrientationFix, target: PixelSize): Promise<string>;
}

/** Adapter: the image library (`expo-image-manipulator` live). */
export interface ImageConverter {
  /** Decodes the local file at `uri`; rejects if it cannot. */
  decode(uri: string): Promise<DecodedImage>;
}

/** The step a logged pipeline event happened in. */
export type PipelineStep = 'move' | 'decode' | 'save' | 'read' | 'verify' | 'cleanup';

/** A log event: kind and step only (ADR-0027 §5), never a URI, a name or an error message. */
export interface PipelineEvent {
  readonly kind: PhotoProcessingFailure['kind'] | 'cleanup-failed';
  readonly step: PipelineStep;
}

/** Everything the pipeline needs from the platform. */
export interface PhotoPipelineDeps {
  readonly files: PipelineFiles;
  readonly converter: ImageConverter;
  readonly platform: DevicePlatform;
  readonly clock: PhotoClock;
  /** A fresh lowercase UUID v4 per call. */
  readonly newUuid: () => string;
  /** Logs an event; must never throw. */
  readonly report: (event: PipelineEvent) => void;
}

/** The picker MIME types that mark a HEIC image. */
const HEIC_MIME_TYPES: ReadonlySet<string> = new Set(['image/heic', 'image/heif']);

/**
 * Processes `image` into a `ProcessedPhoto`, or a typed failure. Every file the pipeline moved,
 * or started to move, into `<cache>/photo-pipeline/` is deleted in a `finally`, on success and on
 * failure, each by its own URI, and so is a file whose move failed: the picker's copy, the
 * manipulator's output, and a camera shot that is not kept. A delete that fails is reported and left
 * to step 1a of the start cleanup run. Only after `camera-photo-kept` the camera's file is still
 * there, on purpose.
 */
export async function processCapturedPhoto(
  image: CapturedImage,
  deps: PhotoPipelineDeps,
): Promise<PhotoProcessingResult> {
  const exif = readAllowedExifTags(image.exif);
  // Right when the library returned, so the camera's moment and the import moment are now.
  const takenAt = image.takenAt ?? photoTakenAt(image.source, exif, deps.clock);
  const filesToDelete: string[] = [];
  try {
    const outcome = await convertAndVerify({ image, exif, deps, filesToDelete, takenAt });
    if (!outcome.ok) {
      deps.report({ kind: outcome.failure.kind, step: outcome.step });
      return { ok: false, failure: outcome.failure };
    }
    return { ok: true, photo: { jpeg: outcome.jpeg, takenAt } };
  } finally {
    deleteFiles(filesToDelete, deps);
  }
}

/**
 * The inputs of one pipeline run; `filesToDelete` collects every move target in the folder, and
 * the source of a failed move unless it is a camera shot that is kept.
 */
interface PipelineRun {
  readonly image: CapturedImage;
  readonly exif: AllowedExifTags;
  readonly deps: PhotoPipelineDeps;
  readonly filesToDelete: string[];
  /** `taken_at` of the photo, ms UTC. */
  readonly takenAt: number;
}

/** The result of the conversion, with the step a failure happened in for the log. */
type ConversionOutcome =
  | { readonly ok: true; readonly jpeg: VerifiedJpeg }
  | { readonly ok: false; readonly failure: PhotoProcessingFailure; readonly step: PipelineStep };

/** Template Method: move, decode, orient and size, save, move, read, strip and verify. */
async function convertAndVerify(run: PipelineRun): Promise<ConversionOutcome> {
  const { image, exif, deps } = run;
  const { source } = image;

  // ADR-0027 §2 point 1: the library only ever gets a local file in the pipeline folder, which
  // `moveIntoPipeline` checks before it moves anything.
  const sourceInPipeline = await moveIntoPipeline(run, image.uri);
  if (sourceInPipeline === 'not-in-cache') return failed({ kind: 'decode-failed', source }, 'move');
  if (sourceInPipeline === 'failed') return failed({ kind: 'cache-io', step: 'move' }, 'move');
  if (sourceInPipeline === 'camera-photo-kept') {
    return failed({ kind: 'camera-photo-kept', takenAt: run.takenAt }, 'move');
  }

  const decoded = await decodeOrNull(deps.converter, sourceInPipeline);
  if (decoded === null || !isPixelCount(decoded.width) || !isPixelCount(decoded.height)) {
    return failed(decodeFailure(image), 'decode');
  }
  const fix = pipelineOrientationFix({
    platform: deps.platform,
    source,
    exifOrientation: exif.orientation,
  });
  const target = photoTargetSize(
    uprightSize({ widthPx: decoded.width, heightPx: decoded.height }, fix),
  );

  const savedUri = await saveOrNull(decoded, fix, target);
  if (savedUri === null) return failed({ kind: 'cache-io', step: 'save' }, 'save');
  const savedInPipeline = await moveIntoPipeline(run, savedUri);
  // `camera-photo-kept` is only ever the answer for the camera's own URI, which is moved by now.
  if (
    savedInPipeline === 'not-in-cache' ||
    savedInPipeline === 'failed' ||
    savedInPipeline === 'camera-photo-kept'
  ) {
    return failed({ kind: 'cache-io', step: 'move' }, 'move');
  }

  const bytes = await readOrNull(deps.files, savedInPipeline);
  if (bytes === null) return failed({ kind: 'cache-io', step: 'read' }, 'read');
  const check = stripAndVerifyJpeg(bytes, target);
  if (!check.ok) return failed({ kind: check.kind, source }, 'verify');
  return { ok: true, jpeg: check.jpeg };
}

/** `<cache>/photo-pipeline`. */
function pipelineDirectoryUri(files: PipelineFiles): string {
  return `${withoutTrailingSeparator(files.cacheDirectoryUri)}/${PHOTO_PIPELINE_FOLDER}`;
}

/**
 * Moves the file at `uri`, exactly as a library returned it, into the pipeline folder under a
 * fresh name (ADR-0027 §8) and records it for the final delete. `not-in-cache` if `uri` is no
 * local file below the cache directory – such a file is never touched. If the built target is no
 * pipeline source URI, or creating the folder or the move failed: `camera-photo-kept` for the
 * camera's own file if it is surely still there, else `failed`, and the file at `uri` is recorded
 * for the final delete too.
 */
async function moveIntoPipeline(
  run: PipelineRun,
  uri: string,
): Promise<string | 'not-in-cache' | 'failed' | 'camera-photo-kept'> {
  const { files, newUuid } = run.deps;
  if (!isFileUriBelow(uri, files.cacheDirectoryUri)) return 'not-in-cache';
  const directory = pipelineDirectoryUri(files);
  const target = `${directory}/${pipelineFileName(newUuid(), uri)}`;
  if (isPipelineSourceUri(target, directory)) {
    // Recorded before the move: a move that rejects may still have written the target.
    run.filesToDelete.push(target);
    try {
      files.createDirectory(directory);
      await files.move(uri, target);
      return target;
    } catch {
      // The kind is all the user and the log get (ADR-0027 §5); the error text may hold a path.
    }
  }
  // The only copy of a camera shot stays where it is, for another try with the same file (#542).
  if (run.image.source === 'camera' && uri === run.image.uri && existsForSure(files, uri)) {
    return 'camera-photo-kept';
  }
  // Nothing offers any other file again, so it goes at once, by its own URI below the cache: the
  // picker's copy with its EXIF and GPS (#536; the user's photo is still in the gallery), the
  // manipulator's output, and a camera shot that cannot be promised to the user.
  run.filesToDelete.push(uri);
  return 'failed';
}

/** Whether a file is at `uri`; false also when that cannot be checked. */
function existsForSure(files: PipelineFiles, uri: string): boolean {
  try {
    return files.exists(uri);
  } catch {
    return false;
  }
}

/**
 * Deletes a camera shot that `processCapturedPhoto` kept after `camera-photo-kept` and that is not
 * wanted any more: the user discarded it, took a new one instead, or left the capture (#542). Only
 * the shot's own URI, only below the cache directory, as a single file; anything else is never
 * touched. Never throws: a failed delete is reported and left to step 1a of the start cleanup run.
 */
export function discardCameraPhoto(
  image: CapturedImage,
  deps: Pick<PhotoPipelineDeps, 'files' | 'report'>,
): void {
  if (image.source !== 'camera') return;
  if (!isFileUriBelow(image.uri, deps.files.cacheDirectoryUri)) return;
  deleteFiles([image.uri], deps);
}

/** The decoded image, or null if the library could not decode it. */
async function decodeOrNull(converter: ImageConverter, uri: string): Promise<DecodedImage | null> {
  try {
    return await converter.decode(uri);
  } catch {
    // Mapped to `unsupported-format` or `decode-failed`; the library's message is never kept.
    return null;
  }
}

/** The URI of the saved JPEG, or null if resizing or saving failed. */
async function saveOrNull(
  decoded: DecodedImage,
  fix: OrientationFix,
  target: PixelSize,
): Promise<string | null> {
  try {
    return await decoded.saveJpeg(fix, target);
  } catch {
    // Mapped to `cache-io` with step `save` (ADR-0027 §5).
    return null;
  }
}

/** The bytes of the file at `uri`, or null if it cannot be read. */
async function readOrNull(files: PipelineFiles, uri: string): Promise<Uint8Array | null> {
  try {
    return await files.readBytes(uri);
  } catch {
    // Mapped to `cache-io` with step `read` (ADR-0027 §5).
    return null;
  }
}

/**
 * The failure for an image the library could not decode: `unsupported-format` for a gallery image
 * whose `mimeType` is HEIC or HEIF (Android 8, or a device without the decoder), else
 * `decode-failed`. The MIME string itself is dropped.
 */
function decodeFailure(image: CapturedImage): PhotoProcessingFailure {
  const isHeic = HEIC_MIME_TYPES.has((image.mimeType ?? '').toLowerCase());
  if (image.source === 'gallery' && isHeic) {
    return { kind: 'unsupported-format', source: 'gallery', format: 'heic' };
  }
  return { kind: 'decode-failed', source: image.source };
}

/**
 * Deletes each recorded file by its own URI; one a failed move never wrote counts as deleted. A
 * failed check or delete is reported, the rest go on.
 */
function deleteFiles(
  uris: readonly string[],
  deps: Pick<PhotoPipelineDeps, 'files' | 'report'>,
): void {
  for (const uri of uris) {
    try {
      if (!deps.files.exists(uri)) continue;
      deps.files.deleteFile(uri);
    } catch {
      // The file stays for step 1a of the start cleanup run (ADR-0027 §8); log kind and step only.
      deps.report({ kind: 'cleanup-failed', step: 'cleanup' });
    }
  }
}

/** A failed `ConversionOutcome`. */
function failed(failure: PhotoProcessingFailure, step: PipelineStep): ConversionOutcome {
  return { ok: false, failure, step };
}
