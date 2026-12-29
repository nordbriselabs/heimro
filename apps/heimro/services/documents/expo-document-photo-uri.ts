/**
 * Wiring: where the stored photo of a document lies on the device, to show it in the app (ADR-0060
 * §5). It names the stored file itself, for reading only: no copy is made, and the content is not
 * checked. That check guards what leaves Heimro (`make-document-copy.ts`).
 */
import { Paths } from 'expo-file-system';

import { isInDocumentFolder } from '../files/stored-file-path';
import { storedFileUri, type ResolveStoredFileUri } from '../files/stored-file-uri';

/**
 * The `file://` URI of a document's photo, or null for a path outside `data/files/document/`: only a
 * row of a crafted backup has one, and it could name a wall photo.
 */
export const liveDocumentPhotoUri: ResolveStoredFileUri = (filePath) =>
  isInDocumentFolder(filePath) ? storedFileUri(Paths.document.uri, filePath) : null;
