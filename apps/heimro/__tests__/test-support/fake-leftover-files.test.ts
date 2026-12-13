import { describe, expect, it } from '@jest/globals';

import {
  createFakeLeftoverFiles,
  FAKE_DOCUMENT_DIRECTORY,
} from '../../test-support/fake-leftover-files';

// The fake must throw where the real adapter throws, or tests built on it pass for code that
// fails on a device. Synthetic paths only.

const DOCS = FAKE_DOCUMENT_DIRECTORY;

describe('createFakeLeftoverFiles', () => {
  it('refuses entries outside the document directory', () => {
    expect(() => createFakeLeftoverFiles().addFile('/elsewhere/a.zip')).toThrow(
      'fake: outside documents',
    );
  });

  it('throws for an operation on the wrong kind of entry, and changes nothing', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(`${DOCS}/a.zip`, new Uint8Array([1]));
    files.addDirectory(`${DOCS}/folder`);
    const before = files.entries();

    expect(() => files.list(`${DOCS}/a.zip`)).toThrow('fake: not a directory');
    expect(() => files.removeFile(`${DOCS}/folder`)).toThrow('fake: no regular file');
    expect(() => files.removeDirectory(`${DOCS}/a.zip`)).toThrow('fake: no directory');
    expect(() => files.readEnd(`${DOCS}/folder`, 4)).toThrow('fake: no regular file');
    expect(() => files.rename(`${DOCS}/none`, `${DOCS}/b`)).toThrow('fake: source missing');
    expect(() => files.rename(`${DOCS}/a.zip`, `${DOCS}/folder`)).toThrow('fake: target exists');
    expect(() => files.rename(`${DOCS}/a.zip`, `${DOCS}/folder/a.zip`)).toThrow(
      'fake: across folders',
    );
    expect(files.entries()).toEqual(before);
    expect(files.bytesOf(`${DOCS}/folder`)).toBeUndefined();
  });

  it('renames a folder with everything below it', () => {
    const files = createFakeLeftoverFiles();
    files.addFile(`${DOCS}/old/a.zip`, new Uint8Array([7]));

    files.rename(`${DOCS}/old`, `${DOCS}/new`);

    expect(files.entries()).toEqual(['new', 'new/a.zip']);
    expect(files.bytesOf(`${DOCS}/new/a.zip`)).toEqual(new Uint8Array([7]));
  });
});
