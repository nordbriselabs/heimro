import { beforeEach, describe, expect, it, jest } from '@jest/globals';

import { DocumentPickerError, pickDocument } from '../../modules/document-picker';

/** What the fake native module records and does. */
interface FakeNative {
  readonly calls: string[];
  /** If set, `requireNativeModule` throws it instead of returning the module. */
  loadError: Error | null;
  /** If set, the native function rejects with its `thrown`, which may be any value, null included. */
  callError: { readonly thrown: unknown } | null;
  /** What the native function resolves with. */
  result: unknown;
}

// No native module in Jest: `expo` is replaced by a fake whose `requireNativeModule` hands out a
// recording stand-in for `DocumentPicker`.
jest.mock('expo', () => {
  const fake: FakeNative = { calls: [], loadError: null, callError: null, result: null };
  const native = {
    async pickDocument(...args: unknown[]): Promise<unknown> {
      fake.calls.push(`pickDocument ${JSON.stringify(args)}`);
      if (fake.callError !== null) throw fake.callError.thrown;
      return fake.result;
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

const NAME = '0f8fad5b-d9cb-469f-a165-70867728950e.bin';
const COPY = `/data/user/0/de.nordbriselabs.wallory/cache/DocumentPicker/${NAME}`;
const PICKED_URI = 'content://com.example.provider/document/Rechnung-Mustermann.pdf';

/** A native error as Expo hands it to JS, whose texts name the path and the URI. */
function nativeError(code: string): Error {
  const message = `Call to function 'DocumentPicker.pickDocument' has been rejected: ${COPY} ${PICKED_URI}`;
  const error = Object.assign(new Error(message, { cause: new Error(PICKED_URI) }), { code });
  error.stack = `Error: ${message}\n    at ${COPY}`;
  return error;
}

/** Asserts that a pick fails with our own error, with `code`, and no path, URI, text or cause. */
async function expectFixedCode(code: string): Promise<void> {
  const error: unknown = await pickDocument().then(
    () => new Error('expected the pick to fail'),
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(DocumentPickerError);
  const ownError = error as DocumentPickerError;
  expect(ownError.code).toBe(code);
  expect(ownError.message).toBe(`document picker: ${code}`);
  expect(ownError).not.toHaveProperty('cause');
  for (const secret of [COPY, PICKED_URI, 'Rechnung-Mustermann']) {
    expect(ownError.stack ?? '').not.toContain(secret);
  }
  expect(JSON.stringify(Object.entries(ownError))).not.toContain('/');
}

beforeEach(() => {
  fake.calls.length = 0;
  fake.loadError = null;
  fake.callError = null;
  fake.result = COPY;
});

describe('pickDocument', () => {
  it('loads nothing when the file is imported', () => {
    jest.isolateModules(() => {
      const { __fake: isolatedFake } = jest.requireMock<{ __fake: FakeNative }>('expo');

      jest.requireActual('../../modules/document-picker');

      expect(isolatedFake.calls).toEqual([]);
    });
  });

  it('passes nothing in and gives back only the path of the copy', async () => {
    await expect(pickDocument()).resolves.toEqual({ kind: 'picked', path: COPY });

    expect(fake.calls).toEqual(['require DocumentPicker', 'pickDocument []']);
  });

  it.each([[null], [undefined]])('reports %s as cancelled, not as an error', async (result) => {
    fake.result = result;

    await expect(pickDocument()).resolves.toEqual({ kind: 'cancelled' });
  });

  it.each([
    ['a file URI', `file://${COPY}`],
    ['the URI of the picked file', PICKED_URI],
    ['a path outside the folder', `/data/user/0/app/files/data/${NAME}`],
    ['a path in a subfolder', COPY.replace(NAME, `sub/${NAME}`)],
    ['a path with a .. segment', COPY.replace('/cache/', '/cache/../cache/')],
    ['a name that is no UUID', COPY.replace(NAME, 'Rechnung-Mustermann.pdf')],
    ['another ending', COPY.replace('.bin', '.pdf')],
    ['no string', 4],
  ])('refuses %s as the path of a copy', async (_case, result) => {
    fake.result = result;

    await expectFixedCode('failed');
  });

  it.each([
    ['ERR_DOCUMENT_PICKER_NO_PICKER', 'no-picker'],
    ['ERR_DOCUMENT_PICKER_BUSY', 'busy'],
    ['ERR_DOCUMENT_PICKER_UNREADABLE', 'unreadable'],
    ['ERR_DOCUMENT_PICKER_STORAGE_FULL', 'storage-full'],
    ['ERR_DOCUMENT_PICKER_FAILED', 'failed'],
    ['ERR_UNEXPECTED', 'failed'],
    ['toString', 'failed'],
  ])('turns the native %s into %s and drops all its texts', async (native, code) => {
    fake.callError = { thrown: nativeError(native) };

    await expectFixedCode(code);
  });

  it.each([
    ['null', null],
    ['a string', PICKED_URI],
    ['an object without a code', { message: PICKED_URI }],
    ['a code that is no string', { code: 4, message: PICKED_URI }],
  ])('turns %s into failed', async (_case, thrown) => {
    fake.callError = { thrown };

    await expectFixedCode('failed');
  });

  it('is failed when the native module cannot be loaded', async () => {
    fake.loadError = new Error(`Cannot find native module at ${COPY}`);

    await expectFixedCode('failed');
  });
});
