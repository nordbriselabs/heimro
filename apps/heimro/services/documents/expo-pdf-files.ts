/**
 * Wiring: how a picked PDF is checked (`verified-pdf.ts`) and compared after it was stored
 * (`stored-files.ts`) on the device: the cache folder, `FileStat`, expo-file-system for reading and the
 * SHA-256. Importing this file loads no native module of ours: `fileStat` loads it on first use.
 */
import { createExpoSupportDataFiles } from '../backup/expo-support-data';
import { createNobleSha256 } from '../backup/sha256';
import type { PdfCheckDeps } from './verified-pdf';

export function devicePdfFiles(): PdfCheckDeps {
  // The support data adapter has exactly the read access that is needed.
  const files = createExpoSupportDataFiles();
  return {
    cacheDirectory: files.cacheDirectory,
    // Read inside the check, which maps a module that does not load to its failure.
    get fileStat() {
      return files.fileStat;
    },
    openForReading: (path) => files.openForReading(path),
    createSha256: createNobleSha256,
  };
}
