/**
 * The page of a device (spec F5, #474): its details, its room, who installed it and its documents.
 * What is not filled in does not show, nor does a room or contact in the trash. "Bearbeiten" opens
 * the form; back from it, the page is read again. A tap on a document opens its page (#475).
 * "Gerät löschen" asks first, names how many documents stay, and leads back to the lists (#481).
 */
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { format } from '../../i18n/format';
import type { Repositories } from '../../services/data-access/guarded-repositories';
import {
  DetailField,
  DetailPage,
  LinkedField,
  LinkedPart,
  LinkedRows,
} from '../documents/detail-page';
import { contactName } from '../documents/link-fields';
import { useOpenDocument } from '../documents/open-document';
import { documentRow } from '../documents/record-rows';
import { roomLabel } from '../documents/room-label';
import { useOpenOnce } from '../navigation/use-open-once';
import type { RouteParam } from '../objects/route-entity';
import { RouteEntityScreen, TO_DOCUMENTS } from '../objects/route-entity-screen';
import { DeleteRecordButton } from '../trash/delete-record-button';
import { ActionButton } from '../ui/action-button';
import { findDeviceDetail, type DeviceDetail } from './device-detail';

const EDIT_DEVICE_ROUTE = '/documents/device/edit';

/** Props of `DeviceDetailScreen`. */
export interface DeviceDetailScreenProps {
  /** The route's `deviceId`, as `useLocalSearchParams` hands it over. */
  readonly deviceId: RouteParam;
}

/** The device with what belongs to it, or why it cannot be shown. */
export function DeviceDetailScreen({ deviceId }: DeviceDetailScreenProps) {
  return (
    <RouteEntityScreen
      param={deviceId}
      find={findDeviceDetail}
      notFound={{
        title: 'routeEntity.device.notFoundTitle',
        message: 'routeEntity.device.notFound',
      }}
      wayOut={TO_DOCUMENTS}
    >
      {(detail, { repositories }, reload) => (
        <DetailView detail={detail} repositories={repositories} reload={reload} />
      )}
    </RouteEntityScreen>
  );
}

/** Every detail that is filled in, in the order of the form, then the documents. */
function DetailView({
  detail: { device, room, contact, documents },
  repositories,
  reload,
}: {
  readonly detail: DeviceDetail;
  readonly repositories: Repositories;
  readonly reload: () => void;
}) {
  const { t } = useTranslation();
  const edit = useOpenOnce(() =>
    router.push({ pathname: EDIT_DEVICE_ROUTE, params: { deviceId: device.id } }),
  );
  const openDocument = useOpenDocument();
  const { installedAt } = device;
  return (
    <DetailPage name={device.name}>
      <DetailField label={t('deviceForm.label.manufacturer')} value={device.manufacturer} />
      <DetailField label={t('deviceForm.label.model')} value={device.model} />
      <DetailField label={t('deviceForm.label.serialNumber')} value={device.serialNumber} />
      <DetailField
        label={t('deviceForm.label.installedAt')}
        value={installedAt === null ? null : format.calendarDay(installedAt)}
      />
      <LinkedField
        label={t('deviceForm.label.roomId')}
        part={room}
        textOf={(found) => roomLabel(found, t)}
        reload={reload}
      />
      <LinkedField
        label={t('deviceForm.label.contactId')}
        part={contact}
        textOf={(found) => contactName(found, t)}
        reload={reload}
      />
      <DetailField label={t('deviceForm.label.note')} value={device.note} />
      <ActionButton label={t('deviceDetail.edit')} onPress={edit} />
      <DeleteRecordButton
        item={{ kind: 'device', record: device }}
        repositories={repositories}
        reload={reload}
      />
      <LinkedPart title={t('deviceDetail.documents')} part={documents} reload={reload}>
        {(linked) => (
          <LinkedRows
            rows={linked.map((document) => documentRow(document, t))}
            empty={t('deviceDetail.noDocuments')}
            open={openDocument}
          />
        )}
      </LinkedPart>
    </DetailPage>
  );
}
