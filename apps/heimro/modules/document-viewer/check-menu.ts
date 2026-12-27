/**
 * The dev-menu items for the device checks of ADR-0060 §10 (#558): one opens a synthetic PDF from
 * `<cache>/document-out/`, the other calls `revokeGrants()`. They are two items because the check
 * needs time in between: the PDF app must first read the copy, and then no longer be able to while
 * the copy still exists.
 *
 * Only `app/_layout.tsx` uses this file, inside `__DEV__`, so Metro drops it from release bundles.
 * The items join the `registerDevMenuItems` call of the `stored-file-stat` self-test, which replaces
 * every item registered before. Registering loads no native module; only tapping an item does. The
 * result goes to the Metro log, without any path.
 */
import * as Crypto from 'expo-crypto';
import type { ExpoDevMenuItem } from 'expo-dev-client';
import { Directory, File, Paths } from 'expo-file-system';

import { randomFolderName } from '../../services/backup/cache-copies';
import { fileUriToPath, joinPath, pathToFileUri } from '../../services/database/paths';
import { DocumentViewerError, openPdf, revokeGrants } from './index';

/** The dev-menu labels. A developer tool, not app UI, so they are no i18n texts. */
export const OPEN_PDF_MENU_ITEM = 'Document viewer: open test PDF';
export const REVOKE_GRANTS_MENU_ITEM = 'Document viewer: revoke grants';

/** The folder of the copies in the cache, and one of its fixed file names (ADR-0060 §6). */
const COPIES_FOLDER = 'document-out';
const FILE_NAME = 'Heimro-Dokument.pdf';

/**
 * How long opening waits after the tap. On iOS the dev menu is a window of its own that is still
 * closing then; the module opens nothing over a screen that is going away and would say `failed`.
 */
const MENU_CLOSE_MS = 1000;

/** The two dev-menu items, for the self-test's `registerDevMenuItems` call. */
export const documentViewerCheckItems: readonly ExpoDevMenuItem[] = Object.freeze([
  { name: OPEN_PDF_MENU_ITEM, callback: openSyntheticPdfAndLog, shouldCollapse: true },
  { name: REVOKE_GRANTS_MENU_ITEM, callback: revokeGrantsAndLog, shouldCollapse: true },
]);

/** Writes a new synthetic PDF, opens it and logs how that ended. Never rejects. */
export async function openSyntheticPdfAndLog(): Promise<void> {
  try {
    const path = await writeSyntheticPdf();
    await new Promise<void>((resolve) => {
      setTimeout(resolve, MENU_CLOSE_MS);
    });
    await openPdf(path);
    console.info('document-viewer check: handed over');
  } catch (error: unknown) {
    logFailure(error, 'the PDF could not be written');
  }
}

/** Calls `revokeGrants()` and logs how that ended. */
export function revokeGrantsAndLog(): void {
  try {
    revokeGrants();
    console.info('document-viewer check: grants revoked (nothing to do on iOS)');
  } catch (error: unknown) {
    logFailure(error, 'revoking failed');
  }
}

/** Logs the module's fixed code, or `otherwise` for any other error, whose text could hold a path. */
function logFailure(error: unknown, otherwise: string): void {
  const reason = error instanceof DocumentViewerError ? error.code : otherwise;
  console.warn(`document-viewer check: ${reason}`);
}

/** Writes the PDF to a new random folder, as a real copy has one, and returns its path. */
async function writeSyntheticPdf(): Promise<string> {
  const folderName = randomFolderName((array) => {
    Crypto.getRandomValues(array);
  });
  const root = joinPath(fileUriToPath(Paths.cache.uri), COPIES_FOLDER);
  const folder = joinPath(root, folderName);
  new Directory(pathToFileUri(folder)).create({ intermediates: true });
  const path = joinPath(folder, FILE_NAME);
  const file = new File(pathToFileUri(path));
  file.create();
  await file.write(syntheticPdf());
  return path;
}

/** A one-page PDF with a line of text and no user data. ASCII only, so a character is a byte. */
export function syntheticPdf(): string {
  const content = 'BT /F1 24 Tf 72 720 Td (Heimro test document) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R ' +
      '/Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let pdf = '%PDF-1.4\n';
  let table = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  objects.forEach((object, index) => {
    table += `${String(pdf.length).padStart(10, '0')} 00000 n \n`;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\n`;
  return `${pdf}${table}${trailer}startxref\n${pdf.length}\n%%EOF\n`;
}
