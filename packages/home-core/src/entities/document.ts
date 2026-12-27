/**
 * The stored values of `document.file_type` (spec → "Data model", F5; #40): whether the stored
 * file of a document is a photo or a PDF. Permanent: values are only ever added, never renamed or
 * removed, and a new one comes with a migration (ADR-0011, point 10). Frozen, so no caller can
 * change the list the enum checks rely on.
 */
export const DOCUMENT_FILE_TYPES = Object.freeze(['image', 'pdf'] as const);

/** One of `DOCUMENT_FILE_TYPES`. */
export type DocumentFileType = (typeof DOCUMENT_FILE_TYPES)[number];

/**
 * The stored values of `document.kind` (ADR-0059; migration 0007): what a document is, whatever
 * its file is. `quote` is an offer not yet owed, `contract` an agreement, `invoice` a bill or
 * receipt for something paid for, `manual` instructions for a device or a material, and `other`
 * none of these or not stated. `other` is the column's SQL default, so every row from before the
 * migration reads `other`; the app never guesses a kind and never counts `other` as an invoice.
 * Permanent: values are only ever added, never renamed or removed, and a new one comes with a
 * migration (ADR-0011, point 10). Labels come via i18n. Frozen, so no caller can change the list
 * the enum checks rely on.
 */
export const DOCUMENT_KINDS = Object.freeze([
  'quote',
  'contract',
  'invoice',
  'manual',
  'other',
] as const);

/** One of `DOCUMENT_KINDS`. */
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];
