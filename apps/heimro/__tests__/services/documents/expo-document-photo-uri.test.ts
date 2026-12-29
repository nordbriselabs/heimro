import { describe, expect, it, jest } from '@jest/globals';

import { liveDocumentPhotoUri } from '../../../services/documents/expo-document-photo-uri';

jest.mock('expo-file-system', () => ({ Paths: { document: { uri: 'file:///app/files/' } } }));

describe('liveDocumentPhotoUri', () => {
  it('names the stored file itself, below the document directory', () => {
    expect(liveDocumentPhotoUri('document/a.jpg')).toBe(
      'file:///app/files/data/files/document/a.jpg',
    );
  });

  it.each([
    // Only a row of a crafted backup names one of these.
    'photo/a.jpg',
    'document/../photo/a.jpg',
    'https://example.invalid/a.jpg',
    '',
  ])('names no file for %j', (filePath) => {
    expect(liveDocumentPhotoUri(filePath)).toBeNull();
  });
});
