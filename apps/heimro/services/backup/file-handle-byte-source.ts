/**
 * Adapter: home-core's `ZipByteSource` over an opened expo-file-system `FileHandle`, so the
 * strict reader of format v1 can read a file on the device. B8 reads the partial file it just
 * wrote through it (ADR-0012 §3, ADR-0020 §1).
 */
import type { ZipByteSource } from '@nordbrise/home-core';

import { InvalidFileHandleError, type ReadableFileHandle } from './file-digest';

/**
 * The source over `handle`. Its size is taken once, now, from the handle itself (the file as
 * opened), never from metadata elsewhere. Each read moves the handle's offset to where it starts,
 * so the reader may read in any order, but one read at a time: home-core's reader awaits every
 * read before it asks for the next. The handle stays the caller's to close.
 *
 * `FileHandle.readBytes` returns fewer bytes only where the file ends and none at or after its
 * end, as the source's contract asks; a read error rejects unchanged.
 *
 * @throws {InvalidFileHandleError} if the handle is closed (size `null`) or its size is no
 *   non-negative safe integer.
 */
export function createFileHandleByteSource(handle: ReadableFileHandle): ZipByteSource {
  const size = handle.size;
  if (size === null || !Number.isSafeInteger(size) || size < 0) {
    throw new InvalidFileHandleError();
  }
  return {
    size,
    read: (offset, length) => {
      handle.offset = offset;
      return handle.readBytes(length);
    },
  };
}
