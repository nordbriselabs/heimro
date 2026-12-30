/**
 * The page of a document (spec F5, #475): its details, with buttons to the contact, room and device
 * it is linked to. What is not filled in does not show, nor does a room or device in the trash. For
 * a contact in the trash the stored company name stands alone. "Bearbeiten" opens the form; back
 * from it, the page is read again. A photo shows as a preview (`document-photo.tsx`), a PDF opens in the
 * system's viewer, and either type of file can be shared (`document-file.tsx`, #478).
 * "Dokument löschen" asks first and leads back to the lists (#481).
 */
import type { Contact, Document, EntityId } from '@nordbrise/home-core';
import { router, useFocusEffect } from 'expo-router';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { format } from '../../i18n/format';
import type { Repositories } from '../../services/data-access/guarded-repositories';
import type { ResolveStoredFileUri } from '../../services/files/stored-file-uri';
import { useOpenOnce } from '../navigation/use-open-once';
import type { PartRead } from '../objects/part-read';
import type { RouteParam } from '../objects/route-entity';
import { RouteEntityScreen, TO_DOCUMENTS } from '../objects/route-entity-screen';
import { DeleteRecordButton } from '../trash/delete-record-button';
import { ActionButton } from '../ui/action-button';
import { DetailField, DetailPage, LinkedField, LinkedPart } from './detail-page';
import { findDocumentDetail, type DocumentDetail } from './document-detail';
import { DocumentFile, type DocumentFileDevice } from './document-file';
import { DocumentPhoto } from './document-photo';
import { contactName } from './link-fields';
import { roomLabel } from './room-label';

const EDIT_DOCUMENT_ROUTE = '/documents/document/edit';
const PHOTO_ROUTE = '/documents/document/photo';
const CONTACT_ROUTE = '/documents/contact/[contactId]';
const DEVICE_ROUTE = '/documents/device/[deviceId]';
const ROOM_ROUTE = '/room/[roomId]';

/** Props of `DocumentDetailScreen`. */
export interface DocumentDetailScreenProps {
  /** The route's `documentId`, as `useLocalSearchParams` hands it over. */
  readonly documentId: RouteParam;
  readonly device: DocumentDetailDevice;
}

/** What the page needs from the device; a stable object. */
export interface DocumentDetailDevice extends DocumentFileDevice {
  /** Where the stored photo of the document lies, or null (`liveDocumentPhotoUri`). */
  readonly resolvePhotoUri: ResolveStoredFileUri;
  /** Deletes the copy made to open or share the file (`discardLiveDocumentCopies`); never rejects. */
  readonly discardCopies: () => Promise<void>;
}

/**
 * The document with what it is linked to, or why it cannot be shown. Leaving the page, also for one on
 * top of it or another tab, deletes the unencrypted copy of the file (ADR-0060 §8). Going to the app
 * that shows a PDF, or that the file is shared with, does not leave the page.
 */
export function DocumentDetailScreen({ documentId, device }: DocumentDetailScreenProps) {
  const { discardCopies } = device;
  useFocusEffect(useCallback(() => () => void discardCopies(), [discardCopies]));
  return (
    <RouteEntityScreen
      param={documentId}
      find={findDocumentDetail}
      notFound={{
        title: 'routeEntity.document.notFoundTitle',
        message: 'routeEntity.document.notFound',
      }}
      wayOut={TO_DOCUMENTS}
    >
      {(detail, { repositories }, reload) => (
        <DetailView detail={detail} device={device} repositories={repositories} reload={reload} />
      )}
    </RouteEntityScreen>
  );
}

/** Every detail that is filled in, in the order of the form. */
function DetailView({
  detail: { document, room, device: linkedDevice, contact },
  device,
  repositories,
  reload,
}: {
  readonly detail: DocumentDetail;
  readonly device: DocumentDetailDevice;
  readonly repositories: Repositories;
  readonly reload: () => void;
}) {
  const { t } = useTranslation();
  // One lock for every way off this page, so quick taps on two of them open one, too.
  const open = useOpenOnce(router.push);
  const { kind, date, amountCents, warrantyUntil } = document;
  return (
    <DetailPage name={document.title}>
      {document.fileType === 'image' ? (
        <DocumentPhoto
          key={document.id}
          document={document}
          resolveUri={device.resolvePhotoUri}
          onOpen={() => open({ pathname: PHOTO_ROUTE, params: { documentId: document.id } })}
        />
      ) : null}
      <DetailField label={t('documentForm.label.kind')} value={t(`documentKind.${kind}`)} />
      <Vendor
        document={document}
        contact={contact}
        reload={reload}
        onOpen={(contactId) => open({ pathname: CONTACT_ROUTE, params: { contactId } })}
      />
      <DetailField
        label={t('documentForm.label.date')}
        value={date === null ? null : format.calendarDay(date)}
      />
      <DetailField
        label={t('documentDetail.amount')}
        value={amountCents === null ? null : format.money(amountCents)}
      />
      <DetailField
        label={t('documentForm.label.warrantyUntil')}
        value={warrantyUntil === null ? null : format.calendarDay(warrantyUntil)}
      />
      <LinkedField
        label={t('documentDetail.room')}
        part={room}
        textOf={(found) => roomLabel(found, t)}
        reload={reload}
        open={{
          label: t('documentDetail.openRoom'),
          // On the Home tab: with its overview below, so back leads there.
          onOpen: ({ id }) =>
            open({ pathname: ROOM_ROUTE, params: { roomId: id } }, { withAnchor: true }),
        }}
      />
      <LinkedField
        label={t('documentDetail.device')}
        part={linkedDevice}
        textOf={({ name }) => name}
        reload={reload}
        open={{
          label: t('documentDetail.openDevice'),
          onOpen: ({ id }) => open({ pathname: DEVICE_ROUTE, params: { deviceId: id } }),
        }}
      />
      <DocumentFile document={document} device={device} />
      <ActionButton
        label={t('documentDetail.edit')}
        onPress={() => open({ pathname: EDIT_DOCUMENT_ROUTE, params: { documentId: document.id } })}
      />
      <DeleteRecordButton
        item={{ kind: 'document', record: document }}
        repositories={repositories}
        reload={reload}
      />
    </DetailPage>
  );
}

/**
 * Who the document comes from: the linked contact with the way to its page, else the stored name,
 * which stays when the contact is in the trash or cannot be read.
 */
function Vendor({
  document: { vendor },
  contact,
  reload,
  onOpen,
}: {
  readonly document: Document;
  readonly contact: PartRead<Contact | null>;
  readonly reload: () => void;
  /** Opens the contact's page. */
  readonly onOpen: (contactId: EntityId) => void;
}) {
  const { t } = useTranslation();
  const label = t('documentForm.label.vendor');
  if (contact.kind === 'read' && contact.value !== null) {
    const { id } = contact.value;
    return (
      <DetailField label={label} value={contactName(contact.value, t)}>
        <ActionButton label={t('documentDetail.openContact')} onPress={() => onOpen(id)} />
      </DetailField>
    );
  }
  return (
    <>
      <DetailField label={label} value={vendor} />
      {contact.kind === 'failed' ? (
        <LinkedPart title={t('documentDetail.contact')} part={contact} reload={reload}>
          {() => null}
        </LinkedPart>
      ) : null}
    </>
  );
}
