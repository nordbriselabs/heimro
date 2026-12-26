import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import {
  createExpoImageConverter,
  createExpoPipelineFiles,
  deviceClock,
  devicePlatform,
  discardCameraPhotoOnDevice,
  JPEG_QUALITY,
  processCapturedPhotoOnDevice,
} from '../../../services/photos/expo-photo-pipeline';
import { appCaptureLock } from '../../../services/photos/capture-lock';

/** What the stand-ins for the native modules record and hold. */
interface FakeNative {
  readonly calls: unknown[][];
  readonly tree: Map<string, Uint8Array>;
  decodedSize: { width: number; height: number };
  /** Makes the next `renderAsync` or `saveAsync` reject. */
  fails: 'render' | 'save' | null;
}

// No native modules in Jest: expo-file-system, expo-image-manipulator and expo-crypto are
// stand-ins over one in-memory tree that record every call.
jest.mock('expo-file-system', () => {
  const fake: FakeNative = {
    calls: [],
    tree: new Map(),
    decodedSize: { width: 4032, height: 3024 },
    fails: null,
  };
  class Directory {
    readonly uri: string;
    constructor(uri: string) {
      this.uri = uri;
    }
    create(options: unknown): void {
      fake.calls.push(['Directory.create', this.uri, options]);
    }
  }
  class File {
    readonly uri: string;
    constructor(uri: string) {
      this.uri = uri;
    }
    async move(target: File): Promise<void> {
      fake.calls.push(['File.move', this.uri, target.uri]);
      const bytes = fake.tree.get(this.uri);
      if (bytes === undefined) throw new Error('missing');
      fake.tree.delete(this.uri);
      fake.tree.set(target.uri, bytes);
    }
    async bytes(): Promise<Uint8Array> {
      fake.calls.push(['File.bytes', this.uri]);
      const bytes = fake.tree.get(this.uri);
      if (bytes === undefined) throw new Error('missing');
      return bytes;
    }
    delete(): void {
      fake.calls.push(['File.delete', this.uri]);
      fake.tree.delete(this.uri);
    }
    get exists(): boolean {
      fake.calls.push(['File.exists', this.uri]);
      return fake.tree.has(this.uri);
    }
  }
  return { Directory, File, Paths: { cache: { uri: 'file:///cache/' } }, __fake: fake };
});

jest.mock('expo-image-manipulator', () => {
  const { __fake: fake } = jest.requireMock<{ __fake: FakeNative }>('expo-file-system');
  const jpeg = jest.requireActual<typeof import('../../../test-support/synthetic-jpeg')>(
    '../../../test-support/synthetic-jpeg',
  );
  /** A rendered image, as `ImageRef`. */
  class ImageRef {
    readonly width: number;
    readonly height: number;
    constructor(width: number, height: number) {
      this.width = width;
      this.height = height;
    }
    async saveAsync(options: unknown): Promise<{ uri: string }> {
      fake.calls.push(['saveAsync', options]);
      if (fake.fails === 'save') throw new Error('No space left on device');
      const uri = 'file:///cache/ImageManipulator/out.jpg';
      fake.tree.set(
        uri,
        jpeg.syntheticJpeg({
          width: this.width,
          height: this.height,
          metadata: [jpeg.jfif(), jpeg.exif({ gps: true })],
        }),
      );
      return { uri };
    }
    release(): void {
      fake.calls.push(['ImageRef.release', `${this.width}x${this.height}`]);
    }
  }
  /** A manipulation context that records its actions and renders the resized size. */
  class Context {
    private size: { width: number; height: number };
    constructor(source: unknown) {
      this.size =
        source instanceof ImageRef
          ? { width: source.width, height: source.height }
          : fake.decodedSize;
    }
    flip(type: string): Context {
      fake.calls.push(['flip', type]);
      return this;
    }
    rotate(degrees: number): Context {
      fake.calls.push(['rotate', degrees]);
      return this;
    }
    resize(size: { width: number; height: number }): Context {
      fake.calls.push(['resize', size]);
      this.size = size;
      return this;
    }
    async renderAsync(): Promise<ImageRef> {
      if (fake.fails === 'render') throw new Error('Could not decode');
      return new ImageRef(this.size.width, this.size.height);
    }
    release(): void {
      fake.calls.push(['Context.release']);
    }
  }
  return {
    ImageManipulator: {
      manipulate: (source: unknown) => {
        fake.calls.push(['manipulate', source instanceof ImageRef ? 'ImageRef' : source]);
        return new Context(source);
      },
    },
    SaveFormat: { JPEG: 'jpeg' },
  };
});

jest.mock('expo-crypto', () => ({
  randomUUID: () => '3b241101-e2bb-4255-8caf-4136c566a962',
}));

const fake = jest.requireMock<{ __fake: FakeNative }>('expo-file-system').__fake;

beforeEach(() => {
  fake.calls.length = 0;
  fake.tree.clear();
  fake.decodedSize = { width: 4032, height: 3024 };
  fake.fails = null;
});

describe('createExpoPipelineFiles', () => {
  it('uses the cache directory and single-file operations of expo-file-system', async () => {
    const files = createExpoPipelineFiles();
    fake.tree.set('file:///cache/a.jpg', Uint8Array.from([1]));

    files.createDirectory('file:///cache/photo-pipeline');
    await files.move('file:///cache/a.jpg', 'file:///cache/photo-pipeline/b.jpg');
    const bytes = await files.readBytes('file:///cache/photo-pipeline/b.jpg');
    const existedBeforeDelete = files.exists('file:///cache/photo-pipeline/b.jpg');
    files.deleteFile('file:///cache/photo-pipeline/b.jpg');

    expect(files.cacheDirectoryUri).toBe('file:///cache/');
    expect(Array.from(bytes)).toEqual([1]);
    expect(existedBeforeDelete).toBe(true);
    expect(files.exists('file:///cache/photo-pipeline/b.jpg')).toBe(false);
    expect(fake.calls).toEqual([
      ['Directory.create', 'file:///cache/photo-pipeline', { idempotent: true }],
      ['File.move', 'file:///cache/a.jpg', 'file:///cache/photo-pipeline/b.jpg'],
      ['File.bytes', 'file:///cache/photo-pipeline/b.jpg'],
      ['File.exists', 'file:///cache/photo-pipeline/b.jpg'],
      ['File.delete', 'file:///cache/photo-pipeline/b.jpg'],
      ['File.exists', 'file:///cache/photo-pipeline/b.jpg'],
    ]);
  });
});

describe('createExpoImageConverter', () => {
  it('decodes once, saves from the ImageRef (resize only, JPEG 0.85) and releases it all', async () => {
    const decoded = await createExpoImageConverter().decode('file:///cache/photo-pipeline/x.heic');

    const uri = await decoded.saveJpeg(
      { flipHorizontal: false, rotateClockwise: 0, swapsDimensions: false },
      { widthPx: 3000, heightPx: 2250 },
    );

    expect([decoded.width, decoded.height]).toEqual([4032, 3024]);
    expect(uri).toBe('file:///cache/ImageManipulator/out.jpg');
    expect(JPEG_QUALITY).toBe(0.85);
    expect(fake.calls).toEqual([
      ['manipulate', 'file:///cache/photo-pipeline/x.heic'],
      ['Context.release'],
      ['manipulate', 'ImageRef'],
      ['resize', { width: 3000, height: 2250 }],
      ['Context.release'],
      ['saveAsync', { format: 'jpeg', compress: 0.85 }],
      ['ImageRef.release', '3000x2250'],
      ['ImageRef.release', '4032x3024'],
    ]);
  });

  it('applies an own fix as flip, then clockwise rotation, before the resize', async () => {
    const decoded = await createExpoImageConverter().decode('file:///cache/photo-pipeline/x.jpg');

    await decoded.saveJpeg(
      { flipHorizontal: true, rotateClockwise: 90, swapsDimensions: true },
      { widthPx: 2250, heightPx: 3000 },
    );

    expect(fake.calls.slice(3, 6)).toEqual([
      ['flip', 'horizontal'],
      ['rotate', 90],
      ['resize', { width: 2250, height: 3000 }],
    ]);
  });

  it('releases the context when decoding fails', async () => {
    fake.fails = 'render';

    await expect(
      createExpoImageConverter().decode('file:///cache/photo-pipeline/x.heic'),
    ).rejects.toThrow('Could not decode');
    expect(fake.calls).toEqual([
      ['manipulate', 'file:///cache/photo-pipeline/x.heic'],
      ['Context.release'],
    ]);
  });

  it('releases the context and the decoded image when rendering the output fails', async () => {
    const decoded = await createExpoImageConverter().decode('file:///cache/photo-pipeline/x.heic');
    fake.fails = 'render';

    await expect(
      decoded.saveJpeg(
        { flipHorizontal: false, rotateClockwise: 0, swapsDimensions: false },
        { widthPx: 3000, heightPx: 2250 },
      ),
    ).rejects.toThrow('Could not decode');
    expect(fake.calls.slice(2)).toEqual([
      ['manipulate', 'ImageRef'],
      ['resize', { width: 3000, height: 2250 }],
      ['Context.release'],
      ['ImageRef.release', '4032x3024'],
    ]);
  });

  it('releases both images when saving fails', async () => {
    const decoded = await createExpoImageConverter().decode('file:///cache/photo-pipeline/x.heic');
    fake.fails = 'save';

    await expect(
      decoded.saveJpeg(
        { flipHorizontal: false, rotateClockwise: 0, swapsDimensions: false },
        { widthPx: 3000, heightPx: 2250 },
      ),
    ).rejects.toThrow('No space left on device');
    expect(fake.calls.slice(-3)).toEqual([
      ['saveAsync', { format: 'jpeg', compress: 0.85 }],
      ['ImageRef.release', '3000x2250'],
      ['ImageRef.release', '4032x3024'],
    ]);
    expect(fake.tree.size).toBe(0);
  });
});

describe('processCapturedPhotoOnDevice', () => {
  it('runs the whole pipeline over the platform modules and leaves no pipeline file', async () => {
    fake.tree.set('file:///cache/ImagePicker/picked.heic', Uint8Array.from([0]));

    const result = await processCapturedPhotoOnDevice({
      source: 'gallery',
      uri: 'file:///cache/ImagePicker/picked.heic',
      mimeType: 'image/heic',
      exif: { DateTimeOriginal: '2026:05:01 14:30:15', OffsetTimeOriginal: '+02:00' },
    });

    if (!result.ok) throw new Error(`expected success, got ${result.failure.kind}`);
    expect([result.photo.jpeg.widthPx, result.photo.jpeg.heightPx]).toEqual([3000, 2250]);
    expect(result.photo.takenAt).toBe(Date.UTC(2026, 4, 1, 12, 30, 15));
    expect([...fake.tree.keys()]).toEqual([]);
  });

  it('logs only kind and step in development when processing fails', async () => {
    const logged = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    const result = await processCapturedPhotoOnDevice({
      source: 'camera',
      uri: 'content://media/1',
    });

    expect(result).toEqual({ ok: false, failure: { kind: 'decode-failed', source: 'camera' } });
    expect(logged).toHaveBeenCalledWith('Photo processing', {
      kind: 'decode-failed',
      step: 'move',
    });
    logged.mockRestore();
  });

  describe('the capture lock (ADR-0027 §8, processing phase)', () => {
    const PICKED = 'file:///cache/ImagePicker/picked.jpg';

    afterEach(() => {
      delete globalThis.__nordbriseWalloryCaptureLock;
    });

    it('holds the lock while it processes and releases it once its files are deleted', async () => {
      fake.tree.set(PICKED, Uint8Array.from([0]));
      // Every move into photo-pipeline/ writes the target into the tree; record the lock then.
      const lockHeldAtMove: boolean[] = [];
      const setInTree = fake.tree.set.bind(fake.tree);
      const spy = jest.spyOn(fake.tree, 'set').mockImplementation((uri, bytes) => {
        lockHeldAtMove.push(appCaptureLock().isBusy());
        return setInTree(uri, bytes);
      });

      const result = await processCapturedPhotoOnDevice({ source: 'gallery', uri: PICKED });
      spy.mockRestore();

      expect(result.ok).toBe(true);
      // The source and the manipulator's output, both moved under the lock.
      expect(lockHeldAtMove.length).toBeGreaterThanOrEqual(2);
      expect(lockHeldAtMove.every((held) => held)).toBe(true);
      expect(fake.tree.size).toBe(0);
      // Released when processing ends: the assignment screen holds no lock.
      expect(appCaptureLock().isBusy()).toBe(false);
    });

    it('waits for a holder of the lock before it moves anything, and never fails on it', async () => {
      fake.tree.set(PICKED, Uint8Array.from([0]));
      let release: () => void = () => undefined;
      const holder = appCaptureLock().runExclusive(
        () =>
          new Promise<void>((resolve) => {
            release = resolve;
          }),
      );

      const processing = processCapturedPhotoOnDevice({ source: 'gallery', uri: PICKED });
      for (let round = 0; round < 10; round += 1) await Promise.resolve();

      expect(fake.calls.filter(([call]) => call === 'File.move')).toEqual([]);
      expect(fake.tree.has(PICKED)).toBe(true);

      release();
      await holder;

      await expect(processing).resolves.toMatchObject({ ok: true });
      expect(appCaptureLock().isBusy()).toBe(false);
    });

    it('releases the lock after a failed processing too', async () => {
      fake.tree.set(PICKED, Uint8Array.from([0]));
      fake.fails = 'render';
      const logged = jest.spyOn(console, 'error').mockImplementation(() => undefined);

      const result = await processCapturedPhotoOnDevice({ source: 'gallery', uri: PICKED });

      expect(result).toEqual({ ok: false, failure: { kind: 'decode-failed', source: 'gallery' } });
      expect(fake.tree.size).toBe(0);
      expect(appCaptureLock().isBusy()).toBe(false);
      logged.mockRestore();
    });
  });
});

describe('discardCameraPhotoOnDevice (#542)', () => {
  const SHOT = 'file:///cache/Camera/9F1C2D3E-4A5B-4C6D-8E7F-0123456789AB.jpg';

  afterEach(() => {
    delete globalThis.__nordbriseWalloryCaptureLock;
  });

  it('deletes the kept shot as a single file, under the capture lock', async () => {
    fake.tree.set(SHOT, Uint8Array.from([0]));
    const lockHeldAtDelete: boolean[] = [];
    const deleteFromTree = fake.tree.delete.bind(fake.tree);
    const spy = jest.spyOn(fake.tree, 'delete').mockImplementation((uri) => {
      lockHeldAtDelete.push(appCaptureLock().isBusy());
      return deleteFromTree(uri);
    });

    await discardCameraPhotoOnDevice({ source: 'camera', uri: SHOT });
    spy.mockRestore();

    expect(fake.calls).toEqual([
      ['File.exists', SHOT],
      ['File.delete', SHOT],
    ]);
    expect(lockHeldAtDelete).toEqual([true]);
    expect(fake.tree.has(SHOT)).toBe(false);
    expect(appCaptureLock().isBusy()).toBe(false);
  });

  it('waits for a processing phase that holds the lock', async () => {
    fake.tree.set(SHOT, Uint8Array.from([0]));
    let release: () => void = () => undefined;
    const holder = appCaptureLock().runExclusive(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );

    const discarding = discardCameraPhotoOnDevice({ source: 'camera', uri: SHOT });
    for (let round = 0; round < 10; round += 1) await Promise.resolve();
    expect(fake.tree.has(SHOT)).toBe(true);

    release();
    await holder;
    await discarding;

    expect(fake.tree.has(SHOT)).toBe(false);
  });

  it('touches nothing outside the cache and no photo from the gallery', async () => {
    const stored = 'file:///document/data/files/photo/x.jpg';
    const picked = 'file:///cache/ImagePicker/picked.jpg';
    fake.tree.set(stored, Uint8Array.from([0]));
    fake.tree.set(picked, Uint8Array.from([0]));

    await discardCameraPhotoOnDevice({ source: 'camera', uri: stored });
    await discardCameraPhotoOnDevice({ source: 'gallery', uri: picked });

    expect(fake.calls).toEqual([]);
    expect([...fake.tree.keys()]).toEqual([stored, picked]);
  });

  it('never rejects, and logs only kind and step in development', async () => {
    const logged = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    globalThis.__nordbriseWalloryCaptureLock = {
      isBusy: () => false,
      runExclusive: () => Promise.reject(new Error(SHOT)),
    };

    await expect(
      discardCameraPhotoOnDevice({ source: 'camera', uri: SHOT }),
    ).resolves.toBeUndefined();

    expect(logged.mock.calls).toEqual([
      ['Photo processing', { kind: 'cleanup-failed', step: 'cleanup' }],
    ]);
    logged.mockRestore();
  });
});

describe('devicePlatform', () => {
  it.each([
    ['ios', 'ios'],
    ['android', 'android'],
  ])('%s → %s', (os, platform) => {
    expect(devicePlatform(os)).toBe(platform);
  });
});

describe('deviceClock', () => {
  it('now is the current moment', () => {
    const before = Date.now();
    const now = deviceClock.now();

    expect(now).toBeGreaterThanOrEqual(before);
    expect(now).toBeLessThanOrEqual(Date.now());
  });

  // Jest cannot switch the process's time zone, so this checks the conversion against the zone
  // the tests run in; the DST gap and overlap are covered with a fixed zone in taken-at.test.ts.
  it('reads the fields as local time with a 1-based month', () => {
    expect(
      deviceClock.localToUtcMs({ year: 2026, month: 1, day: 31, hour: 12, minute: 30, second: 15 }),
    ).toBe(new Date(2026, 0, 31, 12, 30, 15).getTime());
  });
});
