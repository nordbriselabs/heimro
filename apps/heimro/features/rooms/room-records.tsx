/**
 * The sections "Dokumente" and "Geräte" of the room detail (#479). Each shows its first entries and
 * all of them after a tap, so a room with many stays easy to survey. A tap on an entry opens its
 * page, "+ Dokument" and "+ Gerät" the forms of the Documents tab with this room chosen. All of them
 * open in the Home tab, so back leads to the room (`navigation/record-screens.tsx`).
 */
import type { Device, EntityId } from '@nordbrise/home-core';
import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';

import { format } from '../../i18n/format';
import { LinkedPart, LinkedRows } from '../documents/detail-page';
import type { OpenRow, RecordRow } from '../documents/record-list';
import { documentRow } from '../documents/record-rows';
import { useOpenOnce } from '../navigation/use-open-once';
import { ActionButton } from '../ui/action-button';
import type { RoomDetail } from './room-detail';

const DOCUMENT_ROUTE = '/documents/document/[documentId]';
const CREATE_DOCUMENT_ROUTE = '/documents/document/new';
const DEVICE_ROUTE = '/documents/device/[deviceId]';
const CREATE_DEVICE_ROUTE = '/documents/device/new';

/** How many entries a section shows before the user asks for all. */
const FIRST_ROWS = 5;

/** Props of `RoomRecords`. */
export interface RoomRecordsProps {
  readonly found: RoomDetail;
  /** Reads the room again after a failed read. */
  readonly reload: () => void;
}

/** Both sections. */
export function RoomRecords({
  found: { room, propertyId, documents, devices },
  reload,
}: RoomRecordsProps) {
  const { t } = useTranslation();
  // One lock for every way off these sections, so quick taps on two of them open one, too.
  const open = useOpenOnce(router.push);
  const params = { propertyId, roomId: room.id };
  return (
    <>
      <View style={styles.section}>
        <LinkedPart title={t('roomDetail.documentsTitle')} part={documents} reload={reload}>
          {(entries) => (
            <ShortRows
              rows={entries.map((document) => documentRow(document, t))}
              empty={t('roomDetail.noDocuments')}
              showAll={t('roomDetail.allDocuments', { number: format.number(entries.length) })}
              showFewer={t('roomDetail.fewerDocuments')}
              open={{
                hint: t('documentsTab.documentHint'),
                onOpen: (documentId) => open({ pathname: DOCUMENT_ROUTE, params: { documentId } }),
              }}
            />
          )}
        </LinkedPart>
        <ActionButton
          label={t('documentsTab.createDocument')}
          accessibilityLabel={t('documentsTab.createDocumentLabel')}
          onPress={() => open({ pathname: CREATE_DOCUMENT_ROUTE, params })}
        />
      </View>
      <View style={styles.section}>
        <LinkedPart title={t('roomDetail.devicesTitle')} part={devices} reload={reload}>
          {(entries) => (
            <ShortRows
              rows={entries.map(deviceInRoomRow)}
              empty={t('roomDetail.noDevices')}
              showAll={t('roomDetail.allDevices', { number: format.number(entries.length) })}
              showFewer={t('roomDetail.fewerDevices')}
              open={{
                hint: t('documentsTab.deviceHint'),
                onOpen: (deviceId: EntityId) =>
                  open({ pathname: DEVICE_ROUTE, params: { deviceId } }),
              }}
            />
          )}
        </LinkedPart>
        <ActionButton
          label={t('documentsTab.createDevice')}
          accessibilityLabel={t('documentsTab.createDeviceLabel')}
          onPress={() => open({ pathname: CREATE_DEVICE_ROUTE, params })}
        />
      </View>
    </>
  );
}

/** A device by its name and what is known of its make; its room is the one of the page. */
function deviceInRoomRow({ id, name, manufacturer, model }: Device): RecordRow {
  const make = [manufacturer, model].filter((part) => part !== null);
  return { id, title: name, lines: make.length === 0 ? [] : [make] };
}

/** The first `FIRST_ROWS` rows with a button for all of them, or the text for none. */
function ShortRows({
  rows,
  empty,
  showAll,
  showFewer,
  open,
}: {
  readonly rows: readonly RecordRow[];
  readonly empty: string;
  /** The translated labels of the button. */
  readonly showAll: string;
  readonly showFewer: string;
  readonly open: OpenRow;
}) {
  const [isAll, setIsAll] = useState(false);
  return (
    <>
      <LinkedRows rows={isAll ? rows : rows.slice(0, FIRST_ROWS)} empty={empty} open={open} />
      {rows.length > FIRST_ROWS ? (
        <ActionButton
          kind="secondary"
          label={isAll ? showFewer : showAll}
          onPress={() => setIsAll(!isAll)}
        />
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  section: { gap: 12 },
});
