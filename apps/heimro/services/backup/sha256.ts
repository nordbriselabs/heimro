/**
 * The SHA-256 port of the backup (ADR-0012, section 8): the backup and the restore hash each entry
 * through it, chunk by chunk, so memory stays flat however large a file is. The implementation is
 * @noble/hashes; if it is too slow on a device (nordbriselabs/heimro#59 measures), only the
 * adapter changes, never the digests the manifest stores.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

/** A running SHA-256 over the chunks of one entry. */
export interface Sha256Hash {
  /** Adds the next chunk. The chunk may be a view into a larger buffer; it is not changed. */
  update(chunk: Uint8Array): void;
  /**
   * The digest of every chunk given so far, as 64 lower-case hex characters, the form the
   * manifest stores (`SHA256_PATTERN`). Called once; the hash takes no chunk after it.
   */
  digestHex(): string;
}

/** Port: starts a new, empty SHA-256. Injected, so tests can pass a fake. */
export type CreateSha256 = () => Sha256Hash;

/** Adapter: the SHA-256 port over @noble/hashes. */
export const createNobleSha256: CreateSha256 = () => {
  const hash = sha256.create();
  return {
    update: (chunk) => {
      hash.update(chunk);
    },
    digestHex: () => bytesToHex(hash.digest()),
  };
};
