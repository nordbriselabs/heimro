/**
 * The photo of a document on its page (#478, ADR-0060 §5): the stored file as a preview that a tap
 * opens in full view (`document-photo-screen.tsx`). A photo whose file is missing or cannot be
 * decoded gets a calm message in its place; the rest of the page stays, and nothing is deleted.
 */
import type { Document } from '@nordbrise/home-core';
import { useTranslation } from 'react-i18next';
import { Image, Pressable, StyleSheet } from 'react-native';

import type { ResolveStoredFileUri } from '../../services/files/stored-file-uri';
import { announcementOf, MessageBox, type Message } from '../backup/message-box';
import { useAnnouncement } from '../ui/save-failure';
import { colors, radius } from '../ui/theme';
import { usePhotoFile } from './use-photo-file';

/** The test ID of the preview. */
export const DOCUMENT_PHOTO_TEST_ID = 'document-photo';

/** Props of `DocumentPhoto`. */
export interface DocumentPhotoProps {
  /** A document whose file is a photo. */
  readonly document: Document;
  readonly resolveUri: ResolveStoredFileUri;
  /** Opens the full view. */
  readonly onOpen: () => void;
}

/** The preview. Give it a `key` per document. */
export function DocumentPhoto({ document, resolveUri, onOpen }: DocumentPhotoProps) {
  const { t } = useTranslation();
  const file = usePhotoFile(document, resolveUri);
  if (file.kind === 'unreadable') return <PhotoUnreadable retry={file.retry} />;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t('documentPhoto.imageLabel', { title: document.title })}
      accessibilityHint={t('documentPhoto.openHint')}
      onPress={onOpen}
      style={({ pressed }) => (pressed ? styles.pressed : null)}
    >
      <Image
        key={file.attempt}
        testID={DOCUMENT_PHOTO_TEST_ID}
        source={{ uri: file.uri }}
        style={styles.preview}
        resizeMode="contain"
        // Android: decodes only as many pixels as the preview needs.
        resizeMethod="resize"
        accessibilityIgnoresInvertColors
        onError={file.markFailed}
      />
    </Pressable>
  );
}

/** That the photo cannot be shown and what now, for the page and the full view. */
export function PhotoUnreadable({ retry }: { readonly retry: (() => void) | null }) {
  const { t } = useTranslation();
  const box: Message = {
    // Nothing the user did failed, so no red box.
    tone: 'plain',
    title: t('documentPhoto.unreadableTitle'),
    lines: [t('documentPhoto.unreadable')],
    buttons:
      retry === null ? [] : [{ key: 'retry', label: t('documentPhoto.retry'), onPress: retry }],
  };
  useAnnouncement(null, announcementOf(box));
  return <MessageBox message={box} />;
}

const styles = StyleSheet.create({
  preview: {
    width: '100%',
    height: 240,
    borderRadius: radius.image,
    backgroundColor: colors.surface,
  },
  pressed: { opacity: 0.7 },
});
