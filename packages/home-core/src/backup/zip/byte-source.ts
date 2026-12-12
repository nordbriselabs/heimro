/**
 * Reading an archive from the app's file, front to back. home-core has no file system: the app
 * passes a `ZipByteSource` (an Adapter over expo-file-system's `FileHandle`), and
 * `SequentialReader` reads it in chunks of at most `ZIP_READ_CHUNK_BYTES`.
 */

/**
 * Most bytes asked for in one read: 1 MiB, because Android reserves the whole requested size up
 * front (#58, "Reader-Präzision"), and a read of a whole photo or database would need that much
 * memory at once.
 */
export const ZIP_READ_CHUNK_BYTES = 1024 * 1024;

/**
 * Adapter: the archive file to read, as the app opened it. Its size comes from the file itself
 * (the copy in the cache), never from the metadata of the file picker.
 */
export interface ZipByteSource {
  /** Size of the file in bytes; a non-negative safe integer. */
  readonly size: number;
  /**
   * Up to `length` bytes from `offset` on. Fewer only where the file ends, none at or after its
   * end (`FileHandle.readBytes` returns an empty array there). Never more than `length`. A read
   * error rejects; home-core passes it on unchanged.
   */
  read(offset: number, length: number): Promise<Uint8Array>;
}

/**
 * The source returned more bytes than asked for, or no `Uint8Array`. A wiring error of the app's
 * adapter, never the archive's; kept out of the public API. It names neither offset nor bytes.
 */
export class InvalidZipSourceReadError extends Error {
  override readonly name = 'InvalidZipSourceReadError';
  readonly code = 'invalidZipSourceRead';

  constructor() {
    super('the ZIP byte source returned a read outside its contract');
  }
}

/**
 * Reads a `ZipByteSource` front to back, one chunk ahead, so small records and the data around
 * them cost one read of the source instead of one per record.
 */
export class SequentialReader {
  private buffer: Uint8Array = new Uint8Array(0);
  private bufferStart: number;

  constructor(
    private readonly source: ZipByteSource,
    /** Offset of the first byte to read. */
    start = 0,
  ) {
    this.bufferStart = start;
  }

  /** Offset of the next byte `read` returns. */
  get position(): number {
    return this.bufferStart;
  }

  /**
   * The next bytes, at most `maxLength` (≥ 1) and at least one, or an empty array where the
   * source ends. The array may be a view into a chunk of the source; it is never written to.
   */
  async read(maxLength: number): Promise<Uint8Array> {
    if (this.buffer.length === 0) this.buffer = await this.readChunk();
    const bytes = this.buffer.subarray(0, maxLength);
    this.buffer = this.buffer.subarray(bytes.length);
    this.bufferStart += bytes.length;
    return bytes;
  }

  /** Exactly the next `length` bytes, or null if the source ends before them. */
  async readExactly(length: number): Promise<Uint8Array | null> {
    const result = new Uint8Array(length);
    let filled = 0;
    while (filled < length) {
      const bytes = await this.read(length - filled);
      if (bytes.length === 0) return null;
      result.set(bytes, filled);
      filled += bytes.length;
    }
    return result;
  }

  /**
   * Whether the next bytes are exactly `expected`, one part after the other. Stops at the first
   * byte that differs or where the source ends; the position is then somewhere inside the parts.
   */
  async matches(expected: Iterable<Uint8Array>): Promise<boolean> {
    for (const part of expected) {
      let checked = 0;
      while (checked < part.length) {
        const bytes = await this.read(part.length - checked);
        if (bytes.length === 0) return false;
        if (!equalBytes(bytes, part.subarray(checked, checked + bytes.length))) return false;
        checked += bytes.length;
      }
    }
    return true;
  }

  private async readChunk(): Promise<Uint8Array> {
    const bytes = await this.source.read(this.bufferStart, ZIP_READ_CHUNK_BYTES);
    if (!(bytes instanceof Uint8Array) || bytes.length > ZIP_READ_CHUNK_BYTES) {
      throw new InvalidZipSourceReadError();
    }
    return bytes;
  }
}

/** Whether `a` and `b` hold the same bytes. */
export function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) return false;
  }
  return true;
}
