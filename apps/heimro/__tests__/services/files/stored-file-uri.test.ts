import { describe, expect, it } from '@jest/globals';

import { storedFileUri } from '../../../services/files/stored-file-uri';

const DOCUMENT = 'file:///var/mobile/Containers/Data/Application/ABC/Documents/';

describe('storedFileUri', () => {
  it('points below data/files of the document directory', () => {
    expect(storedFileUri(DOCUMENT, 'photo/0190.jpg')).toBe(
      'file:///var/mobile/Containers/Data/Application/ABC/Documents/data/files/photo/0190.jpg',
    );
  });

  it('keeps a percent-encoded document directory encoded once', () => {
    expect(storedFileUri('file:///data/user/0/My%20App/files', 'photo/a.jpg')).toBe(
      'file:///data/user/0/My%20App/files/data/files/photo/a.jpg',
    );
  });

  it.each(['', '../home.db', '/etc/passwd', 'Photo/A.jpg', 'photo/../../home.db'])(
    'is null for the stored path %j, which breaks the path rule',
    (filePath) => {
      expect(storedFileUri(DOCUMENT, filePath)).toBeNull();
    },
  );

  it.each(['content://media/1', 'relative/path', 'file:///bad%E0%A4%A'])(
    'is null for the document directory %j, which is no usable file URI',
    (documentDirectory) => {
      expect(storedFileUri(documentDirectory, 'photo/a.jpg')).toBeNull();
    },
  );
});
