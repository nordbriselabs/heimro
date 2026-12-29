/** Whether the stored photo of a document can be shown, for its preview and its full view (#478). */
import type { Document } from '@nordbrise/home-core';
import { useState } from 'react';

import type { ResolveStoredFileUri } from '../../services/files/stored-file-uri';

/** The photo to show, or that it cannot be shown. */
export type PhotoFile =
  | {
      readonly kind: 'shown';
      readonly uri: string;
      /** Another one per attempt: as `key` of the image, it loads the file anew. */
      readonly attempt: number;
      /** For `onError` of the image. The event can hold a path, so it goes nowhere. */
      readonly markFailed: () => void;
    }
  | {
      readonly kind: 'unreadable';
      /** Null where the stored path names no file: trying again would change nothing. */
      readonly retry: (() => void) | null;
    };

/**
 * The file of `document`, until loading it fails. Give the component a `key` per document, so
 * another one starts anew.
 */
export function usePhotoFile(document: Document, resolveUri: ResolveStoredFileUri): PhotoFile {
  const [attempt, setAttempt] = useState(0);
  const [hasFailed, setHasFailed] = useState(false);
  const uri = resolveUri(document.filePath);
  if (uri === null) return { kind: 'unreadable', retry: null };
  if (!hasFailed) return { kind: 'shown', uri, attempt, markFailed: () => setHasFailed(true) };
  return {
    kind: 'unreadable',
    retry: () => {
      setHasFailed(false);
      setAttempt((previous) => previous + 1);
    },
  };
}
