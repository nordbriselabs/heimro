import { describe, expect, it } from '@jest/globals';

import { NO_ORIENTATION_FIX, type OrientationFix } from '../../../domain/photos/orientation';
import type { PixelSize } from '../../../domain/photos/target-size';
import {
  discardCameraPhoto,
  processCapturedPhoto,
  type CapturedImage,
  type PhotoPipelineDeps,
  type PhotoProcessingResult,
  type PipelineEvent,
} from '../../../services/photos/photo-pipeline';
import {
  containsAscii,
  exif,
  icc,
  jfif,
  syntheticJpeg,
  xmp,
} from '../../../test-support/synthetic-jpeg';

// The byte step is never mocked: the fake converter hands back synthetic JPEG bytes, which the
// real strip-and-verify step checks (ADR-0027 §8). No real photo, no real location.

const CACHE = 'file:///data/user/0/app/cache/';
const PIPELINE = 'file:///data/user/0/app/cache/photo-pipeline';
const PICKED = `${CACHE}ImagePicker/2F1E6C1A-PICKED.heic`;
/** A shot as `expo-camera` names it on iOS; synthetic bytes, never decoded. */
const SHOT = `${CACHE}Camera/9F1C2D3E-4A5B-4C6D-8E7F-0123456789AB.jpg`;
const SHOT_IMAGE: CapturedImage = { source: 'camera', uri: SHOT };
const NOW = Date.UTC(2026, 11, 11, 9, 0, 0);
/** A stand-in for the HEIC the picker copied: the fake converter never decodes it. */
const HEIC_BYTES = Uint8Array.from([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63]);

/** What the fake converter does. */
interface ConverterBehaviour {
  readonly decodedWidth?: number;
  readonly decodedHeight?: number;
  readonly decodeFails?: boolean;
  readonly saveFails?: boolean;
  /** The bytes `saveJpeg` writes; by default a JPEG of the target size with Exif and GPS. */
  readonly output?: (target: PixelSize) => Uint8Array;
  /** Where `saveJpeg` writes; by default `<cache>/ImageManipulator/out-<n>.jpg`. */
  readonly outputUri?: string;
}

/** What the fake files do. */
interface FilesBehaviour {
  readonly cacheDirectoryUri?: string;
  readonly createDirectoryFails?: boolean;
  /**
   * Every move rejects: `before-write` leaves nothing at the target; `after-write` copies the
   * whole file there first and keeps the source, as a copy whose source delete failed.
   */
  readonly moveFails?: 'before-write' | 'after-write';
  readonly readFails?: boolean;
  /** Deletes of URIs that contain this fail. */
  readonly deleteFailsFor?: string;
}

/** A JPEG with Exif (GPS, thumbnail), XMP and ICC, as a library that keeps metadata would write. */
function jpegWithGps(target: PixelSize): Uint8Array {
  return syntheticJpeg({
    width: target.widthPx,
    height: target.heightPx,
    metadata: [jfif(), exif({ orientation: 1, gps: true, thumbnail: true }), xmp(), icc()],
  });
}

/** In-memory platform for the pipeline, with a record of what happened. */
function fakePlatform(options: { converter?: ConverterBehaviour; files?: FilesBehaviour } = {}) {
  const converter = options.converter ?? {};
  const filesBehaviour = options.files ?? {};
  const tree = new Map<string, Uint8Array>([[PICKED, HEIC_BYTES]]);
  const directories = new Set<string>();
  const decodedUris: string[] = [];
  const saves: { fix: OrientationFix; target: PixelSize }[] = [];
  const events: PipelineEvent[] = [];
  const deleted: string[] = [];
  let uuidCounter = 0;
  let outputCounter = 0;

  const deps: PhotoPipelineDeps = {
    platform: 'ios',
    clock: {
      now: () => NOW,
      localToUtcMs: ({ year, month, day, hour, minute, second }) =>
        Date.UTC(year, month - 1, day, hour, minute, second) - 60 * 60_000,
    },
    newUuid: () => {
      uuidCounter += 1;
      return `00000000-0000-4000-8000-${String(uuidCounter).padStart(12, '0')}`;
    },
    report: (event) => events.push(event),
    files: {
      cacheDirectoryUri: filesBehaviour.cacheDirectoryUri ?? CACHE,
      createDirectory: (uri) => {
        if (filesBehaviour.createDirectoryFails === true) throw new Error(`mkdir failed: ${uri}`);
        directories.add(uri);
      },
      move: async (fromUri, toUri) => {
        const bytes = tree.get(fromUri);
        if (filesBehaviour.moveFails === 'before-write' || bytes === undefined || tree.has(toUri)) {
          throw new Error(`move failed: ${fromUri}`);
        }
        tree.set(toUri, bytes);
        if (filesBehaviour.moveFails === 'after-write') {
          throw new Error(`could not delete the source: ${fromUri}`);
        }
        tree.delete(fromUri);
      },
      exists: (uri) => tree.has(uri),
      readBytes: async (uri) => {
        const bytes = tree.get(uri);
        if (filesBehaviour.readFails === true || bytes === undefined) {
          throw new Error(`read failed: ${uri}`);
        }
        return bytes;
      },
      deleteFile: (uri) => {
        const failFor = filesBehaviour.deleteFailsFor;
        if (failFor !== undefined && uri.includes(failFor))
          throw new Error(`delete failed: ${uri}`);
        if (!tree.delete(uri)) throw new Error(`no file: ${uri}`);
        deleted.push(uri);
      },
    },
    converter: {
      decode: async (uri) => {
        decodedUris.push(uri);
        if (converter.decodeFails === true || !tree.has(uri)) {
          throw new Error(`Could not load the image at ${uri}`);
        }
        return {
          width: converter.decodedWidth ?? 4032,
          height: converter.decodedHeight ?? 3024,
          saveJpeg: async (fix, target) => {
            saves.push({ fix, target });
            if (converter.saveFails === true) throw new Error('No space left on device');
            outputCounter += 1;
            const outputUri =
              converter.outputUri ?? `${CACHE}ImageManipulator/out-${outputCounter}.jpg`;
            tree.set(outputUri, (converter.output ?? jpegWithGps)(target));
            return outputUri;
          },
        };
      },
    },
  };
  return { deps, tree, directories, decodedUris, saves, events, deleted };
}

/** `fakePlatform` with the camera's shot in `<cache>/Camera/`, next to the picker's copy. */
function shotPlatform(options: Parameters<typeof fakePlatform>[0] = {}) {
  const platform = fakePlatform(options);
  platform.tree.set(SHOT, HEIC_BYTES);
  return platform;
}

/** A gallery HEIC with GPS, as the picker returns it (A-F2-2). */
const GALLERY_HEIC: CapturedImage = {
  source: 'gallery',
  uri: PICKED,
  mimeType: 'image/heic',
  exif: {
    DateTimeOriginal: '2026:05:01 14:30:15',
    OffsetTimeOriginal: '+02:00',
    Orientation: 1,
    GPSLatitude: 51.1,
    GPSLongitude: 10.45,
  },
};

/** The failure of a failed result; fails the test otherwise. */
function failureOf(result: PhotoProcessingResult) {
  if (result.ok) throw new Error('expected a failure');
  return result.failure;
}

/** URIs left in the pipeline folder. */
function leftInPipeline(tree: Map<string, Uint8Array>): string[] {
  return [...tree.keys()].filter((uri) => uri.startsWith(PIPELINE));
}

describe('processCapturedPhoto – A-F2-2', () => {
  it('turns a 4032 × 3024 HEIC with GPS into a 3000 × 2250 JPEG without Exif or GPS', async () => {
    const platform = fakePlatform();

    const result = await processCapturedPhoto(GALLERY_HEIC, platform.deps);

    if (!result.ok) throw new Error(`expected success, got ${result.failure.kind}`);
    const { jpeg, takenAt } = result.photo;
    expect([jpeg.widthPx, jpeg.heightPx]).toEqual([3000, 2250]);
    for (const gone of ['Exif', 'GPSLatitude', 'http://ns.adobe.com/xap']) {
      expect(containsAscii(jpeg.bytes, gone)).toBe(false);
    }
    expect(containsAscii(jpeg.bytes, 'ICC_PROFILE')).toBe(true);
    expect(platform.saves).toEqual([
      { fix: NO_ORIENTATION_FIX, target: { widthPx: 3000, heightPx: 2250 } },
    ]);
    expect(takenAt).toBe(Date.UTC(2026, 4, 1, 12, 30, 15));
    expect(platform.events).toEqual([]);
  });

  it('gives the library only the moved file in photo-pipeline/, never the picker URI', async () => {
    const platform = fakePlatform();

    await processCapturedPhoto(GALLERY_HEIC, platform.deps);

    expect(platform.decodedUris).toEqual([`${PIPELINE}/00000000-0000-4000-8000-000000000001.heic`]);
    expect(platform.directories).toEqual(new Set([PIPELINE]));
  });

  it('deletes every file it moved, so neither the original nor the output stays', async () => {
    const platform = fakePlatform();

    await processCapturedPhoto(GALLERY_HEIC, platform.deps);

    expect(platform.deleted).toEqual([
      `${PIPELINE}/00000000-0000-4000-8000-000000000001.heic`,
      `${PIPELINE}/00000000-0000-4000-8000-000000000002.jpg`,
    ]);
    expect([...platform.tree.keys()]).toEqual([]);
  });

  it('never enlarges a smaller image', async () => {
    const platform = fakePlatform({ converter: { decodedWidth: 1200, decodedHeight: 900 } });

    const result = await processCapturedPhoto(GALLERY_HEIC, platform.deps);

    expect(result.ok && [result.photo.jpeg.widthPx, result.photo.jpeg.heightPx]).toEqual([
      1200, 900,
    ]);
    expect(platform.saves[0]?.target).toEqual({ widthPx: 1200, heightPx: 900 });
  });

  it('camera: taken_at is the clock, and the camera EXIF date is not read', async () => {
    const platform = fakePlatform();
    platform.tree.set(`${CACHE}Camera/shot.jpg`, HEIC_BYTES);

    const result = await processCapturedPhoto(
      {
        source: 'camera',
        uri: `${CACHE}Camera/shot.jpg`,
        exif: { DateTimeOriginal: '2020:01:01 00:00:00' },
      },
      platform.deps,
    );

    expect(result.ok && result.photo.takenAt).toBe(NOW);
  });
});

describe('processCapturedPhoto – the check refuses: nothing to store, no file left', () => {
  it.each<[string, ConverterBehaviour, string]>([
    [
      'Orientation 6 in the output',
      {
        output: (t) =>
          syntheticJpeg({
            width: t.widthPx,
            height: t.heightPx,
            metadata: [exif({ orientation: 6, gps: true })],
          }),
      },
      'orientation-not-applied',
    ],
    [
      'a size other than the target',
      {
        output: () => syntheticJpeg({ width: 3000, height: 2251, metadata: [exif({ gps: true })] }),
      },
      'verification-failed',
    ],
    ['bytes that are no JPEG', { output: () => Uint8Array.from([1, 2, 3]) }, 'refused-structure'],
  ])('%s', async (_name, converter, kind) => {
    const platform = fakePlatform({ converter });

    const result = await processCapturedPhoto(GALLERY_HEIC, platform.deps);

    expect(result).toEqual({ ok: false, failure: { kind, source: 'gallery' } });
    expect(platform.events).toEqual([{ kind, step: 'verify' }]);
    expect(leftInPipeline(platform.tree)).toEqual([]);
  });
});

describe('processCapturedPhoto – decoding fails', () => {
  it.each<[string, CapturedImage['source'], string | null | undefined, object]>([
    [
      'a gallery HEIC',
      'gallery',
      'image/heic',
      { kind: 'unsupported-format', source: 'gallery', format: 'heic' },
    ],
    [
      'a gallery HEIF in capitals',
      'gallery',
      'IMAGE/HEIF',
      { kind: 'unsupported-format', source: 'gallery', format: 'heic' },
    ],
    ['a gallery JPEG', 'gallery', 'image/jpeg', { kind: 'decode-failed', source: 'gallery' }],
    [
      'a gallery image without mimeType',
      'gallery',
      null,
      { kind: 'decode-failed', source: 'gallery' },
    ],
    [
      'a gallery image with mimeType missing',
      'gallery',
      undefined,
      { kind: 'decode-failed', source: 'gallery' },
    ],
    ['a camera shot', 'camera', 'image/heic', { kind: 'decode-failed', source: 'camera' }],
  ])('%s', async (_name, source, mimeType, failure) => {
    const platform = fakePlatform({ converter: { decodeFails: true } });

    const result = await processCapturedPhoto({ source, uri: PICKED, mimeType }, platform.deps);

    expect(failureOf(result)).toEqual(failure);
    expect(platform.events).toEqual([{ kind: (failure as PipelineEvent).kind, step: 'decode' }]);
    expect(leftInPipeline(platform.tree)).toEqual([]);
    expect(platform.saves).toEqual([]);
  });

  it.each([
    [0, 3024],
    [4032, 0],
    [4032.5, 3024],
  ])('refuses a decoded size of %p × %p', async (width, height) => {
    const platform = fakePlatform({ converter: { decodedWidth: width, decodedHeight: height } });

    const result = await processCapturedPhoto(
      { ...GALLERY_HEIC, mimeType: 'image/jpeg' },
      platform.deps,
    );

    expect(failureOf(result)).toEqual({ kind: 'decode-failed', source: 'gallery' });
    expect(platform.saves).toEqual([]);
  });
});

describe('processCapturedPhoto – sources the library never gets', () => {
  it.each([
    'content://media/external/images/media/1',
    'ph://ABC-123',
    'file:///data/user/0/app/files/data/files/photo/x.jpg',
    `${CACHE}ImagePicker/../../files/data/home.db`,
  ])('refuses %s without touching it', async (uri) => {
    const platform = fakePlatform();

    const result = await processCapturedPhoto({ ...GALLERY_HEIC, uri }, platform.deps);

    expect(failureOf(result)).toEqual({ kind: 'decode-failed', source: 'gallery' });
    expect(platform.events).toEqual([{ kind: 'decode-failed', step: 'move' }]);
    expect(platform.decodedUris).toEqual([]);
    expect(platform.tree.has(PICKED)).toBe(true);
  });

  it('refuses a built name that is no pipeline file name, before moving anything', async () => {
    const platform = fakePlatform();
    const deps = { ...platform.deps, newUuid: () => 'NOT-A-UUID' };

    const result = await processCapturedPhoto(GALLERY_HEIC, deps);

    expect(failureOf(result)).toEqual({ kind: 'cache-io', step: 'move' });
    expect(platform.events).toEqual([{ kind: 'cache-io', step: 'move' }]);
    expect(platform.decodedUris).toEqual([]);
    expect(platform.directories).toEqual(new Set());
    // Nothing was moved, and the picker's copy goes like after any failed move (#536, #542).
    expect(platform.deleted).toEqual([PICKED]);
    expect([...platform.tree.keys()]).toEqual([]);
  });
});

describe('processCapturedPhoto – a camera shot whose move failed (#542)', () => {
  it.each<[string, FilesBehaviour]>([
    ['the move threw before anything was written', { moveFails: 'before-write' }],
    ['the pipeline folder could not be created', { createDirectoryFails: true }],
  ])('stays where the camera wrote it when %s', async (_label, files) => {
    const platform = shotPlatform({ files });

    const result = await processCapturedPhoto(SHOT_IMAGE, platform.deps);

    expect(failureOf(result)).toEqual({ kind: 'camera-photo-kept', takenAt: NOW });
    expect(platform.events).toEqual([{ kind: 'camera-photo-kept', step: 'move' }]);
    expect(platform.deleted).toEqual([]);
    expect(platform.decodedUris).toEqual([]);
    expect([...platform.tree.keys()]).toEqual([PICKED, SHOT]);
  });

  it('stays, and only the half-written target goes, when the move threw after writing', async () => {
    const platform = shotPlatform({ files: { moveFails: 'after-write' } });

    const result = await processCapturedPhoto(SHOT_IMAGE, platform.deps);

    expect(failureOf(result)).toEqual({ kind: 'camera-photo-kept', takenAt: NOW });
    expect(platform.deleted).toEqual([`${PIPELINE}/00000000-0000-4000-8000-000000000001.jpg`]);
    expect([...platform.tree.keys()]).toEqual([PICKED, SHOT]);
  });

  it('stays when the built name is no pipeline file name', async () => {
    const platform = shotPlatform();
    const deps = { ...platform.deps, newUuid: () => 'NOT-A-UUID' };

    const result = await processCapturedPhoto(SHOT_IMAGE, deps);

    expect(failureOf(result)).toEqual({ kind: 'camera-photo-kept', takenAt: NOW });
    expect(platform.directories).toEqual(new Set());
    expect(platform.tree.has(SHOT)).toBe(true);
  });

  it('is processed from the same file on the next try, with the moment of the shot', async () => {
    const failing = shotPlatform({ files: { moveFails: 'before-write' } });
    const kept = failureOf(await processCapturedPhoto(SHOT_IMAGE, failing.deps));
    if (kept.kind !== 'camera-photo-kept')
      throw new Error(`expected a kept shot, got ${kept.kind}`);
    const later = shotPlatform();
    const deps: PhotoPipelineDeps = {
      ...later.deps,
      clock: { ...later.deps.clock, now: () => NOW + 10 * 60_000 },
    };

    const result = await processCapturedPhoto({ ...SHOT_IMAGE, takenAt: kept.takenAt }, deps);

    if (!result.ok) throw new Error(`expected success, got ${result.failure.kind}`);
    expect(result.photo.takenAt).toBe(NOW);
    expect(later.decodedUris).toEqual([`${PIPELINE}/00000000-0000-4000-8000-000000000001.jpg`]);
    // The shot went with the pipeline's files, and the manipulator's folder holds nothing either.
    expect([...later.tree.keys()]).toEqual([PICKED]);
  });

  it('leaves one file however often the move fails', async () => {
    const platform = shotPlatform({ files: { moveFails: 'after-write' } });

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const result = await processCapturedPhoto(SHOT_IMAGE, platform.deps);
      expect(failureOf(result).kind).toBe('camera-photo-kept');
    }

    expect([...platform.tree.keys()]).toEqual([PICKED, SHOT]);
  });

  it('is not promised when it is gone after the failed move', async () => {
    const platform = shotPlatform({ files: { moveFails: 'before-write' } });
    const deps: PhotoPipelineDeps = {
      ...platform.deps,
      files: {
        ...platform.deps.files,
        move: async (fromUri) => {
          // A move that copies, deletes the source and only then fails.
          platform.tree.delete(fromUri);
          throw new Error(`move failed: ${fromUri}`);
        },
      },
    };

    const result = await processCapturedPhoto(SHOT_IMAGE, deps);

    expect(failureOf(result)).toEqual({ kind: 'cache-io', step: 'move' });
    expect(platform.events).toEqual([{ kind: 'cache-io', step: 'move' }]);
    expect(platform.tree.has(SHOT)).toBe(false);
  });

  it('is not promised, and deleted, when nothing tells whether it is still there', async () => {
    const platform = shotPlatform({ files: { moveFails: 'before-write' } });
    let checks = 0;
    const deps: PhotoPipelineDeps = {
      ...platform.deps,
      files: {
        ...platform.deps.files,
        exists: (uri) => {
          checks += 1;
          if (checks === 1) throw new Error(`stat failed: ${uri}`);
          return platform.tree.has(uri);
        },
      },
    };

    const result = await processCapturedPhoto(SHOT_IMAGE, deps);

    expect(failureOf(result)).toEqual({ kind: 'cache-io', step: 'move' });
    expect(platform.deleted).toEqual([SHOT]);
    expect(platform.tree.has(SHOT)).toBe(false);
  });

  it('carries no URI or name in its failure and its log event', async () => {
    const platform = shotPlatform({ files: { moveFails: 'before-write' } });

    const result = await processCapturedPhoto(SHOT_IMAGE, platform.deps);

    const exposed = JSON.stringify([result, platform.events]);
    for (const secret of ['file:', 'Camera', '9F1C2D3E']) expect(exposed).not.toContain(secret);
  });
});

describe('discardCameraPhoto (#542)', () => {
  it('deletes the kept shot by its own URI', () => {
    const platform = shotPlatform();

    discardCameraPhoto(SHOT_IMAGE, platform.deps);

    expect(platform.deleted).toEqual([SHOT]);
    expect(platform.events).toEqual([]);
  });

  it('does nothing when the shot is gone already', () => {
    const platform = fakePlatform();

    discardCameraPhoto(SHOT_IMAGE, platform.deps);

    expect(platform.deleted).toEqual([]);
    expect(platform.events).toEqual([]);
  });

  it.each([
    'content://media/external/images/media/1',
    'file:///data/user/0/app/files/data/files/photo/x.jpg',
    `${CACHE}Camera/../../files/data/home.db`,
  ])('never touches %s, which is not below the cache', (uri) => {
    const platform = fakePlatform();
    platform.tree.set(uri, Uint8Array.from([0]));

    discardCameraPhoto({ source: 'camera', uri }, platform.deps);

    expect(platform.deleted).toEqual([]);
    expect(platform.tree.has(uri)).toBe(true);
  });

  it("never touches the picker's copy", () => {
    const platform = fakePlatform();

    discardCameraPhoto(GALLERY_HEIC, platform.deps);

    expect(platform.deleted).toEqual([]);
    expect(platform.tree.has(PICKED)).toBe(true);
  });

  it('reports a delete that fails and does not throw', () => {
    const platform = shotPlatform({ files: { deleteFailsFor: 'Camera' } });

    discardCameraPhoto(SHOT_IMAGE, platform.deps);

    expect(platform.events).toEqual([{ kind: 'cleanup-failed', step: 'cleanup' }]);
    expect(platform.tree.has(SHOT)).toBe(true);
  });
});

describe('processCapturedPhoto – cache I/O fails: no partial file', () => {
  it('saving fails', async () => {
    const platform = fakePlatform({ converter: { saveFails: true } });

    const result = await processCapturedPhoto(GALLERY_HEIC, platform.deps);

    expect(failureOf(result)).toEqual({ kind: 'cache-io', step: 'save' });
    expect(platform.events).toEqual([{ kind: 'cache-io', step: 'save' }]);
    expect(leftInPipeline(platform.tree)).toEqual([]);
  });

  it('the library saves outside the cache', async () => {
    const outside = 'file:///data/user/0/app/files/out.jpg';
    const platform = fakePlatform({ converter: { outputUri: outside } });

    const result = await processCapturedPhoto(GALLERY_HEIC, platform.deps);

    expect(failureOf(result)).toEqual({ kind: 'cache-io', step: 'move' });
    expect(leftInPipeline(platform.tree)).toEqual([]);
  });

  it("move throws before anything was written: only the picker's copy is deleted (#536)", async () => {
    const platform = fakePlatform({ files: { moveFails: 'before-write' } });

    const result = await processCapturedPhoto(GALLERY_HEIC, platform.deps);

    expect(failureOf(result)).toEqual({ kind: 'cache-io', step: 'move' });
    expect(platform.events).toEqual([{ kind: 'cache-io', step: 'move' }]);
    expect(platform.deleted).toEqual([PICKED]);
    expect(platform.decodedUris).toEqual([]);
    expect([...platform.tree.keys()]).toEqual([]);
  });

  it('moving the output fails before anything was written: the output is deleted where it is (#542)', async () => {
    const platform = shotPlatform();
    const { move } = platform.deps.files;
    let moves = 0;
    const deps: PhotoPipelineDeps = {
      ...platform.deps,
      files: {
        ...platform.deps.files,
        move: async (fromUri, toUri) => {
          moves += 1;
          if (moves === 1) return move(fromUri, toUri);
          throw new Error(`move failed: ${fromUri}`);
        },
      },
    };

    const result = await processCapturedPhoto(SHOT_IMAGE, deps);

    // The shot itself was moved before, so it is not kept: it went with the pipeline's files.
    expect(failureOf(result)).toEqual({ kind: 'cache-io', step: 'move' });
    expect(platform.deleted).toEqual([
      `${PIPELINE}/00000000-0000-4000-8000-000000000001.jpg`,
      `${CACHE}ImageManipulator/out-1.jpg`,
    ]);
    expect([...platform.tree.keys()]).toEqual([PICKED]);
  });

  it("the picker's copy cannot be deleted either: reported, and it stays for the start cleanup", async () => {
    const platform = fakePlatform({
      files: { moveFails: 'before-write', deleteFailsFor: 'ImagePicker' },
    });

    const result = await processCapturedPhoto(GALLERY_HEIC, platform.deps);

    expect(failureOf(result)).toEqual({ kind: 'cache-io', step: 'move' });
    expect(platform.events).toEqual([
      { kind: 'cache-io', step: 'move' },
      { kind: 'cleanup-failed', step: 'cleanup' },
    ]);
    expect([...platform.tree.keys()]).toEqual([PICKED]);
  });

  it("move throws after the target was written: the target and the picker's copy are deleted", async () => {
    const platform = fakePlatform({ files: { moveFails: 'after-write' } });

    const result = await processCapturedPhoto(GALLERY_HEIC, platform.deps);

    expect(failureOf(result)).toEqual({ kind: 'cache-io', step: 'move' });
    expect(platform.events).toEqual([{ kind: 'cache-io', step: 'move' }]);
    expect(platform.deleted).toEqual([
      `${PIPELINE}/00000000-0000-4000-8000-000000000001.heic`,
      PICKED,
    ]);
    expect(platform.decodedUris).toEqual([]);
    expect([...platform.tree.keys()]).toEqual([]);
  });

  it('moving the output throws after writing it: both pipeline files are deleted', async () => {
    const platform = fakePlatform();
    const { move } = platform.deps.files;
    let moves = 0;
    const deps: PhotoPipelineDeps = {
      ...platform.deps,
      files: {
        ...platform.deps.files,
        move: async (fromUri, toUri) => {
          moves += 1;
          if (moves === 1) return move(fromUri, toUri);
          platform.tree.set(toUri, Uint8Array.from([0xff, 0xd8]));
          throw new Error(`could not delete the source: ${fromUri}`);
        },
      },
    };

    const result = await processCapturedPhoto(GALLERY_HEIC, deps);

    expect(failureOf(result)).toEqual({ kind: 'cache-io', step: 'move' });
    expect(platform.events).toEqual([{ kind: 'cache-io', step: 'move' }]);
    // The manipulator's output goes too, where the library saved it (#542).
    expect(platform.deleted).toEqual([
      `${PIPELINE}/00000000-0000-4000-8000-000000000001.heic`,
      `${PIPELINE}/00000000-0000-4000-8000-000000000002.jpg`,
      `${CACHE}ImageManipulator/out-1.jpg`,
    ]);
    expect([...platform.tree.keys()]).toEqual([]);
  });

  it('creating the pipeline folder fails', async () => {
    const platform = fakePlatform({ files: { createDirectoryFails: true } });

    const result = await processCapturedPhoto(GALLERY_HEIC, platform.deps);

    expect(failureOf(result)).toEqual({ kind: 'cache-io', step: 'move' });
    expect(platform.deleted).toEqual([PICKED]);
  });

  it('reading the output fails', async () => {
    const platform = fakePlatform({ files: { readFails: true } });

    const result = await processCapturedPhoto(GALLERY_HEIC, platform.deps);

    expect(failureOf(result)).toEqual({ kind: 'cache-io', step: 'read' });
    expect(leftInPipeline(platform.tree)).toEqual([]);
  });
});

describe('processCapturedPhoto – cleanup', () => {
  it('reports a failed delete, deletes the other files and still returns the photo', async () => {
    const platform = fakePlatform({ files: { deleteFailsFor: '.heic' } });

    const result = await processCapturedPhoto(GALLERY_HEIC, platform.deps);

    expect(result.ok).toBe(true);
    expect(platform.events).toEqual([{ kind: 'cleanup-failed', step: 'cleanup' }]);
    expect(platform.deleted).toEqual([`${PIPELINE}/00000000-0000-4000-8000-000000000002.jpg`]);
  });

  it('reports a file whose existence cannot be checked and deletes the others', async () => {
    const platform = fakePlatform();
    const deps: PhotoPipelineDeps = {
      ...platform.deps,
      files: {
        ...platform.deps.files,
        exists: (uri) => {
          if (uri.endsWith('.heic')) throw new Error(`stat failed: ${uri}`);
          return platform.tree.has(uri);
        },
      },
    };

    const result = await processCapturedPhoto(GALLERY_HEIC, deps);

    expect(result.ok).toBe(true);
    expect(platform.events).toEqual([{ kind: 'cleanup-failed', step: 'cleanup' }]);
    expect(platform.deleted).toEqual([`${PIPELINE}/00000000-0000-4000-8000-000000000002.jpg`]);
  });
});

describe('processCapturedPhoto – nothing identifying leaves the pipeline', () => {
  it('no failure value and no log event carries a URI, a name, the MIME type or EXIF', async () => {
    const runs = [
      fakePlatform({ converter: { decodeFails: true } }),
      fakePlatform({ converter: { saveFails: true } }),
      fakePlatform({ files: { readFails: true, deleteFailsFor: '.jpg' } }),
      fakePlatform({ converter: { output: () => Uint8Array.from([0]) } }),
    ];
    for (const platform of runs) {
      const result = await processCapturedPhoto(GALLERY_HEIC, platform.deps);
      const exposed = JSON.stringify([result, platform.events]);
      for (const secret of [
        'file:',
        'ImagePicker',
        'PICKED',
        'image/heic',
        '2026:05:01',
        'GPS',
        '51.1',
      ]) {
        expect(exposed).not.toContain(secret);
      }
    }
  });
});
