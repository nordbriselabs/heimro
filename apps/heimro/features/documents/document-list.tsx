/**
 * The section "Dokumente" (#471): every document of the home, newest first, with the filters by
 * kind and room above. While a filter is on, a line says how many documents it lets through and a
 * button switches it off. Without any document there is nothing to filter, so no filter shows.
 */
import { DOCUMENT_KINDS, type Document } from '@nordbrise/home-core';
import type { TFunction } from 'i18next';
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
import { RecordList, type RecordRow } from './record-list';
import { roomLabel } from './room-label';

/** Android's minimum touch target, as in `ActionButton`. */
const MIN_TOUCH_TARGET = 48;

/** Props of `DocumentList`. */
export interface DocumentListProps {
  readonly documents: readonly Document[];
  readonly rooms: readonly RoomName[];
  /** Kept by the screen, so it stays while the user looks at another section. */
  readonly filter: DocumentFilter;
  readonly onFilter: (filter: DocumentFilter) => void;
}

/** The documents the filter lets through, with the filter above them. */
export function DocumentList({ documents, rooms, filter: chosen, onFilter }: DocumentListProps) {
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

/** Kind and date; below, the amount and the vendor as far as they are known. */
function documentRow(document: Document, t: TFunction): RecordRow {
  const { id, title, kind, date, amountCents, vendor } = document;
  const more = [amountCents === null ? null : format.money(amountCents), vendor].filter(
    (part) => part !== null,
  );
  return {
    id,
    title,
    lines: [
      [
        t(`documentKind.${kind}`),
        date === null ? t('documentsTab.undated') : format.calendarDay(date),
      ],
      ...(more.length === 0 ? [] : [more]),
    ],
  };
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
