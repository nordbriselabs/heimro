/**
 * The stored values of `document.file_type` (spec → "Data model", F5; #40): whether the stored
 * file of a document is a photo or a PDF. Permanent: values are only ever added, never renamed or
 * removed, and a new one comes with a migration (ADR-0011, point 10). Frozen, so no caller can
 * change the list the enum checks rely on.
 */
export const DOCUMENT_FILE_TYPES = Object.freeze(['image', 'pdf'] as const);

/** One of `DOCUMENT_FILE_TYPES`. */
export type DocumentFileType = (typeof DOCUMENT_FILE_TYPES)[number];
