/**
 * The section "Dokumente" (#471): every document of the home, newest first, with the filters by
 * kind and room above. While a filter is on, a line says how many documents it lets through and a
 * button switches it off. Without any document there is nothing to filter, so no filter shows. A tap
 * on a document opens its page (#475), "+ Dokument" the way to a new one (#476).
 */
import { DOCUMENT_KINDS, type Document, type EntityId } from '@nordbrise/home-core';
import { useTranslation } from 'react-i18next';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { format } from '../../i18n/format';
import { ActionButton } from '../ui/action-button';
import {
  filterDocuments,
  filterForRooms,
  isFiltering,
  NO_FILTER,
  WITHOUT_ROOM,
  type DocumentFilter,
} from './document-filter';
import type { RoomName } from './documents-tab';
import { useOpenDocumentOrCreate } from './open-document';
import { RecordList, type OpenRow } from './record-list';
import { documentRow } from './record-rows';
import { roomLabel } from './room-label';
import { useToday } from './use-today';
import { countEndingSoon, SOON_DAYS } from './warranty-groups';

/** Android's minimum touch target, as in `ActionButton`. */
const MIN_TOUCH_TARGET = 48;

/** Props of `DocumentList`. */
export interface DocumentListProps {
  readonly documents: readonly Document[];
  readonly rooms: readonly RoomName[];
  /** The home a new document belongs to. */
  readonly propertyId: EntityId;
  /** Kept by the screen, so it stays while the user looks at another section. */
  readonly filter: DocumentFilter;
  readonly onFilter: (filter: DocumentFilter) => void;
}

/**
 * "+ Dokument" and the way to the warranties (#480), which stay above the list as "+ Gerät" does, and
 * the documents. The way there says how many warranties end soon, whatever the filter hides.
 */
export function DocumentList({ propertyId, ...list }: DocumentListProps) {
  const { t } = useTranslation();
  const { openDocument, createDocument, openWarranties } = useOpenDocumentOrCreate();
  const today = useToday();
  const soon = countEndingSoon(
    list.documents.map(({ warrantyUntil }) => warrantyUntil),
    today,
  );
  const count = {
    count: soon,
    number: format.number(soon),
    days: format.number(SOON_DAYS),
  };
  return (
    <View style={styles.screen}>
      <View style={styles.actions}>
        <ActionButton
          label={t('documentsTab.createDocument')}
          accessibilityLabel={t('documentsTab.createDocumentLabel')}
          onPress={() => createDocument(propertyId)}
        />
        {soon === 0 ? (
          <ActionButton
            kind="secondary"
            label={t('warranties.open')}
            accessibilityLabel={t('warranties.openLabel')}
            onPress={openWarranties}
          />
        ) : (
          <ActionButton
            kind="secondary"
            label={t('warranties.endingSoon', count)}
            accessibilityLabel={t('warranties.endingSoonLabel', count)}
            onPress={openWarranties}
          />
        )}
      </View>
      <FilteredDocuments {...list} openDocument={openDocument} />
    </View>
  );
}

/** The documents the filter lets through, with the filter above them. */
function FilteredDocuments({
  documents,
  rooms,
  filter: chosen,
  onFilter,
  openDocument,
}: Omit<DocumentListProps, 'propertyId'> & { readonly openDocument: OpenRow }) {
  const { t } = useTranslation();
  if (documents.length === 0) {
    return (
      <RecordList
        rows={[]}
        emptyTitle={t('documentsTab.documentsEmptyTitle')}
        empty={t('documentsTab.documentsEmpty')}
      />
    );
  }
  const filter = filterForRooms(chosen, rooms);
  const shown = filterDocuments(documents, filter, rooms);
  return (
    <RecordList
      rows={shown.map((document) => documentRow(document, t))}
      emptyTitle={t('documentsTab.noMatchTitle')}
      empty={t('documentsTab.noMatch')}
      open={openDocument}
      header={
        <View style={styles.filters}>
          <FilterChoice
            label={t('documentsTab.filterByKind')}
            chosen={filter.kind}
            options={[
              { value: null, name: t('documentsTab.allKinds') },
              ...DOCUMENT_KINDS.map((kind) => ({ value: kind, name: t(`documentKind.${kind}`) })),
            ]}
            onChoose={(kind) => onFilter({ ...filter, kind })}
          />
          <FilterChoice
            label={t('documentsTab.filterByRoom')}
            chosen={filter.room}
            options={[
              { value: null, name: t('documentsTab.allRooms') },
              { value: WITHOUT_ROOM, name: t('documentsTab.withoutRoom') },
              ...rooms.map((room) => ({ value: room.id, name: roomLabel(room, t) })),
            ]}
            onChoose={(room) => onFilter({ ...filter, room })}
          />
          {isFiltering(filter) ? (
            <View style={styles.filtered}>
              <Text accessibilityLiveRegion="polite" style={styles.filteredText}>
                {t('documentsTab.filtered', {
                  shown: format.number(shown.length),
                  total: format.number(documents.length),
                })}
              </Text>
              <ActionButton
                label={t('documentsTab.resetFilter')}
                onPress={() => onFilter(NO_FILTER)}
              />
            </View>
          ) : null}
        </View>
      }
    />
  );
}

interface FilterChoiceProps<Value> {
  /** What a screen reader says for the whole choice. */
  readonly label: string;
  readonly chosen: Value;
  readonly options: readonly { readonly value: Value; readonly name: string }[];
  readonly onChoose: (value: Value) => void;
}

/** One line of radio buttons that scrolls sideways, so many rooms never push the list away. */
function FilterChoice<Value>({ label, chosen, options, onChoose }: FilterChoiceProps<Value>) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false}>
      <View accessibilityRole="radiogroup" accessibilityLabel={label} style={styles.options}>
        {options.map(({ value, name }, index) => {
          const selected = value === chosen;
          return (
            <Pressable
              key={typeof value === 'string' ? value : index}
              accessibilityRole="radio"
              accessibilityState={{ checked: selected }}
              onPress={() => onChoose(value)}
              style={[styles.option, selected ? styles.optionSelected : null]}
            >
              <Text style={[styles.optionText, selected ? styles.optionTextSelected : null]}>
                {name}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  actions: { gap: 8, paddingHorizontal: 16, paddingTop: 16 },
  filters: { gap: 8 },
  options: { flexDirection: 'row', gap: 8 },
  option: {
    minHeight: MIN_TOUCH_TARGET,
    minWidth: MIN_TOUCH_TARGET,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 16,
    borderRadius: 24,
    borderWidth: 1,
    borderColor: '#6B7280',
  },
  optionSelected: { borderColor: '#0B5CAD', borderWidth: 2, backgroundColor: '#EAF1FA' },
  optionText: { fontSize: 16, color: '#1A1A1A' },
  // Bold as well, so the colour is never the only difference.
  optionTextSelected: { fontWeight: '600' },
  filtered: { gap: 8 },
  filteredText: { fontSize: 16, color: '#1A1A1A' },
});
