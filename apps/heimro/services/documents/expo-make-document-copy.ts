/**
 * Wiring: the checked one-time copy of a document on the device (ADR-0060 §6), over the file access of
 * support data, expo-crypto, the app's data lock and the real `revokeGrants` of the viewer.
 * Importing this file loads no native module of ours.
 */
import * as Crypto from 'expo-crypto';
import { Paths } from 'expo-file-system';

import { appDataLock } from '../backup/data-lock';
import { createExpoSupportDataFiles } from '../backup/expo-support-data';
import { createNobleSha256 } from '../backup/sha256';
import { DATA_FOLDER, fileUriToPath, joinPath } from '../database/paths';
import { reportCopiesInDevelopment } from './expo-document-copies';
import { revokeGrants } from './expo-document-viewer';
import {
  makeDocumentCopy,
  type DocumentCopyRequest,
  type DocumentCopyResult,
  type DocumentToCopy,
} from './make-document-copy';

/** `makeDocumentCopy` on the device. Rejects only if the app's own folders have no usable path. */
export async function makeLiveDocumentCopy(
  document: DocumentToCopy,
  request?: DocumentCopyRequest,
): Promise<DocumentCopyResult> {
  return makeDocumentCopy({
    ...request,
    document,
    dataDirectory: joinPath(fileUriToPath(Paths.document.uri), DATA_FOLDER),
    files: createExpoSupportDataFiles(),
    lock: appDataLock(),
    randomValues: (array) => {
      Crypto.getRandomValues(array);
    },
    createSha256: createNobleSha256,
    revokeGrants,
    reportError: reportCopiesInDevelopment,
  });
}
