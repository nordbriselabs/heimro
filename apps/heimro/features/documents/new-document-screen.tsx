/**
 * "Dokument hinzufügen" for the home the route names (#476), reached with "+ Dokument": the ways to a
 * photo, then in the same place the camera or the progress (`PhotoCaptureView`), and the form with
 * the photo. The photo stays in this screen's memory, so the route holds only the home's ID. Opening
 * the route starts neither the camera nor the gallery. After saving, the screen goes back to the list.
 */
import type { EntityId, Property } from '@nordbrise/home-core';
import { router, useIsFocused } from 'expo-router';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollView, StyleSheet, Text } from 'react-native';

import type { ReadyDataAccess } from '../../services/data-access/data-access';
import type { FindEntity, RouteParam } from '../objects/route-entity';
import { RouteEntityScreen } from '../objects/route-entity-screen';
import { isCaptureShown, PhotoCaptureView } from '../photos/photo-capture-view';
import { PhotoProgress } from '../photos/photo-progress';
import { usePhotoCapture, type PhotoCaptureDevice } from '../photos/use-photo-capture';
import { ActionButton } from '../ui/action-button';
import { NewDocumentForm } from './new-document-form';
import type { OpenNewDocumentSave } from './use-new-document-save';

/** The route of the Documents tab, which holds the list of documents. */
const DOCUMENTS_ROUTE = '/documents';

/** Module level, so the screen's lookup runs once per ID, not on every render. */
const findProperty: FindEntity<Property> = (repositories, id) => repositories.property.findById(id);

/** What a new document needs from the device; must be stable. */
export interface NewDocumentService extends PhotoCaptureDevice {
  readonly openSave: OpenNewDocumentSave;
}

/** Where the document goes: the home, and the data access it was read from. */
interface NewDocumentTarget {
  readonly propertyId: EntityId;
  readonly access: ReadyDataAccess;
}

/** Props of `NewDocumentScreen`. */
export interface NewDocumentScreenProps {
  /** The route's `propertyId`, as `useLocalSearchParams` hands it over. */
  readonly propertyId: RouteParam;
  readonly service: NewDocumentService;
}

export function NewDocumentScreen({ propertyId, service }: NewDocumentScreenProps) {
  // Above the frame, which reads the home again on every return, as on the wall page.
  const capture = usePhotoCapture<NewDocumentTarget>(service);
  const [isSaved, setIsSaved] = useState(false);
  // The save can end while another tab is open: going back then would leave that tab's screen.
  const isFocused = useIsFocused();
  useEffect(() => {
    if (isSaved && isFocused) router.back();
  }, [isSaved, isFocused]);

  if (isSaved) return null;
  if (isCaptureShown(capture.state)) {
    return (
      <PhotoCaptureView
        subject="document"
        state={capture.state}
        capture={capture}
        service={service}
      >
        {({ photo, target }) => (
          <NewDocumentForm
            // The date of the shot is not used: a document's date is what the user enters.
            photo={photo.jpeg}
            propertyId={target.propertyId}
            access={target.access}
            openSave={service.openSave}
            openStorageSettings={service.openStorageSettings}
            onSaved={() => {
              capture.close();
              setIsSaved(true);
            }}
            onClose={capture.close}
          />
        )}
      </PhotoCaptureView>
    );
  }
  return (
    <RouteEntityScreen
      param={propertyId}
      find={findProperty}
      notFound={{
        title: 'routeEntity.property.notFoundTitle',
        message: 'routeEntity.property.notFound',
      }}
      wayOut={{ label: 'routeEntity.toDocuments', route: DOCUMENTS_ROUTE }}
    >
      {({ id }, access) => (
        <PhotoWays
          takePhoto={() => capture.openCamera({ propertyId: id, access })}
          pickPhoto={() => capture.start({ propertyId: id, access })}
          isPicking={capture.state.kind === 'picking'}
        />
      )}
    </RouteEntityScreen>
  );
}

/** The ways to a photo of the document. */
function PhotoWays({
  takePhoto,
  pickPhoto,
  isPicking,
}: {
  readonly takePhoto: () => void;
  readonly pickPhoto: () => void;
  /** The picker is open, or the system still loads the picked photo, for example from iCloud. */
  readonly isPicking: boolean;
}) {
  const { t } = useTranslation();
  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.ways}>
      <Text style={styles.text}>{t('newDocument.intro')}</Text>
      <ActionButton label={t('newDocument.takePhoto')} onPress={takePhoto} disabled={isPicking} />
      <ActionButton label={t('newDocument.fromGallery')} onPress={pickPhoto} disabled={isPicking} />
      {isPicking ? <PhotoProgress text={t('photoCapture.picking')} /> : null}
      <Text style={styles.note}>{t('newDocument.notInGallery')}</Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  // The frame of `RouteEntityScreen` centres its content; the page takes the full width.
  scroll: { alignSelf: 'stretch', flex: 1 },
  ways: { gap: 16 },
  text: { fontSize: 16 },
  note: { color: '#555555' },
});
