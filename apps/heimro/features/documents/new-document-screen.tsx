/**
 * "Dokument hinzufügen" for the home the route names (#476), reached with "+ Dokument": the ways to a
 * photo or a PDF (#477), then in the same place the camera or the progress (`PhotoCaptureView`), and
 * the form with the file. The file stays in this screen's memory, so the route holds only the home's
 * ID, and that of the room the user came from (#479). Opening the route starts neither the camera nor
 * the gallery nor the file dialog. After saving, the screen goes back to the list or the room.
 */
import type { EntityId, Property } from '@nordbrise/home-core';
import { router, useIsFocused } from 'expo-router';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { format } from '../../i18n/format';
import type { ReadyDataAccess } from '../../services/data-access/data-access';
import { maxPdfMegabytes } from '../../services/documents/pdf-pick-message';
import type { FindEntity, RouteParam } from '../objects/route-entity';
import { RouteEntityScreen } from '../objects/route-entity-screen';
import { isCaptureShown, PhotoCaptureView } from '../photos/photo-capture-view';
import { PhotoProgress } from '../photos/photo-progress';
import { usePhotoCapture, type PhotoCaptureDevice } from '../photos/use-photo-capture';
import { startRoomOf } from '../rooms/start-room';
import { ActionButton } from '../ui/action-button';
import { NewDocumentForm, type NewDocumentFormProps } from './new-document-form';
import { PdfPickFailure } from './pdf-pick-failure';
import type { OpenNewDocumentSave } from './use-new-document-save';
import { usePickedPdf, type PdfPickStep, type PickPdf } from './use-picked-pdf';

/** The route of the Documents tab, which holds the list of documents. */
const DOCUMENTS_ROUTE = '/documents';

/** Module level, so the screen's lookup runs once per ID, not on every render. */
const findProperty: FindEntity<Property> = (repositories, id) => repositories.property.findById(id);

/** What a new document needs from the device; must be stable. */
export interface NewDocumentService extends PhotoCaptureDevice {
  readonly openSave: OpenNewDocumentSave;
  /** The file dialog and the check of the file. */
  readonly pickPdf: PickPdf;
}

/** Where the document goes: the home, the room to start with, and the data access of both. */
interface NewDocumentTarget {
  readonly propertyId: EntityId;
  readonly startRoomId: EntityId | null;
  readonly access: ReadyDataAccess;
}

/** Props of `NewDocumentScreen`. */
export interface NewDocumentScreenProps {
  /** The route's `propertyId`, as `useLocalSearchParams` hands it over. */
  readonly propertyId: RouteParam;
  /** The route's `roomId`: the room the form starts with, if any (#479). */
  readonly roomId?: RouteParam;
  readonly service: NewDocumentService;
}

export function NewDocumentScreen({ propertyId, roomId, service }: NewDocumentScreenProps) {
  // Above the frame, which reads the home again on every return, as on the wall page.
  const capture = usePhotoCapture<NewDocumentTarget>(service);
  const pdf = usePickedPdf<NewDocumentTarget>(service.pickPdf);
  const [isSaved, setIsSaved] = useState(false);
  // The save can end while another tab is open: going back then would leave that tab's screen.
  const isFocused = useIsFocused();
  useEffect(() => {
    if (isSaved && isFocused) router.back();
  }, [isSaved, isFocused]);

  /** The form of `file`; `close` drops the file. */
  const formOf = (
    file: NewDocumentFormProps['file'],
    { propertyId, startRoomId, access }: NewDocumentTarget,
    close: () => void,
  ) => (
    <NewDocumentForm
      file={file}
      propertyId={propertyId}
      startRoomId={startRoomId}
      access={access}
      openSave={service.openSave}
      openStorageSettings={service.openStorageSettings}
      onSaved={() => {
        close();
        setIsSaved(true);
      }}
      onClose={close}
    />
  );

  const targetIn = (propertyId: EntityId, access: ReadyDataAccess): NewDocumentTarget => ({
    propertyId,
    startRoomId: startRoomOf(access.repositories, propertyId, roomId),
    access,
  });

  if (isSaved) return null;
  if (pdf.file !== null) {
    const { picked, target } = pdf.file;
    return formOf({ picked, step: pdf.step, pickAgain: pdf.pickAgain }, target, pdf.close);
  }
  if (isCaptureShown(capture.state)) {
    return (
      <PhotoCaptureView
        subject="document"
        state={capture.state}
        capture={capture}
        service={service}
      >
        {({ photo, target }) =>
          // The date of the shot is not used: a document's date is what the user enters.
          formOf({ photo: photo.jpeg }, target, capture.close)
        }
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
        // Two quick taps can reach two buttons before they are disabled: the last way counts, and
        // what another one still brings is dropped.
        <FileWays
          takePhoto={() => {
            pdf.close();
            capture.openCamera(targetIn(id, access));
          }}
          pickPhoto={() => {
            pdf.close();
            capture.start(targetIn(id, access));
          }}
          pickPdf={() => {
            capture.close();
            pdf.start(targetIn(id, access));
          }}
          isPickingPhoto={capture.state.kind === 'picking'}
          pdfStep={pdf.step}
          openStorageSettings={service.openStorageSettings}
        />
      )}
    </RouteEntityScreen>
  );
}

/** The ways to the file of the document. */
function FileWays({
  takePhoto,
  pickPhoto,
  pickPdf,
  isPickingPhoto,
  pdfStep,
  openStorageSettings,
}: {
  readonly takePhoto: () => void;
  readonly pickPhoto: () => void;
  readonly pickPdf: () => void;
  /** The picker is open, or the system still loads the picked photo, for example from iCloud. */
  readonly isPickingPhoto: boolean;
  readonly pdfStep: PdfPickStep;
  readonly openStorageSettings: NewDocumentService['openStorageSettings'];
}) {
  const { t } = useTranslation();
  const isPickingPdf = pdfStep.kind === 'picking';
  const isPicking = isPickingPhoto || isPickingPdf;
  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.ways}>
      <Text style={styles.text}>{t('newDocument.intro')}</Text>
      {pdfStep.kind === 'failed' || pdfStep.kind === 'refused' ? (
        <PdfPickFailure
          problem={pdfStep}
          pickAgain={pickPdf}
          openStorageSettings={openStorageSettings}
        />
      ) : null}
      <ActionButton label={t('newDocument.takePhoto')} onPress={takePhoto} disabled={isPicking} />
      <ActionButton label={t('newDocument.fromGallery')} onPress={pickPhoto} disabled={isPicking} />
      <ActionButton label={t('newDocument.pickPdf')} onPress={pickPdf} disabled={isPicking} />
      {isPickingPhoto ? <PhotoProgress text={t('photoCapture.picking')} /> : null}
      {isPickingPdf ? <PhotoProgress text={t('newDocument.pickingPdf')} /> : null}
      <Text style={styles.note}>{t('newDocument.notInGallery')}</Text>
      <Text style={styles.note}>
        {t('newDocument.pdfHint', { megabytes: format.number(maxPdfMegabytes()) })}
      </Text>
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
