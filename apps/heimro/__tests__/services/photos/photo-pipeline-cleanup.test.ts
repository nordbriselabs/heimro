import { beforeEach, describe, expect, it } from '@jest/globals';

import type { FileStat } from '../../../services/files/file-stat';
import {
  emptyCameraFolder,
  emptyImageManipulatorFolder,
  emptyImagePickerFolder,
  emptyPhotoPipelineFolder,
  PipelineFolderUnexpectedError,
  type PipelineFolderFiles,
} from '../../../services/photos/photo-pipeline-cleanup';
import {
  createFakePipelineFolderFiles,
  type FakePipelineFolderFiles,
} from '../../../test-support/fake-pipeline-folder-files';

const CACHE = '/app/Caches';
const PIPELINE = `${CACHE}/photo-pipeline`;
/** Synthetic pipeline file names (`<uuidv4>.<ext>`). */
const CAPTURE_ORIGINAL = '3b241101-e2bb-4255-8caf-4136c566a962.heic';
const MANIPULATOR_OUTPUT = '9f1c2d3e-4a5b-4c6d-8e7f-0123456789ab.jpg';
const UNKNOWN_EXTENSION = '0a1b2c3d-4e5f-4a6b-9c7d-8e9fa0b1c2d3.bin';
/** Data elsewhere in the sandbox that must survive every case. */
const PHOTO_FILE = '/app/Documents/data/files/photo/0194f3a2-7c1e-7abc-8def-0123456789ab.jpg';
const OTHER_FOLDER = '/app/Documents/data/files/photo';

/** The files with `fileStat` replaced, e.g. by one that throws or answers differently. */
function withFileStat(files: PipelineFolderFiles, fileStat: () => FileStat): PipelineFolderFiles {
  return {
    cacheDirectory: files.cacheDirectory,
    get fileStat() {
      return fileStat();
    },
    list: (path) => files.list(path),
    removeFile: (path) => files.removeFile(path),
    removeEmptyDirectory: (path) => files.removeEmptyDirectory(path),
  };
}

/** The error `empty` threw, or a failure if it threw none. */
function thrownBy(files: PipelineFolderFiles, empty = emptyPhotoPipelineFolder): unknown {
  try {
    empty(files);
  } catch (error) {
    return error;
  }
  throw new Error(`expected ${empty.name} to throw`);
}

describe('emptyImagePickerFolder (step 1a, ADR-0027 addendum on #536)', () => {
  const PICKER = `${CACHE}/ImagePicker`;
  const ANDROID_COPY = `${PICKER}/3b241101-e2bb-4255-8caf-4136c566a962.jpeg`;
  const IOS_COPY = `${PICKER}/9F1C2D3E-4A5B-4C6D-8E7F-0123456789AB.HEIC`;
  let files: FakePipelineFolderFiles;

  beforeEach(() => {
    files = createFakePipelineFolderFiles(CACHE);
    files.addFile(PHOTO_FILE);
  });

  it('does nothing when the folder is absent', () => {
    emptyImagePickerFolder(files);

    expect(files.calls).toEqual([]);
  });

  it('deletes whole and partial copies one by one, then the empty folder', () => {
    files.addFile(ANDROID_COPY);
    // A copy that broke off has the same name form and no bytes yet.
    files.addFile(IOS_COPY);
    files.stat.addFile(IOS_COPY, 0);

    emptyImagePickerFolder(files);

    expect(files.calls).toEqual([
      `list ${PICKER}`,
      `removeFile ${ANDROID_COPY}`,
      `removeFile ${IOS_COPY}`,
      `removeEmptyDirectory ${PICKER}`,
    ]);
    expect(files.has(PICKER)).toBe(false);
    expect(files.has(PHOTO_FILE)).toBe(true);
  });

  it('deletes nothing when a symbolic link sits at the folder name', () => {
    const target = `${OTHER_FOLDER}/3b241101-e2bb-4255-8caf-4136c566a962.jpeg`;
    files.addFile(target);
    files.addSymlink(PICKER, OTHER_FOLDER);

    const error = thrownBy(files, emptyImagePickerFolder);

    expect((error as PipelineFolderUnexpectedError).reason).toBe('not-a-folder');
    expect(files.calls).toEqual([]);
    expect(files.has(target)).toBe(true);
  });

  it('deletes nothing when the real path differs (a link in a parent folder)', () => {
    files.addFile(ANDROID_COPY);
    const moved: FileStat = {
      lstat: (path) => files.stat.lstat(path),
      realpath: (path) => (path === PICKER ? OTHER_FOLDER : files.stat.realpath(path)),
    };

    const error = thrownBy(
      withFileStat(files, () => moved),
      emptyImagePickerFolder,
    );

    expect((error as PipelineFolderUnexpectedError).reason).toBe('not-a-folder');
    expect(files.calls).toEqual([]);
  });

  it('keeps every foreign entry and the folder, deletes the copies, and fails without a name', () => {
    const link = `${PICKER}/0A1B2C3D-4E5F-4A6B-9C7D-8E9FA0B1C2D3.jpg`;
    const folder = `${PICKER}/0a1b2c3d-4e5f-4a6b-9c7d-8e9fa0b1c2d3.jpeg`;
    files.addFile(ANDROID_COPY);
    files.addSymlink(link, PHOTO_FILE);
    files.addFile(`${folder}/${CAPTURE_ORIGINAL}`);
    files.addFile(`${PICKER}/IMG_0001.HEIC`);

    const error = thrownBy(files, emptyImagePickerFolder) as PipelineFolderUnexpectedError;

    expect(error).toBeInstanceOf(PipelineFolderUnexpectedError);
    expect(error.reason).toBe('unknown-entry');
    expect(error.message).not.toMatch(/IMG|ImagePicker|Caches/);
    expect(files.calls).toEqual([`list ${PICKER}`, `removeFile ${ANDROID_COPY}`]);
    expect(files.stat.lstat(link)).toEqual({ type: 'symlink' });
    expect(files.has(`${folder}/${CAPTURE_ORIGINAL}`)).toBe(true);
    expect(files.has(`${PICKER}/IMG_0001.HEIC`)).toBe(true);
    expect(files.has(PHOTO_FILE)).toBe(true);
  });

  it('deletes nothing when FileStat throws', () => {
    files.addFile(ANDROID_COPY);
    const failure = new Error('EIO');
    files.stat.failOn('lstat', PICKER, failure);

    expect(thrownBy(files, emptyImagePickerFolder)).toBe(failure);
    expect(files.calls).toEqual([]);
  });

  it('leaves the pipeline folder alone', () => {
    files.addFile(`${PIPELINE}/${CAPTURE_ORIGINAL}`);
    files.addFile(ANDROID_COPY);

    emptyImagePickerFolder(files);

    expect(files.has(`${PIPELINE}/${CAPTURE_ORIGINAL}`)).toBe(true);
  });
});

describe.each([
  { empty: emptyCameraFolder, folderName: 'Camera' },
  { empty: emptyImageManipulatorFolder, folderName: 'ImageManipulator' },
])('$empty.name (step 1a, ADR-0027 addendum on #542)', ({ empty, folderName }) => {
  const FOLDER = `${CACHE}/${folderName}`;
  const ANDROID_FILE = `${FOLDER}/3b241101-e2bb-4255-8caf-4136c566a962.jpg`;
  const IOS_FILE = `${FOLDER}/9F1C2D3E-4A5B-4C6D-8E7F-0123456789AB.jpg`;
  let files: FakePipelineFolderFiles;

  beforeEach(() => {
    files = createFakePipelineFolderFiles(CACHE);
    files.addFile(PHOTO_FILE);
  });

  it('does nothing when the folder is absent', () => {
    empty(files);

    expect(files.calls).toEqual([]);
  });

  it('deletes whole and partial files one by one, then the empty folder', () => {
    files.addFile(IOS_FILE);
    // A write that broke off on Android has the same name and only a part of the bytes, or none.
    files.addFile(ANDROID_FILE);
    files.stat.addFile(ANDROID_FILE, 0);

    empty(files);

    expect(files.calls).toEqual([
      `list ${FOLDER}`,
      `removeFile ${IOS_FILE}`,
      `removeFile ${ANDROID_FILE}`,
      `removeEmptyDirectory ${FOLDER}`,
    ]);
    expect(files.has(FOLDER)).toBe(false);
    expect(files.has(PHOTO_FILE)).toBe(true);
  });

  it('deletes nothing when a symbolic link sits at the folder name', () => {
    const target = `${OTHER_FOLDER}/3b241101-e2bb-4255-8caf-4136c566a962.jpg`;
    files.addFile(target);
    files.addSymlink(FOLDER, OTHER_FOLDER);

    const error = thrownBy(files, empty);

    expect((error as PipelineFolderUnexpectedError).reason).toBe('not-a-folder');
    expect(files.calls).toEqual([]);
    expect(files.has(target)).toBe(true);
  });

  it('deletes nothing when a file sits at the folder name', () => {
    files.addFile(FOLDER);

    const error = thrownBy(files, empty);

    expect((error as PipelineFolderUnexpectedError).reason).toBe('not-a-folder');
    expect(files.calls).toEqual([]);
    expect(files.has(FOLDER)).toBe(true);
  });

  it('deletes nothing when the real path differs (a link in a parent folder)', () => {
    files.addFile(ANDROID_FILE);
    const moved: FileStat = {
      lstat: (path) => files.stat.lstat(path),
      realpath: (path) => (path === FOLDER ? OTHER_FOLDER : files.stat.realpath(path)),
    };

    const error = thrownBy(
      withFileStat(files, () => moved),
      empty,
    );

    expect((error as PipelineFolderUnexpectedError).reason).toBe('not-a-folder');
    expect(files.calls).toEqual([]);
    expect(files.has(ANDROID_FILE)).toBe(true);
  });

  it('keeps every foreign entry and the folder, deletes its own files, and fails without a name', () => {
    const link = `${FOLDER}/0A1B2C3D-4E5F-4A6B-9C7D-8E9FA0B1C2D3.jpg`;
    const folder = `${FOLDER}/0a1b2c3d-4e5f-4a6b-9c7d-8e9fa0b1c2d3.jpg`;
    const otherFormat = `${FOLDER}/1a1b2c3d-4e5f-4a6b-9c7d-8e9fa0b1c2d3.png`;
    files.addFile(ANDROID_FILE);
    files.addSymlink(link, PHOTO_FILE);
    files.addFile(`${folder}/${CAPTURE_ORIGINAL}`);
    files.addFile(`${FOLDER}/IMG_0001.jpg`);
    files.addFile(otherFormat);

    const error = thrownBy(files, empty) as PipelineFolderUnexpectedError;

    expect(error).toBeInstanceOf(PipelineFolderUnexpectedError);
    expect(error.reason).toBe('unknown-entry');
    expect(error.message).not.toMatch(/IMG|Camera|ImageManipulator|Caches/);
    expect(files.calls).toEqual([`list ${FOLDER}`, `removeFile ${ANDROID_FILE}`]);
    expect(files.stat.lstat(link)).toEqual({ type: 'symlink' });
    expect(files.has(`${folder}/${CAPTURE_ORIGINAL}`)).toBe(true);
    expect(files.has(`${FOLDER}/IMG_0001.jpg`)).toBe(true);
    expect(files.has(otherFormat)).toBe(true);
    expect(files.has(PHOTO_FILE)).toBe(true);
  });

  it('deletes nothing when FileStat throws', () => {
    files.addFile(ANDROID_FILE);
    const failure = new Error('EIO');
    files.stat.failOn('lstat', FOLDER, failure);

    expect(thrownBy(files, empty)).toBe(failure);
    expect(files.calls).toEqual([]);
    expect(files.has(ANDROID_FILE)).toBe(true);
  });

  it('deletes nothing when FileStat cannot be used at all', () => {
    files.addFile(ANDROID_FILE);
    const failure = new Error('no native module');
    const unusable = withFileStat(files, () => {
      throw failure;
    });

    expect(thrownBy(unusable, empty)).toBe(failure);
    expect(files.calls).toEqual([]);
  });

  it('leaves the other photo folders of the cache alone', () => {
    const others = ['photo-pipeline', 'ImagePicker', 'Camera', 'ImageManipulator']
      .filter((name) => name !== folderName)
      .map((name) => `${CACHE}/${name}/3b241101-e2bb-4255-8caf-4136c566a962.jpg`);
    for (const other of others) files.addFile(other);
    files.addFile(ANDROID_FILE);

    empty(files);

    expect(files.has(ANDROID_FILE)).toBe(false);
    for (const other of others) expect(files.has(other)).toBe(true);
  });
});

describe.each([
  {
    empty: emptyPhotoPipelineFolder,
    folder: PIPELINE,
    names: [CAPTURE_ORIGINAL, MANIPULATOR_OUTPUT],
  },
  {
    empty: emptyCameraFolder,
    folder: `${CACHE}/Camera`,
    names: ['9F1C2D3E-4A5B-4C6D-8E7F-0123456789AB.jpg', MANIPULATOR_OUTPUT],
  },
  {
    empty: emptyImageManipulatorFolder,
    folder: `${CACHE}/ImageManipulator`,
    names: ['9F1C2D3E-4A5B-4C6D-8E7F-0123456789AB.jpg', MANIPULATOR_OUTPUT],
  },
  {
    empty: emptyImagePickerFolder,
    folder: `${CACHE}/ImagePicker`,
    names: ['9F1C2D3E-4A5B-4C6D-8E7F-0123456789AB.HEIC', CAPTURE_ORIGINAL.replace('heic', 'jpeg')],
  },
])('$empty.name after an error on one file (#539)', ({ empty, folder, names }) => {
  const [first, second] = names.map((name) => `${folder}/${name}`) as [string, string];
  let files: FakePipelineFolderFiles;

  beforeEach(() => {
    files = createFakePipelineFolderFiles(CACHE);
    files.addFile(first);
    files.addFile(second);
  });

  /** The files with a `removeFile` that throws the error `failures` holds for a path. */
  function withFailingDelete(failures: ReadonlyMap<string, Error>): PipelineFolderFiles {
    return {
      ...withFileStat(files, () => files.stat),
      removeFile: (path) => {
        const failure = failures.get(path);
        if (failure !== undefined) throw failure;
        files.removeFile(path);
      },
    };
  }

  it('deletes the second file when the first cannot be deleted, then passes the error on', () => {
    const failure = new Error('EBUSY');

    expect(thrownBy(withFailingDelete(new Map([[first, failure]])), empty)).toBe(failure);
    expect(files.has(first)).toBe(true);
    expect(files.has(second)).toBe(false);
    expect(files.calls).toEqual([`list ${folder}`, `removeFile ${second}`]);
  });

  it('deletes the second file when lstat throws on the first, which stays', () => {
    const failure = new Error('EACCES');
    files.stat.failOn('lstat', first, failure);

    expect(thrownBy(files, empty)).toBe(failure);
    expect(files.has(first)).toBe(true);
    expect(files.has(second)).toBe(false);
    expect(files.calls).toEqual([`list ${folder}`, `removeFile ${second}`]);
  });

  it('throws the first of several errors', () => {
    const lstatFailure = new Error('EACCES');
    files.stat.failOn('lstat', first, lstatFailure);

    const error = thrownBy(withFailingDelete(new Map([[second, new Error('EBUSY')]])), empty);

    expect(error).toBe(lstatFailure);
    expect(files.calls).toEqual([`list ${folder}`]);
  });

  it('throws the error of a file rather than unknown-entry, whichever comes first', () => {
    const failure = new Error('EBUSY');
    const foreign = `${folder}/notes.txt`;
    const failing = withFailingDelete(new Map([[first, failure]]));
    files.addFile(foreign);

    expect(thrownBy(failing, empty)).toBe(failure);
    const foreignFirst = { ...failing, list: () => ['notes.txt', ...names] };
    files.addFile(second);
    expect(thrownBy(foreignFirst, empty)).toBe(failure);

    expect(files.has(foreign)).toBe(true);
    expect(files.has(second)).toBe(false);
    expect(files.has(folder)).toBe(true);
  });
});

describe('emptyPhotoPipelineFolder (step 1a, ADR-0027 §8)', () => {
  let files: FakePipelineFolderFiles;

  beforeEach(() => {
    files = createFakePipelineFolderFiles(CACHE);
    files.addFile(PHOTO_FILE);
  });

  it('does nothing when the folder is absent', () => {
    emptyPhotoPipelineFolder(files);

    expect(files.calls).toEqual([]);
    expect(files.has(PHOTO_FILE)).toBe(true);
  });

  it('deletes every pipeline file one by one, then the empty folder (after a crash)', () => {
    for (const name of [CAPTURE_ORIGINAL, MANIPULATOR_OUTPUT, UNKNOWN_EXTENSION]) {
      files.addFile(`${PIPELINE}/${name}`);
    }

    emptyPhotoPipelineFolder(files);

    expect(files.has(PIPELINE)).toBe(false);
    expect(files.stat.lstat(PIPELINE)).toBeNull();
    expect(files.calls).toEqual([
      `list ${PIPELINE}`,
      `removeFile ${PIPELINE}/${CAPTURE_ORIGINAL}`,
      `removeFile ${PIPELINE}/${MANIPULATOR_OUTPUT}`,
      `removeFile ${PIPELINE}/${UNKNOWN_EXTENSION}`,
      `removeEmptyDirectory ${PIPELINE}`,
    ]);
    expect(files.has(PHOTO_FILE)).toBe(true);
  });

  it('removes an empty folder', () => {
    files.addDirectory(PIPELINE);

    emptyPhotoPipelineFolder(files);

    expect(files.has(PIPELINE)).toBe(false);
  });

  it('deletes nothing when a symbolic link sits at the folder name', () => {
    files.addSymlink(PIPELINE, OTHER_FOLDER);
    files.addFile(`${OTHER_FOLDER}/${CAPTURE_ORIGINAL}`);

    const error = thrownBy(files);

    expect(error).toBeInstanceOf(PipelineFolderUnexpectedError);
    expect((error as PipelineFolderUnexpectedError).reason).toBe('not-a-folder');
    expect(files.calls).toEqual([]);
    expect(files.has(`${OTHER_FOLDER}/${CAPTURE_ORIGINAL}`)).toBe(true);
    expect(files.stat.lstat(PIPELINE)).toEqual({ type: 'symlink' });
  });

  it.each<[string, (path: string) => void]>([
    ['a regular file', (path) => files.addFile(path)],
    ['another entry type', (path) => files.addOther(path)],
  ])('deletes nothing when %s sits at the folder name', (_label, add) => {
    add(PIPELINE);

    const error = thrownBy(files);

    expect((error as PipelineFolderUnexpectedError).reason).toBe('not-a-folder');
    expect(files.calls).toEqual([]);
    expect(files.has(PIPELINE)).toBe(true);
  });

  it('deletes nothing when the real path differs (a link in a parent folder)', () => {
    files.addFile(`${PIPELINE}/${CAPTURE_ORIGINAL}`);
    const moved: FileStat = {
      lstat: (path) => files.stat.lstat(path),
      realpath: (path) =>
        path === PIPELINE ? '/app/Documents/data/files/photo' : files.stat.realpath(path),
    };

    const error = thrownBy(withFileStat(files, () => moved));

    expect((error as PipelineFolderUnexpectedError).reason).toBe('not-a-folder');
    expect(files.calls).toEqual([]);
    expect(files.has(`${PIPELINE}/${CAPTURE_ORIGINAL}`)).toBe(true);
  });

  it('keeps a link, a sub-folder, a wrongly named file and another type, deletes the rest, and fails', () => {
    files.addFile(`${PIPELINE}/${CAPTURE_ORIGINAL}`);
    // A link named like a pipeline file, pointing to a stored photo.
    files.addSymlink(`${PIPELINE}/${MANIPULATOR_OUTPUT}`, PHOTO_FILE);
    // A folder named like a pipeline file, with a pipeline-named file inside.
    files.addFile(`${PIPELINE}/${UNKNOWN_EXTENSION}/${CAPTURE_ORIGINAL}`);
    files.addFile(`${PIPELINE}/notes.txt`);
    files.addFile(`${PIPELINE}/${CAPTURE_ORIGINAL.toUpperCase()}`);
    files.addOther(`${PIPELINE}/0a1b2c3d-4e5f-4a6b-9c7d-8e9fa0b1c2d4.jpg`);

    const error = thrownBy(files);

    expect(error).toBeInstanceOf(PipelineFolderUnexpectedError);
    expect((error as PipelineFolderUnexpectedError).reason).toBe('unknown-entry');
    expect(files.has(`${PIPELINE}/${CAPTURE_ORIGINAL}`)).toBe(false);
    expect(files.stat.lstat(`${PIPELINE}/${MANIPULATOR_OUTPUT}`)).toEqual({ type: 'symlink' });
    expect(files.has(`${PIPELINE}/${UNKNOWN_EXTENSION}/${CAPTURE_ORIGINAL}`)).toBe(true);
    expect(files.has(`${PIPELINE}/notes.txt`)).toBe(true);
    expect(files.has(`${PIPELINE}/${CAPTURE_ORIGINAL.toUpperCase()}`)).toBe(true);
    expect(files.has(`${PIPELINE}/0a1b2c3d-4e5f-4a6b-9c7d-8e9fa0b1c2d4.jpg`)).toBe(true);
    expect(files.has(PIPELINE)).toBe(true);
    expect(files.has(PHOTO_FILE)).toBe(true);
    // Only the one pipeline file was deleted; the folder was neither entered nor removed.
    expect(files.calls).toEqual([`list ${PIPELINE}`, `removeFile ${PIPELINE}/${CAPTURE_ORIGINAL}`]);
  });

  it('deletes nothing when FileStat throws on the folder', () => {
    files.addFile(`${PIPELINE}/${CAPTURE_ORIGINAL}`);
    const failure = new Error('EIO');
    files.stat.failOn('lstat', PIPELINE, failure);

    expect(thrownBy(files)).toBe(failure);
    expect(files.calls).toEqual([]);
    expect(files.has(`${PIPELINE}/${CAPTURE_ORIGINAL}`)).toBe(true);
  });

  it('deletes nothing when FileStat cannot be loaded', () => {
    files.addFile(`${PIPELINE}/${CAPTURE_ORIGINAL}`);
    const unavailable = new Error('FileStat unavailable');

    const error = thrownBy(
      withFileStat(files, () => {
        throw unavailable;
      }),
    );

    expect(error).toBe(unavailable);
    expect(files.calls).toEqual([]);
    expect(files.has(`${PIPELINE}/${CAPTURE_ORIGINAL}`)).toBe(true);
  });

  it('passes on the error of an entry FileStat cannot read, and keeps the folder', () => {
    files.addFile(`${PIPELINE}/${CAPTURE_ORIGINAL}`);
    files.addFile(`${PIPELINE}/${MANIPULATOR_OUTPUT}`);
    const failure = new Error('EACCES');
    files.stat.failOn('lstat', `${PIPELINE}/${MANIPULATOR_OUTPUT}`, failure);

    expect(thrownBy(files)).toBe(failure);
    expect(files.has(`${PIPELINE}/${MANIPULATOR_OUTPUT}`)).toBe(true);
    expect(files.has(PIPELINE)).toBe(true);
  });

  it('passes on a failed delete and keeps the folder', () => {
    files.addFile(`${PIPELINE}/${CAPTURE_ORIGINAL}`);
    const failure = new Error('EBUSY');
    const failing: PipelineFolderFiles = {
      ...withFileStat(files, () => files.stat),
      removeFile: () => {
        throw failure;
      },
    };

    expect(thrownBy(failing)).toBe(failure);
    expect(files.has(PIPELINE)).toBe(true);
  });

  it('names no path and no file name in its errors', () => {
    files.addFile(`${PIPELINE}/notes.txt`);
    const unknownEntry = thrownBy(files) as PipelineFolderUnexpectedError;
    const notAFolder = new PipelineFolderUnexpectedError('not-a-folder');

    for (const error of [unknownEntry, notAFolder]) {
      const shown = JSON.stringify({ ...error, message: error.message, name: error.name });
      expect(shown).not.toMatch(/\/|notes|photo-pipeline|Caches/);
      expect(error.code).toBe('pipelineFolderUnexpected');
    }
  });
});
