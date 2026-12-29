/**
 * The content of the Documents tab (#471; spec → "Screens and navigation"): the sections
 * "Dokumente", "Geräte" and "Kontakte", one tap apart, opening on the documents. Without a home it
 * says so and leads to creating one on Home; a start or a read that failed explains itself with a
 * next step (`apps/heimro/CLAUDE.md` → "Error messages"). Coming back to the tab reads again. A
 * contact can be added (#472) and opened (#473), a device (#474) and a document (#475, #476) as well.
 */
import type { Contact, EntityId } from '@nordbrise/home-core';
import { router } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { useDataAccess } from '../../services/data-access/data-access-context';
import { RepairFailedNotice } from '../backup/repair-failed-notice';
import { useRepairProblem } from '../backup/repair-problem-context';
import { useOpenOnce } from '../navigation/use-open-once';
import { useReloadOnReturn } from '../navigation/use-reload-on-return';
import { ActionButton } from '../ui/action-button';
import { NO_FILTER } from './document-filter';
import { DocumentList } from './document-list';
import {
  DOCUMENTS_SECTIONS,
  loadDocumentsTab,
  type DeviceEntry,
  type DocumentsSection,
} from './documents-tab';
import { HomeProblemView } from './home-problem';
import { RecordList } from './record-list';
import { deviceRow } from './record-rows';

const CREATE_CONTACT_ROUTE = '/documents/contact/new';
const CONTACT_ROUTE = '/documents/contact/[contactId]';
const CREATE_DEVICE_ROUTE = '/documents/device/new';
const DEVICE_ROUTE = '/documents/device/[deviceId]';

/** Android's minimum touch target, as in `ActionButton`. */
const MIN_TOUCH_TARGET = 48;

/** Shows the open section, or why it cannot, with a next step. */
export function DocumentsScreen() {
  const access = useDataAccess();
  const repairProblem = useRepairProblem();
  const [section, setSection] = useState<DocumentsSection>('documents');
  const [filter, setFilter] = useState(NO_FILTER);
  // A retry or a return to the tab bumps `attempt`; being a dependency, it makes the memo read the
  // section again.
  const [attempt, setAttempt] = useState(0);
  const load = useMemo(
    () => loadDocumentsTab(access, section),
    // `attempt` is not read inside on purpose: it is only the retry trigger.
    [access, section, attempt],
  );
  const reload = useCallback(() => setAttempt((previous) => previous + 1), []);
  useReloadOnReturn(reload);

  // Also over data that did load, as on Home: a required restart comes first.
  if (repairProblem !== null) return <RepairFailedNotice state={repairProblem} />;

  switch (load.kind) {
    case 'data-unavailable':
    case 'no-property':
      return <HomeProblemView problem={load} onRetry={reload} />;
    default:
      return (
        <View style={styles.screen}>
          <SectionTabs section={section} onChoose={setSection} />
          {load.kind === 'documents' ? (
            <DocumentList
              documents={load.documents}
              rooms={load.rooms}
              propertyId={load.propertyId}
              filter={filter}
              onFilter={setFilter}
            />
          ) : null}
          {load.kind === 'devices' ? (
            <DeviceList devices={load.devices} propertyId={load.propertyId} />
          ) : null}
          {load.kind === 'contacts' ? (
            <ContactList contacts={load.contacts} propertyId={load.propertyId} />
          ) : null}
          {/* The tabs stay above it: another section may still be readable. */}
          {load.kind === 'failed' ? <HomeProblemView problem={load} onRetry={reload} /> : null}
        </View>
      );
  }
}

/** The three sections as tabs, the open one marked. */
function SectionTabs({
  section,
  onChoose,
}: {
  readonly section: DocumentsSection;
  readonly onChoose: (section: DocumentsSection) => void;
}) {
  const { t } = useTranslation();
  return (
    <View
      accessibilityRole="tablist"
      accessibilityLabel={t('documentsTab.sections')}
      style={styles.tabs}
    >
      {DOCUMENTS_SECTIONS.map((option) => {
        const selected = option === section;
        return (
          <Pressable
            key={option}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            onPress={() => onChoose(option)}
            style={[styles.tab, selected ? styles.tabSelected : null]}
          >
            <Text style={[styles.tabText, selected ? styles.tabTextSelected : null]}>
              {t(`documentsTab.section.${option}`)}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/**
 * Every device with its room. A tap opens the device's page; "+ Gerät" stays above the list, as
 * "+ Kontakt" does.
 */
function DeviceList({
  devices,
  propertyId,
}: {
  readonly devices: readonly DeviceEntry[];
  readonly propertyId: EntityId;
}) {
  const { t } = useTranslation();
  // One lock for the button and the rows, so quick taps on two of them open one, too.
  const open = useOpenOnce(router.push);
  return (
    <View style={styles.screen}>
      <View style={styles.actions}>
        <ActionButton
          label={t('documentsTab.createDevice')}
          accessibilityLabel={t('documentsTab.createDeviceLabel')}
          onPress={() => open({ pathname: CREATE_DEVICE_ROUTE, params: { propertyId } })}
        />
      </View>
      <RecordList
        rows={devices.map((entry) => deviceRow(entry, t))}
        emptyTitle={t('documentsTab.devicesEmptyTitle')}
        empty={t('documentsTab.devicesEmpty')}
        open={{
          hint: t('documentsTab.deviceHint'),
          onOpen: (deviceId) => open({ pathname: DEVICE_ROUTE, params: { deviceId } }),
        }}
      />
    </View>
  );
}

/**
 * Every contact with its trade, and its company where that is not the name already. A tap opens
 * the contact's page (#473); "+ Kontakt" stays above the list, so no long list hides it.
 */
function ContactList({
  contacts,
  propertyId,
}: {
  readonly contacts: readonly Contact[];
  readonly propertyId: EntityId;
}) {
  const { t } = useTranslation();
  // One lock for the button and the rows, as in `DeviceList`.
  const open = useOpenOnce(router.push);
  return (
    <View style={styles.screen}>
      <View style={styles.actions}>
        <ActionButton
          label={t('documentsTab.createContact')}
          accessibilityLabel={t('documentsTab.createContactLabel')}
          onPress={() => open({ pathname: CREATE_CONTACT_ROUTE, params: { propertyId } })}
        />
      </View>
      <RecordList
        rows={contacts.map(({ id, name, company, trade }) => ({
          id,
          title: name,
          lines: [
            [
              ...(company === null || company === name ? [] : [company]),
              t(`contactTrade.${trade}`),
            ],
          ],
        }))}
        emptyTitle={t('documentsTab.contactsEmptyTitle')}
        empty={t('documentsTab.contactsEmpty')}
        open={{
          hint: t('documentsTab.contactHint'),
          onOpen: (contactId) => open({ pathname: CONTACT_ROUTE, params: { contactId } }),
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  actions: { paddingHorizontal: 16, paddingTop: 16 },
  tabs: { flexDirection: 'row', borderBottomWidth: 1, borderColor: '#B0B7C3' },
  tab: {
    flex: 1,
    minHeight: MIN_TOUCH_TARGET,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 4,
    borderBottomWidth: 3,
    borderColor: 'transparent',
  },
  tabSelected: { borderColor: '#0B5CAD' },
  tabText: { fontSize: 16, color: '#555555', textAlign: 'center' },
  // Bold as well, so the colour is never the only difference.
  tabTextSelected: { color: '#1A1A1A', fontWeight: '600' },
});
