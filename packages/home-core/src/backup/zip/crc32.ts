/**
 * CRC-32 as ZIP stores it (APPNOTE 4.4.7): the reflected polynomial `0xEDB88320`, initial value
 * and final XOR `0xFFFFFFFF`, the same checksum as zlib's `crc32`. Own code, since home-core has
 * no hashing library (ADR-0012, section 8); a table of 256 values makes it one lookup per byte.
 */

/** The reflected CRC-32 polynomial of ZIP, zlib and PNG. */
const POLYNOMIAL = 0xedb88320;

/** Every bit of a 32-bit value; the start value and final XOR of the checksum. */
const ALL_BITS = 0xffffffff;

const BYTE_VALUES = 256;
const BITS_PER_BYTE = 8;
const LOW_BYTE = 0xff;

/** `TABLE[n]` is the CRC remainder of the byte `n`, so each input byte costs one lookup. */
const TABLE: Uint32Array = buildTable();

function buildTable(): Uint32Array {
  const table = new Uint32Array(BYTE_VALUES);
  for (let byte = 0; byte < BYTE_VALUES; byte += 1) {
    let remainder = byte;
    for (let bit = 0; bit < BITS_PER_BYTE; bit += 1) {
      remainder = remainder & 1 ? (remainder >>> 1) ^ POLYNOMIAL : remainder >>> 1;
    }
    table[byte] = remainder;
  }
  return table;
}

/**
 * The CRC-32 of `bytes`, continued from `previous`, the CRC-32 of everything before them (0 for
 * the start). So a file read in chunks gets its checksum one chunk at a time, with memory that
 * stays flat: `crc32(b, crc32(a))` equals the CRC-32 of `a` followed by `b`.
 *
 * @throws {RangeError} if `previous` is not an unsigned 32-bit integer, so a wrong value is never
 *   folded silently into a checksum that ends up in the archive.
 *
 * @example crc32(asciiBytes('123456789')) // 0xcbf43926
 */
export function crc32(bytes: Uint8Array, previous = 0): number {
  if (!Number.isInteger(previous) || previous < 0 || previous > ALL_BITS) {
    throw new RangeError('previous must be an unsigned 32-bit CRC-32');
  }
  let crc = (previous ^ ALL_BITS) >>> 0;
  // An indexed loop: `for…of` over a typed array goes through its iterator, which engines such as
  // Hermes may not optimise away, and a backup checksums gigabytes. Both indexes are always in
  // range; `?? 0` only satisfies the index types.
  for (let index = 0; index < bytes.length; index += 1) {
    crc = (TABLE[(crc ^ (bytes[index] ?? 0)) & LOW_BYTE] ?? 0) ^ (crc >>> BITS_PER_BYTE);
  }
  return (crc ^ ALL_BITS) >>> 0;
}
