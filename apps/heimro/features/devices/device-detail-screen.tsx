/**
 * The page of a device (spec F5, #474): its details, its room, who installed it and its documents.
 * What is not filled in does not show, nor does a room or contact in the trash. "Bearbeiten" opens
 * the form; back from it, the page is read again.
 */
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { format } from '../../i18n/format';
import { DetailField, DetailPage, LinkedPart, LinkedRows } from '../documents/detail-page';
import { contactName } from '../documents/link-fields';
import { documentRow } from '../documents/record-rows';
import { roomLabel } from '../documents/room-label';
import { useOpenOnce } from '../navigation/use-open-once';
import type { PartRead } from '../objects/part-read';
import type { RouteParam } from '../objects/route-entity';
import { RouteEntityScreen } from '../objects/route-entity-screen';
import { ActionButton } from '../ui/action-button';
import { findDeviceDetail, type DeviceDetail } from './device-detail';

const DOCUMENTS_ROUTE = '/documents';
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
      wayOut={{ label: 'routeEntity.toDocuments', route: DOCUMENTS_ROUTE }}
    >
      {(detail, _access, reload) => <DetailView detail={detail} reload={reload} />}
    </RouteEntityScreen>
  );
}

/** Every detail that is filled in, in the order of the form, then the documents. */
function DetailView({
  detail: { device, room, contact, documents },
  reload,
}: {
  readonly detail: DeviceDetail;
  readonly reload: () => void;
}) {
  const { t } = useTranslation();
  const edit = useOpenOnce(() =>
    router.push({ pathname: EDIT_DEVICE_ROUTE, params: { deviceId: device.id } }),
  );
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
      <LinkedPart title={t('deviceDetail.documents')} part={documents} reload={reload}>
        {(linked) => (
          <LinkedRows
            rows={linked.map((document) => documentRow(document, t))}
            empty={t('deviceDetail.noDocuments')}
          />
        )}
      </LinkedPart>
    </DetailPage>
  );
}

/** The room or contact as a detail, nothing for none, or why it could not be read. */
function LinkedField<Value>({
  label,
  part,
  textOf,
  reload,
}: {
  readonly label: string;
  readonly part: PartRead<Value | null>;
  readonly textOf: (value: Value) => string;
  readonly reload: () => void;
}) {
  if (part.kind === 'read') {
    return <DetailField label={label} value={part.value === null ? null : textOf(part.value)} />;
  }
  return (
    <LinkedPart title={label} part={part} reload={reload}>
      {() => null}
    </LinkedPart>
  );
}
