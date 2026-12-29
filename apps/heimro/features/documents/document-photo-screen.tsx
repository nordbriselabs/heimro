/**
 * The photo of a document in full view with zoom (#478, ADR-0060 §5), opened from its page: the stored
 * file, read-only, as a wall photo is shown (`ZoomablePhoto`). No copy is made and nothing is
 * checked. A file that cannot be shown gets the same message as on the page.
 */
import type { Document } from '@nordbrise/home-core';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaView } from 'react-native-safe-area-context';

import type { ResolveStoredFileUri } from '../../services/files/stored-file-uri';
import { useOpenOnce } from '../navigation/use-open-once';
import type { FindEntity, RouteParam } from '../objects/route-entity';
import { RouteEntityScreen, TO_DOCUMENTS } from '../objects/route-entity-screen';
import { ZoomablePhoto } from '../photos/zoomable-photo';
import { ActionButton } from '../ui/action-button';
import { fontSize, spacing } from '../ui/theme';
import { PhotoUnreadable } from './document-photo';
import { usePhotoFile } from './use-photo-file';

/** Reads the active Document `id` if its file is a photo; no page leads here for a PDF. */
const findPhotoDocument: FindEntity<Document> = (repositories, id) => {
  const document = repositories.document.findById(id);
  return document?.fileType === 'image' ? document : null;
};

/** Props of `DocumentPhotoScreen`. */
export interface DocumentPhotoScreenProps {
  /** The route's `documentId`, as `useLocalSearchParams` hands it over. */
  readonly documentId: RouteParam;
  readonly resolveUri: ResolveStoredFileUri;
}

/** The full view, or why there is none. */
export function DocumentPhotoScreen({ documentId, resolveUri }: DocumentPhotoScreenProps) {
  return (
    <RouteEntityScreen
      param={documentId}
      find={findPhotoDocument}
      notFound={{
        title: 'routeEntity.document.notFoundTitle',
        message: 'routeEntity.document.notFound',
      }}
      wayOut={TO_DOCUMENTS}
      fill
    >
      {(document) => (
        <PhotoFullView key={document.id} document={document} resolveUri={resolveUri} />
      )}
    </RouteEntityScreen>
  );
}

function PhotoFullView({
  document,
  resolveUri,
}: {
  readonly document: Document;
  readonly resolveUri: ResolveStoredFileUri;
}) {
  const { t } = useTranslation();
  const file = usePhotoFile(document, resolveUri);
  // Once: a second step back would leave the document's page, too.
  const close = useOpenOnce(() => router.back());
  return (
    <GestureHandlerRootView style={styles.root}>
      <SafeAreaView style={styles.root} edges={['top', 'bottom', 'left', 'right']}>
        <View style={styles.bar}>
          <Text accessibilityRole="header" numberOfLines={2} style={styles.title}>
            {document.title}
          </Text>
          <ActionButton kind="secondary" label={t('documentPhoto.close')} onPress={close} />
        </View>
        {file.kind === 'unreadable' ? (
          <View style={styles.message}>
            <PhotoUnreadable retry={file.retry} />
          </View>
        ) : (
          <ZoomablePhoto
            key={file.attempt}
            uri={file.uri}
            accessibilityLabel={t('documentPhoto.imageLabel', { title: document.title })}
            accessibilityHint={t('documentPhoto.zoomHint')}
            onError={file.markFailed}
          />
        )}
      </SafeAreaView>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  // Black and white as in the full view of a wall photo.
  root: { flex: 1, backgroundColor: '#000000' },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.related,
    paddingHorizontal: spacing.inset,
    paddingVertical: spacing.related,
  },
  title: { flex: 1, color: '#FFFFFF', fontSize: fontSize.entry },
  message: { flex: 1, justifyContent: 'center', padding: spacing.section },
});
