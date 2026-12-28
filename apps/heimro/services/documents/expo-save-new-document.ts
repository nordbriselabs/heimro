/**
 * Wiring of the save of a new document on the device (#476): what every save of a stored file needs
 * (`expo-stored-file-save.ts`), the access to a picked PDF (`expo-pdf-files.ts`) and the document
 * repository of the screen's data access.
 */
import type { ReadyDataAccess } from '../data-access/data-access';
import { deviceStoredFileSaveDeps } from '../files/expo-stored-file-save';
import { devicePdfFiles } from './expo-pdf-files';
import {
  openNewDocumentSave,
  type NewDocumentRequest,
  type NewDocumentSaveStart,
} from './save-new-document';

/** Opens the save of a new document with the data access the screen shows. */
export function openNewDocumentSaveOnDevice(
  request: NewDocumentRequest,
  access: ReadyDataAccess,
): NewDocumentSaveStart {
  return openNewDocumentSave(request, {
    ...deviceStoredFileSaveDeps(access),
    documents: access.repositories.document,
    pdfFiles: devicePdfFiles(),
  });
}
