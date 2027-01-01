/**
 * Reads the entries of a stored ZIP for Jest. Outside `__tests__/`, because Jest runs every file there as a
 * test file. Import it from tests only.
 */

/**
 * The entries of a stored ZIP by name, in their order, read here from its local headers alone and not with
 * the reader under test.
 */
export function entriesOf(zip: Uint8Array): Map<string, Uint8Array> {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.length);
  const entries = new Map<string, Uint8Array>();
  let at = 0;
  while (view.getUint32(at, true) === 0x04034b50) {
    const nameAt = at + 30;
    const dataAt = nameAt + view.getUint16(at + 26, true) + view.getUint16(at + 28, true);
    const name = String.fromCharCode(
      ...zip.subarray(nameAt, nameAt + view.getUint16(at + 26, true)),
    );
    const end = dataAt + view.getUint32(at + 18, true);
    entries.set(name, zip.slice(dataAt, end));
    at = end;
  }
  return entries;
}
