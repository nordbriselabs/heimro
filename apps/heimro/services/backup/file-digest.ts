/**
 * B6, the hash pass (ADR-0012, section 3): every file of a backup is read once, front to back,
 * and that one pass yields its size, SHA-256 and CRC-32, which the manifest and the ZIP headers
 * need before anything is written.
 */
import { crc32, ZIP_READ_CHUNK_BYTES } from '@nordbrise/home-core';
import type { FileHandle } from 'expo-file-system';

import type { CreateSha256 } from './sha256';

/**
 * The part of expo-file-system's `FileHandle` the read stream uses, so a real handle fits as it
 * is and tests pass a fake. The caller opens the handle and closes it afterwards, also when the
 * read fails.
 */
export type ReadableFileHandle = Pick<FileHandle, 'offset' | 'size' | 'readBytes'>;

/** What one pass over a file yields. */
export interface FileDigest {
  /** Bytes read: the size of the file when it was opened. */
  readonly size: number;
  /** SHA-256 as 64 lower-case hex characters, as the manifest stores it. */
  readonly sha256: string;
  /** CRC-32 as ZIP stores it, an unsigned 32-bit integer. */
  readonly crc32: number;
}

/** A read returned no bytes before the file's size was reached: the file got shorter. */
export class FileTruncatedError extends Error {
  override readonly name = 'FileTruncatedError';
  readonly code = 'fileTruncated';

  constructor() {
    super('the file ended before its size was read');
  }
}

/**
 * The handle broke its contract: it was closed (size `null`), its size is no non-negative safe
 * integer, or a read returned more bytes than asked for. A wiring error of the app, never the
 * user's file. The message names neither path nor bytes.
 */
export class InvalidFileHandleError extends Error {
  override readonly name = 'InvalidFileHandleError';
  readonly code = 'invalidFileHandle';

  constructor() {
    super('the file handle returned a value outside its contract');
  }
}

/**
 * Reads the whole file behind `handle` from byte 0, in reads of at most `ZIP_READ_CHUNK_BYTES`
 * (Android reserves the whole requested length up front), and hands each chunk to `onChunk` in
 * order. The size is taken once, when the read starts. A promise `onChunk` returns (B7 writes the
 * chunk) is awaited before the next read, so chunks never overtake each other.
 *
 * @throws {FileTruncatedError} if a read returns no bytes before the size is reached.
 * @throws {InvalidFileHandleError} if the handle is closed or returns more than asked for.
 * @returns the number of bytes read, which equals the size.
 */
export async function readFileChunks(
  handle: ReadableFileHandle,
  onChunk: (chunk: Uint8Array) => void | Promise<void>,
): Promise<number> {
  const size = handle.size;
  if (size === null || !Number.isSafeInteger(size) || size < 0) {
    throw new InvalidFileHandleError();
  }
  handle.offset = 0;
  let read = 0;
  while (read < size) {
    const length = Math.min(ZIP_READ_CHUNK_BYTES, size - read);
    const chunk = await handle.readBytes(length);
    if (chunk.length > length) throw new InvalidFileHandleError();
    if (chunk.length === 0) throw new FileTruncatedError();
    await onChunk(chunk);
    read += chunk.length;
  }
  return read;
}

/**
 * B6 for one file: size, SHA-256 and CRC-32 in a single pass of `readFileChunks`.
 *
 * @throws what `readFileChunks` throws; a hash error is passed on unchanged.
 */
export async function digestFile(
  handle: ReadableFileHandle,
  createSha256: CreateSha256,
): Promise<FileDigest> {
  const hash = createSha256();
  let checksum = 0;
  const size = await readFileChunks(handle, (chunk) => {
    hash.update(chunk);
    checksum = crc32(chunk, checksum);
  });
  return { size, sha256: hash.digestHex(), crc32: checksum };
}
