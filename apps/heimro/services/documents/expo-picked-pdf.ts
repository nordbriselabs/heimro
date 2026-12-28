/**
 * Wiring: the pick of a PDF on the device (`picked-pdf.ts`), over the file dialog that backups use too.
 */
import { pickFile } from '../files/expo-document-picker';
import { devicePdfFiles } from './expo-pdf-files';
import { pickPdf, type PdfPick } from './picked-pdf';
import { verifyPickedPdf } from './verified-pdf';

/** `pickPdf` with the file dialog of the system. */
export function pickPdfOnDevice(isWanted: () => boolean): Promise<PdfPick> {
  return pickPdf(isWanted, {
    pickFile,
    // `devicePdfFiles` can throw; `pickPdf` then reports the file as unreadable and deletes the copy.
    check: (copy) => verifyPickedPdf(devicePdfFiles(), copy),
  });
}
