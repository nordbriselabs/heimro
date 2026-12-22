// The `expo-camera` APIs the app never uses (ADR-0037 §3, §4 point 4): the scanners (one loads any
// URL from the network), recording and the microphone. A plain text search on purpose: the names
// may not appear in the app's sources at all, not even in a comment. The tests may name them.
import { describe, expect, it, jest } from '@jest/globals';

/** The parts of Node's `fs` the scan uses; the app's types leave Node out (`tsconfig.json`). */
interface NodeFs {
  readdirSync(
    path: string,
    options: { withFileTypes: true },
  ): { name: string; isDirectory(): boolean; isFile(): boolean }[];
  readFileSync(path: string, encoding: 'utf8'): string;
}

/** The parts of Node's `path` the scan uses. */
interface NodePath {
  dirname(path: string): string;
  join(...paths: string[]): string;
  relative(from: string, to: string): string;
  resolve(...paths: string[]): string;
}

const { readdirSync, readFileSync } = jest.requireActual<NodeFs>('node:fs');
const { dirname, join, relative, resolve } = jest.requireActual<NodePath>('node:path');

const FORBIDDEN_NAMES = [
  'scanFromURLAsync',
  'launchScanner',
  'dismissScanner',
  'scanDocumentAsync',
  'barcodeScannerSettings',
  'barcodeScannerEnabled',
  'onBarcodeScanned',
  'recordAsync',
  'toggleRecordingAsync',
  'stopRecording',
  'useMicrophonePermissions',
  'getMicrophonePermissionsAsync',
  'requestMicrophonePermissionsAsync',
];

/** `mode="video"`, `mode={'video'}`, `mode: 'video'` and the like. */
const VIDEO_MODE = /\bmode['"]?\s*[=:]\s*\{?\s*['"`]video['"`]/;

const SOURCE_FILE = /\.[cm]?[jt]sx?$/;

/** Every forbidden use in `text`; empty if there is none. */
function forbiddenUses(text: string): string[] {
  const names = FORBIDDEN_NAMES.filter((name) => new RegExp(`\\b${name}\\b`).test(text));
  return VIDEO_MODE.test(text) ? [...names, 'mode="video"'] : names;
}

/** Every source file below `folder`, without dependencies, tests and generated folders. */
function sourceFiles(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) {
      const skipped = ['node_modules', '__tests__', '.expo', '.turbo'].includes(entry.name);
      return skipped ? [] : sourceFiles(path);
    }
    return entry.isFile() && SOURCE_FILE.test(entry.name) ? [path] : [];
  });
}

/** `apps/heimro`: two folders above this test file. */
function appRoot(): string {
  const testPath = expect.getState().testPath;
  if (testPath === undefined) throw new Error('Jest names no test path');
  return resolve(dirname(testPath), '..', '..');
}

describe('forbidden expo-camera APIs (ADR-0037 §3)', () => {
  it('finds none of them in any source file of the app', () => {
    const root = appRoot();
    const files = sourceFiles(root);

    const found = files.flatMap((file) =>
      forbiddenUses(readFileSync(file, 'utf8')).map((use) => `${relative(root, file)}: ${use}`),
    );

    expect(found).toEqual([]);
    // The scan reaches screens, services and the config plugin.
    expect(files.map((file) => relative(root, file))).toEqual(
      expect.arrayContaining([
        join('features', 'photo-editor', 'marking-layer.tsx'),
        join('services', 'backup', 'backup-app.ts'),
        join('plugins', 'with-camera-offline.js'),
      ]),
    );
  });

  it.each([
    ...FORBIDDEN_NAMES.map((name) => [name, `camera.${name}();`]),
    ['mode="video"', '<CameraView mode="video" />'],
    ['mode="video"', "<CameraView mode={'video'} />"],
    ['mode="video"', "const props = { mode: 'video' };"],
  ])('would find %s in %s', (use, code) => {
    expect(forbiddenUses(code)).toEqual([use]);
  });

  it('allows the preview, the permission and taking a picture', () => {
    const code = `
      const [permission, request] = useCameraPermissions();
      const view = <CameraView ref={camera} mode="picture" />;
      await camera.current.takePictureAsync({ quality: 1 });
    `;

    expect(forbiddenUses(code)).toEqual([]);
  });
});
