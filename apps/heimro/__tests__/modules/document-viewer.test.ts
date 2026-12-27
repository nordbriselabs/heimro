import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Platform } from 'react-native';

import { DocumentViewerError, openPdf, revokeGrants } from '../../modules/document-viewer';

/** What the fake native module records and does. */
interface FakeNative {
  readonly calls: string[];
  /** If set, `requireNativeModule` throws it instead of returning the module. */
  loadError: Error | null;
  /** If set, every native function fails with its `thrown`, which may be any value, null included. */
  callError: { readonly thrown: unknown } | null;
}

// No native module in Jest: `expo` is replaced by a fake whose `requireNativeModule` hands out a
// recording stand-in for `DocumentViewer`.
jest.mock('expo', () => {
  const fake: FakeNative = { calls: [], loadError: null, callError: null };
  const native = {
    async openPdf(path: string): Promise<unknown> {
      fake.calls.push(`openPdf ${path}`);
      if (fake.callError !== null) throw fake.callError.thrown;
      return null;
    },
    revokeGrants(): unknown {
      fake.calls.push('revokeGrants');
      if (fake.callError !== null) throw fake.callError.thrown;
      return null;
    },
  };
  return {
    __fake: fake,
    requireNativeModule(name: string): unknown {
      fake.calls.push(`require ${name}`);
      if (fake.loadError !== null) throw fake.loadError;
      return native;
    },
  };
});

const { __fake: fake } = jest.requireMock<{ __fake: FakeNative }>('expo');

const COPY =
  '/data/user/0/de.nordbriselabs.wallory/cache/document-out/0123456789abcdef0123456789abcdef/Heimro-Rechnung.pdf';
const COPY_URI =
  'content://de.nordbriselabs.wallory.documentviewer/document-out/0123456789abcdef0123456789abcdef/Heimro-Rechnung.pdf';

/** A native error as Expo hands it to JS, whose texts name the path and the URI. */
function nativeError(code: string): Error {
  const message = `Call to function 'DocumentViewer.openPdf' has been rejected: ${COPY} ${COPY_URI}`;
  const error = Object.assign(new Error(message, { cause: new Error(COPY) }), { code });
  error.stack = `Error: ${message}\n    at ${COPY}`;
  return error;
}

/** Asserts that `error` is our own, with `code`, and carries no path, URI, native text or cause. */
function expectFixedCode(error: unknown, code: string): void {
  expect(error).toBeInstanceOf(DocumentViewerError);
  const ownError = error as DocumentViewerError;
  expect(ownError.code).toBe(code);
  expect(ownError.message).toBe(`document viewer: ${code}`);
  expect(ownError).not.toHaveProperty('cause');
  expect(ownError.stack ?? '').not.toContain(COPY);
  expect(ownError.stack ?? '').not.toContain(COPY_URI);
  expect(JSON.stringify(Object.entries(ownError))).not.toContain('/');
}

/** Runs `action` and returns what it threw or rejected with, failing the test if it did neither. */
async function failureOf(action: () => unknown): Promise<unknown> {
  try {
    await action();
  } catch (error: unknown) {
    return error;
  }
  throw new Error('expected the call to fail');
}

/** The native codes and what they become; everything else becomes `failed`. */
const CODES: [string, string][] = [
  ['ERR_DOCUMENT_VIEWER_NO_VIEWER', 'no-viewer'],
  ['ERR_DOCUMENT_VIEWER_CANNOT_PREVIEW', 'cannot-preview'],
  ['ERR_DOCUMENT_VIEWER_REFUSED_PATH', 'refused-path'],
  ['ERR_DOCUMENT_VIEWER_FAILED', 'failed'],
  ['ERR_UNEXPECTED', 'failed'],
  ['toString', 'failed'],
];

beforeEach(() => {
  jest.restoreAllMocks();
  fake.calls.length = 0;
  fake.loadError = null;
  fake.callError = null;
});

describe('the module', () => {
  it('loads nothing when the file is imported', () => {
    jest.isolateModules(() => {
      const { __fake: isolatedFake } = jest.requireMock<{ __fake: FakeNative }>('expo');

      jest.requireActual('../../modules/document-viewer');

      expect(isolatedFake.calls).toEqual([]);
    });
  });
});

describe('openPdf', () => {
  it('hands the path to the native module', async () => {
    await expect(openPdf(COPY)).resolves.toBeUndefined();

    expect(fake.calls).toEqual(['require DocumentViewer', `openPdf ${COPY}`]);
  });

  it.each([
    ['a relative path', 'cache/document-out/x.pdf'],
    ['an empty path', ''],
    ['a file URI', `file://${COPY}`],
    ['a path with NUL', `${COPY}\0`],
    ['a trailing slash', `${COPY}/`],
    ['an empty segment', COPY.replace('/cache/', '/cache//')],
    ['a . segment', COPY.replace('/cache/', '/cache/./')],
    ['a .. segment', COPY.replace('/cache/', '/cache/../cache/')],
  ])('refuses %s before any native call', async (_case, path) => {
    expectFixedCode(await failureOf(() => openPdf(path)), 'refused-path');
    expect(fake.calls).toEqual([]);
  });

  it.each(CODES)('turns the native %s into %s and drops all its texts', async (native, code) => {
    fake.callError = { thrown: nativeError(native) };

    expectFixedCode(await failureOf(() => openPdf(COPY)), code);
  });

  it.each([
    ['null', null],
    ['a string', COPY],
    ['an object without a code', { message: COPY }],
    ['a code that is no string', { code: 4, message: COPY }],
  ])('turns %s into failed', async (_case, thrown) => {
    fake.callError = { thrown };

    expectFixedCode(await failureOf(() => openPdf(COPY)), 'failed');
  });

  it('is failed when the native module cannot be loaded', async () => {
    fake.loadError = new Error(`Cannot find native module at ${COPY}`);

    expectFixedCode(await failureOf(() => openPdf(COPY)), 'failed');
  });
});

describe('revokeGrants', () => {
  it('calls the native module on Android', () => {
    jest.replaceProperty(Platform, 'OS', 'android');

    revokeGrants();

    expect(fake.calls).toEqual(['require DocumentViewer', 'revokeGrants']);
  });

  it('does nothing on iOS, which grants nothing', () => {
    jest.replaceProperty(Platform, 'OS', 'ios');

    revokeGrants();

    expect(fake.calls).toEqual([]);
  });

  it('throws only a fixed code when the native call fails', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    fake.callError = { thrown: nativeError('ERR_DOCUMENT_VIEWER_FAILED') };

    expectFixedCode(await failureOf(revokeGrants), 'failed');
  });

  it('throws only a fixed code when the native module cannot be loaded', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    fake.loadError = new Error(`Cannot find native module at ${COPY}`);

    expectFixedCode(await failureOf(revokeGrants), 'failed');
  });
});
